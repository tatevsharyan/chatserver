# Chat

Online chat server for the DataArt AI Code Jam. Design and requirements: [DESIGN.md](DESIGN.md).

## Run

```sh
docker compose up --build
```

- App: http://localhost:3000
- Mailpit (outgoing mail): http://localhost:8025

Migrations run automatically when the app starts. On first start the demo users
`alice@example.com` and `bob@example.com` are created (password `password123`).

Smoke test against the running stack: `scripts/smoke-auth.sh` (curl; optional base URL argument).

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

Tests use a separate `chat_test` database (override with `DATABASE_URL_TEST`); it is created and migrated automatically.

## Layout

```
apps/server      Fastify API + WebSocket, Drizzle schema and migrations (drizzle/)
apps/web         React + Vite; built into apps/server/public for production
packages/shared  zod schemas and types shared by server and web
```
