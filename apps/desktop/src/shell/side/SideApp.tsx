/**
 * A Workspace's right area beside a full Agent (`model/sideArea.ts`,
 * `docs/browser.md`).
 *
 * This page is the area's own chrome, and main lays the rest over it: on
 * Terminal the Workspace's terminal page under the strip, on Browser the
 * tab in front under the strip and the toolbar. So everything here is the
 * top of the area — and, where nothing is laid over it, the empty states.
 *
 * - **The strip**: Terminal, Browser and Review (`ReviewTab.tsx`), drawn like the Orchestrator
 *   screen's (`orchestrator.css`), the arrows moving between them as there.
 *   `Cmd+Q Cmd+V` switches them from anywhere. At its right end, the
 *   switch for Agents' access — off by default — whichever tab is selected
 *   and whether or not the browser has a tab open.
 * - **The browser's tabs**: one row, each tab its title, an incognito tab
 *   marked, the Agent acting on one named on it. New tab and new incognito
 *   tab at its end. `Ctrl+Tab` walks them and `Cmd+W` closes the one in
 *   front (main answers those over the page); with the keys in the row,
 *   `←` / `→` walk them and `Alt+←` / `Alt+→` move the tab, as a drag does.
 * - **A page that shows nothing**: its navigation failed or its renderer
 *   went. Main keeps the tab's view out of the page's place, and this page
 *   says what happened there, with Reload (`PageProblem`).
 * - **The toolbar**: Back, Forward, Reload (Stop while loading), the address
 *   (`Cmd+L`). While an
 *   Agent drives, the toolbar takes the accent and names it, with Take over
 *   (`Cmd+Q Cmd+T`); while it waits for the person, the waiting colour, with
 *   Hand back and what it asked under it. No border is drawn round the page.
 *
 * The chrome's height is measured and said to main, which lays the
 * browser's page under it to the pixel (`reportChromeHeight`).
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type {
  BrowserChromeWire,
  BrowserPageProblemWire,
  BrowserTabWire,
  SideAction,
  SideWire,
} from "../../ipc/contract";
import { dropIndex, gapOver, stepIndex } from "./tabOrder";
import { toAppError } from "../failure";
import { devhub } from "./client";
import { ReviewTab } from "./ReviewTab";

const TABS = [
  { tab: "terminal", label: "Terminal" },
  { tab: "browser", label: "Browser" },
  { tab: "review", label: "Review" },
  { tab: "editor", label: "Editor" },
] as const;

export function SideApp() {
  const [side, setSide] = useState<SideWire | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const off = devhub().onSide((next) => {
      if (live) setSide(next);
    });
    void devhub()
      .getSide()
      .then((first) => {
        if (live) setSide((now) => now ?? first);
      })
      .catch((error: unknown) => devhub().raiseFailure(toAppError(error)));
    return () => {
      live = false;
      off();
    };
  }, []);
  if (side === undefined) return null;
  return <SideArea side={side} act={act} />;
}

function act(action: SideAction): void {
  void devhub()
    .act(action)
    .catch((error: unknown) => devhub().raiseFailure(toAppError(error)));
}

/** The area as drawn, apart from the bridge: what the harness and tests draw. */
export function SideArea({
  side,
  act,
  onChromeHeight,
}: {
  readonly side: SideWire;
  readonly act: (action: SideAction) => void;
  readonly onChromeHeight?: (height: number) => void;
}) {
  const chrome = useRef<HTMLDivElement>(null);
  const report = onChromeHeight ?? reportHeight;
  useLayoutEffect(() => {
    const element = chrome.current;
    if (!element) return;
    const say = () => report(element.getBoundingClientRect().height);
    say();
    const observer = new ResizeObserver(say);
    observer.observe(element);
    return () => observer.disconnect();
  }, [report]);
  const browser = side.browser;
  const state = browserState(browser);
  const problem = browser.tabs.find(
    (tab) => tab.id === browser.activeTab,
  )?.problem;
  return (
    <div className="side" data-tab={side.tab} data-state={state}>
      <div className="side-chrome" ref={chrome}>
        <Strip side={side} act={act} state={state} />
        {side.tab === "browser" ? (
          <>
            <div className="browser-head">
              <BrowserTabs browser={browser} act={act} />
              {browser.tabs.length === 0 ? null : (
                <Toolbar browser={browser} act={act} state={state} />
              )}
            </div>
            <Notes browser={browser} act={act} />
          </>
        ) : null}
      </div>
      {side.tab === "browser" && browser.tabs.length === 0 ? (
        <Empty act={act} />
      ) : null}
      {side.tab === "browser" && problem !== undefined ? (
        <PageProblem problem={problem} act={act} />
      ) : null}
      {side.tab === "review" ? <ReviewTab /> : null}
      {side.tab === "terminal" && !side.terminal ? (
        <div className="side-empty">
          <p>The workspace&apos;s terminal is starting…</p>
        </div>
      ) : null}
    </div>
  );
}

