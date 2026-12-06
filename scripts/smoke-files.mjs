#!/usr/bin/env node
// Smoke test for step 12 (attachments: upload, limits, inline images, R8).
// Needs Node 22+ (built-in fetch, FormData, WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-files.mjs                  # defaults to http://localhost:3000
//   node scripts/smoke-files.mjs http://host:port
//
// Prints the stored path of the uploaded image, so you can check the volume:
//   docker compose exec app ls -l /data/files/<chat_id>/

import { BASE, check, connect, newUser, request, run } from './lib/smoke.mjs';

async function signUp(prefix) {
  const user = newUser(prefix);
  const res = await request('POST', '/auth/register', { body: user });
  if (res.status !== 201 || !res.sid) throw new Error(`register ${prefix}: ${res.status}`);
  return { ...user, id: res.json.user.id, sid: res.sid };
}

/** A tiny PNG-looking file of `size` bytes (real PNG signature, zero padding). */
function png(size) {
  const b = new Uint8Array(size);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return b;
}

async function upload(sid, chatId, bytes, filename, comment) {
  const form = new FormData();
  if (comment) form.append('comment', comment);
  form.append('file', new Blob([bytes]), filename);
  const res = await fetch(new URL(`/chats/${chatId}/messages`, BASE), {
    method: 'POST',
    headers: { cookie: `sid=${sid}` },
    body: form,
  });
  return { status: res.status, json: await res.json() };
}

const download = (sid, id, query = '') =>
  fetch(new URL(`/files/${id}${query}`, BASE), { headers: { cookie: `sid=${sid}` } });

async function nextOf(tab, type) {
  for (;;) {
    const event = await tab.next();
    if (event.type === type) return event;
  }
}

await run('Attachments (step 12)', async () => {
  const alice = await signUp('smoke_fa');
  const bob = await signUp('smoke_fb');
  const created = await request('POST', '/rooms', {
    sid: alice.sid,
    body: { name: `files_${Math.random().toString(36).slice(2, 8)}`, visibility: 'public' },
  });
  const room = created.json.chat.id;
  await request('POST', `/rooms/${room}/join`, { sid: bob.sid });
  const bobTab = await connect({ sid: bob.sid });
  await bobTab.next(); // hello

  console.log('Upload');
  const image = png(2048);
  const up = await upload(alice.sid, room, image, 'screenshot.png', 'look at this');
  check('image upload → 201', up.status === 201, `got ${up.status}`);
  const att = up.json.message?.attachments?.[0];
  check('sniffed as an image', att?.isImage === true);
  check('comment saved', att?.comment === 'look at this');
  const ev = await nextOf(bobTab, 'message.new');
  check('bob gets message.new with the attachment', ev.message.attachments[0]?.id === att.id);
  console.log(`  stored as /data/files/${room}/${att.id}`);

  const doc = await upload(alice.sid, room, new TextEncoder().encode('plain text'), 'notes.png');
  check(
    'text named .png is a file, not an image',
    doc.json.message?.attachments?.[0]?.isImage === false,
  );

  console.log('Limits');
  const big = await upload(alice.sid, room, png(3 * 1024 * 1024 + 1), 'big.png');
  check('image over 3 MB → 413', big.status === 413, `got ${big.status}`);

  console.log('Download');
  const inline = await download(bob.sid, att.id, '?inline=1');
  const bytes = new Uint8Array(await inline.arrayBuffer());
  check('bob downloads it inline → 200', inline.status === 200);
  check('served as image/png', inline.headers.get('content-type') === 'image/png');
  check(
    'bytes are identical',
    bytes.length === image.length && bytes.every((v, i) => v === image[i]),
  );
  const plain = await download(bob.sid, doc.json.message.attachments[0].id, '?inline=1');
  check(
    'non-image is always a download',
    plain.headers.get('content-disposition')?.startsWith('attachment;') &&
      plain.headers.get('content-type') === 'application/octet-stream',
  );

  console.log('R8: access follows current membership');
  await request('POST', `/rooms/${room}/bans/${bob.id}`, { sid: alice.sid });
  const denied = await download(bob.sid, att.id);
  check('banned bob → 404', denied.status === 404, `got ${denied.status}`);
  const owner = await download(alice.sid, att.id);
  check('file still there for alice → 200', owner.status === 200);
});
