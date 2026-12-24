/**
 * The window's one status bar (`docs/design-language.md`, "Status bar"):
 * on the chrome at the window's bottom, across the pane area, always
 * there at one height. It draws the items the page with the keys
 * registered (`registry.ts`) and nothing of its own.
 */

import { Segmented } from "../components/Segmented";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { LayoutRect } from "../../model/geometry";
import { leavesBy } from "../components/shell/leavesBy";
import { useDropped } from "../components/useDropped";
import { useFloatSlot } from "../window/floats";
import { Lingers, motionMs, useLingeringOne } from "../motion";
import { hintParts } from "./linkHint";
import {
  statusHint,
  statusItems,
  watchStatus,
  type StatusItem,
} from "./registry";
import {
  controlOf,
  isPressable,
  StatusGlyph,
  StatusWords,
} from "./StatusItemParts";
import { keptClear } from "../toasts/clearPlaces";
import "./statusBar.css";

/** The left items from the left edge, the right items towards the right edge. */
export function ordered(items: readonly StatusItem[]): {
  readonly left: readonly StatusItem[];
  readonly right: readonly StatusItem[];
} {
  const by = (a: StatusItem, b: StatusItem) =>
    Number(b.mode === true) - Number(a.mode === true) || a.order - b.order;
  return {
    left: items.filter((one) => one.side === "left").sort(by),
    right: items
      .filter((one) => one.side === "right")
      .sort(by)
      .reverse(),
  };
}

/**
 * Short of room an item leaves whole: the last of the left, then the first
 * of the right, alternately; the first of the left never leaves.
 */
export function fitted(
  all: ReturnType<typeof ordered>,
  dropped: number,
): ReturnType<typeof ordered> {
  let left = [...all.left];
  let right = [...all.right];
  for (let n = 0; n < dropped; n++) {
    const fromLeft = n % 2 === 0;
    if (fromLeft && left.length > 1) left = left.slice(0, -1);
    else if (right.length > 0) right = right.slice(1);
    else if (left.length > 1) left = left.slice(0, -1);
    else break;
  }
  return { left, right };
}

/** Where a card hangs (`StatusBar`): see `cardPlace` and `fittedPlace`. */
export interface CardPlace {
  readonly id: string;
  readonly edge: "left" | "right";
  /** From the bar's `edge` to the card's edge on that side. */
  readonly at: number;
  /** From the card's `edge` to its item's middle: where its tail points. */
  readonly tail: number;
}

/** What takes the keys first in a card. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * A card hangs from its item's edge on the side of the bar the item is on
 * (an item right of the bar's middle: the card's right edge on the item's
 * right edge, growing leftwards; left of it: the other way), and its tail
 * points at the item's middle. A card wider than the room on that side
 * gives way (`fittedPlace`).
 */
export function cardPlace(
  id: string,
  bar: HTMLElement,
  item: HTMLElement,
): CardPlace {
  const outer = bar.getBoundingClientRect();
  const own = item.getBoundingClientRect();
  const middle = own.left + own.width / 2;
  const right = middle > outer.left + outer.width / 2;
  return {
    id,
    edge: right ? "right" : "left",
    at: Math.max(0, right ? outer.right - own.right : own.left - outer.left),
    tail: own.width / 2,
  };
}

/**
 * The place of a card `width` wide that hangs at `place`, inside a bar
 * `bar` wide between its insets: a card with less room from its item's
 * edge to the bar's far inset than it is wide moves along the bar, towards
 * the edge it hangs from, only as far as it must to be whole inside the
 * bar. Its tail stays over its item's middle. The card is never wider than
 * the bar between its insets (`.status-bar-card`), so there is always such
 * a place.
 */
export function fittedPlace(
  place: CardPlace,
  width: number,
  bar: number,
  inset: number,
): CardPlace {
  const at = Math.max(inset, Math.min(place.at, bar - inset - width));
  return at === place.at
    ? place
    : { ...place, at, tail: place.tail + (place.at - at) };
}

