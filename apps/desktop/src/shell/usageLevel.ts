/**
 * How near its end a measure of use is, as every usage meter colours it
 * (`docs/design-language.md`). A meter puts it in its `data-level`, by which
 * the ink is keyed (`usageLimits.css`, `--usage-ink`).
 */
export type UsageLevel = "calm" | "near" | "at";

export function usageLevel(percent: number | undefined): UsageLevel {
  if (percent === undefined || percent < 75) return "calm";
  return percent < 90 ? "near" : "at";
}
