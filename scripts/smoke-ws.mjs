#!/usr/bin/env node
// Smoke test for Stage 1, step 3 (WebSocket auth from the session cookie).
// Needs Node 22+ (built-in fetch and WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-ws.mjs                    # defaults to http://localhost:3000
//   node scripts/smoke-ws.mjs http://host:port

import { BASE, check, connect, newUser, request, run, sleep } from './lib/smoke.mjs';

const SESSION_ENDED = 4001;

/** Next error event, skipping broadcasts (presence, messages) from other users. */
async function nextError(tab) {
  for (;;) {
    const event = await tab.next();
    if (event.type === 'error') return event;
  }
}

await run('WebSocket auth (step 3)', async () => {
  const { username, email, password } = newUser('smoke_ws');
  console.log(`test user: ${username}`);

  console.log('Setup');
  const reg = await request('POST', '/auth/register', { body: { email, username, password } });
  check('register → 201', reg.status === 201, `got ${reg.status}`);
  const sidA = reg.sid;
  const loginB = await request('POST', '/auth/login', { body: { email, password } });
  check('second session (browser B) → 200', loginB.status === 200, `got ${loginB.status}`);
  const sidB = loginB.sid;
  if (!sidA || !sidB) throw new Error('no session cookies; is the stack running?');

  console.log('Handshake');
  check('no cookie → rejected', !(await connect()).ok);
  check('unknown cookie → rejected', !(await connect({ sid: 'not-a-real-token' })).ok);
  check(
    'valid cookie from a foreign Origin → rejected',
    !(await connect({ sid: sidA, origin: 'http://evil.example' })).ok,
  );
  const sameHost = await connect({ sid: sidA, origin: BASE.origin });
  check('valid cookie from the same Origin → open', sameHost.ok);
  if (sameHost.ok) sameHost.ws.close();

  const a1 = await connect({ sid: sidA });
  check('browser A, tab 1 → open', a1.ok);
  const hello = a1.ok ? await a1.next() : null;
  check('first event is hello', hello?.type === 'hello', JSON.stringify(hello));
  check('hello names the signed-in user', hello?.user?.username === username);

  const a2 = await connect({ sid: sidA });
  check('browser A, tab 2 → open', a2.ok && (await a2.next()).type === 'hello');
  const b1 = await connect({ sid: sidB });
  check('browser B, tab 1 → open', b1.ok && (await b1.next()).type === 'hello');

  console.log('Client events');
  a1.send('{not json');
  check('invalid JSON → error event', (await nextError(a1)).error === 'invalid_json');
  a1.send({ type: 'launch-rockets' });
  check('unknown event → error event', (await nextError(a1)).error === 'invalid_event');
  a1.send({ type: 'activity' });
  await sleep(200);
  check('activity accepted, socket still open', a1.ws.readyState === WebSocket.OPEN);

  console.log("Logout closes only this session's sockets (R2)");
  const logout = await request('POST', '/auth/logout', { sid: sidA });
  check('logout browser A → 204', logout.status === 204, `got ${logout.status}`);
  for (const [name, tab] of [
    ['A1', a1],
    ['A2', a2],
  ]) {
    const { code } = await tab.closed();
    check(`tab ${name} closed with ${SESSION_ENDED}`, code === SESSION_ENDED, `got ${code}`);
  }
  await sleep(200);
  check('browser B tab still open', b1.ws.readyState === WebSocket.OPEN);
  check('ended session can no longer connect', !(await connect({ sid: sidA })).ok);

  b1.ws.close(1000, 'done');
  const closeB = await b1.closed();
  check('browser B closes cleanly (1000)', closeB.code === 1000, `got ${closeB.code}`);
});
