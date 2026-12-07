#!/usr/bin/env node
// The 5-minute demo from DESIGN.md §11, step by step over the API and WebSocket
// (step 17). Each section is a demo beat; follow the same order in two browsers.
// Needs Node 22+ (built-in fetch, FormData, WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-demo.mjs                    # defaults to http://localhost:3000
//   SMOKE_AFK=1 node scripts/smoke-demo.mjs        # also waits ~65 s for AFK
//
// Uses two fresh users ("alice" and "bob" with a random suffix), so it never
// touches the seeded demo accounts.

import { BASE, check, connect, newUser, request, run } from './lib/smoke.mjs';

const tag = Math.random().toString(36).slice(2, 7);

async function signUp(name) {
  const user = newUser(name);
  const res = await request('POST', '/auth/register', { body: user });
  if (res.status !== 201 || !res.sid) throw new Error(`register ${name}: ${res.status}`);
  return { ...user, id: res.json.user.id, sid: res.sid };
}

/** Waits for the next event of `type` (optionally matching `pred`), skipping others. */
async function nextOf(tab, type, pred = () => true, ms) {
  for (;;) {
    const event = await tab.next(ms);
    if (event.type === type && pred(event)) return event;
  }
}

const post = (user, chatId, body, replyToId) =>
  request('POST', `/chats/${chatId}/messages`, {
    sid: user.sid,
    body: { body, ...(replyToId ? { replyToId } : {}) },
  });

/** A tiny "PNG": the server decides images by their first bytes. */
async function postImage(user, chatId) {
  const bytes = new Uint8Array(256);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const form = new FormData();
  form.append('comment', 'pasted screenshot');
  form.append('file', new Blob([bytes], { type: 'image/png' }), 'screenshot.png');
  const res = await fetch(new URL(`/chats/${chatId}/messages`, BASE), {
    method: 'POST',
    headers: { cookie: `sid=${user.sid}`, origin: BASE.origin },
    body: form,
  });
  return { status: res.status, json: await res.json() };
}

const fileStatus = async (user, id) =>
  (await fetch(new URL(`/files/${id}`, BASE), { headers: { cookie: `sid=${user.sid}` } })).status;

