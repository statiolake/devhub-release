import { startupMark } from "../../startupMarks";
import { pageKeyTrace } from "../../keyTrace";
import { traceKeyName } from "../../../model/keyTrace";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { setStatusHint, useStatusItems } from "../../statusBar/registry";
import "../../grid/grid.css";
import "../terminal.css";
import "./control.css";
import { useColorScheme } from "../../appearance";
import { Failure, Waiting } from "../../components/shell/SurfaceState";
import { homeShown } from "../../window/keyboard";
import { AttachHold } from "./attachHold";
import {
  GridPainter,
  cssColor,
  fontOf,
  mixColors,
  rgbOfCss,
  type FontSpec,
} from "../../grid/painter";
import { terminalCellFont } from "../../grid/cellFont";
import { emptyChanges } from "../../grid/state";
import { inkPlace, inkSpan, shiftedRows } from "../../grid/cursorInk";
import { type ImeEvent } from "../../grid/ime";
import { layoutMapSource } from "../../surfaces/baseKeys";
import { TerminalPreedit } from "./preedit";
import {
  activePalette,
  terminalSurfaceStyle,
  type TerminalPalette,
} from "../theme";
import {
  createTerminalClient,
  retriesAttach,
  terminalErrorSummary,
  type TerminalReceipt,
} from "../client";
import {
  TERMINAL_PROTOCOL_VERSION,
  TerminalFailure,
  linkTargetOfSurface,
  revivesSurface,
} from "../../../ipc/terminal";
import { FrameAcks } from "./frameAcks";
import { GridFit } from "./gridFit";
import type {
  ControlToPage,
  PageToControl,
} from "../../../ipc/terminalControl";
import { sgrMouse, TerminalKeys } from "./controlKeys";
import {
  extendTo,
  gridRows,
  onScreen,
  routeMouse,
  selectedText,
  selectionSpans,
  type Cell,
  type Gesture,
  type MouseRoute,
  type Rows,
  type Selection,
} from "./selection";
import {
  scrollModeKey,
  scrollModeSelection,
  startScrollMode,
  type ScrollMode,
  type ScrollStep,
} from "./scrollMode";
import {
  linkSpan,
  openableLink,
  plainPathAt,
  type PathSpanCells,
  plainIssueAt,
  plainUrlAt,
  spanRows,
  type LinkSpan,
} from "./links";
import { WheelLines } from "../../grid/wheelLines";
import { GLIDE_MS } from "../../grid/scrollGlide";
import type { IssueContext } from "../../../model/issueReferences";
import { surfaceBridge } from "../surfaceBridge";
import { pageBridge } from "../../bridge";
import type {
  NoticeLevel,
  PageBridge,
  TerminalLinkWire,
} from "../../../ipc/contract";
import { usePageNotices } from "../../pageNotices/registry";
import { FALLBACK_ERROR, failureWords } from "../../failure";
import {
  applyView,
  GRID,
  newTerminalView,
  setMarks,
  terminalBoxes,
} from "./terminalView";
import { controlZStyle } from "./stacking";
import { markKeys } from "../../window/paneKeys";
import type { TerminalSurfaceProps } from "../TerminalSurface";
import { pointerShape } from "../../grid/pointer";
import { keepView, takeView } from "../../window/keptViews";
import { registerDropInput } from "../../pageDrops/registry";

/**
 * A terminal surface (`docs/terminal-mode.md`): one view of one PTY in the
 * pty host (`main/ptyHost/ptyView.ts`), its cells drawn here by the grid
 * painter (`grid/painter.ts`). Keys go to the program by name, encoded as
 * a terminal encodes them (`controlKeys.ts`); the mouse is the program's
 * when it asked for it, else DevHub's selection; the wheel over a program
 * that takes no mouse scrolls the view's history.
 *
 * The connection: a view that ended is said to be disconnected, with a
 * Retry; a pty host that ended under it is attached to again at once.
 * Retry and every connect put the keys in the terminal when the surface is
 * on screen and nothing outside it has them; keys typed during a Retry or
 * a reattach are held for the new view.
 */

/** On macOS a link opens with Cmd+click and the copy is Cmd+C; elsewhere Ctrl. */
const IS_MAC = navigator.userAgent.includes("Mac");
/** How soon a view is attached again once its pty host has ended. */
const HOST_RESTART_REATTACH_MS = 250;
const NOTICE_MS = 4_000;

type Connection = "connecting" | "connected" | "disconnected";

/** xterm's 256 colours past the theme's 16: the cube and the greys. */
function palette256(ansi: readonly number[]): number[] {
  const out = [...ansi];
  const steps = [0, 95, 135, 175, 215, 255];
  for (let i = 0; i < 216; i++) {
    out.push(
      (steps[Math.floor(i / 36)] << 16) |
        (steps[Math.floor(i / 6) % 6] << 8) |
        steps[i % 6],
    );
  }
  for (let i = 0; i < 24; i++) {
    const g = 8 + i * 10;
    out.push((g << 16) | (g << 8) | g);
  }
  return out;
}

function colorsOf(palette: TerminalPalette | undefined) {
  const foreground = rgbOfCss(palette?.foreground ?? "") ?? 0xd0d0d0;
  const background = rgbOfCss(palette?.background ?? "") ?? 0x1e1e1e;
  const ansi = (palette?.ansi ?? []).map((c) => rgbOfCss(c) ?? 0);
  return {
    foreground,
    background,
    selection:
      rgbOfCss(palette?.selectionBackground ?? "") ??
      mixColors(foreground, background, 25),
    // The block cursor is the theme's `cursor`, the character in it its
    // `cursor_text` (as Ghostty and the old terminal draw them).
    cursor: rgbOfCss(palette?.cursor ?? "") ?? foreground,
    cursorText: rgbOfCss(palette?.cursorText ?? "") ?? background,
    palette: ansi.length === 16 ? palette256(ansi) : undefined,
  };
}

