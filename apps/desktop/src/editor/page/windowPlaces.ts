/**
 * The places of the Workspace's layout tree that are the Editor's windows
 * (`docs/panes.md`).
 */

import type { PageId } from "../../model/ids";
import { editorWindowOf } from "../session/open";
import { NO_TABS, type TreeTabs, windowOfPane } from "../session/treeTabs";
import { goToWindow, windowsTold } from "../session/windows";
import type { EditorPagePorts } from "./controller";
import type { EditorController } from "./controller";

const tabOnScreen = ({ tabs, active }: TreeTabs) => tabs[active];

const windowsIn = (tab: TreeTabs["tabs"][number] | undefined): PageId[] =>
  (tab?.panes ?? []).flatMap((one) => windowOfPane(one) ?? []);

export interface WindowPlacesTarget
  extends Pick<EditorController, "session" | "apply"> {
  readonly ports: Pick<EditorPagePorts, "tellWindows">;
  changed(): void;
}

export class WindowPlaces {
  /** The layout tree as the page last heard it. */
  private tree: TreeTabs = NO_TABS;
  /**
   * `session.current` is the one fact of which window has the keys; this keeps
   * only the one before, which the session forgets when the tree, a list or a
   * preview becomes current.
   */
  private textCurrent: PageId | undefined;
  private told = "";

  constructor(private readonly editor: WindowPlacesTarget) {}

  /**
   * The window whose place has the keyboard in the tab on screen becomes
   * current. A place of another kind with the keyboard leaves the current
   * window as it was.
   */
  set(tree: TreeTabs): void {
    this.tree = tree;
    const tab = tabOnScreen(tree);
    const place = tab?.panes.find((one) => one.id === tab.focusedId);
    const s = this.editor.session;
    const windowId = windowOfPane(place);
    if (
      windowId !== undefined &&
      s.windows.has(windowId) &&
      s.current !== windowId
    ) {
      this.editor.apply(goToWindow(s, windowId, { place: false }));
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

  tabs(): TreeTabs {
    return this.tree;
  }

  /** `docs/editor.md` "Where a file opened from outside goes". */
  textWindow(): PageId | undefined {
    const s = this.editor.session;
    const here = new Set(windowsIn(tabOnScreen(this.tree)));
    const text = (windowId: PageId | undefined) =>
      editorWindowOf(s, windowId) !== undefined;
    if (text(s.current)) this.textCurrent = s.current;
    const before = this.textCurrent;
    if (before !== undefined && text(before) && here.has(before)) return before;
    return [...here].find(text);
  }

  /**
   * A place of a tab behind is still mounted, so its window is drawn there
   * unseen; where the page has heard no tree, every window is on screen.
   */
  onScreen(windowId: PageId): boolean {
    if (this.tree.tabs.length === 0) return true;
    return windowsIn(tabOnScreen(this.tree)).includes(windowId);
  }

  /** The tab on screen's first. */
  private windows(): PageId[] {
    const { tabs, active } = this.tree;
    const order = [
      tabOnScreen(this.tree),
      ...tabs.filter((_, i) => i !== active),
    ];
    return order.flatMap(windowsIn);
  }

  /** Told only when they or their labels changed. */
  report(): void {
    const windows = windowsTold(this.editor.session);
    const told = JSON.stringify(windows);
    if (told === this.told) return;
    this.told = told;
    this.editor.ports.tellWindows(windows);
  }
}