await run('Demo script (DESIGN.md §11)', async () => {
  console.log('1. Register alice + bob');
  const alice = await signUp('alice');
  const bob = await signUp('bob');
  check('both registered and signed in', Boolean(alice.sid && bob.sid));
  const aliceTab = await connect({ sid: alice.sid });
  const bobTab = await connect({ sid: bob.sid });
  check('both have a live connection', aliceTab.ok && bobTab.ok);

  console.log('2. alice creates public #general and private #core');
  const general = await request('POST', '/rooms', {
    sid: alice.sid,
    body: { name: `general_${tag}`, description: 'Everyone', visibility: 'public' },
  });
  const core = await request('POST', '/rooms', {
    sid: alice.sid,
    body: { name: `core_${tag}`, visibility: 'private' },
  });
  const generalId = general.json?.chat?.id;
  const coreId = core.json?.chat?.id;
  check('both rooms created', general.status === 201 && core.status === 201);

  console.log('3. bob finds #general in the catalog and joins');
  const catalog = await request('GET', `/rooms/public?q=${tag}`, { sid: bob.sid });
  const names = catalog.json?.rooms?.map((r) => r.name) ?? [];
  check(
    'catalog shows #general, not the private #core',
    names.includes(`general_${tag}`) && !names.includes(`core_${tag}`),
    JSON.stringify(names),
  );
  const joined = await request('POST', `/rooms/${generalId}/join`, { sid: bob.sid });
  check('bob joins #general', joined.status === 200, `got ${joined.status}`);

  console.log('4. Chat: reply, edit, paste an image');
  const hello = await post(alice, generalId, 'Welcome to #general!');
  const seen = await nextOf(bobTab, 'message.new', (e) => e.message.chatId === generalId);
  check('bob sees alice’s message live', seen.message.body === 'Welcome to #general!');
  const reply = await post(bob, generalId, 'Thanks! Glad to be here', hello.json.message.id);
  check(
    'bob replies with a quote of the original',
    reply.status === 201 && reply.json.message.replyTo?.id === hello.json.message.id,
  );
  const edit = await request('PATCH', `/messages/${reply.json.message.id}`, {
    sid: bob.sid,
    body: { body: 'Thanks! Glad to be here 👋' },
  });
  const edited = await nextOf(aliceTab, 'message.edited', (e) => e.message.chatId === generalId);
  check(
    'bob edits it; alice sees “edited” live',
    edit.status === 200 && Boolean(edited.message.editedAt),
  );
  const image = await postImage(bob, generalId);
  const imageId = image.json?.message?.attachments?.[0]?.id;
  check(
    'bob pastes an image; it is an inline image',
    image.status === 201 && image.json.message.attachments[0].isImage === true,
    JSON.stringify(image.json),
  );
  check('alice can open the image', (await fileStatus(alice, imageId)) === 200);

  console.log('5. Presence flips to AFK');
  if (process.env.SMOKE_AFK) {
    console.log('   (waiting ~65 s with bob idle)');
    const afk = await nextOf(
      aliceTab,
      'presence',
      (e) => e.userId === bob.id && e.status === 'afk',
      70_000,
    );
    check('alice sees bob go AFK after 60 s idle', afk.status === 'afk');
    bobTab.send({ type: 'activity' });
    const back = await nextOf(aliceTab, 'presence', (e) => e.userId === bob.id);
    check('bob is back online on activity', back.status === 'online');
  } else {
    console.log('   (skipped; SMOKE_AFK=1 waits ~65 s for it)');
  }

  console.log('6. alice bans bob from #general: bob loses the room and the image');
  const ban = await request('POST', `/rooms/${generalId}/bans/${bob.id}`, { sid: alice.sid });
  const banned = await nextOf(
    bobTab,
    'membership',
    (e) => e.chatId === generalId && e.change === 'banned',
  );
  check('ban → 204, bob is told live', ban.status === 204 && banned.userId === bob.id);
  const bobChats = await request('GET', '/chats', { sid: bob.sid });
  check('#general is gone from bob’s list', !bobChats.json.chats.some((c) => c.id === generalId));
  check(
    'bob can’t read #general or open his own image (404: R7, R8)',
    (await request('GET', `/chats/${generalId}/messages`, { sid: bob.sid })).status === 404 &&
      (await fileStatus(bob, imageId)) === 404,
  );
  check(
    'bob can’t rejoin while banned',
    (await request('POST', `/rooms/${generalId}/join`, { sid: bob.sid })).status === 403,
  );
  check('the image stays for alice', (await fileStatus(alice, imageId)) === 200);

  console.log('7. Friend request + DM');
  const sent = await request('POST', '/friend-requests', {
    sid: alice.sid,
    body: { username: bob.username, text: 'No hard feelings?' },
  });
  const incoming = await nextOf(bobTab, 'friend.request');
  const accepted = await request('POST', `/friend-requests/${incoming.request.id}/accept`, {
    sid: bob.sid,
  });
  check('alice → bob request, bob accepts', sent.status === 201 && accepted.status === 204);
  const dm = await request('POST', `/dms/${bob.id}`, { sid: alice.sid });
  const dmId = dm.json?.chat?.id;
  const hi = await post(alice, dmId, 'Hi bob 👋');
  const dmSeen = await nextOf(bobTab, 'message.new', (e) => e.message.chatId === dmId);
  check('alice DMs bob; he gets it live', hi.status === 201 && dmSeen.message.body === 'Hi bob 👋');

  console.log('8. bob blocks alice: the DM becomes read-only (R5)');
  const block = await request('POST', `/bans/${alice.id}`, { sid: bob.sid });
  check('bob blocks alice', block.status === 204, `got ${block.status}`);
  const tryAlice = await post(alice, dmId, 'still there?');
  const tryBob = await post(bob, dmId, 'bye');
  check('neither can write in the DM any more', tryAlice.status === 403 && tryBob.status === 403);
  const history = await request('GET', `/chats/${dmId}/messages`, { sid: alice.sid });
  check(
    'the history stays visible',
    history.status === 200 && history.json.messages.some((m) => m.body === 'Hi bob 👋'),
  );

  console.log('9. alice deletes #core');
  const del = await request('DELETE', `/rooms/${coreId}`, { sid: alice.sid });
  const aliceChats = await request('GET', '/chats', { sid: alice.sid });
  check(
    '#core is deleted (R9) and gone from her list',
    del.status === 204 && !aliceChats.json.chats.some((c) => c.id === coreId),
  );
  const again = await request('POST', '/rooms', {
    sid: alice.sid,
    body: { name: `core_${tag}`, visibility: 'private' },
  });
  check('its name is free again', again.status === 201, `got ${again.status}`);
});
