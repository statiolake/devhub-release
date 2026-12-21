/**
 * A tab of a Workspace's browser at its pane in the layout tree
 * (`main/pane/browserPages.ts`, `docs/browser.md`): the pane's own
 * chrome round the tab's view, which main lays to this pane's page slot
 * (`PageSlot`, `browserPlaces.ts`). Several tabs may be on screen at once,
 * each in a pane of its own; the browser's tab in front is the one the
 * person last acted in (a press, a key in its pane selects it), and what is
 * the browser's whole — an Agent asking, a site asking, a download, the
 * comments — is drawn in that tab's pane.
 *
 * - **The toolbar**: Back, Forward, Reload (Stop while loading), the address
 *   (`Cmd+L`), the pick button, システムブラウザで開く, who drives, new tab
 *   ([+], and a chevron whose menu has New Full Session Tab and New
 *   Incognito Tab: `NewTabSplit`). A tab is closed from its cross in the
 *   tabs or by `Cmd+W`, not from the toolbar. While an
 *   Agent drives, the toolbar takes the accent and names it, with Take over (`Cmd+Q Cmd+T`); while it waits
 *   for the person, the waiting colour, with Hand back and what it asked
 *   under it. No border is drawn round the page.
 * - **A page that shows nothing**: its navigation failed or its renderer
 *   went. Its view is not shown, and the pane says what happened in its
 *   pane, with Reload (`PageProblem`). A tab kept from the last run and
 *   not loaded yet (`unloaded`) says so instead, as it is shown: showing it
 *   is what loads it.
 * - **Comments on the page** (`Comments`): the pick button (`Cmd+Shift+C`)
 *   picks elements of the page in front; each pick is a comment in the
 *   drawer under the toolbar, numbered as its pin over the page, and Send
 *   delivers them all to the Workspace's Agent. Esc stops picking.
 * - **A blank tab** (a new one) puts the keys in its address.
 * - **What an Agent may do with the browser** is that Agent's own grants,
 *   on its page's status bar, not this page's (`statusBar/agentAccess.tsx`).
 *   It is about the Agents only: the person opens any container whatever
 *   they say.
 *
 * Closing the pane leaves the tab open (the picker shows it again);
 * closing the tab closes every pane of it.
 */

import { Answers } from "../components/shell/Answers";
import { Empty, Failure } from "../components/shell/SurfaceState";
import {
  containerLabel,
  containerOf,
  type ContainerFacts,
} from "../../model/browserContainer";
import { fitInnerTabs, groupColours, innerRuns } from "../../model/innerTabs";
import { usePageNotices } from "../pageNotices/registry";
import { useGlide } from "../glide";
import { useLingering } from "../motion";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useFloatSlot } from "../window/floats";
import type {
  BrowserChromeWire,
  BrowserCommentsWire,
  BrowserDialogPromptWire,
  BrowserPageProblemWire,
  PageHostAction,
  PageHostWire,
} from "../../ipc/contract";
import { DOWNLOAD_PERMISSION } from "../../ipc/contract";
import { toAppError } from "../failure";
import { shellBridge } from "../window/bridge";
import { runCommandLine } from "../window/runCommandLine";
import { Hand, Svg } from "./browserIcons";
import { usePageHost } from "./pageHostBridge";
import { nameWithKeys } from "../../model/keybindings";
import { useKeysByLine } from "../model/keysByLine";
import { documentModel } from "../model/documentModel";
import { submitKeys, submitsField } from "../../editor/page/personKeymap";
import {
  browserCommandAvailable,
  browserPageFacts,
  type BrowserCommandId,
} from "../../model/browserCommands";

/**
 * A browser pane: its chrome round the tab it shows. Its region is the
 * pane's (`regionPage`): showing another tab changes `tab`, and the strip
 * and the toolbar stay.
 */
/**
 * What a browser pane's buttons run: its commands (`BrowserCommandId`), and
 * the Workspace's take-over, which its driving buttons are.
 */
type PaneCommand = BrowserCommandId | "browser_take_over";

