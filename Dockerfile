FROM node:24-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.6.5 --activate
COPY . .
RUN pnpm install --no-frozen-lockfile && pnpm build && pnpm build:dashboard

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4000
COPY --from=builder /app .
EXPOSE 4000
CMD ["node", "server/dist/cli.js"]
