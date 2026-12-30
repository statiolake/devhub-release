// @vitest-environment jsdom
/**
 * A terminal at work (`terminalController.ts`), driven whole on a fake pty
 * host: the real display, marks, keyboard and mouse under jsdom, on a canvas
 * that draws nothing, against a client that keeps what it is asked and
 * answers when the test says. What each part decides on its own is tested
 * beside it (`attachHold`, `gridFit`, `frameAcks`, `wheelPixels`,
 * `scrollMode`); here is that the surface says it to its view, in this order
 * and at this moment.
 */

import { HandFrames } from "../../frames.testKit";
import { anAttachmentId } from "../../../model/ids.testKit";
import { drawnAt } from "../../cssZoom.testKit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TerminalFailure,
  type TerminalAttachRequest,
  type TerminalErrorCode,
} from "../../../ipc/terminal";
import type {
  ControlToPage,
  PageToControl,
  PaneModes,
  VtFrame,
  VtRow,
} from "../../../ipc/terminalControl";
import { INPUT_UNREACHED } from "../../../ipc/terminalControl";
import { keepView } from "../../window/keptViews";
import type { TerminalClient } from "../client";
import { colorsOf } from "./colors";
import { SCROLL_TO_END, type TerminalMode } from "./scrollMode";
import { TerminalController, type ViewConnection } from "./terminalController";
import { shellBridgeOf } from "../../bridge.testKit.js";
import { drawsNothing, everyCanvas } from "../../grid/canvas.testKit.js";

const KEY = "agent:one";
/** The cell of the canvas below: 8 wide, and the default font's line box. */
const CELL = { width: 8, height: 14 };
const COLS = 10;
const ROWS = 5;

/** The host's size, in pixels. */
let size: { width: number; height: number };
let frames: HandFrames;
/** Main asks a surface for its scrollback mode (`terminal_scroll_mode`). */
let enterScrollMode: (surfaceKey: string) => void;
let clipboard: string[];
/** The failures the page raised, by their summaries. */
let raised: string[];
let made: TerminalController[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // Its window has no focus, so a click says nothing of the keys: the test of
  // those gives it.
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  size = { width: COLS * CELL.width, height: ROWS * CELL.height };
  frames = new HandFrames();
  clipboard = [];
  raised = [];
  made = [];
  // Where the last test left its terminal (`keptViews.ts`).
  keepView(`terminal:${KEY}`, undefined);

  everyCanvas(drawsNothing(CELL.width));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, size.width, size.height),
  );
  window.devhub = shellBridgeOf({
    onTerminalScrollMode: (listener: (surfaceKey: string) => void) => {
      enterScrollMode = listener;
      return () => {
        enterScrollMode = () => undefined;
      };
    },
    writeClipboard: (text: string) => {
      clipboard.push(text);
      return Promise.resolve();
    },
    raiseFailure: (failure: { readonly summary: string }) => {
      raised.push(failure.summary);
      return Promise.resolve();
    },
  });
});

