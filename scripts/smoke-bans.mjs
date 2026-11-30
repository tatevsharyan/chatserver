#!/usr/bin/env node
// Smoke test for step 8 (room bans: remove = ban, ban list, unban, live effect).
// Needs Node 22+ (built-in fetch and WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-bans.mjs                  # defaults to http://localhost:3000
//   node scripts/smoke-bans.mjs http://host:port

import { check, connect, newUser, request, run, sleep } from './lib/smoke.mjs';

async function signUp(prefix) {
  const user = newUser(prefix);
  const res = await request('POST', '/auth/register', { body: user });
  if (res.status !== 201 || !res.sid) throw new Error(`register ${prefix}: ${res.status}`);
  return { ...user, id: res.json.user.id, sid: res.sid };
}

/** Next event matching `pred`, skipping others; null if none arrives in time. */
async function nextWhere(tab, pred, ms = 3000) {
  const deadline = Date.now() + ms;
  try {
    for (;;) {
      const event = await tab.next(Math.max(1, deadline - Date.now()));
      if (pred(event)) return event;
    }
  } catch {
    return null;
  }
}

await run('Room bans (step 8)', async () => {
  const owner = await signUp('smoke_bo');
  const admin = await signUp('smoke_ba');
  const member = await signUp('smoke_bm');
  const tag = Math.random().toString(36).slice(2, 8);

  const created = await request('POST', '/rooms', {
    sid: owner.sid,
    body: { name: `bans_${tag}`, visibility: 'public' },
  });
  const room = created.json.chat.id;
  await request('POST', `/rooms/${room}/join`, { sid: admin.sid });
  await request('POST', `/rooms/${room}/join`, { sid: member.sid });
  await request('POST', `/rooms/${room}/admins/${admin.id}`, { sid: owner.sid });

  console.log('Permissions');
  const memberBans = await request('POST', `/rooms/${room}/bans/${admin.id}`, { sid: member.sid });
  check('member cannot ban → 403', memberBans.status === 403, `got ${memberBans.status}`);
  const adminBansOwner = await request('POST', `/rooms/${room}/bans/${owner.id}`, {
    sid: admin.sid,
  });
  check('nobody can ban the owner (R6) → 403', adminBansOwner.status === 403);

  console.log('Ban takes effect live');
  const tab1 = await connect({ sid: member.sid });
  const tab2 = await connect({ sid: member.sid });
  await tab1.next(); // hello
  await tab2.next(); // hello
  const banned = await request('POST', `/rooms/${room}/bans/${member.id}`, { sid: admin.sid });
  check('admin bans a plain member → 204', banned.status === 204, `got ${banned.status}`);
  const isBan = (e) => e.type === 'membership' && e.change === 'banned' && e.chatId === room;
  check('tab 1 is told at once', !!(await nextWhere(tab1, isBan)));
  check('tab 2 is told at once', !!(await nextWhere(tab2, isBan)));

  const msg = await request('POST', `/chats/${room}/messages`, {
    sid: owner.sid,
    body: { body: 'after the ban' },
  });
  await sleep(300);
  const leaked = await nextWhere(tab1, (e) => e.type === 'message.new', 500);
  check('room messages no longer reach the banned user', msg.status === 201 && !leaked);
  const read = await request('GET', `/chats/${room}/messages`, { sid: member.sid });
  check('history → 404', read.status === 404, `got ${read.status}`);

  console.log('Ban list');
  const list = await request('GET', `/rooms/${room}/bans`, { sid: owner.sid });
  check(
    'ban list shows who banned',
    list.json.bans[0]?.user.id === member.id && list.json.bans[0]?.bannedBy?.id === admin.id,
  );

  console.log('R7: no rejoin until unbanned');
  const rejoin = await request('POST', `/rooms/${room}/join`, { sid: member.sid });
  check('rejoin → 403', rejoin.status === 403, `got ${rejoin.status}`);
  const cat = await request('GET', `/rooms/public?q=${tag}`, { sid: member.sid });
  check('catalog marks the room as banned', cat.json.rooms[0]?.banned === true);
  const unban = await request('DELETE', `/rooms/${room}/bans/${member.id}`, { sid: admin.sid });
  check('admin unbans → 204', unban.status === 204);
  const again = await request('POST', `/rooms/${room}/join`, { sid: member.sid });
  check('rejoin after unban → 200', again.status === 200, `got ${again.status}`);
});
