/**
 * The projection seam: model values in, App Shell wire values out.
 *
 * A port of `crates/devhub-app-core/src/shell.rs`. Nothing downstream of here
 * knows about the model's classes, and nothing upstream knows about camelCase
 * or `kind` tags. Both directions live in this one file so a change to the
 * contract has exactly one place to be wrong.
 */

import { terminalRefusalInUi } from "./turns.js";
import { describeFailure, scrubSecrets } from "./describeFailure.js";
import { metaKeyProblem, metaValueProblem } from "./agentMeta.js";
import { modelOf } from "./agentModel.js";
import {
  agentId as parseAgentId,
  agentProfileId as parseAgentProfileId,
  sessionId as parseSessionId,
  workspaceId as parseWorkspaceId,
  DomainError,
  DomainErrorCode,
  surfaceKeyName,
  abbreviateHome,
  containerAttachment,
  agentPresentation as parseAgentPresentation,
  presentationsFor,
  type AgentFailureCode,
  type AgentProfile,
  type AgentControlState,
  type ContainerAttachment,
  type ContainerRef,
  type WorkspaceClose,
  type WorkspaceLocation,
  type CloseInspectionProjection,
  type ResourceInspection,
  type UnsavedEditorsInspection,
  type SurfaceLayout,
  type SurfacePresentation,
  type WorkspaceId,
} from "./domain.js";
import type {
  AgentSnapshot,
  AppSnapshot,
  EditorHostState,
  WorkspaceSnapshot,
} from "./appModel.js";
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SPLIT_MAX_RATIO,
  SPLIT_MIN_RATIO,
  BOARD_MAX_SHARE,
  BOARD_MIN_SHARE,
} from "./appModel.js";
import { isValidFontFamily } from "./fontFamily.js";
import { SIDE_DEFAULT_SHARE, isSideShare } from "./sideArea.js";
import { copySpot, isSmartButtonsSpot } from "./smartButtons.js";
import { orchestratorPlace } from "./orchestratorView.js";
import { groupKeyFor, orderWorkspaces } from "./workspaceOrder.js";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  TERMINAL_ZOOM_NONE,
  isTerminalZoomPercent,
  terminalZoomFactor,
} from "./terminalZoom.js";
import {
  confirmationId as parseConfirmationId,
  requestedPath,
  type ConfirmationOutcomePurpose,
  type IntentOutcome,
  type UserIntent,
} from "./intents.js";
import {
  APP_ERROR_SUMMARY,
  APP_SHELL_SCHEMA_VERSION,
  MAX_SAFE_JS_INTEGER,
  type AgentProfilesWire,
  type AgentProfileWire,
  type AgentWire,
  type AppAppearanceWire,
  type AppErrorActionWire,
  type AppErrorCodeWire,
  type AppErrorModuleWire,
  type AppErrorWire,
  type AppIntentWire,
  type AppOutcomeWire,
  type AppReadiness,
  type AppSnapshotWire,
  type AgentControlStateWire,
  type WorkspaceCloseWire,
  type CloseInspectionWire,
  type CloseResourceWire,
  type UnsavedEditorsWire,
  type ConfirmationPurposeWire,
  type ContextWire,
  type EditorHostWire,
  type ReplayEventKindWire,
  type ReplayWire,
  type LayoutWire,
  type WorkspaceLocationWire,
  type WorkspaceStateWire,
  type WorkspaceWire,
  type TerminalPaletteWire,
  type TerminalThemeWire,
  sidebarOrder,
  sidebarWorkspaces,
} from "../ipc/appShell.js";
import { isPaletteColor } from "../ipc/palette.js";
import type { AppearanceConfig, ConfigDiagnostic } from "./config.js";
import {
  DEFAULT_MAC_OPTION_IS_META,
  isMacOptionIsMeta,
  type MacOptionIsMeta,
} from "./macOption.js";
import { builtinThemes, terminalPaletteOfTheme } from "./themes/theme.js";
import { DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME } from "./themes/selection.js";
import type { CoordinatorReplay } from "./coordinator.js";

/** A projection that cannot be represented on the wire is a bug, not a state. */
export class SnapshotWireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotWireError";
  }
}

function paletteWire(palette: TerminalPaletteWire): TerminalPaletteWire {
  return {
    background: palette.background,
    foreground: palette.foreground,
    cursor: palette.cursor,
    cursorText: palette.cursorText,
    selectionBackground: palette.selectionBackground,
    selectionForeground: palette.selectionForeground,
    ansi: [...palette.ansi],
  };
}

/**
 * The palettes a terminal wears: the colour theme DevHub wears, whichever
 * scheme the page is in — that theme is what decides the scheme. Without a
 * theme (a controller built in a test) DevHub's own two stand in.
 */
export function terminalThemeWire(
  worn: TerminalPaletteWire | undefined,
): TerminalThemeWire {
  if (worn) return { light: paletteWire(worn), dark: paletteWire(worn) };
  const named = (name: string): TerminalPaletteWire => {
    const theme = builtinThemes().find((one) => one.name === name);
    if (!theme) throw new SnapshotWireError(`no built-in theme ${name}`);
    return terminalPaletteOfTheme(theme);
  };
  return {
    light: named(DEFAULT_LIGHT_THEME),
    dark: named(DEFAULT_DARK_THEME),
  };
}

/**
 * A palette a pane can be given: sixteen ANSI colours and every other colour a
 * colour. The selection's foreground may be absent — a theme that leaves it
 * unset keeps each cell's own colour under the selection, as VS Code does.
 */
export function terminalPaletteIsValid(palette: TerminalPaletteWire): boolean {
  return (
    palette.ansi.length === 16 &&
    [
      palette.background,
      palette.foreground,
      palette.cursor,
      palette.cursorText,
      palette.selectionBackground,
      ...(palette.selectionForeground === undefined
        ? []
        : [palette.selectionForeground]),
      ...palette.ansi,
    ].every(isPaletteColor)
  );
}