afterEach(() => {
  for (const one of made) one.dispose();
  document.body.replaceChildren();
  window.devhub = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const passes = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** What was answered is heard. */
const settled = async () => {
  await passes(0);
};
/** One animation frame. */
const frame = () => {
  frames.run();
};

/** An attach as the pty host got it, answered when the test says. */
interface Attach {
  readonly request: TerminalAttachRequest;
  /** News of its view. */
  readonly says: (message: ControlToPage) => void;
  readonly answer: () => Promise<void>;
  readonly refuse: (code: TerminalErrorCode) => Promise<void>;
}

/** A surface on a fake pty host. */
class TestTerminal {
  readonly host = document.createElement("div");
  readonly attaches: Attach[] = [];
  /**
   * What the surface said to its views since it was last taken, in order:
   * a message, or a view detached.
   */
  private log: (PageToControl | { readonly detached: string })[] = [];
  readonly shows = {
    connection: "none" as ViewConnection | "none",
    error: undefined as string | undefined,
    stopped: false,
    drawFailure: undefined as string | undefined,
    mode: "program" as TerminalMode,
    readingBack: false,
    finds: [] as string[],
  };
  readonly live = {
    current: {
      hidden: false,
      silent: false,
      appearance: undefined,
      colors: colorsOf(undefined),
      menu: () => [
        { id: "pane-v", label: "右に分ける…", run: () => undefined },
      ],
    },
  };
  readonly controller: TerminalController;
  /** Why its view takes nothing, while it does not. */
  refuses: TerminalFailure | undefined;
  /** "Restart Terminals", or the machine of the surface it names is back. */
  revive: (surfaceKey?: string) => void = () => undefined;

  constructor(hidden = false) {
    this.live.current.hidden = hidden;
    document.body.append(this.host);
    const client: TerminalClient = {
      channelId: "channel",
      attach: (request, onMessage) =>
        new Promise((resolve, reject) => {
          const attachmentId = anAttachmentId(
            `view ${String(this.attaches.length + 1)}`,
          );
          this.attaches.push({
            request,
            says: onMessage,
            answer: () => {
              resolve({
                schemaVersion: 1,
                surfaceKey: request.surfaceKey,
                attachmentId,
                targetGeneration: 1,
              });
              return settled();
            },
            refuse: (code) => {
              reject(new TerminalFailure(code));
              return settled();
            },
          });
        }),
      detach: (request) => {
        this.log.push({ detached: request.attachmentId });
        return Promise.resolve();
      },
      control: (request) => {
        this.log.push(request.message);
        return this.refuses === undefined
          ? Promise.resolve()
          : Promise.reject(this.refuses);
      },
      restart: () => Promise.resolve(),
      onRevived: (listener) => {
        this.revive = listener;
        return () => undefined;
      },
    };
    const says = {
      setConnection: (connection: ViewConnection) => {
        this.shows.connection = connection;
      },
      setError: (error: string | undefined) => {
        this.shows.error = error;
      },
      setStopped: (stopped: boolean) => {
        this.shows.stopped = stopped;
      },
      setDrawFailure: (why: string | undefined) => {
        this.shows.drawFailure = why;
      },
      setNotice: () => undefined,
      setMode: (mode: TerminalMode) => {
        this.shows.mode = mode;
      },
      setReadingBack: (back: boolean) => {
        this.shows.readingBack = back;
      },
      openFind: () => {
        this.shows.finds.push("open");
      },
    };
    this.controller = new TerminalController(
      this.host,
      { surfaceKey: KEY, surfaceLabel: "One", client },
      this.live,
      says,
    );
    made.push(this.controller);
  }

  /** Its machine stops answering, or answers again, as its component tells it. */
  silent(on: boolean): void {
    this.live.current.silent = on;
    this.controller.silent(on);
  }

  /** The word under the first cell selected, by a double click. */
  selectWord(): void {
    const at = { clientX: 1, clientY: 1, detail: 2, bubbles: true };
    this.find(".control-grids").dispatchEvent(new MouseEvent("mousedown", at));
    window.dispatchEvent(new MouseEvent("mouseup", at));
  }

  /** The mouse over the cells; what bubbles reaches the window, as a drag's does. */
  mouse(type: string, at: MouseEventInit): void {
    this.find(".control-grids").dispatchEvent(
      new MouseEvent(type, { ...at, bubbles: true, cancelable: true }),
    );
  }

  /** The Edit menu's Copy: the view is asked for what is selected. */
  copy(): void {
    this.find(".control-input").dispatchEvent(
      new Event("copy", { bubbles: true, cancelable: true }),
    );
  }

  /** What was said since, and forgotten. */
  take(): (PageToControl | { readonly detached: string })[] {
    const said = this.log;
    this.log = [];
    return said;
  }

  /** The kinds of what was said since. */
  kinds(): string[] {
    return this.take().map((said) =>
      "detached" in said ? `detach ${said.detached}` : said.kind,
    );
  }

  /** The view last asked for. */
  get view(): Attach {
    return this.attaches.at(-1)!;
  }

  private find<E extends Element>(selector: string): E {
    return this.host.querySelector<E>(selector)!;
  }

  /** A key pressed; answers whether the page took it. */
  press(key: string, held: KeyboardEventInit = {}): boolean {
    const event = new KeyboardEvent("keydown", {
      ...held,
      key,
      bubbles: true,
      cancelable: true,
    });
    this.find(".control-input").dispatchEvent(event);
    return event.defaultPrevented;
  }

  /** `text` committed by an IME. */
  compose(text: string): void {
    const input = this.find(".control-input");
    for (const [type, data] of [
      ["compositionstart", ""],
      ["compositionend", text],
    ] as const)
      input.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
  }

  /** `text` pasted. */
  paste(text: string): void {
    this.find(".control-input").dispatchEvent(
      Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
        clipboardData: { getData: () => text },
      }),
    );
  }

  /** The wheel turned over the first cell, `deltaY` pixels. */
  wheel(deltaY: number): void {
    this.find(".control-grids").dispatchEvent(
      new WheelEvent("wheel", {
        deltaY,
        clientX: 1,
        clientY: 1,
        bubbles: true,
        cancelable: true,
      }),
    );
  }
}

const MODES: PaneModes = {
  mouse: false,
  alternateScreen: false,
};

/** The mouse over the first cell, no key held. */
const AT = { x: 0, y: 0, shift: false, alt: false, ctrl: false };

