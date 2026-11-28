# Remote (HTTP) Zoodex MCP server, e.g. for ChatGPT connectors.
# Prebuilt image: ghcr.io/mrmohebi/zoodex-mcp:latest
#   docker run -d -p 8787:8787 -v zoodex-data:/data -e ZOODEX_HTTP_TOKEN=<long-random-secret> ghcr.io/mrmohebi/zoodex-mcp
# Build yourself:
#   docker build -t zoodex-mcp .
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npx tsc -p tsconfig.json

FROM node:22-slim
LABEL org.opencontainers.image.source="https://github.com/MrMohebi/zoodex-mcp" \
      org.opencontainers.image.url="https://zoodex.m17i.xyz" \
      org.opencontainers.image.licenses="MIT"
WORKDIR /app
ENV NODE_ENV=production \
    ZOODEX_TRANSPORT=http \
    ZOODEX_HTTP_HOST=0.0.0.0 \
    ZOODEX_HTTP_PORT=8787 \
    ZOODEX_SESSION_FILE=/data/session.json
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/dist ./dist
COPY skills ./skills
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.ZOODEX_HTTP_PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
USER node
CMD ["node", "dist/index.js", "--http"]