export function BrowserPage({
  tab,
  focused,
  slot,
  pane,
}: {
  readonly tab: number;
  /** The pane this view is in: what its strip switches (`pane switch`). */
  readonly pane: string;
  /** Its pane has the keys in the tree on screen. */
  readonly focused: boolean;
  /** Where its page is seen: the slot its view is laid to (`slots.ts`). */
  readonly slot: (element: HTMLElement | null) => void;
}) {
  const { bridge } = usePageHost();
  const [side, setSide] = useState<PageHostWire | undefined>(undefined);
  useEffect(() => {
    let live = true;
    // Drawn with the arrangement main said before it (`atFrame`): a tab
    // closed is gone from the chrome only as its pane shows the next one.
    const off = bridge.onPageHost((next) => {
      documentModel().atFrame(() => {
        if (live) setSide(next);
      });
    });
    void bridge
      .getPageHost()
      .then((first) => {
        if (live) setSide((now) => now ?? first);
      })
      .catch((error: unknown) => shellBridge().raiseFailure(toAppError(error)));
    return () => {
      live = false;
      off();
    };
  }, [bridge]);
  const send = useCallback(
    (action: PageHostAction) => {
      void bridge
        .act(action)
        .catch((error: unknown) =>
          shellBridge().raiseFailure(toAppError(error)),
        );
    },
    [bridge],
  );
  const front = side?.browser.activeTab;
  // What is done in this pane is done to its tab: it is the browser's tab
  // in front first.
  const act = useCallback(
    (action: PageHostAction) => {
      if (front !== tab) send({ kind: "select-tab", id: tab });
      send(action);
    },
    [send, front, tab],
  );
  // A browser pane's command (`BrowserCommandId`), as its key runs it: on
  // the tab in front, which this pane's is made first. A refusal is said.
  const run = useCallback(
    (command: PaneCommand) => {
      if (front !== tab) send({ kind: "select-tab", id: tab });
      runCommandLine(command);
    },
    [send, front, tab],
  );
  // The keys coming to its pane: its tab in front. Said as the keys come,
  // never kept so: a tab brought to the front elsewhere (a link opened in a
  // new tab, an Agent's) is in front before its pane has the keys, and a
  // pane that put its own back then undid it (`docs/browser.md`).
  const known = side?.browser.tabs.some((one) => one.id === tab) === true;
  const frontNow = useRef(front);
  frontNow.current = front;
  useEffect(() => {
    if (focused && known && frontNow.current !== tab)
      send({ kind: "select-tab", id: tab });
  }, [focused, known, tab, send]);
  const workspace = side?.workspaceId;
  const show = useCallback(
    (to: number) => {
      if (workspace === undefined) return;
      void shellBridge()
        .paneAct(workspace, ["switch", pane, String(to)])
        .catch((error: unknown) =>
          shellBridge().raiseFailure(toAppError(error)),
        );
    },
    [workspace, pane],
  );
  if (side === undefined) return null;
  return (
    <BrowserPane
      show={show}
      workspaceId={side.workspaceId}
      browser={side.browser}
      tab={tab}
      focused={focused}
      act={act}
      run={run}
      slot={slot}
    />
  );
}

/** A tab's pane as drawn, apart from the bridge: what tests draw. */
export function BrowserPane({
  workspaceId,
  browser,
  tab,
  focused,
  act,
  run,
  show,
  slot,
}: {
  readonly workspaceId: string;
  readonly browser: BrowserChromeWire;
  readonly tab: number;
  readonly focused: boolean;
  readonly act: (action: PageHostAction) => void;
  /** Run a browser pane's command on this pane's tab (`BrowserCommandId`). */
  readonly run: (command: PaneCommand) => void;
  /** Show another of the browser's tabs in this view. */
  readonly show: (tab: number) => void;
  /** Where its page is seen (`slots.ts`). */
  readonly slot: (element: HTMLElement | null) => void;
}) {
  const own = browser.tabs.find((one) => one.id === tab);
  const view = useMemo(
    (): BrowserChromeWire =>
      own === undefined
        ? browser
        : {
            ...browser,
            activeTab: tab,
            url: own.url,
            title: own.title,
            loading: own.loading,
            canGoBack: own.canGoBack,
            canGoForward: own.canGoForward,
          },
    [browser, own, tab],
  );
  if (own === undefined)
    // Its tab is opening again (kept from the last run), or closing.
    return <div className="browser-pane" data-state="off" />;
  const state = browserState(browser);
  const inFront = browser.activeTab === tab;
  const problem = own.problem;
  return (
    <div className="browser-pane" data-state={state}>
      <div className="browser-chrome">
        <TabStrip
          workspaceId={workspaceId}
          tabs={browser.tabs}
          shown={tab}
          show={show}
          act={act}
        />
        <Toolbar
          browser={view}
          act={act}
          run={run}
          state={state}
          inFront={inFront}
          operated={own.actor !== undefined}
          blankWithKeys={
            focused && (own.url === "" || own.url === "about:blank")
          }
        />
        {inFront ? <Notes browser={browser} act={act} /> : null}
        {inFront && browser.comments !== undefined ? (
          <Comments comments={browser.comments} act={act} run={run} />
        ) : null}
      </div>
      {/* What DevHub draws over a page an Agent operates — the guard, its
          cursor, the pins — is the page's overlay, a view of DevHub's own
          main lays over the page (`pageOverlay/`). */}
      <PageSlot
        slot={slot}
        over={
          inFront && browser.prompt !== undefined ? (
            <Question prompt={browser.prompt} act={act} />
          ) : null
        }
      >
        {own.unloaded === true ? (
          <Empty
            title="このタブはまだ読み込んでいません。"
            message={`${own.url} — 表示すると読み込みます。`}
          />
        ) : problem !== undefined ? (
          <PageProblem problem={problem} run={run} />
        ) : null}
      </PageSlot>
    </div>
  );
}

