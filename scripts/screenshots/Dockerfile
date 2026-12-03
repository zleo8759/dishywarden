# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# Browser for scripts/screenshots/run.mjs: Playwright's Chromium plus the CJK
# fonts the Chinese, Japanese and Korean screenshots need.
FROM mcr.microsoft.com/playwright:v1.57.0-noble
RUN apt-get update \
  && apt-get install -y --no-install-recommends fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/shot
RUN npm init -y >/dev/null && npm install --no-audit --no-fund playwright@1.57.0
