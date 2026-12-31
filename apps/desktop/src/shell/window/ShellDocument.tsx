/**
 * The window's one document (`docs/window-and-pages.md`): every region of the
 * window drawn in it, laid out from the window's arrangement
 * (`arrangement.tsx`, `windowRegions`) and painted in the order `document.css`
 * says.
 */

import { PAGE_KIND } from "../../model/page";
import { keyedPage } from "./pageAbout";
import { isNowhere } from "./focusAt";
import type { RegionInstanceWire } from "../../ipc/window";
import { type WorkspaceId } from "../../model/ids";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  browserPageIn,
  ownPageKey,
  type PlacedChild,
  regionKey,
  sidebarTrailingEdge,
  statusBarRect,
  statusPage,
} from "../../model/windowLayout";
import { AppShell } from "../AppShell";
import { PageBoundary } from "../PageBoundary";
import { SidebarApp } from "../sidebar/SidebarApp";
import { AgentsApp } from "../agents/AgentsApp";
import { PaneApp } from "../pane/PaneApp";
import { PageApp } from "../pane/PageApp";
import { BrowserPlaces } from "../pageHost/browserPlaces";
import { FloatHost } from "../components/shell/floatHost";
import { PickerApp } from "../picker/PickerApp";
import { resumePicker } from "../picker/resume";
import { ToastsApp } from "../toasts/ToastsApp";
import { TooltipApp } from "../tooltip/TooltipApp";
import { mountEditor } from "../../editor/page/mount";
import { wearEditorTheme } from "../../editor/monaco/theme";
import { useWindowLayout, windowLayout } from "./arrangement";
import { shellBridge } from "./bridge";
import {
  placedRegion,
  placeAgain,
  regionShown,
  registerRegion,
  browserPageShown,
  setBrowserPages,
} from "./keyboard";
import { setPersonBindings } from "../../editor/page/personKeymap";
import { listenPageDrops } from "../pageDrops/router";
import { followCommandHistory } from "../../editor/page/commandHistory";
import { inCommandLine, openCommandLine } from "../../editor/page/lineLayer";
import { DocumentCommandLine } from "./DocumentCommandLine";
import { Region, type RegionProps } from "./Region";
import { StatusBar } from "../statusBar/StatusBar";
import { StatusPage } from "../statusBar/registry";
import { useGlanceLeft, usePaneMotion } from "./paneGlide";
import { useLingering, useNudge } from "../motion";
import type { OpenModal } from "../../ipc/modals";
import { watchSlots } from "./slots";
import { editorTreeOptions } from "./editorTree";
import { StatusPageCard } from "../pageHost/PageHostPages";
import { documentModel, useModel } from "../model/documentModel";
import { usePressGuard, Waits } from "./byItself";
import { monospaceFontOf } from "../../model/fontFamily";
import type { Size } from "../../model/geometry";
import { terminalCell } from "../grid/cellFont";
import { floatLayer } from "./floats";
import { createPortal } from "react-dom";
import "./document.css";

function usePaneZoom(): number {
  return useModel(
    ["appearance"],
    (model) => model.appearance?.terminalZoom ?? 1,
  );
}

function useTerminalCell(zoom: number): Size {
  const font = useModel(
    ["appearance"],
    ({ appearance }) => appearance && monospaceFontOf(appearance),
  );
  return useMemo(() => terminalCell(font, zoom), [font, zoom]);
}

function instancesOf(
  sides: readonly RegionInstanceWire[] = [],
): ReadonlyMap<WorkspaceId, number> {
  return new Map(sides.map((one) => [one.workspaceId, one.instance]));
}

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

