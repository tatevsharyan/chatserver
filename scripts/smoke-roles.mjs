#!/usr/bin/env node
// Smoke test for step 7 (owner/admin roles, room settings, invitation management).
// Needs Node 22+ (built-in fetch and WebSocket); no npm install.
//
//   docker compose up --build -d
//   node scripts/smoke-roles.mjs                  # defaults to http://localhost:3000
//   node scripts/smoke-roles.mjs http://host:port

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

await run('Roles and room management (step 7)', async () => {
  const owner = await signUp('smoke_ow');
  const admin = await signUp('smoke_ad');
  const member = await signUp('smoke_me');
  const guest = await signUp('smoke_gu');
  const tag = Math.random().toString(36).slice(2, 8);

  const created = await request('POST', '/rooms', {
    sid: owner.sid,
    body: { name: `roles_${tag}`, visibility: 'public' },
  });
  const room = created.json.chat.id;
  await request('POST', `/rooms/${room}/join`, { sid: admin.sid });
  await request('POST', `/rooms/${room}/join`, { sid: member.sid });
  const roleOf = async (user) =>
    (await request('GET', `/chats/${room}/members`, { sid: owner.sid })).json.members.find(
      (m) => m.user.id === user.id,
    )?.role;

  console.log('Make admin');
  const memberTab = await connect({ sid: member.sid });
  await memberTab.next(); // hello
  const byMember = await request('POST', `/rooms/${room}/admins/${admin.id}`, { sid: member.sid });
  check('member cannot make admin → 403', byMember.status === 403, `got ${byMember.status}`);
  const byOwner = await request('POST', `/rooms/${room}/admins/${admin.id}`, { sid: owner.sid });
  check('owner makes admin → 204', byOwner.status === 204, `got ${byOwner.status}`);
  check('role is now admin', (await roleOf(admin)) === 'admin');
  const ev = await nextOf(memberTab, 'membership');
  check('members get role_changed live', ev.change === 'role_changed' && ev.userId === admin.id);

  console.log('Remove admin');
  const ownerDemote = await request('DELETE', `/rooms/${room}/admins/${owner.id}`, {
    sid: admin.sid,
  });
  check('admin cannot demote the owner (R6) → 403', ownerDemote.status === 403);
  check('owner is still owner', (await roleOf(owner)) === 'owner');
  const byAdmin = await request('POST', `/rooms/${room}/admins/${member.id}`, { sid: admin.sid });
  check('admin makes another admin (Q3) → 204', byAdmin.status === 204);
  const removed = await request('DELETE', `/rooms/${room}/admins/${member.id}`, {
    sid: admin.sid,
  });
  check('admin removes another admin → 204', removed.status === 204);
  check('role is back to member', (await roleOf(member)) === 'member');

  console.log('Settings');
  const adminEdit = await request('PATCH', `/rooms/${room}`, {
    sid: admin.sid,
    body: { description: 'nope' },
  });
  check('admin cannot edit settings → 403', adminEdit.status === 403);
  const toPrivate = await request('PATCH', `/rooms/${room}`, {
    sid: owner.sid,
    body: { name: `roles2_${tag}`, visibility: 'private' },
  });
  check(
    'owner renames and makes it private → 200',
    toPrivate.status === 200 && toPrivate.json.chat.name === `roles2_${tag}`,
  );
  const catalog = await request('GET', `/rooms/public?q=${tag}`, { sid: guest.sid });
  check('no longer in the catalog', catalog.json.rooms.length === 0);

  console.log('Invitations');
  await request('POST', `/rooms/${room}/invites`, {
    sid: member.sid,
    body: { username: guest.username },
  });
  const list = await request('GET', `/rooms/${room}/invites`, { sid: admin.sid });
  check(
    'admin sees the pending invitation and who sent it',
    list.json.invites[0]?.user.id === guest.id && list.json.invites[0]?.invitedBy?.id === member.id,
  );
  const memberList = await request('GET', `/rooms/${room}/invites`, { sid: member.sid });
  check('member cannot list invitations → 403', memberList.status === 403);
  const revoke = await request('DELETE', `/rooms/${room}/invites/${guest.id}`, { sid: admin.sid });
  check('admin revokes → 204', revoke.status === 204);
  const join = await request('POST', `/rooms/${room}/join`, { sid: guest.sid });
  check('revoked invitee cannot join → 404', join.status === 404, `got ${join.status}`);
});
