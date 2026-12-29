/**
 * A terminal surface at work (`docs/terminal-mode.md`): one view of one PTY
 * in the pty host (`main/ptyHost/ptyView.ts`), attached for as long as the
 * surface is mounted, and the parts that draw it and take what the person
 * does to it:
 *
 * - `display.ts`: its cells, cursor and preedit; `historyScroll.ts`, where
 *   it is in its history;
 * - `marks.ts`: DevHub's selection and the scrollback mode;
 *   `pointedLinks.ts`: the links of its output;
 * - `keyboard.ts` and `mouse.ts`: the person's input.
 *
 * The connection: a view whose program ended is said to be disconnected;
 * one that lost what carried it (its pty host, its machine's stream) is
 * attached again at once. Keys typed while a view is being attached are
 * held for it (`attachHold.ts`); while its machine does not answer, none
 * are taken (`#send`).
 *
 * The component (`ControlTerminalSurface.tsx`) makes one as it mounts,
 * tells it what changes, and draws what it says (`TerminalSays`).
 */

import { CLIPBOARD_WORDS } from "../../../model/clipboardWords";
import { setApart } from "../../../ipc/contextMenu";
import { READ_MS } from "../../../model/hand";
import { failureText } from "../../../model/failure";
import type { FindHears } from "../../find/engine";
import { openRowMenu } from "../../components/sidebar/rowMenu";
import { shellBridge } from "../../window/bridge";
import { operationFailed } from "../../failure";
import { pageBridge } from "../../bridge";
import type { FontSpec } from "../../grid/painter";
import { registerDropInput } from "../../pageDrops/registry";
import { startupMark } from "../../startupMarks";
import { homeShown } from "../../window/keyboard";
import { hasKeys, watchKeys } from "../../window/paneKeys";
import type { Bridge } from "../../../ipc/calls";
import type { PAGE_CALLS } from "../../../ipc/page";
import type { Wording } from "../../../model/notice";
import {
  TERMINAL_PROTOCOL_VERSION,
  TerminalFailure,
  revivesSurface,
} from "../../../ipc/terminal";
import {
  INPUT_UNREACHED,
  type ControlToPage,
  type PageToControl,
} from "../../../ipc/terminalControl";
import {
  retriesAttach,
  terminalErrorSummary,
  type TerminalClient,
  type TerminalAttachReceipt,
} from "../client";
import { surfaceBridge, SURFACE } from "../surfaceBridge";
import { AttachHold } from "./attachHold";
import type { TerminalColors } from "./colors";
import { TerminalDisplay, type LiveProps } from "./display";
import { terminalElements } from "./elements";
import { TerminalFind } from "./find";
import { TerminalKeyboard } from "./keyboard";
import { TerminalMarks } from "./marks";
import { TerminalMouse } from "./mouse";
import { PointedLinks } from "./pointedLinks";
import type { TerminalMode } from "./scrollMode";
import type { ViewPort } from "./viewPort";

/** How soon a view is attached again once what carried it has ended. */
const REATTACH_MS = 250;

const RESTART_FAILED = "ターミナルを再起動できませんでした。";

export type ViewConnection = "connecting" | "connected" | "disconnected";

/** What a terminal says of itself, drawn by its component. */
export interface TerminalSays {
  readonly setConnection: (connection: ViewConnection) => void;
  /** Why it is disconnected. */
  readonly setError: (error: string | undefined) => void;
  /** Whether the attach was refused because the pty host was given up on. */
  readonly setStopped: (stopped: boolean) => void;
  /** Why the picture could not be drawn, while it cannot. */
  readonly setDrawFailure: (why: string | undefined) => void;
  /** What the terminal answers of a moment. */
  readonly setNotice: (notice: Wording | undefined) => void;
  /** Its mode: where its keys go. */
  readonly setMode: (mode: TerminalMode) => void;
  /** The person reads back in its history: not at its end, or in the scrollback mode. */
  readonly setReadingBack: (back: boolean) => void;
  /** The scrollback mode's `/` and `?`: the find bar opened. */
  readonly openFind: () => void;
}

