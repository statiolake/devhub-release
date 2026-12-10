/**
 * The title bar DevHub draws for itself.
 *
 * macOS will draw a window a title bar, and it draws it in the system's
 * colour. DevHub's chrome is the Workbench's colour theme — the Sidebar is
 * `--chrome`, and so is everything around it — so a system bar is a band of
 * somebody else's grey sitting on top of a window that is not that grey, in
 * both appearances and under every theme. There is no setting that fixes
 * that; the colour is not DevHub's to choose.
 *
 * So the window is a `hiddenInset` one — a transparent native bar with the
 * traffic lights inset and no title text of its own — and this is the bar. It
 * is the same surface as the Sidebar and continues into it with no seam: one
 * chrome, from the top of the window down the leading edge, and a hairline
 * only where that chrome meets the content area. See `shellWindowOptions`,
 * which is where the argument for the window's shape is written.
 *
 * **Double-clicking it zooms the window, and there is no code here for that.**
 * A `-webkit-app-region: drag` area is not a CSS hit-test: Electron hands its
 * rectangles to macOS, which takes the mouse before the page sees it and
 * performs whatever "Double-click a window's title bar to" is set to — zoom,
 * by default. It is the same thing that makes double-clicking the Sidebar zoom
 * the window in the other chrome. A `maximize`/`unmaximize` over IPC would be
 * a second answer racing the first, and it would ignore the person's setting.
 *
 * What it carries is what a macOS bar carries. The lights are the window's
 * own, still drawn by the system into the room this bar reserves for them;
 * the name is the one main composed (`shellTitle.ts`), read rather than
 * recomposed, so the bar and Mission Control cannot say different things
 * about the same window; and the whole band is the window's handle, with
 * everything that does something opting out of the drag region.
 *
 * The one control is the Sidebar's, and it is here rather than in the Sidebar
 * for the reason Finder's is: it has to be reachable when the Sidebar is a
 * rail, and a rail that had to be wide enough for a button would be a rail
 * sized by its chrome again. It dispatches the same `toggle_sidebar` the chord
 * does, so there is one path from either.
 *
 * Beside it are Back and Forward, for the same reason they are beside the
 * sidebar button in Finder: they are about the window — which place it is
 * showing — and not about anything inside one place. **They always walk the
 * app's history** (`model/navigationHistory.ts`), never an editor's. The bar
 * is the shell's chrome, above every surface at once, so an arrow here whose
 * meaning changed with which pane last had the keyboard would be a button you
 * could not predict by looking at it; the editor's own Back and Forward are
 * VS Code's, on VS Code's keys and the mouse's side buttons over the editor.
 * Each is disabled when there is nowhere it would go, which the model answers
 * with the same rule the move itself obeys, skipped places and all.
 *
 * At the trailing end is the right area's button, the Sidebar's mirrored:
 * it shows and hides the area beside a full Agent — its Workspace's
 * terminal and browser (`model/sideArea.ts`) — and dispatches what
 * `Cmd+Q V` does. It is there whatever is selected, so the bar does not
 * reflow; it is disabled where there is no area to show (the workbench, a
 * split, the Orchestrator row, whose right half is the orchestrator's
 * conversation), and says so in its tooltip.
 *
 * Left of it is Keep awake: while pressed, the Mac does not idle into sleep,
 * so Agents left running keep running (`main/shell/keepAwake.ts`). It is about
 * the machine, not about any place in the window, so it is always enabled.
 * It starts off at every launch.
 *
 * Left of that is the bell: the notification history, the toasts this run
 * (`model/notificationHistory.ts`), put up by main as `Cmd+Q M` does. While
 * some hid before they were seen it is lit as Keep awake is when on,
 * with how many beside it — the count main keeps, read from the snapshot,
 * so the bell and the list cannot disagree. The history is a popover that
 * points at the bell whichever way it was opened, so the bar says where the
 * bell is whenever that moves (`onBellArea`): this page is the window's own
 * document, laid from the window's corner, so its box is in window
 * coordinates already. A bell with no box — the bar not drawn, in a window
 * made without it — is no bell.
 */

import { displayKeys } from "../../../model/keyNotation";
import { NOTIFICATION_HISTORY } from "../../../model/notificationHistory";
import type { PopoverAnchorWire } from "../../../ipc/contract";
import { useLayoutEffect, useRef, useState } from "react";
import { useShellPage } from "../../ShellPageContext";
import type { AppIntent } from "../../../ipc/appShell";
import { TITLE_SEPARATOR } from "../../../ipc/windowTitles";

