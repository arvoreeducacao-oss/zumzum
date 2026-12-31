FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    DATA_DIR=/data \
    MIGRATIONS_DIR=/app/migrations
RUN apk add --no-cache ffmpeg
RUN addgroup -S aveia && adduser -S aveia -G aveia && mkdir -p /data && chown aveia:aveia /data
COPY --from=build --chown=aveia:aveia /app/.next/standalone ./
COPY --from=build --chown=aveia:aveia /app/.next/static ./.next/static
COPY --from=build --chown=aveia:aveia /app/public ./public
COPY --from=build --chown=aveia:aveia /app/migrations ./migrations
COPY --from=build --chown=aveia:aveia /app/scripts ./scripts
COPY --from=build --chown=aveia:aveia /app/extension ./extension
USER aveia
VOLUME ["/data"]
EXPOSE 3000 3001 3002
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1 || exit 1
CMD ["node", "scripts/start.mjs"]
