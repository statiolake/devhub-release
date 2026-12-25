/**
 * A browser pane's toolbar: its page's commands, its address, who drives it
 * and its new tab.
 */

import { containerLabel, keeps } from "../../model/browserContainer";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type {
  BrowserChromeWire,
  BrowserTabWire,
  PageHostAction,
} from "../../ipc/pageHost";
import { openRowMenu, type RowMenuItem } from "../components/sidebar/rowMenu";
import { useDropped } from "../components/useDropped";
import {
  Hand,
  Caret,
  HistoryChevron,
  ContainerGlyph,
  Cross,
  External,
  Give,
  Pencil,
  Pick,
  Plus,
  Reload,
} from "./browserIcons";
import { Address } from "./BrowserAddress";
import { nameWithKeys } from "../../model/keybindings";
import { useKeysByLine } from "../model/keysByLine";
import {
  browserCommandAvailable,
  tabInFront,
  type BrowserCommandId,
} from "../../model/browserCommands";
import { commandLabel } from "../../model/commands";

/**
 * What a browser pane's buttons run: its commands (`BrowserCommandId`), and
 * the Workspace's take-over, which its driving buttons are.
 */
export type PaneCommand = BrowserCommandId | "browser_take_over";

type BrowserState = "idle" | "operated" | "person" | "asked";

/** What the toolbar says, as one word: `data-state` on the area. */
export function browserState(browser: BrowserChromeWire): BrowserState {
  if (browser.ask !== undefined) return "asked";
  if (browser.holder === "person") return "person";
  if (tabInFront(browser)?.actor !== undefined) return "operated";
  return "idle";
}

/**
 * What the new-tab button's menu offers, past the plain new tab: a tab in
 * the full-session container (the kept profile), whatever the front tab's
 * is, and the next free secret container — each its command, its keys
 * named after its label.
 */
const NEW_TAB_MENU = [
  "browser_new_full_session_tab",
  "browser_new_secret_tab",
] as const satisfies readonly BrowserCommandId[];

/**
 * What leaves the toolbar when its pane is too narrow for all of it, first
 * to last (`docs/design-language.md`, "A narrow pane"), once the address is
 * at its least: the words a colour or a glyph beside them says already (who
 * has the browser, then the container's and the driving button's), then the
 * buttons, the ones pressed least first, each into the menu at the row's
 * end. The address, the take-over and the new tab never leave.
 */
const LEAVES = [
  "who",
  "container",
  "driving",
  "external",
  "pick",
  "forward",
  "reload",
  "back",
] as const;
type Leaving = (typeof LEAVES)[number];

/** One of the toolbar's commands, as an item of its menu. */
interface MenuCommand {
  readonly command: BrowserCommandId;
  /** What it is called now, where that is not the command's label. */
  readonly name?: string;
  /** The keys go to the page after it: what was done here is done. */
  readonly thenPage?: true;
}

/** One that is a button in the row, while there is room. */
interface ToolbarCommand extends MenuCommand {
  readonly leaves: Leaving;
  readonly glyph: ReactNode;
  /** A switch: whether it is on. */
  readonly pressed?: boolean;
}

/**
 * New tab at the row's end, as one split button: [+] opens a tab in the
 * front tab's container (`Cmd+T`), and the chevron beside it puts up the
 * other kinds (`NEW_TAB_MENU`) and, under them, the toolbar's buttons that
 * its pane has no room for (`LEAVES`) and what is only here: clearing the
 * site's data. The menu is a native one, put up by main
 * (`main/shell/contextMenu.ts`), as every menu of DevHub's is: it answers the
 * keyboard as every menu does; the chevron opens it from the keys with
 * Return, Space, or `↓` / `Alt+↓` as a dropdown does.
 */
