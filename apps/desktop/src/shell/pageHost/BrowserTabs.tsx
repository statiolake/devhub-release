/** The tabs of a Workspace's browser, along the top of its pane. */

import { containerLabel, keeps } from "../../model/browserContainer";
import { fitInnerTabs, groupColours, innerRuns } from "../../model/innerTabs";
import { useGlide } from "../glide";
import { useLingering } from "../motion";
import {
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  BrowserChromeWire,
  BrowserTabWire,
  PageHostAction,
} from "../../ipc/pageHost";
import { ContainerGlyph, Cross } from "./browserIcons";

/** A tab's group in the row: its container, unless it is the kept session. */
function groupKey({ container }: BrowserTabWire): string | undefined {
  return keeps(container) ? undefined : String(container.number);
}

/** What a group's chip says: the container's name, never its id. */
function chipName({ container }: BrowserTabWire): string {
  return container.kind === "secret" && container.of !== undefined
    ? container.of.name
    : containerLabel(container).short;
}

/** Each browser's groups' colours, kept while a group is open. */
const coloursOf = new Map<string, ReadonlyMap<string, number>>();

const NO_TABS: BrowserChromeWire["tabs"] = [];

/**
 * The tabs of one run, each staying for its leaving (`motion.tsx`). The
 * strip is told when what is drawn changed, before the frame is painted, so
 * what follows glides from where it was seen.
 */
function InnerRun({
  tabs,
  draw,
  settle,
}: {
  readonly tabs: BrowserChromeWire["tabs"];
  readonly draw: (
    tab: BrowserChromeWire["tabs"][number],
    leaving: boolean,
  ) => ReactNode;
  readonly settle: () => void;
}) {
  const drawn = useLingering(tabs, (one) => String(one.id));
  const keys = drawn
    .map((one) => `${String(one.item.id)}${one.leaving ? "-" : ""}`)
    .join();
  useLayoutEffect(() => {
    settle();
  }, [keys, settle]);
  return <>{drawn.map((one) => draw(one.item, one.leaving))}</>;
}

/**
 * The view's tabs (`docs/design-language.md`, "tabs inside a page"): every
 * web tab of the Workspace's browser, the one this view shows marked. A
 * press shows that tab here; its cross closes the tab itself, wherever it
 * is shown. The kept session's tabs stand first; every other container is a
 * group: a chip in the group's colour that folds it, and its tabs over a
 * line of that colour. When the row runs out, groups fold and then tabs
 * leave into a count (`model/innerTabs.ts`).
 */
