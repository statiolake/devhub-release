/**
 * A right area's extension tabs (`page.placement: "side"`): each side
 * page of the configured extensions (`SideWire.pages`) is a tab after
 * DevHub's, with its title, its badge (`page.setBadge`) and its `Cmd+Q`
 * chord (main binds it, `main/shell/chords.ts`). The pages are drawn here,
 * by the Editor's renderer (`editor/page/extensionPage`), on this area's own
 * port to the UI host's broker (`startSidePages`): a side page is opened
 * the first time its tab is in front, and stays open (its badge on the
 * strip) while it is configured; shown while its tab is in front.
 *
 * Keys: the page's, all of them but `Cmd+Q` chords (main's) — there is no
 * Editor around it, so `CTRL-W`, `:` and `q` are free for its actions.
 * They are taken in the capture phase, so a view's Monaco, which a
 * click focuses, never hears one; a `PAGE_INPUT` field and the command
 * line (`LINE_EDITOR`) keep their own.
 */

import { useEffect, useReducer, useRef, useSyncExternalStore } from "react";
import type { SidePageWire } from "../../ipc/contract";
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
import { useSideRegion, type SideRegion } from "./sideBridge";
import { documentCommands } from "../window/documentCommands";

/**
 * One right area's pages: its surface, made on first use with its own port
 * to the UI host's broker, and the pages that have been in front.
 */
interface AreaPages {
  surface: PageSurface | undefined;
  /**
   * The side pages that have been in front since they were configured: each
   * is open (its `ui` part started) from then on, so a tab that has never
   * been clicked has started nothing (the extension starts at its first use).
   */
  readonly shownOnce: Set<string>;
}

const areas = new Map<number, AreaPages>();

function areaPages(instance: number): AreaPages {
  let area = areas.get(instance);
  if (area === undefined) {
    area = { surface: undefined, shownOnce: new Set() };
    areas.set(instance, area);
  }
  return area;
}

/** The area's surface: made, and its port asked for, on first use. */
export function sideSurface({ instance, bridge }: SideRegion): PageSurface {
  const area = areaPages(instance);
  if (area.surface !== undefined) return area.surface;
  const made = new PageSurface({ placement: "side" });
  made.ask = (request) => bridge.askPage(request);
  made.writeClipboard = (text) => bridge.writeClipboard(text);
  // Its views' bindings: DevHub's commands for the Workspace in view.
  made.boundCommands = documentCommands;
  // Web frames: main asks the area for their files.
  made.useFrames(bridge.frames);
  // The Editor's theme and font its views wear is the document's
  // (`ShellDocument`).
  area.surface = made;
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
      throw new Error("side page: the UI host's end came without its port");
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
          console.error(`[devhub] the right area's pages: ${text}`);
        },
      }),
    );
  });
  bridge.startSidePages();
  return made;
}

/**
 * The side pages open: each one whose tab has been in front, opened when
 * it first is and kept open while it is configured; drawn again once they
 * are.
 */
export function useSidePages(
  pages: readonly SidePageWire[],
  front: string | undefined,
): void {
  const region = useSideRegion();
  const { shownOnce } = areaPages(region.instance);
  const configured = pages.map((one) => one.repository);
  const inFront = pages.find((one) => one.tab === front)?.repository;
  if (inFront !== undefined) shownOnce.add(inFront);
  for (const repository of [...shownOnce]) {
    if (!configured.includes(repository)) shownOnce.delete(repository);
  }
  const wanted = [...shownOnce].sort().join("\n");
  const [, opened] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    // No side page open, no port: the UI host is not started for an area alone.
    if (wanted === "" && areaPages(region.instance).surface === undefined)
      return;
    const s = sideSurface(region);
    const keep = new Set(wanted === "" ? [] : wanted.split("\n"));
    for (const repository of keep) {
      if (!s.pages.has(repository)) s.open(repository, repository);
    }
    for (const id of [...s.pages.keys()]) {
      if (!keep.has(id)) s.close(id);
    }
    opened();
  }, [wanted, region]);
}

/** A side page's badge, as its part last set it. */
export function useBadge(repository: string): number | string | undefined {
  const page = sideSurface(useSideRegion()).pages.get(repository);
  return useSyncExternalStore(
    (listener) => page?.subscribe(listener) ?? (() => undefined),
    () => page?.badge,
  );
}

/** The page in front: drawn, shown, and given the keys. */
export function SidePage({ wire }: { readonly wire: SidePageWire }) {
  const region = useSideRegion();
  const surface = sideSurface(region);
  const page: ExtensionPage | undefined = surface.pages.get(wire.repository);
  const host = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (page === undefined) return;
    page.setShown(true);
    host.current?.focus();
    // A web frame gives the keys back to the tab, `<C-w>` as typed here.
    surface.onLeaveFrame = (left, key) => {
      host.current?.focus();
      if (key !== undefined) left.key(key);
    };
    return () => {
      page.setShown(false);
    };
  }, [page, surface]);
  if (page === undefined) return null;
  return (
    <div
      ref={host}
      className="side-page"
      tabIndex={0}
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
      <ExtensionPageView page={page} title={wire.title} keys />
    </div>
  );
}
