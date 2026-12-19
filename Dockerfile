# The build runs on the native platform; the result is plain JavaScript and works on every architecture.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY build.mjs ./
COPY src ./src
COPY own ./own
COPY public ./public
RUN node build.mjs && mkdir /data

FROM node:24-alpine
WORKDIR /app
RUN apk add --no-cache ffmpeg
ENV NODE_ENV=production PORT=8420 DATA_DIR=/data
COPY --from=build /app/dist ./dist
COPY --from=build /app/webauthn.bundle.mjs ./
COPY --from=build --chown=node:node /data /data
COPY package.json server.mjs tv.mjs cast.mjs activity.mjs ./
COPY own ./own
USER node
VOLUME /data
EXPOSE 8420
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:${PORT}/api/health || exit 1
CMD ["node", "server.mjs"]
