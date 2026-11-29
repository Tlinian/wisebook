FROM node:24.12.0-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
RUN npm ci --omit=dev && mkdir -p /app/server/data && chown -R node:node /app
COPY --chown=node:node server/src server/src
USER node
WORKDIR /app/server
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATABASE_PATH=/app/server/data/wisebook.db
EXPOSE 3000
CMD ["node", "src/index.ts"]