/** A tab's group in the row: its container, unless it is the kept session. */
function groupKey(tab: ContainerFacts): string | undefined {
  const container = containerOf(tab);
  return container.kind === "full" ? undefined : String(container.number);
}

/** What a group's chip says: the container's name, never its id. */
function chipName(tab: ContainerFacts): string {
  const container = containerOf(tab);
  return container.kind === "secret" && container.name !== undefined
    ? container.name
    : containerLabel(tab).short;
}

/** Each browser's groups' colours, kept while a group is open. */
const coloursOf = new Map<string, ReadonlyMap<string, number>>();

/**
 * The view's tabs (`docs/design-language.md`, "tabs inside a page"): every
 * web tab of the Workspace's browser, the one this view shows marked. A
 * press shows that tab here; its cross closes the tab itself, wherever it
 * is shown. The kept session's tabs stand first; every other container is a
 * group: a chip in the group's colour that folds it, and its tabs over a
 * line of that colour. When the row runs out, groups fold and then tabs
 * leave into a count (`model/innerTabs.ts`).
 */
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

function TabStrip({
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
    const name = one.title !== "" ? one.title : one.url || "新しいタブ";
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
              : `${name} (${containerLabel(one).full})`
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
              title={containerLabel(first).full}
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
              <ContainerGlyph tab={first} />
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

/**
 * Where the tab's page is seen: the tab's view is laid to this element's
 * rectangle (`browserPlaces.ts`). What it holds instead of a page (a page
 * that shows nothing) is drawn on the pane's ground, the view hidden.
 */
function PageSlot({
  slot,
  over,
  children,
}: {
  readonly slot: (element: HTMLElement | null) => void;
  /**
   * What is drawn over the page (a site's question): a float, drawn in
   * the float layer over the slot (`window/floats.ts`), so the page is a
   * still while it is up.
   */
  readonly over: ReactNode;
  readonly children: ReactNode;
}) {
  const [own, setOwn] = useState<HTMLDivElement | null>(null);
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      slot(element);
      setOwn(element);
    },
    [slot],
  );
  const floats = useFloatSlot(over === null ? null : own);
  return (
    <div className="browser-page-slot" data-page-host-page="" ref={ref}>
      {children}
      {over === null || floats === null ? null : createPortal(over, floats)}
    </div>
  );
}

type BrowserState = "idle" | "operated" | "person" | "asked";

/** What the toolbar says, as one word: `data-state` on the area. */
export function browserState(browser: BrowserChromeWire): BrowserState {
  if (browser.ask !== undefined) return "asked";
  if (browser.holder === "person") return "person";
  if (browser.operated) return "operated";
  return "idle";
}

/**
 * What the new-tab button's menu offers, past the plain new tab: a tab in
 * the full-session container (the kept profile), whatever the front tab's
 * is, and the next free secret container — each its command, its keys
 * named after its label.
 */
export const NEW_TAB_MENU = [
  {
    label: "新しい Full Session タブ",
    command: "browser_new_full_session_tab",
  },
  { label: "新しいシークレットタブ", command: "browser_new_secret_tab" },
] as const satisfies readonly {
  readonly label: string;
  readonly command: BrowserCommandId;
}[];

/**
 * New tab at the row's end, as one split button: [+] opens a tab in the
 * front tab's container (`Cmd+T`), and the chevron beside it puts up the
 * other kinds (`NEW_TAB_MENU`). The menu is a native one, put up by main
 * (`main/shell/contextMenu.ts`), as every menu of DevHub's is: it answers the
 * keyboard as every menu does; the chevron opens it from the keys with
 * Return, Space, or `↓` / `Alt+↓` as a dropdown does.
 */
function NewTabSplit({
  run,
}: {
  readonly run: (command: BrowserCommandId) => void;
}) {
  const keys = useKeysByLine();
  const open = (button: HTMLElement) => {
    const box = button.getBoundingClientRect();
    void shellBridge()
      .showContextMenu({
        items: NEW_TAB_MENU.map((item) => ({
          id: item.command,
          label: nameWithKeys(item.label, [item.command], keys),
        })),
        at: { x: box.left, y: box.bottom },
      })
      .then((chosen) => {
        const item = NEW_TAB_MENU.find((one) => one.command === chosen);
        if (item !== undefined) run(item.command);
      })
      .catch((error: unknown) => shellBridge().raiseFailure(toAppError(error)));
  };
  return (
    <span className="browser-new-split">
      <button
        type="button"
        className="mac-icon-button browser-new"
        aria-label="新しいタブ"
        title={nameWithKeys("新しいタブ", ["browser_new_tab"], keys)}
        onClick={() => run("browser_new_tab")}
      >
        <Plus />
      </button>
      <button
        type="button"
        className="mac-icon-button browser-new browser-new-more"
        aria-label="ほかの新しいタブ"
        title="新しい Full Session タブ、新しいシークレットタブ"
        aria-haspopup="menu"
        onClick={(event) => open(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          open(event.currentTarget);
        }}
      >
        <Caret />
      </button>
    </span>
  );
}