const row = (y: number): VtRow => ({
  y,
  cells: Array.from({ length: COLS }, (_, x) => (x === 0 ? "x" : " ")),
  styles: new Uint32Array(COLS),
});

const LAYOUT: ControlToPage = { kind: "layout", cols: COLS, rows: ROWS };

/** A whole frame of the view's, at the bottom of a history of 60 rows unless said. */
const pane = (
  seq: number,
  at: Partial<VtFrame> = {},
  modes: Partial<PaneModes> = {},
): ControlToPage => ({
  kind: "pane",
  seq,
  modes: { ...MODES, ...modes },
  frame: {
    cols: COLS,
    rows: ROWS,
    full: true,
    dirty: Array.from({ length: ROWS }, (_, y) => row(y)),
    cursor: undefined,
    styles: [],
    top: 60,
    back: 0,
    ...at,
  },
});

/** Scrolled `back` rows into that history, two rows drawn under the screen. */
const scrolledBack = (back: number): Partial<VtFrame> => ({
  top: 60 - back,
  back,
  below: [row(ROWS), row(ROWS + 1)],
});

/** A terminal with its view, one frame of it drawn; nothing in the log. */
async function attached(
  at: Partial<VtFrame> = {},
  modes: Partial<PaneModes> = {},
): Promise<TestTerminal> {
  const t = new TestTerminal();
  await t.view.answer();
  t.view.says(LAYOUT);
  t.view.says(pane(1, at, modes));
  frame();
  t.take();
  return t;
}

describe("attaching a view", () => {
  it("asks for one of the host's size, and holds what is typed for it", async () => {
    const t = new TestTerminal();
    expect(t.attaches).toHaveLength(1);
    expect(t.view.request).toMatchObject({
      surfaceKey: KEY,
      cols: COLS,
      rows: ROWS,
      pixelWidth: COLS * CELL.width,
      pixelHeight: ROWS * CELL.height,
    });
    expect(t.shows.connection).toBe("connecting");
    expect(t.press("a")).toBe(true);
    expect(t.press("b")).toBe(true);
    expect(t.take()).toEqual([]);
    await t.view.answer();
    expect(t.shows.connection).toBe("connected");
    const [colors, ...typed] = t.take();
    expect(colors).toMatchObject({ kind: "colors" });
    expect(typed).toEqual([
      { kind: "keys", keys: ["a"] },
      { kind: "keys", keys: ["b"] },
    ]);
  });

  it("holds an IME's commits and pastes with the keys, in the order they were typed", async () => {
    const t = new TestTerminal();
    t.press("a");
    t.compose("日本語");
    t.paste("b c");
    t.press("d");
    expect(t.take()).toEqual([]);
    await t.view.answer();
    expect(t.take().slice(1)).toEqual([
      { kind: "keys", keys: ["a"] },
      { kind: "text", text: "日本語" },
      { kind: "paste", text: "b c" },
      { kind: "keys", keys: ["d"] },
    ]);
  });

  it("acknowledges the frames drawn before the answer, then says its size, then the rest", async () => {
    const t = new TestTerminal();
    t.view.says(LAYOUT);
    t.view.says(pane(1));
    frame();
    size = { width: 12 * CELL.width, height: 4 * CELL.height };
    t.press("a");
    expect(t.take()).toEqual([]);
    await t.view.answer();
    const said = t.take();
    expect(said.map((one) => "kind" in one && one.kind)).toEqual([
      "ack",
      "resize",
      "colors",
      "keys",
    ]);
    expect(said[0]).toEqual({ kind: "ack", seq: 1 });
    expect(said[1]).toEqual({ kind: "resize", cols: 12, rows: 4 });
  });

  it("tells its view as its pane gains and loses the keys, and a view that comes meanwhile", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const t = new TestTerminal();
    t.controller.focus();
    await t.view.answer();
    expect(t.take()).toContainEqual({ kind: "focus", focused: true });
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    elsewhere.focus();
    await settled();
    expect(t.take()).toEqual([{ kind: "focus", focused: false }]);
    // The window, not only the pane.
    t.controller.focus();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    expect(t.take()).toEqual([
      { kind: "focus", focused: true },
      { kind: "focus", focused: false },
    ]);
  });

  it("tells a view it is hidden, and no size", async () => {
    const t = new TestTerminal(true);
    size = { width: 12 * CELL.width, height: 4 * CELL.height };
    await t.view.answer();
    const said = t.take();
    expect(said).toHaveLength(2);
    expect(said[0]).toMatchObject({ kind: "colors" });
    expect(said[1]).toEqual({ kind: "visible", visible: false });
  });

  it("asks again by itself when it is refused as stale, later each time, and keeps what is typed across them", async () => {
    const t = new TestTerminal();
    t.press("a");
    for (const [asked, wait] of [
      [1, 150],
      [2, 300],
      [3, 450],
    ] as const) {
      await t.view.refuse("stale_target");
      expect(t.shows.connection).toBe("connecting");
      await passes(wait - 1);
      expect(t.attaches).toHaveLength(asked);
      await passes(1);
      expect(t.attaches).toHaveLength(asked + 1);
    }
    t.press("b");
    await t.view.answer();
    expect(t.take().slice(1)).toEqual([
      { kind: "keys", keys: ["a"] },
      { kind: "keys", keys: ["b"] },
    ]);
  });

  it("gives up on the fourth refusal as stale", async () => {
    const t = new TestTerminal();
    for (let i = 0; i < 3; i += 1) {
      await t.view.refuse("stale_target");
      await passes(450);
    }
    await t.view.refuse("stale_target");
    await passes(10_000);
    expect(t.attaches).toHaveLength(4);
    expect(t.shows.connection).toBe("disconnected");
    expect(t.shows.error).toBe(new TerminalFailure("stale_target").summary);
  });

  it("says why it was refused, and keeps nothing typed until it is asked for again", async () => {
    const t = new TestTerminal();
    t.press("a");
    t.compose("か");
    await t.view.refuse("pty_unavailable");
    expect(t.shows).toMatchObject({
      connection: "disconnected",
      stopped: true,
      error: new TerminalFailure("pty_unavailable").summary,
    });
    t.press("b");
    t.compose("き");
    t.controller.retry();
    expect(t.shows.connection).toBe("connecting");
    t.press("c");
    await t.view.answer();
    expect(t.shows).toMatchObject({
      connection: "connected",
      stopped: false,
      error: undefined,
    });
    expect(t.take().slice(1)).toEqual([{ kind: "keys", keys: ["c"] }]);
  });

  it("hears only the view last asked for, and lets go of one that comes late", async () => {
    const t = new TestTerminal();
    const [first] = t.attaches;
    t.controller.retry();
    await first!.answer();
    expect(t.take()).toEqual([{ detached: "view 1" }]);
    expect(t.shows.connection).toBe("connecting");
    first!.says({ kind: "ended", reason: "exited" });
    expect(t.shows.connection).toBe("connecting");
    await t.view.answer();
    expect(t.shows.connection).toBe("connected");
  });
});

