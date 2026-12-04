FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    HOME=/tmp \
    XDG_CONFIG_HOME=/tmp \
    XDG_CACHE_HOME=/tmp \
    CHROMIUM_PATH=/usr/bin/chromium

RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    fonts-noto-cjk \
    fonts-noto-color-emoji \
    fonts-dejavu-core \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && fc-cache -f

RUN apt-get update && apt-get install -y --no-install-recommends \
    fonts-inter \
    fonts-jetbrains-mono \
    && rm -rf /var/lib/apt/lists/* \
    && fc-cache -f

WORKDIR /opt/renderer
COPY package.json /opt/renderer/package.json
RUN npm install --omit=dev --no-audit --no-fund \
    && npm cache clean --force \
    && chmod -R a+rX /opt/renderer
COPY render.mjs /opt/renderer/render.mjs
RUN chmod a+r /opt/renderer/render.mjs

USER 65534:65534
ENTRYPOINT ["node", "/opt/renderer/render.mjs"]