export interface TitleBarProps {
  /** Whether the Sidebar is a rail right now — what the button reports. */
  readonly sidebarCollapsed: boolean;
  /** Whether Back would go anywhere. */
  readonly canGoBack: boolean;
  /** Whether Forward would go anywhere. */
  readonly canGoForward: boolean;
  /** Whether the right area is shown — what its button reports. */
  readonly sideShown: boolean;
  /** Whether a full Agent is selected, beside which the right area is drawn. */
  readonly sideAvailable: boolean;
  /** Whether the Keep awake switch is on — what its button reports. */
  readonly keepAwake: boolean;
  /** Notifications in the history not seen yet: the bell's count. */
  readonly unreadNotifications: number;
  readonly onDispatch: (intent: AppIntent) => void;
  /** Where the bell is now, or `null` once there is none to point at. */
  readonly onBellArea: (area: PopoverAnchorWire | null) => void;
}

/**
 * The sidebar mark: a pane with a narrower one held off its leading edge.
 *
 * `sidebar-glyph` is the shared convention — a 16-unit box with the drawing in
 * the 12 units from 2 to 14, stroked in `currentcolor` at one weight — so the
 * bar's one mark is drawn on the same grid as every mark below it. The shape
 * is here rather than in `sidebar/icons.tsx` because it is not a Sidebar mark:
 * it belongs to the bar, and the bar is not the Sidebar.
 */
function SidebarMark() {
  return (
    <svg
      className="sidebar-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M6.5 3v10" />
    </svg>
  );
}

/** The right area's mark: the sidebar mark, mirrored. */
function SideAreaMark() {
  return (
    <svg
      className="sidebar-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M9.5 3v10" />
    </svg>
  );
}

/**
 * Keep awake's mark: a cup, steaming — DevHub's caffeine, on the same grid as
 * the sidebar mark.
 */
function KeepAwakeMark() {
  return (
    <svg
      className="sidebar-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 7h8v3.5a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z" />
      <path d="M11 8h1a1.5 1.5 0 0 1 0 3h-1.2" />
      <path d="M5.5 2.5v2M8.5 2.5v2" />
    </svg>
  );
}

/** The notification history's mark: a bell, on the same grid. */
function BellMark() {
  return (
    <svg
      className="sidebar-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1H3Z" />
      <path d="M6.5 13.5a1.5 1.5 0 0 0 3 0" />
    </svg>
  );
}

/** What the bell's tooltip and name say, with how many are unseen. */
export function notificationsTitle(unread: number): string {
  const head = displayKeys(`${NOTIFICATION_HISTORY} (Cmd+Q M)`);
  if (unread === 0) return head;
  return `${head}: 未読 ${String(unread)} 件`;
}

/** Back and Forward: a chevron, on the same grid as the sidebar mark. */
function ChevronMark({
  direction,
}: {
  readonly direction: "back" | "forward";
}) {
  return (
    <svg
      className="sidebar-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={
          direction === "back"
            ? "M10 3.5 5.5 8l4.5 4.5"
            : "M6 3.5 10.5 8 6 12.5"
        }
      />
    </svg>
  );
}

/**
 * What the arrows' tooltips name. `Cmd+[` and `Cmd+]` are main's
 * (`main/shell/historyKeys.ts`), answered over DevHub's own pages; over an
 * editor those keys are VS Code's, and so is its Back and Forward.
 */
export const BACK_TITLE = displayKeys("戻る (Cmd+[)");
export const FORWARD_TITLE = displayKeys("進む (Cmd+])");

/**
 * The window's name, in the room the controls leave. Cut with an ellipsis when
 * it does not fit, and then the whole of it is the element's `title` (a
 * tooltip) — the text itself stays whole in the page for a screen reader.
 */
