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
 *   front (main answers those over the page).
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
  BrowserTabWire,
  SideAction,
  SideWire,
} from "../../ipc/contract";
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
  if (!browser.agentsOn) return "off";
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
      <AgentsSwitch browser={side.browser} act={act} />
    </header>
  );
}

function BrowserTabs({
  browser,
  act,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: SideAction) => void;
}) {
  return (
    <div className="browser-tabs" role="tablist" aria-label="Browser tabs">
      {browser.tabs.map((tab, index) => (
        <BrowserTab
          key={tab.id}
          tab={tab}
          index={index}
          active={tab.id === browser.activeTab}
          act={act}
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
        aria-label="New incognito tab"
        title="New incognito tab: nothing of it is kept (Cmd+Shift+N)"
        onClick={() => act({ kind: "new-tab", incognito: true })}
      >
        <Mask />
      </button>
    </div>
  );
}

function BrowserTab({
  tab,
  index,
  active,
  act,
}: {
  readonly tab: BrowserTabWire;
  readonly index: number;
  readonly active: boolean;
  readonly act: (action: SideAction) => void;
}) {
  const title = tab.title.length > 0 ? tab.title : tab.url || "New tab";
  return (
    <div
      className="browser-tab"
      role="tab"
      aria-selected={active}
      data-incognito={tab.incognito ? "" : undefined}
      tabIndex={active ? 0 : -1}
      title={`${String(index)} · ${title}${tab.incognito ? " (incognito)" : ""}${tab.actor === undefined ? "" : ` — ${tab.actor} is acting on it`}`}
      onClick={() => act({ kind: "select-tab", id: tab.id })}
      onAuxClick={(event) => {
        if (event.button === 1) act({ kind: "close-tab", id: tab.id });
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ")
          act({ kind: "select-tab", id: tab.id });
      }}
    >
      {tab.incognito ? (
        <Mask />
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
            title="Incognito: nothing of this tab is kept"
          >
            <Mask />
            Incognito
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

/**
 * Agents' access to the browser: off by default, and off stops them at once.
 * At the right end of the area's own tab row, so it is there whichever tab
 * is selected and whether or not the browser has a tab open; a switch, not
 * a tab: a track and a thumb, and its word.
 */
function AgentsSwitch({
  browser,
  act,
}: {
  readonly browser: BrowserChromeWire;
  readonly act: (action: SideAction) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="browser-agents"
      aria-checked={browser.agentsOn}
      title={
        browser.agentsOn
          ? "Agents may use this browser. Switch off: they are stopped at once, and every tab stays as it is."
          : "Agents may not use this browser. Switch on to let them."
      }
      onClick={() => act({ kind: "agents-on", on: !browser.agentsOn })}
    >
      <span className="browser-agents-track">
        <span className="browser-agents-thumb" />
      </span>
      Agents {browser.agentsOn ? "on" : "off"}
    </button>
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
          New incognito tab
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
