import { onTestFinished, vi } from "vitest";

/** The console's `level` for the rest of this test: the spy holds what was said. */
export function hushed(level: "error" | "warn" | "log" | "info" | "debug") {
  const heard = vi.spyOn(console, level).mockImplementation(() => undefined);
  onTestFinished(() => heard.mockRestore());
  return heard;
}

/** What `run` logs at `level`, a line each, and nothing logged before or after it. */
export function loggedBy(level: "error" | "warn", run: () => void): string[] {
  const was = console[level];
  const logged: string[] = [];
  console[level] = (line: unknown) => void logged.push(String(line));
  try {
    run();
  } finally {
    console[level] = was;
  }
  return logged;
}
