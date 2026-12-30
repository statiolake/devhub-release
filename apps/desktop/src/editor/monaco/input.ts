/**
 * The page's listeners in front of Monaco. What each does is `docs/editor.md`'s
 * ("Keys: what reaches Monaco", "Paste and the mouse", "IME and Japanese
 * input").
 */

import { imeEventOf } from "../../shell/surfaces/imeEvents";
import { BaseKeys } from "../../shell/surfaces/baseKeys";
import { ACT_KEYS } from "../core/keys";
import type { Key } from "../core/types";
import type { InsertPrimitives } from "../core/view";
import { IME_IDLE, imeStep, type ImeState } from "../../model/ime";
import { readKey } from "./keys";

export interface InputTarget {
  readonly typesText: boolean;
  handleKey(key: Key): void;
  handleCommit(text: string): void;
}

export interface InputOptions {
  /**
   * What it hears is what happens in the Editor: a key in another region of the
   * window's document is not its.
   */
  readonly root: HTMLElement;
  readonly target: InputTarget;
  /** A drop types through them. */
  readonly insert: InsertPrimitives;
  readonly optionIsMeta: () => boolean;
  /**
   * An event someone else takes (what is typed, composed, pasted, copied or
   * dropped at a field drawn in the root): the listeners leave it alone.
   */
  readonly passThrough?: (event: Event) => boolean;
  /** Before `<Paste>` reaches the engine. */
  readonly onPasteText?: (text: string) => void;
  /** The page's copy, once the engine has run. */
  readonly clipboardText: () => string;
}

export function listenInput(options: InputOptions): { dispose(): void } {
  const { root, target } = options;
  const layout = new BaseKeys();
  let ime: ImeState = IME_IDLE;

  const onKeyDown = (event: KeyboardEvent) => {
    const read = readKey(event, options.optionIsMeta(), layout);
    if (read.kind === "compose") return;
    layout.learn(event);
    // First: a key the engine throws on does not reach Monaco either.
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
      target.handleKey(ACT_KEYS[kind]);
    } finally {
      if (kind !== "paste") {
        event.clipboardData?.setData("text/plain", options.clipboardText());
      }
    }
  };

  const onDrop = (event: DragEvent) => {
    // Files from the OS are opened, not typed: `page/drops.ts`.
    if (event.dataTransfer?.types.includes("Files") === true) return;
    event.preventDefault();
    event.stopPropagation();
    if (!target.typesText) return;
    const text = event.dataTransfer?.getData("text/plain") ?? "";
    if (text === "") return;
    options.insert.type(text);
    target.handleCommit(text);
  };

  const onIme = (event: Event) => {
    const next = imeStep(ime, imeEventOf(event));
    ime = next.state;
    if (next.commit !== undefined) target.handleCommit(next.commit);
  };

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
  // After Monaco's own handler on the textarea has typed it.
  const bubble: [string, EventListener][] = [
    ["compositionstart", ours(onIme)],
    ["compositionend", ours(onIme)],
    ["input", ours(onIme)],
    // The focus left the Editor, or the window went to the back.
    ["focusout", onIme],
  ];
  for (const [type, listener] of capture) {
    root.addEventListener(type, listener, true);
  }
  for (const [type, listener] of bubble) root.addEventListener(type, listener);
  return {
    dispose() {
      for (const [type, listener] of capture) {
        root.removeEventListener(type, listener, true);
      }
      for (const [type, listener] of bubble) {
        root.removeEventListener(type, listener);
      }
    },
  };
}