export function ControlTerminalSurface({
  surfaceKey,
  surfaceLabel,
  appearance,
  client,
  hideTitle = false,
  hidden = false,
}: TerminalSurfaceProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const boundClient = useMemo(() => client ?? createTerminalClient(), [client]);
  const dark = useColorScheme() === "dark";
  const palette = activePalette(appearance, dark);
  const colors = useMemo(() => colorsOf(palette), [palette]);
  const [connection, setConnection] = useState<Connection>("connecting");
  // Its first view, not yet answered: a pane just laid out is an empty
  // card while its terminal is made, and says it is connecting only if
  // that lasts (`Waiting`, `late`). A view attached again says so at once.
  const [first, setFirst] = useState(true);
  // Its mode, first on the left of the status bar: the keys go to the
  // program (ノーマル), or move in the scrollback, with a selection begun
  // by characters or by lines.
  const [modeWord, setModeWord] = useState("ノーマル");
  useStatusItems("terminal-mode", [
    {
      id: "terminal.mode",
      side: "left",
      order: 0,
      mode: true,
      text: modeWord,
      tooltip:
        modeWord === "ノーマル"
          ? "ノーマル: キーは端末のプログラムへ送られます"
          : `${modeWord}: キーはスクロールバックの中を動きます（Esc か q で戻る）`,
    },
  ]);
  const [error, setError] = useState<string | undefined>();
  /**
   * The attach was refused because the pty host was given up on
   * (`pty_unavailable`): the failure offers "Restart Terminals".
   */
  const [stopped, setStopped] = useState(false);
  /** Why the picture could not be drawn, while it cannot (`paint`). */
  const [drawFailure, setDrawFailure] = useState<string | undefined>();
  // What the terminal answers of a moment (a link it will not open), as its
  // page's notice (`usePageNotices`) until `NOTICE_MS` has passed or it is
  // put away.
  const [notice, setNotice] = useState<
    | {
        readonly text: string;
        readonly detail: string | undefined;
        readonly level: NoticeLevel;
      }
    | undefined
  >();
  usePageNotices(
    `terminal:${surfaceKey}`,
    notice === undefined
      ? []
      : [
          {
            key: "said",
            level: notice.level,
            summary: notice.text,
            ...(notice.detail === undefined ? {} : { detail: notice.detail }),
            close: () => {
              setNotice(undefined);
            },
          },
        ],
    !hidden,
  );
  const [shown, setShown] = useState(!hidden);
  if (!hidden && !shown) setShown(true);
  const controllerRef = useRef<{
    retry(): void;
    visible(on: boolean): void;
    colors(c: ReturnType<typeof colorsOf>): void;
    font(spec: FontSpec): void;
    focus(): void;
  } | null>(null);
  const live = useRef({ hidden, appearance, colors });
  live.current = { hidden, appearance, colors };

  // Its cursor is filled while its pane has the keys, a hollow block
  // without them: the one answer every page's cursor reads (`paneKeys.ts`).
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    return markKeys(host);
  }, []);

  // In the commit that draws the pane, not after its paint: the keyboard is
  // placed on a new pane with its card, and a key typed then has to find
  // this input (which holds it for the view being attached), not the bare
  // region, where it would be lost.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !shown) return;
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
    /** The ink on the text while the grid's display is moved from it. */
    const followInk = () => {
      const off = painter.scrollOffset(GRID);
      const t = off === 0 ? "" : `translateY(${String(-off)}px)`;
      if (ink.style.transform !== t) ink.style.transform = t;
    };
    // An IME's preedit, drawn at the cursor (`grid/ime.ts`).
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

    // The cell is the terminal font's (`cellFont.ts`).
    const painter = new GridPainter(
      grids,
      terminalCellFont(live.current.appearance),
    );
    // The view's history scrolls in the pty host; each move glides in
    // (`VtFrame.scrolled`, `scrollGlide.ts`).
    painter.setShiftedGrids(new Map([[GRID, GLIDE_MS]]));
    const view = newTerminalView(live.current.colors);
    view.selection = live.current.colors.selection;
    const terminalKeys = new TerminalKeys();
    void terminalKeys.layout.loadLayout(layoutMapSource());

    let disposed = false;
    let receipt: TerminalReceipt | undefined;
    let serial = 0;
    /** Attaches refused as stale in a row (`retriesAttach`). */
    let staleRetries = 0;
    /** Messages for a view that is coming: the person's keys meanwhile. */
    const held = new AttachHold<PageToControl>();
    let pendingChanges: ReturnType<typeof applyView>[] = [];
    let frameRequested = false;
    const acks = new FrameAcks();
    let noticeTimer: ReturnType<typeof setTimeout> | undefined;
    /**
     * DevHub's selection (`selection.ts`), in the engine's rows: a screen
     * row plus `viewTop`, the screen's first (`VtFrame.top`). It stays on
     * its text however the view moves, and is copied whole from the pty
     * host (`copy`), what left the screen too.
     */
    let selection: Selection | undefined;
    /** What of the selection is on the screen, as it was last drawn. */
    let selected = "";
    let viewTop = 0;
    /** Rows of the history under the screen (`VtFrame.back`): 0 at the bottom. */
    let viewBack = 0;
    /**
     * Where this surface's view was scrolled back to when its region last
     * went (`keptViews.ts`): its first row among the engine's, put back once
     * the new view's first frame says where it is.
     */
    let backTo = takeView<number>(`terminal:${surfaceKey}`);
    /** A cell of the screen in the engine's rows. */
    const inEngine = (at: Cell): Cell => ({ x: at.x, y: at.y + viewTop });
    /** The scrollback mode, while the terminal is in it. */
    let scrollMode: ScrollMode | undefined;
    /** The link under the pointer, underlined. */
    let hover: LinkSpan | undefined;

    const cell = () => painter.cell();
    // An IME's preedit and the textarea: at the cursor the terminal will
    // have once the commits before it are echoed (`preedit.ts`).
    const preeditInput = new TerminalPreedit({
      input,
      canvas: preedit,
      cell,
      paint: (canvas, layout) => {
        painter.paintPreedit(
          canvas,
          layout,
          view.state.defaults.foreground,
          view.state.defaults.background,
        );
      },
      send: (text) => {
        sendText(text);
      },
      font: () => fontOf(painter.fontSpec()),
      now: () => performance.now(),
      later: (run, ms) => {
        window.setTimeout(() => {
          if (!disposed) run();
        }, ms);
      },
    });
    const measure = () => {
      const rect = host.getBoundingClientRect();
      const { width, height } = cell();
      return {
        cols: Math.max(2, Math.floor(rect.width / width)),
        rows: Math.max(2, Math.floor(rect.height / height)),
        pixelWidth: Math.round(rect.width),
        pixelHeight: Math.round(rect.height),
      };
    };

    const gridFit = new GridFit(
      measure,
      () => receipt !== undefined && !live.current.hidden,
      ({ cols, rows }) => send({ kind: "resize", cols, rows }),
    );

    const send = (message: PageToControl) => {
      const r = receipt;
      if (r === undefined) {
        if (
          message.kind === "keys" ||
          message.kind === "bytes" ||
          message.kind === "paste"
        )
          held.hold(message);
        return;
      }
      boundClient
        .control({
          surfaceKey: r.surfaceKey,
          attachmentId: r.attachmentId,
          targetGeneration: r.targetGeneration,
          message,
        })
        .catch(() => undefined);
    };

    /** The frames drawn, acknowledged to the pty host (`FrameAcks`). */
    const ackDrawn = () => {
      const seq = acks.drawn(receipt !== undefined);
      if (seq !== undefined) send({ kind: "ack", seq });
    };
    /** The last frame threw: what it said is shown (`drawFailure`). */
    let drawFailed = false;
    /**
     * A frame: drawn, then acknowledged, however the drawing ended. A frame
     * that throws is not drawn, but the next one can be; left unacknowledged,
     * there would be none.
     */
    const paint = () => {
      frameRequested = false;
      if (disposed) return;
      try {
        drawFrame();
        if (drawFailed) {
          drawFailed = false;
          setDrawFailure(undefined);
        }
      } catch (failure: unknown) {
        // Said over the terminal, not left a blank one; and thrown on, to
        // the console.
        drawFailed = true;
        setDrawFailure(
          failure instanceof Error ? failure.message : String(failure),
        );
        throw failure;
      } finally {
        ackDrawn();
      }
    };
    const drawFrame = () => {
      const changes = pendingChanges;
      pendingChanges = [];
      // Off screen nothing is drawn: the view keeps the state, and coming
      // on screen paints it whole (`visible`).
      if (changes.length === 0 || live.current.hidden) return;
      const merged = changes.reduce((a, b) => {
        for (const g of b.grids) a.grids.add(g);
        a.layout ||= b.layout;
        a.cursor ||= b.cursor;
        if (a !== b)
          for (const [g, rows] of b.scrolled)
            a.scrolled.set(g, (a.scrolled.get(g) ?? 0) + rows);
        return a;
      });
      const { width, height } = cell();
      painter.paint(view.state, merged, terminalBoxes(view), merged.layout);
      if (view.state.grids.has(GRID)) startupMark(`terminal:first-paint`);
      host.style.setProperty("--control-cell", `${String(width)}px`);
      host.style.setProperty("--control-row", `${String(height)}px`);
      drawCursor(width, height);
      if (preeditInput.ime.preedit !== "") preeditInput.place();
    };
    const drawCursor = (width: number, height: number) => {
      const at = view.cursor;
      if (at === undefined || !at.visible) {
        cursor.style.display = "none";
        return;
      }
      cursor.style.display = "";
      cursor.dataset.shape = String(at.shape);
      const grid = view.state.grids.get(GRID);
      const wide =
        grid !== undefined &&
        at.y < grid.height &&
        grid.chars[at.y * grid.width + at.x + 1] === "";
      // The program's colour (OSC 12) or the theme's; the character in a
      // block in the theme's `cursor_text`.
      const { cursor: themeCursor, cursorText } = live.current.colors;
      const color = at.color ?? themeCursor;
      cursor.style.setProperty("--control-cursor", cssColor(color));
      cursor.style.left = `${String(at.x * width)}px`;
      cursor.style.top = `${String(at.y * height)}px`;
      cursor.style.width = `${String(width * (wide ? 2 : 1))}px`;
      cursor.style.height = `${String(height)}px`;
      if (at.shape === 1 && grid !== undefined) {
        const origin = { row: 0, col: 0 };
        const x = at.x * width;
        const y = at.y * height;
        const w = width * (wide ? 2 : 1);
        let span = inkSpan([{ x, y, w, h: height }], origin, grid, {
          width,
          height,
        });
        // The rows its text comes from while the display moves.
        if (span) {
          span = {
            ...span,
            ...shiftedRows(
              span.row0,
              span.row1,
              painter.scrollOffset(GRID),
              height,
              grid.height,
            ),
          };
          painter.paintCursorInk(
            inkCanvas,
            view.state,
            GRID,
            span,
            cursorText,
            color,
          );
          const place = inkPlace(span, origin, { x: 0, y: 0 }, cell());
          inkCanvas.style.left = `${String(place.left)}px`;
          inkCanvas.style.top = `${String(place.top)}px`;
          ink.style.left = `${String(-x)}px`;
          ink.style.top = `${String(-y)}px`;
        }
        inkCanvas.style.display = span ? "" : "none";
      }
      followInk();
      // The textarea, and a preedit, on it: or past the commits it has
      // not drawn yet (`preedit.ts`).
      preeditInput.cursorSeen({
        pane: 0,
        x: at.x,
        y: at.y,
        originX: 0,
        originY: 0,
        cols: view.cols,
        rows: view.rows,
      });
    };
    // The grid's glide, a frame at a time until it rests.
    let scrollTickRequested = false;
    const requestScrollTick = () => {
      if (scrollTickRequested) return;
      scrollTickRequested = true;
      requestAnimationFrame(() => {
        scrollTickRequested = false;
        if (disposed) return;
        const moving = painter.scrollFrame(terminalBoxes(view));
        followInk();
        if (moving) requestScrollTick();
      });
    };

    const schedule = (changes: ReturnType<typeof applyView>) => {
      pendingChanges.push(changes);
      if (frameRequested) return;
      frameRequested = true;
      requestAnimationFrame(() => {
        const scrolled = pendingChanges.some(
          (changes) => changes.scrolled.size > 0,
        );
        paint();
        if (scrolled) pageKeyTrace.add("page", "scrolled frame painted");
        if (painter.scrolling) requestScrollTick();
      });
    };

    /** What the terminal answers: what happened, and the failure's words. */
    const say = (
      text: string,
      detail?: string,
      level: NoticeLevel = "error",
    ) => {
      setNotice({ text, detail, level });
      if (noticeTimer !== undefined) clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => {
        setNotice(undefined);
      }, NOTICE_MS);
    };

    // Its input drawn (mounted, or the surface shown): the window's
    // keyboard lands in it if it is placed on its region and reaches
    // nothing there yet (`homeShown`). Whether it takes the keys is the
    // placement's, never the surface's.
    const inputShown = () => {
      if (!live.current.hidden) homeShown(input);
    };

    const onMessage = (attachSerial: number) => (value: unknown) => {
      if (disposed || attachSerial !== serial) return;
      const message = value as ControlToPage;
      startupMark(`terminal:first-message`);
      switch (message.kind) {
        // DevHub's own: main's notices say it.
        case "failure":
          pageBridge<PageBridge>("terminal surface").raiseFailure({
            ...FALLBACK_ERROR,
            module: "terminal",
            summary: message.summary,
            ...(message.detail === undefined ? {} : { detail: message.detail }),
            timestampMs: Date.now(),
            actions: [],
          });
          return;
        case "clipboard":
          void surfaceBridge().writeClipboard(message.text);
          return;
        case "ended": {
          const ended = receipt;
          receipt = undefined;
          // The pty host ended under it (`TERMINAL_CHANNELS.restarted`): the
          // PTY is the machine's and still there, so a new view is attached
          // to it in a moment, in the host started for it — or the attach
          // is refused, if the host keeps ending, and says so.
          if (message.reason === "host_restarted") {
            // A view is coming: what is typed until then is its.
            held.begin();
            setConnection("connecting");
            window.setTimeout(() => {
              if (!disposed && attachSerial === serial) void attach();
            }, HOST_RESTART_REATTACH_MS);
            return;
          }
          if (ended !== undefined) void detach(ended);
          setError(undefined);
          setConnection("disconnected");
          return;
        }
        case "pane":
          acks.received(message.seq);
          // A scroll's way back from the view, for `debug keys`: the wheel's
          // round trip is read off the rings' times.
          if (message.frame.scrolled !== undefined)
            pageKeyTrace.add(
              "page",
              `frame ${String(message.seq)} scrolled ${String(message.frame.scrolled)} received`,
            );
          break;
      }
      schedule(applyView(view, message));
      marksAfter(message);
    };

    const detach = async (r: TerminalReceipt) => {
      await boundClient
        .detach({
          schemaVersion: TERMINAL_PROTOCOL_VERSION,
          surfaceKey: r.surfaceKey,
          attachmentId: r.attachmentId,
          targetGeneration: r.targetGeneration,
        })
        .catch(() => undefined);
    };

    const attach = async () => {
      const mine = ++serial;
      // Whatever is typed while a view is being attached is the person's
      // and goes to it: at the first show, a Retry, a reattach. One wait
      // across the attempts it takes (`attachHold.ts`).
      held.begin();
      const previous = receipt;
      receipt = undefined;
      if (previous !== undefined) void detach(previous);
      // Each view numbers its frames from 1 (`FrameAcks`).
      acks.reset();
      setConnection("connecting");
      const size = gridFit.attaching();
      startupMark("terminal:attach");
      try {
        const answer = await boundClient.attach(
          {
            schemaVersion: TERMINAL_PROTOCOL_VERSION,
            surfaceKey,
            targetGeneration: 0,
            cols: size.cols,
            rows: size.rows,
            pixelWidth: Math.round(size.cols * cell().width),
            pixelHeight: Math.round(size.rows * cell().height),
          },
          onMessage(mine),
        );
        if (disposed || mine !== serial) {
          void detach(answer);
          return;
        }
        receipt = answer;
        startupMark("terminal:attached");
        // Frames it sent and this page drew while its answer was on the way.
        ackDrawn();
        // And the size, if it changed meanwhile (`gridFit.ts`).
        gridFit.fit();
        staleRetries = 0;
        setFirst(false);
        setConnection("connected");
        setError(undefined);
        setStopped(false);
        const now = live.current.colors;
        send({
          kind: "colors",
          foreground: now.foreground,
          background: now.background,
          ...(now.palette ? { palette: now.palette } : {}),
        });
        if (live.current.hidden) send({ kind: "visible", visible: false });
        for (const message of held.take()) send(message);
        inputShown();
      } catch (failure: unknown) {
        if (disposed || mine !== serial) return;
        if (retriesAttach(failure, staleRetries)) {
          staleRetries += 1;
          window.setTimeout(() => {
            if (!disposed && mine === serial) void attach();
          }, 150 * staleRetries);
          return;
        }
        staleRetries = 0;
        // No view is coming until the person asks for one.
        held.end();
        setFirst(false);
        setError(terminalErrorSummary(failure));
        setStopped(
          failure instanceof TerminalFailure &&
            failure.code === "pty_unavailable",
        );
        setConnection("disconnected");
      }
    };

    // Keys: by name, encoded as a terminal encodes them. Option as Meta, by
    // the physical key; a Meta dead key's composition kept from the
    // program (`TerminalKeys`).
    const onKeyDown = (event: KeyboardEvent) => {
      // The scrollback mode takes every key: none reaches the program.
      if (scrollMode !== undefined) {
        event.preventDefault();
        if (event.isComposing || event.metaKey || event.altKey) return;
        const r = rows();
        scrollModeStep(
          r === undefined
            ? {}
            : scrollModeKey(
                scrollMode,
                { key: event.key, ctrl: event.ctrlKey },
                r,
                viewTop,
              ),
        );
        return;
      }
      // Ctrl+Shift+C copies on Linux, as in every terminal there (Cmd+C is
      // the Edit menu's, `copy` below); Cmd+Shift+O (Ctrl+Shift+O) opens
      // the link at the cursor.
      const chord = IS_MAC
        ? event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey
        : event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey;
      if (
        chord &&
        (event.code === "KeyO" || (!IS_MAC && event.code === "KeyC"))
      ) {
        event.preventDefault();
        if (event.code === "KeyC") copySelection();
        else openAtCursor();
        return;
      }
      const setting = live.current.appearance?.terminalMacOptionIsMeta ?? false;
      const key = terminalKeys.keydown(event, setting);
      pageKeyTrace.add(
        "page",
        `terminal keydown ${traceKeyName(event.key)}${event.isComposing ? " composing" : ""}${event.keyCode === 229 ? " 229" : ""} → ${key === undefined ? "not sent" : traceKeyName(key)}${document.activeElement === input ? "" : " (focus elsewhere)"}`,
      );
      if (key === undefined) return;
      event.preventDefault();
      // A key for the program puts DevHub's selection away.
      if (selection !== undefined) select(undefined);
      preeditInput.keySent();
      send({ kind: "keys", keys: [key] });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      terminalKeys.keyup(
        event,
        live.current.appearance?.terminalMacOptionIsMeta ?? false,
      );
    };
    const sendText = (text: string) => {
      if (text.length === 0) return;
      send({ kind: "text", text });
    };
    // Text the keydown did not take: an IME's commit, a dead key's
    // character. While an IME composes, its preedit is drawn at the cursor,
    // cell by cell as the terminal will hold it, and nothing reaches the
    // program; the commit is sent once (`grid/ime.ts`).
    const onIme = (event: ImeEvent) => {
      if (event.type !== "input" && event.type !== "compositionupdate")
        pageKeyTrace.add(
          "page",
          `terminal ${event.type}${preeditInput.ime.composing ? " (was composing)" : ""}`,
        );
      if (event.type !== "reset" && terminalKeys.drops(event.type)) {
        // A Meta key's composition: nothing of it is drawn or sent, and the
        // textarea is emptied once it is over, which drops the mark.
        if (event.type === "compositionend") {
          setTimeout(() => {
            if (!terminalKeys.dropping) input.value = "";
          }, 0);
        }
        return;
      }
      if (event.type === "reset") terminalKeys.reset();
      preeditInput.event(event);
    };
    const onCompositionStart = () => onIme({ type: "compositionstart" });
    const onCompositionUpdate = (event: CompositionEvent) =>
      onIme({ type: "compositionupdate", data: event.data });
    const onCompositionEnd = (event: CompositionEvent) =>
      onIme({ type: "compositionend", data: event.data });
    const onInput = (event: Event) => {
      const e = event as InputEvent;
      onIme({
        type: "input",
        inputType: e.inputType,
        data: e.data,
        isComposing: e.isComposing,
      });
    };
    const onBlur = () => onIme({ type: "reset" });
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text/plain") ?? "";
      event.preventDefault();
      if (text.length === 0) return;
      // Pasted as a terminal pastes: bracketed when the program asked.
      send({ kind: "paste", text });
    };

    // The mouse: a program that asked for it (SGR reports) gets its
    // presses, releases and wheel; else it selects, and the wheel scrolls.
    /** The cell under the pointer, not clamped: past an edge is outside. */
    const cellAt = (event: MouseEvent): Cell => {
      const rect = grids.getBoundingClientRect();
      const { width, height } = cell();
      return {
        x: Math.floor((event.clientX - rect.left) / width),
        y: Math.floor((event.clientY - rect.top) / height),
      };
    };
    const inside = (at: Cell) =>
      at.x >= 0 && at.y >= 0 && at.x < view.cols && at.y < view.rows;
    const clamped = (at: Cell): Cell => ({
      x: Math.max(0, Math.min(view.cols - 1, at.x)),
      y: Math.max(0, Math.min(view.rows - 1, at.y)),
    });
    const reports = () => {
      const modes = view.modes;
      return modes !== undefined && modes.mouse >= 1000 && modes.sgrMouse;
    };
    // DevHub's own selection, and the links (`selection.ts`, `links.ts`;
    // docs/terminal-mode.md, "The mouse"): drawn over the cells, never a
    // DOM selection.
    const rows = (): Rows | undefined => {
      const grid = view.state.grids.get(GRID);
      return grid === undefined ? undefined : gridRows(grid, view.wrapped);
    };
    const textOf = (s: Selection): string => {
      const r = rows();
      return r === undefined ? "" : selectedText(onScreen(s, viewTop), r);
    };
    const drawMarks = () => {
      const r = rows();
      schedule(
        setMarks(view, {
          selection:
            selection !== undefined && r !== undefined
              ? selectionSpans(onScreen(selection, viewTop), r)
              : [],
          underline:
            hover !== undefined && r !== undefined
              ? spanRows(hover, r.width)
              : [],
        }),
      );
    };
    const select = (next: Selection | undefined) => {
      selection = next;
      selected = next === undefined ? "" : textOf(next);
      drawMarks();
    };
    /**
     * What an Issue reference of the output is resolved against, as main
     * said (`terminalIssueContext`): asked as the pointer comes over text
     * with Cmd held, forgotten when it leaves the cells, so a repository
     * cloned since is known.
     */
    let issueContext: IssueContext | undefined;
    let issueAsked: Promise<void> | undefined;
    /** The Issue or pull request reference under `at`, as a link to it. */
    const issueAt = (r: Rows, at: Cell): LinkSpan | undefined => {
      if (issueContext !== undefined) return plainIssueAt(r, at, issueContext);
      issueAsked ??= surfaceBridge()
        .terminalIssueContext(surfaceKey)
        .then((context) => {
          if (issueAsked === undefined) return;
          issueContext = context;
          if (hoverAt !== undefined) setHover(hoverAt);
        })
        .catch((error: unknown) => {
          issueAsked = undefined;
          say("この Issue の参照を調べられませんでした。", failureWords(error));
        });
      return undefined;
    };
    const linkAt = (at: Cell, plain: boolean): LinkSpan | undefined => {
      const r = rows();
      if (r === undefined || !inside(at)) return undefined;
      if (at.x >= r.width || at.y >= r.height) return undefined;
      const ids = view.linkIds;
      const osc =
        ids === undefined
          ? undefined
          : linkSpan(
              r,
              (x, y) => ids[y * r.width + x] ?? 0,
              (id) => view.linkUris.get(id),
              at,
            );
      if (osc !== undefined || !plain) return osc;
      return plainUrlAt(r, at) ?? issueAt(r, at);
    };
    const openLink = (uri: string) => {
      if (!openableLink(uri)) {
        say(
          `DevHub がターミナルから開くのは http、https、mailto、ftp のリンクだけで、${uri.split(":")[0] ?? uri}: のリンクは開きません。`,
        );
        return;
      }
      surfaceBridge()
        .openLink(uri, linkTargetOfSurface(surfaceKey))
        .catch((error: unknown) => {
          say("リンクを開けませんでした。", failureWords(error));
        });
    };
    /**
     * The words of the output main said name a file (`terminalFileThere`),
     * by their spelling: asked as the pointer comes over one with Cmd held,
     * forgotten when it leaves the cells, so a file made since is found.
     */
    const files = new Map<string, boolean | "asked">();
    /** The file path under `at` that main said is a file. */
    const fileAt = (at: Cell): PathSpanCells | undefined => {
      const r = rows();
      if (r === undefined || !inside(at)) return undefined;
      if (at.x >= r.width || at.y >= r.height) return undefined;
      const span = plainPathAt(r, at);
      if (span === undefined) return undefined;
      const known = files.get(span.path);
      if (known === undefined) {
        files.set(span.path, "asked");
        surfaceBridge()
          .terminalFileThere(surfaceKey, span.path)
          .then((there) => {
            if (files.get(span.path) !== "asked") return;
            files.set(span.path, there);
            if (there && hoverAt !== undefined) setHover(hoverAt);
          })
          .catch((error: unknown) => {
            files.delete(span.path);
            say(
              "このパスがファイルか調べられませんでした。",
              failureWords(error),
            );
          });
      }
      return known === true ? span : undefined;
    };
    /** Follow a link of the output; `over`: as a glance over this pane. */
    const followLink = (link: TerminalLinkWire, over: boolean) => {
      surfaceBridge()
        .openTerminalLink(surfaceKey, link, over)
        .catch((error: unknown) => {
          say("リンクを開けませんでした。", failureWords(error));
        });
    };
    /** Cmd (Ctrl on Linux) held: a click opens the link under it. */
    const linkModifier = (event: MouseEvent | KeyboardEvent) =>
      IS_MAC ? event.metaKey : event.ctrlKey;
    let hoverAt: (Cell & { plain: boolean }) | undefined;
    const setHover = (at: (Cell & { plain: boolean }) | undefined) => {
      hoverAt = at;
      const file =
        at === undefined || !at.plain || linkAt(at, true) !== undefined
          ? undefined
          : fileAt(at);
      const next =
        at === undefined
          ? undefined
          : (linkAt(at, at.plain) ??
            (file === undefined
              ? undefined
              : { uri: file.path, start: file.start, end: file.end }));
      if (JSON.stringify(next) === JSON.stringify(hover)) return;
      hover = next;
      pointerShape(grids, next === undefined ? "" : "pointer");
      // A reference resolved from its context says what it resolved to.
      grids.title =
        next === undefined
          ? ""
          : next.names === undefined
            ? next.uri
            : `${next.names} — ${next.uri}`;
      // Where it leads, in the window's status bar.
      setStatusHint(`terminal:${surfaceKey}`, next?.uri);
      drawMarks();
    };
    /**
     * After a message: a selection stays on its text however the view
     * moved, being in the engine's rows (`viewTop`); one whose text the
     * program rewrote, or whose terminal changed size, is gone (a prompt
     * redrawn with the same text keeps it); the hovered link is looked up
     * again.
     */
    const marksAfter = (message: ControlToPage) => {
      const top = message.kind === "pane" ? message.frame.top : undefined;
      const moved = top !== undefined && top !== viewTop;
      if (top !== undefined) viewTop = top;
      if (message.kind === "pane" && message.frame.back !== undefined)
        viewBack = message.frame.back;
      // The view scrolled back when its region went: put back on the same
      // row of the history, the output since then under it.
      if (top !== undefined && backTo !== undefined) {
        const lines = backTo - top;
        backTo = undefined;
        if (lines !== 0) send({ kind: "wheel", lines });
      }
      // In the scrollback mode the cursor stays on screen and the text
      // under it changes as the view moves: the mode draws itself anew.
      if (scrollMode !== undefined) {
        if (message.kind === "layout" || rows() === undefined)
          scrollModeStep({});
        else if (moved) showScrollMode();
        return;
      }
      if (selection !== undefined && leftDrag?.route !== "devhub") {
        const gone =
          message.kind === "layout" ||
          (message.kind === "pane" && !moved && textOf(selection) !== selected);
        if (gone) select(undefined);
      }
      // Moved: other rows of it are on the screen now, drawn where they are.
      if (selection !== undefined && moved) select(selection);
      if (
        hoverAt !== undefined &&
        (message.kind === "pane" || message.kind === "layout")
      )
        setHover(hoverAt);
    };
    /** Cmd+C (Ctrl+Shift+C on Linux): DevHub's selection. */
    const copySelection = () => {
      // Read in the pty host from every row the engine keeps, so the rows
      // the view scrolled past are copied as well; the text comes back as
      // `clipboard`.
      if (selection !== undefined) send({ kind: "copy", selection });
    };
    // The scrollback mode (`scrollMode.ts`, `terminal_scroll_mode`): its
    // cursor and selection are DevHub's selection; leaving it shows the
    // end of the history again.
    const showScrollMode = () => {
      host.toggleAttribute("data-scroll-mode", scrollMode !== undefined);
      setModeWord(
        scrollMode === undefined
          ? "ノーマル"
          : scrollMode.anchor === undefined
            ? "スクロールバック"
            : scrollMode.unit === "line"
              ? "スクロールバック · ビジュアル 行"
              : "スクロールバック · ビジュアル",
      );
      select(
        scrollMode === undefined
          ? undefined
          : scrollModeSelection(scrollMode, viewTop),
      );
    };
    const scrollModeStep = (step: ScrollStep) => {
      if (step.copy === true) copySelection();
      if (step.scroll !== undefined)
        send({ kind: "wheel", lines: step.scroll });
      scrollMode = step.mode;
      showScrollMode();
    };
    const offScrollMode = surfaceBridge().onTerminalScrollMode((key) => {
      if (key !== surfaceKey || scrollMode !== undefined) return;
      const r = rows();
      if (r === undefined) return;
      scrollMode = startScrollMode(view.cursor, r);
      showScrollMode();
    });
    /** Cmd+Shift+O (Ctrl+Shift+O on Linux): the link at the cursor. */
    const openAtCursor = () => {
      const at = view.cursor;
      const span = at === undefined ? undefined : linkAt(at, true);
      // A reference there may be: main is being asked what it means.
      if (span === undefined && issueContext === undefined && issueAsked) {
        void issueAsked.then(() => {
          if (issueContext !== undefined) openAtCursor();
        });
        return;
      }
      if (span === undefined) {
        say("カーソル位置にリンクがありません。", undefined, "info");
        return;
      }
      openLink(span.uri);
    };

    /** A left button held: who has it, and where it was. */
    let leftDrag:
      | {
          readonly route: MouseRoute;
          readonly button: number;
          last: Cell;
          moved: boolean;
        }
      | undefined;
    const onLeftMove = (event: MouseEvent) => {
      const drag = leftDrag;
      if (drag === undefined) return;
      const at = cellAt(event);
      if (at.x === drag.last.x && at.y === drag.last.y) return;
      const from = drag.last;
      drag.last = at;
      if (!drag.moved) {
        drag.moved = true;
        if (drag.route === "devhub" && selection === undefined)
          select({
            anchor: inEngine(clamped(from)),
            head: inEngine(clamped(from)),
            unit: "cell",
          });
      }
      if (drag.route === "program") {
        const modes = view.modes;
        if (modes !== undefined && modes.mouse >= 1002) {
          const c = clamped(at);
          send({
            kind: "bytes",
            bytes: sgrMouse(32 + drag.button, c.x, c.y, false),
          });
        }
        return;
      }
      if (selection !== undefined)
        select({ ...selection, head: inEngine(clamped(at)) });
    };
    const onLeftUp = (event: MouseEvent) => {
      const drag = leftDrag;
      if (drag === undefined || event.button !== drag.button) return;
      leftDrag = undefined;
      window.removeEventListener("mousemove", onLeftMove);
      window.removeEventListener("mouseup", onLeftUp);
      const at = clamped(cellAt(event));
      if (drag.route === "program") {
        send({ kind: "bytes", bytes: sgrMouse(drag.button, at.x, at.y, true) });
        return;
      }
      const s = selection;
      if (s === undefined) return;
      // A click on its own selects nothing.
      if (
        s.unit === "cell" &&
        s.anchor.x === s.head.x &&
        s.anchor.y === s.head.y
      )
        select(undefined);
    };
    const onLeftDown = (event: MouseEvent, at: Cell) => {
      // Cmd+click (Ctrl+click on Linux) on a link opens it, whoever has the mouse.
      // With Alt added it is a glance: opened over this pane.
      if (linkModifier(event)) {
        const span = linkAt(at, true);
        if (span !== undefined) {
          if (event.altKey && openableLink(span.uri))
            followLink({ kind: "url", url: span.uri }, true);
          else openLink(span.uri);
          return;
        }
        const file = fileAt(at);
        if (file !== undefined) {
          followLink(
            {
              kind: "file",
              path: file.path,
              ...(file.range === undefined ? {} : { range: file.range }),
            },
            event.altKey,
          );
          return;
        }
      }
      const gesture: Gesture =
        event.detail >= 3 ? "triple" : event.detail === 2 ? "double" : "down";
      const route = routeMouse({
        forced: event.shiftKey || event.altKey,
        reports: reports(),
      });
      if (route === "program") {
        send({ kind: "bytes", bytes: sgrMouse(0, at.x, at.y, false) });
      } else if (event.shiftKey && gesture === "down" && selection) {
        // Shift-click extends the selection there is.
        select(extendTo(selection, inEngine(at)));
      } else if (gesture === "down") {
        select(undefined);
      } else {
        select({
          anchor: inEngine(at),
          head: inEngine(at),
          unit: gesture === "double" ? "word" : "line",
        });
      }
      leftDrag = {
        route,
        button: 0,
        last: at,
        // A double or triple click's drag goes on by its words or lines.
        moved: gesture !== "down",
      };
      window.addEventListener("mousemove", onLeftMove);
      window.addEventListener("mouseup", onLeftUp);
    };
    const onMouseDown = (event: MouseEvent) => {
      event.preventDefault();
      input.focus();
      const at = cellAt(event);
      if (!inside(at)) return;
      if (event.button === 0) {
        onLeftDown(event, at);
        return;
      }
      if (reports())
        send({
          kind: "bytes",
          bytes: sgrMouse(event.button, at.x, at.y, false),
        });
    };
    const onMouseUp = (event: MouseEvent) => {
      // A left button held is followed to its release (`onLeftUp`).
      if (event.button === 0 && leftDrag !== undefined) return;
      const at = cellAt(event);
      if (inside(at) && reports())
        send({
          kind: "bytes",
          bytes: sgrMouse(event.button, at.x, at.y, true),
        });
    };
    // The pointer over the cells: a link under it underlined (a plain URL
    // only with Cmd held), and a program that asked for every motion (1003)
    // told of it.
    let motionCell: string | undefined;
    const onHover = (event: MouseEvent) => {
      if (leftDrag !== undefined) return;
      const at = cellAt(event);
      if (!inside(at)) {
        setHover(undefined);
        return;
      }
      setHover({ ...at, plain: linkModifier(event) });
      if (reports() && view.modes?.mouse === 1003 && event.buttons === 0) {
        const key = `${String(at.x)}:${String(at.y)}`;
        if (key === motionCell) return;
        motionCell = key;
        send({ kind: "bytes", bytes: sgrMouse(35, at.x, at.y, false) });
      }
    };
    const onHoverLeave = () => {
      files.clear();
      issueContext = undefined;
      issueAsked = undefined;
      setHover(undefined);
    };
    // Cmd pressed or let go over a URL shows or hides its underline.
    const onModifier = (event: KeyboardEvent) => {
      if (hoverAt !== undefined)
        setHover({ ...hoverAt, plain: linkModifier(event) });
    };
    // The wheel in lines (`WheelLines`: a tick is at least one, no pixel
    // lost).
    const wheelLines = new WheelLines();
    const onWheel = (event: WheelEvent) => {
      const at = cellAt(event);
      if (!inside(at)) return;
      event.preventDefault();
      if (event.deltaY === 0) return;
      const lines = wheelLines.lines(
        event.deltaY,
        event.deltaMode,
        cell().height,
        Math.max(1, view.rows),
        event.timeStamp,
      );
      // At most a screen's worth for one event: a flick is many events.
      const n = Math.min(Math.abs(lines), Math.max(1, view.rows));
      if (n === 0) return;
      const up = lines < 0;
      // Over a program that takes no mouse: the view's own history, the
      // event's lines in one message, so they scroll as one.
      if (!reports()) {
        pageKeyTrace.add("page", `wheel ${String(up ? -n : n)} lines sent`);
        send({ kind: "wheel", lines: up ? -n : n });
        return;
      }
      // A program that takes the mouse gets a wheel report per line; it
      // scrolls by its own steps, in its own redraws.
      const one = sgrMouse(up ? 64 : 65, at.x, at.y, false);
      const bytes = new Uint8Array(one.length * n);
      for (let i = 0; i < n; i += 1) bytes.set(one, i * one.length);
      send({ kind: "bytes", bytes });
    };

    input.addEventListener("keydown", onKeyDown);
    input.addEventListener("keyup", onKeyUp);
    input.addEventListener("compositionstart", onCompositionStart);
    input.addEventListener("compositionupdate", onCompositionUpdate);
    input.addEventListener("compositionend", onCompositionEnd);
    input.addEventListener("blur", onBlur);
    // The input source may have changed while the keys were elsewhere.
    input.addEventListener("focus", () => {
      void terminalKeys.layout.loadLayout(layoutMapSource());
    });
    input.addEventListener("input", onInput);
    input.addEventListener("paste", onPaste);
    grids.addEventListener("mousedown", onMouseDown);
    grids.addEventListener("mouseup", onMouseUp);
    grids.addEventListener("mousemove", onHover);
    grids.addEventListener("mouseleave", onHoverLeave);
    window.addEventListener("keydown", onModifier);
    window.addEventListener("keyup", onModifier);
    input.addEventListener("copy", (event) => {
      // The Edit menu's Copy (Cmd+C), aimed at this textarea.
      event.preventDefault();
      copySelection();
    });
    grids.addEventListener("wheel", onWheel, { passive: false });
    const focusInput = () => {
      input.focus();
    };
    host.addEventListener("click", focusInput);
    const noContextMenu = (event: Event) => event.preventDefault();
    host.addEventListener("contextmenu", noContextMenu);
    // The page's input for a drop of paths (`pageDrops/registry.ts`): shell
    // words, pasted as a terminal pastes, and the keys here.
    const offDropInput = registerDropInput(host, {
      quoting: "shell",
      insert: (text) => {
        send({ kind: "paste", text });
        input.focus();
      },
    });

    /**
     * A density that moved — another screen, or the Agent panes' zoom, CSS
     * `zoom` on their region and so part of their device pixels
     * (`model/terminalZoom.ts`): the cell measured again on the new device
     * pixels, the cells drawn again in it. Asked before every fit as well
     * as on the change, so a fit never counts cells of the old density.
     */
    const syncDensity = () => {
      if (!painter.syncDevicePixelRatio()) return;
      schedule({
        ...emptyChanges(),
        grids: new Set(view.state.grids.keys()),
        layout: true,
        cursor: true,
      });
    };
    let stopDensity = () => {};
    const watchDensity = () => {
      const query = matchMedia(
        `(resolution: ${String(window.devicePixelRatio || 1)}dppx)`,
      );
      const changed = () => {
        if (disposed) return;
        syncDensity();
        refit();
        watchDensity();
      };
      query.addEventListener("change", changed, { once: true });
      stopDensity = () => {
        query.removeEventListener("change", changed);
      };
    };

    const refit = () => {
      if (live.current.hidden) return;
      syncDensity();
      gridFit.fit();
    };
    const observer = new ResizeObserver(refit);
    observer.observe(host);
    watchDensity();

    controllerRef.current = {
      retry() {
        void attach();
      },
      visible(on) {
        send({ kind: "visible", visible: on });
        if (!on) {
          // Off screen it holds no pixels (`GridPainter.release`).
          painter.release();
          inkCanvas.width = 0;
          inkCanvas.height = 0;
          return;
        }
        // Painted whole in the frame that shows it, from the view this page
        // kept; what changed while it was hidden comes after, from the pty
        // host.
        pendingChanges.push({
          ...emptyChanges(),
          grids: new Set(view.state.grids.keys()),
          layout: true,
          cursor: true,
        });
        paint();
        refit();
        inputShown();
      },
      colors(c) {
        view.selection = c.selection;
        view.state.defaults.foreground = c.foreground;
        view.state.defaults.background = c.background;
        view.state.defaults.special = c.foreground;
        send({
          kind: "colors",
          foreground: c.foreground,
          background: c.background,
          ...(c.palette ? { palette: c.palette } : {}),
        });
      },
      font(spec) {
        // An edited setting or a zoom: the cells again at the new size.
        if (!painter.setFont(spec)) return;
        schedule({
          ...emptyChanges(),
          grids: new Set(view.state.grids.keys()),
          layout: true,
          cursor: true,
        });
        refit();
      },
      focus() {
        input.focus();
      },
    };

    void attach();
    inputShown();
    // "Restart Terminals", from here or anywhere: a surface without a
    // view attaches again (one with a view was told its host ended).
    // With a key, only that surface: its machine connected after its attach
    // failed — a Tailscale sign-in finished — so its failure is out of date.
    const offRevived = boundClient.onRevived((only) => {
      if (!revivesSurface(only, surfaceKey)) return;
      if (!disposed && receipt === undefined) void attach();
    });

    return () => {
      disposed = true;
      // Scrolled back: where, for the region made again (its Workspace's
      // pages discarded, `main/shell/livePages.ts`).
      keepView(
        `terminal:${surfaceKey}`,
        backTo ?? (viewBack > 0 ? viewTop : undefined),
      );
      setStatusHint(`terminal:${surfaceKey}`, undefined);
      offRevived();
      offScrollMode();
      serial += 1;
      observer.disconnect();
      stopDensity();
      if (noticeTimer !== undefined) clearTimeout(noticeTimer);
      host.removeEventListener("click", focusInput);
      window.removeEventListener("keydown", onModifier);
      window.removeEventListener("keyup", onModifier);
      window.removeEventListener("mousemove", onLeftMove);
      window.removeEventListener("mouseup", onLeftUp);
      host.removeEventListener("contextmenu", noContextMenu);
      offDropInput();
      if (receipt !== undefined) void detach(receipt);
      receipt = undefined;
      controllerRef.current = null;
      host.replaceChildren();
      // The next mount's painter says its own.
      setDrawFailure(undefined);
    };
    // The surface key and the client are the mount's identity; the rest is
    // read through `live`.
  }, [boundClient, surfaceKey, surfaceLabel, shown]);

  // In the commit that shows it: its picture is in that frame.
  useLayoutEffect(() => {
    controllerRef.current?.visible(!hidden);
  }, [hidden]);

  useEffect(() => {
    controllerRef.current?.colors(colors);
  }, [colors]);

  const fontFamily = appearance?.terminalFontFamily;
  const fontSize = appearance?.terminalFontSize;
  const lineHeight = appearance?.terminalLineHeight;
  const thicken = appearance?.terminalFontThicken;
  const cellFont = useMemo(
    () =>
      terminalCellFont({
        terminalFontFamily: fontFamily,
        terminalFontSize: fontSize,
        terminalLineHeight: lineHeight,
        terminalFontThicken: thicken,
      }),
    [fontFamily, fontSize, lineHeight, thicken],
  );
  useEffect(() => {
    controllerRef.current?.font(cellFont);
  }, [cellFont]);

  return (
    <div
      className="terminal-surface-shell control-terminal-shell"
      data-connection={connection}
      style={
        {
          ...terminalSurfaceStyle(palette, appearance?.terminalMargin),
          ...controlZStyle(),
          ...(palette
            ? {
                "--terminal-foreground": palette.foreground,
                // A bell is said in the theme's red (ANSI 1).
                "--terminal-ansi-red": palette.ansi[1],
                "--terminal-selection": palette.selectionBackground,
                color: palette.foreground,
              }
            : {}),
        } as React.CSSProperties
      }
    >
      {!hideTitle && (
        <h1 id={`${surfaceKey}-terminal-title`} className="mac-sr-only">
          {surfaceLabel}
        </h1>
      )}
      <div
        ref={hostRef}
        className="terminal-surface control-terminal"
        role="application"
        aria-label={`${surfaceLabel} のターミナル`}
      />
      {connection === "connecting" && <Waiting label="接続中…" late={first} />}
      {connection === "connected" && drawFailure !== undefined && (
        <Failure
          summary="ターミナルを描画できません。"
          detail="キー入力はプログラムに届きますが、表示内容は描画されません。"
          technical={drawFailure}
        />
      )}
      {connection === "disconnected" && stopped && (
        <Failure
          summary="DevHub のターミナルが停止しました。"
          detail="ターミナルを動かすプロセスが続けて何度か終了したため、再起動していません。プログラムは tmux で動き続けています: ターミナルを再起動すると再接続します。"
          {...(error === undefined ? {} : { technical: error })}
          actions={{
            primary: {
              label: "ターミナルを再起動",
              run: () => {
                void boundClient.restart();
                controllerRef.current?.focus();
              },
            },
          }}
        />
      )}
      {connection === "disconnected" && !stopped && (
        <Failure
          summary="ターミナルが接続されていません。"
          {...(error === undefined ? {} : { detail: error })}
          actions={{
            primary: {
              label: "再試行",
              run: () => {
                controllerRef.current?.retry();
                // The keys leave the button now, not once the view is there.
                controllerRef.current?.focus();
              },
            },
          }}
        />
      )}
    </div>
  );
}
