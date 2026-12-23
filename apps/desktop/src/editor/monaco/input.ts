/**
 * What reaches the Editor from the keyboard and the clipboard
 * (`docs/editor.md` "Keys: what reaches Monaco", "Paste and the mouse",
 * "IME and Japanese input"): the page's listeners in front of Monaco.
 *
 * - **keydown**, on the Editor's element in the capture phase, before Monaco's own
 *   listeners: a key of an IME composition or a dead key (`keys.ts`'
 *   `compose`) is let through to Monaco's textarea, which is writable only
 *   in insert and replace mode. Every other key is `preventDefault`ed and
 *   stopped first, whether the engine uses it or not, and then given to the
 *   engine, so no key ever reaches Monaco's keybindings, not even one the
 *   engine throws on (the throw goes on up: the page reports it).
 * - **paste, copy, cut**, on the Editor's element in the capture phase: never Monaco's.
 *   They are the clipboard acts' own keys, `<Paste>`, `<Copy>` and `<Cut>`
 *   (`ACT_KEYS`; G1 binds them in every mode on every platform, beside the
 *   platform's chords); a paste first hands its text to the page
 *   (`onPasteText`), which keeps the clipboard copy the engine reads, and a
 *   copy or cut gives its event that copy afterwards (a cancelled copy
 *   writes its event's data, and would otherwise empty the clipboard).
 * - **drop**: refused outside insert and replace mode. In them the dropped
 *   text is typed through the view's `type` and given to the engine as a
 *   commit, as an IME commit is.
 * - **compositions**: Monaco types them; the engine hears each commit once
 *   (`model/ime.ts`), in the bubble phase on the Editor's element, after Monaco's own handler
 *   on the textarea has applied it.
 */

import { isTyping } from "../core/types";
import { BaseKeys } from "../../shell/surfaces/baseKeys";
import { ACT_KEYS } from "../core/keys";
import type { Key, Mode } from "../core/types";
import type { InsertPrimitives } from "../core/view";
import {
  IME_IDLE,
  imeStep,
  type ImeEvent,
  type ImeState,
} from "../../model/ime";
import { readKey } from "./keys";

/** What the listeners drive: the engine's input, and what they read of it. */
export interface InputTarget {
  readonly mode: Mode;
  /** Whether the next key or commit is a character argument. */
  readonly awaitsChar: boolean;
  handleKey(key: Key): void;
  handleCommit(text: string): void;
}

export interface InputOptions {
  /**
   * The Editor's own element: what it hears is what happens in it, and a
   * key in another region of the window's document is not its.
   */
  readonly root: HTMLElement;
  readonly target: InputTarget;
  /** The view's insert primitives (a drop types through them). */
  readonly insert: InsertPrimitives;
  /** Whether Option is Meta (`[terminal] mac_option_is_meta`). */
  readonly optionIsMeta: () => boolean;
  /**
   * An event someone else takes (what is typed, composed, pasted, copied or
   * dropped at a field drawn in the root): the listeners leave it alone.
   */
  readonly passThrough?: (event: Event) => boolean;
  /** A paste's text, before `<Paste>` reaches the engine. */
  readonly onPasteText?: (text: string) => void;
  /**
   * The clipboard's text as the engine left it (the page's copy). A
   * cancelled copy or cut writes its event's data to the system clipboard,
   * so the event is given this, rather than nothing.
   */
  readonly clipboardText: () => string;
}

export const CLIPBOARD_KEYS: Readonly<Record<"paste" | "copy" | "cut", Key>> = {
  paste: ACT_KEYS.paste,
  copy: ACT_KEYS.copy,
  cut: ACT_KEYS.cut,
};

/** Install the listeners; the result removes them. */
export function listenInput(options: InputOptions): { dispose(): void } {
  const { root: win, target } = options;
  const layout = new BaseKeys();
  let ime: ImeState = IME_IDLE;

  const onKeyDown = (event: KeyboardEvent) => {
    const read = readKey(event, options.optionIsMeta(), layout);
    if (read.kind === "compose") return;
    layout.learn(event);
    event.preventDefault();
    event.stopPropagation();
    if (read.kind === "key") target.handleKey(read.key);
  };

  const onClipboard = (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const kind = event.type as "paste" | "copy" | "cut";
    if (kind === "paste") {
      options.onPasteText?.(event.clipboardData?.getData("text/plain") ?? "");
    }
    try {
      target.handleKey(CLIPBOARD_KEYS[kind]);
    } finally {
      if (kind !== "paste") {
        event.clipboardData?.setData("text/plain", options.clipboardText());
      }
    }
  };

  const onDrop = (event: DragEvent) => {
    // Files from the OS are opened, not typed: the page's (`page/drops.ts`).
    if (event.dataTransfer?.types.includes("Files") === true) return;
    event.preventDefault();
    event.stopPropagation();
    if (!isTyping(target.mode) || target.awaitsChar) return;
    const text = event.dataTransfer?.getData("text/plain") ?? "";
    if (text === "") return;
    options.insert.type(text);
    target.handleCommit(text);
  };

  const step = (event: ImeEvent) => {
    const next = imeStep(ime, event);
    ime = next.state;
    if (next.commit !== undefined) target.handleCommit(next.commit);
  };
  const onCompositionStart = () => step({ type: "compositionstart" });
  const onCompositionEnd = (event: CompositionEvent) =>
    step({ type: "compositionend", data: event.data });
  const onInput = (event: Event) => {
    const e = event as InputEvent;
    step({
      type: "input",
      inputType: e.inputType,
      data: e.data,
      isComposing: e.isComposing,
    });
  };
  // The focus left the Editor, or the window went to the back.
  const onBlur = () => step({ type: "reset" });

  // What a field of its own hears in the root is the field's, all of it.
  const ours =
    <E extends Event>(listener: (event: E) => void): EventListener =>
    (event) => {
      if (options.passThrough?.(event) !== true) listener(event as E);
    };
  const capture: [string, EventListener][] = [
    ["keydown", ours(onKeyDown)],
    ["paste", ours(onClipboard)],
    ["copy", ours(onClipboard)],
    ["cut", ours(onClipboard)],
    ["drop", ours(onDrop)],
  ];
  const bubble: [string, EventListener][] = [
    ["compositionstart", ours(onCompositionStart)],
    ["compositionend", ours(onCompositionEnd)],
    ["input", ours(onInput)],
    ["focusout", onBlur],
  ];
  for (const [type, listener] of capture) {
    win.addEventListener(type, listener, true);
  }
  for (const [type, listener] of bubble) win.addEventListener(type, listener);
  return {
    dispose() {
      for (const [type, listener] of capture) {
        win.removeEventListener(type, listener, true);
      }
      for (const [type, listener] of bubble) {
        win.removeEventListener(type, listener);
      }
    },
  };
}
