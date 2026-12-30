/**
 * The window's one status bar (`docs/design-language.md`, "Status bar"). It
 * draws the items the page with the keys registered (`registry.ts`) and nothing
 * of its own.
 */

import { clamp } from "../../model/clamp";
import { keysBack, isNowhere, isWithin } from "../window/focusAt";
import { tabStops } from "../accessibility/tabStops";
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
import { type LayoutRect, placedAt } from "../../model/geometry";
import { leavesBy } from "../components/shell/leavesBy";
import { useDropped } from "../components/useDropped";
import { useFloatSlot } from "../window/floats";
import { useOutsidePress } from "../window/outsidePress";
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
 * Short of room `dropped` items leave whole, in the order
 * `docs/design-language.md` gives ("Status bar"); the first of the left never
 * leaves.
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

export interface CardPlace {
  readonly id: string;
  readonly edge: StatusItem["side"];
  /** From the bar's `edge` to the card's edge on that side. */
  readonly at: number;
  /** From the card's `edge` to its item's middle: where its tail points. */
  readonly tail: number;
}

/**
 * From its item's edge, on the side of the bar the item is on
 * (`docs/design-language.md`, "Status bar").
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
 * The place of a card `width` wide that hangs at `place`, in a bar `bar` wide
 * between its insets: moved along the bar only as far as it must to be whole.
 */
export function fittedPlace(
  place: CardPlace,
  width: number,
  bar: number,
  inset: number,
): CardPlace {
  const at = clamp(
    place.at,
    inset,
    // One wider than there is room for starts on the inset it hangs from.
    Math.max(inset, bar - inset - width),
  );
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
  /** The page that has, or gets back, the keys. */
  readonly page: string | undefined;
  /** The keys go back to the pane. */
  readonly back: () => void;
}) {
  const items = useSyncExternalStore(watchStatus, () => statusItems(page));
  const hint = useSyncExternalStore(watchStatus, statusHint);
  const all = ordered(items);
  const element = useRef<HTMLDivElement>(null);
  // The card is a float of the window's, drawn in the float layer over this box
  // (`window/floats.ts`).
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
  // The page changed: the items it showed stay for their leaving, drawn once
  // more as they were.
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
  const [card, setCard] = useState<CardPlace>();
  const open = items.find((one) => one.id === card?.id && one.card);
  const cardElement = useRef<HTMLDivElement>(null);
  // Where the keys were when the card opened: where they go back.
  const before = useRef<(() => void) | undefined>(undefined);
  /**
   * By the keys or its item (`giveBack`), the keys go back where they were
   * before the card opened (or to the pane); else they stay where the person
   * put them.
   */
  const close = (giveBack: boolean) => {
    setCard(undefined);
    if (!giveBack) return;
    (before.current ?? back)();
    before.current = undefined;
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
    if (!isNowhere(active) && cardElement.current?.contains(active) !== true)
      before.current = keysBack(back);
    setCard(cardPlace(item.id, own, target));
  };
  const openId = open?.id;
  // To the card's first control, or to the card itself; a page in it takes the
  // keys as it is drawn.
  const drawnCard = useLingeringOne(
    open === undefined || card === undefined ? undefined : { open, card },
  );
  const slot = useFloatSlot(drawnCard === undefined ? null : bar);
  useEffect(() => {
    if (openId === undefined) return;
    const own = cardElement.current;
    if (own === null || own.contains(document.activeElement)) return;
    (tabStops(own)[0] ?? own).focus();
  }, [openId, slot]);
  // The card is placed again by its own width, known only once it is drawn, and
  // by where its item is then. The place depends on neither the card's place
  // nor its own result, so it is settled in one more drawing, before anything
  // is seen.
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
      Number.parseFloat(getComputedStyle(own).paddingLeft) || 0,
    );
    if (
      next.edge !== card.edge ||
      next.at !== card.at ||
      next.tail !== card.tail
    )
      setCard(next);
  }, [card, slot, open, measured, dropped]);
  // Its item gone (the page changed, the item left), the card goes too.
  const gone = card !== undefined && openId === undefined;
  useEffect(() => {
    if (!gone) return;
    setCard(undefined);
    before.current = undefined;
    if (isNowhere(document.activeElement)) back();
  }, [gone, back]);
  useOutsidePress(
    openId !== undefined,
    () => {
      closeRef.current(false);
    },
    [cardElement],
    (pressed) =>
      element.current?.contains(pressed) === true &&
      pressed.closest<HTMLElement>("[data-item]")?.dataset["item"] === openId,
  );
  useEffect(() => {
    if (openId === undefined) return undefined;
    // A press that no pointer event of this document hears (in a browser's
    // page, in a web frame of another pane) still moves the keys.
    const left = (event: FocusEvent) => {
      if (
        !isWithin(element.current, event.target) &&
        !isWithin(cardElement.current, event.target)
      )
        closeRef.current(false);
    };
    document.addEventListener("focusin", left, true);
    return () => {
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
      style={placedAt(rect)}
      onKeyDown={keys}
      // A press leaves the keys where they are, but in a card, whose text is
      // selected and links pressed as anywhere.
      onMouseDown={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest(".status-bar-card") === null
        )
          event.preventDefault();
      }}
    >
      {drawnCard === undefined || slot === null
        ? null
        : createPortal(
            <div
              ref={cardElement}
              className="mac-float status-bar-card"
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
              // Before anything in the card hears it, a page's keys included.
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
          <Items of={was.shown.left} pressed={pressed} />
          <span className="status-bar-spacer" />
          <Items of={was.shown.right} pressed={pressed} />
        </div>
      )}
      <div className="status-bar-items" key={page ?? ""}>
        <Items of={shown.left} pressed={pressed} open={open?.id} />
        <span className="status-bar-spacer">
          <Lingers>{hint === undefined ? null : <Hint to={hint} />}</Lingers>
        </span>
        <Items of={shown.right} pressed={pressed} open={open?.id} />
      </div>
    </div>
  );
}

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

/** `open`: the one whose card is up. */
function Items({
  of,
  pressed,
  open,
}: {
  readonly of: readonly StatusItem[];
  readonly pressed: (item: StatusItem, target: HTMLElement) => void;
  readonly open?: string | undefined;
}) {
  return of.map((one) => (
    <Item key={one.id} item={one} pressed={pressed} open={open === one.id} />
  ));
}

function Item({
  item,
  pressed,
  open,
}: {
  readonly item: StatusItem;
  readonly pressed: (item: StatusItem, target: HTMLElement) => void;
  readonly open: boolean;
}) {
  if (item.choices !== undefined) {
    const set = (
      <Segmented
        label={item.tooltip}
        {...item.choices}
        within="bar"
        className="status-bar-item status-bar-choices"
        item={item.id}
      />
    );
    if (item.icon === undefined) return set;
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
