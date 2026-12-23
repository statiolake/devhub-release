/**
 * The tab strip (`docs/design-language.md`, "Tab strip and tab"): the one
 * strip for everything that has tabs: a Workspace's layout tree
 * (`shell/pane/PaneApp.tsx`), whose tabs the Editor's are. To the pointer as VS Code's: a press goes to
 * the tab, the middle button or the close button (shown on the current
 * tab and under the pointer; a dot in its place when the tab holds
 * something modified) closes it, a drag along the strip moves it (a line
 * where it would go), and a double-click on the strip's empty part makes a
 * new tab. None of it takes the focus from what the tabs show.
 *
 * What each gesture does is its owner's: the strip only says which tab.
 */

import { GIT_STATE_WORDS, type GitFileState } from "../../../model/gitChanges";
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useGlide } from "../../glide";
import { CutLead, CutName } from "../shell/CutName";
import { StatusMark, type SaidStatus } from "../StatusMark";
import { useLingering } from "../../motion";
import "./tabStrip.css";
import { DRAG_THRESHOLD } from "../../../model/hand";

export interface StripTab {
  /** Its identity across renders. */
  readonly key: string;
  readonly icon: ReactNode;
  readonly label: string;
  /**
   * How much of the label's start says no more than its neighbours': it
   * gives way first where there is no room (`model/tabNames.ts`).
   */
  readonly lead?: number;
  /** Its label is a file's name, or path (`CutName`). */
  readonly file?: boolean;
  /** Said dim after the label (a folder, a count), each with its own words for a reader. */
  readonly details?: readonly {
    readonly text: string;
    readonly label?: string;
  }[];
  readonly current: boolean;
  /** Something in it is not saved: a dot where its close button is. */
  readonly modified?: boolean;
  /** How git has its file: its name's colour, and a word in its tooltip. */
  readonly git?: GitFileState;
  /** Its tooltip. */
  readonly title: string;
  /** Its close button's words; without them the tab has no close button. */
  readonly close?: {
    readonly label: string;
    readonly title: string;
  };
  /**
   * Its lock mark's words, where the close button would be: the tab's
   * panes are fixed and it is never closed.
   */
  readonly locked?: string;
  /**
   * Its terminals take what is typed in any one of them: its mark, and
   * the sentence the mark says. Drawn before the tab's close or lock.
   */
  readonly broadcast?: { readonly label: string; readonly glyph: ReactNode };
  /**
   * What an Agent in it is doing, where that is to be seen (it works, it
   * asks, it failed, it finished unseen): the Sidebar's mark for it
   * (`StatusMark`) in the icon's place, so a state never changes what
   * the tab measures. `word` is the state's, as its row says it; `whose`
   * is the Agent's name, said with it.
   */
  readonly state?: SaidStatus & { readonly whose: string };
  /**
   * An Agent is acting on it: a line in the Agent's colour (`colour`, a
   * colour token's value) along its foot, with these words.
   */
  readonly touched?: { readonly label: string; readonly colour: string };
}

/**
 * Which tabs stay when `dropped` of them leave for want of room: the ones
 * furthest from the current tab leave first (of two as far, the later), and
 * the current one never does.
 */
export function kept(
  count: number,
  current: number,
  dropped: number,
): ReadonlySet<number> {
  const leaving = Array.from({ length: count }, (_, index) => index)
    .filter((index) => index !== current)
    .sort((a, b) => Math.abs(b - current) - Math.abs(a - current) || b - a)
    .slice(0, dropped);
  return new Set(
    Array.from({ length: count }, (_, index) => index).filter(
      (index) => !leaving.includes(index),
    ),
  );
}

export interface TabStripProps {
  readonly tabs: readonly StripTab[];
  /** What the tabs are, for a reader (`aria-label`). */
  readonly label: string;
  readonly style?: CSSProperties;
  readonly onSelect: (index: number) => void;
  readonly onClose?: (index: number) => void;
  /** Move tab `from` to index `to`. */
  readonly onMove?: (from: number, to: number) => void;
  readonly onNew?: () => void;
  /** A right-click on a tab, where it was pressed: its menu. */
  readonly onMenu?: (
    index: number,
    at: { readonly x: number; readonly y: number },
  ) => void;
  /**
   * How many times a locked tab refused a key or a press: each new
   * count emphasises the lock marks for a moment.
   */
  readonly lockRefused?: number;
  /**
   * Where a pane being dragged would land on the strip: the tab of that
   * index (the whole tab shows the drop mark), or the strip's end (a tab
   * of its own).
   */
  readonly paneDrop?: number | "end" | undefined;
  /**
   * A tab dragged out of the strip (below it): where the pointer is, each
   * move; undefined when it is back on the strip, which is the reorder's.
   */
  readonly onDragOut?: (
    from: number,
    at: { readonly x: number; readonly y: number } | undefined,
  ) => void;
  /** It was let go out of the strip. */
  readonly onDropOut?: (from: number) => void;
  /** The count of the tabs that left for want of room was pressed: the picker on the tabs. */
  readonly onOverflow?: () => void;
}

