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
  type RefObject,
} from "react";
import { Sheet } from "./Sheet";
import { Segmented } from "../shell/components/Segmented";
import { ordered } from "../shell/statusBar/StatusBar";
import {
  controlOf,
  isPressable,
  StatusGlyph,
  StatusWords,
} from "../shell/statusBar/StatusItemParts";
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
  const handle = useRef<HTMLButtonElement>(null);
  // A swipe up from the pane's bottom edge, anywhere along it.
  useEffect(() => {
    let from: { readonly id: number; readonly y: number } | undefined;
    const down = (event: PointerEvent) => {
      const pane = handle.current?.closest(".web-pane");
      if (
        window.innerHeight - event.clientY <= EDGE_PX &&
        (pane == null || pane.contains(event.target as Node))
      )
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
      <Handle ref={handle} open={() => setOpen(true)} count={rows.length} />
      {open ? (
        <Sheet
          label="ステータス"
          className="web-status-sheet"
          onClose={() => setOpen(false)}
        >
          {rows.length === 0 ? (
            <p className="web-status-empty">このペーンの項目はありません。</p>
          ) : (
            rows.map((item) => <SheetItem key={item.id} item={item} />)
          )}
          <button
            type="button"
            className="mac-button web-sheet-close"
            onClick={() => setOpen(false)}
          >
            閉じる
          </button>
        </Sheet>
      ) : null}
    </>
  );
}

/** The sheet's handle at the pane's foot: a press or a swipe up opens it. */
function Handle({
  ref,
  open,
  count,
}: {
  readonly ref: RefObject<HTMLButtonElement | null>;
  readonly open: () => void;
  readonly count: number;
}) {
  const start = useRef<number | undefined>(undefined);
  return (
    <button
      ref={ref}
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
  const words = <StatusWords item={item} place="web-status" />;
  const control =
    item.choices !== undefined ? (
      <div className="web-status-set">
        <StatusGlyph item={item} place="web-status" />
        <Segmented
          label={item.tooltip}
          options={item.choices.options}
          chosen={item.choices.chosen}
          onChoose={item.choices.choose}
          className="web-status-choices"
        />
      </div>
    ) : isPressable(item) ? (
      <button
        type="button"
        className="mac-list-row web-status-row"
        {...controlOf(item, carded)}
        onClick={() => {
          if (item.card === undefined) item.press?.();
          else setCarded((now) => !now);
        }}
      >
        {words}
        {item.on === undefined ? null : (
          <span className="web-status-state">{item.on ? "オン" : "オフ"}</span>
        )}
      </button>
    ) : (
      <div className="web-status-row">{words}</div>
    );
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