export function appearanceWire(
  config: AppearanceConfig,
  sequence: number,
  terminal: TerminalPaletteWire | undefined,
  macOptionIsMeta: MacOptionIsMeta = DEFAULT_MAC_OPTION_IS_META,
  zoomPercent: number = TERMINAL_ZOOM_NONE,
): AppAppearanceWire {
  const wire: AppAppearanceWire = {
    sequence,
    sidebarDensity:
      config.sidebarDensity === "comfortable" ? "comfortable" : "compact",
    titleBar: config.titleBar === "hidden" ? "hidden" : "shown",
    terminalFontFamily: config.terminalFontFamily,
    terminalFontSize: config.terminalFontSize,
    terminalLineHeight: config.terminalLineHeight,
    terminalZoom: terminalZoomFactor(zoomPercent),
    terminalFontThicken: config.terminalFontThicken,
    terminalScrollSensitivity: config.terminalScrollSensitivity,
    terminalMargin: config.terminalMargin,
    terminalTheme: terminalThemeWire(terminal),
    terminalMacOptionIsMeta: macOptionIsMeta,
  };
  validateAppearanceWire(wire);
  return wire;
}

function validateAppearanceWire(wire: AppAppearanceWire): void {
  if (wire.sequence === 0 || wire.sequence > MAX_SAFE_JS_INTEGER) {
    throw new SnapshotWireError(
      "appearance sequence is outside the safe range",
    );
  }
  if (
    !isValidFontFamily(wire.terminalFontFamily) ||
    wire.terminalFontSize < MIN_TERMINAL_FONT_SIZE ||
    wire.terminalFontSize > MAX_TERMINAL_FONT_SIZE ||
    !Number.isFinite(wire.terminalLineHeight) ||
    wire.terminalLineHeight < 1 ||
    wire.terminalLineHeight > 2 ||
    !isTerminalZoomPercent(Math.round(wire.terminalZoom * 100)) ||
    typeof wire.terminalFontThicken !== "boolean" ||
    !Number.isFinite(wire.terminalScrollSensitivity) ||
    wire.terminalScrollSensitivity < 0.1 ||
    wire.terminalScrollSensitivity > 20 ||
    wire.terminalMargin > 64 ||
    !isMacOptionIsMeta(wire.terminalMacOptionIsMeta) ||
    !terminalPaletteIsValid(wire.terminalTheme.light) ||
    !terminalPaletteIsValid(wire.terminalTheme.dark)
  ) {
    throw new SnapshotWireError(
      "appearance projection is outside the supported range",
    );
  }
}

export function agentProfilesWire(
  profiles: readonly AgentProfile[],
  sequence: number,
): AgentProfilesWire {
  if (sequence === 0 || sequence > MAX_SAFE_JS_INTEGER) {
    throw new SnapshotWireError("profile sequence is outside the safe range");
  }
  const projected: AgentProfileWire[] = profiles.map((profile) => ({
    id: profile.id,
    displayName: profile.displayName,
    kind: profile.kind,
    presentation: profile.presentation,
    presentations: presentationsFor(profile.kind),
    ...claudeModel(profile),
  }));
  return {
    sequence,
    availability: "available",
    profiles: projected,
  };
}

/**
 * The gesture, as the model's presentation.
 *
 * The page speaks of a modifier — did they hold Command? — and the model
 * speaks of how much of the content area the thing takes. Absent is the plain
 * gesture, so a page that says nothing gets the arrangement a plain click
 * means, and this is the only place the two vocabularies touch.
 */
function presentationFrom(split: boolean | undefined): SurfacePresentation {
  return split === true ? "beside" : "full";
}

function layoutWire(layout: SurfaceLayout): LayoutWire {
  switch (layout.kind) {
    case "editor":
      return { kind: "editor", editorKey: surfaceKeyName(layout.editor) };
    case "agent":
      return { kind: "agent", agentKey: surfaceKeyName(layout.agent) };
    case "split":
      return {
        kind: "split",
        editorKey: surfaceKeyName(layout.editor),
        agentKey: surfaceKeyName(layout.agent),
      };
    case "orchestrator":
      return layout.agent === undefined
        ? { kind: "orchestrator" }
        : { kind: "orchestrator", agentKey: surfaceKeyName(layout.agent) };
    case "unavailable":
      return { kind: "unavailable" };
  }
}

function contextWire(
  context: AppSnapshot["selection"]["context"],
): ContextWire {
  switch (context.kind) {
    case "workspace":
      return { kind: "workspace", workspaceId: context.workspaceId };
    case "agent":
      return { kind: "agent", agentId: context.agentId };
    case "orchestrator":
      return { kind: "orchestrator" };
  }
}

/**
 * The Workspace's state, variant for variant.
 *
 * One arm per constructor and no `default`, so a fifth state cannot be added
 * to the model without this switch refusing to compile. The projection carries
 * the payload the model computed — the reason, and how far a close got — for
 * the same reason the model carries it: whoever draws the state has to be able
 * to say why it is that state.
 */
/** Where the folder is, variant for variant. */
function workspaceLocationWire(
  location: WorkspaceLocation,
): WorkspaceLocationWire {
  switch (location.kind) {
    case "local":
      return { kind: "local" };
    case "ssh":
      return { kind: "ssh", host: location.host };
  }
}

function workspaceStateWire(
  state: WorkspaceSnapshot["state"],
): WorkspaceStateWire {
  switch (state.kind) {
    case "available":
      return { kind: "available" };
    case "unavailable":
      return { kind: "unavailable", reason: state.reason };
  }
}

/** What the Workspace's close has to say, variant for variant. */
function workspaceCloseWire(close: WorkspaceClose): WorkspaceCloseWire {
  switch (close.kind) {
    case "idle":
      return { kind: "idle" };
    case "running":
      return { kind: "running" };
    case "failed":
      return {
        kind: "failed",
        step: close.step,
        diagnostic: close.diagnostic,
        ...(close.detail === undefined ? {} : { detail: close.detail }),
      };
  }
}

/** The Agent's control state, variant for variant. See `workspaceStateWire`. */
function agentControlStateWire(
  state: AgentControlState,
): AgentControlStateWire {
  switch (state.kind) {
    case "running":
      return { kind: "running" };
    case "stopping":
      return { kind: "stopping" };
    case "stop-failed":
      return { kind: "stop-failed", diagnostic: state.diagnostic };
  }
}

/** A Claude profile's (or Agent's) `--model`, as a wire's `model` (`agentModel.ts`). */
function claudeModel(profile: AgentProfile): { readonly model?: string } {
  if (profile.kind !== "claude") return {};
  const model = modelOf(profile.args);
  return model === undefined ? {} : { model };
}

