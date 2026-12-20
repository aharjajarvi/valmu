// Where Linux screenshots are compared (D-082, T-052): only inside the check image
// (packaging/docker/check.Dockerfile), on the development PC and in CI. Read by playwright.config.ts
// (the name of the baseline set), e2e/theme.spec.ts (the skip) and scripts/check.ts (which skip it allows).
import { existsSync } from 'node:fs';

/**
 * The file that check.Dockerfile writes, with the pinned base image in it. Not `/.dockerenv`: Docker
 * writes that into every container, and only the check image has the system libraries and fonts that
 * the `-linux-docker` baselines were drawn with.
 */
export const CHECK_IMAGE_MARKER = '/etc/valmu-check-image';

/** True inside the check image. */
export function inCheckImage(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'linux' && existsSync(CHECK_IMAGE_MARKER);
}

/** True where the screenshot tests skip: on Linux outside the check image (the Ubuntu job of CI). */
export function screenshotsSkipped(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'linux' && !inCheckImage(platform);
}

/**
 * The reason of that skip. `npm run check` fails on any skipped test, except one with this reason on
 * Linux outside the check image; inside the check image this skip fails the run like any other (T-052 T2).
 */
export const SCREENSHOT_SKIP_REASON = 'D-082: on Linux, screenshots are compared only inside the check image';