export function StatusBar({
  rect,
  page,
  back,
}: {
  readonly rect: LayoutRect;
  /** The page whose items are shown: the one that has, or gets back, the keys. */
  readonly page: string | undefined;
  /** Escape: the keys go back to the pane. */
  readonly back: () => void;
}) {
  const items = useSyncExternalStore(watchStatus, () => statusItems(page));
  const hint = useSyncExternalStore(watchStatus, statusHint);
  const all = ordered(items);
  const element = useRef<HTMLDivElement>(null);
  // The bar's box, which its card hangs from: the card is a float of the
  // window's, drawn in the float layer over this box (`window/floats.ts`).
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const barRef = useCallback((own: HTMLDivElement | null) => {
    element.current = own;
    setBar(own);
    const cleared = keptClear(own);
    return () => {
      cleared?.();
      element.current = null;
      setBar(null);
    };
  }, []);
  const total = all.left.length + all.right.length;
  const measured = `${String(rect.width)}:${items.map((one) => `${one.id}=${one.text ?? ""}${String(one.count ?? "")}${one.choices?.options.map((option) => option.label).join("/") ?? ""}`).join("|")}`;
  const dropped = useDropped(
    () =>
      element.current?.querySelector(".status-bar-items:not([data-leaving])"),
    total - 1,
    measured,
  );
  const shown = fitted(all, dropped);
  // The page changed: the items it showed stay for their leaving, drawn
  // once more as they were; with motion off they are gone at once.
  const drawn = useRef({ page, shown });
  const [was, setWas] = useState<{
    readonly page: string;
    readonly shown: ReturnType<typeof ordered>;
  }>();
  if (drawn.current.page !== page) {
    const old = drawn.current;
    drawn.current = { page, shown };
    setWas(
      motionMs("--motion-fast") === 0 ||
        old.shown.left.length + old.shown.right.length === 0
        ? undefined
        : { page: old.page ?? "", shown: old.shown },
    );
  } else drawn.current = { page, shown };
  // The one card open: its item's id, the edge of the bar it hangs from
  // (its item's side of the bar's middle), how far in its edge is, and
  // where its tail points, from that same edge: the item's middle.
  const [card, setCard] = useState<CardPlace>();
  const open = items.find((one) => one.id === card?.id && one.card);
  const cardElement = useRef<HTMLDivElement>(null);
  // Where the keys were when the card opened: where they go back.
  const before = useRef<HTMLElement | undefined>(undefined);
  /**
   * The card closed. By the keys or its item (`giveBack`), the keys go
   * back where they were before it opened (or to the pane); by a press or
   * the keys going elsewhere, they stay where the person put them.
   */
  const close = (giveBack: boolean) => {
    setCard(undefined);
    if (!giveBack) return;
    const was = before.current;
    before.current = undefined;
    if (was?.isConnected === true) was.focus();
    else back();
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  const pressed = (item: StatusItem, target: HTMLElement) => {
    if (item.card === undefined) {
      item.press?.();
      return;
    }
    const own = element.current;
    if (card?.id === item.id || own === null) {
      close(true);
      return;
    }
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      cardElement.current?.contains(active) !== true
    )
      before.current = active;
    setCard(cardPlace(item.id, own, target));
  };
  const openId = open?.id;
  // The keys go into the card as it opens: to its first control, or to the
  // card itself; a page in it takes them as it is drawn.
  const drawnCard = useLingeringOne(
    open === undefined || card === undefined ? undefined : { open, card },
  );
  const slot = useFloatSlot(drawnCard === undefined ? null : bar);
  useEffect(() => {
    if (openId === undefined) return;
    const own = cardElement.current;
    if (own === null || own.contains(document.activeElement)) return;
    (own.querySelector<HTMLElement>(FOCUSABLE) ?? own).focus();
  }, [openId, slot]);
  // The card is placed again by what is drawn: by its own width, known
  // only once it is drawn (a card wider than the room on its item's side
  // gives way along the bar), and by where its item is then (the bar
  // resized, an item changed its width, what the card holds changed). The
  // place depends on neither the card's place nor its own result, so it
  // is settled in one more drawing, before anything is seen.
  useLayoutEffect(() => {
    const own = element.current;
    const drawn = cardElement.current;
    if (card === undefined || own === null || drawn === null) return;
    const item = [
      ...own.querySelectorAll<HTMLElement>(
        ".status-bar-items:not([data-leaving]) [data-item]",
      ),
    ].find((one) => one.dataset["item"] === card.id);
    if (item === undefined) return;
    const next = fittedPlace(
      cardPlace(card.id, own, item),
      drawn.offsetWidth,
      own.getBoundingClientRect().width,
      // The bar's inset is its own padding (`.status-bar`).
      Number.parseFloat(getComputedStyle(own).paddingLeft) || 0,
    );
    if (
      next.edge !== card.edge ||
      next.at !== card.at ||
      next.tail !== card.tail
    )
      setCard(next);
  }, [card, slot, open, measured, dropped]);
  // Its item gone (the page changed, the item left): the card goes too.
  const gone = card !== undefined && openId === undefined;
  useEffect(() => {
    if (!gone) return;
    setCard(undefined);
    const active = document.activeElement;
    before.current = undefined;
    if (active === null || active === document.body) back();
  }, [gone, back]);
  useEffect(() => {
    if (openId === undefined) return undefined;
    const inCard = (target: EventTarget | null) =>
      target instanceof Node && cardElement.current?.contains(target) === true;
    // A press anywhere but the card and its own item (which closes it by
    // its press) closes it.
    const away = (event: PointerEvent) => {
      if (inCard(event.target)) return;
      if (
        event.target instanceof Element &&
        element.current?.contains(event.target) === true &&
        event.target.closest<HTMLElement>("[data-item]")?.dataset["item"] ===
          openId
      )
        return;
      closeRef.current(false);
    };
    // The keys going anywhere outside the bar and its card close it: a
    // press that no pointer event of this document hears (in a browser's
    // page, in a web frame of another pane) still moves them.
    const left = (event: FocusEvent) => {
      if (
        event.target instanceof Node &&
        element.current?.contains(event.target) !== true &&
        !inCard(event.target)
      )
        closeRef.current(false);
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("focusin", left, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("focusin", left, true);
    };
  }, [openId]);
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!leavesBy(event)) return;
    if (open !== undefined) close(true);
    else back();
  };
  return (
    <div
      ref={barRef}
      className="status-bar"
      role="toolbar"
      aria-label="ステータスバー"
      data-page={page}
      style={{
        left: `${String(rect.x)}px`,
        top: `${String(rect.y)}px`,
        width: `${String(rect.width)}px`,
        height: `${String(rect.height)}px`,
      }}
      onKeyDown={keys}
      // A press leaves the keys where they are (a card's text is selected
      // and its links pressed as anywhere; a popup takes them while its
      // menu is open and gives them back once chosen).
      onMouseDown={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest(".status-bar-card, .status-bar-popup") === null
        )
          event.preventDefault();
      }}
    >
      {drawnCard === undefined || slot === null
        ? null
        : createPortal(
            <div
              ref={cardElement}
              className="status-bar-card"
              role="dialog"
              aria-label={drawnCard.item.open.tooltip}
              tabIndex={-1}
              data-leaving={drawnCard.leaving ? "" : undefined}
              inert={drawnCard.leaving}
              data-edge={drawnCard.item.card.edge}
              style={
                {
                  [drawnCard.item.card.edge]:
                    `${String(drawnCard.item.card.at)}px`,
                  "--status-card-tail": `${String(drawnCard.item.card.tail)}px`,
                } as CSSProperties
              }
              // Escape is the card's before anything in it hears it, a page's
              // keys included: it closes the card, and the keys go back.
              onKeyDownCapture={(event) => {
                if (leavesBy(event)) close(true);
              }}
            >
              {drawnCard.item.open.card}
            </div>,
            slot,
          )}
      {was === undefined ? null : (
        <div
          className="status-bar-items"
          key={`was:${was.page}`}
          data-leaving=""
          inert
          aria-hidden="true"
          onAnimationEnd={() => {
            setWas(undefined);
          }}
        >
          {was.shown.left.map((one) => (
            <Item key={one.id} item={one} pressed={pressed} open={false} />
          ))}
          <span className="status-bar-spacer" />
          {was.shown.right.map((one) => (
            <Item key={one.id} item={one} pressed={pressed} open={false} />
          ))}
        </div>
      )}
      <div className="status-bar-items" key={page ?? ""}>
        {shown.left.map((one) => (
          <Item
            key={one.id}
            item={one}
            pressed={pressed}
            open={open?.id === one.id}
          />
        ))}
        <span className="status-bar-spacer">
          <Lingers>{hint === undefined ? null : <Hint to={hint} />}</Lingers>
        </span>
        {shown.right.map((one) => (
          <Item
            key={one.id}
            item={one}
            pressed={pressed}
            open={open?.id === one.id}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Where the link under the pointer leads, in the room between the two
 * sides: no item moves for it. Short of room it is cut in its middle, so
 * the scheme and host and the destination's end stay read. It is for the
 * eye: a screen reader reads the link itself.
 */
function Hint({ to }: { readonly to: string }) {
  const { lead, middle, tail } = hintParts(to);
  return (
    <span className="status-bar-hint" aria-hidden="true" data-destination={to}>
      <span className="status-bar-hint-lead">{lead}</span>
      <span className="status-bar-hint-middle">{middle}</span>
      <span className="status-bar-hint-tail">{tail}</span>
    </span>
  );
}

/** Where the keys were when a popup of the bar was pressed: given back once chosen. */
const popupKeys: { current: HTMLElement | undefined } = { current: undefined };

function Item({
  item,
  pressed,
  open,
}: {
  readonly item: StatusItem;
  readonly pressed: (item: StatusItem, target: HTMLElement) => void;
  readonly open: boolean;
}) {
  if (item.choices?.popup === true) {
    const { options, chosen, choose } = item.choices;
    return (
      <label
        className="status-bar-item status-bar-popup"
        title={item.tooltip}
        data-item={item.id}
      >
        {item.text === undefined ? null : <span>{item.text}</span>}
        <select
          className="mac-popup"
          tabIndex={-1}
          aria-label={item.tooltip}
          value={chosen}
          onMouseDown={() => {
            popupKeys.current =
              document.activeElement instanceof HTMLElement
                ? document.activeElement
                : undefined;
          }}
          onChange={(event) => {
            const value = event.currentTarget.value;
            event.currentTarget.blur();
            popupKeys.current?.focus();
            popupKeys.current = undefined;
            if (value !== chosen) choose(value);
          }}
        >
          {options.map((option) => (
            <option
              key={option.id}
              value={option.id}
              title={option.tooltip}
              data-choice={option.id}
            >
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (item.choices !== undefined) {
    const set = (
      <Segmented
        label={item.tooltip}
        options={item.choices.options}
        chosen={item.choices.chosen}
        onChoose={item.choices.choose}
        within="bar"
        className="status-bar-item status-bar-choices"
        item={item.id}
      />
    );
    if (item.icon === undefined) return set;
    // Named by its glyph where a page shows more than one set.
    return (
      <span className="status-bar-item status-bar-set">
        <StatusGlyph item={item} place="status-bar" />
        {set}
      </span>
    );
  }
  const body = <StatusWords item={item} place="status-bar" />;
  const common = {
    title: item.tooltip,
    "aria-label": item.tooltip,
    "data-item": item.id,
    "data-tone": item.tone,
    "data-mode": item.mode === true ? "" : undefined,
  } as const;
  if (!isPressable(item))
    return (
      <span className="status-bar-item" {...common}>
        {body}
      </span>
    );
  return (
    <button
      type="button"
      className="mac-hit status-bar-item"
      tabIndex={-1}
      {...common}
      {...controlOf(item, open)}
      aria-haspopup={item.card === undefined ? undefined : "dialog"}
      onClick={(event) => {
        pressed(item, event.currentTarget);
      }}
    >
      {body}
    </button>
  );
}
