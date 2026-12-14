/**
 * A Workspace's terminal: its layout tree (`model/layoutTree.ts`), drawn.
 * The tree is DevHub's, kept in the app model and carried on the snapshot
 * (`terminalLayout`); this page draws it and nothing else — the tab strip
 * (`shell/components/tabStrip/TabStrip.tsx`) when there is more than one
 * tab, the tab on screen's panes where their shares put them, a border
 * between each two, and in each pane a terminal resident: one terminal
 * surface on the resident's PTY (`residentSurfaceKey`), drawn by the pty
 * host's view of it. A zoomed pane fills its tab.
 *
 * Every pane of every tab stays mounted while it lives, keyed by its id,
 * so choosing a tab, splitting, zooming or moving a pane never attaches a
 * terminal again: what is off screen is hidden (and reports no size).
 *
 * # Where this region is
 *
 * The Workspace's editor area while its terminal is what it shows, the
 * Orchestrator's Terminal tab, or the right area's ターミナル (main's
 * `terminalShown`). The divider beside it is the document's.
 *
 * # Its contract with main
 *
 * - **reads**: the snapshot (the Workspace and its `terminalLayout`), the
 *   appearance (the terminal's font, margin and theme).
 * - **is pushed**: `snapshotChanged`, `appearanceChanged`, `themeChanged`.
 * - **asks**: `paneShown` (its area in cells, which starts the terminal
 *   when it has none), `paneAct` (the pointer's gestures as `pane` words:
 *   a tab chosen, moved or made, a pane clicked, a border double-clicked),
 *   `paneDivide` (a border dragged), and the terminal channels.
 * - **draws no failure it raised**: what goes wrong here is handed to main.
 *
 * Everything the pointer does here is a `pane` command, so the keys
 * (`[[keybindings]]`), the `:` line and `devhub pane …` do the same.
 */

import { startupMark } from "../startupMarks";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { shellBridge } from "../window/bridge";
import {
  useAppearance,
  useProjection,
  useRaiseFailure,
} from "../model/pageModel";
import { TerminalSurface } from "../terminal/TerminalSurface";
import {
  DEFAULT_TERMINAL_MARGIN,
  type TerminalAppearance,
} from "../terminal/theme";
import {
  residentSurfaceKey,
  workspaceOfTerminalPage,
} from "../../ipc/terminal";
import type { WorkspaceLayout, LayoutNode } from "../../model/layoutTree";
import type { PaneBridge } from "../../ipc/contract";
import { TabStrip } from "../components/tabStrip/TabStrip";
import { TAB_STRIP_HEIGHT } from "../components/tabStrip/metrics";
import { Glyph } from "../components/sidebar/icons";
import { measureFont } from "../grid/painter";
import { terminalCellFont } from "../grid/cellFont";

export function PaneApp({ terminalId }: { readonly terminalId: string }) {
  const bridge = useMemo(() => shellBridge(), []);
  const reportFailure = useRaiseFailure(bridge);
  // This page asks no questions; a confirmation, should one ever come back
  // from a dispatch here, is the picker's to draw.
  const { state } = useProjection(bridge, reportFailure, () => {});
  const appearance = useAppearance(bridge, reportFailure);
  if (appearance !== undefined) startupMark("pane:appearance");
  if (state.status !== "ready") return null;
  startupMark("pane:projection");
  const workspaceId = workspaceOfTerminalPage(terminalId);
  const workspace =
    workspaceId === undefined
      ? undefined
      : state.snapshot.workspaces.find((one) => one.id === workspaceId);
  // The pane outlives its Workspace by at most one projection: main takes
  // the view away once the Workspace is gone from the model.
  if (!workspace) return null;
  return (
    <LayoutView
      bridge={bridge}
      reportFailure={reportFailure}
      workspaceId={workspace.id}
      label={workspace.label}
      layout={workspace.terminalLayout}
      appearance={appearance}
    />
  );
}

/** A rectangle of the tab, in fractions of it. */
interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** The border after child `index` of the split at `path`. */
interface Border {
  readonly path: readonly number[];
  readonly index: number;
  readonly axis: "row" | "column";
  /** The split's own rectangle. */
  readonly split: Box;
  /** Its children's shares of the split, summing to 1. */
  readonly shares: readonly number[];
}

/** A drag's shares, drawn until the snapshot carries them. */
interface Dividing {
  readonly tab: number;
  readonly path: string;
  readonly shares: readonly number[];
}

