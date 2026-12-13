/**
 * The window's one document (`docs/window-and-pages.md`): every region of
 * the window drawn in it, laid out from the window's arrangement
 * (`arrangement.tsx`, `windowRegions`).
 *
 * # Paint order
 *
 * The browsers' pages are `<webview>`s in a layer before this root
 * (`side/webviewLayer.ts`), so everything here paints over them. The shell
 * region is in the flow (not positioned): its ground is painted with the
 * root's, under the webviews. Every other region is positioned and makes no
 * stacking context (`document.css`), so what is in it — a popover, a menu, a
 * divider — sits in the document's one stacking order (`tokens.css`) and
 * paints over the regions drawn after it: a popup is never trapped under a
 * region that happens to be laid over its own. The regions keep one order in
 * the document whatever is on screen (a region is never moved, which would
 * reset what it holds); the order is the draw order `windowRegions` gives
 * where two that are shown overlap, and the floating Sidebar is lifted by its
 * tier (`--z-sidebar`) rather than by moving.
 *
 * # A region not on screen
 *
 * Kept, at the rectangle it would have (so it does not lay itself out again
 * when it comes back), and skipped: `content-visibility: hidden`, which
 * draws nothing, lays nothing out, takes no input and no focus, and keeps
 * every element and its state.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { AppAppearance } from "../../ipc/appShell";
import type { LayoutChild, LayoutRect } from "../../model/windowLayout";
import { sidebarTrailingEdge } from "../../model/windowLayout";
import { workspaceTerminalPageId } from "../../ipc/terminal";
import { AppShell } from "../AppShell";
import { PageBoundary } from "../PageBoundary";
import { SidebarApp } from "../sidebar/SidebarApp";
import { AgentsApp, ConversationsApp } from "../agents/AgentsApp";
import { PaneApp } from "../pane/PaneApp";
import { SideApp } from "../side/SideApp";
import { WebviewLayer } from "../side/webviewLayer";
import { SheetHost } from "../components/shell/sheetHost";
import { PickerApp } from "../picker/PickerApp";
import { ToastsApp } from "../toasts/ToastsApp";
import { TooltipApp } from "../tooltip/TooltipApp";
import { mountEditor } from "../../editor/page/mount";
import { wearEditorTheme } from "../../editor/monaco/theme";
import { useWindowLayout } from "./arrangement";
import { shellBridge } from "./bridge";
import {
  mayTakeFocus,
  regionShown,
  regionKey,
  registerRegion,
  setBrowserPages,
} from "./keyboard";
import { isPopover } from "../../ipc/contract";
import { setPersonBindings } from "../../editor/page/personKeymap";
import "./document.css";

/** The Agent panes' zoom, from the appearance (`terminalZoom`). */
function usePaneZoom(): number {
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    let sequence = -1;
    const apply = (appearance: AppAppearance) => {
      if (appearance.sequence < sequence) return;
      sequence = appearance.sequence;
      setZoom(appearance.terminalZoom);
    };
    const off = shellBridge().onAppearance(apply);
    void shellBridge().getAppearance().then(apply);
    return off;
  }, []);
  return zoom;
}

function placed(rect: LayoutRect): CSSProperties {
  return {
    left: `${String(rect.x)}px`,
    top: `${String(rect.y)}px`,
    width: `${String(rect.width)}px`,
    height: `${String(rect.height)}px`,
  };
}

/**
 * One positioned region: laid at its rectangle, registered for the keyboard.
 * Exported for its test (`region.test.tsx`).
 */
