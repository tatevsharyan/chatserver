#!/usr/bin/env node
// Smoke test for Stage 1, step 5 (presence, rule R3).
// Needs Node 22+ (built-in fetch and WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-presence.mjs                  # defaults to http://localhost:3000
//   node scripts/smoke-presence.mjs http://host:port
//   SMOKE_AFK=1 node scripts/smoke-presence.mjs      # also waits ~65 s for AFK

import { check, connect, newUser, request, run, sleep } from './lib/smoke.mjs';

let roomId;

/** Next presence event about `userId`, skipping everything else. */
async function nextPresence(tab, userId, ms) {
  const deadline = Date.now() + (ms ?? 3000);
  for (;;) {
    const event = await tab.next(Math.max(1, deadline - Date.now()));
    if (event.type === 'presence' && event.userId === userId) return event.status;
  }
}

async function signUp(prefix) {
  const { username, email, password } = newUser(prefix);
  const res = await request('POST', '/auth/register', { body: { email, username, password } });
  check(`register ${prefix} → 201`, res.status === 201, `got ${res.status}`);
  if (!res.sid) throw new Error('no session cookie; is the stack running?');
  return { id: res.json.user.id, username, sid: res.sid };
}

async function statusVia(sid, userId) {
  const res = await request('GET', `/chats/${roomId}/members`, { sid });
  return res.json?.members?.find((m) => m.user.id === userId)?.status;
}

async function openTab(user) {
  const tab = await connect({ sid: user.sid });
  if (!tab.ok || (await tab.next()).type !== 'hello') throw new Error('socket did not open');
  return tab;
}

await run('Presence (step 5)', async () => {
  const alice = await signUp('smoke_pa');
  const bob = await signUp('smoke_pb');
  const room = await request('POST', '/rooms', {
    sid: alice.sid,
    body: { name: `smoke_${alice.username.slice(-8)}`, visibility: 'public' },
  });
  roomId = room.json?.chat?.id;
  const joined = await request('POST', `/rooms/${roomId}/join`, { sid: bob.sid });
  check('alice and bob share a room', room.status === 201 && joined.status === 200);

  console.log('Members endpoint');
  check(
    'alice listed as offline before connecting',
    (await statusVia(bob.sid, alice.id)) === 'offline',
  );

  console.log('Online / offline across tabs');
  const watcher = await openTab(bob);
  const tab1 = await openTab(alice);
  check('bob sees alice go online', (await nextPresence(watcher, alice.id)) === 'online');
  check('members endpoint says online', (await statusVia(bob.sid, alice.id)) === 'online');

  const tab2 = await openTab(alice);
  tab1.ws.close(1000, 'done');
  await tab1.closed();
  await sleep(1500); // longer than one sweep
  check('one of two tabs closed → still online', (await statusVia(bob.sid, alice.id)) === 'online');

  if (process.env.SMOKE_AFK) {
    console.log('AFK (waiting ~65 s with no activity)');
    check(
      'alice goes AFK after 60 s idle',
      (await nextPresence(watcher, alice.id, 70_000)) === 'afk',
    );
    tab2.send({ type: 'activity' });
    check(
      'activity brings alice back online',
      (await nextPresence(watcher, alice.id)) === 'online',
    );
  }

  tab2.ws.close(1000, 'done');
  check(
    'last tab closed → bob sees offline',
    (await nextPresence(watcher, alice.id)) === 'offline',
  );

  console.log('Logout');
  const tab3 = await openTab(alice);
  check('alice online again', (await nextPresence(watcher, alice.id)) === 'online');
  const logout = await request('POST', '/auth/logout', { sid: alice.sid });
  check('logout → 204', logout.status === 204, `got ${logout.status}`);
  check('logout → bob sees offline', (await nextPresence(watcher, alice.id)) === 'offline');
  await tab3.closed();
});