/** The tab's panes' rectangles and its borders, a drag's shares laid over. */
function lay(
  root: LayoutNode,
  dividing: Dividing | undefined,
): { panes: Map<string, Box>; borders: Border[] } {
  const panes = new Map<string, Box>();
  const borders: Border[] = [];
  const walk = (node: LayoutNode, box: Box, path: readonly number[]) => {
    if (node.kind === "resident") {
      panes.set(node.id, box);
      return;
    }
    const whole = node.children.reduce((a, c) => a + c.weight, 0);
    const dragged =
      dividing !== undefined &&
      dividing.path === path.join(".") &&
      dividing.shares.length === node.children.length
        ? dividing.shares
        : undefined;
    const shares =
      dragged ?? node.children.map((child) => child.weight / whole);
    let at = 0;
    node.children.forEach((child, index) => {
      const share = shares[index]!;
      const inner: Box =
        node.axis === "row"
          ? { x: box.x + at * box.w, y: box.y, w: share * box.w, h: box.h }
          : { x: box.x, y: box.y + at * box.h, w: box.w, h: share * box.h };
      walk(child.node, inner, [...path, index]);
      at += share;
      if (index < node.children.length - 1)
        borders.push({ path, index, axis: node.axis, split: box, shares });
    });
  };
  walk(root, { x: 0, y: 0, w: 1, h: 1 }, []);
  return { panes, borders };
}

const percent = (n: number) => `${String(n * 100)}%`;