function reportHeight(height: number): void {
  devhub().reportChromeHeight(height);
}

type BrowserState = "off" | "idle" | "driving" | "person" | "asked";

/** What the toolbar says, as one word: `data-state` on the area. */
export function browserState(browser: BrowserChromeWire): BrowserState {
  if (browser.mode === "off") return "off";
  if (browser.ask !== undefined) return "asked";
  if (browser.holder === "person") return "person";
  if (browser.driving) return "driving";
  return "idle";
}

function Strip({
  side,
  act,
  state,
}: {
  readonly side: SideWire;
  readonly act: (action: SideAction) => void;
  readonly state: BrowserState;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const unviewed = useUnviewed();
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = TABS.findIndex((one) => one.tab === side.tab);
    const next = TABS[(index + 1) % TABS.length]!;
    act({ kind: "show-tab", tab: next.tab });
    buttons.current[(index + 1) % TABS.length]?.focus();
  };
  return (
    <header className="side-strip">
      <div
        className="side-tabs"
        role="tablist"
        aria-label="Right area"
        onKeyDown={onKey}
      >
        {TABS.map((one, index) => (
          <button
            key={one.tab}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="tab"
            className="side-tab"
            aria-selected={side.tab === one.tab}
            tabIndex={side.tab === one.tab ? 0 : -1}
            title={
              one.tab === "browser"
                ? "Browser (Cmd+Q Cmd+V)"
                : one.tab === "review"
                  ? "Review: the workspace's changes and your comments (Cmd+Q Cmd+R)"
                  : "Terminal (Cmd+Q Cmd+J)"
            }
            onClick={() => act({ kind: "show-tab", tab: one.tab })}
          >
            {one.label}
            {one.tab === "review" && unviewed > 0 ? (
              <span
                className="side-tab-count"
                aria-label={`${String(unviewed)} files to review`}
              >
                {unviewed}
              </span>
            ) : null}
            {one.tab === "browser" &&
            (state === "driving" || state === "asked") ? (
              <span
                className="side-tab-dot"
                data-state={state}
                aria-label={
                  state === "asked"
                    ? "an agent is waiting for you"
                    : "an agent is driving"
                }
              />
            ) : null}
          </button>
        ))}
      </div>
      {side.tab === "browser" ? (
        <BrowserModeSelect browser={side.browser} act={act} />
      ) : null}
    </header>
  );
}

/** What a dragged browser tab carries: its id, under a type nothing else reads. */
const TAB_DRAG_TYPE = "application/x-devhub-browser-tab";

/** A tab being dragged, and the gap the pointer is over. */
interface TabDrag {
  readonly id: number;
  readonly from: number;
  readonly gap?: number;
}