export function BrowserTabs({
  workspaceId,
  tabs,
  shown,
  show,
  act,
}: {
  readonly workspaceId: string;
  readonly tabs: BrowserChromeWire["tabs"];
  readonly shown: number;
  readonly show: (tab: number) => void;
  readonly act: (action: PageHostAction) => void;
}) {
  const row = useRef<HTMLDivElement | null>(null);
  // The room the tabs have and each chip's width, as drawn; unmeasured
  // (nothing laid out yet), everything shows. The strip is its pane's: a
  // tab switch keeps it, measured.
  const [room, setRoom] = useState(Number.POSITIVE_INFINITY);
  const [chips, setChips] = useState<ReadonlyMap<string, number>>(new Map());
  const [foldedByPerson, setFoldedByPerson] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const runs = innerRuns(tabs, groupKey);
  const keys = runs.flatMap((run) => (run.key === undefined ? [] : [run.key]));
  const colours = groupColours(coloursOf.get(workspaceId) ?? new Map(), keys);
  coloursOf.set(workspaceId, colours);
  const fit = fitInnerTabs(
    room,
    runs.map((run) => ({
      ...(run.key === undefined ? {} : { key: run.key }),
      chip: run.key === undefined ? 0 : (chips.get(run.key) ?? 0),
      tabs: run.tabs.map((one) => one.id),
    })),
    shown,
    foldedByPerson,
  );
  const measured = keys.join();
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return undefined;
    const measure = () => {
      if (element.clientWidth === 0) return;
      const style = getComputedStyle(element);
      setRoom(
        element.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
      );
      const widths = new Map<string, number>();
      for (const chip of element.querySelectorAll<HTMLElement>("[data-chip]"))
        widths.set(chip.dataset.chip ?? "", chip.offsetWidth);
      setChips((before) =>
        before.size === widths.size &&
        [...widths].every(([key, width]) => before.get(key) === width)
          ? before
          : widths,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [measured]);
  const hidden = new Set(fit.hidden);
  // A tab that closes, or whose group folds, fades in its place and then
  // what follows glides over it; one that opens, or whose group unfolds,
  // arrives when what was in its place has made room (`glide.ts`).
  const [settled, settle] = useReducer((n: number) => n + 1, 0);
  useGlide(
    row,
    ".mac-inner-tab:not([data-leaving]), .mac-inner-tabs-chip, .mac-inner-tabs-count",
    (one) =>
      one.dataset["tab"] ??
      (one.dataset["chip"] === undefined
        ? "count"
        : `chip:${one.dataset["chip"]}`),
    `${String(settled)}:${String(room)}:${fit.hidden.join()}`,
    { arrival: "scale" },
  );
  // Closed by its cross or a middle click: the keys, which the press took
  // into the strip, go to the page the pane shows next.
  const close = (id: number) => {
    act({ kind: "close-tab", id });
    act({ kind: "focus-page" });
  };
  const drawTab = (
    one: BrowserChromeWire["tabs"][number],
    leaving: boolean,
  ) => {
    const name = one.title;
    return (
      <span
        key={one.id}
        className="mac-inner-tab"
        data-tab={String(one.id)}
        data-current={one.id === shown && !leaving ? "" : undefined}
        data-leaving={leaving ? "" : undefined}
        inert={leaving}
        // A middle click anywhere on the tab is its cross.
        onAuxClick={(event) => {
          if (event.button !== 1) return;
          event.preventDefault();
          close(one.id);
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={one.id === shown && !leaving}
          aria-busy={one.loading || undefined}
          className="mac-inner-tab-name"
          title={
            groupKey(one) === undefined
              ? name
              : `${name}（${containerLabel(one.container, one.owner).full}）`
          }
          onClick={() => {
            if (one.id !== shown) show(one.id);
          }}
        >
          {/* Loading (main's `loading`, from did-start-loading to
          did-stop-loading, a failure too): the spinner before its title. */}
          {one.loading ? (
            <span className="mac-spinner" aria-hidden="true" />
          ) : null}
          <span className="mac-inner-tab-title">{name}</span>
        </button>
        <button
          type="button"
          className="mac-icon-button mac-inner-tab-close"
          data-size="small"
          aria-label={`${name} を閉じる`}
          onClick={() => close(one.id)}
        >
          <Cross />
        </button>
      </span>
    );
  };
  return (
    <div className="mac-inner-tabs" role="tablist" ref={row}>
      {runs.map((run) => {
        const first = run.tabs[0];
        const there = run.tabs.filter((one) => !hidden.has(one.id));
        if (run.key === undefined || first === undefined)
          return (
            <InnerRun
              key={`run:${String(first?.id)}`}
              tabs={there}
              draw={drawTab}
              settle={settle}
            />
          );
        const key = run.key;
        const folded = fit.folded.has(key);
        return (
          <span
            key={`group:${key}`}
            className="mac-inner-tabs-group"
            data-group={colours.get(key)}
            data-folded={folded ? "" : undefined}
          >
            <button
              type="button"
              className="mac-inner-tabs-chip"
              data-chip={key}
              aria-expanded={!folded}
              title={containerLabel(first.container, first.owner).full}
              onClick={() => {
                if (foldedByPerson.has(key))
                  setFoldedByPerson(
                    new Set([...foldedByPerson].filter((one) => one !== key)),
                  );
                // Folded for want of room: its first tab is shown, and the
                // current tab's group is never folded for room.
                else if (folded) show(first.id);
                else setFoldedByPerson(new Set([...foldedByPerson, key]));
              }}
            >
              <ContainerGlyph container={first.container} />
              {chipName(first)}
            </button>
            <InnerRun
              tabs={folded ? NO_TABS : there}
              draw={drawTab}
              settle={settle}
            />
          </span>
        );
      })}
      {fit.hidden.length === 0 ? null : (
        <button
          type="button"
          className="mac-icon-button mac-inner-tabs-count"
          data-size="small"
          title={`隠れているタブ ${String(fit.hidden.length)} 件`}
          aria-label={`隠れているタブ ${String(fit.hidden.length)} 件: 次を表示`}
          onClick={() => {
            const next = fit.hidden[0];
            if (next !== undefined) show(next);
          }}
        >
          +{fit.hidden.length}
        </button>
      )}
    </div>
  );
}
