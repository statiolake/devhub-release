/**
 * Whether `element` is somewhere the person types text: the keys that are
 * characters are its, and no page's shortcut, answer or on-screen keyboard
 * rule takes them there. Asked of the focus, of a key's target.
 */
export function typesText(element: EventTarget | null): boolean {
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement)
    return !["button", "checkbox", "radio", "range"].includes(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

/** Whether `element` is a form's field with words typed in it, not only spaces. */
export function holdsWords(element: EventTarget | null): boolean {
  return (
    typesText(element) &&
    (element instanceof HTMLTextAreaElement ||
      element instanceof HTMLInputElement) &&
    element.value.trim() !== ""
  );
}

/**
 * Whether those words are the field's alone, so that they are lost with it: a
 * draft's are kept (`data-draft`), a secret's or a form's are not.
 */
export function holdsItsOwnWords(element: Element): boolean {
  return holdsWords(element) && !element.hasAttribute("data-draft");
}
