/** A node of a page as a snapshot names it to an Agent: `e123` is node 123. */
export function refOf(node: number): string {
  return `e${String(node)}`;
}

/** The node `ref` names (`refOf`); undefined: it is no ref. */
export function nodeOfRef(ref: string): number | undefined {
  const digits = /^e(\d+)$/u.exec(ref)?.[1];
  return digits === undefined ? undefined : Number(digits);
}
