# The app is static, so it is built once on the build machine for every image platform.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# GitHub repository (owner/name) whose releases the "Get the app" links point at; empty hides them.
ARG SHELF_RELEASES_REPO=
ENV VITE_RELEASES_REPO=$SHELF_RELEASES_REPO
RUN npm run build

FROM nginx:1.27-alpine
# Address of the Audiobookshelf server as seen from this container.
ENV ABS_UPSTREAM=http://audiobookshelf:80
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
