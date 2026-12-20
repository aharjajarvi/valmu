# syntax=docker/dockerfile:1
# Every suite (`npm run check`) inside a Debian container (T-018 O7, D-024): the same Debian release
# as the Valmu image, with Node.js and the headless Chromium of the end-to-end suite. This image is
# for tests only and is never shipped.
#
#   npm run check:docker      (scripts/docker-check.ts: builds, runs under the check lock, copies results out)
#
# The base is pinned by digest (D-082, T-052 T1): the `-linux-docker` screenshot baselines are made with
# this image on the development PC and compared with it in CI, at `threshold: 0`, so both must build
# from the same base. The digest is the multi-platform index of the tag `node:22.22.0-bookworm-slim`,
# read with `docker buildx imagetools inspect` on 2026-11-15. To move to another tag, change both here,
# then make the `-linux-docker` baselines again (docs/ENVIRONMENT.md § Test).
ARG BASE=node:22.22.0-bookworm-slim@sha256:dd9d21971ec4395903fa6143c2b9267d048ae01ca6d3ea96f16cb30df6187d94
FROM ${BASE}
ARG BASE

# LANG: the base image sets no locale, so programs run in the C locale (ASCII). Chromium on Linux
# converts a download's file name to the locale's character set, and in the C locale a name with
# `åäö` becomes "download" (T-018 D1). C.UTF-8 is built into Debian's C library; no locale package.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    CI=1 \
    LANG=C.UTF-8

# The fonts of the screenshot baselines (e2e/screenshot-fonts.css): Liberation Sans and Liberation
# Mono with their bold faces. `npx playwright install --with-deps` below also asks for it, with other
# fonts (CI run 43501653605, T-018 F3); it is named here so that the baselines do not depend on that
# list. `fonts-liberation` has Sans, Serif and Mono in regular, bold, italic and bold italic. `fontconfig`
# brings `fc-cache` and `fc-list`; the build stops here if a face is missing (T-018 S2).
#
# /etc/valmu-check-image marks the check image (e2e/check-image.ts): only here does Linux compare
# screenshots, against the `-linux-docker` set. Not /.dockerenv, which every container has.
RUN echo "$BASE" > /etc/valmu-check-image \
 && apt-get update \
 && apt-get install -y --no-install-recommends fonts-liberation fontconfig \
 && rm -rf /var/lib/apt/lists/* \
 && fc-cache -f \
 && test "$(locale charmap)" = UTF-8 \
 && for face in 'Liberation Sans:style=Regular' 'Liberation Sans:style=Bold' 'Liberation Mono:style=Regular' 'Liberation Mono:style=Bold'; do \
      test -n "$(fc-list "$face" file)" || { echo "font missing: $face"; exit 1; }; \
      echo "font: $face -> $(fc-list "$face" file)"; \
    done

WORKDIR /repo
COPY . .
# The report of e2e/screenshot-fonts-report.sh comes after `--with-deps`, which may add fonts (T-018 F3).
RUN npm ci \
 && npx playwright install --with-deps --only-shell chromium \
 && sh e2e/screenshot-fonts-report.sh \
 && chown -R node:node /repo

USER node
CMD ["npm", "run", "check"]
