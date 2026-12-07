# Online Chat Server — Design & Build Plan

AI Code Jam, Yerevan · Fri Nov 27 + Mon Nov 30, 2026
Source: _AI herders jam – requirements v4 (stages)_ (shared in the AI Code Jam chat)

> Meant to sit in the repo root (and/or be pointed to from `CLAUDE.md`) so every agent session starts from the same decisions. Section numbers like **§2.4.8** point back to the requirements doc.

---

## 1. What we're building, in one screen

A classic web chat (not Slack/Discord-style): rooms + contacts on a sidebar, chat in the centre, members on the right. Required:

- Email/password accounts, persistent login, per-browser sessions you can list and revoke
- Presence: **online / AFK / offline**, correct across multiple tabs
- Friends (request → confirm), user-to-user ban
- Public rooms (catalog + search) and private rooms (invite only), owner/admin moderation, room bans
- 1:1 personal chats that behave exactly like rooms with two fixed members
- Text (≤ 3 KB UTF-8, multiline, emoji), replies, edit (“edited” marker), delete
- Attachments: images (≤ 3 MB) and files (≤ 20 MB), upload button + paste, original filename + optional comment, access tied to current membership
- Unread indicators per room/contact; infinite scroll over 10k+ messages
- **Must run with `docker compose up` from a fresh clone of the repo** (§7 asks for a public GitHub repo: [github.com/tatevsharyan/chatserver](https://github.com/tatevsharyan/chatserver), a mirror of the internal GitLab repo; see §13)

Targets: 300 concurrent users, rooms up to 1000 members, delivery < 3 s, presence < 2 s (§3).
Stretch: Jabber/XMPP client access + server federation + load test (§6).

## 2. Rules that are easy to get wrong

These are the invariants tests and reviewers will poke at. Each should have a server-side check, not just a hidden button.

| #   | Rule                                                                                      | Source         |
| --- | ----------------------------------------------------------------------------------------- | -------------- |
| R1  | Username is immutable; email, username and room name are unique                           | §2.1.2, §5     |
| R2  | Sign out kills **only this browser's** session                                            | §2.1.3         |
| R3  | Online if any tab active; AFK only if **all** tabs idle > 60 s; offline only when no tabs | §2.2.2–3       |
| R4  | DM allowed only if friends **and** no ban in either direction                             | §2.3.6         |
| R5  | User ban ends the friendship; old DM history stays visible but read-only                  | §2.3.5         |
| R6  | Owner can't leave their room (only delete it) and can never lose admin                    | §2.4.5, §2.4.7 |
| R7  | “Remove from room” = ban; banned user can't rejoin until unbanned                         | §2.4.8         |
| R8  | Losing room access = losing access to its messages **and files**, but files stay on disk  | §2.4.8, §2.6.5 |
| R9  | Deleting a room permanently deletes its messages and files (disk too)                     | §2.4.6         |
| R10 | Deleting an account deletes only rooms **owned** by that user, plus their memberships     | §2.1.5         |
| R11 | Messages to offline users persist and show up on next connect                             | §2.5.6         |
| R12 | No forced autoscroll when the user has scrolled up                                        | §4.2           |

Where each rule is tested (server tests in `apps/server/test/`, web in `apps/web/src/`):

| #   | Tests                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------- |
| R1  | `auth.test.ts` (email, username regardless of case), `rooms.test.ts` (room names)                     |
| R2  | `auth.test.ts` (logout), `ws.test.ts` (only that session's sockets close), `account.test.ts` (revoke) |
| R3  | `presence.test.ts` (`computeStatus`, plus AFK across tabs over WebSocket)                             |
| R4  | `friends.test.ts` "DMs (R4, R5)", `files.test.ts` (no files into a frozen DM)                         |
| R5  | `friends.test.ts` (block ends the friendship, DM read-only), `messages.test.ts` (no edits or deletes) |
| R6  | `rooms.test.ts` (owner can't leave), `roles.test.ts` (keeps admin), `bans.test.ts` (can't be banned)  |
| R7  | `bans.test.ts` "R7: banned users stay out until unbanned", `rooms.test.ts` (join, invitation)         |
| R8  | `bans.test.ts` (read and post access go at once), `files.test.ts` "downloading (R8)" (files stay)     |
| R9  | `deletion.test.ts` "DELETE /rooms/:id" (rows cascade, directory removed)                              |
| R10 | `deletion.test.ts` "DELETE /me" (owned rooms only, messages kept as "deleted user")                   |
| R11 | `chat.test.ts`, `unread.test.ts` (messages to offline users show up on next sign-in)                  |
| R12 | `apps/web/src/scroll.test.ts` (`onArrival`: follow only at the bottom or for your own message)        |

## 3. Architecture

Single server process is enough for 300 users / 1000-member rooms. No Redis, no broker: keep realtime fan-out in memory, keep truth in Postgres.

```
 browser tabs ──HTTP (REST)──┐
             └──WebSocket────┤
                             ▼
                  ┌───────────────────┐        ┌────────────┐
                  │  app (API + WS)   │───────▶│ PostgreSQL │
                  │  in-memory:       │        └────────────┘
                  │  • socket registry│        ┌────────────┐
                  │  • presence state │───────▶│ /data/files│ (volume)
                  └───────────────────┘        └────────────┘
                             │ (reset e-mails)
                             ▼
                        ┌─────────┐
                        │ mailpit │  (dev SMTP + web inbox)
                        └─────────┘
```

**Stack (decided — do not add or swap libraries without asking):**

| Concern         | Choice                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------- |
| Runtime         | Node 24 LTS (Node 20 is EOL since Apr 2026), TypeScript `strict`, **ESM only** (`"type": "module"`) |
| Package manager | pnpm workspaces                                                                                     |
| HTTP            | Fastify 5 (+ `@fastify/cookie`, `@fastify/multipart`, `@fastify/static`, `@fastify/websocket`)      |
| WebSocket       | `ws` via `@fastify/websocket` — no Socket.IO                                                        |
| DB access       | Drizzle ORM + `drizzle-kit` migrations, `pg` driver                                                 |
| Database        | PostgreSQL 16                                                                                       |
| Validation      | zod for every REST body/query and every WS message; shared schemas                                  |
| Passwords       | `@node-rs/argon2` (argon2id)                                                                        |
| Sessions        | hand-rolled per §5 (sessions table + httpOnly cookie) — no auth library                             |
| Mail            | `nodemailer` → Mailpit container                                                                    |
| Frontend        | React 18 + Vite, TanStack Query for REST, a thin typed WS client                                    |
| Tests           | Vitest (unit + API tests against a test DB)                                                         |
| Lint/format     | ESLint + Prettier                                                                                   |

No NestJS, no Prisma, no Socket.IO, no Redis: they add magic or moving parts we don't need at 300 users.

**Repo layout**

```
/apps/server      Fastify API + WS, Drizzle schema & migrations
/apps/web         React + Vite; built into /apps/server/public in the Docker image
/packages/shared  zod schemas + TS types for REST payloads and WS events (used by both)
/docker-compose.yml  /Dockerfile  /README.md  /DESIGN.md  /CLAUDE.md
```

**docker-compose.yml services:** `db` (postgres + volume, healthcheck), `app` (multi-stage Dockerfile: build web + server, run migrations on start, serve the built web app as static files, `depends_on: db: condition: service_healthy`), `mailpit` (UI on :8025). Volumes: `pgdata`, `files` (mounted at `/data/files`). One command, no manual steps; seed two demo users (alice, bob) on first start.

## 4. Data model

Rooms and DMs share one `chats` table so messages, attachments, unread and history code is written once (§2.5.1).

```sql
users(id, email UNIQUE, username UNIQUE, password_hash, created_at)

sessions(id, user_id → users, token_hash UNIQUE, user_agent, ip,
         created_at, last_seen_at, expires_at)

password_resets(token_hash PK, user_id, expires_at, used_at)

friend_requests(id, from_id, to_id, text NULL, created_at,
                UNIQUE(from_id, to_id))
friendships(user_a, user_b, created_at,            -- store with user_a < user_b
            PRIMARY KEY(user_a, user_b))
user_bans(blocker_id, blocked_id, created_at, PRIMARY KEY(blocker_id, blocked_id))

chats(id, kind ENUM('room','dm'),
      name UNIQUE NULL, description NULL,           -- rooms only
      visibility ENUM('public','private') NULL,     -- rooms only
      owner_id NULL,                                -- rooms only
      dm_user_a NULL, dm_user_b NULL,               -- dms only, a < b, UNIQUE(a,b)
      created_at)

chat_members(chat_id, user_id, role ENUM('owner','admin','member'),
             last_read_message_id, joined_at,
             PRIMARY KEY(chat_id, user_id))
room_bans(chat_id, user_id, banned_by, created_at, PRIMARY KEY(chat_id, user_id))
room_invites(chat_id, user_id, invited_by, created_at, PRIMARY KEY(chat_id, user_id))

messages(id BIGSERIAL, chat_id, author_id NULL,     -- NULL = deleted account
         body TEXT, reply_to_id NULL, edited_at NULL, created_at)
INDEX messages(chat_id, id DESC)

attachments(id UUID, message_id, chat_id, uploader_id NULL,
            original_name, mime, size_bytes, is_image, comment NULL,
            storage_path, created_at)
```

Notes

- Deleting a chat: `ON DELETE CASCADE` for members/bans/invites/messages/attachments rows, **plus** `rm -r /data/files/<chat_id>/` in the same operation (R9).
- Unread count = `count(messages where chat_id = ? and id > last_read_message_id)` — cheap with the index; cap the badge at 99+.
- The DM “frozen” state (R5) is derived, not stored: posting is allowed only if `friends(a,b) AND NOT banned(a,b) AND NOT banned(b,a)`.

## 5. Auth & sessions

- Register: validate unique email/username, hash password (argon2id or bcrypt ≥ 10), create session, set cookie.
- Session = random 32-byte token in an **httpOnly, SameSite=Lax cookie**; store only its hash. “Keep me signed in” → long `expires_at` (e.g. 30 days, rolling) and a persistent cookie; otherwise a browser-session cookie.
- Sign out: delete this session row, close every socket bound to it (R2).
- Sessions screen: list `user_agent`, `ip`, `last_seen_at`, mark “this browser”, revoke selected → delete row + close its sockets.
- Password reset: one-time token (hashed, 1 h expiry) e-mailed via Mailpit. Password change requires current password.
- Delete account (R10), one transaction: delete rooms where `owner_id = me` (+ their files), delete my memberships/friendships/requests/bans, null out `author_id` on my remaining messages, delete sessions, delete user.

## 6. Realtime

One WebSocket per tab, authenticated by the session cookie on upgrade. Server keeps `userId → Set<socket>` and `sessionId → Set<socket>`.

**Client → server**

| event                 | payload                                                      |
| --------------------- | ------------------------------------------------------------ |
| `activity`            | `{}` — sent on user input/focus, throttled to once per ~10 s |
| `typing` _(optional)_ | `{chatId}`                                                   |

Sending/editing/deleting messages can go over REST (simpler validation + upload handling); the server then pushes events.

**Server → client**

| event                                                | when                                                                                                  |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `message.new` / `message.edited` / `message.deleted` | to every member of the chat (all their sockets)                                                       |
| `unread`                                             | `{chatId, count}` — or let the client bump counts from `message.new`                                  |
| `presence`                                           | `{userId, status}` to friends + members of shared rooms who are online                                |
| `membership`                                         | joined/left/banned/role changed/room deleted → client refreshes lists, kicks user out of an open room |
| `friend.request` / `friend.update`                   |                                                                                                       |
| `session.revoked`                                    | then server closes the socket                                                                         |

**Fan-out:** after the DB insert commits, loop over chat members and emit to their sockets. 1000 members × a few sockets is fine in-process and stays well under the 3 s budget. Offline members just have the row in the DB (R11); unread counts are computed on login.

**Presence algorithm (R3)**

```
per socket: lastActivityAt
status(user) =
  no sockets                                → offline
  any socket with now - lastActivityAt ≤ 60s → online
  otherwise                                 → afk
```

- Run a sweep every 1 s over connected users; broadcast only on change (meets < 2 s).
- Also recompute immediately on connect, disconnect and `activity`.
- Ping/pong every ~15–20 s so tabs killed or discarded by the browser drop to offline without a clean close.

## 7. Messaging details

- Validation: `Buffer.byteLength(body, 'utf8') ≤ 3072`, non-empty unless an attachment is present.
- Reply: store `reply_to_id` (must be in the same chat); return a small quoted preview with each message.
- Edit: author only, sets `edited_at` → UI shows gray “edited”.
- Delete: author, or room owner/admin in rooms (never in DMs). Hard delete is fine (§2.5.5); replies pointing at it show “message deleted”.
- History: `GET /chats/:id/messages?before=<id>&limit=50` — keyset pagination, newest first, client reverses. Opening a chat sets `last_read_message_id` to the newest id.
- Frontend scroll: track “at bottom” (within ~40 px). New message + at bottom → scroll; otherwise show a “new messages ↓” pill (R12). When prepending older pages, preserve scroll offset.

## 8. Permissions

| Action                            |    Member    |    Admin     | Owner  |
| --------------------------------- | :----------: | :----------: | :----: |
| Read/post in room                 |      ✓       |      ✓       |   ✓    |
| Delete any message                |              |      ✓       |   ✓    |
| Remove (= ban) a plain member     |              |      ✓       |   ✓    |
| Remove/ban an admin               |              | ✗ _(see Q2)_ |   ✓    |
| View ban list + who banned        |              |      ✓       |   ✓    |
| Unban                             |              |      ✓       |   ✓    |
| Make admin                        |              | ✓ _(see Q3)_ |   ✓    |
| Remove admin status (not owner's) |              |      ✓       |   ✓    |
| Invite to private room            | ✓ _(see Q4)_ |      ✓       |   ✓    |
| Edit room settings / delete room  |              |              |   ✓    |
| Leave room                        |      ✓       |      ✓       | ✗ (R6) |

Every REST handler and every file download goes through one `assertCanX(user, chat)` helper. Joining a public room checks `room_bans`; joining a private room requires a `room_invites` row.

## 9. Attachments

- `POST /chats/:id/attachments` (multipart) → checks membership + DM rules, size limits (image ≤ 3 MB, other ≤ 20 MB; decide “image” by sniffed MIME, not extension), writes to `/data/files/<chat_id>/<uuid>`, returns attachment id; then the message is created referencing it (or do both in one request).
- Paste: listen for `paste` on the composer, take `clipboardData.files`, push through the same upload path.
- `GET /files/:attachmentId` → load row, check **current** membership of `chat_id` (R8), stream with `Content-Disposition: attachment; filename*=UTF-8''<original>`; images can be served inline for previews. Never expose `/data/files` statically.

## 10. REST surface (sketch)

```
POST   /auth/register | /auth/login | /auth/logout
POST   /auth/password/forgot | /auth/password/reset | /auth/password/change
GET    /sessions            DELETE /sessions/:id
DELETE /me

GET    /friends             POST /friend-requests         (by username, optional text)
POST   /friend-requests/:id/accept | /decline
DELETE /friends/:userId     POST /bans/:userId   DELETE /bans/:userId

GET    /rooms/public?q=     POST /rooms     PATCH /rooms/:id     DELETE /rooms/:id
POST   /rooms/:id/join | /leave | /invites
GET    /rooms/:id/members   POST /rooms/:id/admins/:userId   DELETE /rooms/:id/admins/:userId
GET    /rooms/:id/bans      POST /rooms/:id/bans/:userId     DELETE /rooms/:id/bans/:userId

GET    /chats               (my rooms + DMs with unread counts)
POST   /dms/:userId         (get-or-create DM chat)
GET    /chats/:id/messages?before=&limit=
POST   /chats/:id/messages  PATCH /messages/:id   DELETE /messages/:id
POST   /chats/:id/read
POST   /chats/:id/attachments     GET /files/:id
```

## 11. Build plan (maps to Appendix A)

Two days, so the order matters more than polish. Each stage ends with something demoable and `docker compose up` still working — commit and push at each green checkpoint.

### Repo & submission

- Work happens in the internal corporate GitLab repo (`origin`). A public mirror lives at [github.com/tatevsharyan/chatserver](https://github.com/tatevsharyan/chatserver), published with `scripts/mirror-github.sh`, which rewrites author emails to the GitHub noreply address and strips internal references from old commits. Before the deadline, check that a fresh clone from GitHub builds with `docker compose up`, and that nothing internal (tokens, `.env` with real values, internal hostnames or names) is committed.

### Stage 1 — tech prototypes (Fri afternoon)

1. Repo + compose skeleton: `db`, `app`, `mailpit`; pnpm workspace per §3; migrations run on boot; README with one command.
2. Register / login / logout with DB sessions + cookie; “keep me signed in”.
3. WebSocket auth from cookie; socket registry.
4. One global chat for all logged-in users: send → persist → fan-out; history endpoint with keyset paging.
5. Presence with multi-tab rules + 1 s sweep; a visible online/AFK/offline list.

**Done when:** two browsers + two tabs of one user show correct online → AFK (after 60 s idle in _both_ tabs) → offline (close both); a message sent while user B is logged out appears when B logs back in.

### Stage 2 — core functionality (Fri evening → Mon morning)

6. Rooms: create, public catalog + search, join/leave, private rooms + invites, unique names.
7. Members panel with presence; owner/admin roles; Manage Room modal (Members / Admins / Banned / Invitations / Settings tabs per wireframe).
8. Room bans (remove = ban), ban list with “banned by”, unban; kick live sockets out of the room.
9. Main layout per wireframe: top menu, sidebar with rooms (accordion when in a room) + contacts, centre chat, right members.
10. Friends: request by username or from room member list, accept/decline, remove; user-to-user ban; DMs as `kind='dm'` chats with the R4/R5 rules.
11. Unread badges for rooms and contacts.

**Done when:** every row of the permissions table in §8 is exercised once by hand (or by a quick API test script).

### The rest (Mon)

12. Attachments: upload button, paste, comment, limits, access-checked download, previews for images.
13. Replies, edit with “edited”, delete by author/admin.
14. Account deletion + room deletion cascades including files on disk.
15. Sessions screen with revoke; password reset via Mailpit; password change.
16. Scroll behaviour polish (R12), empty states, error toasts.
17. Final pass: fresh clone → `docker compose up` → register two users → walk the demo script below. `node scripts/smoke-demo.mjs` runs the same script over the API (`SMOKE_AFK=1` includes the AFK wait).

### Demo script (5 min)

Sign in as the seeded alice and bob (or register two users) → alice creates public `#general` and private `#core` → bob finds `#general` in catalog, joins → chat with reply, edit, paste an image → presence flips to AFK → alice bans bob from `#general`, bob loses the room and the image link 404s (non-members get 404, so private ids don't leak) → friend request + DM → bob user-bans alice, DM becomes read-only → alice deletes `#core`.

## 12. Stretch: Jabber / XMPP (§6)

Only start if Stage 2 + attachments are solid. Treat it as integration:

- Run **Prosody** as a compose service per server (no mature Node XMPP server exists; the server is a container either way); authenticate XMPP logins against our `users` table through an internal HTTP auth endpoint on `app` (Prosody `mod_auth_http` or similar community module).
- Client side / load test: `@xmpp/client` (xmpp.js).
- Map rooms → MUC rooms and DMs → 1:1 chats with a bridge component (XEP-0114) so web and XMPP users see the same messages.
- Federation: second stack (`app-b`, `db-b`, `xmpp-b`) on the same compose network with distinct domains (`a.chat.local`, `b.chat.local`) and s2s enabled.
- Load test: a script (e.g. `@xmpp/client` in Node, or Tsung) connecting 50+ clients to A and 50+ to B, exchanging messages both ways, reporting delivery latency.
- Admin UI: connection dashboard (connected JIDs, client, since) and federation stats (s2s connections, messages in/out per minute).

## 13. Open questions (decide once, write the answer here)

- ~~Q1 Stack~~ — decided: TypeScript stack in §3.
- ~~**Q2**~~ Only the owner can ban/remove an admin (decided Nov 30, step 8).
- ~~**Q3**~~ Admins can make a plain member admin, as can the owner (decided Nov 30, step 7).
- ~~**Q4**~~ Any member can invite to a private room (decided Nov 30, step 6).
- ~~**Q5**~~ On account deletion, messages in other people's rooms and DMs stay, with the author shown as "deleted user" (decided Dec 6, step 14). Files the user uploaded there stay with those rooms. The other person keeps the DM history read-only, and a DM with nobody left is deleted.
- ~~**Q6**~~ Password reset e-mails go through Mailpit in compose (decided Dec 7, step 15).
- **Presence audience (decided Nov 29, narrowed Nov 30):** a presence change goes to everyone who shares a chat with the user (room co-members; friends join in step 10). `GET /chats/:id/members` lists members with role and status.
- **Global chat (decided Nov 30):** the Stage 1 global chat was removed in step 6 (migration 0003 deletes it and its messages). Users start with no rooms and use the catalog or create one.
- **Room names (decided Nov 30):** 3–32 characters, letters/digits/`_`/`-`, unique regardless of case. Description is optional, up to 500 characters.
- **Invitations (decided Nov 30):** only for private rooms. The invitee sees them in `GET /invites`, accepts with `POST /rooms/:id/join` (which deletes the invitation) and declines with `DELETE /invites/:id`. Leaving a private room needs a new invitation to come back. Banned users can't be invited (R7).
- **Non-members:** reading, posting and the member list return 404 for non-members, so private room ids don't leak. Members who lack the role for a management action get 403.
- **Roles (decided Nov 30, step 7):** owner and admins can make a plain member admin (Q3) and remove admin status from an admin; an admin may step down. The owner's role can never be removed (R6). Room settings (name, description, visibility) are owner-only. Changing visibility keeps every member; going public drops pending invitations. Owner and admins can list and revoke pending invitations. Deleting a room waits for step 14 (with its files, R9).
- **Bans (decided Nov 30, step 8):** only current members can be removed (= banned). Admins remove plain members, only the owner removes admins (Q2), and nobody removes the owner (R6). A ban deletes the membership (and any admin role) and a pending invitation, and keeps the user's messages. Owner and admins see the ban list with "banned by" and can unban. Unbanning doesn't re-add the user. The catalog shows rooms you're banned from as "banned".
- **Friends and DMs (decided Nov 30, step 10):** a request to someone who already asked you accepts it. Blocking is quiet: the blocked user sees only an unfriend, and their requests to the blocker fail with a generic `cannot_send_request`. Anyone can be blocked, not only friends. Request messages are up to 500 characters. A DM is a `kind='dm'` chat with two `member` rows. An existing DM always opens (read-only when R4 fails), and a new one needs R4. Unblocking or re-friending reuses the same DM. The presence audience is friends plus room co-members: DM membership alone doesn't count, so a frozen DM doesn't leak presence. Deleted accounts null `dm_user_a/b`, so the other person keeps the history (Q5).
- **Unread (decided Nov 30, step 11):** unread = messages from others with `id > last_read_message_id`, counted up to 100 (the UI shows "99+"). Your own messages never count, because the count excludes them; the marker isn't moved on send, to avoid a race. Joining a room sets the marker to the newest message. Migration 0005 marked existing memberships read. `POST /chats/:id/read` only moves forward and clamps to the newest message, and `chat.read` clears the badge in all your tabs. The client marks a chat read only when it's open, the tab is visible and you're at the bottom (debounced 500 ms). Collapsed sidebar sections show their total, and the tab title shows `(n) Chat`.
- **Attachments (decided Dec 6, step 12):** one file per message, sent in one multipart request to `POST /chats/:id/messages` (`file` + optional `comment`), so no orphan uploads. The text typed with a file becomes its comment, and several files become several messages. "Image" is decided by sniffing PNG/JPEG/GIF/WebP bytes; SVG and everything else are downloads. Limits (3 MB image, 20 MB file) are enforced while streaming. Files are staged as `<uuid>.part` and renamed inside the DB transaction. Multipart uploads also need an allowed Origin (a cross-site form can send multipart without a preflight). `GET /files/:id` checks current membership (R8) and sends `nosniff`, a sandbox CSP and `no-cache`; non-images are always `application/octet-stream` attachments.
- **Replies, edit, delete (decided Dec 6, step 13):** `reply_to_id` has no foreign key (migration 0007), so a reply to a deleted message shows "message deleted"; same-chat is checked on insert. Only the author can edit (admins can't), and a file message's text is its comment, which may become empty. Delete: the author, or a room admin/owner for any message, never anyone else in a DM. Frozen DMs (R5) allow neither edits nor deletes. Deleting a message also removes its files from disk (unlike R8, where files stay).
- **Deleting rooms and accounts (decided Dec 6, step 14):** `DELETE /rooms/:id` is owner only, and rows go in one transaction; `/data/files/<chat_id>/` is removed after the commit, and a failure there is logged. `DELETE /me` needs the current password, deletes only owned rooms (R10), signs out every session, and frees the username and email for new accounts. Old messages say "deleted user", not the name. The UI asks you to type the room name before deleting a room.
- **Sessions and passwords (decided Dec 7, step 15):** `GET /sessions` lists only your own unexpired sessions and marks "this browser". `DELETE /sessions/:id` signs out one session and closes its tabs (R2); someone else's id gets 404, and revoking your own current session is signing out. `POST /sessions/revoke-others` keeps only the current one. Each row has its own Revoke button instead of checkboxes, plus "Sign out all other sessions". A password change needs the current password, keeps this session, signs out the others and cancels pending reset links. `POST /auth/password/forgot` always answers 204, so it doesn't reveal which emails have accounts. It sends at most one e-mail per account per minute, and a new link cancels older ones. The link is `APP_URL/#/reset/<token>`: built from config, never from the Host header, with the token after `#` so it stays out of server logs and Referers. The token is stored hashed, works once, for an hour. A reset signs out every session, and you then sign in with the new password.
- **Scrolling, toasts, empty states (decided Dec 7, step 16):** opening a chat with unread messages scrolls to the "New" divider; otherwise it opens at the bottom. The divider appears only once the message before it is loaded. If unread starts above the first page, the chat opens at the top of that page and loads older ones. New messages are followed only when you're at the bottom or sent them yourself; otherwise a pill counts them ("3 new messages ↓"). Edits, deletes and older pages never count as new. At the bottom, the view stays there when its content changes size (images loading, the composer growing). A first page shorter than the screen loads older pages by itself. "Jump to original" loads up to 10 older pages looking for the message, then says it's too far back. Errors: forms (sign-in, register, create room, settings, invite, composer, edit, passwords, "+ Friend") show them inline; every other failed action is a toast (errors 8 s, info 5 s, the same text shown once, at most 4). A first load that fails shows "Could not load … Retry"; a failed background refresh keeps the old data and raises a toast. Network failures and 5xx get plain wording, never a raw code. A 401 from any request, or the socket closing with SessionEnded, goes back to sign-in with a toast saying why (revoked elsewhere, password changed or reset), except when this tab signed itself out. Live notices ("You were removed from #x", "#x was deleted") are info toasts.
- **Main layout (decided Nov 30, step 9):** built from the one-line summary in §11, because the wireframe isn't in the repo. Top menu: Public rooms · Contacts · Sessions, plus a profile menu (username, connection status, Sign out). The sidebar has accordion sections Rooms and Contacts: Rooms expands and Contacts collapses while a room is open (DMs reverse this in step 10). The centre shows the chat, the catalog or a placeholder page, and members show on the right. The open page lives in the URL hash (`#/chat/<id>` for rooms and DMs, `#/rooms`, …). Narrow screens: below 1000 px members become a toggle, below 700 px the sidebar becomes a drawer. _Revisit if the wireframe differs._
- **Submission host (decided Nov 28, revised Dec 6):** requirements §7 ask for a public GitHub repo. Development stays on the corporate GitLab, and [github.com/tatevsharyan/chatserver](https://github.com/tatevsharyan/chatserver) is a public mirror updated with `scripts/mirror-github.sh` (author emails → GitHub noreply, internal references stripped). Submit the GitHub link.
- **Submission deadline time on Mon Nov 30:** _[fill in from the organisers]_

## 14. Working with your coding agent

- Put this file in the repo and reference it from `CLAUDE.md` along with: stack, how to run (`docker compose up`), how to run tests, “never break compose”.
- Drive one numbered step from §11 per prompt; ask for a short test or curl script with each step, and run the stage's “Done when” check before moving on.
- Ask the agent to add a permission test for each rule in §2 as it implements it — those are the bugs a reviewer will find first.
