/** `sha256sum`'s own lines (`<sha256>  <name>`, `*` before a name read as binary): the sum of each name. */
export function sha256Sums(text: string): ReadonlyMap<string, string> {
  return new Map(
    text.split("\n").flatMap((line): [string, string][] => {
      const [, sum, name] =
        /^([0-9a-f]{64})\s+\*?(\S+)$/u.exec(line.trim()) ?? [];
      return sum === undefined || name === undefined ? [] : [[name, sum]];
    }),
  );
}
