FROM node:22-slim
RUN npm install -g pnpm@10.34.9
WORKDIR /app
COPY . .
# Dev dependencies stay: the pre-deploy migration runs through tsx.
RUN pnpm install --frozen-lockfile && pnpm --filter @360events/api build
ENV NODE_ENV=production
WORKDIR /app/apps/api
CMD ["node", "dist/index.js"]
