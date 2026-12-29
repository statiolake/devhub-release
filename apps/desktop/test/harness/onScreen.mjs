/**
 * What a suite asks of the window's document to know what is on screen: each
 * an expression the page evaluates.
 */

/** The elements `selector` finds that are on screen: laid out in a box, which one hidden is not. */
export const laidOut = (selector) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((one) => one.getClientRects().length > 0)`;

/** Presses the one of the elements `selector` finds that says `words`. */
export const pressing = (selector, words) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find((one) => one.textContent.trim() === ${JSON.stringify(words)}).click()`;

/** The document has drawn its regions. */
export const DOCUMENT_DRAWN = `document.querySelector("[data-region]") !== null`;

/** A terminal's first picture is drawn. */
export const TERMINAL_DRAWN =
  "!!document.querySelector('.control-grids .grid-canvas')";

/** An Editor window shows its lines. */
export const EDITOR_DRAWN = `[...document.querySelectorAll(".region[data-of='editor']:not([data-hidden]) .view-lines")].some((el) => el.getBoundingClientRect().width > 0)`;

/** An Editor window shows its lines, and has the keys. */
export const EDITOR_HAS_KEYS = `document.hasFocus() && ${EDITOR_DRAWN} && document.activeElement?.closest("[data-of='editor']") != null`;

/** The command line, and the field in it that is typed in (selectors). */
export const COMMAND_LINE = ".devhub-editor-cmdline";
export const COMMAND_LINE_FIELD = ".devhub-editor-cmdline-line";

/** The command line is open, and has the keys. */
export const LINE_HAS_KEYS = `document.querySelector(${JSON.stringify(COMMAND_LINE_FIELD)})?.contains(document.activeElement) === true`;

/** The Editor's page is up: its probe, and an editor (an expression). */
export const EDITOR_UP = `!!window.devhubEditorProbe && !!document.querySelector(".monaco-editor")`;

/** The input Monaco types through (a selector). */
export const EDITOR_INPUT = "textarea.inputarea";

/** The Editor's question at the cursor (a selector). */
export const EDITOR_QUESTION = ".devhub-editor-question";

/** The menu of completions on screen, and its rows (selectors). */
export const SUGGESTIONS = ".suggest-widget.visible";
export const SUGGESTION_ROWS = `${SUGGESTIONS} .monaco-list-row`;

/** A conversation's transcript (a selector). */
export const TRANSCRIPT = ".conversation-transcript";

/** Text Monaco drew, with the spaces it draws as no-break ones; and the same as what is called on a string of the page's. */
export const PLAIN_SPACES = `.replaceAll("\\u00a0", " ")`;
export const plainSpaces = (text) => text.replaceAll("\u00a0", " ");

/** The field of an Agent's composer (a selector): a region's says whose. */
export const COMPOSER_FIELD = "textarea.conversation-composer-input";

/** The Workspace on screen, as the document's own snapshot has it. */
export const WORKSPACE_SHOWN = `new Promise((heard) => window.devhub.onSnapshot(heard)).then((s) => s.workspaces.find((one) => one.id === s.selection.context.workspaceId))`;

/**
 * The panes the tree on screen draws: id, kind, whether each has the mark or
 * a file tree in it, and its box.
 */
export const PANES_SHOWN = `[...document.querySelectorAll(".region[data-region='page']:not([data-hidden]) .pane-page")].map((one) => { const box = one.getBoundingClientRect(); return { id: one.dataset.pane, of: one.dataset.of, focused: one.dataset.focused !== undefined, tree: one.querySelector(".devhub-editor-tree") !== null, left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right), bottom: Math.round(box.bottom), height: Math.round(box.height) }; })`;

/** The pane on screen that its tree focuses. */
export const FOCUSED_PANE = `document.querySelector(".region[data-region='page']:not([data-hidden]) .pane-page[data-focused]")`;

/** The region of `folder`'s file tree, where it is on screen (a selector). */
export const treeShown = (folder) =>
  `.region[data-region-key=${JSON.stringify(`tree:${folder}`)}]:not([data-hidden])`;

/** The middle of the element `selector` finds, in its page's pixels. */
export const middleOf = (selector) =>
  `(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }; })()`;

/**
 * Until the document's frame with `selector`'s element in it is on the
 * screen: what a person sees before they press it, and what Chromium routes
 * a press by (it hit-tests the frame it has drawn, `docs/decisions/window.md`).
 * Without a selector, a mark added now: every change made before it is then
 * on the screen too. The time is Chromium's own for an element's first paint
 * (Element Timing, `renderTime`: when its frame was presented), so the
 * element has text and is made with an `elementtiming` attribute. Two
 * `requestAnimationFrame`s are not this: measured, a menu's frame was
 * presented after them in about half the runs, by up to 20 ms. Asked of the window's document, or of a tab's page:
 * a press on the window is routed to the page under it by the frame that
 * page has drawn, which after a navigation is its new document's.
 */
export const presented = (selector) => `new Promise((done) => {
  let element = ${selector === undefined ? "null" : `document.querySelector(${JSON.stringify(selector)})`};
  const mark = element === null;
  if (mark) {
    element = document.createElement("div");
    element.textContent = "·";
    element.style.cssText = "position:fixed;left:0;bottom:0;font-size:8px;line-height:8px;pointer-events:none";
    element.setAttribute("elementtiming", "presented");
  }
  const seen = new PerformanceObserver((list) => {
    if (!list.getEntries().some((one) => one.element === element && one.renderTime > 0)) return;
    seen.disconnect();
    if (mark) element.remove();
    done(true);
  });
  seen.observe({ type: "element", buffered: true });
  if (mark) document.body.append(element);
})`;

/**
 * A document's animation frames and timer ticks (every 10 ms), counted from
 * the first asking, with its visibility: `more` is what else is counted (the
 * fields it starts with, in JavaScript), `watch` the statements that count it
 * in `drawn`.
 */
export const drawnCount = (more = "", watch = "") => `(() => {
  if (!window.__drawn) {
    const drawn = (window.__drawn = { frames: 0, ticks: 0, ${more} });
    (function frame() { drawn.frames++; requestAnimationFrame(frame); })();
    setInterval(() => drawn.ticks++, 10);
    ${watch}
  }
  return { ...window.__drawn, state: document.visibilityState, focus: document.hasFocus() };
})()`;

/**
 * How many frames and ticks a second there were between two readings
 * (`drawnCount`) `since` (epoch ms) apart.
 */
export const drawnRate = (before, after, since) => {
  const seconds = (Date.now() - since) / 1000;
  return {
    frames: Math.round((after.frames - before.frames) / seconds),
    ticks: Math.round((after.ticks - before.ticks) / seconds),
    state: after.state,
  };
};

/** In a sampler's script: `box(el)`, an element's box in whole pixels, as a string that two frames are compared by. */
export const SAMPLED_BOX = `const box = (el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round).join(","); };`;
