#!/usr/bin/env node
// Smoke test for step 11 (unread counts, mark read, chat.read across tabs).
// Needs Node 22+ (built-in fetch and WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-unread.mjs                  # defaults to http://localhost:3000
//   node scripts/smoke-unread.mjs http://host:port

import { check, connect, newUser, request, run } from './lib/smoke.mjs';

async function signUp(prefix) {
  const user = newUser(prefix);
  const res = await request('POST', '/auth/register', { body: user });
  if (res.status !== 201 || !res.sid) throw new Error(`register ${prefix}: ${res.status}`);
  return { ...user, id: res.json.user.id, sid: res.sid };
}

async function nextOf(tab, type) {
  for (;;) {
    const event = await tab.next();
    if (event.type === type) return event;
  }
}

const unreadOf = async (user, chatId) =>
  (await request('GET', '/chats', { sid: user.sid })).json.chats.find((c) => c.id === chatId)
    ?.unread;

await run('Unread (step 11)', async () => {
  const alice = await signUp('smoke_ua');
  const bob = await signUp('smoke_ub');
  const created = await request('POST', '/rooms', {
    sid: alice.sid,
    body: { name: `unread_${Math.random().toString(36).slice(2, 8)}`, visibility: 'public' },
  });
  const room = created.json.chat.id;

  for (let i = 0; i < 3; i++) {
    await request('POST', `/chats/${room}/messages`, {
      sid: alice.sid,
      body: { body: `old ${i}` },
    });
  }
  await request('POST', `/rooms/${room}/join`, { sid: bob.sid });
  check('joining a room with history starts at 0 unread', (await unreadOf(bob, room)) === 0);

  console.log('Counting');
  for (let i = 0; i < 2; i++) {
    await request('POST', `/chats/${room}/messages`, {
      sid: alice.sid,
      body: { body: `new ${i}` },
    });
  }
  await request('POST', `/chats/${room}/messages`, { sid: bob.sid, body: { body: 'mine' } });
  check('2 from alice count, bob’s own does not', (await unreadOf(bob, room)) === 2);
  check('alice sees bob’s message as 1 unread', (await unreadOf(alice, room)) === 1);

  console.log('Offline messages show as unread on sign-in (R11)');
  await request('POST', '/auth/logout', { sid: bob.sid });
  await request('POST', `/chats/${room}/messages`, { sid: alice.sid, body: { body: 'away' } });
  const login = await request('POST', '/auth/login', {
    body: { email: bob.email, password: bob.password },
  });
  bob.sid = login.sid;
  check('3 unread after signing back in', (await unreadOf(bob, room)) === 3);

  console.log('Mark read');
  const tab1 = await connect({ sid: bob.sid });
  const tab2 = await connect({ sid: bob.sid });
  await tab1.next(); // hello
  await tab2.next(); // hello
  const read = await request('POST', `/chats/${room}/read`, { sid: bob.sid, body: {} });
  check('POST /read → 200', read.status === 200, `got ${read.status}`);
  check('count is 0', (await unreadOf(bob, room)) === 0);
  const e1 = await nextOf(tab1, 'chat.read');
  const e2 = await nextOf(tab2, 'chat.read');
  check('both of bob’s tabs get chat.read', e1.chatId === room && e2.chatId === room);
  const stranger = await signUp('smoke_uc');
  const denied = await request('POST', `/chats/${room}/read`, { sid: stranger.sid, body: {} });
  check('non-member → 404', denied.status === 404, `got ${denied.status}`);
});