function agentWire(agent: AgentSnapshot, directOf: DirectOf): AgentWire {
  return {
    id: agent.id,
    workspaceId: agent.workspaceId,
    profileId: agent.profileId,
    profileKind: agent.profileKind,
    presentation: agent.presentation,
    displayName: agent.displayName,
    ...(agent.named ? { named: true } : {}),
    ...(Object.keys(agent.meta).length === 0 ? {} : { meta: agent.meta }),
    ...(agent.managed ? { managed: true } : {}),
    ...(directOf(agent.id) ? { direct: true } : {}),
    ...claudeModel(agent.profile),
    ...(agent.profile.chosenModel === undefined
      ? {}
      : { chosenModel: agent.profile.chosenModel }),
    ordinal: agent.ordinal,
    status: agent.status,
    runtimeHealth: agent.runtimeHealth,
    controlState: agentControlStateWire(agent.controlState),
    // The orchestrator's work is not the person's to read: no unread mark and
    // no count for a managed Agent they are not talking with themselves.
    unread: agent.managed && !directOf(agent.id) ? undefined : agent.unread,
    activity: agent.activity,
    ...(agent.promptCache === undefined
      ? {}
      : { promptCache: agent.promptCache }),
    ...(agent.maintenance === true ? { maintenance: true } : {}),
    ...(agent.asleep === true ? { asleep: true } : {}),
    injection: agent.injection,
    automaticActions: agent.automaticActions,
    ...(agent.failure === undefined ? {} : { failure: agent.failure }),
  };
}

function editorHostWire(state: EditorHostState): EditorHostWire {
  switch (state.kind) {
    case "starting":
      return { status: "starting" };
    case "ready":
      return { status: "ready" };
    case "failed":
      return { status: "failed", summary: state.summary, detail: state.detail };
  }
}

/**
 * Which repository a workspace is a checkout of, as its main worktree's path.
 *
 * git's answer, and the only thing the order needs from outside the model —
 * `undefined` for a folder that is not a repository or one whose git has not
 * been read yet. It is asked for here, in the one place the workspace list is
 * projected, so that the list every reader gets is already in the order the
 * sidebar draws: see `workspaceOrder.ts`.
 */
export type RepositoryOf = (workspaceId: string) => string | undefined;

/**
 * The home directory of the machine a Workspace's folder is on, as of the last
 * time that machine answered — `undefined` for a host nothing has reached yet.
 *
 * It is keyed on the *location* and not on the Workspace, because that is what
 * it is a fact about: every row on one host shares one home, and asking per row
 * would be the same question asked five times with five chances to differ. It
 * is asked for here, in the one place the list is projected, because main is
 * the only side that can ask a machine anything — see `WorkspaceWire.displayRoot`.
 */
export type HomeOf = (location: WorkspaceLocation) => string | undefined;

/**
 * Whether the person is in direct talk with an Agent (`AgentWire.direct`).
 * The orchestrator's to know, not the model's, so it is asked for here, in
 * the one place the list is projected, as `repositoryOf` is: what the
 * Sidebar draws and the order a close lands in both read it.
 */
export type DirectOf = (agentId: string) => boolean;

/**
 * The Workspaces in the order the Sidebar draws them.
 *
 * The person's arrangement over the automatic rule (`model/workspaceOrder.ts`),
 * read with git's answer about which folders are checkouts of one repository.
 * The model carries the arrangement and does not know git, so the order is
 * worked out here, where the two meet, and nowhere else: the projection is put
 * in it, and so is what a Workspace's close lands on (`drawnWorkspaceOrder`).
 */
function drawnWorkspaces(
  snapshot: AppSnapshot,
  repositoryOf: RepositoryOf,
): readonly WorkspaceSnapshot[] {
  return orderWorkspaces(
    snapshot.workspaces,
    (workspace) => repositoryOf(workspace.id),
    snapshot.workspaceOrder,
  );
}

/**
 * Every Workspace as the Sidebar lists it: the Orchestrator row's, when
 * there is one, then Scratch, then the rows as drawn.
 *
 * What the model is told when it has to repair the selection after a
 * Workspace's removal (`DrawnOrder` in `coordinator.ts`), so that the row the
 * close lands on is the row `Cmd+Q N` would have stepped to — the chords walk
 * the projection, and the projection is in this order.
 */
export function drawnWorkspaceOrder(
  snapshot: AppSnapshot,
  repositoryOf: RepositoryOf,
  directOf: DirectOf,
): readonly WorkspaceId[] {
  const listed = sidebarOrder(
    sidebarWorkspaces({
      workspaces: drawnWorkspaces(snapshot, repositoryOf).map((workspace) => ({
        ...workspace,
        agents: workspace.agents.map((agent) => ({
          managed: agent.managed,
          direct: directOf(agent.id),
        })),
      })),
      scratchWorkspaceId: snapshot.scratchWorkspaceId,
      orchestratorWorkspaceId: snapshot.orchestratorWorkspaceId,
    }),
  ).map((workspace) => workspace.id);
  // The order names every open Workspace (`AppModel.tabs`): one nobody listed
  // — the orchestrator opened it by itself — stands last, after the rows.
  const shown = new Set(listed);
  return [
    ...listed,
    ...drawnWorkspaces(snapshot, repositoryOf)
      .map((workspace) => workspace.id)
      .filter((id) => !shown.has(id)),
  ];
}

