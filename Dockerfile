# two pans as one container: `docker compose up` (see docker-compose.yml and
# docs/setup/run-on-your-computer.md). The hosted Vercel setup doesn't use this.
FROM node:26-slim AS build
WORKDIR /app
RUN npm install -g pnpm@10.28.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# The build needs a value here but never keeps it; the real secret is made on
# first start (scripts/docker-entrypoint.sh).
RUN AUTH_SECRET=build-only-not-a-secret pnpm build && pnpm prune --prod

FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/package.json /app/next.config.mjs ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/db/migrations ./db/migrations
COPY --from=build --chown=node:node /app/scripts ./scripts
# /data holds generated secrets and uploaded files; compose mounts a volume here.
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
ENTRYPOINT ["sh", "scripts/docker-entrypoint.sh"]
CMD ["node_modules/.bin/next", "start"]
