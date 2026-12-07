# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Online Chat Server for the DataArt AI Code Jam. **Read DESIGN.md before any task**: it holds the requirements, invariants (§2), data model (§4), auth/sessions (§5), realtime protocol (§6), permissions (§8), REST surface (§10), build order (§11) and open questions (§13).

## Stack (fixed: do not add, remove or swap libraries without asking)

- Node 24 LTS (`.nvmrc`), TypeScript `strict`, ESM only (`"type": "module"`, no CommonJS, no `require`)
- pnpm workspaces: `apps/server`, `apps/web`, `packages/shared`
- Server: Fastify 5, `@fastify/websocket` (ws), `@fastify/cookie`, `@fastify/multipart`, `@fastify/static`
- DB: PostgreSQL 16, Drizzle ORM + drizzle-kit migrations, `pg`
- Validation: zod everywhere a request or WS message enters the server. Schemas live in `packages/shared` and both server and web import them.
- Passwords: `@node-rs/argon2`; sessions hand-rolled per DESIGN.md §5
- Mail: nodemailer → Mailpit
- Web: React 18 + Vite + TanStack Query
- Tests: Vitest. Lint/format: ESLint + Prettier.
- Never introduce: NestJS, Prisma, Socket.IO, Redis, Express, an auth library

## Commands

- Run everything: `docker compose up --build` (must always work from a fresh clone). Mailpit inbox: http://localhost:8025. Seeds demo users alice and bob on first start.
- Dev: `pnpm install`, `pnpm -r dev`
- Smoke tests against the running stack: `scripts/smoke-auth.sh` (curl, bash 3.2-compatible: build JSON with printf, not escaped quotes) and `node scripts/smoke-{ws,chat,presence,rooms,roles,bans,friends,unread,files,messages,delete,sessions,demo}.mjs` (shared helpers in `scripts/lib/smoke.mjs`)
- Tests: `pnpm -r test` (server tests need the compose `db` on :5432 and use a separate `chat_test` database; web tests are unit tests of pure modules in `apps/web/src/*.test.ts`). WebSocket tests use `app.injectWS` with `onInit` to catch the first event. Its in-memory socket never finishes a graceful close, so tests call `terminate()`. Its client also has autoPong off, so `test/ws-client.ts` answers pings by hand, and it drops `presence` events unless a test opts in. For a single file or test: `pnpm --filter @chat/server exec vitest run <path> -t "<name>"`
- Migrations: `pnpm --filter @chat/server db:generate`. They are applied automatically on server start.

## Architecture (big picture)

- **One process, no broker.** `app` serves REST, WebSocket and the built web app. In production the web app is built into `apps/server/public` and served by `@fastify/static`. Postgres is the source of truth. Realtime state lives in memory: a socket registry (`userId → sockets`, `sessionId → sockets`) and presence.
- **Rooms and DMs are the same thing.** Both are rows in `chats` (`kind = 'room' | 'dm'`). Messages, attachments, unread counts and history are written once against `chat_id`. DM "read-only" state is derived from friendship and bans, not stored.
- **Writes go over REST, pushes go over WS.** Clients send/edit/delete messages via REST. After the DB commit, the server fans out `message.*`, `membership`, `presence` and similar events to every socket of every chat member. The client sends only `activity` (and optionally `typing`) over WS.
- **Presence** is computed per user from the `lastActivityAt` of each socket (rule R3). A 1 s sweep broadcasts only on change, and ping/pong drops dead tabs.
- **Files** are stored at `/data/files/<chat_id>/<uuid>` on a volume. They are never served statically. Every download goes through `GET /files/:id` with a check of **current** membership. Deleting a chat removes its directory too.
- **Sessions:** a random token sits in an httpOnly cookie and only its hash is stored. Logging out or revoking a session deletes that session row and closes that session's sockets, and nothing else.

## Rules

- Work on one numbered step from DESIGN.md §11 at a time. Show a short plan before coding.
- Don't start a stage until the previous stage's "Done when" check passes.
- Never commit anything that breaks `docker compose up`.
- Every rule in DESIGN.md §2 and every row of §8 gets a server-side check and a test when it is implemented. Never rely on hiding a button.
- All permission checks go through the shared `assertCan*` helpers. File downloads check **current** membership.
- No secrets in the repo; commit only `.env.example`.
- When a requirement is unclear, check DESIGN.md §13 (open questions) and ask rather than guess. Record each decision there.

## Git

- Remote `origin`: the internal corporate GitLab repo, where work happens. Make small commits, one per step, but always ask the user before committing or pushing.
- Public mirror: https://github.com/tatevsharyan/chatserver. Publish only with `scripts/mirror-github.sh` (`DRY_RUN=1` to check first). It rewrites author emails to the GitHub noreply address and strips internal references, deterministically, so every push is a fast-forward. Never push the original commits to GitHub, never force-push, and never add internal hostnames, colleagues' names or corporate emails to the docs.
