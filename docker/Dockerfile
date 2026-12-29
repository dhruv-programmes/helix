# syntax=docker/dockerfile:1
# Two images from one file:
#   docker build -f docker/Dockerfile --target server -t helix .
#   docker build -f docker/Dockerfile --target runner -t helix-runner .

# pnpm comes from its own package, because the corepack in some Node.js images cannot start this version. It has to be the
# version in package.json. The first start fetches the program for this processor and checks its signature.
FROM node:22-bookworm-slim AS pnpm
ADD --checksum=sha256:ca362a16f2e1c3cfa81d406f3242446179a0e4aea457ba3e9e6c39e6476aba65 https://registry.npmjs.org/pnpm/-/pnpm-12.16.1.tgz /tmp/pnpm.tgz
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
  && mkdir /opt/pnpm-cli && tar -xzf /tmp/pnpm.tgz -C /opt/pnpm-cli --strip-components=1 && rm /tmp/pnpm.tgz \
  && chmod +x /opt/pnpm-cli/bin/pnpm.mjs && ln -s /opt/pnpm-cli/bin/pnpm.mjs /usr/local/bin/pnpm && pnpm --version

FROM pnpm AS build
ENV CI=true NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1
WORKDIR /src
# Dependencies depend only on the lockfile, so editing code does not download them again.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY scripts/only-pnpm.mjs scripts/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm config set store-dir /pnpm/store && pnpm fetch
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --offline
RUN pnpm --filter @helix/web --filter @helix/widget --filter @helix/api --filter @helix/runner build

FROM node:22-bookworm-slim AS server
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4000 HELIX_DATA_DIR=/data DATABASE_URL=embedded:/data/db WEB_DIR=/app/web WIDGET_DIR=/app/widget
WORKDIR /app
COPY --from=build /src/apps/api/dist ./
COPY --from=build /src/apps/web/out ./web
COPY --from=build /src/packages/widget/dist ./widget
# With the page as well, because that is what other people's browsers get.
COPY --from=build /src/apps/api/dist/THIRD_PARTY_LICENSES.txt ./web/
COPY LICENSE THIRD_PARTY.md ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/v1/system/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "main.js"]

FROM pnpm AS runner
# Which agents to install, as packages. For example: --build-arg AGENTS="@anthropic-ai/claude-code @openai/codex"
ARG AGENTS=""
ENV PNPM_HOME=/opt/pnpm
ENV PATH=$PNPM_HOME:$PNPM_HOME/bin:$PATH
# git for the work itself; bubblewrap and socat let Claude Code confine the commands it runs.
RUN apt-get update && apt-get install -y --no-install-recommends git bubblewrap socat ripgrep && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/pnpm && if [ -n "$AGENTS" ]; then pnpm add --global --allow-build=@anthropic-ai/claude-code $AGENTS; fi && chown -R node:node /opt/pnpm
COPY --from=build /src/apps/runner/dist /opt/helix-runner
COPY LICENSE /opt/helix-runner/
RUN echo '{"type":"module"}' > /opt/helix-runner/package.json && mkdir /work && chown node:node /work
USER node
WORKDIR /work
VOLUME /work
ENTRYPOINT ["node", "/opt/helix-runner/main.js"]
CMD ["--work-dir", "/work"]
