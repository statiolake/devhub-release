/**
 * How near its end a measure of use is, as every usage meter colours it: the
 * context under the composer, the Sidebar's rate-limit readout and the bars in
 * its tooltip. One rule, so a bar that is coloured in one place is coloured the
 * same in the others. A meter is quiet until it is `near` (75%), drawn in the
 * warning's colour (`--severity-warning`), and in the danger's
 * (`--severity-error`) when `at` its end (90%); nothing about a measure far
 * from its end is worth colour. The ink is one rule too, keyed by the level a
 * meter puts in its `data-level` (`usageLimits.css`, `--usage-ink`).
 */
export type UsageLevel = "calm" | "near" | "at";

export function usageLevel(percent: number | undefined): UsageLevel {
  if (percent === undefined || percent < 75) return "calm";
  return percent < 90 ? "near" : "at";
}
