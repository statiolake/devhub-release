/**
 * A tab of a Workspace's browser at its pane in the layout tree
 * (`main/pane/browserPages.ts`, `docs/browser.md`): the pane's own
 * chrome over the tab's webview, which is laid to this pane's page slot
 * (`PageSlot`, `webviewLayer.ts`). Several tabs may be on screen at once,
 * each in a pane of its own; the browser's tab in front is the one the
 * person last acted in (a press, a key in its pane selects it), and what is
 * the browser's whole — an Agent asking, a site asking, a download, the
 * comments — is drawn in that tab's pane.
 *
 * - **The toolbar**: Back, Forward, Reload (Stop while loading), the address
 *   (`Cmd+L`), the pick button, システムブラウザで開く, who drives, new tab
 *   ([+], and a chevron whose menu has New Full Session Tab and New
 *   Incognito Tab: `NewTabSplit`) and the tab's close (`Cmd+W`). While an
 *   Agent drives, the toolbar takes the accent and names it, with Take over (`Cmd+Q Cmd+T`); while it waits
 *   for the person, the waiting colour, with Hand back and what it asked
 *   under it. No border is drawn round the page.
 * - **A page that shows nothing**: its navigation failed or its renderer
 *   went. Its webview is not shown, and the pane says what happened in its
 *   pane, with Reload (`PageProblem`).
 * - **Comments on the page** (`Comments`): the pick button (`Cmd+Shift+C`)
 *   picks elements of the page in front; each pick is a comment in the
 *   drawer under the toolbar, numbered as its pin over the page, and Send
 *   delivers them all to the Workspace's Agent. Esc stops picking.
 * - **A blank tab** (a new one) puts the keys in its address.
 * - **What the Workspace's Agents may do with the browser** (its mode, Full ·
 *   Secret Only · Off) is the page's switch in the window's status bar, as
 *   the Orchestrator's run mode is its: the three side by side, the one in
 *   force filled, one press to change it (`useModeStatus`). It is about the
 *   Agents only: the person opens any container whatever it says.
 *
 * Closing the pane leaves the tab open (the picker shows it again);
 * closing the tab closes every pane of it.
 */

import { Answers } from "../components/shell/Answers";
import {
  containerLabel,
  containerOf,
  type ContainerFacts,
} from "../../model/browserContainer";
import { fitInnerTabs, groupColours, innerRuns } from "../../model/innerTabs";
import {
  BROWSER_FILE_SENDING,
  FILE_SENDING_LEAD,
} from "../../model/browserFiles";
import { useStatusItems, type StatusItem } from "../statusBar/registry";
import { useAgentAccessItems } from "../statusBar/agentAccess";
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
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type {
  BrowserChromeWire,
  BrowserCommentsWire,
  BrowserPageProblemWire,
  PageHostAction,
  PageHostWire,
} from "../../ipc/contract";
import { toAppError } from "../failure";
import { shellBridge } from "../window/bridge";
import { BrowserOverlay } from "./BrowserOverlay";
import { usePageHost } from "./pageHostBridge";
import { displayKeys } from "../../model/keyNotation";
import { nameWithKeys } from "../../model/keybindings";
import { useKeysByLine } from "../model/keysByLine";
import { documentModel } from "../model/documentModel";
import { SEND_KEY } from "../conversation/messageKeys";
import { browserKeyHint, browserKeyOf } from "../../model/browserKeys";

/**
 * A browser pane: its chrome round the tab it shows. Its region is the
 * pane's (`regionPage`): showing another tab changes `tab`, and the strip
 * and the toolbar stay.
 */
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
  /** Where its page is seen: the slot the webview layer lays it over (`slots.ts`). */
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
  const mode = useAgentAccessItems(side?.workspaceId, ["browser"], 1);
  useStatusItems(
    "browser-mode",
    side === undefined
      ? []
      : [...mode, fileSendingStatus(side.browser.fileSending, send)],
  );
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
      slot={slot}
    />
  );
}

/**
 * Whether a file an Agent names for a page is sent as the person approves
 * each time or as the Agent says, in the window's status bar beside the
 * mode (`BROWSER_FILE_SENDING`).
 */
export function fileSendingStatus(
  current: BrowserChromeWire["fileSending"],
  send: (action: PageHostAction) => void,
): StatusItem {
  const sending =
    BROWSER_FILE_SENDING.find((one) => one.sending === current) ??
    BROWSER_FILE_SENDING[0]!;
  return {
    id: "browser.file-sending",
    side: "right",
    order: 2,
    text: FILE_SENDING_LEAD,
    tooltip: `エージェントからページへのファイル送信: ${sending.label}。${sending.hint}`,
    choices: {
      popup: true,
      options: BROWSER_FILE_SENDING.map((one) => ({
        id: one.sending,
        label: one.label,
        tooltip: one.hint,
      })),
      chosen: current,
      choose: (id) => {
        const chosen = BROWSER_FILE_SENDING.find((one) => one.sending === id);
        if (chosen !== undefined)
          send({ kind: "browser-file-sending", sending: chosen.sending });
      },
    },
  };
}

