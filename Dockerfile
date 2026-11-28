# Remote (HTTP) Zoodex MCP server, e.g. for ChatGPT connectors.
#   docker build -t zoodex-mcp .
#   docker run -d -p 8787:8787 -v zoodex-data:/data -e ZOODEX_HTTP_TOKEN=<long-random-secret> zoodex-mcp
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npx tsc -p tsconfig.json

FROM node:22-slim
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
VOLUME /data
EXPOSE 8787
USER node
CMD ["node", "dist/index.js", "--http"]
