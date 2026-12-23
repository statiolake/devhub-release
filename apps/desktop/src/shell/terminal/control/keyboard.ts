/**
 * What the person types into a terminal's textarea: keys, text no key
 * carried (an IME's commit, a dead key's character) and a paste, to the
 * program; DevHub's own few chords; and every key to the scrollback mode
 * while the terminal is in it.
 */

import { placeCommandOf } from "../../../editor/page/personKeymap";
import { traceKeyName } from "../../../model/keyTrace";
import type { ImeEvent } from "../../../model/ime";
import { pageKeyTrace } from "../../keyTrace";
import { layoutMapSource } from "../../surfaces/baseKeys";
import { TerminalKeys } from "./controlKeys";
import type { LiveProps } from "./display";
import type { TerminalMarks } from "./marks";
import type { PointedLinks } from "./pointedLinks";
import type { TerminalPreedit } from "./preedit";
import type { ViewPort } from "./viewPort";
import { TERMINAL } from "../../../model/configTables/terminal";

export class TerminalKeyboard {
  readonly #input: HTMLTextAreaElement;
  readonly #live: LiveProps;
  readonly #preedit: TerminalPreedit;
  readonly #marks: TerminalMarks;
  readonly #links: PointedLinks;
  readonly #port: ViewPort;
  readonly #terminalKeys = new TerminalKeys();

  constructor(
    input: HTMLTextAreaElement,
    live: LiveProps,
    preedit: TerminalPreedit,
    marks: TerminalMarks,
    links: PointedLinks,
    port: ViewPort,
  ) {
    this.#input = input;
    this.#live = live;
    this.#preedit = preedit;
    this.#marks = marks;
    this.#links = links;
    this.#port = port;
    this.#loadLayout();
    input.addEventListener("keydown", this.#onKeyDown);
    input.addEventListener("keyup", this.#onKeyUp);
    input.addEventListener("compositionstart", () => {
      this.#onIme({ type: "compositionstart" });
    });
    input.addEventListener("compositionupdate", (event) => {
      this.#onIme({ type: "compositionupdate", data: event.data });
    });
    input.addEventListener("compositionend", (event) => {
      this.#onIme({ type: "compositionend", data: event.data });
    });
    input.addEventListener("blur", () => {
      this.#onIme({ type: "reset" });
    });
    // The input source may have changed while the keys were elsewhere.
    input.addEventListener("focus", () => {
      this.#loadLayout();
    });
    input.addEventListener("input", this.#onInput);
    input.addEventListener("paste", this.#onPaste);
    input.addEventListener("copy", (event) => {
      // The Edit menu's Copy (Cmd+C), aimed at this textarea.
      event.preventDefault();
      marks.copySelection();
    });
  }

  #loadLayout(): void {
    void this.#terminalKeys.layout.loadLayout(layoutMapSource());
  }

  // Keys: by name, encoded as a terminal encodes them. Option as Meta, by
  // the physical key; a Meta dead key's composition kept from the
  // program (`TerminalKeys`).
  readonly #onKeyDown = (event: KeyboardEvent): void => {
    // The scrollback mode takes every key: none reaches the program.
    if (this.#marks.inScrollMode) {
      event.preventDefault();
      if (event.isComposing || event.metaKey || event.altKey) return;
      this.#marks.scrollModeKey(event);
      return;
    }
    // DevHub's own keys on a terminal's screen (`model/pagePlaces.ts`,
    // `screen`), before the program's.
    const own = placeCommandOf("screen", event);
    if (own !== undefined) {
      event.preventDefault();
      if (own === "copy") this.#marks.copySelection();
      else this.#links.openAtCursor();
      return;
    }
    const key = this.#terminalKeys.keydown(event, this.#optionIsMeta);
    pageKeyTrace.add(
      "page",
      `terminal keydown ${traceKeyName(event.key)}${event.isComposing ? " composing" : ""}${event.keyCode === 229 ? " 229" : ""} → ${key === undefined ? "not sent" : traceKeyName(key)}${document.activeElement === this.#input ? "" : " (focus elsewhere)"}`,
    );
    if (key === undefined) return;
    // Taken or not, it is the terminal's: never the page's (a Tab would
    // move the focus).
    event.preventDefault();
    if (!this.#port.send({ kind: "keys", keys: [key] })) return;
    // A key for the program puts DevHub's selection away.
    if (this.#marks.selection !== undefined) this.#marks.select(undefined);
    this.#preedit.keySent();
  };

  readonly #onKeyUp = (event: KeyboardEvent): void => {
    this.#terminalKeys.keyup(event, this.#optionIsMeta);
  };

  get #optionIsMeta() {
    return (
      this.#live.current.appearance?.terminalMacOptionIsMeta ??
      TERMINAL.keys.mac_option_is_meta.default
    );
  }

  // Text the keydown did not take: an IME's commit, a dead key's
  // character. While an IME composes, its preedit is drawn at the cursor,
  // cell by cell as the terminal will hold it, and nothing reaches the
  // program; the commit is sent once (`model/ime.ts`).
  #onIme(event: ImeEvent): void {
    if (event.type !== "input" && event.type !== "compositionupdate")
      pageKeyTrace.add(
        "page",
        `terminal ${event.type}${this.#preedit.ime.composing ? " (was composing)" : ""}`,
      );
    if (event.type !== "reset" && this.#terminalKeys.drops(event.type)) {
      // A Meta key's composition: nothing of it is drawn or sent, and the
      // textarea is emptied once it is over, which drops the mark.
      if (event.type === "compositionend") {
        setTimeout(() => {
          if (!this.#terminalKeys.dropping) this.#input.value = "";
        }, 0);
      }
      return;
    }
    if (event.type === "reset") this.#terminalKeys.reset();
    // The scrollback mode takes no text (`marks.ts`): what was being composed
    // as it began is let go, not sent.
    this.#preedit.event(this.#marks.inScrollMode ? { type: "reset" } : event);
  }

  readonly #onInput = (event: Event): void => {
    const e = event as InputEvent;
    this.#onIme({
      type: "input",
      inputType: e.inputType,
      data: e.data,
      isComposing: e.isComposing,
    });
  };

  readonly #onPaste = (event: ClipboardEvent): void => {
    const text = event.clipboardData?.getData("text/plain") ?? "";
    event.preventDefault();
    if (text.length === 0) return;
    // Pasted as a terminal pastes: bracketed when the program asked.
    this.#port.send({ kind: "paste", text });
  };
}