function NewTabSplit({
  run,
  left,
}: {
  readonly run: (command: BrowserCommandId) => void;
  /** The buttons that left the row, in its order, and what never has one. */
  readonly left: readonly (RowMenuItem & { readonly name: string })[];
}) {
  const keys = useKeysByLine();
  const open = (button: HTMLElement) => {
    const box = button.getBoundingClientRect();
    openRowMenu(
      [
        ...NEW_TAB_MENU.map((command) => ({
          id: command,
          label: nameWithKeys(commandLabel(command), [command], keys),
          run: () => {
            run(command);
          },
        })),
        ...left.map((item, index) =>
          index === 0 ? { ...item, separatorBefore: true as const } : item,
        ),
      ],
      { x: box.left, y: box.bottom },
    );
  };
  return (
    <span className="browser-new-split">
      <button
        type="button"
        className="mac-icon-button browser-new"
        aria-label={commandLabel("browser_new_tab")}
        title={nameWithKeys(
          commandLabel("browser_new_tab"),
          ["browser_new_tab"],
          keys,
        )}
        onClick={() => run("browser_new_tab")}
      >
        <Plus />
      </button>
      <button
        type="button"
        className="mac-icon-button browser-new browser-new-more"
        aria-label="ほかの新しいタブと操作"
        title={[
          ...NEW_TAB_MENU.map(commandLabel),
          ...left.map(({ name }) => name),
        ].join("、")}
        aria-haspopup="menu"
        onClick={(event) => open(event.currentTarget)}
      >
        <Caret />
      </button>
    </span>
  );
}