function Toolbar({
  browser,
  act,
  run,
  state,
  inFront,
  operated,
  blankWithKeys,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: PageHostAction) => void;
  readonly run: (command: PaneCommand) => void;
  readonly state: BrowserState;
  /** Its tab is the browser's in front: `Cmd+L` is its. */
  readonly inFront: boolean;
  /**
   * An Agent operates its page: what acts on the page (back, forward,
   * reload, the address, a comment, closing it) waits for the take-over,
   * as the page itself does (`OperatedGuard`).
   */
  readonly operated: boolean;
  /** Its tab is blank and its pane has the keys: they go to the address. */
  readonly blankWithKeys: boolean;
}) {
  const { bridge } = usePageHost();
  const keys = useKeysByLine();
  // Each button is its command, pressable exactly when the command would
  // do something on this pane's page (`browserCommandAvailable`), and its
  // tooltip names the keys in effect for it.
  const page = { ...browserPageFacts(browser), operated };
  const can = (command: BrowserCommandId) =>
    browserCommandAvailable(command, page);
  const named = (name: string, command: BrowserCommandId) =>
    nameWithKeys(name, [command], keys);
  // The address typed and not yet gone, and the tab whose address was
  // given until its page answers: each its tab's. The toolbar is its
  // pane's and stays across a switch; what was typed for one tab is not
  // another's.
  const tab = browser.activeTab;
  const [typed, setTyped] = useState<
    { readonly tab: number | undefined; readonly text: string } | undefined
  >(undefined);
  const draft =
    typed !== undefined && typed.tab === tab ? typed.text : undefined;
  const setDraft = useCallback(
    (text: string | undefined) => {
      setTyped(text === undefined ? undefined : { tab, text });
    },
    [tab],
  );
  const address = useRef<HTMLInputElement>(null);
  const toAddress = useCallback(() => {
    address.current?.focus();
    address.current?.select();
  }, []);
  useEffect(
    () =>
      bridge.onFocusAddress(() => {
        if (inFront) toAddress();
      }),
    [bridge, inFront, toAddress],
  );
  useEffect(() => {
    if (blankWithKeys) toAddress();
  }, [blankWithKeys, toAddress]);
  const active = browser.tabs.find((tab) => tab.id === browser.activeTab);
  // The keys back to the page: what was done in the toolbar is done, and a
  // key after it (Back again, a reload) is the page's. The address lets
  // go of them first: a field being typed in keeps them (`keyboard.ts`).
  const toPage = useCallback(() => {
    address.current?.blur();
    act({ kind: "focus-page" });
  }, [act]);
  // A blank tab's keys are its address's, until an address is given: the
  // page is on its way, and the keys are its.
  const [askedFor, setAskedFor] = useState<
    { readonly tab: number | undefined } | undefined
  >(undefined);
  const asked = askedFor !== undefined && askedFor.tab === tab;
  useEffect(() => {
    setAskedFor(undefined);
  }, [browser.url]);
  const blank = browser.url === "" || browser.url === "about:blank";
  const go = useCallback(() => {
    if (draft === undefined) return;
    act({ kind: "navigate", url: draft });
    setDraft(undefined);
    setAskedFor({ tab });
    toPage();
  }, [act, draft, setDraft, tab, toPage]);
  const then = (command: BrowserCommandId) => () => {
    run(command);
    toPage();
  };
  return (
    // A browser's keys, over the page and while the toolbar has them, are
    // the binding table's (`browser_*`, `model/browserCommands.ts`).
    <div className="browser-toolbar">
      <IconButton
        label={named("戻る", "browser_back")}
        disabled={!can("browser_back")}
        onClick={then("browser_back")}
      >
        <Chevron back />
      </IconButton>
      <IconButton
        label={named("進む", "browser_forward")}
        disabled={!can("browser_forward")}
        onClick={then("browser_forward")}
      >
        <Chevron />
      </IconButton>
      {browser.loading ? (
        <IconButton
          label={named("中止", "browser_stop")}
          disabled={!can("browser_stop")}
          onClick={then("browser_stop")}
        >
          <Cross />
        </IconButton>
      ) : (
        <IconButton
          label={named("再読み込み", "browser_reload")}
          disabled={!can("browser_reload")}
          onClick={then("browser_reload")}
        >
          <Reload />
        </IconButton>
      )}
      <label
        className="mac-field mac-field-box browser-address"
        data-incognito={active?.incognito ? "" : undefined}
        // Its key is told here, as a button's is: never on its face.
        title={named("アドレス", "browser_focus_address")}
      >
        {active?.incognito ? (
          <span
            className="browser-incognito"
            title={containerLabel(active).full}
          >
            <ContainerGlyph tab={active} />
            {containerLabel(active).short}
          </span>
        ) : null}
        <span className="mac-sr-only">アドレス</span>
        <input
          ref={address}
          // A blank tab: the keys placed on its pane are the address's
          // (`window/keyboard.ts`).
          data-focus-home={blank && !asked ? "" : undefined}
          value={draft ?? browser.url}
          disabled={!can("browser_focus_address")}
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => setDraft(undefined)}
          onKeyDown={(event) => {
            if (event.key === "Enter") go();
            if (event.key === "Escape") {
              setDraft(undefined);
              toPage();
            }
          }}
        />
      </label>
      <IconButton
        label={
          browser.comments?.picking === true
            ? named("選択をやめる", "browser_stop")
            : named("要素にコメント", "browser_pick_element")
        }
        pressed={browser.comments?.picking === true}
        disabled={!can("browser_pick_element")}
        onClick={() => run("browser_pick_element")}
      >
        <Pick />
      </IconButton>
      <IconButton
        label={named(
          "システムブラウザで開く",
          "browser_open_in_system_browser",
        )}
        disabled={!can("browser_open_in_system_browser")}
        onClick={() => run("browser_open_in_system_browser")}
      >
        <External />
      </IconButton>
      <Driving browser={browser} run={run} state={state} />
      <span className="browser-toolbar-end">
        <NewTabSplit run={run} />
      </span>
    </div>
  );
}

