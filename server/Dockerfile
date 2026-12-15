# TaleVault Server: an Audiobookshelf-compatible server, with the TaleVault web app on the same port, as the official image
# serves its own. Same ports, volumes and variables as the official image.
# Build from the repo root:  docker build -f server/Dockerfile .
# (server/Dockerfile.dockerignore picks what the build sees.)

# The web app is static, so it is built once on the build machine for every image platform.
FROM --platform=$BUILDPLATFORM node:22-alpine AS client
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.ts pwa-assets.config.ts tsconfig.json tsconfig.app.json tsconfig.node.json ./
COPY public ./public
COPY src ./src
# GitHub repository (owner/name) whose releases the "Get the app" links point at; empty hides them.
ARG SHELF_RELEASES_REPO=
ENV VITE_RELEASES_REPO=$SHELF_RELEASES_REPO
RUN npm run build

FROM node:22-alpine AS build
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY server/tsconfig.json ./
COPY server/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
RUN apk add --no-cache ffmpeg tini
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY server/package.json ./
COPY --from=client /app/dist ./client
ENV NODE_ENV=production PORT=80 CONFIG_PATH=/config METADATA_PATH=/metadata
VOLUME ["/config", "/metadata"]
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:80/healthcheck || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/index.js"]