/** The surface a page draws a terminal on: its key, what it is called, and who carries it. */
export interface TerminalSurfaceOf {
  readonly surfaceKey: string;
  readonly surfaceLabel: string;
  readonly client: TerminalClient;
}

export class TerminalController {
  readonly #surfaceKey: string;
  readonly #client: TerminalClient;
  readonly #live: LiveProps;
  readonly #says: TerminalSays;
  readonly #host: HTMLElement;
  readonly #input: HTMLTextAreaElement;
  readonly #port: ViewPort;
  readonly #display: TerminalDisplay;
  readonly #marks: TerminalMarks;
  readonly #links: PointedLinks;
  readonly #mouse: TerminalMouse;
  readonly #offDropInput: () => void;
  readonly #offRevived: () => void;
  readonly #offKeys: () => void;
  /** The find bar's search, while it is open. */
  #find: TerminalFind | undefined;
  /** What `setReadingBack` was last told. */
  #readingBack = false;
  #disposed = false;
  #receipt: TerminalAttachReceipt | undefined;
  /** The view something typed was not taken by, and that was said (`#untaken`). */
  #untakenSaid: TerminalAttachReceipt | undefined;
  #serial = 0;
  /** The view attached last has drawn something. */
  #drew = false;
  /** Attaches refused as stale in a row (`retriesAttach`). */
  #staleRetries = 0;
  /** Messages for a view that is coming: what the person types meanwhile. */
  readonly #held = new AttachHold<PageToControl>();
  #noticeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    host: HTMLElement,
    surface: TerminalSurfaceOf,
    live: LiveProps,
    says: TerminalSays,
  ) {
    const { surfaceKey, client } = surface;
    this.#surfaceKey = surfaceKey;
    this.#client = client;
    this.#live = live;
    this.#says = says;
    this.#host = host;
    const elements = terminalElements(host, surface.surfaceLabel);
    this.#input = elements.input;
    const port: ViewPort = (this.#port = {
      attached: () => this.#receipt !== undefined,
      send: (message) => this.#send(message),
    });
    this.#display = new TerminalDisplay(
      surfaceKey,
      elements,
      live,
      port,
      says.setDrawFailure,
    );
    this.#marks = new TerminalMarks(
      surfaceKey,
      elements.input,
      this.#display,
      port,
      says.setMode,
      says.openFind,
    );
    this.#links = new PointedLinks(
      surfaceKey,
      elements.grids,
      this.#display,
      this.#marks,
      (said) => {
        this.#say(said);
      },
    );
    // It hears its textarea, and goes with it.
    new TerminalKeyboard(
      elements.input,
      live,
      this.#display.preedit,
      this.#marks,
      this.#links,
      port,
    );
    this.#mouse = new TerminalMouse(
      elements,
      this.#display,
      this.#marks,
      this.#links,
      port,
    );
    host.addEventListener("click", this.#focusInput);
    host.addEventListener("contextmenu", this.#onContextMenu);
    // The page's input for a drop of paths (`pageDrops/registry.ts`): shell
    // words, pasted as a terminal pastes, and the keys here.
    this.#offDropInput = registerDropInput(host, {
      quoting: "shell",
      insert: (text) => {
        this.#send({ kind: "paste", text });
        this.#input.focus();
      },
    });
    void this.#attach();
    this.#inputShown();
    this.#offKeys = watchKeys(host, (focused) => {
      this.#send({ kind: "focus", focused });
    });
    // "Restart Terminals", from here or anywhere: a surface without a
    // view attaches again (one with a view was told its host ended).
    // With a key, only that surface: its machine connected after its attach
    // failed — a Tailscale sign-in finished — so its failure is out of date.
    this.#offRevived = client.onRevived((only) => {
      if (!revivesSurface(only, surfaceKey)) return;
      if (!this.#disposed && this.#receipt === undefined) void this.#attach();
    });
  }

  readonly #focusInput = (): void => {
    this.#input.focus();
  };

  // The right button is the program's where it asked for the mouse (Shift
  // or Alt takes it back, as for a selection); else it opens the menu.
  readonly #onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
    const { menu } = this.#live.current;
    if (menu === undefined || this.#mouse.rightIsPrograms(event)) return;
    openRowMenu(
      [
        {
          id: "copy",
          label: CLIPBOARD_WORDS.copy,
          ...(this.#marks.selection === undefined
            ? { enabled: false as const }
            : {}),
          run: () => {
            this.#marks.copySelection();
          },
        },
        {
          id: "paste",
          label: CLIPBOARD_WORDS.paste,
          run: async () => {
            const text = await shellBridge().readClipboard();
            if (text !== "") this.#send({ kind: "paste", text });
          },
        },
        ...setApart(menu()),
      ],
      { x: event.clientX, y: event.clientY },
    );
  };

  // ---- the view -----------------------------------------------------------

  /**
   * Everything the surface says to its view goes through here: a key, text,
   * a paste, a drop or a mouse report of the person's, and what the surface
   * says of itself. So what becomes of something typed is decided here and
   * nowhere else: sent, held for the view that is coming, or let go. False:
   * let go.
   *
   * What is typed at a machine that does not answer is let go, view or no
   * view, and the pane says so (`MachineSilent`): sent, it would sit in a
   * connection that may never carry it, and held, it would be typed into
   * whatever is there when the machine is back.
   */
  #send(message: PageToControl): boolean {
    const typed =
      message.kind === "keys" ||
      message.kind === "text" ||
      message.kind === "mouse" ||
      message.kind === "paste";
    if (typed && this.#live.current.silent) return false;
    const r = this.#receipt;
    if (r === undefined && !(typed && this.#held.hold(message))) return false;
    if (typed && message.kind !== "mouse") this.#display.scroll.typed();
    if (r === undefined) return true;
    this.#client
      .control({
        surfaceKey: r.surfaceKey,
        attachmentId: r.attachmentId,
        targetGeneration: r.targetGeneration,
        message,
      })
      .catch((error: unknown) => {
        if (typed) this.#untaken(r, error);
      });
    return true;
  }

  /**
   * What was typed was not taken: said, once for a view (a key held down
   * fails many times a second). A view that is going says so itself.
   */
  #untaken(receipt: TerminalAttachReceipt, error: unknown): void {
    if (this.#receipt !== receipt || this.#untakenSaid === receipt) return;
    const code = error instanceof TerminalFailure ? error.code : undefined;
    if (code === "host_restarted") return;
    this.#untakenSaid = receipt;
    // Refused for what it is (a paste too long), or for the view it went to.
    if (code === "invalid_request") this.#raise(terminalErrorSummary(error));
    else this.#raise(INPUT_UNREACHED, failureText(error));
  }

  #raise(summary: string, technical?: string): void {
    pageBridge<Bridge<typeof PAGE_CALLS>>(SURFACE).raiseFailure({
      ...operationFailed(
        summary,
        "",
        technical === undefined ? {} : { cause: technical },
      ),
      module: "terminal",
    });
  }

  #sendColors(c: TerminalColors): void {
    this.#send({
      kind: "colors",
      foreground: c.foreground,
      background: c.background,
      ...(c.palette ? { palette: c.palette } : {}),
    });
  }

  /** Whether the attach numbered `serial` is not this surface's any more: a later one began, or it is gone. */
  #superseded(serial: number): boolean {
    return this.#disposed || serial !== this.#serial;
  }

  readonly #onMessage =
    (attachSerial: number) =>
    (value: unknown): void => {
      if (this.#superseded(attachSerial)) return;
      const message = value as ControlToPage;
      startupMark(`terminal:first-message`);
      switch (message.kind) {
        // DevHub's own: main's notices say it.
        case "failure":
          this.#raise(message.summary, message.technical);
          return;
        case "clipboard":
          void surfaceBridge().writeClipboard(message.text);
          return;
        case "ended": {
          const ended = this.#receipt;
          this.#receipt = undefined;
          const { reason } = message;
          // A host that ended has nothing to let go of.
          if (ended !== undefined && reason !== "host_restarted")
            void this.#detach(ended);
          // What carried it ended under it: the PTY is the machine's and
          // still there, so a new view is attached to it in a moment, over a
          // new stream or in a new pty host — or the attach is refused, and
          // says so (one refused because its machine is not connected is
          // asked again when it is: `failedAttaches.ts`). A stream that ends
          // before it has drawn anything is not tried again by itself: it
          // would end so each time.
          if (
            reason === "host_restarted" ||
            (reason === "stream_ended" && this.#drew)
          ) {
            // A view is coming: what is typed until then is its.
            this.#held.begin();
            this.#says.setConnection("connecting");
            window.setTimeout(() => {
              if (!this.#superseded(attachSerial)) void this.#attach();
            }, REATTACH_MS);
            return;
          }
          this.#says.setError(undefined);
          this.#says.setConnection("disconnected");
          return;
        }
        case "found":
          this.#find?.found(message);
          return;
        case "pane":
          this.#drew = true;
          this.#display.received(message);
          break;
      }
      this.#display.apply(message);
      this.#after(message);
    };

  /** After a message: what is drawn over the cells follows them. */
  #after(message: ControlToPage): void {
    const moved = this.#display.scroll.after(message);
    this.#sayPlace();
    this.#marks.findAfter();
    if (this.#marks.inScrollMode) {
      this.#marks.scrollModeAfter(message, moved);
      return;
    }
    this.#marks.selectionAfter(message, moved, this.#mouse.selecting);
    this.#links.after(message);
  }

  /**
   * Where in the history the screen is: said while it is not at the end
   * (`control.css`, the mark at its right edge).
   */
  #sayPlace(): void {
    const { viewTop, viewBack } = this.#display.scroll;
    const rows = this.#display.view.rows;
    const all = viewTop + rows + viewBack;
    this.#host.toggleAttribute("data-scrolled-back", viewBack > 0);
    if (viewBack > 0) {
      this.#host.style.setProperty("--history-top", String(viewTop / all));
      this.#host.style.setProperty("--history-shown", String(rows / all));
    }
    const back = viewBack > 0;
    if (back === this.#readingBack) return;
    this.#readingBack = back;
    this.#says.setReadingBack(back);
  }

  async #detach(r: TerminalAttachReceipt): Promise<void> {
    await this.#client
      .detach({
        schemaVersion: TERMINAL_PROTOCOL_VERSION,
        surfaceKey: r.surfaceKey,
        attachmentId: r.attachmentId,
        targetGeneration: r.targetGeneration,
      })
      .catch(() => undefined);
  }

  async #attach(): Promise<void> {
    const mine = ++this.#serial;
    // Whatever is typed while a view is being attached is the person's
    // and goes to it: at the first show, a Retry, a reattach. One wait
    // across the attempts it takes (`attachHold.ts`).
    this.#held.begin();
    const previous = this.#receipt;
    this.#receipt = undefined;
    if (previous !== undefined) void this.#detach(previous);
    this.#display.newView();
    this.#drew = false;
    this.#says.setConnection("connecting");
    const size = this.#display.attaching();
    startupMark("terminal:attach");
    try {
      const answer = await this.#client.attach(
        {
          schemaVersion: TERMINAL_PROTOCOL_VERSION,
          surfaceKey: this.#surfaceKey,
          targetGeneration: 0,
          cols: size.cols,
          rows: size.rows,
          pixelWidth: Math.round(size.cols * this.#display.windowCell().width),
          pixelHeight: Math.round(
            size.rows * this.#display.windowCell().height,
          ),
        },
        this.#onMessage(mine),
      );
      if (this.#superseded(mine)) {
        void this.#detach(answer);
        return;
      }
      this.#receipt = answer;
      startupMark("terminal:attached");
      this.#display.attached();
      this.#staleRetries = 0;
      this.#says.setConnection("connected");
      this.#says.setError(undefined);
      this.#says.setStopped(false);
      this.#sendColors(this.#live.current.colors);
      this.#find?.attached();
      if (hasKeys(this.#host)) this.#send({ kind: "focus", focused: true });
      if (this.#live.current.hidden)
        this.#send({ kind: "visible", visible: false });
      for (const message of this.#held.take()) this.#send(message);
      this.#inputShown();
    } catch (failure: unknown) {
      if (this.#superseded(mine)) return;
      if (retriesAttach(failure, this.#staleRetries)) {
        this.#staleRetries += 1;
        window.setTimeout(() => {
          if (!this.#superseded(mine)) void this.#attach();
        }, 150 * this.#staleRetries);
        return;
      }
      this.#staleRetries = 0;
      // No view is coming until the person asks for one.
      this.#held.end();
      this.#says.setError(terminalErrorSummary(failure));
      this.#says.setStopped(
        failure instanceof TerminalFailure &&
          failure.code === "pty_unavailable",
      );
      this.#says.setConnection("disconnected");
    }
  }

  // ---- what it says -------------------------------------------------------

  /** What the terminal answers, for a moment. */
  #say(said: Wording): void {
    this.#says.setNotice(said);
    if (this.#noticeTimer !== undefined) clearTimeout(this.#noticeTimer);
    this.#noticeTimer = setTimeout(() => {
      this.#says.setNotice(undefined);
    }, READ_MS);
  }

  // Its input drawn (mounted, or the surface shown): the window's
  // keyboard lands in it if it is placed on its region and reaches
  // nothing there yet (`homeShown`). Whether it takes the keys is the
  // placement's, never the surface's.
  #inputShown(): void {
    if (!this.#live.current.hidden) homeShown(this.#input);
  }

  // ---- what the component tells it ----------------------------------------

  retry(): void {
    void this.#attach();
  }

  /** "Restart Terminals", asked for here: main says when they are, and the surface attaches again. */
  restart(): void {
    this.#client.restart().catch((error: unknown) => {
      this.#raise(RESTART_FAILED, failureText(error));
    });
  }

  /**
   * Its machine stopped answering: what waits for a view is let go of. Or it
   * answers again: a surface left without a view asks for one, whatever took
   * it (a PTY that is gone is answered as that).
   */
  silent(on: boolean): void {
    if (on) this.#held.forget();
    else if (this.#receipt === undefined && !this.#held.waiting)
      void this.#attach();
  }

  visible(on: boolean): void {
    this.#send({ kind: "visible", visible: on });
    if (!on) {
      this.#display.hide();
      return;
    }
    this.#display.show();
    this.#inputShown();
  }

  colors(c: TerminalColors): void {
    this.#display.colors(c);
    this.#sendColors(c);
  }

  font(spec: FontSpec): void {
    this.#display.font(spec);
  }

  /** To the end of the history, where the program writes, with the keys. */
  toEnd(): void {
    this.#marks.toEnd();
    this.focus();
  }

  /** The find bar opened: its search of this terminal (`StartFind`). */
  startFind(hears: FindHears): TerminalFind {
    const find = new TerminalFind(
      this.#port,
      this.#marks,
      this.#display.scroll,
      hears,
      () => {
        if (this.#find === find) this.#find = undefined;
      },
    );
    this.#find = find;
    return find;
  }

  focus(): void {
    this.#input.focus();
  }

  dispose(): void {
    this.#disposed = true;
    this.#display.dispose();
    this.#links.dispose();
    this.#offRevived();
    this.#offKeys();
    this.#marks.dispose();
    this.#serial += 1;
    if (this.#noticeTimer !== undefined) clearTimeout(this.#noticeTimer);
    this.#host.removeEventListener("click", this.#focusInput);
    this.#mouse.dispose();
    this.#host.removeEventListener("contextmenu", this.#onContextMenu);
    this.#offDropInput();
    if (this.#receipt !== undefined) void this.#detach(this.#receipt);
    this.#receipt = undefined;
    this.#host.replaceChildren();
    // The next mount's painter says its own.
    this.#says.setDrawFailure(undefined);
  }
}
