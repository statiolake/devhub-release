/**
 * The title bar DevHub draws for itself (`docs/design-language.md`, "Title
 * bar"): macOS draws one in the system's colour, a band of somebody else's grey
 * on DevHub's chrome, and no setting changes that (`shellWindowOptions`).
 *
 * **Double-clicking it zooms the window, and there is no code here for that.**
 * A `-webkit-app-region: drag` area is not a CSS hit-test: Electron hands its
 * rectangles to macOS, which takes the mouse before the page sees it and
 * performs whatever "Double-click a window's title bar to" is set to. A
 * `maximize`/`unmaximize` over IPC would be a second answer racing the first,
 * and it would ignore the person's setting.
 *
 * The whole band is the window's handle, with everything that does something
 * opting out of the drag region. The name is the one main composed
 * (`shellTitle.ts`), so the bar and Mission Control cannot say different things
 * about the same window.
 *
 * The Sidebar's control is here because it has to be reachable when the Sidebar
 * is a rail, and a rail wide enough for a button would be sized by its chrome.
 *
 * Back and Forward are beside it, as in Finder, and always walk the app's
 * history (`model/navigationHistory.ts`): an arrow whose meaning changed with
 * which pane last had the keyboard could not be predicted by looking at it.
 *
 * Keep awake (`main/shell/keepAwake.ts`) is about the machine, not about any
 * place in the window, so it is always enabled.
 */

import { IconButton } from "../IconButton";
import type { NavigationReach } from "../../../model/appModel";
import { HISTORY_SIGN } from "../signs";
import type { NavigationDirection } from "../../../model/navigationHistory";
import { commandLabel } from "../../../model/commands";
import { nameWithKeys, type KeysByLine } from "../../../model/keybindings";
import { useKeysByLine } from "../../model/keysByLine";
import { useModel } from "../../model/documentModel";
import { splitTitle } from "../../../model/windowTitles";
import { hasNoArea, type LayoutRect, wholeRect } from "../../../model/geometry";
import { Count, Lingers } from "../../motion";
import { ChordKeys } from "../../ChordKeys";
import { runCommandLine } from "../../window/runCommandLine";
import { countedWords, countOnMark } from "../../../model/amounts";

const AWAKE = { on: "Awake on", off: "Awake off" } as const;

export interface TitleBarProps extends NavigationReach {
  readonly sidebarCollapsed: boolean;
  readonly keepAwake: boolean;
  readonly unreadNotifications: number;
}

/**
 * Drawn on the grid of the Sidebar's marks (`sidebar/icons.tsx`), as every mark
 * of the bar.
 */
function SidebarMark() {
  return (
    <svg
      className="sidebar-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M6.5 3v10" />
    </svg>
  );
}

/** A cup, steaming: DevHub's caffeine. */
function KeepAwakeMark() {
  return (
    <svg
      className="sidebar-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 7h8v3.5a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z" />
      <path d="M11 8h1a1.5 1.5 0 0 1 0 3h-1.2" />
      <path d="M5.5 2.5v2M8.5 2.5v2" />
    </svg>
  );
}

function BellMark() {
  return (
    <svg
      className="sidebar-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1H3Z" />
      <path d="M6.5 13.5a1.5 1.5 0 0 0 3 0" />
    </svg>
  );
}

/**
 * Where the title bar's bell is, for a popover to point at. None while the bar
 * is not drawn.
 */
export function bellAnchor(): { anchor?: LayoutRect } {
  const bell = document.querySelector(".title-bar-notifications");
  if (bell === null) return {};
  const box = bell.getBoundingClientRect();
  if (hasNoArea(box)) return {};
  return {
    anchor: wholeRect(box),
  };
}

export function notificationsTitle(
  unread: number,
  keys: KeysByLine | undefined,
): string {
  const head = nameWithKeys(
    commandLabel("open_notification_history"),
    ["open_notification_history"],
    keys,
  );
  if (unread === 0) return head;
  return `${head}: ${countedWords("未読", unread)}`;
}

