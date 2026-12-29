/** Where field `key` of what is at `path` is, as a refusal names it; `path` empty: the whole. */
export function keyUnder(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}