export function snapshotWire(
  snapshot: AppSnapshot,
  readiness: AppReadiness,
  repositoryOf: RepositoryOf,
  homeOf: HomeOf,
  directOf: DirectOf,
): AppSnapshotWire {
  if (snapshot.revision > MAX_SAFE_JS_INTEGER) {
    throw new SnapshotWireError("snapshot revision is outside the safe range");
  }
  const workspaces: WorkspaceWire[] = drawnWorkspaces(
    snapshot,
    repositoryOf,
  ).map((workspace) => ({
    id: workspace.id,
    label: workspace.label,
    location: workspaceLocationWire(workspace.location),
    root: workspace.root,
    displayRoot: abbreviateHome(workspace.root, homeOf(workspace.location)),
    key: workspace.key,
    groupKey: groupKeyFor(workspace.key, repositoryOf(workspace.id)),
    selectedPath: workspace.selectedPath,
    state: workspaceStateWire(workspace.state),
    close: workspaceCloseWire(workspace.close),
    agents: workspace.agents.map((agent) => agentWire(agent, directOf)),
    canCreateAgent: workspace.canCreateAgent,
    ...(workspace.lastAgentId === undefined
      ? {}
      : { lastAgentId: workspace.lastAgentId }),
    ...(workspace.managed ? { managed: true as const } : {}),
    ...(workspace.container === undefined
      ? {}
      : { container: workspace.container }),
    ...(workspace.pinned ? { pinned: true as const } : {}),
    ...(workspace.sideTab === "terminal" ? {} : { sideTab: workspace.sideTab }),
    ...(workspace.terminals.status === "idle" &&
    workspace.terminals.unread === undefined
      ? {}
      : {
          terminals: {
            status: workspace.terminals.status,
            ...(workspace.terminals.unread === undefined
              ? {}
              : { unread: workspace.terminals.unread }),
          },
        }),
  }));
  const wire: AppSnapshotWire = {
    schemaVersion: APP_SHELL_SCHEMA_VERSION,
    revision: snapshot.revision,
    readiness,
    editorHost: editorHostWire(snapshot.editorHost),
    selection: {
      context: contextWire(snapshot.selection.context),
      presentation: snapshot.selection.presentation,
    },
    layout: layoutWire(snapshot.layout),
    workspaces,
    scratchWorkspaceId: snapshot.scratchWorkspaceId,
    ...(snapshot.orchestratorAgentId === undefined
      ? {}
      : { orchestratorAgentId: snapshot.orchestratorAgentId }),
    ...(snapshot.orchestratorWorkspaceId === undefined
      ? {}
      : { orchestratorWorkspaceId: snapshot.orchestratorWorkspaceId }),
    sidebar: {
      width: snapshot.sidebar.width,
      collapsed: snapshot.sidebar.collapsed,
    },
    splitRatio: snapshot.splitRatio,
    boardShare: snapshot.boardShare,
    ...(snapshot.sideShown ? { sideShown: true as const } : {}),
    ...(snapshot.sideShare === SIDE_DEFAULT_SHARE
      ? {}
      : { sideShare: snapshot.sideShare }),
    ...(snapshot.visibleSide === undefined
      ? {}
      : { visibleSide: snapshot.visibleSide }),
    ...(snapshot.sideFocus ? { sideFocus: true as const } : {}),
    ...(snapshot.keepAwake ? { keepAwake: true as const } : {}),
    smartButtons: snapshot.smartButtons,
    history: {
      canGoBack: snapshot.history.canGoBack,
      canGoForward: snapshot.history.canGoForward,
    },
    ...(snapshot.historyEntry === undefined
      ? {}
      : { historyEntry: snapshot.historyEntry }),
    orchestratorView: snapshot.orchestratorView,
  };
  if (
    wire.sidebar.width < SIDEBAR_MIN_WIDTH ||
    wire.sidebar.width > SIDEBAR_MAX_WIDTH
  ) {
    throw new SnapshotWireError("sidebar width is outside the App Shell range");
  }
  return wire;
}

function closeResourceWire(value: ResourceInspection): CloseResourceWire {
  switch (value.kind) {
    case "clean":
      return { kind: "clean" };
    case "busy":
      return { kind: "busy", count: value.count };
    case "unknown":
      return value.reason === undefined
        ? { kind: "unknown", diagnostic: value.diagnostic }
        : {
            kind: "unknown",
            diagnostic: value.diagnostic,
            reason: value.reason,
          };
  }
}

function unsavedEditorsWire(
  value: UnsavedEditorsInspection,
): UnsavedEditorsWire {
  switch (value.kind) {
    case "clean":
      return { kind: "clean" };
    case "unsaved":
      return { kind: "unsaved", tabs: value.tabs };
    case "unknown":
      return value.reason === undefined
        ? { kind: "unknown", diagnostic: value.diagnostic }
        : {
            kind: "unknown",
            diagnostic: value.diagnostic,
            reason: value.reason,
          };
  }
}

function closeInspectionWire(
  projection: CloseInspectionProjection,
): CloseInspectionWire {
  return {
    workspaceId: projection.workspaceId,
    workspaceLabel: projection.workspaceLabel,
    agents: closeResourceWire(projection.agents),
    terminalProcesses: closeResourceWire(projection.terminalProcesses),
    terminalPanes: closeResourceWire(projection.terminalPanes),
    terminalWindows: closeResourceWire(projection.terminalWindows),
    unsavedEditors: unsavedEditorsWire(projection.unsavedEditors),
  };
}

function confirmationPurposeWire(
  purpose: ConfirmationOutcomePurpose,
): ConfirmationPurposeWire {
  switch (purpose.kind) {
    case "workspace_close":
      return {
        kind: "workspace_close",
        inspection: closeInspectionWire(purpose.inspection),
        worktree: purpose.worktree,
      };
    case "agent_stop":
      return {
        kind: "agent_stop",
        agentId: purpose.agentId,
      };
    case "agent_continue":
      return {
        kind: "agent_continue",
        agentId: purpose.agentId,
        presentation: purpose.presentation,
      };
    case "agent_restart":
      return { kind: "agent_restart", agentId: purpose.agentId };
  }
}

export function outcomeWire(
  outcome: IntentOutcome,
  readiness: AppReadiness,
  repositoryOf: RepositoryOf,
  homeOf: HomeOf,
  directOf: DirectOf,
): AppOutcomeWire {
  const snapshot = snapshotWire(
    outcome.snapshot,
    readiness,
    repositoryOf,
    homeOf,
    directOf,
  );
  switch (outcome.kind) {
    case "noop":
      return { kind: "noop", snapshot };
    case "updated":
      return { kind: "updated", snapshot };
    case "confirmation_required":
      return {
        kind: "confirmation_required",
        confirmationId: outcome.confirmationId,
        snapshot,
        purpose: confirmationPurposeWire(outcome.purpose),
      };
    case "deferred":
      return {
        kind: "deferred",
        operationId: outcome.operationId,
        snapshot,
      };
    case "detached":
      return { kind: "detached", snapshot };
    case "persistence_degraded":
      return { kind: "persistence_degraded", snapshot };
  }
}

export function replayWire(
  replay: CoordinatorReplay,
  readiness: AppReadiness,
  repositoryOf: RepositoryOf,
  homeOf: HomeOf,
  directOf: DirectOf,
): ReplayWire {
  const events = replay.events.flatMap((event) => {
    const kind: ReplayEventKindWire | undefined =
      event.event.kind === "snapshot"
        ? "snapshot"
        : event.event.kind === "noop"
          ? "noop"
          : event.event.kind === "error"
            ? "error"
            : event.event.kind === "operation_completed"
              ? "operation_completed"
              : undefined;
    return kind ? [{ sequence: event.sequence, kind }] : [];
  });
  return {
    cursor: replay.cursor,
    historyGap: replay.historyGap,
    snapshot: snapshotWire(
      replay.snapshot,
      readiness,
      repositoryOf,
      homeOf,
      directOf,
    ),
    events,
  };
}