function TitleName({ text }: { readonly text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  // What identifies the window — the Workspace and DevHub, the last two
  // segments — is never the part that is cut; the element before it is.
  const { head, tail } = splitTitle(text);
  useLayoutEffect(() => {
    const element = headRef.current ?? ref.current;
    if (element === null) return;
    const measure = () => {
      setCut(element.scrollWidth > element.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (ref.current !== null) observer.observe(ref.current);
    return () => {
      observer.disconnect();
    };
  }, [text]);
  return (
    <div
      ref={ref}
      className="title-bar-name"
      title={text === "" ? undefined : text}
      {...(cut ? { "data-cut": "" } : {})}
    >
      {head === "" ? null : (
        <span ref={headRef} className="title-bar-name-head">
          {head}
        </span>
      )}
      <span className="title-bar-name-tail">{tail}</span>
    </div>
  );
}

/**
 * `{element} — {workspace} — DevHub` as the part that gives way and the part
 * that stays (`shellWindowTitle`): the last two segments are the tail, so an
 * element with a ` — ` of its own is still all head.
 */
export function splitTitle(text: string): {
  readonly head: string;
  readonly tail: string;
} {
  const parts = text.split(TITLE_SEPARATOR);
  if (parts.length < 3) return { head: "", tail: text };
  return {
    head: parts.slice(0, -2).join(TITLE_SEPARATOR),
    tail: `${TITLE_SEPARATOR}${parts.slice(-2).join(TITLE_SEPARATOR)}`,
  };
}

export function TitleBar({
  sidebarCollapsed,
  canGoBack,
  canGoForward,
  sideShown,
  sideAvailable,
  keepAwake,
  unreadNotifications,
  onDispatch,
  onBellArea,
}: TitleBarProps) {
  const { windowTitle } = useShellPage();
  const bellRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const bell = bellRef.current;
    if (bell === null) return;
    let said: string | undefined;
    const measure = () => {
      const box = bell.getBoundingClientRect();
      const area =
        box.width > 0 && box.height > 0
          ? {
              x: Math.round(box.left),
              y: Math.round(box.top),
              width: Math.round(box.width),
              height: Math.round(box.height),
            }
          : null;
      const wire = JSON.stringify(area);
      if (wire === said) return;
      said = wire;
      onBellArea(area);
    };
    measure();
    // The bell moves without changing size when what is beside it does
    // (Keep awake's label, the window's width), so its row and the window
    // are watched as well as the bell itself.
    window.addEventListener("resize", measure);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(bell);
    if (bell.parentElement !== null) observer?.observe(bell.parentElement);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
      onBellArea(null);
    };
  }, [onBellArea]);

  return (
    // A `header`, not a `div`: it is the window's banner, and it is the only
    // thing in this page that is.
    <header className="title-bar">
      <div className="title-bar-leading">
        <button
          type="button"
          className="title-bar-button"
          aria-label="サイドバーの表示切替"
          aria-pressed={!sidebarCollapsed}
          title={displayKeys("サイドバーの表示切替 (Cmd+Q B)")}
          onClick={() => {
            onDispatch({ type: "toggle_sidebar" });
          }}
        >
          <SidebarMark />
        </button>
        <button
          type="button"
          className="title-bar-button"
          aria-label="戻る"
          title={BACK_TITLE}
          disabled={!canGoBack}
          onClick={() => {
            onDispatch({ type: "navigate_history", direction: "back" });
          }}
        >
          <ChevronMark direction="back" />
        </button>
        <button
          type="button"
          className="title-bar-button"
          aria-label="進む"
          title={FORWARD_TITLE}
          disabled={!canGoForward}
          onClick={() => {
            onDispatch({ type: "navigate_history", direction: "forward" });
          }}
        >
          <ChevronMark direction="forward" />
        </button>
      </div>
      {/*
        In the room between the two ends, cut with an ellipsis there: a long
        title (an Agent's running command) never reaches a control or the
        lights. Inert to the pointer, so the band under it stays a drag handle,
        until it is cut and its full text is a tooltip.
      */}
      <TitleName text={windowTitle} />
      <div className="title-bar-trailing">
        <button
          ref={bellRef}
          type="button"
          className="title-bar-button title-bar-notifications"
          aria-label={notificationsTitle(unreadNotifications)}
          title={notificationsTitle(unreadNotifications)}
          {...(unreadNotifications > 0 ? { "data-unread": "" } : {})}
          onClick={() => {
            onDispatch({ type: "open_notification_history" });
          }}
        >
          <BellMark />
          {unreadNotifications > 0 ? (
            <span className="title-bar-notifications-count">
              {unreadNotifications > 99 ? "99+" : String(unreadNotifications)}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          className="title-bar-button title-bar-keep-awake"
          aria-label="Awake"
          aria-pressed={keepAwake}
          title={
            keepAwake
              ? "Awake ON: この Mac はアイドル時にスリープしない"
              : "Awake OFF: この Mac はアイドル時にスリープすることがある"
          }
          onClick={() => {
            onDispatch({ type: "keep_awake", on: !keepAwake });
          }}
        >
          <KeepAwakeMark />
          {/* Both wordings sit in one cell, the one not shown hidden, so
              the label is as wide as the longer of them and no wider, and
              toggling does not move the bar. */}
          <span className="title-bar-keep-awake-label">
            <span aria-hidden={keepAwake ? undefined : true} data-off="">
              Awake OFF
            </span>
            <span aria-hidden={keepAwake ? true : undefined}>Awake ON</span>
          </span>
        </button>
        <button
          type="button"
          className="title-bar-button"
          aria-label="右エリアの表示切替"
          aria-pressed={sideAvailable && sideShown}
          disabled={!sideAvailable}
          title={
            sideAvailable
              ? displayKeys(
                  "右エリアの表示切替: ターミナルとブラウザ (Cmd+Q V)",
                )
              : "右エリアはエージェントの横で表示を切り替える。ワークスペース自体のビューでは常にページを表示"
          }
          onClick={() => {
            onDispatch({ type: "side_area_shown", shown: !sideShown });
          }}
        >
          <SideAreaMark />
        </button>
      </div>
    </header>
  );
}
