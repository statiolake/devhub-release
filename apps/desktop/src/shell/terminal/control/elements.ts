/**
 * What a terminal surface is made of, in its host: the cells, the cursor
 * over them, an IME's preedit, and the hidden textarea that has the keys.
 */

export interface TerminalElements {
  /** The surface's own element, in the component's frame. */
  readonly host: HTMLElement;
  /** The cells: the grid painter's root. */
  readonly grids: HTMLDivElement;
  readonly cursor: HTMLDivElement;
  readonly ink: HTMLDivElement;
  readonly inkCanvas: HTMLCanvasElement;
  readonly preedit: HTMLCanvasElement;
  /** What the person types into. */
  readonly input: HTMLTextAreaElement;
}

/** The elements, made and put in `host`. */
export function terminalElements(
  host: HTMLElement,
  surfaceLabel: string,
): TerminalElements {
  const grids = document.createElement("div");
  grids.className = "grid-surface control-grids";
  const cursor = document.createElement("div");
  cursor.className = "control-cursor";
  // The text under a block cursor, in its colours (`cursorInk.ts`): the
  // grid's cells painted as their rows paint them, placed on the text
  // inside the cursor, which cuts them.
  const ink = document.createElement("div");
  ink.className = "control-cursor-ink";
  const inkCanvas = document.createElement("canvas");
  ink.append(inkCanvas);
  cursor.append(ink);
  // An IME's preedit, drawn at the cursor (`model/ime.ts`).
  const preedit = document.createElement("canvas");
  preedit.className = "control-preedit";
  preedit.hidden = true;
  const input = document.createElement("textarea");
  input.className = "control-input";
  input.dataset["focusHome"] = "";
  input.setAttribute("aria-label", `${surfaceLabel} terminal input`);
  input.autocapitalize = "off";
  input.spellcheck = false;
  host.append(grids, cursor, preedit, input);
  return { host, grids, cursor, ink, inkCanvas, preedit, input };
}
