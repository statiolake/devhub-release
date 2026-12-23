/**
 * The windows and the places of the Workspace's layout tree that are theirs
 * (`docs/decisions/layout.md`): the tree as the page last heard it, which
 * window it makes current, the window a file from outside goes to, and what
 * the tree's port is told of the windows.
 */

import type { Session, SessionStep, WindowId } from "../session/model";
import { editorWindowOf } from "../session/open";
import { NO_TABS, type TreeTabs } from "../session/treeTabs";
import { goToWindow, windowsTold } from "../session/windows";
import type { EditorPagePorts } from "./controller";

/** The Editor's windows in a tab of the tree: its editor panes' pages. */
const windowsIn = (tab: TreeTabs["tabs"][number] | undefined): WindowId[] =>
  (tab?.panes ?? [])
    .filter((one) => one.of === "editor")
    .map((one) => Number(one.page));

/** What this needs of the controller (`EditorController.placesTarget`). */
export interface WindowPlacesTarget {
  readonly session: Session;
  readonly ports: Pick<EditorPagePorts, "tellWindows">;
  /** A step from outside a command, carried out. */
  apply(step: SessionStep): void;
  changed(): void;
}

export class WindowPlaces {
  /** The Workspace's tree as the page last heard it (`SessionHost.tabs`). */
  private tree: TreeTabs = NO_TABS;
  /**
   * The last window current that showed a file or an untitled buffer:
   * where a file opened from outside a window's commands goes
   * (`openOutside`). `session.current` is the one fact of
   * which window has the keys (none while a pane that is not an Editor
   * window has them); this keeps only the one before, which the session
   * forgets when the tree, a list or a preview becomes current.
   */
  private textCurrent: WindowId | undefined;
  /** What the tree's port was last told of the windows (`report`). */
  private told = "";

  constructor(private readonly editor: WindowPlacesTarget) {}

  /**
   * The tree read again: its tabs (`:tabs`, `gt`), and the window whose
   * place has the keyboard in the tab on screen is current. A place of
   * another kind with the keyboard leaves the current window as it was.
   */
  set(tree: TreeTabs): void {
    this.tree = tree;
    const tab = tree.tabs[tree.active];
    const place = tab?.panes.find((one) => one.id === tab.focused);
    const s = this.editor.session;
    const window = place?.of === "editor" ? Number(place.page) : undefined;
    if (window !== undefined && s.windows.has(window) && s.current !== window) {
      this.editor.apply(goToWindow(s, window, { place: false }));
      return;
    }
    if (s.current === undefined) {
      // The current window closed: the tree's next editor window is.
      const next = this.windows().find((one) => s.windows.has(one));
      if (next !== undefined) {
        this.editor.apply(goToWindow(s, next, { place: false }));
        return;
      }
    }
    this.editor.changed();
  }

  /** The tree's tabs as the page last heard them. */
  tabs(): TreeTabs {
    return this.tree;
  }

  /**
   * The Editor window last used, in the tab on screen
   * (`TreeEditor.textWindow`): the one current last that shows a file or an
   * untitled buffer — back past the tree, a list, a preview and any pane
   * that is not an Editor window (a browser, a terminal) — else the tab's
   * first such window. A file opened from outside a window's commands (the
   * tree, a result list, a preview's link, a server, main's opens:
   * `openOutside`) never opens in a tab the person is not looking at.
   */
  textWindow(): WindowId | undefined {
    const s = this.editor.session;
    const { tabs, active } = this.tree;
    const here = new Set(windowsIn(tabs[active]));
    const text = (window: WindowId | undefined) =>
      editorWindowOf(s, window) !== undefined;
    if (text(s.current)) this.textCurrent = s.current;
    const before = this.textCurrent;
    if (before !== undefined && text(before) && here.has(before)) return before;
    return [...here].find(text);
  }

  /**
   * Whether `window`'s place is in the tab on screen. A place of a tab
   * behind is still mounted, so the window is drawn there unseen; where the
   * page has heard no tree, every window is on screen.
   */
  onScreen(window: WindowId): boolean {
    const { tabs, active } = this.tree;
    if (tabs.length === 0) return true;
    return windowsIn(tabs[active]).includes(window);
  }

  /** The windows of the tree's places, the tab on screen's first. */
  private windows(): WindowId[] {
    const { tabs, active } = this.tree;
    const order = [tabs[active], ...tabs.filter((_, i) => i !== active)];
    return order.flatMap(windowsIn);
  }

  /** The windows to the tree's port, whenever they or their labels changed. */
  report(): void {
    const windows = windowsTold(this.editor.session);
    const told = JSON.stringify(windows);
    if (told === this.told) return;
    this.told = told;
    this.editor.ports.tellWindows(windows);
  }
}
