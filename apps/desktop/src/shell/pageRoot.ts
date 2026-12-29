/** The element a page is drawn in: every page's document has it. */
export function pageRoot(): HTMLElement {
  const root = document.getElementById("root");
  if (root === null) throw new Error("this page has no #root element");
  return root;
}