describe("a view that goes", () => {
  it("is attached again a moment after its pty host ended, with what was typed meanwhile", async () => {
    const t = await attached();
    t.view.says({ kind: "ended", reason: "host_restarted" });
    expect(t.shows.connection).toBe("connecting");
    t.press("a");
    await passes(249);
    expect(t.attaches).toHaveLength(1);
    await passes(1);
    expect(t.attaches).toHaveLength(2);
    // The host that held it is gone: there is no view to let go of.
    expect(t.take()).toEqual([]);
    await t.view.answer();
    expect(t.take().slice(1)).toEqual([{ kind: "keys", keys: ["a"] }]);
  });

  it("is let go of when it ended otherwise, and none is asked for", async () => {
    const t = await attached();
    t.view.says({ kind: "ended", reason: "exited" });
    expect(t.kinds()).toEqual(["detach view 1"]);
    expect(t.shows.connection).toBe("disconnected");
    await passes(10_000);
    expect(t.attaches).toHaveLength(1);
  });

  it("is asked for again when the terminals are restarted, by a surface that has none", async () => {
    const t = await attached();
    t.revive();
    expect(t.attaches).toHaveLength(1);
    t.view.says({ kind: "ended", reason: "exited" });
    t.revive("agent:other");
    expect(t.attaches).toHaveLength(1);
    t.revive(KEY);
    expect(t.attaches).toHaveLength(2);
  });

  it("has its frames counted from the start: a new view's first is acknowledged", async () => {
    const t = await attached();
    t.view.says(pane(7));
    frame();
    expect(t.take()).toEqual([{ kind: "ack", seq: 7 }]);
    t.controller.retry();
    await t.view.answer();
    t.take();
    t.view.says(LAYOUT);
    t.view.says(pane(1));
    frame();
    expect(t.take()).toEqual([{ kind: "ack", seq: 1 }]);
  });

  it("is let go of with the surface, one still being attached as it comes", async () => {
    const shown = await attached();
    shown.controller.dispose();
    expect(shown.kinds()).toEqual(["detach view 1"]);
    expect(shown.host.childElementCount).toBe(0);

    const coming = new TestTerminal();
    coming.controller.dispose();
    expect(coming.take()).toEqual([]);
    await coming.view.answer();
    expect(coming.kinds()).toEqual(["detach view 1"]);
    expect(coming.shows.connection).toBe("connecting");
  });
});