export function BrowserToolbar({
  browser,
  tab,
  act,
  toPage,
  run,
  writeWords,
  state,
  inFront,
  blankWithKeys,
}: {
  readonly browser: BrowserChromeWire;
  /** The tab its pane shows: what its buttons act on. */
  readonly tab: BrowserTabWire;
  readonly act: (action: PageHostAction) => void;
  /**
   * The keys back to the page: what was done in the toolbar is done, and a
   * key after it (Back again, a reload) is the page's.
   */
  readonly toPage: () => void;
  readonly run: (command: PaneCommand) => void;
  /** Hand the browser back with words: opens the field for them. */
  readonly writeWords: () => void;
  readonly state: BrowserState;
  /** Its tab is the browser's in front: `Cmd+L` is its. */
  readonly inFront: boolean;
  /** Its tab is blank and its pane has the keys: they go to the address. */
  readonly blankWithKeys: boolean;
}) {
  const keys = useKeysByLine();
  // Each button is its command, pressable exactly when the command would
  // do something on this pane's page (`browserCommandAvailable`), and its
  // tooltip names the keys in effect for it. While an Agent operates the
  // page, what acts on it waits for the take-over, as the page itself does
  // (its overlay's guard, `pageOverlay/`).
  const can = (command: BrowserCommandId) =>
    browserCommandAvailable(command, browser, tab);
  const named = (name: string, command: BrowserCommandId) =>
    nameWithKeys(name, [command], keys);
  // Each is said once, for its button and for its item in the menu.
  const back: ToolbarCommand = {
    leaves: "back",
    command: "browser_back",
    glyph: <HistoryChevron back />,
    thenPage: true,
  };
  const forward: ToolbarCommand = {
    leaves: "forward",
    command: "browser_forward",
    glyph: <HistoryChevron />,
    thenPage: true,
  };
  const reload: ToolbarCommand = tab.loading
    ? {
        leaves: "reload",
        command: "browser_stop",
        glyph: <Cross />,
        thenPage: true,
      }
    : {
        leaves: "reload",
        command: "browser_reload",
        glyph: <Reload />,
        thenPage: true,
      };
  const picking = browser.comments?.picking === true;
  const pick: ToolbarCommand = {
    leaves: "pick",
    command: "browser_pick_element",
    ...(picking ? { name: "選択をやめる" } : {}),
    glyph: <Pick />,
    pressed: picking,
  };
  const external: ToolbarCommand = {
    leaves: "external",
    command: "browser_open_in_system_browser",
    glyph: <External />,
  };
  const clear: MenuCommand = { command: "browser_clear_site_data" };
  const press = (one: MenuCommand) => () => {
    run(one.command);
    if (one.thenPage === true) toPage();
  };
  const nameOf = (one: MenuCommand) => one.name ?? commandLabel(one.command);
  // While the pick is on, its key is the stop's.
  const labelOf = (one: MenuCommand) =>
    named(nameOf(one), one === pick && picking ? "browser_stop" : one.command);
  const row = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null) return undefined;
    setWidth(element.clientWidth);
    // Before the paint: a pane dragged narrower never shows a cut button.
    const observer = new ResizeObserver(() => {
      flushSync(() => {
        setWidth(element.clientWidth);
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  const container = keeps(tab.container)
    ? undefined
    : containerLabel(tab.container, tab.owner);
  const dropped = useDropped(
    () => row.current,
    LEAVES.length,
    [width, state, tabInFront(browser)?.actor, container?.short].join(),
  );
  const gone: ReadonlySet<Leaving> = new Set(LEAVES.slice(0, dropped));
  const button = (one: ToolbarCommand) =>
    gone.has(one.leaves) ? null : (
      <IconButton
        label={labelOf(one)}
        pressed={one.pressed}
        disabled={!can(one.command)}
        onClick={press(one)}
      >
        {one.glyph}
      </IconButton>
    );
  const left = [
    ...[back, forward, reload, pick, external].filter((one) =>
      gone.has(one.leaves),
    ),
    clear,
  ].map((one): RowMenuItem & { readonly name: string } => ({
    id: one.command,
    name: nameOf(one),
    label: labelOf(one),
    run: press(one),
    ...(can(one.command) ? {} : { enabled: false as const }),
  }));
  if (gone.has("driving") && browser.holder === "person")
    left.unshift({
      id: "hand-back-with-words",
      name: GIVE_WITH_WORDS,
      label: GIVE_WITH_WORDS,
      run: writeWords,
    });
  return (
    // A browser's keys, over the page and while the toolbar has them, are
    // the binding table's (`browser_*`, `model/browserCommands.ts`).
    <div className="browser-toolbar" ref={row}>
      {button(back)}
      {button(forward)}
      {button(reload)}
      <Address
        tab={tab}
        act={act}
        toPage={toPage}
        inFront={inFront}
        blankWithKeys={blankWithKeys}
        disabled={!can("browser_focus_address")}
        lead={
          container !== undefined ? (
            <span className="browser-incognito" title={container.full}>
              <ContainerGlyph container={tab.container} />
              {gone.has("container") ? (
                <span className="mac-sr-only">{container.short}</span>
              ) : (
                container.short
              )}
            </span>
          ) : null
        }
      />
      {button(pick)}
      {button(external)}
      <Driving
        browser={browser}
        run={run}
        writeWords={writeWords}
        state={state}
        gone={gone}
      />
      <span className="browser-toolbar-end">
        <NewTabSplit run={run} left={left} />
      </span>
    </div>
  );
}

/** Handing back with a word for the Agent, as its button and its notice call it. */
export const GIVE_WITH_WORDS = "ひとこと添えて返す…";

/** Who has the browser, said where the eye already is. */
function Driving({
  browser,
  run,
  writeWords,
  state,
  gone,
}: {
  readonly browser: BrowserChromeWire;
  /** What its pane has no room for. */
  readonly gone: ReadonlySet<Leaving>;
  /** Both of its buttons are `browser_take_over`, as its key is. */
  readonly run: (command: "browser_take_over") => void;
  /** Hand back with words: opens the field for them. */
  readonly writeWords: () => void;
  readonly state: BrowserState;
}) {
  const keys = useKeysByLine();
  if (state === "idle") return null;
  const operated = state === "operated";
  const who = operated
    ? `${tabInFront(browser)?.actor ?? "エージェント"} が操作中`
    : state === "asked"
      ? "あなたの操作待ち"
      : "あなたが操作中";
  // An Agent's name is as long as its task's title: the row says that one
  // drives, and which is the tooltip's and the page's own note's.
  const said = operated ? "操作中" : who;
  const last =
    operated && browser.lastAction !== undefined
      ? `: ${browser.lastAction}`
      : "";
  const name = operated ? "引き継ぐ" : "返す";
  return (
    <>
      {gone.has("who") ? null : (
        <span
          className="browser-who"
          title={operated ? `${who}${last}` : undefined}
        >
          <span className="browser-who-dot" />
          {said}
        </span>
      )}
      <button
        type="button"
        className="mac-button"
        data-kind={operated ? "primary" : undefined}
        aria-label={name}
        title={`${who}${last}。${nameWithKeys(name, ["browser_take_over"], keys)}`}
        onClick={() => run("browser_take_over")}
      >
        {operated ? <Hand /> : <Give />}
        {gone.has("driving") ? null : name}
      </button>
      {operated || gone.has("driving") ? null : (
        <IconButton label={GIVE_WITH_WORDS} onClick={writeWords}>
          <Pencil />
        </IconButton>
      )}
    </>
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
