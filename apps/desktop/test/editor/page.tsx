/**
 * The Editor alone in a document, for `editor-under-electron.mjs`: mounted
 * as the window's document mounts it in an Editor region (`mountEditor`,
 * hearing its Workspace's tree as every Editor does: `editorTreeOptions`),
 * on the test preload's stand-in for its half of the bridge, wearing the
 * palette the test sends as the window's document does (`installPalette`).
 *
 * The tree is the test main's (the app's own `TreeLayout` and
 * `PaneService`). In place of the tree's page, its places on screen are laid
 * here at their rectangles (`layOutPixels`), each holding the slot its
 * window is drawn in (`paneSlot`), as `PageApp` holds one.
 *
 * The window's status bar is here too (`StatusBar`, showing the items of
 * the window that has the keys, under the key the window's document
 * gives: `statusKey`), in the document but not drawn: the Editor's area is
 * the whole page here, so the bar has no band of its own. It is as wide
 * as it needs, so no item leaves for want of room.
 *
 * The Editor pages' notices are connected to nowhere: the probe reads what
 * they say (`fileNotices`).
 */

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
import { allPanes } from "../../src/model/layoutShape";
import { layOutPixels } from "../../src/model/layoutPlaces";
import { pageHeld, pageKey, type PageName } from "../../src/model/pageKinds";
import "../../src/shell/styles/tokens.css";
// The window's document wears these too: the one picker's look.
import "../../src/shell/styles/macos.css";

/** The test's one Workspace (the test main's `WORKSPACE`). */
const WORKSPACE = aWorkspaceId("w1");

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
// As the window's document's entry does (`shell/main.tsx`).
ignoreMonacoCancellations(window);
installRootFailureHandler();
installPalette(document);
subscribeToUnhandled((error) => {
  if (error.reported !== true) window_.raiseFailure(error);
});
// The Editor's theme, worn by the document as the window's is (`ShellDocument`).
window_.onEditorTheme((wire) => {
  wearEditorTheme(wire, document);
});
// The person's bindings, heard once by the document (`ShellDocument`).
window_.onEditorKeybindings(setPersonBindings);
// Every drag of paths, handed to the page under the pointer, as the
// window's document does (`ShellDocument`).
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
// The tree's places under the Editor's region, as in the window.
const places = layer();
const region = layer();
// As the window's Editor region: the pointer through to the places, but
// to what the page draws (`document.css`).
region.style.pointerEvents = "none";

/**
 * The tree's area: the Editor's page, which the probe sizes (`layout`) as a
 * test of a smaller area; the whole window until it is mounted.
 */
const area = () =>
  region.querySelector<HTMLElement>(".devhub-editor-root") ?? region;
const statusKey = (window: PageName) => pageKey(WORKSPACE, "editor", window);
const bar = document.createElement("div");
bar.className = "editor-test-status";
bar.style.cssText =
  "position: absolute; left: 0; bottom: 0; visibility: hidden; pointer-events: none;";
root.append(bar);
const barRoot = createRoot(bar);
/** The bar on the items of the place that has the keys. */
function drawBar(subject: PageName | undefined): void {
  barRoot.render(
    <StatusBar
      rect={{ x: 0, y: 0, width: 4000, height: 24 }}
      page={subject === undefined ? undefined : statusKey(subject)}
      back={() => {}}
    />,
  );
}
drawBar(undefined);
// The Editor pages' notices are said nowhere here (the window's document
// says them as DevHub's notices): the probe reads what they say
// (`fileNotices`).
connectPageNotices(
  {
    tellPageNotices: () => undefined,
    onPageNoticePress: () => () => undefined,
  },
  () => undefined,
);

/** Each editor place's slot on screen, by its subject (the window's number). */
const slots = new Map<PageName, HTMLElement>();
let arrangement: WindowArrangementWire | undefined;
function layPlaces(): void {
  const layout = treeOf(arrangement, WORKSPACE);
  const tab = layout?.tabs[layout.active];
  const shown = new Map<
    PageName,
    {
      x: number;
      y: number;
      width: number;
      height: number;
      id: string;
      focused: boolean;
    }
  >();
  if (layout !== undefined && tab !== undefined) {
    const box = area().getBoundingClientRect();
    const rects = layOutPixels(
      tab,
      { x: box.x, y: box.y, width: box.width, height: box.height },
      1,
    ).panes;
    for (const place of allPanes({ tabs: [tab], active: 0 })) {
      const rect = rects.get(place.id);
      if (place.of === "editor" && rect !== undefined)
        shown.set(pageHeld(place), {
          ...rect,
          id: place.id,
          focused: tab.focused === place.id,
        });
    }
  }
  drawBar([...shown].find(([, rect]) => rect.focused)?.[0]);
  for (const [subject, element] of [...slots]) {
    if (shown.has(subject)) continue;
    slots.delete(subject);
    paneSlot(WORKSPACE, "editor", subject, null);
    element.remove();
  }
  for (const [subject, rect] of shown) {
    let element = slots.get(subject);
    if (element === undefined) {
      element = document.createElement("div");
      element.className = "editor-test-place";
      // A page a drop lands on, as `PageApp`'s is (`pageDrops/router.ts`).
      for (const [name, value] of Object.entries(
        dropPageProps(statusKey(subject)),
      ))
        element.setAttribute(name, value);
      places.append(element);
      slots.set(subject, element);
    }
    // A press on it focuses its place, as the window's region does
    // (`PageApp`).
    const { id, focused } = rect;
    element.onmousedown = () => {
      if (!focused)
        window_.paneAct(WORKSPACE, ["focus", id]).catch((error: unknown) => {
          window_.raiseFailure(toAppError(error));
        });
    };
    element.style.cssText = `position: absolute; left: ${String(rect.x)}px; top: ${String(rect.y)}px; width: ${String(rect.width)}px; height: ${String(rect.height)}px;`;
    paneSlot(WORKSPACE, "editor", subject, element);
  }
}
const heard = (now: WindowArrangementWire) => {
  arrangement = now;
  layPlaces();
};
window_.onWindowArrangement(heard);
// The area at a new size (the window's, or the probe's): the places again.
// In the next frame, as the window's React render does: laid in the
// observer's callback, the slots it resizes would be a loop.
const sizes = new ResizeObserver(() => requestAnimationFrame(layPlaces));
sizes.observe(region);
new MutationObserver((_changes, self) => {
  if (area() === region) return;
  sizes.observe(area());
  self.disconnect();
}).observe(region, { childList: true });

void mountEditor(region, window_.editor(1), {
  instance: 1,
  statusKey,
  ...editorTreeOptions(window_, WORKSPACE),
});