describe("what a view does not take", () => {
  it("is said once for that view, when it was typed", async () => {
    const t = new TestTerminal();
    await t.view.answer();
    t.refuses = new TerminalFailure("wrong_attachment");
    t.controller.visible(false);
    await settled();
    expect(raised).toEqual([]);
    t.press("a");
    t.press("a");
    await settled();
    expect(raised).toEqual([INPUT_UNREACHED]);
  });

  it("is said for what it is when the view cannot take such a thing", async () => {
    const t = new TestTerminal();
    await t.view.answer();
    t.refuses = new TerminalFailure("invalid_request", {
      summary: "多すぎます。",
    });
    t.paste("too long");
    await settled();
    expect(raised).toEqual(["多すぎます。"]);
  });
});

describe("a machine that does not answer", () => {
  it("is sent nothing typed: the key is the terminal's still, and moves nothing", async () => {
    const t = await attached(scrolledBack(10));
    t.selectWord();
    t.silent(true);
    // Never the page's: a Tab would move the focus.
    expect(t.press("Tab")).toBe(true);
    expect(t.press("a")).toBe(true);
    t.compose("日本語");
    t.paste("b c");
    // Neither the keys, nor the way to the end of the history.
    expect(t.take()).toEqual([]);
    t.copy();
    expect(t.take()).toMatchObject([
      { kind: "copy", selection: { unit: "word" } },
    ]);
  });

  it("gets the keys again by itself once it answers, and none typed before", async () => {
    const t = await attached();
    t.silent(true);
    t.press("a");
    t.silent(false);
    expect(t.attaches).toHaveLength(1);
    expect(t.take()).toEqual([]);
    t.press("b");
    expect(t.take()).toEqual([{ kind: "keys", keys: ["b"] }]);
  });

  it("is not given later what was held for a view when it fell silent", async () => {
    const t = new TestTerminal();
    t.press("a");
    t.silent(true);
    t.press("b");
    t.silent(false);
    t.press("c");
    await t.view.answer();
    expect(t.attaches).toHaveLength(1);
    expect(t.take().slice(1)).toEqual([{ kind: "keys", keys: ["c"] }]);
  });

  it("has its view again when the stream that carried it ended", async () => {
    const t = await attached();
    t.view.says({ kind: "ended", reason: "stream_ended" });
    expect(t.kinds()).toEqual(["detach view 1"]);
    expect(t.shows.connection).toBe("connecting");
    await passes(250);
    expect(t.attaches).toHaveLength(2);
    // Not connected yet: main asks for it again when it is.
    await t.view.refuse("runtime_unavailable");
    expect(t.shows.connection).toBe("disconnected");
    // The machine's: DevHub's own terminals did not stop.
    expect(t.shows.stopped).toBe(false);
    t.revive(KEY);
    await t.view.answer();
    expect(t.shows.connection).toBe("connected");
  });

  it("is not asked over and over when its stream ends before it draws anything, but once it answers again", async () => {
    const t = new TestTerminal();
    await t.view.answer();
    t.view.says({ kind: "ended", reason: "stream_ended" });
    expect(t.shows.connection).toBe("disconnected");
    await passes(10_000);
    expect(t.attaches).toHaveLength(1);
    t.silent(true);
    expect(t.attaches).toHaveLength(1);
    t.silent(false);
    expect(t.attaches).toHaveLength(2);
    // One is coming: it is not asked for twice.
    t.silent(false);
    expect(t.attaches).toHaveLength(2);
  });
});

describe("a pane drawn larger (CSS zoom)", () => {
  const ZOOM = 2;
  let undo: () => void;
  beforeEach(() => {
    // Boxes, the pointer and the wheel are in the window's pixels then.
    undo = drawnAt(ZOOM);
    size = {
      width: COLS * CELL.width * ZOOM,
      height: ROWS * CELL.height * ZOOM,
    };
  });
  afterEach(() => {
    undo();
  });

  it("has the cells that fit it, not those of its size before", () => {
    const t = new TestTerminal();
    expect(t.view.request).toMatchObject({
      cols: COLS,
      rows: ROWS,
      pixelWidth: size.width,
      pixelHeight: size.height,
    });
  });

  it("finds the cell under the pointer", async () => {
    const t = await attached({}, { mouse: true });
    t.mouse("mousemove", {
      clientX: 3 * CELL.width * ZOOM + 1,
      clientY: 2 * CELL.height * ZOOM + 1,
    });
    expect(t.take()).toEqual([
      {
        kind: "mouse",
        input: { ...AT, x: 3, y: 2, action: "move", button: undefined },
      },
    ]);
  });

  it("moves as far as the wheel does", async () => {
    const t = await attached(scrolledBack(20));
    t.wheel(-30 * ZOOM);
    frame();
    expect(t.take()).toEqual([{ kind: "wheel", lines: -4 }]);
  });
});

