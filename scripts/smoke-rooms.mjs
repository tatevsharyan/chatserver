#!/usr/bin/env node
// Smoke test for step 6 (rooms: create, catalog + search, join/leave, private rooms + invites).
// Needs Node 22+ (built-in fetch and WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-rooms.mjs                  # defaults to http://localhost:3000
//   node scripts/smoke-rooms.mjs http://host:port

import { check, connect, newUser, request, run } from './lib/smoke.mjs';

async function signUp(prefix) {
  const user = newUser(prefix);
  const res = await request('POST', '/auth/register', { body: user });
  if (res.status !== 201 || !res.sid) throw new Error(`register ${prefix}: ${res.status}`);
  return { ...user, id: res.json.user.id, sid: res.sid };
}

/** Next event of `type`, skipping others (presence etc.). */
async function nextOf(tab, type) {
  for (;;) {
    const event = await tab.next();
    if (event.type === type) return event;
  }
}

const ids = (res) => (res.json?.chats ?? []).map((c) => c.id);

await run('Rooms (step 6)', async () => {
  const alice = await signUp('smoke_ra');
  const bob = await signUp('smoke_rb');
  const tag = Math.random().toString(36).slice(2, 8);

  console.log('Create');
  const pub = await request('POST', '/rooms', {
    sid: alice.sid,
    body: { name: `pub_${tag}`, description: `smoke ${tag} public`, visibility: 'public' },
  });
  check('public room → 201, alice is owner', pub.status === 201 && pub.json.chat.role === 'owner');
  const priv = await request('POST', '/rooms', {
    sid: alice.sid,
    body: { name: `priv_${tag}`, visibility: 'private' },
  });
  check('private room → 201', priv.status === 201);
  const dup = await request('POST', '/rooms', {
    sid: bob.sid,
    body: { name: `PUB_${tag}`, visibility: 'public' },
  });
  check('same name, other case → 409', dup.status === 409, `got ${dup.status}`);
  const pubId = pub.json.chat.id;
  const privId = priv.json.chat.id;

  console.log('Catalog');
  const found = await request('GET', `/rooms/public?q=${tag}`, { sid: bob.sid });
  const names = found.json.rooms.map((r) => r.name);
  check('search finds the public room', names.includes(`pub_${tag}`), JSON.stringify(names));
  check('search hides the private room', !names.includes(`priv_${tag}`));

  console.log('Join / leave');
  const aliceTab = await connect({ sid: alice.sid });
  await aliceTab.next(); // hello
  const join = await request('POST', `/rooms/${pubId}/join`, { sid: bob.sid });
  check('bob joins the public room → 200', join.status === 200);
  const ev = await nextOf(aliceTab, 'membership');
  check('alice gets membership joined', ev.change === 'joined' && ev.userId === bob.id);
  const post = await request('POST', `/chats/${pubId}/messages`, {
    sid: bob.sid,
    body: { body: 'hi from bob' },
  });
  check('bob can post → 201', post.status === 201);
  const ownerLeave = await request('POST', `/rooms/${pubId}/leave`, { sid: alice.sid });
  check('owner cannot leave (R6) → 403', ownerLeave.status === 403, `got ${ownerLeave.status}`);
  const leave = await request('POST', `/rooms/${pubId}/leave`, { sid: bob.sid });
  check('bob leaves → 204', leave.status === 204);
  const after = await request('GET', `/chats/${pubId}/messages`, { sid: bob.sid });
  check('bob can no longer read → 404', after.status === 404, `got ${after.status}`);

  console.log('Private room');
  const sneak = await request('POST', `/rooms/${privId}/join`, { sid: bob.sid });
  check('join without invitation → 404', sneak.status === 404, `got ${sneak.status}`);
  const inv = await request('POST', `/rooms/${privId}/invites`, {
    sid: alice.sid,
    body: { username: bob.username },
  });
  check('alice invites bob → 204', inv.status === 204, `got ${inv.status}`);
  const pending = await request('GET', '/invites', { sid: bob.sid });
  check(
    'bob sees the invitation',
    pending.json.invitations.some((i) => i.room.id === privId),
  );
  const accept = await request('POST', `/rooms/${privId}/join`, { sid: bob.sid });
  check('bob accepts → 200', accept.status === 200);
  const mine = await request('GET', '/chats', { sid: bob.sid });
  check('private room is in bob’s chat list', ids(mine).includes(privId));
});