function BrowserTabs({
  browser,
  act,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: SideAction) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<TabDrag | undefined>(undefined);
  // The tab the keys follow once main has said where it went: by its id,
  // which it keeps wherever it lands.
  const follow = useRef<number | undefined>(undefined);
  useEffect(() => {
    const id = follow.current;
    if (id === undefined) return;
    follow.current = undefined;
    row.current
      ?.querySelector<HTMLElement>(`[data-tab-id="${String(id)}"]`)
      ?.focus();
  }, [browser.tabs, browser.activeTab]);
  const tabs = browser.tabs;
  const onKey = (event: KeyboardEvent) => {
    const at = tabs.findIndex(
      (tab) =>
        String(tab.id) === (event.target as HTMLElement).dataset["tabId"],
    );
    if (at < 0 || event.metaKey || event.ctrlKey) return;
    const tab = tabs[at]!;
    if (event.altKey) {
      // Alt moves the tab instead of moving to the next: the drag, under
      // a key, so the strip is arranged without a mouse.
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const to = stepIndex(at, event.key === "ArrowLeft" ? -1 : 1, tabs.length);
      if (to === undefined) return;
      follow.current = tab.id;
      act({ kind: "move-tab", id: tab.id, index: to });
      return;
    }
    const next =
      event.key === "ArrowLeft"
        ? tabs[(at + tabs.length - 1) % tabs.length]
        : event.key === "ArrowRight"
          ? tabs[(at + 1) % tabs.length]
          : event.key === "Home"
            ? tabs[0]
            : event.key === "End"
              ? tabs.at(-1)
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    follow.current = next.id;
    act({ kind: "select-tab", id: next.id });
  };
  const target =
    drag?.gap === undefined ? undefined : dropIndex(drag.from, drag.gap);
  const drop = () => {
    if (drag !== undefined && target !== undefined)
      act({ kind: "move-tab", id: drag.id, index: target });
    setDrag(undefined);
  };
  return (
    <div
      ref={row}
      className="browser-tabs"
      role="tablist"
      aria-label="Browser tabs"
      data-reordering={drag === undefined ? undefined : ""}
      onKeyDown={onKey}
      onDragOver={(event) => {
        if (drag === undefined) return;
        event.preventDefault();
        // Past the last tab — the buttons, the row's empty end — is the
        // end of the strip.
        if (event.target === event.currentTarget)
          setDrag({ ...drag, gap: tabs.length });
      }}
      onDrop={(event) => {
        event.preventDefault();
        drop();
      }}
    >
      {tabs.map((tab, index) => (
        <BrowserTab
          key={tab.id}
          tab={tab}
          index={index}
          active={tab.id === browser.activeTab}
          act={act}
          dragging={drag?.id === tab.id}
          dropBefore={target !== undefined && drag?.gap === index}
          dropAfter={
            target !== undefined &&
            drag?.gap === tabs.length &&
            index === tabs.length - 1
          }
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            // A type of DevHub's own: dropped on the page or an Agent's
            // input, a tab inserts nothing there.
            event.dataTransfer.setData(TAB_DRAG_TYPE, String(tab.id));
            setDrag({ id: tab.id, from: index });
          }}
          onDragOver={(event) => {
            if (drag === undefined) return;
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect = "move";
            const box = event.currentTarget.getBoundingClientRect();
            const gap = gapOver(index, box, event.clientX);
            if (gap !== drag.gap) setDrag({ ...drag, gap });
          }}
          onDragEnd={() => setDrag(undefined)}
        />
      ))}
      <button
        type="button"
        className="browser-new"
        aria-label="New tab"
        title="New tab (Cmd+T)"
        onClick={() => act({ kind: "new-tab", incognito: false })}
      >
        <Plus />
      </button>
      <button
        type="button"
        className="browser-new"
        aria-label="New secret container"
        title="New secret container (1, 2, 3 …): a profile of its own, nothing of it kept (Cmd+Shift+N)"
        onClick={() => act({ kind: "new-tab", incognito: true })}
      >
        <Mask />
      </button>
      <button
        type="button"
        className="browser-new browser-full"
        aria-label="New full-session tab"
        title="New tab in the full-session container (the kept profile)"
        onClick={() => act({ kind: "new-tab", incognito: false, container: 0 })}
      >
        + Full
      </button>
    </div>
  );
}

/** What a tab's problem is, in a few words: on its tooltip and over the page's place. */
function problemWords(problem: BrowserPageProblemWire): string {
  return problem.kind === "crashed"
    ? `the page crashed (${problem.reason})`
    : `could not open the page: ${problem.error}`;
}

