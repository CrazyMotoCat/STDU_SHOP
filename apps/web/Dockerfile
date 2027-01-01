ARG STDU_WEB_COOKIE_PROFILE=loopback
ARG NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:3001

FROM node:24.19.0-bookworm-slim AS build
WORKDIR /repo
ARG STDU_WEB_COOKIE_PROFILE
ARG NEXT_PUBLIC_API_BASE_URL
RUN npm install --global pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/catalog-client/package.json packages/catalog-client/package.json
COPY packages/content-client/package.json packages/content-client/package.json
COPY packages/staff-client/package.json packages/staff-client/package.json
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
RUN --mount=type=cache,id=stdu-pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_PUBLIC_API_BASE_URL=${NEXT_PUBLIC_API_BASE_URL}
COPY tsconfig.base.json ./
COPY apps/web apps/web
COPY packages/catalog-client packages/catalog-client
COPY packages/content-client packages/content-client
COPY packages/staff-client packages/staff-client
RUN node apps/web/scripts/web-build-profile.mjs --build "$STDU_WEB_COOKIE_PROFILE" "$NEXT_PUBLIC_API_BASE_URL" \
    && node apps/web/scripts/web-build-profile.mjs --write-receipt "$STDU_WEB_COOKIE_PROFILE" "$NEXT_PUBLIC_API_BASE_URL" /tmp/web-build-profile.json \
    && pnpm --filter @stdu/web build

FROM node:24.19.0-bookworm-slim AS runtime
ARG STDU_WEB_COOKIE_PROFILE
ARG NEXT_PUBLIC_API_BASE_URL
ENV NEXT_PUBLIC_API_BASE_URL=${NEXT_PUBLIC_API_BASE_URL}
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build /repo/apps/web/scripts/web-build-profile.mjs /app/web-build-profile.mjs
COPY --from=build /tmp/web-build-profile.json /app/web-build-profile.json
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["sh", "-c", "node /app/web-build-profile.mjs --runtime /app/web-build-profile.json && exec node apps/web/server.js"]
