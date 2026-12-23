/**
 * The extensions' pages, each a page of a Workspace's tree
 * (`main/pane/extensionPages.ts`, `docs/decisions/layout.md`). They are
 * drawn here, by the Editor's renderer (`editor/page/extensionPage`), on
 * the Workspace's own port to the UI host's broker (`startPageHostPages`): a
 * page is opened when its place is first drawn, and stays open while it
 * is placed; shown while its place is on screen. What it draws is drawn from
 * the first time it is shown and stays in the document while it is open, off
 * screen in its hidden region (`Region.tsx`: skipped, inert), as a terminal's
 * does: a web frame keeps its document, and with it its scroll, its folds and
 * its selection.
 *
 * Keys: the page's, all of them but `Cmd+Q` chords (main's) — there is no
 * Editor around it, so `CTRL-W`, `:` and `q` are free for its actions.
 * They are taken in the capture phase, so a view's Monaco, which a
 * click focuses, never hears one; a `PAGE_INPUT` field and the command
 * line (`LINE_EDITOR`) keep their own.
 */

import { useEffect, useReducer, useRef, useState } from "react";
import {
  EXTENSION_HOST_PORT_MESSAGE,
  RpcPeer,
  type ExtensionHostEndWire,
} from "../../ipc/extensionHost";
import { channelOfMessagePort } from "../../editor/page/hosts";
import { readKey } from "../../editor/monaco/keys";
import { PAGE_INPUT } from "../../editor/page/extensionPage/List";
import { LINE_EDITOR } from "../../editor/page/lineEditor";
import { ExtensionPageView } from "../../editor/page/extensionPage/Page";
import {
  PageSurface,
  type ExtensionPage,
} from "../../editor/page/extensionPage/surface";
import {
  PageHostProvider,
  usePageHost,
  type PageHostRegion,
} from "./pageHostBridge";
import { useModel } from "../model/documentModel";
import { documentCommands } from "../window/documentCommands";
import { mayTakeFocus } from "../window/keyboard";
import { watchKeys } from "../window/paneKeys";
import { StatusPage } from "../statusBar/registry";
import { dropPageProps } from "../pageDrops/registry";
import { Waiting } from "../components/shell/SurfaceState";

/** Each Workspace's surface, by its region instance: made on first use. */
const surfaces = new Map<number, PageSurface>();

/** A page host's surface: made, and its port asked for, on first use. */
export function pageHostSurface({
  instance,
  bridge,
}: PageHostRegion): PageSurface {
  const there = surfaces.get(instance);
  if (there !== undefined) return there;
  const made = new PageSurface();
  made.ask = (request) => bridge.askPage(request);
  made.writeClipboard = (text) => bridge.writeClipboard(text);
  made.say = (said) => {
    void bridge.tellPage(said);
  };
  // Its views' bindings: DevHub's commands for the Workspace in view.
  made.boundCommands = documentCommands;
  // Web frames: main asks the area for their files.
  made.useFrames(bridge.frames);
  // The Editor's theme and font its views wear is the document's
  // (`ShellDocument`).
  surfaces.set(instance, made);
  let newest = 0;
  // The port comes posted to the document, marked with the instance it is
  // for: every area's, and every Editor's, arrive here.
  window.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as {
      readonly type?: unknown;
      readonly instance?: unknown;
      readonly end?: ExtensionHostEndWire;
    } | null;
    if (event.source !== window || data?.type !== EXTENSION_HOST_PORT_MESSAGE)
      return;
    if (data.instance !== instance) return;
    const port = event.ports[0];
    if (port === undefined || data.end === undefined) {
      throw new Error("page host: the UI host's end came without its port");
    }
    // Crossed a newer end on the way: never used.
    if (data.end.generation <= newest) {
      port.close();
      return;
    }
    newest = data.end.generation;
    made.connect(
      new RpcPeer(channelOfMessagePort(port), {
        name: "UI ホスト",
        anomaly: (text) => {
          console.error(`[devhub] the Workspace's pages: ${text}`);
        },
      }),
    );
  });
  bridge.onExtensionHostState((state) => {
    if (state.state === "down")
      made.hostDown(state.message ?? "UI ホストが停止しています。");
  });
  made.askForPort = () => {
    bridge.startPageHostPages();
  };
  made.askForPort();
  return made;
}

/**
 * An extension's page at its place in a Workspace's tree
 * (`main/pane/extensionPages.ts`): opened on the Workspace's port when it is
 * first drawn and kept open while it is placed, shown while its place is
 * on screen, and given the keys as a tab's page is.
 *
 * `id` is the page's on the port, its repository unless said: a page
 * drawn in two places at once (its pane, and the card over a status item,
 * `StatusPageCard`) is two pages of one extension, each opened and closed
 * on its own.
 */
