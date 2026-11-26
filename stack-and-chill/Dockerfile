# Stack & Chill: production image. Build with: docker build -t stack-and-chill .
# NOTE: there is no package-lock.json in this repository yet. Run `npm install` once on a networked machine and commit the lock file,
# then change `npm install` below to `npm ci` so builds are reproducible.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build && npm run typecheck && npm prune --omit=dev --ignore-scripts=false

FROM node:24-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5173 STACKCHILL_DATA_DIR=/var/lib/stackchill
WORKDIR /app
RUN useradd --system --uid 10001 --home /app stackchill && mkdir -p /var/lib/stackchill && chown stackchill /var/lib/stackchill
COPY --from=build --chown=stackchill /app /app
# tsx is a devDependency used to run the TypeScript server; keep it available in the runtime image.
RUN npm install --no-save --no-audit --no-fund tsx@^4 && chown -R stackchill /app/node_modules
USER stackchill
VOLUME ["/var/lib/stackchill"]
EXPOSE 5173
HEALTHCHECK --interval=30s --timeout=4s --start-period=20s CMD node -e "fetch('http://127.0.0.1:5173/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "server/index.ts"]
