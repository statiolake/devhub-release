/**
 * The window's one status bar (`docs/design-language.md`, "Status bar"):
 * on the chrome at the window's bottom, across the pane area, always
 * there at one height. It draws the items the page with the keys
 * registered (`registry.ts`) and nothing of its own.
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import type { LayoutRect } from "../../model/windowLayout";
import { Count, Lingers, motionMs } from "../motion";
import { hintParts } from "./linkHint";
import {
  statusHint,
  statusItems,
  watchStatus,
  type StatusItem,
} from "./registry";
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
  const [dropped, setDropped] = useState(0);
  const total = all.left.length + all.right.length;
  const measured = `${String(rect.width)}:${items.map((one) => `${one.id}=${one.text ?? ""}${String(one.count ?? "")}${one.choices?.options.map((option) => option.label).join("/") ?? ""}`).join("|")}`;
  const last = useRef(measured);
  if (last.current !== measured) {
    last.current = measured;
    if (dropped !== 0) setDropped(0);
  }
  useLayoutEffect(() => {
    const own =
      element.current?.querySelector(".status-bar-items:not([data-leaving])") ??
      null;
    if (own === null) return;
    if (own.scrollWidth > own.clientWidth && dropped < total - 1)
      setDropped(dropped + 1);
  }, [dropped, total, measured]);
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
  // The one card open: its item's id, and where its item ends.
  const [card, setCard] = useState<{ id: string; right: number }>();
  const open = items.find((one) => one.id === card?.id && one.card);
  const pressed = (item: StatusItem, target: HTMLElement) => {
    if (item.card === undefined) {
      item.press?.();
      return;
    }
    const own = element.current;
    if (card?.id === item.id || own === null) {
      setCard(undefined);
      return;
    }
    setCard({
      id: item.id,
      right: Math.max(
        0,
        own.getBoundingClientRect().right -
          target.getBoundingClientRect().right,
      ),
    });
  };
  const carded = open !== undefined;
  useEffect(() => {
    if (!carded) return undefined;
    const away = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (element.current?.contains(event.target) !== true) setCard(undefined);
    };
    document.addEventListener("pointerdown", away, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
    };
  }, [carded]);
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      if (open !== undefined) setCard(undefined);
      else back();
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    // A card's keys are its own.
    if (
      event.target instanceof Element &&
      event.target.closest(".status-bar-card") !== null
    )
      return;
    const stops = [
      ...(element.current?.querySelectorAll<HTMLElement>("button") ?? []),
    ];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const next = stops[at + (event.key === "ArrowLeft" ? -1 : 1)];
    if (next === undefined) return;
    event.preventDefault();
    next.focus();
  };
  return (
    <div
      ref={element}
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
      {open === undefined || card === undefined ? null : (
        <div
          className="status-bar-card"
          role="dialog"
          aria-label={open.tooltip}
          style={{ right: `${String(card.right)}px` }}
        >
          {open.card}
        </div>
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
    const { options, chosen, choose } = item.choices;
    const set = (
      <span
        className="status-bar-item status-bar-choices mac-segmented"
        role="radiogroup"
        title={item.tooltip}
        aria-label={item.tooltip}
        data-item={item.id}
      >
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            tabIndex={-1}
            className="mac-button"
            data-size="small"
            role="radio"
            aria-checked={option.id === chosen}
            title={option.tooltip}
            data-choice={option.id}
            onClick={() => {
              if (option.id !== chosen) choose(option.id);
            }}
          >
            {option.label}
          </button>
        ))}
      </span>
    );
    if (item.icon === undefined) return set;
    // Named by its glyph where a page shows more than one set.
    return (
      <span className="status-bar-item status-bar-set">
        <span className="status-bar-icon" aria-hidden="true">
          {item.icon}
        </span>
        {set}
      </span>
    );
  }
  const body = (
    <>
      {item.icon === undefined ? null : (
        <span className="status-bar-icon" aria-hidden="true">
          {item.icon}
        </span>
      )}
      {item.text === undefined ? null : <span>{item.text}</span>}
      {item.count === undefined ? null : (
        <Count className="status-bar-count" text={String(item.count)} />
      )}
    </>
  );
  const pressable =
    item.press !== undefined ||
    item.on !== undefined ||
    item.card !== undefined;
  const common = {
    className: pressable ? "mac-hit status-bar-item" : "status-bar-item",
    title: item.tooltip,
    "aria-label": item.tooltip,
    "data-item": item.id,
    "data-tone": item.tone,
    "data-mode": item.mode === true ? "" : undefined,
  } as const;
  if (!pressable) return <span {...common}>{body}</span>;
  return (
    <button
      type="button"
      tabIndex={-1}
      {...common}
      {...(item.on === undefined
        ? {}
        : { role: "switch", "aria-checked": item.on })}
      {...(item.card === undefined ? {} : { "aria-expanded": open })}
      onClick={(event) => {
        pressed(item, event.currentTarget);
      }}
    >
      {body}
    </button>
  );
}
