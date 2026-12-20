#!/bin/sh
# What fontconfig gives for the fonts of the Linux screenshot baselines (T-018 F3), printed by the
# ubuntu-latest job of .github/workflows/ci.yml and by the build of packaging/docker/check.Dockerfile.
# It only reports; e2e/screenshot-fonts.ts fails the test, naming each element and the font Chromium
# drew it with. Chromium asks fontconfig for each family name and weight of the CSS, so these lines
# show what it got: the pinned families at regular, semibold (CSS 600) and bold (CSS 700), the generic
# families and `system-ui` (the app's own stack), and the Windows names the app's stack also lists.
set -u
for pattern in \
  'Liberation Sans' 'Liberation Sans:weight=demibold' 'Liberation Sans:weight=bold' \
  'Liberation Mono' 'Liberation Mono:weight=bold' \
  'sans-serif' 'sans-serif:weight=bold' 'monospace' 'system-ui' 'Segoe UI' 'Consolas'; do
  echo "fc-match '$pattern' -> $(fc-match -f '%{family} / %{style} / %{weight} / %{file}' "$pattern")"
done
echo "font families installed: $(fc-list : family | sort -u | tr '\n' ';')"