const SAFE_ERROR_SUMMARY = APP_ERROR_SUMMARY;

/**
 * The Agent port's word for a refusal, as the app-wide alert says it.
 *
 * Total, so a new `AgentFailureCode` is a compile error here rather than a
 * failure that quietly reads as "the agent runtime is unavailable" again.
 * `agent_profile_unavailable` has a sentence of its own because a launch can
 * be refused for it before there is any row to draw it on — a profile asking
 * for a presentation it cannot have yet — and "the agent runtime is
 * unavailable" would send the reader to a runtime that was fine.
 */
function agentRefusalCode(failure: AgentFailureCode): AppErrorCodeWire {
  switch (failure) {
    case "tmux_command_failed":
      return "tmux_command_failed";
    case "tmux_command_timed_out":
      return "tmux_command_timed_out";
    case "tmux_session_conflict":
      return "tmux_session_conflict";
    case "workspace_unavailable":
      return "workspace_unavailable";
    case "agent_profile_unavailable":
      return "agent_profile_unavailable";
    case "agent_runtime_unavailable":
      return "agent_runtime_unavailable";
    case "conversation_host_lost":
    case "conversation_protocol_mismatch":
    case "conversation_not_signed_in":
    case "conversation_refused":
    case "conversation_failed":
    case "conversation_release_failed":
    case "machine_sign_in":
      // A conversation's failure, or its machine's sign-in, is a reading a
      // round carries onto its Agent's row, never the refusal of a port call.
      throw new Error(
        `${failure} is a reading a round carries onto an Agent, not a port refusal`,
      );
  }
}

function defaultErrorModule(code: AppErrorCodeWire): AppErrorModuleWire {
  switch (code) {
    case "persistence_degraded":
    case "state_migrated":
      return "state";
    case "settings_refused":
      return "config";
    case "file_not_found":
    case "editor_unavailable":
    case "editor_restart_exhausted":
      return "editor";
    case "agent_not_connected":
    case "agent_exited":
    case "api_billing_switched":
    case "agent_runtime_unavailable":
    case "agent_attach_timed_out":
    case "conversation_not_resumable":
    case "conversation_refused":
    case "conversation_stopped":
    case "sessions_unreadable":
    case "usage_unreadable":
      return "agent";
    case "workspace_sessions_left_running":
    case "tmux_command_failed":
    case "tmux_command_timed_out":
    case "tmux_session_conflict":
    case "terminal_socket_path_too_long":
    case "terminal_socket_unusable":
    case "terminal_launcher_unavailable":
      return "terminal";
    default:
      return "app";
  }
}

const RUNTIME_VERSION_FALLBACK = "0.1.0";
let runtimeVersion = RUNTIME_VERSION_FALLBACK;

/** Stamped once at startup so every error carries the same build identity. */
export function setRuntimeVersion(version: string): void {
  runtimeVersion =
    version.length > 0 ? version.slice(0, 64) : RUNTIME_VERSION_FALLBACK;
}

function truncateDetail(detail: string): string {
  return detail.length <= 4096 ? detail : `${detail.slice(0, 4096)}…`;
}

export function errorWireAt(
  code: AppErrorCodeWire,
  timestampMs = 0,
): AppErrorWire {
  const actions: AppErrorActionWire[] =
    // Something that already happened, or that trying again cannot change:
    // there is nothing to try again.
    code === "color_theme_unavailable" ||
    code === "state_migrated" ||
    code === "api_billing_switched" ||
    code === "input_source_unavailable" ||
    code === "usage_unreadable" ||
    // Said, not acted on: the next move on GitHub is read anew.
    code === "workflow_guarded" ||
    // Installed once per machine per run: there is no later attempt for a
    // button to start, and the detail says what to fix.
    code === "terminal_launcher_unavailable" ||
    // Pressing the chord again is the retry, and it goes further back.
    code === "closed_not_reopened" ||
    // The command is the retry, once what the detail names is put right.
    code === "container_unavailable" ||
    // The link is the person's to open again; trying again here leads to
    // the same nowhere.
    code === "link_unavailable" ||
    // Trying again opens the same missing file.
    code === "file_not_found"
      ? []
      : // Trying again reads the same file; what answers it is fixing the file.
        code === "settings_refused"
        ? ["open_settings"]
        : code === "unexpected_failure" ||
            code === "persistence_degraded" ||
            code === "editor_unavailable" ||
            code === "editor_restart_exhausted"
          ? ["retry", "open_settings"]
          : ["retry"];
  return {
    code,
    summary: SAFE_ERROR_SUMMARY[code],
    module: defaultErrorModule(code),
    timestampMs: timestampMs === 0 ? Date.now() : timestampMs,
    runtimeVersion,
    actions,
  };
}

/**
 * `settings.toml` could not be used, said as itself: which file, which key,
 * and the refusal's code — the one thing a person can go and fix, where the
 * failures that follow from it (anything that needs settings) would only say
 * that something is unavailable. The Settings window says the rule in words.
 *
 * `runningOn` is what DevHub is doing instead, because the same refusal means
 * two different things: at launch there is nothing but the defaults, and
 * later the last settings accepted stay in effect.
 */
export function settingsRefused(
  file: string,
  diagnostic: ConfigDiagnostic,
  runningOn: "the defaults" | "the last accepted settings",
): AppErrorWire {
  const key =
    diagnostic.path === undefined ? "ファイルが" : `${diagnostic.path} は`;
  const at =
    diagnostic.location === undefined
      ? ""
      : `（${String(diagnostic.location.line)} 行目、${String(diagnostic.location.column)} 列目）`;
  const instead =
    runningOn === "the defaults"
      ? "ファイルが直るまで、DevHub はデフォルトで動作します。"
      : "DevHub は最後に受け付けた設定で動作し続けています。";
  return withDetail(
    errorWireAt("settings_refused"),
    `${file}: ${key}拒否されました${at}: ${diagnostic.code}。${instead}`,
  );
}