/** Where a tab being dragged would go: before tab `slot` (the tab count: after the last). */
interface TabDrag {
  readonly from: number;
  readonly slot: number;
}

/** A press on the strip that leaves the focus where it is. */
const keepFocus = (event: MouseEvent) => {
  event.preventDefault();
};

function LockGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="m4.5 4.5 7 7m0-7-7 7"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function TabStrip({
  tabs,
  label,
  style,
  onSelect,
  onClose,
  onMove,
  onNew,
  onMenu,
  lockRefused,
  paneDrop,
  onDragOut,
  onDropOut,
  onOverflow,
}: TabStripProps) {
  const [drag, setDrag] = useState<TabDrag | undefined>(undefined);
  const dragged = useRef(false);
  // A tab that closes fades in its place and then the ones after it glide
  // over it; one that opens arrives in its place. A strip that is as long
  // as before lost no tab: one whose key changed is the same tab.
  const strip = useRef<HTMLDivElement>(null);
  const count = useRef(tabs.length);
  const closed = tabs.length < count.current;
  count.current = tabs.length;
  const drawn = useLingering(tabs, (tab) => tab.key, closed);
  // The new-tab button closes up with the tabs once one has left. For a tab
  // that opens it steps aside at once: the arrival waits for what glides out
  // of its place.
  const drawnBefore = useRef(drawn.length);
  const closesUp = drawn.length < drawnBefore.current;
  drawnBefore.current = drawn.length;
  useGlide(
    strip,
    closesUp
      ? ".devhub-tab:not([data-leaving]), .devhub-tabs-new"
      : ".devhub-tab:not([data-leaving])",
    (one) => one.dataset["tab"] ?? "+",
    drawn.map((one) => one.item.key).join("\u0000"),
    { arrival: "scale" },
  );
  // Overflow: once the tabs are as narrow as they go, the ones furthest
  // from the current leave into a count at the strip's end, one more each
  // time the row still does not fit; measured again when the tabs or the
  // strip's width change.
  const [dropped, setDropped] = useState(0);
  const [width, setWidth] = useState(0);
  const current = tabs.findIndex((tab) => tab.current);
  const measured = `${String(width)}:${String(current)}:${tabs.map((tab) => tab.key).join("|")}`;
  const lastMeasured = useRef(measured);
  if (lastMeasured.current !== measured) {
    lastMeasured.current = measured;
    if (dropped !== 0) setDropped(0);
  }
  useLayoutEffect(() => {
    const own = strip.current;
    if (own === null) return undefined;
    setWidth(own.clientWidth);
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      setWidth(own.clientWidth);
    });
    observer.observe(own);
    return () => {
      observer.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    const own = strip.current;
    if (own === null) return;
    if (own.scrollWidth > own.clientWidth && dropped < tabs.length - 1)
      setDropped(dropped + 1);
  }, [dropped, measured, tabs.length]);
  const staying = kept(tabs.length, current, dropped);
  const startDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    from: number,
  ) => {
    if (event.button !== 0 || onMove === undefined) return;
    const strip = event.currentTarget.parentElement;
    if (!strip) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let out = false;
    const outside = (e: PointerEvent) =>
      onDragOut !== undefined &&
      e.clientY > strip.getBoundingClientRect().bottom;
    const pointer = event.pointerId;
    dragged.current = false;
    let slot: number | undefined;
    const slotAt = (x: number) =>
      [...strip.querySelectorAll(".devhub-tab:not([data-leaving])")].filter(
        (tab) => {
          const r = tab.getBoundingClientRect();
          return r.left + r.width / 2 < x;
        },
      ).length;
    // On the window: a tab pulled out of the strip in one move is still
    // this drag's.
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      if (
        !dragged.current &&
        Math.abs(e.clientX - startX) < DRAG_THRESHOLD &&
        Math.abs(e.clientY - startY) < DRAG_THRESHOLD
      )
        return;
      if (!dragged.current) {
        dragged.current = true;
        strip.setPointerCapture(pointer);
      }
      if (outside(e)) {
        // Out of the strip it is no reorder: no slot is marked.
        out = true;
        slot = undefined;
        setDrag({ from, slot: from });
        onDragOut?.(from, { x: e.clientX, y: e.clientY });
        return;
      }
      if (out) {
        out = false;
        onDragOut?.(from, undefined);
      }
      const next = slotAt(e.clientX);
      if (next !== slot) {
        slot = next;
        setDrag({ from, slot: next });
      }
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", escape, true);
      if (strip.hasPointerCapture(pointer))
        strip.releasePointerCapture(pointer);
      setDrag(undefined);
    };
    // Escape gives the drag up: nothing is moved.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !dragged.current) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      stop();
      if (out) onDragOut?.(from, undefined);
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      stop();
      if (out) {
        if (e.type === "pointerup") onDropOut?.(from);
        else onDragOut?.(from, undefined);
        return;
      }
      if (dragged.current && slot !== undefined && e.type === "pointerup") {
        const to = slot > from ? slot - 1 : slot;
        if (to !== from) onMove(from, to);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", escape, true);
  };
  return (
    <div
      ref={strip}
      className="devhub-tabs"
      role="tablist"
      data-pane-drop={paneDrop === "end" ? "" : undefined}
      aria-label={label}
      style={style}
      onMouseDown={keepFocus}
      onDoubleClick={(event) => {
        if (event.target === event.currentTarget) onNew?.();
      }}
    >
      {drawn.map(({ item: tab, leaving }) => {
        // Its place among the tabs there are; one that is leaving has none.
        const index = leaving ? -1 : tabs.indexOf(tab);
        const drop =
          drag === undefined ||
          drag.slot === drag.from ||
          drag.slot === drag.from + 1
            ? undefined
            : drag.slot === index
              ? "before"
              : drag.slot === tabs.length && index === tabs.length - 1
                ? "after"
                : undefined;
        const close = tab.close;
        if (!leaving && !staying.has(index)) return null;
        return (
          <div
            key={tab.key}
            className="mac-hit devhub-tab"
            role="tab"
            data-tab={tab.key}
            data-leaving={leaving ? "" : undefined}
            inert={leaving}
            aria-selected={tab.current && !leaving}
            title={[
              tab.title,
              ...(tab.modified === true
                ? ["保存していない変更があります"]
                : []),
              ...(tab.git === undefined ? [] : [GIT_STATE_WORDS[tab.git]]),
            ].join("\n")}
            data-git={tab.git}
            data-modified={tab.modified === true ? "" : undefined}
            data-touched={tab.touched === undefined ? undefined : ""}
            aria-description={tab.touched?.label}
            style={
              tab.touched === undefined
                ? undefined
                : ({ "--touch": tab.touched.colour } as CSSProperties)
            }
            data-dragged={drag?.from === index ? "" : undefined}
            data-drop={drop}
            data-pane-drop={paneDrop === index ? "" : undefined}
            onPointerDown={(event) => {
              startDrag(event, index);
            }}
            onClick={() => {
              if (dragged.current) {
                dragged.current = false;
                return;
              }
              onSelect(index);
            }}
            onContextMenu={(event) => {
              if (onMenu === undefined) return;
              event.preventDefault();
              onMenu(index, { x: event.clientX, y: event.clientY });
            }}
            onAuxClick={(event) => {
              if (event.button !== 1 || close === undefined) return;
              event.preventDefault();
              onClose?.(index);
            }}
          >
            <span className="devhub-tab-icon">
              {tab.state === undefined ? (
                tab.icon
              ) : (
                <StatusMark
                  status={tab.state.status}
                  word={tab.state.word}
                  why={tab.state.whose}
                />
              )}
            </span>
            <span className="devhub-tab-label">
              {tab.lead === undefined || tab.lead === 0 ? null : (
                <CutLead text={tab.label.slice(0, tab.lead)} />
              )}
              {tab.file === true ? (
                <CutName name={tab.label.slice(tab.lead ?? 0)} />
              ) : (
                <span className="devhub-tab-tell">
                  {tab.label.slice(tab.lead ?? 0)}
                </span>
              )}
            </span>
            {(tab.details ?? []).map((detail, at) => (
              <span
                key={at}
                className="devhub-tab-detail"
                aria-label={detail.label}
              >
                {detail.text}
              </span>
            ))}
            {tab.broadcast === undefined ? null : (
              <span
                className="devhub-tab-broadcast"
                role="img"
                aria-label={tab.broadcast.label}
                title={tab.broadcast.label}
              >
                {tab.broadcast.glyph}
              </span>
            )}
            {tab.locked === undefined ? null : (
              <span
                // A new count is a new element: the motion starts over.
                key={`lock-${String(lockRefused ?? 0)}`}
                className="devhub-tab-lock"
                role="img"
                aria-label={tab.locked}
                title={tab.locked}
                data-refused={
                  lockRefused !== undefined && lockRefused > 0 ? "" : undefined
                }
              >
                <LockGlyph />
              </span>
            )}
            {close === undefined ? null : (
              <button
                type="button"
                tabIndex={-1}
                className="mac-icon-button devhub-tab-close"
                data-size="small"
                aria-label={close.label}
                title={close.title}
                onPointerDown={(event) => {
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  onClose?.(index);
                }}
              >
                <span className="devhub-tab-dot" aria-hidden="true" />
                <CloseGlyph />
              </button>
            )}
          </div>
        );
      })}
      {onNew === undefined ? null : (
        // New tab, directly after the last tab.
        <button
          type="button"
          tabIndex={-1}
          className="mac-icon-button devhub-tabs-new"
          aria-label="新しいタブ"
          title="新しいタブ"
          onClick={onNew}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M8 3.5v9M3.5 8h9"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          </svg>
        </button>
      )}
      {dropped === 0 ? null : (
        <button
          type="button"
          tabIndex={-1}
          className="mac-hit devhub-tabs-more"
          aria-label={`ほかのタブ ${String(dropped)} 件`}
          title={`ほかのタブ ${String(dropped)} 件`}
          onClick={onOverflow}
        >
          +{dropped}
        </button>
      )}
    </div>
  );
}
