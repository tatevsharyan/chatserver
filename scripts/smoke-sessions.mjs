#!/usr/bin/env node
// Smoke test for step 15 (sessions screen, password change, password reset by e-mail).
// Needs Node 22+ (built-in fetch, WebSocket); no npm install. Reads the reset
// e-mail from Mailpit's API.
//
//   docker compose up --build -d
//   node scripts/smoke-sessions.mjs                                   # app :3000, Mailpit :8025
//   node scripts/smoke-sessions.mjs http://host:port http://host:8025

import { check, connect, newUser, request, run, sleep } from './lib/smoke.mjs';

const MAILPIT = new URL(process.argv[3] ?? 'http://localhost:8025');

async function signUp(prefix) {
  const user = newUser(prefix);
  const res = await request('POST', '/auth/register', { body: user });
  if (res.status !== 201 || !res.sid) throw new Error(`register ${prefix}: ${res.status}`);
  return { ...user, id: res.json.user.id, sid: res.sid };
}
const login = (user, password = user.password) =>
  request('POST', '/auth/login', { body: { email: user.email, password } });
const signedIn = async (sid) => (await request('GET', '/me', { sid })).status === 200;

/** Waits for a mail to `email` in Mailpit and returns its text body. */
async function mailTo(email) {
  for (let i = 0; i < 20; i++) {
    const search = new URL('/api/v1/search', MAILPIT);
    search.searchParams.set('query', `to:"${email}"`);
    const found = await (await fetch(search)).json();
    const id = found.messages?.[0]?.ID;
    if (id) return (await (await fetch(new URL(`/api/v1/message/${id}`, MAILPIT))).json()).Text;
    await sleep(250);
  }
  throw new Error(`no e-mail to ${email} in Mailpit at ${MAILPIT.origin}`);
}
const mailCount = async (email) => {
  const search = new URL('/api/v1/search', MAILPIT);
  search.searchParams.set('query', `to:"${email}"`);
  return (await (await fetch(search)).json()).messages_count;
};

await run('Step 15 smoke: sessions, password change, password reset', async () => {
  // ---- sessions ----
  const alice = await signUp('sess');
  const second = (await login(alice)).sid;
  const list = await request('GET', '/sessions', { sid: alice.sid });
  check(
    'GET /sessions lists both browsers, one marked current',
    list.status === 200 &&
      list.json.sessions.length === 2 &&
      list.json.sessions.filter((s) => s.current).length === 1,
    JSON.stringify(list.json),
  );

  const otherTab = await connect({ sid: second });
  const hereTab = await connect({ sid: alice.sid });
  const otherId = list.json.sessions.find((s) => !s.current).id;
  const revoked = await request('DELETE', `/sessions/${otherId}`, { sid: alice.sid });
  const closed = await otherTab.closed();
  check(
    'revoke another session → 204, its tab closed with 4001',
    revoked.status === 204 && closed.code === 4001,
  );
  check(
    'revoked session is signed out, this one is not (R2)',
    !(await signedIn(second)) && (await signedIn(alice.sid)),
  );
  check('this tab stays open', hereTab.ws.readyState === WebSocket.OPEN);

  const bob = await signUp('sess');
  const bobId = (await request('GET', '/sessions', { sid: bob.sid })).json.sessions[0].id;
  check(
    "someone else's session → 404",
    (await request('DELETE', `/sessions/${bobId}`, { sid: alice.sid })).status === 404 &&
      (await signedIn(bob.sid)),
  );

  const s2 = (await login(alice)).sid;
  const s3 = (await login(alice)).sid;
  const others = await request('POST', '/sessions/revoke-others', { sid: alice.sid });
  check(
    'sign out all other sessions keeps only this one',
    others.json?.revoked === 2 &&
      !(await signedIn(s2)) &&
      !(await signedIn(s3)) &&
      (await signedIn(alice.sid)),
    JSON.stringify(others.json),
  );

  // ---- password change ----
  const s4 = (await login(alice)).sid;
  const wrong = await request('POST', '/auth/password/change', {
    sid: alice.sid,
    body: { currentPassword: 'not-the-password', newPassword: 'changed-password-1' },
  });
  check('change with a wrong current password → 403', wrong.status === 403);
  const changed = await request('POST', '/auth/password/change', {
    sid: alice.sid,
    body: { currentPassword: alice.password, newPassword: 'changed-password-1' },
  });
  check(
    'change → 204, other session signed out, this one kept',
    changed.status === 204 && !(await signedIn(s4)) && (await signedIn(alice.sid)),
  );
  check(
    'old password refused, new one works',
    (await login(alice)).status === 401 &&
      (await login(alice, 'changed-password-1')).status === 200,
  );

  // ---- password reset ----
  const unknown = await request('POST', '/auth/password/forgot', {
    body: { email: `nobody_${Date.now()}@example.com` },
  });
  check('forgot for an unknown email → 204 too', unknown.status === 204);

  const forgot = await request('POST', '/auth/password/forgot', { body: { email: alice.email } });
  const text = await mailTo(alice.email);
  const token = /#\/reset\/([A-Za-z0-9_-]+)/.exec(text)?.[1];
  check('forgot → 204 and Mailpit has the link', forgot.status === 204 && Boolean(token), text);

  await request('POST', '/auth/password/forgot', { body: { email: alice.email } });
  await sleep(500);
  check('a second request within a minute sends nothing', (await mailCount(alice.email)) === 1);

  const tab = await connect({ sid: alice.sid });
  const reset = await request('POST', '/auth/password/reset', {
    body: { token, newPassword: 'reset-password-1' },
  });
  check(
    'reset → 204, every session signed out and its tabs closed',
    reset.status === 204 && (await tab.closed()).code === 4001 && !(await signedIn(alice.sid)),
  );
  check(
    'only the new password works',
    (await login(alice, 'changed-password-1')).status === 401 &&
      (await login(alice, 'reset-password-1')).status === 200,
  );
  const again = await request('POST', '/auth/password/reset', {
    body: { token, newPassword: 'reset-password-2' },
  });
  check('the link works once', again.status === 400 && again.json.error === 'invalid_token');
});