function LayoutView({
  bridge,
  reportFailure,
  workspaceId,
  label,
  layout,
  appearance,
}: {
  readonly bridge: PaneBridge;
  readonly reportFailure: (failure: unknown) => void;
  readonly workspaceId: string;
  readonly label: string;
  readonly layout: WorkspaceLayout | undefined;
  readonly appearance: TerminalAppearance | undefined;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map());
  const [dividing, setDividing] = useState<Dividing | undefined>();
  const act = useCallback(
    (words: readonly string[]) => {
      bridge.paneAct(workspaceId, words).catch(reportFailure);
    },
    [bridge, workspaceId, reportFailure],
  );

  // The area in cells, told to main whenever it changes: what a new pane
  // is spawned at, and what starts the terminal when there is none.
  const fontFamily = appearance?.terminalFontFamily;
  const fontSize = appearance?.terminalFontSize;
  const lineHeight = appearance?.terminalLineHeight;
  const margin = appearance?.terminalMargin ?? DEFAULT_TERMINAL_MARGIN;
  const tabs = layout?.tabs.length ?? 1;
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const cell = measureFont(
      terminalCellFont({
        terminalFontFamily: fontFamily,
        terminalFontSize: fontSize,
        terminalLineHeight: lineHeight,
      }),
    );
    let told = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tell = () => {
      const { width, height } = body.getBoundingClientRect();
      // A hidden page measures as nothing: it tells nothing.
      if (width <= 0 || height <= 0) return;
      const area = {
        cols: Math.max(2, Math.floor((width - 2 * margin) / cell.width)),
        rows: Math.max(2, Math.floor((height - 2 * margin) / cell.height)),
      };
      const key = `${String(area.cols)}x${String(area.rows)}`;
      if (key === told) return;
      told = key;
      bridge.paneShown(workspaceId, area).catch(reportFailure);
    };
    tell();
    const observer = new ResizeObserver(() => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(tell, 100);
    });
    observer.observe(body);
    return () => {
      observer.disconnect();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [
    bridge,
    workspaceId,
    reportFailure,
    fontFamily,
    fontSize,
    lineHeight,
    margin,
    tabs,
  ]);

  const active = layout === undefined ? undefined : layout.tabs[layout.active];
  const placed = useMemo(
    () =>
      layout?.tabs.map((tab, index) =>
        lay(tab.root, dividing?.tab === index ? dividing : undefined),
      ) ?? [],
    [layout, dividing],
  );
  const shown = placed[layout?.active ?? -1];

  const startDivide = (
    event: ReactPointerEvent<HTMLDivElement>,
    border: Border,
  ) => {
    const body = bodyRef.current;
    if (event.button !== 0 || !body || layout === undefined) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const pointer = event.pointerId;
    handle.setPointerCapture(pointer);
    const tab = layout.active;
    const rect = body.getBoundingClientRect();
    const row = border.axis === "row";
    const start = row
      ? rect.left + border.split.x * rect.width
      : rect.top + border.split.y * rect.height;
    const extent = row
      ? border.split.w * rect.width
      : border.split.h * rect.height;
    const before = border.shares
      .slice(0, border.index)
      .reduce((a, b) => a + b, 0);
    const pair =
      border.shares[border.index]! + border.shares[border.index + 1]!;
    const cell = measureFont(
      terminalCellFont({
        terminalFontFamily: fontFamily,
        terminalFontSize: fontSize,
        terminalLineHeight: lineHeight,
      }),
    );
    // A pane keeps two cells at least.
    const least = Math.min(
      pair / 2,
      (2 * (row ? cell.width : cell.height) + 2 * margin) / extent,
    );
    let shares = border.shares;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      const at = ((row ? e.clientX : e.clientY) - start) / extent - before;
      const first = Math.min(pair - least, Math.max(least, at));
      shares = border.shares.map((share, i) =>
        i === border.index
          ? first
          : i === border.index + 1
            ? pair - first
            : share,
      );
      setDividing({ tab, path: border.path.join("."), shares });
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (handle.hasPointerCapture(pointer))
        handle.releasePointerCapture(pointer);
      if (shares === border.shares || e.type !== "pointerup") {
        setDividing(undefined);
        return;
      }
      bridge
        .paneDivide(workspaceId, tab, border.path, shares)
        .catch(reportFailure)
        .finally(() => {
          setDividing(undefined);
        });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  const residents =
    layout?.tabs.flatMap((_tab, index) =>
      [...(placed[index]?.panes.keys() ?? [])].map((id) => ({
        id,
        tab: index,
      })),
    ) ?? [];
  // Sorted by id, so a pane that moves between tabs is the same element.
  residents.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return (
    <div className="app-shell pane-page">
      {layout !== undefined && layout.tabs.length > 1 ? (
        <TabStrip
          label={`${label} のターミナルのタブ`}
          style={{ height: TAB_STRIP_HEIGHT }}
          tabs={layout.tabs.map((tab, index) => {
            const title = titles.get(tab.focused) ?? "";
            const number = String(index + 1);
            return {
              key: tab.focused,
              icon: <Glyph name="terminal" />,
              label: title === "" ? `ターミナル ${number}` : title,
              current: index === layout.active,
              title: `${title === "" ? "ターミナル" : title}  ·  pane tab ${number}`,
            };
          })}
          onSelect={(index) => {
            act(["tab", String(index + 1)]);
          }}
          onMove={(from, to) => {
            // `tab move` moves the tab on screen: the dragged one is shown first.
            bridge
              .paneAct(workspaceId, ["tab", String(from + 1)])
              .then(() =>
                bridge.paneAct(workspaceId, ["tab", "move", String(to + 1)]),
              )
              .catch(reportFailure);
          }}
          onNew={() => {
            act(["tab", "new"]);
          }}
        />
      ) : null}
      <div className="pane-body pane-layout" ref={bodyRef}>
        {residents.map(({ id, tab }) => {
          const tabShown = layout !== undefined && tab === layout.active;
          const zoomed = layout?.tabs[tab]?.zoomed;
          const visible = tabShown && (zoomed === undefined || zoomed === id);
          const box =
            zoomed === id
              ? { x: 0, y: 0, w: 1, h: 1 }
              : (placed[tab]?.panes.get(id) ?? { x: 0, y: 0, w: 1, h: 1 });
          const focused = layout?.tabs[tab]?.focused === id;
          return (
            <div
              key={id}
              className="pane-resident"
              data-resident={id}
              data-focused={focused && tabShown ? "" : undefined}
              hidden={!visible}
              style={{
                left: percent(box.x),
                top: percent(box.y),
                width: percent(box.w),
                height: percent(box.h),
              }}
              onMouseDown={() => {
                if (!focused || !tabShown) act(["focus", id]);
              }}
            >
              <TerminalSurface
                surfaceKey={residentSurfaceKey(workspaceId, id)}
                surfaceLabel={`${label} terminal`}
                appearance={appearance}
                hideTitle
                hidden={!visible}
                takesFocus={focused && tabShown}
                onTitle={(title) => {
                  setTitles((before) =>
                    before.get(id) === title
                      ? before
                      : new Map(before).set(id, title),
                  );
                }}
              />
            </div>
          );
        })}
        {active?.zoomed !== undefined
          ? null
          : (shown?.borders ?? []).map((border) => {
              const row = border.axis === "row";
              const offset = border.shares
                .slice(0, border.index + 1)
                .reduce((a, b) => a + b, 0);
              const style = row
                ? {
                    left: percent(border.split.x + offset * border.split.w),
                    top: percent(border.split.y),
                    height: percent(border.split.h),
                  }
                : {
                    top: percent(border.split.y + offset * border.split.h),
                    left: percent(border.split.x),
                    width: percent(border.split.w),
                  };
              return (
                <div
                  key={`${border.path.join(".")}:${String(border.index)}`}
                  className="pane-border"
                  data-axis={border.axis}
                  data-dragging={
                    dividing?.path === border.path.join(".") ? "" : undefined
                  }
                  style={style}
                  onPointerDown={(event) => {
                    startDivide(event, border);
                  }}
                  onDoubleClick={() => {
                    act(["equalize"]);
                  }}
                />
              );
            })}
      </div>
    </div>
  );
}
