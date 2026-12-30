export function ringPlace(index: number, length: number): number {
  return ((index % length) + length) % length;
}