export function ExtensionPageFrame({
  repository,
  id = repository,
  title,
  visible,
}: {
  readonly repository: string;
  readonly id?: string;
  readonly title: string;
  readonly visible: boolean;
}) {
  const region = usePageHost();
  const surface = pageHostSurface(region);
  const [, opened] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    surface.open(id, repository);
    opened();
    return () => {
      surface.close(id);
    };
  }, [surface, id, repository]);
  // Not before it is first shown: a page restored and not looked at yet
  // loads no frame.
  const [drawn, draw] = useState(visible);
  if (visible && !drawn) draw(true);
  if (!drawn) return null;
  return <PageHostPage id={id} title={title} visible={visible} />;
}

/**
 * An extension's page in the card a status item opens over itself
 * (`StatusItem.card`, the manifest's `statusPage`): the same page as its
 * pane, drawn the same way on the Workspace's port, as a page of its own
 * (`status:<owner/repo>`) that is open while the card is. The card's size
 * and its keys' coming and going are the status bar's.
 */
export function StatusPageCard({
  workspaceId,
  repository,
  title,
}: {
  readonly workspaceId: string;
  readonly repository: string;
  readonly title: string;
}) {
  // The Workspace's port: main makes it once the Workspace's tree is shown,
  // which it is while its status bar is.
  const instance = useModel(
    ["arrangement"],
    ({ arrangement }) =>
      arrangement?.sides.find((one) => one.workspaceId === workspaceId)
        ?.instance,
  );
  return (
    // The card is the page's place: its notices are drawn in it.
    <StatusPage.Provider value={`status:${workspaceId}:${repository}`}>
      <div
        className="status-page-card"
        {...dropPageProps(`status:${workspaceId}:${repository}`)}
      >
        {instance === undefined ? (
          <Waiting label={`${title} を準備中…`} />
        ) : (
          <PageHostProvider instance={instance}>
            <ExtensionPageFrame
              repository={repository}
              id={`status:${repository}`}
              title={title}
              visible
            />
          </PageHostProvider>
        )}
      </div>
    </StatusPage.Provider>
  );
}

/**
 * The page drawn, and the home of its region's keys: it takes them as it
 * comes on screen if they are its region's (`mayTakeFocus`) and nothing in it
 * has them, and gives them on to its current region's web frame once that can
 * take them (`Frame.tsx`).
 */
function PageHostPage({
  id,
  title,
  visible,
}: {
  readonly id: string;
  readonly title: string;
  readonly visible: boolean;
}) {
  const region = usePageHost();
  const surface = pageHostSurface(region);
  const page: ExtensionPage | undefined = surface.pages.get(id);
  const host = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (page === undefined || !visible) return;
    page.setShown(true);
    const own = host.current;
    // The placement may have put the keys in its frame already
    // (`regionShown`): they stay there.
    if (
      own !== null &&
      !own.contains(document.activeElement) &&
      mayTakeFocus(own)
    )
      own.focus();
    const takeKeys = () => {
      host.current?.focus();
    };
    page.takeKeys = takeKeys;
    return () => {
      page.setShown(false);
      if (page.takeKeys === takeKeys) page.takeKeys = () => undefined;
    };
  }, [page, visible]);
  const [keys, setKeys] = useState(false);
  useEffect(() => {
    const own = host.current;
    return own === null ? undefined : watchKeys(own, setKeys);
  }, [page]);
  if (page === undefined) return null;
  return (
    <div
      ref={host}
      className="page-host-page"
      data-focus-home=""
      tabIndex={0}
      onPointerDown={(event) => {
        // A button of the page takes no focus of its own (its press is the
        // page's), so a press of it brings the keys to the page.
        const own = event.currentTarget;
        if (event.defaultPrevented && !own.contains(document.activeElement))
          own.focus();
      }}
      onKeyDownCapture={(event) => {
        // A page's field and a code view's `/` `?` line keep their keys.
        if (
          event.target instanceof HTMLElement &&
          (event.target.classList.contains(PAGE_INPUT) ||
            event.target.closest(`.${LINE_EDITOR}`) !== null)
        )
          return;
        const read = readKey(event.nativeEvent, false);
        if (read.kind !== "key") return;
        event.preventDefault();
        event.stopPropagation();
        page.key(read.key);
      }}
    >
      <ExtensionPageView page={page} title={title} keys={keys} />
    </div>
  );
}