/** Who has the browser, said where the eye already is. */
function Driving({
  browser,
  run,
  state,
}: {
  readonly browser: BrowserChromeWire;
  /** Both of its buttons are `browser_take_over`, as its key is. */
  readonly run: (command: "browser_take_over") => void;
  readonly state: BrowserState;
}) {
  const keys = useKeysByLine();
  if (state === "operated") {
    return (
      <>
        <span className="browser-who" title={browser.lastAction}>
          <span className="browser-who-dot" />
          {browser.actor ?? "エージェント"} が操作中
        </span>
        <button
          type="button"
          className="browser-action"
          data-tone="accent"
          title={`${browser.actor ?? "エージェント"} が操作中${browser.lastAction === undefined ? "" : `: ${browser.lastAction}`}。${nameWithKeys("引き継ぐ", ["browser_take_over"], keys)}`}
          onClick={() => run("browser_take_over")}
        >
          <Hand />
          引き継ぐ
        </button>
      </>
    );
  }
  if (state === "asked" || state === "person") {
    return (
      <>
        <span className="browser-who">
          <span className="browser-who-dot" />
          {state === "asked" ? "あなたの操作待ち" : "あなたが操作中"}
        </span>
        <button
          type="button"
          className="browser-action"
          data-tone="waiting"
          title={`${state === "asked" ? "あなたの操作待ち" : "あなたが操作中"}。${nameWithKeys("返す", ["browser_take_over"], keys)}`}
          onClick={() => run("browser_take_over")}
        >
          <Give />
          返す
        </button>
      </>
    );
  }
  return null;
}

/** A site's host, as the person names it: `example.com`, not its origin. */
export function siteHost(origin: string): string {
  try {
    return new URL(origin).host || origin;
  } catch {
    return origin;
  }
}

/**
 * What a site, or a link to another app, asks the person — a permission,
 * a download from the site (今回だけ許可 / このサイトを常に許可 /
 * 許可しない), leaving for another app, a page's own dialog
 * (`DialogQuestion`): a float over the
 * top of the page, never a band above it. A question must not move what the
 * person is pointing at (a band pushed the page down, and the second click
 * at the same place met another link).
 */
function Question({
  prompt,
  act,
}: {
  readonly prompt: NonNullable<BrowserChromeWire["prompt"]>;
  readonly act: (action: PageHostAction) => void;
}) {
  if (prompt.kind === "dialog")
    return <DialogQuestion key={prompt.id} prompt={prompt} act={act} />;
  const download =
    prompt.kind === "permission" && prompt.permission === DOWNLOAD_PERMISSION;
  return (
    <div className="browser-note browser-question" role="alert">
      <div className="browser-note-text">
        {prompt.kind === "permission" &&
        prompt.permission === DOWNLOAD_PERMISSION ? (
          <>
            {prompt.origin === "" ? (
              "このページからのダウンロードを許可しますか？"
            ) : (
              <>
                <b>{siteHost(prompt.origin)}</b>{" "}
                からのダウンロードを許可しますか？
              </>
            )}
            {prompt.file === undefined ? null : (
              <span className="browser-question-url" title={prompt.file}>
                {prompt.file}
              </span>
            )}
          </>
        ) : prompt.kind === "permission" ? (
          <>
            <b>{prompt.origin}</b> が {prompt.permission} の使用を求めています。
          </>
        ) : (
          <>
            このリンクを DevHub の外で開きますか？
            {/* However long the link: wrapped anywhere, a few lines at most
                and the rest scrolled to, never wider than the question. */}
            <span className="browser-question-url" title={prompt.url}>
              {prompt.url}
            </span>
          </>
        )}
      </div>
      <Answers
        by={{
          cancel: (
            <button
              type="button"
              className="browser-action"
              onClick={() =>
                act({
                  kind: "answer-prompt",
                  id: prompt.id,
                  allow: false,
                  remember: false,
                })
              }
            >
              {prompt.kind === "external"
                ? "キャンセル"
                : download
                  ? "許可しない"
                  : "ブロック"}
            </button>
          ),
          alternative:
            prompt.kind === "permission" && prompt.keepable ? (
              <button
                type="button"
                className="browser-action"
                onClick={() =>
                  act({
                    kind: "answer-prompt",
                    id: prompt.id,
                    allow: true,
                    remember: true,
                  })
                }
              >
                {download ? "このサイトを常に許可" : "このサイトで許可"}
              </button>
            ) : undefined,
          default: (
            <button
              type="button"
              className="browser-action"
              data-tone="accent"
              onClick={() =>
                act({
                  kind: "answer-prompt",
                  id: prompt.id,
                  allow: true,
                  remember: false,
                })
              }
            >
              {prompt.kind === "permission" ? "今回だけ許可" : "開く"}
            </button>
          ),
        }}
      />
    </div>
  );
}

