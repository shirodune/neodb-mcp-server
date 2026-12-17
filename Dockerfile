# syntax=docker/dockerfile:1
# Build: docker build -t neodb-mcp-server .
# stdio: docker run -i --rm -e NEODB_TOKEN=... neodb-mcp-server
# HTTP:  docker run -d -p 127.0.0.1:3000:3000 -e MCP_TRANSPORT=http neodb-mcp-server

FROM node:26-alpine AS build
WORKDIR /app
RUN npm install -g pnpm@12.29.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build && pnpm prune --prod

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
ENTRYPOINT ["node", "dist/index.js"]