function EditorRegion({ instance, workspaceId }: RegionInstanceWire) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const own = element.current;
    if (own === null) throw new Error("an Editor region has no element");
    const bridge = shellBridge();
    const stop = mountEditor(own, bridge.editor(instance), {
      instance,
      ...editorTreeOptions(bridge, workspaceId),
      workspaceId,
      statusKey: (windowId) =>
        keyedPage(ownPageKey(windowId), {
          kind: "page",
          workspaceId,
          pageId: windowId,
        }),
      pageCard: (repository, title) => (
        <StatusPageCard
          workspaceId={workspaceId}
          repository={repository}
          title={title}
        />
      ),
    });
    // Its region going (its Workspace's pages discarded, or the page made
    // again as a new instance): it stops hearing the tree and the slots,
    // which the next Editor of the Workspace is given.
    return () => {
      void stop.then((stopped) => {
        stopped();
      });
    };
  }, [instance, workspaceId]);
  return <div ref={element} className="editor-region" />;
}

/**
 * One question's place on the layer: what it draws is portalled here, so
 * when it is answered it stays, `inert`, for its leaving (`macos.css`,
 * `.modal-slot[data-leaving]`) and then goes.
 */
function ModalSlot({
  modal,
  leaving,
}: {
  readonly modal: OpenModal;
  readonly leaving: boolean;
}) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const waits = modal.waits !== undefined;
  const guard = usePressGuard(waits);
  // The sheet itself, not the dim behind it.
  useNudge(
    () =>
      element?.querySelector<HTMLElement>("[role=alertdialog], [role=dialog]"),
    modal.again ?? 0,
  );
  return (
    <div
      ref={setElement}
      className="modal-slot"
      data-leaving={leaving ? "" : undefined}
      data-waits={waits ? "" : undefined}
      inert={leaving}
      {...guard}
    >
      {element === null ? null : (
        <FloatHost.Provider value={element}>
          <Waits.Provider value={modal.waits === "stay"}>
            <PageBoundary>
              <PickerApp modals={[modal]} />
            </PageBoundary>
          </Waits.Provider>
        </FloatHost.Provider>
      )}
    </div>
  );
}

/**
 * The modal layer over everything, while a question is open: the region the
 * keyboard is placed on then, and the element its sheets are drawn in
 * (`FloatHost`), so a sheet's field is inside the region that has the keys.
 */
function ModalLayer() {
  const modals = useWindowLayout((layout) => layout.modals);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const drawn = useLingering(modals, (one) => one.id);
  const open = drawn.length > 0;
  useLayoutEffect(() => {
    if (element === null) return undefined;
    return registerRegion({ kind: "picker" }, element);
  }, [element]);
  // One closed over another: the one under it has the keyboard.
  const newest = modals.at(-1)?.id;
  useLayoutEffect(() => {
    if (element !== null) regionShown(element);
  }, [element, newest]);
  if (!open) return null;
  // It covers the window, so with only leavings in it it is `inert` as they
  // are: a press then is on what is under it.
  return createPortal(
    <div ref={setElement} className="modal-layer" inert={modals.length === 0}>
      {drawn.map(({ item, leaving }) => (
        <ModalSlot key={item.id} modal={item} leaving={leaving} />
      ))}
    </div>,
    floatLayer(document),
  );
}

function useBrowserPlaces(): BrowserPlaces | undefined {
  const [places, setPlaces] = useState<BrowserPlaces | undefined>(undefined);
  useEffect(() => {
    const element = document.getElementById("browser-stills");
    if (element === null)
      throw new Error("the document has no #browser-stills layer");
    const bridge = shellBridge();
    const made = new BrowserPlaces(element, {
      bridge: {
        browserPlaces: bridge.browserPlaces,
        onBrowserStill: bridge.onBrowserStill,
        focusBrowserPage: bridge.focusBrowserPage,
        onBrowserTargetUrl: bridge.onBrowserTargetUrl,
      },
      shown: browserPageShown,
      lifted: () =>
        windowLayout(documentModel().get()).state?.sidebar.overlay === true,
    });
    setBrowserPages((page) => made.page(page));
    const off = watchSlots("browser", ({ workspaceId, page }, element) => {
      made.slot({ workspaceId, pageId: page.id }, element);
    });
    setPlaces(made);
    return () => {
      off();
      setBrowserPages(() => undefined);
      made.dispose();
    };
  }, []);
  return places;
}

