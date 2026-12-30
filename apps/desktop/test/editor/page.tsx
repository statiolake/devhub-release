/**
 * The Editor alone in a document, for `editor-under-electron.mjs`, mounted as
 * the window's document mounts it in an Editor region.
 *
 * The tree is the test main's (the app's own `TreeLayout` and `PaneService`).
 * In place of the tree's page, its places on screen are laid here at their
 * rectangles, each holding the slot its window is drawn in (`paneSlot`), as
 * `PageApp` holds one.
 *
 * The window's status bar is here too, in the document but not drawn: the
 * Editor's area is the whole page here. It is as wide as it needs, so no item
 * leaves for want of room.
 */

import type { PageId, PaneId } from "../../src/model/ids";
import { aWorkspaceId } from "../../src/model/ids.testKit";
import { createRoot } from "react-dom/client";
import type { ShellBridge } from "../../src/ipc/contract";
import { treeOf, type WindowArrangementWire } from "../../src/ipc/window";
import { mountEditor } from "../../src/editor/page/mount";
import {
  installRootFailureHandler,
  subscribeToUnhandled,
} from "../../src/shell/failure";
import { pageBridge } from "../../src/shell/bridge";
import { toAppError } from "../../src/shell/failure";
import { installPalette } from "../../src/shell/appearance";
import { ignoreMonacoCancellations } from "../../src/editor/monaco/load";
import { wearEditorTheme } from "../../src/editor/monaco/theme";
import { setPersonBindings } from "../../src/editor/page/personKeymap";
import { editorTreeOptions } from "../../src/shell/window/editorTree";
import { paneSlot } from "../../src/shell/window/slots";
import { StatusBar } from "../../src/shell/statusBar/StatusBar";
import { connectPageNotices } from "../../src/shell/pageNotices/registry";
import { listenPageDrops } from "../../src/shell/pageDrops/router";
import { dropPageProps } from "../../src/shell/pageDrops/registry";
import { panesOfTab, tabOnScreen } from "../../src/model/layoutShape";
import { layOutPixels } from "../../src/model/layoutPlaces";
import { ownPageKey } from "../../src/model/windowLayout";
import { type PageOf, isPageOf } from "../../src/model/page";
import { pageOf } from "../../src/model/workspacePages";
import "../../src/shell/styles/tokens.css";
// The window's document wears these too: the one picker's look.
import "../../src/shell/styles/macos.css";

/** The test main's `WORKSPACE`. */
const WORKSPACE = aWorkspaceId("00000000-0000-4000-8000-0000000000a1");

const window_ =
  pageBridge<
    Pick<
      ShellBridge,
      | "raiseFailure"
      | "editor"
      | "onEditorTheme"
      | "onEditorKeybindings"
      | "onSnapshot"
      | "onWindowArrangement"
      | "paneAct"
      | "pathForFile"
    >
  >("window");
// As the window's document's entry does (`shell/main.tsx`); what it hears
// below, `ShellDocument` hears there.
ignoreMonacoCancellations(window);
installRootFailureHandler();
installPalette(document);
subscribeToUnhandled((error) => {
  if (error.reported !== true) window_.raiseFailure(error);
});
window_.onEditorTheme((wire) => {
  wearEditorTheme(wire, document);
});
window_.onEditorKeybindings(setPersonBindings);
listenPageDrops({ pathForFile: (file) => window_.pathForFile(file) });
const root = document.getElementById("root");
if (root === null) throw new Error("the Editor's test page has no #root");
root.style.cssText = "position: fixed; inset: 0;";
const layer = () => {
  const element = document.createElement("div");
  element.style.cssText = "position: absolute; inset: 0;";
  root.append(element);
  return element;
};
// Under the Editor's region, as in the window.
const places = layer();
const region = layer();
// As the window's Editor region: the pointer goes through to the places, but to
// what the page draws (`document.css`).
region.style.pointerEvents = "none";

/**
 * The Editor's page, which the probe sizes (`layout`) as a test of a smaller
 * area; the whole window until it is mounted.
 */
