/** Where the caret of a field written into by DevHub goes. */

type Field = HTMLInputElement | HTMLTextAreaElement;

/** To the end of its words: what is typed next goes on from them. */
export function caretToEnd(field: Field): void {
  const end = field.value.length;
  field.setSelectionRange(end, end);
}

/** `field` has the keys, its caret at `caret`, once the words given it are drawn in it. */
export function goOnAt(field: Field | null, caret: number): void {
  requestAnimationFrame(() => {
    field?.focus();
    field?.setSelectionRange(caret, caret);
  });
}
