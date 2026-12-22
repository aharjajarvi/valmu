/**
 * The slack of the speed targets in the tests (D-097). The owner, 2026-12-22: "go with longer
 * timeouts since this is early build and performance tuning should only come later". A test whose
 * time limit stands for a speed target of the spec (§ 2, § 11, § 12.2, § 12.5) names the target and
 * fails only above `target * TIME_SLACK`, so that the shared CI runners (up to 13 times slower than
 * Ubuntu in the same run, T-063 L2) do not fail it. The performance work makes the targets binding
 * again by setting this back to 1.
 */
export const TIME_SLACK = 5;
