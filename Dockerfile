# Kipora API (the soporte-basico example) in a container.
#   docker build -t kipora .
#   docker compose -f docker-compose.prod.yml up -d      (Postgres + Kipora + Caddy with HTTPS)
# Secrets (API keys, encryption and signing keys, provider keys) come from the environment, never from the image.
FROM node:24-alpine

ENV COREPACK_HOME=/usr/local/share/corepack
WORKDIR /app

# pnpm at the exact version of package.json "packageManager".
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && corepack install

# Workspace manifests first: the dependency layer is reused while only the code changes.
COPY packages ./packages
COPY examples ./examples
COPY tsconfig.json tsconfig.build.json ./
RUN pnpm install --frozen-lockfile \
 && mkdir -p /app/data /app/examples/soporte-basico/.kipora \
 && chown -R node:node /app/data /app/examples/soporte-basico

USER node
WORKDIR /app/examples/soporte-basico
# After the install: with NODE_ENV=production pnpm would skip tsx (a devDependency).
ENV NODE_ENV=production \
    KIPORA_API_HOST=0.0.0.0 \
    KIPORA_API_PORT=4320
EXPOSE 4320

# /ready: the process is up AND the database answers (503 while shutting down).
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:4320/ready || exit 1

# tsx directly (no pnpm at run time): SIGTERM reaches Node, which finishes the requests in progress before exiting.
CMD ["/app/node_modules/.bin/tsx", "api.ts"]
