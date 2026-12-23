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