function BrowserTab({
  tab,
  index,
  active,
  act,
  dragging,
  dropBefore,
  dropAfter,
  onDragStart,
  onDragOver,
  onDragEnd,
}: {
  readonly tab: BrowserTabWire;
  readonly index: number;
  readonly active: boolean;
  readonly act: (action: SideAction) => void;
  readonly dragging: boolean;
  readonly dropBefore: boolean;
  readonly dropAfter: boolean;
  readonly onDragStart: (event: React.DragEvent<HTMLDivElement>) => void;
  readonly onDragOver: (event: React.DragEvent<HTMLDivElement>) => void;
  readonly onDragEnd: () => void;
}) {
  const title = tab.title.length > 0 ? tab.title : tab.url || "New tab";
  return (
    <div
      className="browser-tab"
      role="tab"
      aria-selected={active}
      data-tab-id={tab.id}
      data-incognito={tab.incognito ? "" : undefined}
      data-problem={tab.problem === undefined ? undefined : tab.problem.kind}
      data-dragging={dragging ? "" : undefined}
      data-drop-before={dropBefore ? "" : undefined}
      data-drop-after={dropAfter ? "" : undefined}
      draggable
      tabIndex={active ? 0 : -1}
      title={`${String(index)} · ${title}${tab.incognito ? ` (secret container ${String(tab.container)})` : ""}${tab.problem === undefined ? "" : ` — ${problemWords(tab.problem)}`}${tab.actor === undefined ? "" : ` — ${tab.actor} is acting on it`} (Alt+← / Alt+→ moves it)`}
      onClick={() => act({ kind: "select-tab", id: tab.id })}
      onAuxClick={(event) => {
        if (event.button === 1) act({ kind: "close-tab", id: tab.id });
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ")
          act({ kind: "select-tab", id: tab.id });
      }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
    >
      {tab.incognito ? (
        <>
          <Mask />
          <span className="browser-tab-container">{tab.container}</span>
        </>
      ) : (
        <span
          className="browser-tab-dot"
          data-loading={tab.loading ? "" : undefined}
        />
      )}
      <span className="browser-tab-title">{title}</span>
      {tab.actor === undefined ? null : (
        <span className="browser-tab-actor">{tab.actor}</span>
      )}
      <button
        type="button"
        className="browser-tab-close"
        aria-label={`Close ${title}`}
        title="Close tab (Cmd+W)"
        tabIndex={-1}
        onClick={(event) => {
          event.stopPropagation();
          act({ kind: "close-tab", id: tab.id });
        }}
      >
        <Cross />
      </button>
    </div>
  );
}

function Toolbar({
  browser,
  act,
  state,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: SideAction) => void;
  readonly state: BrowserState;
}) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const address = useRef<HTMLInputElement>(null);
  useEffect(
    () =>
      devhub().onFocusAddress(() => {
        address.current?.focus();
        address.current?.select();
      }),
    [],
  );
  const active = browser.tabs.find((tab) => tab.id === browser.activeTab);
  const go = useCallback(() => {
    if (draft === undefined) return;
    act({ kind: "navigate", url: draft });
    setDraft(undefined);
    act({ kind: "focus-page" });
  }, [act, draft]);
  return (
    // The keys over the page are main's (`BrowserHost.keys`); these are
    // the same one while the toolbar has them.
    <div
      className="browser-toolbar"
      onKeyDown={(event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          event.shiftKey &&
          !event.altKey &&
          event.key.toLowerCase() === "o"
        ) {
          event.preventDefault();
          act({ kind: "open-in-system-browser" });
        }
      }}
    >
      <IconButton
        label="Back (Cmd+[)"
        disabled={!browser.canGoBack}
        onClick={() => act({ kind: "back" })}
      >
        <Chevron back />
      </IconButton>
      <IconButton
        label="Forward (Cmd+])"
        disabled={!browser.canGoForward}
        onClick={() => act({ kind: "forward" })}
      >
        <Chevron />
      </IconButton>
      {browser.loading ? (
        <IconButton label="Stop (Esc)" onClick={() => act({ kind: "stop" })}>
          <Cross />
        </IconButton>
      ) : (
        <IconButton
          label="Reload (Cmd+R)"
          onClick={() => act({ kind: "reload" })}
        >
          <Reload />
        </IconButton>
      )}
      <label
        className="browser-address"
        data-incognito={active?.incognito ? "" : undefined}
      >
        {active?.incognito ? (
          <span
            className="browser-incognito"
            title="Secret container: nothing of this tab is kept"
          >
            <Mask />
            Secret {active.container}
          </span>
        ) : null}
        <span className="visually-hidden">Address (Cmd+L)</span>
        <input
          ref={address}
          value={draft ?? browser.url}
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => setDraft(undefined)}
          onKeyDown={(event) => {
            if (event.key === "Enter") go();
            if (event.key === "Escape") {
              setDraft(undefined);
              act({ kind: "focus-page" });
            }
          }}
        />
      </label>
      <IconButton
        label="システムブラウザで開く (Cmd+Shift+O)"
        disabled={browser.url === "" || browser.url.startsWith("about:")}
        onClick={() => act({ kind: "open-in-system-browser" })}
      >
        <External />
      </IconButton>
      <Driving browser={browser} act={act} state={state} />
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
  readonly act: (action: SideAction) => void;
  readonly state: BrowserState;
}) {
  if (state === "driving") {
    return (
      <>
        <span className="browser-who" title={browser.lastAction}>
          <span className="browser-who-dot" />
          {browser.actor ?? "An agent"} is driving
        </span>
        <button
          type="button"
          className="browser-action"
          data-tone="accent"
          title={`${browser.actor ?? "An agent"} is driving${browser.lastAction === undefined ? "" : `: ${browser.lastAction}`}. Take over (Cmd+Q Cmd+T)`}
          onClick={() => act({ kind: "take-over" })}
        >
          <Hand />
          Take over <kbd>⌘Q ⌘T</kbd>
        </button>
      </>
    );
  }
  if (state === "asked" || state === "person") {
    return (
      <>
        <span className="browser-who">
          <span className="browser-who-dot" />
          {state === "asked" ? "Waiting for you" : "You have it"}
        </span>
        <button
          type="button"
          className="browser-action"
          data-tone="waiting"
          title={`${state === "asked" ? "Waiting for you" : "You have it"}. Hand back (Cmd+Q Cmd+T)`}
          onClick={() => act({ kind: "hand-back" })}
        >
          <Give />
          Hand back <kbd>⌘Q ⌘T</kbd>
        </button>
      </>
    );
  }
  return null;
}