export function withDetail(error: AppErrorWire, detail: string): AppErrorWire {
  return detail.length === 0
    ? error
    : { ...error, detail: truncateDetail(scrubSecrets(detail)) };
}

export function withSummary(
  error: AppErrorWire,
  summary: string,
): AppErrorWire {
  return {
    ...error,
    summary: summary.length === 0 ? SAFE_ERROR_SUMMARY[error.code] : summary,
  };
}

/**
 * A failure DevHub knows by name, in the words it is shown in.
 *
 * Its whole state is the wire it is drawn as: a code, whose sentence is its
 * title unless the raiser gave it a sharper one (`withSummary` — git's own
 * last line, an ssh refusal), and the raiser's own sentence as the detail
 * (`withDetail`). Each domain names its kinds as subclasses fixing the code —
 * a conversation's refusals, a machine's failures, GitHub's — and the model's
 * coordinator refuses a request with one too (`domainRefusal`,
 * `agentRefusal`), so a refusal written for a person reaches the page under
 * its own title, and the app shell's catch-all is kept for what DevHub did
 * not expect (`errorWire`).
 *
 * It is the only failure DevHub shows by name. What is thrown and never shown
 * is not one: a completion something newer settled (`StaleCompletion`), and
 * DevHub's own broken assumption (`InvariantViolation`), which crashes.
 *
 * Its message is that wire, serialised. Electron carries only a message
 * across the IPC boundary, so a named failure thrown anywhere in main reaches
 * the page as itself, which the page unwraps (`shell/failure.ts`), and one
 * converted again on its way out is still itself. Where a failure has to be
 * read as text — the `devhub` command, a log, a row's diagnostic, a sentence
 * that quotes it — it is read with `failureText`, never by its message.
 */
export class NamedFailure extends Error {
  constructor(
    readonly wire: AppErrorWire,
    options?: ErrorOptions,
  ) {
    super(JSON.stringify(wire), options);
    this.name = "NamedFailure";
  }
}

/**
 * Any failure as one line of text: a named failure as its title and its
 * detail — the words it is drawn with — and anything else as its message.
 */
export function failureText(failure: unknown): string {
  if (failure instanceof NamedFailure) {
    const { summary, detail } = failure.wire;
    return detail === undefined || detail === null
      ? summary
      : // A Japanese sentence ends in 。 and takes no space after it.
        `${summary}${summary.endsWith("。") ? "" : " "}${detail}`;
  }
  return describeFailure(failure);
}

/**
 * Any failure as a named one, for a boundary that has to hand it on whole:
 * itself when it is one, and the app shell's catch-all around it when it is
 * not.
 */
export function namedFailure(failure: unknown, what?: string): NamedFailure {
  const wire = errorWire(failure, what);
  return failure instanceof NamedFailure && failure.wire === wire
    ? failure
    : new NamedFailure(wire, { cause: failure });
}

export { describeFailure, scrubSecrets };

/**
 * Turn any failure into the stable algebra the App Shell renders.
 *
 * A `NamedFailure` is already in these words. Anything else is a failure
 * DevHub did not expect: it becomes `unexpected_failure`, titled with what
 * failed when the caller says (`what`: "Refreshing GitHub items"), and always
 * with the cause's own words as the detail — never a bare generic sentence.
 */
export function errorWire(error: unknown, what?: string): AppErrorWire {
  if (error instanceof NamedFailure) {
    if (what === undefined || error.wire.code !== "unexpected_failure")
      return error.wire;
    return withSummary(error.wire, `${what}に失敗しました。`);
  }
  // The stack is for whoever is reading the log, and only there. On screen
  // it is noise that displaces the sentence a reader could act on.
  if (error instanceof Error && error.stack !== undefined) {
    console.error(scrubSecrets(error.stack));
  }
  const wire = withDetail(
    errorWireAt("unexpected_failure"),
    describeFailure(error),
  );
  return what === undefined
    ? wire
    : withSummary(wire, `${what}に失敗しました。`);
}

/**
 * A failure named by its code, with the raiser's sentence as its detail — the
 * shape of every `NamedFailure` that does not need a sharper title.
 */
export function namedFailureAt(
  code: AppErrorCodeWire,
  detail?: string,
): NamedFailure {
  const wire = errorWireAt(code);
  return new NamedFailure(
    detail === undefined ? wire : withDetail(wire, detail),
  );
}

/**
 * The model's refusal of a request, as the person is told it.
 *
 * `DomainError` is the model's own vocabulary, which parsers branch on (a
 * record that is not valid, a remote that is not a repository). Where one
 * refuses a request, this is the one place it becomes words: the coordinator
 * raises its domain refusals through here, and converts the ones its model
 * threw here too, so the same refusal reads the same way whichever raised it.
 */
export function domainRefusal(
  code: DomainErrorCode,
  detail?: string,
): NamedFailure {
  return namedFailureAt(
    domainRefusalCode(code),
    detail ?? domainRefusalWords(code),
  );
}

/**
 * The words of a domain refusal whose code alone would leave the person
 * guessing; undefined where the code says it.
 */
function domainRefusalWords(code: DomainErrorCode): string | undefined {
  switch (code) {
    case DomainErrorCode.TerminalAgentUnmanageable:
      return terminalRefusalInUi(
        "ターミナルのエージェントを Orchestrator の管理下に置くこと",
      );
    default:
      return undefined;
  }
}

function domainRefusalCode(code: DomainErrorCode): AppErrorCodeWire {
  switch (code) {
    case DomainErrorCode.UnknownWorkspace:
    case DomainErrorCode.UnknownAgent:
      return "unknown_context";
    case DomainErrorCode.WorkspaceUnavailable:
      return "workspace_unavailable";
    case DomainErrorCode.WorkspaceClosing:
      return "workspace_closing";
    case DomainErrorCode.WorkspaceClosingFailed:
      return "workspace_close_failed";
    // The one domain refusal about a profile is a launch asking for what the
    // profile cannot be, and it reads as the launch-time one does.
    case DomainErrorCode.InvalidProfile:
      return "agent_profile_unavailable";
    default:
      return "invalid_intent";
  }
}

/**
 * The Agent port's refusal, in its own name.
 *
 * Which refusal it was is the whole difference between a sentence a person
 * can act on and a catch-all: a session conflict and a tmux that is not there
 * are two different things to go and do, and both used to arrive as "the
 * agent runtime is unavailable".
 */
