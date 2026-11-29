// Shared helpers for the Node smoke scripts (Node 22+: built-in fetch and WebSocket).

export const BASE = new URL(process.argv[2] ?? 'http://localhost:3000');
const WS_URL = new URL('/ws', BASE);
WS_URL.protocol = BASE.protocol === 'https:' ? 'wss:' : 'ws:';
const TIMEOUT_MS = 3000;

let passed = 0;
let failed = 0;
const sockets = [];

export function check(name, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` (${detail})` : ''}`);
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fresh, unique test user. */
export function newUser(prefix) {
  const username = `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
  return { username, email: `${username}@example.com`, password: 'smoke-password-1' };
}

/**
 * Sends a request. A body is sent as JSON. Returns { status, json, sid },
 * where sid is the session cookie the response set, if any.
 */
export async function request(method, path, { body, sid } = {}) {
  const res = await fetch(new URL(path, BASE), {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(sid ? { cookie: `sid=${sid}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith('sid='));
  const text = await res.text();
  return {
    status: res.status,
    json: text ? JSON.parse(text) : undefined,
    sid: cookie?.split(';')[0].slice('sid='.length),
  };
}

export function withTimeout(promise, what, ms = TIMEOUT_MS) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms),
    ),
  ]);
}

/**
 * Opens a socket. Resolves once it opens or fails ({ ok }). Every event and
 * the close are recorded, so checks can wait for them later.
 */
export async function connect({ sid, origin } = {}) {
  const headers = {};
  if (sid) headers.cookie = `sid=${sid}`;
  if (origin) headers.origin = origin;
  const ws = new WebSocket(WS_URL, { headers });
  sockets.push(ws);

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

  const next = (ms = TIMEOUT_MS) =>
    events.length
      ? Promise.resolve(events.shift())
      : withTimeout(new Promise((r) => waiting.push(r)), 'next event', ms);
  const send = (value) => ws.send(typeof value === 'string' ? value : JSON.stringify(value));

  const ok = await withTimeout(
    new Promise((resolve) => {
      ws.onopen = () => resolve(true);
      ws.onerror = () => resolve(false);
    }),
    'open',
  );
  return { ok, ws, next, send, closed: () => withTimeout(closed, 'close') };
}

/** Runs the checks, closes leftover sockets, prints the tally and exits. */
export async function run(title, main) {
  console.log(`${title}   target: ${BASE.origin}`);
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
}