describe("the wheel", () => {
  it("asks the view for a frame's pixels in one message, a row ahead of them", async () => {
    const t = await attached(scrolledBack(20));
    t.wheel(-20);
    t.wheel(-10);
    expect(t.take()).toEqual([]);
    frame();
    // 30 px up is two rows and a bit: the third is in sight, the fourth next.
    expect(t.take()).toEqual([{ kind: "wheel", lines: -4 }]);
  });

  it("asks for no row twice: neither while the view has not answered nor once it has", async () => {
    const t = await attached(scrolledBack(20));
    t.wheel(-30);
    frame();
    t.take();
    // Up to the row asked for already.
    t.wheel(-10);
    frame();
    expect(t.take()).toEqual([]);
    // Past it.
    t.wheel(-10);
    frame();
    expect(t.take()).toEqual([{ kind: "wheel", lines: -1 }]);
    t.view.says(pane(2, { ...scrolledBack(25), scrolled: -5, wheels: 2 }));
    frame();
    frame();
    expect(t.take()).toEqual([{ kind: "ack", seq: 2 }]);
    t.wheel(-1);
    frame();
    expect(t.take()).toEqual([]);
  });

  it("goes to the very end of the history", async () => {
    const t = await attached(scrolledBack(3));
    t.wheel(200);
    frame();
    expect(t.take()).toEqual([{ kind: "wheel", lines: 3 }]);
  });

  it("is the program's, at once, when it took the mouse: a step for three rows", async () => {
    const t = await attached({}, { mouse: true });
    t.wheel(-6 * CELL.height);
    expect(t.take()).toEqual([
      { kind: "mouse", input: { ...AT, action: "wheel-up", times: 2 } },
    ]);
    // However small, a turn is a step.
    t.wheel(1);
    expect(t.take()).toEqual([
      { kind: "mouse", input: { ...AT, action: "wheel-down", times: 1 } },
    ]);
    frame();
    expect(t.take()).toEqual([]);
  });

  it("is a full-screen program's too when it took no mouse: a step for a row", async () => {
    const t = await attached({}, { alternateScreen: true });
    t.wheel(3 * CELL.height);
    expect(t.take()).toEqual([
      { kind: "mouse", input: { ...AT, action: "wheel-down", times: 3 } },
    ]);
    frame();
    expect(t.take()).toEqual([]);
  });

  it("puts a view made again back on the row it was scrolled to", async () => {
    const t = await attached(scrolledBack(20));
    t.controller.dispose();
    const again = new TestTerminal();
    await again.view.answer();
    again.take();
    again.view.says(LAYOUT);
    again.view.says(pane(1));
    expect(again.take()).toEqual([{ kind: "wheel", lines: -20 }]);
    again.view.says(pane(2));
    expect(again.take()).toEqual([]);
  });

  it("leaves a view that was at the bottom there", async () => {
    const t = await attached();
    t.controller.dispose();
    const again = new TestTerminal();
    await again.view.answer();
    again.take();
    again.view.says(LAYOUT);
    again.view.says(pane(1));
    expect(again.take()).toEqual([]);
  });
});