export function agentRefusal(
  code: AgentFailureCode,
  detail?: string,
): NamedFailure {
  return namedFailureAt(agentRefusalCode(code), detail);
}

/** A wire intent that carries no valid domain command. */
export class InvalidIntent extends NamedFailure {
  constructor() {
    super(errorWireAt("invalid_intent"));
    this.name = "InvalidIntent";
  }
}

function invalid(): never {
  throw new InvalidIntent();
}

/**
 * A container attachment off the wire: every field is a string of the right
 * kind before `containerAttachment` checks what it says (its regexes would
 * take `undefined` as the name "undefined").
 */
function attachmentFromWire(wire: unknown): ContainerAttachment {
  const text = (value: unknown): string => {
    if (typeof value !== "string") invalid();
    return value;
  };
  const optional = (value: unknown): string | undefined =>
    value === undefined ? undefined : text(value);
  const object = (value: unknown): Record<string, unknown> => {
    if (typeof value !== "object" || value === null) invalid();
    return value as Record<string, unknown>;
  };
  const attachment = object(wire);
  const ref = object(attachment["ref"]);
  let requested: ContainerRef;
  switch (ref["by"]) {
    case "name":
      requested = { by: "name", name: text(ref["name"]) };
      break;
    case "compose":
      requested = {
        by: "compose",
        project: text(ref["project"]),
        service: text(ref["service"]),
      };
      break;
    case "devcontainer":
      requested = { by: "devcontainer", configFile: text(ref["configFile"]) };
      break;
    default:
      return invalid();
  }
  return containerAttachment({
    ref: requested,
    user: optional(attachment["user"]),
    startedId: optional(attachment["startedId"]),
  });
}

function tryParse<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof DomainError) {
      invalid();
    }
    throw error;
  }
}

/**
 * Decode one wire intent into a domain command.
 *
 * Everything the page can send is validated here, once, before it reaches the
 * coordinator: an identity that is not a canonical UUID, a slug that is not a
 * slug, a width outside the sidebar range are all rejected at this line rather
 * than somewhere deeper with less context.
 */
