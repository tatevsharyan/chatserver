#!/usr/bin/env node
// Smoke test for step 10 (friends, user bans, DMs: R4, R5).
// Needs Node 22+ (built-in fetch and WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-friends.mjs                  # defaults to http://localhost:3000
//   node scripts/smoke-friends.mjs http://host:port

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

const post = (user, chatId, body) =>
  request('POST', `/chats/${chatId}/messages`, { sid: user.sid, body: { body } });

await run('Friends and DMs (step 10)', async () => {
  const alice = await signUp('smoke_fa');
  const bob = await signUp('smoke_fb');

  console.log('R4: no DM before friendship');
  const early = await request('POST', `/dms/${bob.id}`, { sid: alice.sid });
  check('DM with a non-friend → 403', early.status === 403, `got ${early.status}`);

  console.log('Friend request');
  const bobTab = await connect({ sid: bob.sid });
  await bobTab.next(); // hello
  const sent = await request('POST', '/friend-requests', {
    sid: alice.sid,
    body: { username: bob.username, text: 'hi from smoke' },
  });
  check('alice → bob request → 201', sent.status === 201, `got ${sent.status}`);
  const ev = await nextOf(bobTab, 'friend.request');
  check('bob gets friend.request live', ev.request.user.id === alice.id);
  const accept = await request('POST', `/friend-requests/${ev.request.id}/accept`, {
    sid: bob.sid,
  });
  check('bob accepts → 204', accept.status === 204, `got ${accept.status}`);
  const friends = await request('GET', '/friends', { sid: alice.sid });
  check(
    'alice lists bob as a friend',
    friends.json.friends.some((f) => f.user.id === bob.id),
  );

  console.log('DM');
  const dm = await request('POST', `/dms/${bob.id}`, { sid: alice.sid });
  check('alice opens the DM → 201', dm.status === 201, `got ${dm.status}`);
  const dmId = dm.json.chat.id;
  const again = await request('POST', `/dms/${alice.id}`, { sid: bob.sid });
  check('bob gets the same DM', again.json.chat.id === dmId);
  const hi = await post(alice, dmId, 'hello bob');
  check('alice posts → 201', hi.status === 201);
  const got = await nextOf(bobTab, 'message.new');
  check('bob receives it live', got.message.id === hi.json.message.id);

  console.log('R5: user ban freezes the DM');
  const ban = await request('POST', `/bans/${alice.id}`, { sid: bob.sid });
  check('bob blocks alice → 204', ban.status === 204);
  const afterBan = await request('GET', '/friends', { sid: alice.sid });
  check('friendship is gone', afterBan.json.friends.length === 0);
  const blockedPost = await post(alice, dmId, 'still there?');
  check('alice can no longer post → 403', blockedPost.status === 403, `got ${blockedPost.status}`);
  const bobPost = await post(bob, dmId, 'bye');
  check('bob cannot post either → 403', bobPost.status === 403);
  const history = await request('GET', `/chats/${dmId}/messages`, { sid: alice.sid });
  check(
    'history stays visible (read-only)',
    history.status === 200 && history.json.messages.some((m) => m.id === hi.json.message.id),
  );
  const chats = await request('GET', '/chats', { sid: alice.sid });
  const summary = chats.json.chats.find((c) => c.id === dmId);
  check('chat list marks the DM read-only', summary?.dm?.canPost === false);
  const retry = await request('POST', '/friend-requests', {
    sid: alice.sid,
    body: { username: bob.username },
  });
  check('blocked: new request refused → 403', retry.status === 403, `got ${retry.status}`);
});
