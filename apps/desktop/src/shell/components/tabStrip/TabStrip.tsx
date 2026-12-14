/**
 * The tab strip (`docs/design-language.md`, "The tab strip"): the one
 * strip for everything that has tabs — the Editor's tab pages
 * (`editor/page/Chrome.tsx`) and a Workspace's terminal layout
 * (`shell/pane/PaneApp.tsx`). To the pointer as VS Code's: a press goes to
 * the tab, the middle button or the close button (shown on the current
 * tab and under the pointer; a dot in its place when the tab holds
 * something modified) closes it, a drag along the strip moves it (a line
 * where it would go), and a double-click on the strip's empty part makes a
 * new tab. None of it takes the focus from what the tabs show.
 *
 * What each gesture does is its owner's: the strip only says which tab.
 */

import {
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import "./tabStrip.css";

export interface StripTab {
  /** Its identity across renders. */
  readonly key: string;
  readonly icon: ReactNode;
  readonly label: string;
  /** Said dim after the label (a folder, a count), each with its own words for a reader. */
  readonly details?: readonly {
    readonly text: string;
    readonly label?: string;
  }[];
  readonly current: boolean;
  readonly modified?: boolean;
  /** Its tooltip. */
  readonly title: string;
  /** Its close button's words; without them the tab has no close button. */
  readonly close?: {
    readonly label: string;
    readonly title: string;
    /** Shown as its dot only, never pressed (the last tab page). */
    readonly disabled?: boolean;
  };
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
}

/** Where a tab being dragged would go: before tab `slot` (the tab count: after the last). */
interface TabDrag {
  readonly from: number;
  readonly slot: number;
}

/** How far the pointer moves with the button held before a press on a tab is a drag. */
const DRAG_THRESHOLD = 4;

/** A press on the strip that leaves the focus where it is. */
const keepFocus = (event: MouseEvent) => {
  event.preventDefault();
};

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
}: TabStripProps) {
  const [drag, setDrag] = useState<TabDrag | undefined>(undefined);
  const dragged = useRef(false);
  const startDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    from: number,
  ) => {
    if (event.button !== 0 || onMove === undefined) return;
    const strip = event.currentTarget.parentElement;
    if (!strip) return;
    const startX = event.clientX;
    const pointer = event.pointerId;
    dragged.current = false;
    let slot: number | undefined;
    const slotAt = (x: number) =>
      [...strip.querySelectorAll(".devhub-tab")].filter((tab) => {
        const r = tab.getBoundingClientRect();
        return r.left + r.width / 2 < x;
      }).length;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      if (!dragged.current && Math.abs(e.clientX - startX) < DRAG_THRESHOLD)
        return;
      if (!dragged.current) {
        dragged.current = true;
        strip.setPointerCapture(pointer);
      }
      const next = slotAt(e.clientX);
      if (next !== slot) {
        slot = next;
        setDrag({ from, slot: next });
      }
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      strip.removeEventListener("pointermove", move);
      strip.removeEventListener("pointerup", end);
      strip.removeEventListener("pointercancel", end);
      if (strip.hasPointerCapture(pointer))
        strip.releasePointerCapture(pointer);
      setDrag(undefined);
      if (dragged.current && slot !== undefined && e.type === "pointerup") {
        const to = slot > from ? slot - 1 : slot;
        if (to !== from) onMove(from, to);
      }
    };
    strip.addEventListener("pointermove", move);
    strip.addEventListener("pointerup", end);
    strip.addEventListener("pointercancel", end);
  };
  return (
    <div
      className="devhub-tabs"
      role="tablist"
      aria-label={label}
      style={style}
      onMouseDown={keepFocus}
      onDoubleClick={(event) => {
        if (event.target === event.currentTarget) onNew?.();
      }}
    >
      {tabs.map((tab, index) => {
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
        return (
          <div
            key={tab.key}
            className="devhub-tab"
            role="tab"
            aria-selected={tab.current}
            title={tab.title}
            data-modified={tab.modified === true ? "" : undefined}
            data-dragged={drag?.from === index ? "" : undefined}
            data-drop={drop}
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
            onAuxClick={(event) => {
              if (event.button !== 1 || close === undefined) return;
              event.preventDefault();
              if (close.disabled !== true) onClose?.(index);
            }}
          >
            <span className="devhub-tab-icon">{tab.icon}</span>
            <span className="devhub-tab-label">{tab.label}</span>
            {(tab.details ?? []).map((detail, at) => (
              <span
                key={at}
                className="devhub-tab-detail"
                aria-label={detail.label}
              >
                {detail.text}
              </span>
            ))}
            {close === undefined ? null : (
              <button
                type="button"
                tabIndex={-1}
                className="devhub-tab-close"
                disabled={close.disabled === true}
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
    </div>
  );
}
