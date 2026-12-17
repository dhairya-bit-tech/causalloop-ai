FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
COPY sample-app ./sample-app
COPY infrastructure ./infrastructure

RUN npm install --include=dev
RUN npm run build:packages && \
    npm run build -w @causalloop/replay-runner && \
    npm run build -w @causalloop/worker && \
    npm run build -w @causalloop/api && \
    npm run build -w @causalloop/web

ENV NODE_ENV=production
ENV EMBEDDED_REPLAY_RUNNER=true
ENV REPLAY_ISOLATION_MODE=subprocess
ENV QUEUE_DRIVER=auto
ENV PORT=4000
ENV REPLAY_RUNNER_PORT=4001
ENV REPLAY_RUNNER_URL=http://127.0.0.1:4001

EXPOSE 4000

CMD ["node", "apps/api/dist/index.js"]