/**
 * A page's `alert`, `confirm` or `prompt`, or its ask to stay as it is
 * left (`beforeunload`), in the question float instead of a native box
 * (`main/browser/pageDialogs.ts`): the site, the page's words, a field for
 * a prompt, and its answers — OK alone for an alert, キャンセル and OK,
 * とどまる and 離れる. On an Agent's page the Agent may answer it as well;
 * whoever answers first answers it. Never given the keys: the page asked
 * by itself.
 */
function DialogQuestion({
  prompt,
  act,
}: {
  readonly prompt: BrowserDialogPromptWire;
  readonly act: (action: PageHostAction) => void;
}) {
  const [text, setText] = useState(prompt.defaultText ?? "");
  const answer = (allow: boolean) => {
    act({
      kind: "answer-prompt",
      id: prompt.id,
      allow,
      remember: false,
      ...(prompt.dialogType === "prompt" && allow ? { text } : {}),
    });
  };
  const leaving = prompt.dialogType === "beforeunload";
  return (
    <form
      className="browser-note browser-question browser-question-dialog"
      role="alert"
      onSubmit={(event) => {
        event.preventDefault();
        answer(true);
      }}
    >
      <div className="browser-note-text">
        {leaving ? (
          <>
            <b>{siteHost(prompt.origin)}</b>{" "}
            のページは、離れる前に確かめるよう求めています。入力した内容が失われるかもしれません。
            <span className="browser-question-who">
              離れるを選んだら、もう一度同じ操作をしてください
              (アドレスを入力していたなら DevHub が開き直します)。
            </span>
          </>
        ) : (
          <>
            <b>{siteHost(prompt.origin)}</b> のページからのメッセージ
            <span className="browser-question-message">{prompt.message}</span>
          </>
        )}
        {prompt.agent === undefined ? null : (
          <span className="browser-question-who">
            {prompt.agent} が操作中のページです。{prompt.agent}{" "}
            が答えることもできます。
          </span>
        )}
        {prompt.dialogType === "prompt" ? (
          <input
            aria-label="ページへの入力"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        ) : null}
      </div>
      <Answers
        by={{
          cancel:
            prompt.dialogType === "alert" ? undefined : (
              <button
                type="button"
                className="browser-action"
                onClick={() => answer(false)}
              >
                {leaving ? "とどまる" : "キャンセル"}
              </button>
            ),
          default: (
            <button type="submit" className="browser-action" data-tone="accent">
              {leaving ? "離れる" : "OK"}
            </button>
          ),
        }}
      />
    </form>
  );
}

/**
 * What the browser says about the tab in front, as its page notices
 * (`usePageNotices`): an Agent asking the person for something while the page
 * is the person's, and the download under way. The one field the ask
 * takes — why the person cannot — is drawn under the toolbar while it is
 * being written.
 */
