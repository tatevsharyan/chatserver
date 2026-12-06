#!/usr/bin/env node
// Smoke test for step 14 (delete room R9, delete account R10/Q5).
// Needs Node 22+ (built-in fetch, FormData, WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-delete.mjs                  # defaults to http://localhost:3000
//   node scripts/smoke-delete.mjs http://host:port
//
// Prints the chat ids whose /data/files/<chat_id>/ directories must be gone:
//   docker compose exec app ls /data/files/<chat_id>   # → No such file or directory

import { BASE, check, connect, newUser, request, run } from './lib/smoke.mjs';

async function signUp(prefix) {
  const user = newUser(prefix);
  const res = await request('POST', '/auth/register', { body: user });
  if (res.status !== 201 || !res.sid) throw new Error(`register ${prefix}: ${res.status}`);
  return { ...user, id: res.json.user.id, sid: res.sid };
}

async function upload(sid, chatId, name) {
  const form = new FormData();
  form.append('file', new Blob([new TextEncoder().encode(`contents of ${name}`)]), name);
  const res = await fetch(new URL(`/chats/${chatId}/messages`, BASE), {
    method: 'POST',
    headers: { cookie: `sid=${sid}` },
    body: form,
  });
  return (await res.json()).message.attachments[0].id;
}

const tag = () => Math.random().toString(36).slice(2, 8);
const room = async (owner, name) =>
  (await request('POST', '/rooms', { sid: owner.sid, body: { name, visibility: 'public' } })).json
    .chat.id;

async function nextOf(tab, type) {
  for (;;) {
    const event = await tab.next();
    if (event.type === type) return event;
  }
}

await run('Delete room and account (step 14)', async () => {
  const alice = await signUp('smoke_da');
  const bob = await signUp('smoke_db');

  console.log('Delete room (R9)');
  const doomed = await room(alice, `doomed_${tag()}`);
  await request('POST', `/rooms/${doomed}/join`, { sid: bob.sid });
  const fileId = await upload(bob.sid, doomed, 'a.txt');
  const bobTab = await connect({ sid: bob.sid });
  await bobTab.next(); // hello
  const byBob = await request('DELETE', `/rooms/${doomed}`, { sid: bob.sid });
  check('a member cannot delete the room → 403', byBob.status === 403, `got ${byBob.status}`);
  const del = await request('DELETE', `/rooms/${doomed}`, { sid: alice.sid });
  check('owner deletes it → 204', del.status === 204, `got ${del.status}`);
  const ev = await nextOf(bobTab, 'membership');
  check('bob is told: room_deleted', ev.change === 'room_deleted' && ev.chatId === doomed);
  const file = await fetch(new URL(`/files/${fileId}`, BASE), {
    headers: { cookie: `sid=${alice.sid}` },
  });
  check('its file is gone → 404', file.status === 404);
  console.log(`  check: /data/files/${doomed} must not exist`);

  console.log('Delete account (R10, Q5)');
  const owned = await room(alice, `owned_${tag()}`);
  await upload(alice.sid, owned, 'b.txt');
  const bobs = await room(bob, `bobs_${tag()}`);
  await request('POST', `/rooms/${bobs}/join`, { sid: alice.sid });
  await request('POST', `/chats/${bobs}/messages`, {
    sid: alice.sid,
    body: { body: 'alice was here' },
  });
  const wrong = await request('DELETE', '/me', { sid: alice.sid, body: { password: 'nope' } });
  check('wrong password → 403', wrong.status === 403, `got ${wrong.status}`);
  const gone = await request('DELETE', '/me', {
    sid: alice.sid,
    body: { password: alice.password },
  });
  check('delete account → 204', gone.status === 204, `got ${gone.status}`);
  console.log(`  check: /data/files/${owned} must not exist`);

  const me = await request('GET', '/me', { sid: alice.sid });
  check('her session is gone → 401', me.status === 401);
  const catalog = await request('GET', `/rooms/public`, { sid: bob.sid });
  check('her owned room is gone', !catalog.json.rooms.some((r) => r.id === owned));
  const history = await request('GET', `/chats/${bobs}/messages`, { sid: bob.sid });
  const kept = history.json.messages.find((m) => m.body === 'alice was here');
  check('her message in bob’s room stays, as "deleted user"', kept && kept.author === null);
  const reuse = await request('POST', '/auth/register', {
    body: { email: alice.email, username: alice.username, password: 'another-password' },
  });
  check('her username and email are free again', reuse.status === 201, `got ${reuse.status}`);
});
