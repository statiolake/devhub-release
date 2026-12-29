import { wholePath } from "../../model/pathNames";
import { vi } from "vitest";

/** A machine that has the files `held` says, as it says when asked, and no other. */
export function machineWith(
  held: readonly string[] | (() => readonly string[]),
) {
  return vi.fn((cwd: string | undefined, paths: readonly string[]) => {
    const files = typeof held === "function" ? held() : held;
    return Promise.resolve(
      paths.map((path) => {
        const absolute = wholePath(cwd ?? "", path);
        return files.includes(absolute) ? absolute : null;
      }),
    );
  });
}
