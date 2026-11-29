#!/usr/bin/env node
// Smoke test for step 4 (send → persist → fan-out; history), run in a fresh public room.
// Needs Node 22+ (built-in fetch and WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-chat.mjs                  # defaults to http://localhost:3000
//   node scripts/smoke-chat.mjs http://host:port

import { check, connect, newUser, request, run } from './lib/smoke.mjs';

/** DESIGN.md §3: delivery under 3 s. */
const DELIVERY_BUDGET_MS = 3000;

async function signUp(user) {
  const res = await request('POST', '/auth/register', { body: user });
  if (res.status !== 201 || !res.sid) throw new Error(`register ${user.username}: ${res.status}`);
  return res.sid;
}

/** Waits for message.new with this id on a socket, skipping other events. */
async function waitForMessage(tab, id) {
  for (;;) {
    const event = await tab.next();
    if (event.type === 'message.new' && event.message.id === id) return event.message;
  }
}

await run('Chat messaging (step 4)', async () => {
  const alice = newUser('smoke_alice');
  const bob = newUser('smoke_bob');
  console.log(`test users: ${alice.username}, ${bob.username}`);

  console.log('Setup');
  const aliceSid = await signUp(alice);
  let bobSid = await signUp(bob);
  const roomName = `smoke_${Math.random().toString(36).slice(2, 10)}`;
  const created = await request('POST', '/rooms', {
    sid: aliceSid,
    body: { name: roomName, visibility: 'public' },
  });
  check('alice creates a public room → 201', created.status === 201, `got ${created.status}`);
  const chat = created.json?.chat;
  if (!chat) throw new Error('no room');
  const joined = await request('POST', `/rooms/${chat.id}/join`, { sid: bobSid });
  check('bob joins it → 200', joined.status === 200, `got ${joined.status}`);
  const messagesUrl = `/chats/${chat.id}/messages`;

  const aliceTab = await connect({ sid: aliceSid });
  const bobTab = await connect({ sid: bobSid });
  check('both users connected', aliceTab.ok && bobTab.ok);
  await aliceTab.next(); // hello
  await bobTab.next(); // hello

  console.log('Send → persist → fan-out');
  const text = `hello from ${alice.username} 👋\nsecond line`;
  const started = Date.now();
  const sent = await request('POST', messagesUrl, { sid: aliceSid, body: { body: text } });
  check('POST message → 201', sent.status === 201, `got ${sent.status}`);
  const bobGot = await waitForMessage(bobTab, sent.json.message.id);
  const latency = Date.now() - started;
  check('bob receives message.new live', bobGot.id === sent.json.message.id);
  check(
    `delivered within ${DELIVERY_BUDGET_MS} ms (took ${latency} ms)`,
    latency < DELIVERY_BUDGET_MS,
  );
  check('body arrives unchanged (multiline + emoji)', bobGot.body === text);
  check('author is alice', bobGot.author?.username === alice.username);
  check(
    'sender’s own tab gets it too',
    (await waitForMessage(aliceTab, bobGot.id)).id === bobGot.id,
  );

  const page = await request('GET', messagesUrl, { sid: bobSid });
  check('history → 200', page.status === 200);
  check('message is the newest in history', page.json.messages[0]?.id === bobGot.id);

  console.log('Offline delivery (R11)');
  await request('POST', '/auth/logout', { sid: bobSid });
  check('bob’s socket closes on logout', (await bobTab.closed()).code === 4001);
  const away = await request('POST', messagesUrl, {
    sid: aliceSid,
    body: { body: `while you were away, ${bob.username}` },
  });
  check('alice posts while bob is signed out → 201', away.status === 201);
  const relogin = await request('POST', '/auth/login', {
    body: { email: bob.email, password: bob.password },
  });
  bobSid = relogin.sid;
  const after = await request('GET', messagesUrl, { sid: bobSid });
  check(
    'bob sees it in history after signing back in',
    after.json.messages.some((m) => m.id === away.json.message.id),
  );
  const bobTab2 = await connect({ sid: bobSid });
  await bobTab2.next(); // hello
  const reply = await request('POST', messagesUrl, { sid: bobSid, body: { body: 'back!' } });
  check(
    'bob replies and alice receives it live',
    (await waitForMessage(aliceTab, reply.json.message.id)).id === reply.json.message.id,
  );

  console.log('Paging');
  for (let i = 1; i <= 3; i++) {
    await request('POST', messagesUrl, { sid: aliceSid, body: { body: `paging filler ${i}` } });
  }
  const p1 = await request('GET', `${messagesUrl}?limit=2`, { sid: aliceSid });
  const p2 = await request('GET', `${messagesUrl}?limit=2&before=${p1.json.messages[1].id}`, {
    sid: aliceSid,
  });
  const ids = [...p1.json.messages, ...p2.json.messages].map((m) => m.id);
  check(
    'two pages of 2 are strictly newest → oldest, without overlap',
    ids.length === 4 && ids.every((id, i) => i === 0 || id < ids[i - 1]),
    JSON.stringify(ids),
  );
  check('hasMore is true while older messages exist', p1.json.hasMore === true);

  console.log('Validation and access');
  const over = await request('POST', messagesUrl, {
    sid: aliceSid,
    body: { body: '€'.repeat(1025) }, // 3075 bytes
  });
  check('3075-byte message → 400', over.status === 400, `got ${over.status}`);
  const blank = await request('POST', messagesUrl, { sid: aliceSid, body: { body: '  \n ' } });
  check('blank message → 400', blank.status === 400, `got ${blank.status}`);
  check('history without a session → 401', (await request('GET', messagesUrl)).status === 401);
  check(
    'unknown chat → 404',
    (
      await request('GET', '/chats/00000000-0000-4000-8000-00000000ffff/messages', {
        sid: aliceSid,
      })
    ).status === 404,
  );
});
