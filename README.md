# Chat

Online chat server for the DataArt AI Code Jam. Design and requirements: [DESIGN.md](DESIGN.md).

## Run

```sh
docker compose up --build
```

- App: http://localhost:3000
- Mailpit (outgoing mail): http://localhost:8025. "Forgot password?" on the sign-in page sends the reset link here; open it from the Mailpit inbox. Links start with `APP_URL` (default `http://localhost:3000`); set it if you open the app at another address.

Migrations run automatically when the app starts. On first start the demo users
`alice@example.com` and `bob@example.com` are created (password `password123`).

Smoke tests against the running stack (optional base URL argument):

- `scripts/smoke-auth.sh`: register/login/logout and cookies (curl)
- `node scripts/smoke-ws.mjs`: WebSocket auth and logout closing that session's sockets (Node 22+, no install)
- `node scripts/smoke-rooms.mjs`: create, catalog search, join/leave, owner can't leave, private room invitations (Node 22+)
- `node scripts/smoke-roles.mjs`: make/remove admin (never the owner), owner-only settings, invitation list and revoke (Node 22+)
- `node scripts/smoke-bans.mjs`: remove = ban, live effect on every tab, ban list, no rejoin until unbanned (Node 22+)
- `node scripts/smoke-friends.mjs`: friend request → accept, DMs only between friends (R4), a user ban freezes the DM (R5) (Node 22+)
- `node scripts/smoke-unread.mjs`: unread counts (own messages excluded, joins start at 0, offline messages on sign-in), mark read, `chat.read` to every tab (Node 22+)
- `node scripts/smoke-files.mjs`: upload an image and a file, sniffing, 3 MB image limit, inline vs download, banned user loses access (R8) (Node 22+)
- `node scripts/smoke-messages.mjs`: reply quotes, author-only edit with "edited", delete by author/owner, "message deleted" (Node 22+)
- `node scripts/smoke-delete.mjs`: owner-only room deletion with files (R9), account deletion with password, owned rooms only, messages kept as "deleted user" (R10, Q5) (Node 22+)
- `node scripts/smoke-sessions.mjs`: sessions list, revoke one or all others (R2), password change, reset by e-mail read back from Mailpit (Node 22+)
- `node scripts/smoke-chat.mjs`: send → live delivery, history paging, offline messages (Node 22+)
- `node scripts/smoke-presence.mjs`: online/offline across tabs, logout, members endpoint; `SMOKE_AFK=1` also waits ~65 s for AFK (Node 22+)

## Develop

Requires Node 24 (`.nvmrc`) and pnpm 9.

```sh
pnpm install
docker compose up -d db mailpit   # Postgres on :5432, Mailpit on :8025/:1025
pnpm dev                          # server on :3000 (tsx watch), web on :5173 (Vite, proxies the API)
```

| Task                                                       | Command                                                                    |
| ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| Tests (needs the `db` container)                           | `pnpm test`                                                                |
| One test file / test                                       | `pnpm --filter @chat/server exec vitest run test/auth.test.ts -t "logout"` |
| Typecheck                                                  | `pnpm typecheck`                                                           |
| Lint / format                                              | `pnpm lint` / `pnpm format`                                                |
| New migration after editing `apps/server/src/db/schema.ts` | `pnpm --filter @chat/server db:generate --name <name>`                     |

Tests use a separate `chat_test` database (override with `DATABASE_URL_TEST`); it is created and migrated automatically. The web app's tests are plain unit tests (`apps/web/src/*.test.ts`) and need no database.

## Layout

```
apps/server      Fastify API + WebSocket, Drizzle schema and migrations (drizzle/)
apps/web         React + Vite; built into apps/server/public for production
packages/shared  zod schemas and types shared by server and web
```
