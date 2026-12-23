/** Whether the program's `version` is `since` or later. One that does not start as three numbers is not. */
export function atLeast(
  version: string | undefined,
  since: readonly [number, number, number],
): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)/u.exec(version ?? "");
  if (parts === null) return false;
  for (const [at, need] of since.entries()) {
    const have = Number(parts[at + 1]);
    if (have !== need) return have > need;
  }
  return true;
}
