/**
 * What a suite asks of the window's document to know what is on screen: each
 * an expression the page evaluates.
 */

/** Laid out in a box, which one hidden is not. */
export const laidOut = (selector) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((one) => one.getClientRects().length > 0)`;

export const pressing = (selector, words) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find((one) => one.textContent.trim() === ${JSON.stringify(words)}).click()`;

export const DOCUMENT_DRAWN = `document.querySelector("[data-region]") !== null`;

export const TERMINAL_DRAWN =
  "!!document.querySelector('.control-grids .grid-canvas')";

export const EDITOR_DRAWN = `[...document.querySelectorAll(".region[data-of='editor']:not([data-hidden]) .view-lines")].some((el) => el.getBoundingClientRect().width > 0)`;

export const EDITOR_HAS_KEYS = `document.hasFocus() && ${EDITOR_DRAWN} && document.activeElement?.closest("[data-of='editor']") != null`;

export const COMMAND_LINE = ".devhub-editor-cmdline";
export const COMMAND_LINE_FIELD = ".devhub-editor-cmdline-line";

/**
 * Of the command line's `field` (a function in the page): the line the field
 * shows, those above it are history.
 */
export const LINE_TYPED = `((field) => {
  const box = field.getBoundingClientRect();
  return [...field.querySelectorAll(".view-line")].find((one) => {
    const at = one.getBoundingClientRect();
    return at.top >= box.top - 1 && at.bottom <= box.bottom + 1;
  });
})`;

export const LINE_HAS_KEYS = `document.querySelector(${JSON.stringify(COMMAND_LINE_FIELD)})?.contains(document.activeElement) === true`;

export const EDITOR_UP = `!!window.devhubEditorProbe && !!document.querySelector(".monaco-editor")`;

export const EDITOR_INPUT = "textarea.inputarea";

export const EDITOR_QUESTION = ".devhub-editor-question";

export const SUGGESTIONS = ".suggest-widget.visible";
export const SUGGESTION_ROWS = `${SUGGESTIONS} .monaco-list-row`;

export const editorShows = (words) =>
  `[...document.querySelectorAll(".region:not([data-hidden]) .view-lines")].some((one) => one.textContent${PLAIN_SPACES}.includes(${JSON.stringify(words)}))`;

export const TRANSCRIPT = ".conversation-transcript";

/**
 * Monaco draws a space as a no-break one, injected and ghost text's too.
 * `PLAIN_SPACES` is what is called on a string of the page's.
 */
export const PLAIN_SPACES = `.replaceAll("\\u00a0", " ")`;
export const plainSpaces = (text) => text.replaceAll("\u00a0", " ");

export const COMPOSER_FIELD = "textarea.conversation-composer-input";

export const WORKSPACE_SHOWN = `new Promise((heard) => window.devhub.onSnapshot(heard)).then((s) => s.workspaces.find((one) => one.id === s.selection.context.workspaceId))`;

/** The panes the tree on screen draws. */
export const PANES_SHOWN = `[...document.querySelectorAll(".region[data-region='page']:not([data-hidden]) .pane-page")].map((one) => { const box = one.getBoundingClientRect(); return { id: one.dataset.pane, of: one.dataset.of, focused: one.dataset.focused !== undefined, tree: one.querySelector(".devhub-editor-tree") !== null, left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right), bottom: Math.round(box.bottom), height: Math.round(box.height) }; })`;

export const FOCUSED_PANE = `document.querySelector(".region[data-region='page']:not([data-hidden]) .pane-page[data-focused]")`;

export const treeShown = (folder) =>
  `.region[data-region-key=${JSON.stringify(`tree:${folder}`)}]:not([data-hidden])`;

/** In its page's pixels. */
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

/** `since` is epoch ms. */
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
