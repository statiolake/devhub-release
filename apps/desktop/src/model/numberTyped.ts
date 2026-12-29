/** The number `text` spells; `NaN` when it spells none, an empty one too (`Number("")` is 0). */
export function numberTyped(text: string): number {
  return text.trim() === "" ? Number.NaN : Number(text);
}
