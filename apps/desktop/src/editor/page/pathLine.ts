/**
 * A window's path line, its first line (`docs/editor.md` "The chrome:
 * status lines, command input, messages"): its buffer's name (`shownName`),
 * one part per folder with a chevron between, the last part the name.
 */

/**
 * The path line of `frame`, empty until it is written. The path is isolated
 * in it (`bdi`), left to right: the line itself runs from the right, which
 * puts the ellipsis of one too long at its head.
 */
export function addPathLine(frame: HTMLElement): void {
  const doc = frame.ownerDocument;
  const line = doc.createElement("div");
  line.className = "devhub-editor-path";
  const path = doc.createElement("bdi");
  path.dir = "ltr";
  line.append(path);
  frame.append(line);
}

export function writePathLine(frame: HTMLElement, name: string): void {
  const line = frame.querySelector<HTMLElement>(":scope > .devhub-editor-path");
  if (line === null || line.dataset["name"] === name) return;
  line.dataset["name"] = name;
  const doc = line.ownerDocument;
  const parts = name.split("/").filter((part) => part !== "");
  const nodes: Node[] = [];
  for (const [index, part] of (parts.length > 0 ? parts : [name]).entries()) {
    if (index > 0) {
      const chevron = doc.createElement("span");
      chevron.className =
        "codicon codicon-chevron-right devhub-editor-path-chevron";
      chevron.setAttribute("aria-hidden", "true");
      nodes.push(chevron);
    }
    const span = doc.createElement("span");
    span.className = "devhub-editor-path-part";
    span.textContent = part;
    nodes.push(span);
  }
  line.title = name;
  line.firstElementChild?.replaceChildren(...nodes);
}