export function Region({
  child,
  zoom,
  lifted = false,
  children,
}: {
  readonly child: LayoutChild;
  readonly zoom?: number;
  /** The floating Sidebar, over the content (`--z-sidebar`). */
  readonly lifted?: boolean;
  readonly children: ReactNode;
}) {
  const element = useRef<HTMLDivElement>(null);
  const key = regionKey(child.identity);
  const identity = useRef(child.identity);
  useLayoutEffect(() => {
    const own = element.current;
    if (own === null) throw new Error(`the ${key} region has no element`);
    return registerRegion(identity.current, own);
  }, [key]);
  const visible = child.visible;
  useLayoutEffect(() => {
    const own = element.current;
    if (visible && own !== null) regionShown(own);
  }, [visible]);
  const rect = child.rect;
  return (
    <div
      ref={element}
      className="region"
      data-region={child.identity.kind}
      data-hidden={child.visible ? undefined : ""}
      // A region kept but not shown is not there for the person: content
      // hidden still hit-tests its own box, and one later in the document
      // took the clicks meant for what is shown under it.
      inert={!child.visible}
      data-lifted={lifted ? "" : undefined}
      style={placed(rect)}
    >
      {zoom === undefined ? (
        <PageBoundary>{children}</PageBoundary>
      ) : (
        // The zoom inside the region, not on it: CSS `zoom` scales the
        // element's own lengths too, its rectangle among them, which is the
        // layout's and must not move. There at 100 % too, so a zoom changing
        // is a style changing, never what is in the region made again.
        <div
          className="region-zoomed"
          style={{ "--pane-zoom": String(zoom) } as CSSProperties}
        >
          <PageBoundary>{children}</PageBoundary>
        </div>
      )}
    </div>
  );
}

/** The shell region: in the flow, the whole window, its ground under the pages. */
function ShellRegion() {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const own = element.current;
    if (own === null) throw new Error("the shell region has no element");
    return registerRegion({ kind: "shell" }, own);
  }, []);
  return (
    <div ref={element} className="region-shell">
      <PageBoundary>
        <AppShell />
      </PageBoundary>
    </div>
  );
}

/** A Workspace's Editor, mounted once in its region and kept. */
function EditorRegion({ instance }: { readonly instance: number }) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const own = element.current;
    if (own === null) throw new Error("an Editor region has no element");
    void mountEditor(own, shellBridge().editor(instance), {
      instance,
      mayFocus: mayTakeFocus,
    });
    // Not unmounted: the Editor lives while its instance does, and its
    // region goes with it.
  }, [instance]);
  return <div ref={element} className="editor-region" />;
}

/**
 * The modal layer over everything, while a question is open: the region the
 * keyboard is placed on then, and the element its sheets are drawn in
 * (`SheetHost`), so a sheet's field is inside the region that has the keys.
 */
function ModalLayer() {
  const { modals } = useWindowLayout();
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const open = modals.length > 0;
  useLayoutEffect(() => {
    if (element === null) return undefined;
    return registerRegion({ kind: "picker" }, element);
  }, [element]);
  if (!open) return null;
  return (
    <div
      ref={setElement}
      className="modal-layer"
      data-popover={
        modals.every((one) => isPopover(one.request)) ? "" : undefined
      }
    >
      {element === null ? null : (
        <SheetHost.Provider value={element}>
          <PageBoundary>
            <PickerApp modals={modals} />
          </PageBoundary>
        </SheetHost.Provider>
      )}
    </div>
  );
}

/** The browsers' pages, in the layer under every region. */
function useWebviews(): WebviewLayer | undefined {
  const [layer, setLayer] = useState<WebviewLayer | undefined>(undefined);
  useEffect(() => {
    const element = document.getElementById("webviews");
    if (element === null)
      throw new Error("the document has no #webviews layer");
    const made = new WebviewLayer(element, { bridge: shellBridge() });
    setBrowserPages((workspaceId) => made.page(workspaceId));
    setLayer(made);
    return () => {
      setBrowserPages(() => undefined);
      made.dispose();
    };
  }, []);
  return layer;
}