function Notes({
  browser,
  act,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: PageHostAction) => void;
}) {
  const [words, setWords] = useState<string | undefined>(undefined);
  const actor = browser.actor ?? "エージェント";
  // One waiting for the person's answer is the question itself, not news.
  const download = browser.downloads
    .filter((one) => one.state === "progressing" && one.waiting !== true)
    .at(-1);
  usePageNotices("browser", [
    ...(browser.ask === undefined
      ? []
      : [
          {
            key: "ask",
            level: "info" as const,
            summary: `${actor} からの依頼: ${browser.ask}`,
            detail: `ページはあなたが操作中: 返すまで ${actor} は待機し、このブラウザでは何もしません。`,
            actions:
              words === undefined
                ? [
                    {
                      label: "できない…",
                      run: () => {
                        setWords("");
                      },
                    },
                  ]
                : [],
          },
        ]),
    ...(download === undefined
      ? []
      : [
          {
            key: `download:${download.id}`,
            level: "info" as const,
            summary: `${download.name} をダウンロード中${
              download.total > 0
                ? ` — ${String(Math.round((download.received / download.total) * 100))}%`
                : "…"
            }`,
          },
        ]),
  ]);
  if (browser.ask === undefined || words === undefined) return null;
  return (
    <form
      className="browser-note browser-note-form"
      onSubmit={(event) => {
        event.preventDefault();
        act({ kind: "decline", words });
        setWords(undefined);
      }}
    >
      <input
        autoFocus
        placeholder="できない理由（エージェントに伝える）"
        aria-label={`${actor} にできない理由を伝える`}
        value={words}
        onChange={(event) => setWords(event.target.value)}
      />
      <button
        type="button"
        className="browser-action"
        onClick={() => setWords(undefined)}
      >
        キャンセル
      </button>
      <button type="submit" className="browser-action">
        伝える
      </button>
    </form>
  );
}

/**
 * The person's comments on elements of the pages, under the toolbar
 * (`docs/browser.md`, "Comments on a page"): what picking says, each comment
 * numbered as its pin over the page with the element it is on and the
 * person's words, and Send. The words are this page's until they leave a
 * field (or are sent): main keeps them from there. Esc stops picking;
 * `field:submit` in a field sends.
 */
