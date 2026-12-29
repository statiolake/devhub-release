/** Whether `version`, by its numbers, is `since` or later; a number it does not give is 0. */
export function numbersAtLeast(
  version: readonly number[],
  since: readonly number[],
): boolean {
  for (const [at, need] of since.entries()) {
    const have = version[at] ?? 0;
    if (have !== need) return have > need;
  }
  return true;
}

/** Whether the program's `version` is `since` or later. One that does not start as three numbers is not. */
export function atLeast(
  version: string | undefined,
  since: readonly [number, number, number],
): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)/u.exec(version ?? "");
  return parts !== null && numbersAtLeast(parts.slice(1).map(Number), since);
}
