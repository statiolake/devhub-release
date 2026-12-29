/**
 * How much of a limit is used, in a `mac-progress` track: every usage meter's
 * bar (the Sidebar's rows, their tooltip, the context under the composer).
 * Its ink is the level's (`data-level`, `usageLimits.css`).
 */

import { clamp } from "../../model/clamp";
export function UsageBar({
  percent,
}: {
  readonly percent: number | undefined;
}) {
  return (
    <span
      className="mac-progress-bar"
      data-usage=""
      style={{
        width: `${String(clamp(percent ?? 0, 0, 100))}%`,
      }}
    />
  );
}