function ChevronMark({
  direction,
}: {
  readonly direction: NavigationDirection;
}) {
  return (
    <svg
      className="sidebar-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      {HISTORY_SIGN[direction]}
    </svg>
  );
}

/**
 * The window's name. The whole of it is the window's own title (`setTitle`, the
 * same string: the window menu and Mission Control say it), and stays in the
 * page for a screen reader. Never a tooltip: the name is the drag handle's, cut
 * or not, and a tooltip would need the pointer.
 */
function TitleName({ text }: { readonly text: string }) {
  // What identifies the window (the Workspace and DevHub, the last two
  // segments) is never the part that is cut.
  const { head, tail } = splitTitle(text);
  return (
    <div className="title-bar-name">
      {head === "" ? null : <span className="title-bar-name-head">{head}</span>}
      <span className="title-bar-name-tail">{tail}</span>
    </div>
  );
}

export function TitleBar({
  sidebarCollapsed,
  canGoBack,
  canGoForward,
  keepAwake,
  unreadNotifications,
}: TitleBarProps) {
  const windowTitle = useModel(["windowTitle"], (model) => model.windowTitle);
  const keys = useKeysByLine();
  const unreadCount = countOnMark(unreadNotifications);
  return (
    <header className="title-bar">
      <div className="title-bar-leading">
        <IconButton
          className="mac-hit title-bar-button"
          label={commandLabel("toggle_sidebar")}
          tip={nameWithKeys(
            commandLabel("toggle_sidebar"),
            ["toggle_sidebar"],
            keys,
          )}
          pressed={!sidebarCollapsed}
          onPress={() => {
            runCommandLine("toggle_sidebar");
          }}
        >
          <SidebarMark />
        </IconButton>
        <IconButton
          className="mac-hit title-bar-button"
          label={commandLabel("navigate_back")}
          tip={nameWithKeys(
            commandLabel("navigate_back"),
            ["navigate_back"],
            keys,
          )}
          disabled={!canGoBack}
          onPress={() => {
            runCommandLine("navigate_back");
          }}
        >
          <ChevronMark direction="back" />
        </IconButton>
        <IconButton
          className="mac-hit title-bar-button"
          label={commandLabel("navigate_forward")}
          tip={nameWithKeys(
            commandLabel("navigate_forward"),
            ["navigate_forward"],
            keys,
          )}
          disabled={!canGoForward}
          onPress={() => {
            runCommandLine("navigate_forward");
          }}
        >
          <ChevronMark direction="forward" />
        </IconButton>
        <ChordKeys />
      </div>
      <TitleName text={windowTitle} />
      <div className="title-bar-trailing">
        <IconButton
          className="mac-hit title-bar-button title-bar-notifications"
          label={notificationsTitle(unreadNotifications, keys)}
          {...(unreadNotifications > 0
            ? { "data-unread": "", "data-on": "" }
            : {})}
          onPress={() => {
            runCommandLine("open_notification_history");
          }}
        >
          <BellMark />
          <Lingers>
            {unreadCount === undefined ? null : (
              <Count
                className="title-bar-notifications-count"
                text={unreadCount}
              />
            )}
          </Lingers>
        </IconButton>
        <IconButton
          className="mac-hit title-bar-button title-bar-keep-awake"
          label={commandLabel("toggle_keep_awake")}
          tip={
            keepAwake
              ? `${AWAKE.on}: このマシンはアイドル時にスリープしない`
              : `${AWAKE.off}: このマシンはアイドル時にスリープすることがある`
          }
          pressed={keepAwake}
          data-on={keepAwake ? "" : undefined}
          onPress={() => {
            runCommandLine("toggle_keep_awake");
          }}
        >
          <KeepAwakeMark />
          <span className="title-bar-keep-awake-label">
            <span aria-hidden={keepAwake ? undefined : true} data-off="">
              {AWAKE.off}
            </span>
            <span aria-hidden={keepAwake ? true : undefined}>{AWAKE.on}</span>
          </span>
        </IconButton>
      </div>
    </header>
  );
}