export function ShellDocument() {
  const layout = useWindowLayout();
  const { arrangement, regions, size, state } = layout;
  const zoom = usePaneZoom();
  const webviews = useWebviews();

  // The person's bindings in the Editor's modes, for every Editor and code
  // view of this document (`editor/page/personKeymap.ts`).
  useEffect(() => shellBridge().onEditorKeybindings(setPersonBindings), []);
  // The Editor's theme and font, worn by the document: every Monaco it
  // draws (a right area's code views, the command line's sheet) is drawn
  // as the Editor is (`editor/monaco/theme.ts`).
  useEffect(
    () =>
      shellBridge().onEditorTheme((wire) => {
        wearEditorTheme(wire, document);
      }),
    [],
  );

  // Every webview laid out again when any region moved, came or went.
  useLayoutEffect(() => {
    webviews?.place();
  }, [webviews, regions]);

  const slots = useRef(
    new Map<string, (element: HTMLElement | null) => void>(),
  );
  const slotFor = useCallback(
    (workspaceId: string) => {
      let slot = slots.current.get(workspaceId);
      if (slot === undefined) {
        slot = (element) => {
          webviews?.slot(workspaceId, element ?? undefined);
        };
        slots.current.set(workspaceId, slot);
      }
      return slot;
    },
    [webviews],
  );
  useEffect(() => {
    slots.current.clear();
  }, [webviews]);

  const instances = useMemo(() => {
    const map = new Map<string, number>();
    for (const one of arrangement?.sides ?? [])
      map.set(`side:${one.workspaceId}`, one.instance);
    for (const one of arrangement?.editors ?? [])
      map.set(`editor:${one.workspaceId}`, one.instance);
    return map;
  }, [arrangement]);
  const terminalWorkspace = useMemo(
    () =>
      new Map(
        (arrangement?.workspaceTerminals ?? []).map((one) => [
          one.editorKey,
          one.workspaceId,
        ]),
      ),
    [arrangement],
  );

  // Each region in the order `windowRegions` gives, which is the same
  // whatever is on screen: no element is ever moved.
  const region = (child: LayoutChild): ReactNode => {
    const identity = child.identity;
    const key = regionKey(identity);
    switch (identity.kind) {
      case "shell":
        return <ShellRegion key={key} />;
      case "sidebar":
        return (
          <Region
            key={key}
            child={child}
            lifted={state?.sidebar.overlay === true}
          >
            <SidebarApp />
          </Region>
        );
      case "agents":
        return (
          <Region key={key} child={child}>
            <AgentsApp />
          </Region>
        );
      case "conversations":
        return (
          <Region key={key} child={child} zoom={zoom}>
            <ConversationsApp />
          </Region>
        );
      case "side": {
        const instance = instances.get(key);
        if (instance === undefined) throw new Error(`${key} has no instance`);
        return (
          <Region key={`${key}:${String(instance)}`} child={child}>
            <SideApp instance={instance} slot={slotFor(identity.workspaceId)} />
          </Region>
        );
      }
      case "workspaceTerminal": {
        const workspaceId = terminalWorkspace.get(identity.editorKey);
        if (workspaceId === undefined)
          throw new Error(`${key} has no Workspace`);
        return (
          <Region key={key} child={child} zoom={zoom}>
            <PaneApp terminalId={workspaceTerminalPageId(workspaceId)} />
          </Region>
        );
      }
      case "editor": {
        const instance = instances.get(key);
        if (instance === undefined) throw new Error(`${key} has no instance`);
        return (
          <Region key={`${key}:${String(instance)}`} child={child}>
            <EditorRegion instance={instance} />
          </Region>
        );
      }
      case "browserPage":
      case "picker":
        // Not regions `windowRegions` lays: the page is a webview in its own
        // layer, the questions are the modal layer.
        throw new Error(`${key} is not a laid region`);
    }
  };

  return (
    <>
      {regions.map(region)}
      <ModalLayer />
      {/* Each its own boundary: what tells of a failure is not taken down
          by one elsewhere, nor takes the rest down with it. */}
      <PageBoundary>
        <ToastsApp />
      </PageBoundary>
      <PageBoundary>
        <TooltipApp
          windowSize={size}
          column={state === undefined ? 0 : sidebarTrailingEdge(size, state)}
        />
      </PageBoundary>
    </>
  );
}
