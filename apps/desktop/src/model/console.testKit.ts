/**
 * What the code under test logs, heard and kept off the test's own output.
 */

import { onTestFinished, vi } from "vitest";

/** The console's `level` for the rest of this test: the spy holds what was said. */
export function hushed(level: "error" | "warn" | "log" | "info" | "debug") {
  const heard = vi.spyOn(console, level).mockImplementation(() => undefined);
  onTestFinished(() => heard.mockRestore());
  return heard;
}
