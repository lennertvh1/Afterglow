# The build runs on the native platform; the result is plain JavaScript and works on every architecture.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY build.mjs ./
COPY src ./src
COPY guard.mjs ./
COPY own ./own
COPY public ./public
RUN node build.mjs && mkdir /data

FROM node:24-trixie-slim
WORKDIR /app
# The ffmpeg build of the Jellyfin project: converts with the graphics card, HDR included.
ARG TARGETARCH
ARG FFMPEG=8.1.3-1
ADD https://github.com/jellyfin/jellyfin-ffmpeg/releases/download/v${FFMPEG}/jellyfin-ffmpeg8_${FFMPEG}-trixie_${TARGETARCH}.deb /tmp/ffmpeg.deb
RUN apt-get update && apt-get install -y --no-install-recommends /tmp/ffmpeg.deb && rm -rf /tmp/ffmpeg.deb /var/lib/apt/lists/* \
  && ln -s /usr/lib/jellyfin-ffmpeg/ffmpeg /usr/lib/jellyfin-ffmpeg/ffprobe /usr/local/bin/
ENV NODE_ENV=production PORT=8420 DATA_DIR=/data
COPY --from=build /app/dist ./dist
COPY --from=build /app/webauthn.bundle.mjs ./
COPY --from=build --chown=node:node /data /data
COPY package.json server.mjs tv.mjs cast.mjs activity.mjs guard.mjs ./
COPY own ./own
# Optional: a TMDB key for everyone who uses this image. Comes from a build secret, so it is never in the repository.
RUN --mount=type=secret,id=tmdb sh -c 'if [ -s /run/secrets/tmdb ]; then cp /run/secrets/tmdb tmdb.key && chmod 444 tmdb.key; fi'
USER node
VOLUME /data
EXPOSE 8420
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.mjs"]