export function intentFromWire(wire: AppIntentWire): UserIntent {
  switch (wire.type) {
    case "select_context": {
      const context = wire.context;
      // The wire says which gesture was used; the model says what the layout
      // is. The two words meet here, once, and `split` is absent for every
      // plain click and every plain Return.
      const presentation = presentationFrom(wire.split);
      // Anything but the one word is passing through, as absent is.
      const reason = wire.reason === "explicit" ? { reason: wire.reason } : {};
      switch (context.kind) {
        case "workspace":
          return {
            type: "select_context",
            context: {
              kind: "workspace",
              workspaceId: tryParse(() =>
                parseWorkspaceId(context.workspaceId),
              ),
            },
            presentation,
            ...reason,
          };
        case "agent":
          return {
            type: "select_context",
            context: {
              kind: "agent",
              agentId: tryParse(() => parseAgentId(context.agentId)),
            },
            presentation,
            ...reason,
          };
        case "orchestrator":
          return {
            type: "select_context",
            context: { kind: "orchestrator" },
            presentation: "full",
            ...reason,
          };
      }
      break;
    }
    case "resize_split":
      if (
        typeof wire.ratio !== "number" ||
        !Number.isFinite(wire.ratio) ||
        wire.ratio < SPLIT_MIN_RATIO ||
        wire.ratio > SPLIT_MAX_RATIO
      ) {
        invalid();
      }
      return { type: "resize_split", ratio: wire.ratio };
    case "resize_orchestrator_board":
      if (
        typeof wire.share !== "number" ||
        !Number.isFinite(wire.share) ||
        wire.share < BOARD_MIN_SHARE ||
        wire.share > BOARD_MAX_SHARE
      ) {
        invalid();
      }
      return { type: "resize_orchestrator_board", share: wire.share };
    case "place_smart_buttons": {
      const spot = wire.spot;
      if (
        spot !== undefined &&
        (typeof spot !== "object" ||
          spot === null ||
          !isSmartButtonsSpot(copySpot(spot)))
      ) {
        invalid();
      }
      return {
        type: "place_smart_buttons",
        presentation: tryParse(() => parseAgentPresentation(wire.presentation)),
        ...(spot === undefined ? {} : { spot: copySpot(spot) }),
      };
    }
    case "resize_side_area":
      if (!isSideShare(wire.share)) invalid();
      return { type: "resize_side_area", share: wire.share };
    case "side_area_shown":
      if (typeof wire.shown !== "boolean") invalid();
      return { type: "side_area_shown", shown: wire.shown, focus: false };
    case "keep_awake":
      if (typeof wire.on !== "boolean") invalid();
      return { type: "keep_awake", on: wire.on };
    case "resize_sidebar":
      if (
        !Number.isInteger(wire.width) ||
        wire.width < SIDEBAR_MIN_WIDTH ||
        wire.width > SIDEBAR_MAX_WIDTH
      ) {
        invalid();
      }
      return { type: "resize_sidebar", width: wire.width };
    case "toggle_sidebar":
      return { type: "toggle_sidebar" };
    case "navigate_history":
      if (wire.direction !== "back" && wire.direction !== "forward") {
        invalid();
      }
      return { type: "navigate_history", direction: wire.direction };
    case "show_orchestrator_view": {
      const view = orchestratorPlace(wire.view);
      if (view === undefined) invalid();
      if (wire.drawn !== undefined && typeof wire.drawn !== "boolean")
        invalid();
      return {
        type: "show_orchestrator_view",
        view,
        ...(wire.reason === "explicit" ? { reason: wire.reason } : {}),
        ...(wire.drawn === true ? { drawn: true } : {}),
      };
    }
    case "leave_orchestrator_view":
      if (wire.drawn !== undefined && typeof wire.drawn !== "boolean")
        invalid();
      return {
        type: "leave_orchestrator_view",
        ...(wire.drawn === true ? { drawn: true } : {}),
      };
    case "reorder_workspaces":
      if (!Array.isArray(wire.order)) invalid();
      return {
        type: "reorder_workspaces",
        order: wire.order.map((id) => tryParse(() => parseWorkspaceId(id))),
      };
    case "reorder_agents":
      if (!Array.isArray(wire.order)) invalid();
      return {
        type: "reorder_agents",
        workspaceId: tryParse(() => parseWorkspaceId(wire.workspaceId)),
        order: wire.order.map((id) => tryParse(() => parseAgentId(id))),
      };
    case "open_workspace_picker":
    case "open_notification_history":
      // The picker is a shell-side dialog; it never reaches the model.
      return invalid();
    case "retry_workspace":
      return {
        type: "retry_workspace",
        workspaceId: tryParse(() => parseWorkspaceId(wire.workspaceId)),
      };
    case "locate_workspace":
      return {
        type: "locate_workspace",
        workspaceId: tryParse(() => parseWorkspaceId(wire.workspaceId)),
        path: tryParse(() => requestedPath(wire.path)),
      };
    case "confirm_close_workspace":
      return {
        type: "confirm_close_workspace",
        confirmationId: tryParse(() =>
          parseConfirmationId(wire.confirmationId),
        ),
      };
    case "request_create_agent": {
      // Absent is the profile's own default, the way an absent `split` is
      // the plain arrangement.
      const requested = wire.presentation;
      const resume = wire.resume;
      return {
        type: "create_agent",
        workspaceId: tryParse(() => parseWorkspaceId(wire.workspaceId)),
        profileId: tryParse(() => parseAgentProfileId(wire.profileId)),
        presentation: presentationFrom(wire.split),
        ...(resume === undefined
          ? {}
          : { resume: tryParse(() => parseSessionId(resume)) }),
        ...(requested === undefined
          ? {}
          : {
              agentPresentation: tryParse(() =>
                parseAgentPresentation(requested),
              ),
            }),
      };
    }
    case "rename_agent": {
      const displayName = wire.displayName;
      if (
        displayName.trim().length === 0 ||
        displayName.includes("\0") ||
        [...displayName].length > 256
      ) {
        invalid();
      }
      return {
        type: "rename_agent",
        agentId: tryParse(() => parseAgentId(wire.agentId)),
        displayName,
      };
    }
    case "reset_agent_name":
      return {
        type: "reset_agent_name",
        agentId: tryParse(() => parseAgentId(wire.agentId)),
      };
    case "set_agent_meta": {
      const { key, value } = wire;
      if (
        typeof key !== "string" ||
        metaKeyProblem(key) !== undefined ||
        (value !== undefined &&
          (typeof value !== "string" || metaValueProblem(value) !== undefined))
      ) {
        invalid();
      }
      return {
        type: "set_agent_meta",
        agentId: tryParse(() => parseAgentId(wire.agentId)),
        key,
        ...(value === undefined ? {} : { value }),
      };
    }
    case "set_agent_managed":
      // The person only puts one under management (`AppIntentWire`).
      if (wire.managed !== true) invalid();
      return {
        type: "set_agent_managed",
        agentId: tryParse(() => parseAgentId(wire.agentId)),
        managed: true,
      };
    case "set_workspace_container": {
      const workspaceId = tryParse(() => parseWorkspaceId(wire.workspaceId));
      if (wire.container === undefined) {
        return { type: "set_workspace_container", workspaceId };
      }
      return {
        type: "set_workspace_container",
        workspaceId,
        container: tryParse(() => attachmentFromWire(wire.container)),
      };
    }
    case "set_workspace_managed":
      // The person only puts one under management (`AppIntentWire`).
      if (wire.managed !== true) invalid();
      return {
        type: "set_workspace_managed",
        workspaceId: tryParse(() => parseWorkspaceId(wire.workspaceId)),
        managed: true,
      };
    case "set_automatic_action": {
      const actionId = wire.actionId;
      if (
        typeof actionId !== "string" ||
        actionId.length === 0 ||
        actionId.length > 256 ||
        typeof wire.automatic !== "boolean"
      ) {
        invalid();
      }
      return {
        type: "set_automatic_action",
        agentId: tryParse(() => parseAgentId(wire.agentId)),
        actionId,
        automatic: wire.automatic,
      };
    }
    case "stop_agent":
      return {
        type: "stop_agent",
        agentId: tryParse(() => parseAgentId(wire.agentId)),
      };
    case "confirm_stop_agent":
      return {
        type: "confirm_stop_agent",
        confirmationId: tryParse(() =>
          parseConfirmationId(wire.confirmationId),
        ),
      };
    case "confirm_continue_agent":
      return {
        type: "confirm_continue_agent",
        confirmationId: tryParse(() =>
          parseConfirmationId(wire.confirmationId),
        ),
      };
    case "restart_agent":
      return {
        type: "restart_agent",
        agentId: tryParse(() => parseAgentId(wire.agentId)),
      };
    case "retry_agent_start":
    case "open_agent_sign_in":
      // Main answers these itself, before any intent is made of the wire
      // (`AppController.dispatchFromPage`): one reaching here is a page
      // speaking to the model past main.
      throw new Error(`${wire.type} is main's to answer, not the model's`);
    case "confirm_restart_agent":
      return {
        type: "confirm_restart_agent",
        confirmationId: tryParse(() =>
          parseConfirmationId(wire.confirmationId),
        ),
      };
    case "retry_stop_agent":
      return {
        type: "retry_stop_agent",
        agentId: tryParse(() => parseAgentId(wire.agentId)),
      };
    case "mark_agent_unread":
      return {
        type: "mark_agent_unread",
        agentId: tryParse(() => parseAgentId(wire.agentId)),
      };
    case "reconcile_agent":
      return {
        type: "reconcile_agent",
        agentId: tryParse(() => parseAgentId(wire.agentId)),
      };
  }
  return invalid();
}

/**
 * A file a link named that DevHub could not *look at* — the machine, its
 * connection or a probe failed — said as that and never as "not found": it
 * may well be there. `channel` names what failed.
 */
export function fileUncheckable(
  path: string,
  channel: string,
  reason: string,
): NamedFailure {
  return new NamedFailure(
    withDetail(
      withSummary(
        errorWireAt("workspace_unavailable"),
        `${path} を確認できませんでした: ${channel} が応答しませんでした`,
      ),
      `${reason} — ファイルは確認していないので、存在する可能性があります。もう一度リンクを試し、同じように失敗する場合は ${channel} に再接続してください。`,
    ),
  );
}

/**
 * A file a link named that is not there to open, said as itself: "File not
 * found: <path>", with why as the detail.
 */
export function fileNotFound(path: string, detail: string): NamedFailure {
  return new NamedFailure(
    withDetail(
      withSummary(
        errorWireAt("file_not_found"),
        `ファイルが見つかりません: ${path}`,
      ),
      detail,
    ),
  );
}
