# syntax=docker/dockerfile:1

FROM node:24-alpine AS base
RUN npm install -g pnpm@9.15.0
WORKDIR /repo

# ---- build: install all deps, build shared → server + web, then prune to prod deps ----
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm -r build
# Copies apps/server (dist, drizzle, public) with production node_modules into /out.
RUN pnpm --filter @chat/server deploy --prod /out

# ---- runtime ----
FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out .
RUN mkdir -p /data/files && chown -R node:node /data
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