describe("a program that took the mouse", () => {
  it("is told of a click, a drag and the moves between, with the keys held", async () => {
    const t = await attached({}, { mouse: true });
    const at = (x: number, y: number) => ({
      clientX: x * CELL.width + 1,
      clientY: y * CELL.height + 1,
    });
    t.mouse("mousemove", at(1, 0));
    t.mouse("mousemove", { ...at(1, 0), clientX: CELL.width + 3 });
    t.mouse("mousedown", at(2, 1));
    t.mouse("mousemove", at(4, 1));
    // Let go of past the edge: at the edge.
    t.mouse("mouseup", at(COLS + 5, 1));
    t.mouse("mousedown", { ...at(0, 0), button: 2, ctrlKey: true });
    t.mouse("mouseup", { ...at(0, 0), button: 2 });
    // The side buttons are Back and Forward.
    t.mouse("mousedown", { ...at(0, 0), button: 3 });
    expect(t.take()).toEqual(
      [
        { ...AT, x: 1, action: "move", button: undefined },
        { ...AT, x: 2, y: 1, action: "press", button: 0 },
        { ...AT, x: 4, y: 1, action: "move", button: 0 },
        { ...AT, x: COLS - 1, y: 1, action: "release", button: 0 },
        { ...AT, ctrl: true, action: "press", button: 2 },
        { ...AT, action: "release", button: 2 },
      ].map((input) => ({ kind: "mouse", input })),
    );
  });

  it("has the right button; Shift gives the menu, as a terminal nobody took has it", async () => {
    const asked: unknown[] = [];
    const answers = ["paste", undefined];
    Object.assign(window.devhub as object, {
      showContextMenu: (menu: { readonly items: readonly object[] }) => {
        asked.push(menu.items);
        return Promise.resolve(answers.shift());
      },
      readClipboard: () => Promise.resolve("two\nlines"),
    });
    const taken = await attached({}, { mouse: true });
    const at = { clientX: 1, clientY: 1, button: 2 };
    taken.mouse("contextmenu", at);
    expect(asked).toEqual([]);
    taken.take();
    taken.mouse("mousedown", { ...at, shiftKey: true });
    taken.mouse("contextmenu", { ...at, shiftKey: true });
    expect(asked).toEqual([
      [
        { id: "copy", label: "コピー", enabled: false },
        { id: "paste", label: "貼り付け" },
        { id: "pane-v", label: "右に分ける…", separatorBefore: true },
      ],
    ]);
    await settled();
    await settled();
    expect(taken.take()).toEqual([{ kind: "paste", text: "two\nlines" }]);
  });

  it("is not told of a drag with Shift or Option held: that selects", async () => {
    const t = await attached({}, { mouse: true });
    for (const key of ["shiftKey", "altKey"]) {
      t.mouse("mousedown", { clientX: 1, clientY: 1, [key]: true });
      t.mouse("mousemove", { clientX: 5 * CELL.width, clientY: 1 });
      t.mouse("mouseup", { clientX: 5 * CELL.width, clientY: 1 });
      expect(t.take()).toEqual([]);
      t.copy();
      expect(t.kinds()).toEqual(["copy"]);
    }
  });
});

describe("a history scrolled back", () => {
  it("says it is not at its end, and that it is again", async () => {
    const t = await attached();
    expect(t.shows.readingBack).toBe(false);
    t.view.says(pane(2, scrolledBack(5)));
    expect(t.shows.readingBack).toBe(true);
    expect(t.host).toHaveProperty("dataset.scrolledBack", "");
    t.view.says(pane(3));
    expect(t.shows.readingBack).toBe(false);
    expect(t.host).not.toHaveProperty("dataset.scrolledBack");
  });

  it("goes to its end on one press, out of the scrollback mode as well", async () => {
    const t = await attached(scrolledBack(5));
    t.controller.toEnd();
    expect(t.take()).toEqual([{ kind: "wheel", lines: SCROLL_TO_END }]);
    enterScrollMode(KEY);
    t.controller.toEnd();
    expect(t.take()).toEqual([{ kind: "wheel", lines: SCROLL_TO_END }]);
    expect(t.shows.mode).toBe("program");
  });

  it("takes a key with Alt in the scrollback mode, and does nothing with it", async () => {
    const t = await attached(scrolledBack(5));
    enterScrollMode(KEY);
    expect(t.press("q", { code: "KeyQ", altKey: true })).toBe(true);
    expect(t.shows.mode).toBe("scrollback");
    t.press("q", { code: "KeyQ" });
    expect(t.shows.mode).toBe("program");
  });
});

