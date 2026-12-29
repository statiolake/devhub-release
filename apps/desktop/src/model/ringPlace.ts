/** The place `index` steps come to in a ring of `length`: past an end, on from the other. */
export function ringPlace(index: number, length: number): number {
  return ((index % length) + length) % length;
}
