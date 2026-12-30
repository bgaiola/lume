FROM node:22-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* && npm install --global pnpm@10.33.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY services/signaling ./services/signaling
RUN pnpm install --frozen-lockfile && pnpm --filter @lume/api run db:generate && pnpm exec turbo run build --filter=@lume/api --filter=@lume/signaling
# The commit it was made from. Both services repeat it when asked for their health.
ARG LUME_RELEASE=dev
ENV LUME_RELEASE=$LUME_RELEASE
# A number of its own. The one of `node` is also that of the first person of most machines, and whatever cleans up
# after them would end these programs too.
ENV HOME=/tmp
USER 10001:10001
CMD ["node", "apps/api/dist/main.js"]
