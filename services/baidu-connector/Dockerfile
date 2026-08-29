FROM node:22-bookworm-slim AS build

WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/baidu-contracts/package.json packages/baidu-contracts/package.json
COPY services/baidu-connector/package.json services/baidu-connector/package.json
RUN pnpm install --frozen-lockfile --filter @frame-index/baidu-connector...
COPY packages/baidu-contracts packages/baidu-contracts
COPY services/baidu-connector services/baidu-connector
RUN pnpm --filter @frame-index/baidu-connector build
RUN pnpm --config.inject-workspace-packages=true \
  --filter @frame-index/baidu-connector deploy --prod /app/deploy

FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends libraw-bin \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787
WORKDIR /app/services/baidu-connector
COPY --from=build --chown=node:node /app/deploy ./
USER node
EXPOSE 8787
CMD ["node", "dist/server.js"]