describe("the find bar over a terminal", () => {
  const ASKED = {
    kind: "find",
    query: "x",
    caseSensitive: false,
    word: false,
  } as const;
  const DEAF = { changed: () => undefined, shown: () => undefined };
  const found = (y: number, index = 0): ControlToPage => ({
    kind: "found",
    total: 3,
    complete: true,
    current: { index, start: { x: 2, y }, end: { x: 4, y } },
  });

  it("asks the pty host, says what it found, and asks a new view again", async () => {
    const t = await attached();
    const changed = vi.fn();
    const find = t.controller.startFind({ changed, shown: () => undefined });
    find.setQuery("x", { caseSensitive: false, word: false });
    find.step(-1);
    expect(t.take()).toEqual([ASKED, { kind: "find-step", delta: -1 }]);
    t.view.says(found(62, 1));
    expect(find.status()).toEqual({ total: 3, complete: true, current: 1 });
    expect(changed).toHaveBeenCalled();
    t.view.says({ kind: "ended", reason: "stream_ended" });
    await passes(1000);
    t.take();
    await t.view.answer();
    expect(t.take()).toContainEqual(ASKED);
  });

  it("says where the match is once the view is there, for the bar to keep clear of it", async () => {
    const t = await attached();
    const shown = vi.fn();
    const find = t.controller.startFind({ ...DEAF, shown });
    find.setQuery("x", { caseSensitive: false, word: false });
    t.view.says(found(42));
    expect(shown).not.toHaveBeenCalled();
    t.view.says(pane(2, scrolledBack(20)));
    expect(shown.mock.calls).toEqual([
      [
        new DOMRect(
          2 * CELL.width,
          2 * CELL.height,
          3 * CELL.width,
          CELL.height,
        ),
      ],
    ]);
  });

  it("leaves the match it ends on selected, to be copied", async () => {
    const t = await attached();
    const find = t.controller.startFind(DEAF);
    find.setQuery("x", { caseSensitive: false, word: false });
    t.view.says(found(62));
    t.take();
    find.dispose();
    t.copy();
    expect(t.take()).toEqual([
      { ...ASKED, query: "" },
      {
        kind: "copy",
        selection: {
          anchor: { x: 2, y: 62 },
          head: { x: 4, y: 62 },
          unit: "cell",
        },
      },
    ]);
  });

  it("is opened from the scrollback mode, whose cursor goes to the match", async () => {
    const t = await attached();
    enterScrollMode(KEY);
    t.press("/");
    expect(t.shows.finds).toEqual(["open"]);
    const find = t.controller.startFind(DEAF);
    find.setQuery("x", { caseSensitive: false, word: false });
    // Said before the frame that brings it on screen.
    t.view.says(found(42));
    t.view.says(pane(2, scrolledBack(20)));
    find.dispose();
    t.take();
    t.press("v");
    t.press("l");
    t.press("y");
    expect(t.take()[0]).toEqual({
      kind: "copy",
      selection: {
        anchor: { x: 2, y: 42 },
        head: { x: 3, y: 42 },
        unit: "cell",
      },
    });
  });
});

describe("the scrollback mode", () => {
  it("takes every key: they move in the history, and none reaches the program", async () => {
    const t = await attached();
    enterScrollMode(KEY);
    expect(t.shows.mode).toBe("scrollback");
    // Still at the end: nothing to go back from.
    expect(t.shows.readingBack).toBe(false);
    // From the last row up to the first, then the history moves.
    for (let i = 1; i < ROWS; i += 1) t.press("k");
    expect(t.take()).toEqual([]);
    t.press("k");
    expect(t.take()).toEqual([{ kind: "wheel", lines: -1 }]);
    expect(t.press("z")).toBe(true);
    expect(t.take()).toEqual([]);
  });

  it("copies the selection in the engine's rows, then leaves at the end of the history", async () => {
    const t = await attached(scrolledBack(20));
    enterScrollMode(KEY);
    t.press("V");
    expect(t.shows.mode).toBe("visualLine");
    // The view moves up ten rows: the selection stays where it began.
    t.view.says(pane(2, scrolledBack(30)));
    t.press("y");
    expect(t.take()).toEqual([
      {
        kind: "copy",
        selection: {
          anchor: { x: 0, y: 40 + ROWS - 1 },
          head: { x: 0, y: 30 + ROWS - 1 },
          unit: "line",
        },
      },
      { kind: "wheel", lines: SCROLL_TO_END },
    ]);
    expect(t.shows.mode).toBe("program");
    t.view.says(pane(3));
    expect(t.shows.readingBack).toBe(false);
    t.view.says({ kind: "clipboard", text: "x" });
    expect(clipboard).toEqual(["x"]);
  });

  it("gives the keys back to the program once it is left", async () => {
    const t = await attached();
    enterScrollMode(KEY);
    t.press("q");
    expect(t.take()).toEqual([{ kind: "wheel", lines: SCROLL_TO_END }]);
    t.press("a");
    expect(t.take()).toEqual([{ kind: "keys", keys: ["a"] }]);
  });

  it("takes no text: an input method composes nothing, and one under way is let go", async () => {
    const t = await attached();
    enterScrollMode(KEY);
    // An input method is off in a field that is read only.
    expect(t.host.querySelector("textarea")).toHaveProperty("readOnly", true);
    // Its last word on what was composed as the mode began.
    t.compose("日本語");
    expect(t.take()).toEqual([]);
    t.press("q");
    expect(t.host.querySelector("textarea")).toHaveProperty("readOnly", false);
    t.take();
    t.compose("日本語");
    expect(t.take()).toEqual([{ kind: "text", text: "日本語" }]);
  });

  it("is left when the terminal changes size", async () => {
    const t = await attached();
    enterScrollMode(KEY);
    t.view.says({ kind: "layout", cols: COLS + 1, rows: ROWS });
    expect(t.shows.mode).toBe("program");
  });

  it("is only of the surface that is named", async () => {
    const t = await attached();
    enterScrollMode("agent:other");
    expect(t.shows.mode).toBe("program");
    t.press("a");
    expect(t.take()).toEqual([{ kind: "keys", keys: ["a"] }]);
  });
});