/** A tab's pane as drawn, apart from the bridge: what tests draw. */
export function BrowserPane({
  workspaceId,
  browser,
  tab,
  focused,
  act,
  show,
  slot,
}: {
  readonly workspaceId: string;
  readonly browser: BrowserChromeWire;
  readonly tab: number;
  readonly focused: boolean;
  readonly act: (action: PageHostAction) => void;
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
          state={state}
          inFront={inFront}
          operated={own.actor !== undefined}
          blankWithKeys={
            focused && (own.url === "" || own.url === "about:blank")
          }
        />
        {inFront ? <Notes browser={browser} act={act} /> : null}
        {inFront && browser.comments !== undefined ? (
          <Comments comments={browser.comments} act={act} />
        ) : null}
      </div>
      <PageSlot slot={slot}>
        {problem !== undefined ? (
          <PageProblem problem={problem} act={act} />
        ) : inFront ? (
          <BrowserOverlay workspaceId={workspaceId} />
        ) : null}
        {problem === undefined && own.actor !== undefined ? (
          <OperatedGuard actor={own.actor} act={act} />
        ) : null}
        {inFront && browser.prompt !== undefined ? (
          <Question prompt={browser.prompt} act={act} />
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
 * Where the tab's page is seen: transparent, over the tab's webview, which
 * is laid to this element's rectangle (`webviewLayer.ts`). What it holds
 * instead of a page (a page that shows nothing) is drawn on the pane's
 * ground, over the webview.
 */
function PageSlot({
  slot,
  children,
}: {
  readonly slot: (element: HTMLElement | null) => void;
  readonly children: ReactNode;
}) {
  return (
    <div className="browser-page-slot" data-page-host-page="" ref={slot}>
      {children}
    </div>
  );
}

type BrowserState = "off" | "idle" | "operated" | "person" | "asked";

/** What the toolbar says, as one word: `data-state` on the area. */
export function browserState(browser: BrowserChromeWire): BrowserState {
  if (browser.mode === "off") return "off";
  if (browser.ask !== undefined) return "asked";
  if (browser.holder === "person") return "person";
  if (browser.operated) return "operated";
  return "idle";
}

/**
 * What the new-tab button's menu offers, past the plain new tab: a tab in
 * the full-session container (the kept profile), whatever the front tab's
 * is, and the next free secret container (`Cmd+Shift+N`).
 */
export const NEW_TAB_MENU = [
  {
    id: "full-session",
    label: "新しい Full Session タブ",
    action: { kind: "new-tab", incognito: false, container: 0 },
  },
  {
    id: "incognito",
    label: "新しいシークレットタブ",
    accelerator: "CommandOrControl+Shift+N",
    action: { kind: "new-tab", incognito: true },
  },
] as const satisfies readonly {
  readonly id: string;
  readonly label: string;
  readonly accelerator?: string;
  readonly action: PageHostAction;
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
  act,
}: {
  readonly act: (action: PageHostAction) => void;
}) {
  const open = (button: HTMLElement) => {
    const box = button.getBoundingClientRect();
    void shellBridge()
      .showContextMenu({
        items: NEW_TAB_MENU.map((item) => ({
          id: item.id,
          label: item.label,
          ...("accelerator" in item ? { accelerator: item.accelerator } : {}),
        })),
        at: { x: box.left, y: box.bottom },
      })
      .then((chosen) => {
        const item = NEW_TAB_MENU.find((one) => one.id === chosen);
        if (item !== undefined) act(item.action);
      })
      .catch((error: unknown) => shellBridge().raiseFailure(toAppError(error)));
  };
  return (
    <span className="browser-new-split">
      <button
        type="button"
        className="mac-icon-button browser-new"
        aria-label="新しいタブ"
        title={`新しいタブ (${browserKeyHint("newTab")})`}
        onClick={() => act({ kind: "new-tab", incognito: false })}
      >
        <Plus />
      </button>
      <button
        type="button"
        className="mac-icon-button browser-new browser-new-more"
        aria-label="ほかの新しいタブ"
        title={`新しい Full Session タブ、新しいシークレットタブ (${browserKeyHint("secretTab")})`}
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
  state,
  inFront,
  operated,
  blankWithKeys,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: PageHostAction) => void;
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
  const then = (action: PageHostAction) => () => {
    act(action);
    toPage();
  };
  return (
    // The keys over the page are main's (`BrowserHost.keys`); these are
    // the same one while the toolbar has them.
    <div
      className="browser-toolbar"
      onKeyDown={(event) => {
        if (domKey(event) === "systemBrowser") {
          event.preventDefault();
          act({ kind: "open-in-system-browser" });
        }
        if (pickKey(event)) {
          event.preventDefault();
          act({ kind: "comment-pick", on: browser.comments?.picking !== true });
        }
      }}
    >
      <IconButton
        label={`戻る (${browserKeyHint("back")})`}
        disabled={operated || !browser.canGoBack}
        onClick={then({ kind: "back" })}
      >
        <Chevron back />
      </IconButton>
      <IconButton
        label={`進む (${browserKeyHint("forward")})`}
        disabled={operated || !browser.canGoForward}
        onClick={then({ kind: "forward" })}
      >
        <Chevron />
      </IconButton>
      {browser.loading ? (
        <IconButton
          label="中止 (Esc)"
          disabled={operated}
          onClick={then({ kind: "stop" })}
        >
          <Cross />
        </IconButton>
      ) : (
        <IconButton
          label={`再読み込み (${browserKeyHint("reload")})`}
          disabled={operated}
          onClick={then({ kind: "reload" })}
        >
          <Reload />
        </IconButton>
      )}
      <label
        className="mac-field browser-address"
        data-incognito={active?.incognito ? "" : undefined}
        // Its key is told here, as a button's is: never on its face.
        title={`アドレス (${browserKeyHint("address")})`}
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
          disabled={operated}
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
            ? `選択をやめる (${displayKeys("⎋")})`
            : `要素にコメント (${browserKeyHint("comment")})`
        }
        pressed={browser.comments?.picking === true}
        disabled={operated || !/^https?:\/\//iu.test(browser.url)}
        onClick={() =>
          act({ kind: "comment-pick", on: browser.comments?.picking !== true })
        }
      >
        <Pick />
      </IconButton>
      <IconButton
        label={`システムブラウザで開く (${browserKeyHint("systemBrowser")})`}
        disabled={browser.url === "" || browser.url.startsWith("about:")}
        onClick={() => act({ kind: "open-in-system-browser" })}
      >
        <External />
      </IconButton>
      <Driving browser={browser} act={act} state={state} />
      <span className="browser-toolbar-end">
        <NewTabSplit act={act} />
        <IconButton
          label={`タブを閉じる (${browserKeyHint("closeTab")})`}
          disabled={operated}
          onClick={() => {
            if (browser.activeTab !== undefined)
              act({ kind: "close-tab", id: browser.activeTab });
          }}
        >
          <Cross />
        </IconButton>
      </span>
    </div>
  );
}

/** Who has the browser, said where the eye already is. */
function Driving({
  browser,
  act,
  state,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: PageHostAction) => void;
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
          onClick={() => act({ kind: "take-over" })}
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
          onClick={() => act({ kind: "hand-back" })}
        >
          <Give />
          返す
        </button>
      </>
    );
  }
  return null;
}

/**
 * A page an Agent operates takes none of the person's pointer: this lies
 * over it in the slot and takes every press, scroll and drag, so the page
 * hears none and nothing is handed over (its keys are kept from it in main,
 * `WorkspaceBrowserImpl`). Reaching for the page shows, at its foot, who has
 * it and the one way in: 引き継ぐ, the take-over.
 */
export function OperatedGuard({
  actor,
  act,
}: {
  readonly actor: string;
  readonly act: (action: PageHostAction) => void;
}) {
  const keys = useKeysByLine();
  return (
    <div className="browser-guard">
      <div className="browser-note browser-guard-note">
        <div className="browser-note-text">
          {actor} が操作中です。ページを操作するには引き継いでください。
        </div>
        <button
          type="button"
          className="browser-action"
          data-tone="accent"
          title={nameWithKeys("引き継ぐ", ["browser_take_over"], keys)}
          onClick={() => act({ kind: "take-over" })}
        >
          <Hand />
          引き継ぐ
        </button>
      </div>
    </div>
  );
}

/**
 * What a site, or a link to another app, asks the person: a float over the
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
  return (
    <div className="browser-note browser-question" role="alert">
      <div className="browser-note-text">
        {prompt.kind === "permission" ? (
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
              {prompt.kind === "permission" ? "ブロック" : "キャンセル"}
            </button>
          ),
          alternative:
            prompt.kind === "permission" ? (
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
                このサイトで許可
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

/** What the browser says under the toolbar: an Agent asking, a download. */
function Notes({
  browser,
  act,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: PageHostAction) => void;
}) {
  const [words, setWords] = useState<string | undefined>(undefined);
  return (
    <>
      {browser.ask === undefined ? null : (
        <div className="browser-note" data-tone="waiting" role="alert">
          <div className="browser-note-text">
            <b>{browser.actor ?? "エージェント"} からの依頼:</b> {browser.ask}
            <small>
              ページはあなたが操作中: 返すまで {browser.actor ?? "エージェント"}{" "}
              は待機し、このブラウザでは何もしません。
            </small>
          </div>
          {words === undefined ? (
            <button
              type="button"
              className="browser-action"
              onClick={() => setWords("")}
            >
              できない…
            </button>
          ) : (
            <form
              className="browser-note-form"
              onSubmit={(event) => {
                event.preventDefault();
                act({ kind: "decline", words });
                setWords(undefined);
              }}
            >
              <input
                autoFocus
                placeholder="できない理由（エージェントに伝える）"
                value={words}
                onChange={(event) => setWords(event.target.value)}
              />
              <button type="submit" className="browser-action">
                伝える
              </button>
            </form>
          )}
        </div>
      )}
      {browser.downloads
        .filter((one) => one.state === "progressing")
        .slice(-1)
        .map((one) => (
          <div key={one.id} className="browser-note">
            <div className="browser-note-text">
              <b>{one.name}</b> をダウンロード中
              {one.total > 0
                ? ` — ${String(Math.round((one.received / one.total) * 100))}%`
                : "…"}
            </div>
          </div>
        ))}
    </>
  );
}