/**
 * One region of the document, with what it holds: drawn again only when its
 * place (`child`, the last one's object where it did not move), its leaving,
 * its zoom or the Workspace's instance changed. What it holds reads the
 * rest of what it draws from the Model itself.
 */
const LaidRegion = memo(function LaidRegion({
  child,
  leaving,
  lifted,
  zoom,
  workspaceId,
  instance,
}: Required<Omit<RegionProps, "children">> & {
  /** A tree's, a page's or an Editor's Workspace. */
  readonly workspaceId: WorkspaceId | undefined;
  /** A page's port to the UI host, or an Editor's instance. */
  readonly instance: number | undefined;
}) {
  const identity = child.identity;
  const key = regionKey(identity);
  switch (identity.kind) {
    case "shell":
      return <ShellRegion />;
    case "sidebar":
      return (
        <Region child={child} lifted={lifted}>
          <SidebarApp />
        </Region>
      );
    case "agents":
      return (
        <Region child={child}>
          <StatusPage.Provider value="agents">
            <AgentsApp shown={child.visible} />
          </StatusPage.Provider>
        </Region>
      );
    case "tree":
      if (workspaceId === undefined) return null;
      return (
        <Region child={child}>
          <PaneApp workspaceId={workspaceId} size={child.rect} zoom={zoom} />
        </Region>
      );
    case "page":
      return (
        <Region child={child} zoom={zoom} leaving={leaving}>
          <StatusPage.Provider
            value={keyedPage(key, {
              kind: "page",
              workspaceId: identity.workspaceId,
              pageId: identity.page.id,
              ...(PAGE_KIND[identity.page.content.kind].inStrip
                ? { paneId: identity.paneId }
                : {}),
            })}
          >
            <PageApp
              workspaceId={identity.workspaceId}
              page={identity.page}
              visible={child.visible}
              instance={instance}
            />
          </StatusPage.Provider>
        </Region>
      );
    case "editor":
      return (
        <Region child={child}>
          <EditorRegion
            instance={instance ?? -1}
            workspaceId={identity.workspaceId}
          />
        </Region>
      );
    case "picker":
      // Not a region `windowRegions` lays: the questions are the modal
      // layer.
      throw new Error(`${key} is not a laid region`);
  }
});

/**
 * What has the keys, for the command line (`docs/keybindings.md`, "Where it
 * is typed"): a line open already; else, with the keyboard placed on the
 * tree on screen (its region, a page's, an Editor page's), the place
 * its tree focuses — an Editor window there is its Editor's, whatever the
 * DOM focus is; else the region the keyboard is placed on.
 */
function withTheKeys(): Element | null {
  const active = document.activeElement;
  if (active !== null && inCommandLine(active)) return active;
  const placed = placedRegion();
  const kind = placed?.dataset.region;
  if (kind === "tree" || kind === "page" || kind === "editor") {
    const focused = document.querySelector(
      ".region[data-region='page']:not([data-hidden]) .pane-page[data-focused]",
    );
    if (focused !== null) return focused;
  }
  if (!isNowhere(active)) return active;
  return placed ?? null;
}

