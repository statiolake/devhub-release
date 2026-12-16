/**
 * The status bar on the phone (`docs/web-ui.md`, "The status sheet"): the
 * items the pane on screen registered (`shell/statusBar/registry.ts`) —
 * the same items the window's bar draws, from the same pages — stacked in
 * a sheet from the bottom edge, each usable there: a set of choices, a
 * switch, a command, a card. A swipe up from the pane's foot opens it, as
 * does its handle there; the scrim, Escape or the handle again closes it.
 *
 * The bar's tooltip is a pointer's; a finger has none, so each row says it
 * under the item.
 */

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ordered } from "../shell/statusBar/StatusBar";
import {
  statusItems,
  watchStatus,
  type StatusItem,
} from "../shell/statusBar/registry";

/** How far up a finger moves from the foot before it is a swipe. */
const SWIPE_PX = 32;
/** How near the bottom edge a swipe starts. */
const EDGE_PX = 24;

export function StatusSheet({ page }: { readonly page: string }) {
  const items = useSyncExternalStore(watchStatus, () => statusItems(page));
  const [open, setOpen] = useState(false);
  // A swipe up from the bottom edge, anywhere along it.
  useEffect(() => {
    let from: { readonly id: number; readonly y: number } | undefined;
    const down = (event: PointerEvent) => {
      if (window.innerHeight - event.clientY <= EDGE_PX)
        from = { id: event.pointerId, y: event.clientY };
    };
    const move = (event: PointerEvent) => {
      if (from?.id !== event.pointerId) return;
      if (from.y - event.clientY >= SWIPE_PX) {
        from = undefined;
        setOpen(true);
      }
    };
    const up = () => {
      from = undefined;
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);
  const { left, right } = ordered(items);
  const rows = [...left, ...right];
  return (
    <>
      <Handle open={() => setOpen(true)} count={rows.length} />
      {open ? (
        <div
          className="web-sheet-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false);
          }}
        >
          <div
            className="web-sheet web-status-sheet"
            role="dialog"
            aria-label="ステータス"
          >
            {rows.length === 0 ? (
              <p className="web-status-empty">このペーンの項目はありません。</p>
            ) : (
              rows.map((item) => <SheetItem key={item.id} item={item} />)
            )}
            <button
              type="button"
              className="web-menu-cancel"
              onClick={() => setOpen(false)}
            >
              閉じる
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** The sheet's handle at the pane's foot: a press or a swipe up opens it. */
function Handle({
  open,
  count,
}: {
  readonly open: () => void;
  readonly count: number;
}) {
  const start = useRef<number | undefined>(undefined);
  return (
    <button
      type="button"
      className="web-status-handle"
      aria-label={`ステータス（${String(count)} 項目）`}
      aria-haspopup="dialog"
      onClick={open}
      onPointerDown={(event: ReactPointerEvent) => {
        start.current = event.clientY;
      }}
      onPointerMove={(event: ReactPointerEvent) => {
        if (
          start.current !== undefined &&
          start.current - event.clientY >= SWIPE_PX
        ) {
          start.current = undefined;
          open();
        }
      }}
    >
      <span className="web-status-grip" aria-hidden="true" />
    </button>
  );
}

/** One item as a row: its control, then what it is. */
function SheetItem({ item }: { readonly item: StatusItem }) {
  const [carded, setCarded] = useState(false);
  const icon =
    item.icon === undefined ? null : (
      <span className="web-status-icon" aria-hidden="true">
        {item.icon}
      </span>
    );
  const words = (
    <>
      {icon}
      {item.text === undefined ? null : <span>{item.text}</span>}
      {item.count === undefined ? null : (
        <span className="web-status-count">{String(item.count)}</span>
      )}
    </>
  );
  const control = (() => {
    if (item.choices !== undefined) {
      const { options, chosen, choose } = item.choices;
      return (
        <div className="web-status-set">
          {icon}
          <span
            className="mac-segmented web-status-choices"
            role="radiogroup"
            aria-label={item.tooltip}
          >
            {options.map((option) => (
              <button
                key={option.id}
                type="button"
                className="mac-button"
                role="radio"
                aria-checked={option.id === chosen}
                data-choice={option.id}
                onClick={() => {
                  if (option.id !== chosen) choose(option.id);
                }}
              >
                {option.label}
              </button>
            ))}
          </span>
        </div>
      );
    }
    if (item.on !== undefined)
      return (
        <button
          type="button"
          className="web-menu-item web-status-row"
          role="switch"
          aria-checked={item.on}
          onClick={() => item.press?.()}
        >
          {words}
          <span className="web-status-state">{item.on ? "オン" : "オフ"}</span>
        </button>
      );
    if (item.card !== undefined)
      return (
        <button
          type="button"
          className="web-menu-item web-status-row"
          aria-expanded={carded}
          onClick={() => setCarded((now) => !now)}
        >
          {words}
        </button>
      );
    if (item.press !== undefined)
      return (
        <button
          type="button"
          className="web-menu-item web-status-row"
          onClick={() => item.press?.()}
        >
          {words}
        </button>
      );
    return <div className="web-status-row">{words}</div>;
  })();
  return (
    <div className="web-status-item" data-item={item.id} data-tone={item.tone}>
      {control}
      <p className="web-status-tooltip">{item.tooltip}</p>
      {carded && item.card !== undefined ? (
        <div className="web-status-card">{item.card}</div>
      ) : null}
    </div>
  );
}
