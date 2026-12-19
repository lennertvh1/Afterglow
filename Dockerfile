FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY build.mjs ./
COPY src ./src
COPY public ./public
RUN node build.mjs

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8420 DATA_DIR=/data
COPY --from=build /app/dist ./dist
COPY package.json server.mjs tv.mjs cast.mjs ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8420
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:8420/api/health || exit 1
CMD ["node", "server.mjs"]