export function Comments({
  comments,
  act,
  run,
}: {
  readonly comments: BrowserCommentsWire;
  readonly act: (action: PageHostAction) => void;
  readonly run: (command: BrowserCommandId) => void;
}) {
  const keys = useKeysByLine();
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const list = useRef<HTMLOListElement>(null);
  const count = useRef(comments.items.length);
  // A new pick: the keys go to its words.
  useEffect(() => {
    const before = count.current;
    count.current = comments.items.length;
    if (comments.items.length <= before) return;
    list.current
      ?.querySelector<HTMLTextAreaElement>("li:last-child textarea")
      ?.focus();
  }, [comments.items.length]);
  const words = (id: string, comment: string) => drafts[id] ?? comment;
  const send = () => {
    act({
      kind: "comment-send",
      texts: comments.items.map((item) => ({
        id: item.id,
        text: words(item.id, item.comment),
      })),
    });
    setDrafts({});
  };
  const items = comments.items;
  return (
    <section
      className="browser-comments"
      aria-label="ページへのコメント"
      onKeyDown={(event) => {
        // The drawer's own Esc while picking, as a picker's: picking stops
        // (`browser_stop`, what `Esc` over the page runs).
        if (event.key === "Escape" && comments.picking) {
          event.preventDefault();
          run("browser_stop");
        }
      }}
    >
      {comments.picking ? (
        <div className="browser-comments-picking" role="status">
          <Pick />
          {comments.for === undefined ? (
            <span>
              ページの要素をクリックしてコメント。続けてクリックすると複数にコメントできます。
            </span>
          ) : (
            <span>
              {comments.for} に渡す要素をページでクリック:
              その要素が渡り、そこでコメントします。
            </span>
          )}
          <button
            type="button"
            className="browser-action"
            title={nameWithKeys(
              comments.for === undefined ? "選択をやめる" : "キャンセル",
              ["browser_stop"],
              keys,
            )}
            onClick={() => run("browser_stop")}
          >
            {comments.for === undefined ? "完了" : "キャンセル"}
          </button>
        </div>
      ) : null}
      {comments.note === undefined ? null : (
        <div
          className="browser-comments-note"
          data-tone={comments.note.tone}
          role={comments.note.tone === "error" ? "alert" : "status"}
        >
          {comments.note.text}
        </div>
      )}
      {items.length === 0 ? null : (
        <>
          <ol className="browser-comments-list" ref={list}>
            {items.map((item) => (
              <li
                key={item.id}
                className="browser-comment"
                data-where={item.where}
              >
                <span className="browser-comment-pin" aria-hidden="true">
                  {item.n}
                </span>
                <div className="browser-comment-body">
                  <div
                    className="browser-comment-element"
                    title={`${item.selector}\n${item.url}`}
                  >
                    <code>&lt;{item.tag}&gt;</code>
                    <span className="browser-comment-text">
                      {item.text === "" ? item.selector : item.text}
                    </span>
                    {item.where === "detached" ? (
                      <span
                        className="browser-comment-where"
                        data-where="detached"
                      >
                        現在はページ上にない
                      </span>
                    ) : item.where === "elsewhere" ? (
                      <span className="browser-comment-where">
                        場所: {item.title === "" ? item.url : item.title}
                      </span>
                    ) : null}
                  </div>
                  <textarea
                    rows={2}
                    aria-label={`コメント ${String(item.n)}`}
                    placeholder="ここをどう変える？"
                    value={words(item.id, item.comment)}
                    onChange={(event) => {
                      const text = event.target.value;
                      setDrafts((now) => ({ ...now, [item.id]: text }));
                    }}
                    onBlur={() => {
                      const text = drafts[item.id];
                      if (text !== undefined && text !== item.comment)
                        act({ kind: "comment-edit", id: item.id, text });
                    }}
                    onKeyDown={(event) => {
                      if (
                        submitsField(event.nativeEvent) &&
                        comments.to !== undefined
                      ) {
                        event.preventDefault();
                        send();
                      }
                    }}
                  />
                </div>
                <button
                  type="button"
                  className="mac-icon-button browser-comment-remove"
                  data-size="small"
                  aria-label={`コメント ${String(item.n)} を削除`}
                  title="このコメントを削除"
                  onClick={() => act({ kind: "comment-remove", id: item.id })}
                >
                  <Cross />
                </button>
              </li>
            ))}
          </ol>
          <div className="browser-comments-actions">
            <span className="browser-comments-to">
              {comments.to === undefined
                ? "このワークスペースには送信先のエージェントがいません"
                : `${String(items.length)} 件を ${comments.to} へ`}
            </span>
            <button
              type="button"
              className="browser-action"
              data-tone="accent"
              disabled={comments.to === undefined}
              title={`エージェントに送信 (${submitKeys()})`}
              onClick={send}
            >
              <Give />
              {comments.to ?? "エージェント"} に送信
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * The tab in front shows nothing — its navigation failed, or its renderer
 * went — and says so in the page's pane, with the one way back. Electron
 * draws neither case (no error page of Chromium's, no sad tab): left to
 * it, the area was white, or empty, with nothing to say why.
 */
function PageProblem({
  problem,
  run,
}: {
  readonly problem: BrowserPageProblemWire;
  readonly run: (command: BrowserCommandId) => void;
}) {
  // The surface's own failure (`SurfaceState`), in the page's place; its
  // one way back is its primary, under Return.
  const reload = { label: "再読み込み", run: () => run("browser_reload") };
  return problem.kind === "crashed" ? (
    <Failure
      summary="このページはクラッシュしました。"
      detail={`レンダラーが終了し（${problem.reason}）、表示できるものが残っていません。再読み込みすると再び開始します。`}
      actions={{ primary: reload }}
    />
  ) : (
    <Failure
      summary="このページを開けませんでした。"
      detail={`${problem.url} — ${problem.error} (${String(problem.code)})`}
      actions={{ primary: reload }}
    />
  );
}

function IconButton({
  label,
  disabled,
  pressed,
  onClick,
  children,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  /** A switch: whether it is on. */
  readonly pressed?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="mac-icon-button browser-icon"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const Chevron = ({ back }: { readonly back?: boolean }) => (
  <Svg>
    <path d={back ? "M10 3.5 5.5 8l4.5 4.5" : "M6 3.5 10.5 8 6 12.5"} />
  </Svg>
);
const Cross = () => (
  <Svg>
    <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />
  </Svg>
);
const Reload = () => (
  <Svg>
    <path d="M12.5 8a4.5 4.5 0 1 1-1.3-3.2" />
    <path d="M12.5 3v2.5H10" />
  </Svg>
);
const External = () => (
  <Svg>
    <path d="M9.5 3.5h3v3M12.5 3.5 7.5 8.5" />
    <path d="M11 9.5v2.5a.5.5 0 0 1-.5.5h-6.5a.5.5 0 0 1-.5-.5V5.5a.5.5 0 0 1 .5-.5H6.5" />
  </Svg>
);
const Plus = () => (
  <Svg>
    <path d="M8 3.5v9M3.5 8h9" />
  </Svg>
);
/** The split button's: smaller than a chevron, pointing down at its menu. */
const Caret = () => (
  <Svg>
    <path d="m5 6.5 3 3 3-3" />
  </Svg>
);
const Mask = () => (
  <Svg>
    <path d="M2.5 6.5c1.8-.6 3.6-.9 5.5-.9s3.7.3 5.5.9c0 2.4-1 4-2.6 4-1.2 0-1.6-1.1-2.9-1.1S6.3 10.5 5.1 10.5c-1.6 0-2.6-1.6-2.6-4Z" />
  </Svg>
);
/** A folder's local files' container: the folder, not a mask. */
const Folder = () => (
  <Svg>
    <path d="M2.5 4.5a1 1 0 0 1 1-1h2.8l1.4 1.5h4.8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1Z" />
  </Svg>
);
/** The glyph of a tab's container that is not the full session. */
function ContainerGlyph({ tab }: { readonly tab: ContainerFacts }) {
  return containerOf(tab).kind === "local" ? <Folder /> : <Mask />;
}
/** The element picker's: a pointer over a box. */
const Pick = () => (
  <Svg>
    <path d="M6.5 13.5h-3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v3" />
    <path d="m8 8 6 2.2-2.6.9-.9 2.6Z" />
  </Svg>
);
const Give = () => (
  <Svg>
    <path d="M3 8h9M9 4.5 12.5 8 9 11.5" />
  </Svg>
);