export function ShellDocument() {
  const layout = useWindowLayout((whole) => whole);
  const { arrangement, regions, size, state } = layout;
  const ghosts = useRef<HTMLDivElement>(null);
  const zoom = usePaneZoom();
  const browserPages = useBrowserPlaces();

  useEffect(() => shellBridge().onEditorKeybindings(setPersonBindings), []);
  useEffect(() => {
    const bridge = shellBridge();
    return listenPageDrops({ pathForFile: (file) => bridge.pathForFile(file) });
  }, []);
  useEffect(
    () =>
      shellBridge().onEditorTheme((wire) => {
        const wear = () => {
          wearEditorTheme(wire, document);
        };
        // A test holds the look back (`window.devhubHoldTheme`, set before
        // the document runs: `test/app/command-line.mjs`), to type before it.
        const hold = (
          window as { devhubHoldTheme?: (wear: () => void) => void }
        ).devhubHoldTheme;
        if (hold === undefined) wear();
        else hold(wear);
      }),
    [],
  );

  useEffect(() => followCommandHistory(shellBridge()), []);
  useEffect(
    () =>
      shellBridge().onOpenCommandLine(() => {
        openCommandLine(withTheKeys());
      }),
    [],
  );

  useEffect(() => shellBridge().onResumePicker(resumePicker), []);

  useEffect(
    () =>
      shellBridge().onFocusStatusBar(() => {
        document
          .querySelector<HTMLElement>(".status-bar button")
          ?.focus({ preventScroll: true });
      }),
    [],
  );

  useLayoutEffect(() => {
    browserPages?.place();
  }, [browserPages, regions, size, state]);

  usePaneMotion(regions, layout.input, ghosts, useTerminalCell(zoom));
  // The page of a glance that leaves lingers; any other region that goes is
  // gone at once, a browser's page among them (`docs/pane-motion.md`).
  const glanceLeft = useGlanceLeft(layout.input);
  const drawn = useLingering(
    regions,
    (child) => regionKey(child.identity),
    () => glanceLeft,
  ).filter(
    ({ item, leaving }) =>
      !leaving ||
      (item.identity.kind === "page" &&
        browserPageIn(item.identity) === undefined),
  );

  const sideInstances = useMemo(
    () => instancesOf(arrangement?.sides),
    [arrangement],
  );
  const editorInstances = useMemo(
    () => instancesOf(arrangement?.editors),
    [arrangement],
  );
  const treeWorkspace = useMemo(
    () =>
      new Map(
        (arrangement?.trees ?? []).map((one) => [
          one.editorKey,
          one.workspaceId,
        ]),
      ),
    [arrangement],
  );

  const region = (child: PlacedChild, leaving: boolean) => {
    const identity = child.identity;
    const key = regionKey(identity);
    const workspaceId =
      identity.kind === "tree"
        ? treeWorkspace.get(identity.editorKey)
        : identity.kind === "page" || identity.kind === "editor"
          ? identity.workspaceId
          : undefined;
    const instance =
      identity.kind === "page"
        ? sideInstances.get(identity.workspaceId)
        : identity.kind === "editor"
          ? editorInstances.get(identity.workspaceId)
          : undefined;
    if (identity.kind === "tree" && workspaceId === undefined)
      throw new Error(`${key} has no Workspace`);
    if (identity.kind === "editor" && instance === undefined)
      throw new Error(`${key} has no instance`);
    return (
      <LaidRegion
        key={identity.kind === "editor" ? `${key}:${String(instance)}` : key}
        child={child}
        leaving={leaving}
        lifted={identity.kind === "sidebar" && state?.sidebar.overlay === true}
        zoom={zoom}
        workspaceId={workspaceId}
        instance={instance}
      />
    );
  };

  return (
    <>
      <div className="pane-ghosts" ref={ghosts} aria-hidden="true" />
      {drawn.map((one) => region(one.item, one.leaving))}
      {state === undefined ? null : (
        <PageBoundary>
          <StatusBar
            rect={statusBarRect({ windowSize: size, state })}
            page={
              layout.input === undefined ? undefined : statusPage(layout.input)
            }
            back={placeAgain}
          />
        </PageBoundary>
      )}
      <ModalLayer />
      <PageBoundary>
        <DocumentCommandLine />
      </PageBoundary>
      {/* Each its own boundary: what tells of a failure is not taken down
          by one elsewhere, nor takes the rest down with it. */}
      <PageBoundary>
        <ToastsApp />
      </PageBoundary>
      {createPortal(
        <PageBoundary>
          <TooltipApp
            windowSize={size}
            column={
              state === undefined
                ? 0
                : sidebarTrailingEdge({ windowSize: size, state })
            }
          />
        </PageBoundary>,
        floatLayer(document),
      )}
    </>
  );
}