const MODES = [
  { mode: "full", label: "Full Access" },
  { mode: "secret", label: "Secret Containers Only" },
  { mode: "off", label: "OFF" },
] as const;

/**
 * What this Workspace's Agents may do with the browser — and nothing about
 * the person, who opens any container whatever it says. At the right end of
 * the area's tab row, only while the browser is the tab in front.
 */
function BrowserModeSelect({
  browser,
  act,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: SideAction) => void;
}) {
  return (
    <label
      className="browser-mode-label"
      title="What Agents may do with this browser. You can always open any container yourself. Full Access: Agents may use every tab, the full session (your kept sign-ins) too. Secret Containers Only: Agents get secret containers and cannot see or touch the full session. OFF: Agents are stopped at once; every tab stays as it is."
    >
      Agents
      <select
        className="browser-mode"
        aria-label="Agents' access to the browser"
        value={browser.mode}
        onChange={(event) => {
          const next = MODES.find((one) => one.mode === event.target.value);
          if (next !== undefined)
            act({ kind: "browser-mode", mode: next.mode });
        }}
      >
        {MODES.map((one) => (
          <option key={one.mode} value={one.mode}>
            {one.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** What the browser says under the toolbar: an Agent asking, a site asking, a download. */
function Notes({
  browser,
  act,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: SideAction) => void;
}) {
  const [words, setWords] = useState<string | undefined>(undefined);
  const prompt = browser.prompt;
  return (
    <>
      {browser.ask === undefined ? null : (
        <div className="browser-note" data-tone="waiting" role="alert">
          <div className="browser-note-text">
            <b>{browser.actor ?? "The agent"} asks:</b> {browser.ask}
            <small>
              The page is yours: {browser.actor ?? "the agent"} waits and does
              nothing in this browser until you hand it back.
            </small>
          </div>
          {words === undefined ? (
            <button
              type="button"
              className="browser-action"
              onClick={() => setWords("")}
            >
              Can&apos;t do it…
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
                placeholder="Why not, for the agent"
                value={words}
                onChange={(event) => setWords(event.target.value)}
              />
              <button type="submit" className="browser-action">
                Tell it
              </button>
            </form>
          )}
        </div>
      )}
      {prompt === undefined ? null : (
        <div className="browser-note" role="alert">
          <div className="browser-note-text">
            {prompt.kind === "permission" ? (
              <>
                <b>{prompt.origin}</b> wants to use your {prompt.permission}.
              </>
            ) : (
              <>
                Open <b>{prompt.url}</b> outside DevHub?
              </>
            )}
          </div>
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
            {prompt.kind === "permission" ? "Block" : "Cancel"}
          </button>
          {prompt.kind === "permission" ? (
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
              Allow on this site
            </button>
          ) : null}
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
            {prompt.kind === "permission" ? "Allow once" : "Open"}
          </button>
        </div>
      )}
      {browser.downloads
        .filter((one) => one.state === "progressing")
        .slice(-1)
        .map((one) => (
          <div key={one.id} className="browser-note">
            <div className="browser-note-text">
              Downloading <b>{one.name}</b>
              {one.total > 0
                ? ` — ${String(Math.round((one.received / one.total) * 100))}%`
                : "…"}
            </div>
          </div>
        ))}
    </>
  );
}

/** No tab open: the two ways to open one. */
function Empty({ act }: { readonly act: (action: SideAction) => void }) {
  return (
    <div className="side-empty">
      <p>No tabs open in this workspace&apos;s browser.</p>
      <div className="side-empty-actions">
        <button
          type="button"
          className="browser-action"
          data-tone="accent"
          onClick={() => act({ kind: "new-tab", incognito: false })}
        >
          <Plus />
          New tab
        </button>
        <button
          type="button"
          className="browser-action"
          onClick={() => act({ kind: "new-tab", incognito: true })}
        >
          <Mask />
          New secret container
        </button>
      </div>
    </div>
  );
}

/**
 * The tab in front shows nothing — its navigation failed, or its renderer
 * went — and says so in the page's place, with the one way back. Electron
 * draws neither case (no error page of Chromium's, no sad tab): left to
 * it, the area was white, or empty, with nothing to say why.
 */
function PageProblem({
  problem,
  act,
}: {
  readonly problem: BrowserPageProblemWire;
  readonly act: (action: SideAction) => void;
}) {
  return (
    <div className="side-empty browser-problem" role="alert">
      {problem.kind === "crashed" ? (
        <>
          <p className="browser-problem-title">This page crashed</p>
          <p>
            Its renderer went ({problem.reason}), and nothing of the page is
            left to show. Reloading starts it again.
          </p>
        </>
      ) : (
        <>
          <p className="browser-problem-title">This page could not be opened</p>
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
          Reload
        </button>
      </div>
    </div>
  );
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="browser-icon"
      aria-label={label}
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
const Mask = () => (
  <Svg>
    <path d="M2.5 6.5c1.8-.6 3.6-.9 5.5-.9s3.7.3 5.5.9c0 2.4-1 4-2.6 4-1.2 0-1.6-1.1-2.9-1.1S6.3 10.5 5.1 10.5c-1.6 0-2.6-1.6-2.6-4Z" />
  </Svg>
);
const Hand = () => (
  <Svg>
    <path d="M5 8V3.8a1 1 0 0 1 2 0V7m0-3.7a1 1 0 0 1 2 0V7m0-2.8a1 1 0 0 1 2 0V8m0-2a1 1 0 0 1 2 0v4a4.5 4.5 0 0 1-8.2 2.6L3 9.8a1 1 0 0 1 1.6-1.2L5 9" />
  </Svg>
);
const Give = () => (
  <Svg>
    <path d="M3 8h9M9 4.5 12.5 8 9 11.5" />
  </Svg>
);

/**
 * How many of the review's files are still to be viewed (or changed since),
 * as the tab's count: incremental-diff's badge. Only listened for, so a
 * Workspace whose review was never read runs no git for it.
 */
function useUnviewed(): number {
  const [count, setCount] = useState(0);
  useEffect(
    () =>
      devhub().onReview((review) => {
        setCount(review.files.filter((one) => one.viewed !== "viewed").length);
      }),
    [],
  );
  return count;
}
