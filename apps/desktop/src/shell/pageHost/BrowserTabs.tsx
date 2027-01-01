/** The tabs of a Workspace's browser, along the top of its pane. */

import { IconButton } from "../components/IconButton";
import { sameMap } from "../../model/sameMap";
import { onResize } from "../onResize";
import type { PageId, WorkspaceId } from "../../model/ids";
import type { ShownTab } from "../../model/browserStates";
import {
  containerLabel,
  keeps,
  givenContainerName,
} from "../../model/browserContainer";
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
import type { BrowserChromeWire } from "../../ipc/pageHost";
import { ContainerGlyph, Cross, Muted, Sounding } from "./browserIcons";
import type { BrowserPaneProps } from "./BrowserPage";
import { commandLabel } from "../../model/commands";
import { countedWords } from "../../model/amounts";

const MUTE = commandLabel("browser_toggle_mute");
export const UNMUTE = "タブのミュートを解除";

/** A tab's group in the row: its container, unless it is the kept session. */
function groupKey({ container }: ShownTab): string | undefined {
  return keeps(container) ? undefined : String(container.number);
}

/** What a group's chip says: the container's name, never its id. */
function chipName({ container }: ShownTab): string {
  return givenContainerName(container) ?? containerLabel(container).short;
}

/** Each browser's groups' colours, kept while a group is open. */
const coloursOf = new Map<WorkspaceId, ReadonlyMap<string, number>>();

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
  const drawn = useLingering(tabs, (one) => one.pageId);
  const keys = drawn
    .map((one) => `${one.item.pageId}${one.leaving ? "-" : ""}`)
    .join();
  useLayoutEffect(() => {
    settle();
  }, [keys, settle]);
  return <>{drawn.map((one) => draw(one.item, one.leaving))}</>;
}

/**
 * Every web tab of the Workspace's browser, whichever pane shows it, the one
 * this view shows marked (`docs/design-language.md`, "Browser page, and tabs
 * inside a page").
 */
export function BrowserTabs({
  workspaceId,
  tabs,
  shown,
  show,
  act,
}: {
  readonly workspaceId: WorkspaceId;
  readonly tabs: BrowserChromeWire["tabs"];
  readonly shown: PageId;
  readonly show: BrowserPaneProps["show"];
  readonly act: BrowserPaneProps["act"];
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
      tabs: run.tabs.map((one) => one.pageId),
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
      setChips((before) => (sameMap(before, widths) ? before : widths));
    };
    measure();
    return onResize([element], measure);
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
  /** No pane shows a popup's window: it comes forward itself. */
  const press = (one: BrowserChromeWire["tabs"][number]) => {
    if (one.ownWindow === true) act({ kind: "select-tab", pageId: one.pageId });
    else show(one.pageId);
  };
  // Closed by its cross or a middle click: the keys, which the press took
  // into the strip, go to the page the pane shows next.
  const close = (id: PageId) => {
    act({ kind: "close-tab", pageId: id });
    act({ kind: "focus-page" });
  };
  const drawTab = (
    one: BrowserChromeWire["tabs"][number],
    leaving: boolean,
  ) => {
    const name = one.title;
    const current = one.pageId === shown && !leaving;
    return (
      <span
        key={one.pageId}
        className="mac-inner-tab"
        data-tab={one.pageId}
        data-current={current ? "" : undefined}
        data-leaving={leaving ? "" : undefined}
        inert={leaving}
        onAuxClick={(event) => {
          if (event.button !== 1) return;
          event.preventDefault();
          close(one.pageId);
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={current}
          aria-busy={one.loading || undefined}
          className="mac-inner-tab-name"
          title={
            groupKey(one) === undefined
              ? name
              : `${name}（${containerLabel(one.container, one.owner).full}）`
          }
          onClick={() => {
            if (one.pageId !== shown) press(one);
          }}
        >
          {one.loading ? (
            <span className="mac-spinner" aria-hidden="true" />
          ) : null}
          <span className="mac-inner-tab-title">{name}</span>
        </button>
        {one.sound === undefined ? null : (
          <IconButton
            small
            label={`${name} ${one.sound === "muted" ? "のミュートを解除" : "をミュート"}`}
            tip={one.sound === "muted" ? UNMUTE : MUTE}
            onPress={() => act({ kind: "toggle-mute", pageId: one.pageId })}
          >
            {one.sound === "muted" ? <Muted /> : <Sounding />}
          </IconButton>
        )}
        <IconButton
          small
          className="mac-inner-tab-close"
          label={`${name} を閉じる`}
          onPress={() => close(one.pageId)}
        >
          <Cross />
        </IconButton>
      </span>
    );
  };
  return (
    <div className="mac-inner-tabs" role="tablist" ref={row}>
      {runs.map((run) => {
        const first = run.tabs[0];
        const there = run.tabs.filter((one) => !hidden.has(one.pageId));
        if (run.key === undefined || first === undefined)
          return (
            <InnerRun
              key={`run:${String(first?.pageId)}`}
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
                else if (folded) press(first);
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
        <IconButton
          small
          className="mac-inner-tabs-count"
          label={`隠れているタブ ${String(fit.hidden.length)} 件: 次を表示`}
          tip={countedWords("隠れているタブ", fit.hidden.length)}
          onPress={() => {
            const next = tabs.find((one) => one.pageId === fit.hidden[0]);
            if (next !== undefined) press(next);
          }}
        >
          +{fit.hidden.length}
        </IconButton>
      )}
    </div>
  );
}
