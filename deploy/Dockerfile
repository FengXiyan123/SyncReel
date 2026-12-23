ARG NODE_IMAGE=public.ecr.aws/docker/library/node:24-bookworm-slim
ARG CADDY_IMAGE=public.ecr.aws/docker/library/caddy:2-alpine
FROM ${NODE_IMAGE} AS manifests
WORKDIR /app
COPY package*.json ./
COPY syncreel-server/package.json syncreel-server/
COPY syncreel-shared/package.json syncreel-shared/
COPY syncreel-web/package.json syncreel-web/
COPY syncreel-extension/package.json syncreel-extension/

FROM manifests AS server
RUN npm ci --workspace=syncreel-server --omit=dev --no-audit --no-fund
COPY syncreel-shared/src syncreel-shared/src
COPY syncreel-server/src syncreel-server/src
USER node
CMD ["node", "syncreel-server/src/main.ts"]

FROM manifests AS web
RUN npm ci --workspace=syncreel-web --ignore-scripts --no-audit --no-fund
COPY syncreel-shared/src syncreel-shared/src
COPY syncreel-web syncreel-web
ARG VITE_DEFAULT_SERVER
RUN npm exec --workspace=syncreel-web -- vite build

FROM ${CADDY_IMAGE} AS proxy
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web /app/syncreel-web/dist /srv
