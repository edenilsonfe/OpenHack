# syntax=docker/dockerfile:1
# Builds OpenHack from this checkout (dashboard, CLI and embedded pentest engine)
# into the standalone Linux executable, then puts it in a slim runtime image with
# the Docker CLI for running pentests through the mounted Docker socket.

FROM oven/bun:1.4.5 AS build

WORKDIR /src
COPY package.json bun.lock .bun-version tsconfig.json vite.config.ts ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build:standalone


FROM docker:28-cli AS docker-cli


FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        socat \
    && rm -rf /var/lib/apt/lists/*

# Docker CLI + Buildx plugin: lets dashboard/CLI pentests create their sandboxes
# through the host's /var/run/docker.sock.
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-buildx /usr/local/libexec/docker/cli-plugins/docker-buildx

COPY --from=build /src/dist/openhack /usr/local/bin/openhack

RUN chmod 0755 /usr/local/bin/openhack \
    && mkdir -p /data /workspace \
    && chmod 0700 /data \
    && ln -s /workspace /root/workspace

COPY deploy/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/entrypoint.sh \
    && chmod 0755 /usr/local/bin/entrypoint.sh

ENV OPENHACK_HOME=/data \
    OPENHACK_PORT=6969 \
    OPENHACK_PROXY_PORT=16969 \
    OPENHACK_NO_UPDATE_CHECK=1

WORKDIR /workspace
EXPOSE 16969

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${OPENHACK_PORT:-6969}/api/health" >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
