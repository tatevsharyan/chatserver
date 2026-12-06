#!/usr/bin/env node
// Smoke test for step 13 (replies, edit with "edited", delete by author/admin).
// Needs Node 22+ (built-in fetch and WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-messages.mjs                  # defaults to http://localhost:3000
//   node scripts/smoke-messages.mjs http://host:port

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

await run('Replies, edit, delete (step 13)', async () => {
  const owner = await signUp('smoke_mo');
  const member = await signUp('smoke_mm');
  const other = await signUp('smoke_mx');
  const created = await request('POST', '/rooms', {
    sid: owner.sid,
    body: { name: `msgs_${Math.random().toString(36).slice(2, 8)}`, visibility: 'public' },
  });
  const room = created.json.chat.id;
  await request('POST', `/rooms/${room}/join`, { sid: member.sid });
  await request('POST', `/rooms/${room}/join`, { sid: other.sid });
  const url = `/chats/${room}/messages`;
  const ownerTab = await connect({ sid: owner.sid });
  await ownerTab.next(); // hello

  console.log('Reply');
  const q = await request('POST', url, { sid: member.sid, body: { body: 'When is the demo?' } });
  const a = await request('POST', url, {
    sid: owner.sid,
    body: { body: 'At five.', replyToId: q.json.message.id },
  });
  check('reply → 201', a.status === 201, `got ${a.status}`);
  check(
    'reply quotes the original',
    a.json.message.replyTo?.preview === 'When is the demo?' &&
      a.json.message.replyTo?.author?.id === member.id,
  );

  console.log('Edit');
  const byOther = await request('PATCH', `/messages/${q.json.message.id}`, {
    sid: owner.sid,
    body: { body: 'hijack' },
  });
  check('owner cannot edit someone else’s message → 403', byOther.status === 403);
  const edited = await request('PATCH', `/messages/${q.json.message.id}`, {
    sid: member.sid,
    body: { body: 'When exactly is the demo?' },
  });
  check(
    'author edits → 200, marked edited',
    edited.status === 200 && !!edited.json.message.editedAt,
  );
  const ev = await nextOf(ownerTab, 'message.edited');
  check('room gets message.edited live', ev.message.body === 'When exactly is the demo?');

  console.log('Delete');
  const x = await request('POST', url, { sid: other.sid, body: { body: 'spam' } });
  const byMember = await request('DELETE', `/messages/${x.json.message.id}`, { sid: member.sid });
  check('member cannot delete others’ messages → 403', byMember.status === 403);
  const byOwner = await request('DELETE', `/messages/${x.json.message.id}`, { sid: owner.sid });
  check('owner deletes any message → 204', byOwner.status === 204);
  const gone = await nextOf(ownerTab, 'message.deleted');
  check('room gets message.deleted live', gone.messageId === x.json.message.id);

  const own = await request('DELETE', `/messages/${q.json.message.id}`, { sid: member.sid });
  check('author deletes own → 204', own.status === 204);
  const page = await request('GET', url, { sid: other.sid });
  const reply = page.json.messages.find((m) => m.id === a.json.message.id);
  check('the reply now says "message deleted"', reply?.replyTo?.deleted === true);
});
