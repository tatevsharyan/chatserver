#!/usr/bin/env node
// Smoke test for Stage 1, step 3 (WebSocket auth from the session cookie).
// Needs Node 22+ (built-in fetch and WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-ws.mjs                    # defaults to http://localhost:3000
//   node scripts/smoke-ws.mjs http://host:port

const BASE = new URL(process.argv[2] ?? 'http://localhost:3000');
const WS_URL = new URL('/ws', BASE);
WS_URL.protocol = BASE.protocol === 'https:' ? 'wss:' : 'ws:';
const SESSION_ENDED = 4001;
const TIMEOUT_MS = 3000;

const username = `smoke_ws_${Math.random().toString(36).slice(2, 10)}`;
const email = `${username}@example.com`;
const password = 'smoke-password-1';

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` (${detail})` : ''}`);
  }
}

/** POSTs JSON and returns { status, sid } where sid is the new session cookie, if any. */
async function post(path, body, sid) {
  const res = await fetch(new URL(path, BASE), {
    method: 'POST',
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(sid ? { cookie: `sid=${sid}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith('sid='));
  return { status: res.status, sid: cookie?.split(';')[0].slice('sid='.length) };
}

/**
 * Opens a socket. Resolves once it opens or fails. Every event and the close
 * are recorded, so checks can wait for them later.
 */
function connect({ sid, origin } = {}) {
  const headers = {};
  if (sid) headers.cookie = `sid=${sid}`;
  if (origin) headers.origin = origin;
  const ws = new WebSocket(WS_URL, { headers });

  const events = [];
  const waiting = [];
  let resolveClosed;
  const closed = new Promise((r) => (resolveClosed = r));

  ws.onmessage = (msg) => {
    const event = JSON.parse(String(msg.data));
    const waiter = waiting.shift();
    if (waiter) waiter(event);
    else events.push(event);
  };
  ws.onclose = (e) => resolveClosed({ code: e.code, reason: e.reason });

  const next = () =>
    events.length
      ? Promise.resolve(events.shift())
      : withTimeout(new Promise((r) => waiting.push(r)), 'next event');
  const send = (value) => ws.send(typeof value === 'string' ? value : JSON.stringify(value));

  const opened = new Promise((resolve) => {
    ws.onopen = () => resolve(true);
    ws.onerror = () => resolve(false);
  });
  return withTimeout(opened, 'open').then((ok) => ({
    ok,
    ws,
    next,
    send,
    closed: () => withTimeout(closed, 'close'),
  }));
}

function withTimeout(promise, what) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), TIMEOUT_MS),
    ),
  ]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sockets = [];

async function main() {
  console.log(`Target: ${BASE.origin}   test user: ${username}`);

  console.log('Setup');
  const reg = await post('/auth/register', { email, username, password });
  check('register → 201', reg.status === 201, `got ${reg.status}`);
  const sidA = reg.sid;
  const loginB = await post('/auth/login', { email, password });
  check('second session (browser B) → 200', loginB.status === 200, `got ${loginB.status}`);
  const sidB = loginB.sid;
  if (!sidA || !sidB) throw new Error('no session cookies; is the stack running?');

  console.log('Handshake');
  const noCookie = await connect();
  check('no cookie → rejected', !noCookie.ok);
  const badCookie = await connect({ sid: 'not-a-real-token' });
  check('unknown cookie → rejected', !badCookie.ok);
  const foreign = await connect({ sid: sidA, origin: 'http://evil.example' });
  check('valid cookie from a foreign Origin → rejected', !foreign.ok);
  const sameHost = await connect({ sid: sidA, origin: BASE.origin });
  sockets.push(sameHost.ws);
  check('valid cookie from the same Origin → open', sameHost.ok);
  if (sameHost.ok) sameHost.ws.close();

  const a1 = await connect({ sid: sidA });
  sockets.push(a1.ws);
  check('browser A, tab 1 → open', a1.ok);
  const hello = a1.ok ? await a1.next() : null;
  check('first event is hello', hello?.type === 'hello', JSON.stringify(hello));
  check('hello names the signed-in user', hello?.user?.username === username);

  const a2 = await connect({ sid: sidA });
  sockets.push(a2.ws);
  check('browser A, tab 2 → open', a2.ok && (await a2.next()).type === 'hello');
  const b1 = await connect({ sid: sidB });
  sockets.push(b1.ws);
  check('browser B, tab 1 → open', b1.ok && (await b1.next()).type === 'hello');

  console.log('Client events');
  a1.send('{not json');
  check('invalid JSON → error event', (await a1.next()).error === 'invalid_json');
  a1.send({ type: 'launch-rockets' });
  check('unknown event → error event', (await a1.next()).error === 'invalid_event');
  a1.send({ type: 'activity' });
  await sleep(200);
  check('activity accepted, socket still open', a1.ws.readyState === WebSocket.OPEN);

  console.log("Logout closes only this session's sockets (R2)");
  const logout = await post('/auth/logout', undefined, sidA);
  check('logout browser A → 204', logout.status === 204, `got ${logout.status}`);
  const closeA1 = await a1.closed();
  const closeA2 = await a2.closed();
  check(
    `tab A1 closed with ${SESSION_ENDED}`,
    closeA1.code === SESSION_ENDED,
    `got ${closeA1.code}`,
  );
  check(
    `tab A2 closed with ${SESSION_ENDED}`,
    closeA2.code === SESSION_ENDED,
    `got ${closeA2.code}`,
  );
  await sleep(200);
  check('browser B tab still open', b1.ws.readyState === WebSocket.OPEN);
  const again = await connect({ sid: sidA });
  check('ended session can no longer connect', !again.ok);

  b1.ws.close(1000, 'done');
  const closeB = await b1.closed();
  check('browser B closes cleanly (1000)', closeB.code === 1000, `got ${closeB.code}`);
}

try {
  await main();
} catch (err) {
  failed++;
  console.log(`  FAIL  ${err.message}`);
} finally {
  for (const ws of sockets) if (ws.readyState === WebSocket.OPEN) ws.close();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