const area = () =>
  region.querySelector<HTMLElement>(".devhub-editor-root") ?? region;
const bar = document.createElement("div");
bar.className = "editor-test-status";
bar.style.cssText =
  "position: absolute; left: 0; bottom: 0; visibility: hidden; pointer-events: none;";
root.append(bar);
const barRoot = createRoot(bar);
function drawBar(subject: PageId | undefined): void {
  barRoot.render(
    <StatusBar
      rect={{ x: 0, y: 0, width: 4000, height: 24 }}
      page={subject === undefined ? undefined : ownPageKey(subject)}
      back={() => {}}
    />,
  );
}
drawBar(undefined);
// The Editor pages' notices are said nowhere here: the probe reads them
// (`fileNotices`).
connectPageNotices(
  {
    tellPageNotices: () => undefined,
    onPageNoticePress: () => () => undefined,
  },
  () => undefined,
);

const slots = new Map<
  PageId,
  { readonly page: PageOf<"editor">; readonly element: HTMLElement }
>();
let arrangement: WindowArrangementWire | undefined;
function layPlaces(): void {
  const tree = treeOf(arrangement, WORKSPACE);
  const tab = tabOnScreen(tree?.layout);
  const shown = new Map<
    PageId,
    {
      page: PageOf<"editor">;
      x: number;
      y: number;
      width: number;
      height: number;
      id: PaneId;
      focused: boolean;
    }
  >();
  if (tree !== undefined && tab !== undefined) {
    const box = area().getBoundingClientRect();
    const rects = layOutPixels(
      tab,
      { x: box.x, y: box.y, width: box.width, height: box.height },
      1,
    ).panes;
    for (const place of panesOfTab(tab)) {
      const rect = rects.get(place.id);
      const page = pageOf(tree, place.pageId);
      if (isPageOf(page, "editor") && rect !== undefined)
        shown.set(page.id, {
          page,
          ...rect,
          id: place.id,
          focused: tab.focusedId === place.id,
        });
    }
  }
  drawBar([...shown].find(([, rect]) => rect.focused)?.[0]);
  for (const [subject, { page, element }] of [...slots]) {
    if (shown.has(subject)) continue;
    slots.delete(subject);
    paneSlot({ workspaceId: WORKSPACE, page }, null);
    element.remove();
  }
  for (const [subject, rect] of shown) {
    let element = slots.get(subject)?.element;
    if (element === undefined) {
      element = document.createElement("div");
      element.className = "editor-test-place";
      // A page a drop lands on, as `PageApp`'s is (`pageDrops/router.ts`).
      for (const [name, value] of Object.entries(
        dropPageProps(ownPageKey(subject)),
      ))
        element.setAttribute(name, value);
      places.append(element);
      slots.set(subject, { page: rect.page, element });
    }
    // As the window's region does (`PageApp`).
    const { id, focused } = rect;
    element.onmousedown = () => {
      if (!focused)
        window_.paneAct(WORKSPACE, ["focus", id]).catch((error: unknown) => {
          window_.raiseFailure(toAppError(error));
        });
    };
    element.style.cssText = `position: absolute; left: ${String(rect.x)}px; top: ${String(rect.y)}px; width: ${String(rect.width)}px; height: ${String(rect.height)}px;`;
    paneSlot({ workspaceId: WORKSPACE, page: rect.page }, element);
  }
}
const heard = (now: WindowArrangementWire) => {
  arrangement = now;
  layPlaces();
};
window_.onWindowArrangement(heard);
// In the next frame, as the window's React render does: laid in the observer's
// callback, the slots it resizes would be a loop.
const sizes = new ResizeObserver(() => requestAnimationFrame(layPlaces));
sizes.observe(region);
new MutationObserver((_changes, self) => {
  if (area() === region) return;
  sizes.observe(area());
  self.disconnect();
}).observe(region, { childList: true });

void mountEditor(region, window_.editor(1), {
  instance: 1,
  statusKey: ownPageKey,
  workspaceId: WORKSPACE,
  ...editorTreeOptions(window_, WORKSPACE),
});