/** `Cmd+Shift+C` (Ctrl off the Mac): pick an element, as a browser's own picker. */
/** Which of the browser's keys a key in the pane's own chrome is (`browserKeys.ts`). */
function domKey(event: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}) {
  return browserKeyOf({
    key: event.key,
    meta: event.metaKey,
    control: event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
  });
}

function pickKey(event: KeyboardEvent | React.KeyboardEvent): boolean {
  return domKey(event) === "comment";
}

/**
 * The person's comments on elements of the pages, under the toolbar
 * (`docs/browser.md`, "Comments on a page"): what picking says, each comment
 * numbered as its pin over the page with the element it is on and the
 * person's words, and Send. The words are this page's until they leave a
 * field (or are sent): main keeps them from there. Esc stops picking;
 * `Cmd+Return` in a field sends.
 */
export function Comments({
  comments,
  act,
}: {
  readonly comments: BrowserCommentsWire;
  readonly act: (action: PageHostAction) => void;
}) {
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
        if (event.key === "Escape" && comments.picking) {
          event.preventDefault();
          act({ kind: "comment-pick", on: false });
        } else if (pickKey(event)) {
          event.preventDefault();
          act({ kind: "comment-pick", on: !comments.picking });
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
            title={
              comments.for === undefined
                ? "選択をやめる (Esc)"
                : "キャンセル (Esc)"
            }
            onClick={() => act({ kind: "comment-pick", on: false })}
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
                        event.key === "Enter" &&
                        (event.metaKey || event.ctrlKey) &&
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
              title={`エージェントに送信 (${SEND_KEY})`}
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
  act,
}: {
  readonly problem: BrowserPageProblemWire;
  readonly act: (action: PageHostAction) => void;
}) {
  return (
    <div className="side-empty browser-problem" role="alert">
      {problem.kind === "crashed" ? (
        <>
          <p className="browser-problem-title">
            このページはクラッシュしました
          </p>
          <p>
            レンダラーが終了し（{problem.reason}
            ）、表示できるものが残っていません。再読み込みすると再び開始します。
          </p>
        </>
      ) : (
        <>
          <p className="browser-problem-title">このページを開けませんでした</p>
          <p className="browser-problem-url">{problem.url}</p>
          <p>
            <code>{problem.error}</code> ({problem.code})
          </p>
        </>
      )}
      <div className="side-empty-actions">
        <button
          type="button"
          className="browser-action"
          data-tone="accent"
          // The keys are this page's while the tab shows nothing: on the
          // one thing to do.
          autoFocus
          onClick={() => act({ kind: "reload" })}
        >
          <Reload />
          再読み込み
        </button>
      </div>
    </div>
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

function Svg({ children }: { readonly children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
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
const Hand = () => (
  <Svg>
    <path d="M5 8V3.8a1 1 0 0 1 2 0V7m0-3.7a1 1 0 0 1 2 0V7m0-2.8a1 1 0 0 1 2 0V8m0-2a1 1 0 0 1 2 0v4a4.5 4.5 0 0 1-8.2 2.6L3 9.8a1 1 0 0 1 1.6-1.2L5 9" />
  </Svg>
);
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
