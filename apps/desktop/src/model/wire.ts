/**
 * The projection seam: model values in, App Shell wire values out.
 *
 * Nothing downstream of here knows about the model's classes. The way back,
 * what a page asks for, is the model's own intent (`pageIntent`,
 * `ipc/appShell.ts`).
 *
 * What crosses as the model has it is picked by its list of fields
 * (`sent`, `ipc/sent.ts`); what is written out here is what the page is told
 * in another way: a flag absent instead of false, an order, a path written
 * from home. Either way a field leaves main because it is named.
 */

import { ANSI_COLOURS } from "./themes/color.js";
import { drawnAgent } from "./drawnAgent.js";
import type { AgentId, WorkspaceId } from "./ids.js";
import { claudeModel } from "./agentModel.js";
import { terminalAgentRefusal } from "./turns.js";
import {
  errorWireAt,
  NamedFailure,
  namedFailureAt,
  withDetail,
  withReason,
  withSummary,
} from "./failure.js";
import type { UnreadReason, AgentStatus } from "./agentStatus.js";
import { DomainErrorCode } from "./domainError.js";
import { abbreviateHome, type WorkspaceLocation } from "./location.js";
import type { AgentFailureCode } from "./agentFailure.js";
import type { AgentProfile } from "./agentProfile.js";
import type {
  AgentSnapshot,
  AppSnapshot,
  WorkspaceSnapshot,
} from "./appModel.js";
import { isSidebarWidth } from "./sidebarWidth.js";
import { groupKeyFor, orderWorkspaces } from "./workspaceOrder.js";
import {
  TERMINAL_ZOOM_NONE,
  isTerminalZoomPercent,
  terminalZoomFactor,
} from "./terminalZoom.js";
import { type AppReadiness, type IntentOutcome } from "./intents.js";
import {
  AGENT_FIELDS,
  APP_SHELL_SCHEMA_VERSION,
  MAX_SAFE_JS_INTEGER,
  CONFIRMATION_FIELDS,
  CONTAINER_FIELDS,
  CONTEXT_FIELDS,
  HISTORY_FIELDS,
  ORCHESTRATOR_VIEW_FIELDS,
  PROMPT_CACHE_FIELDS,
  type PromptCachesWire,
  type PromptCacheWire,
  SIDEBAR_FIELDS,
  SMART_BUTTONS_FIELDS,
  CLOSE_FIELDS,
  WORKSPACE_LOCATION_FIELDS,
  WORKSPACE_STATE_FIELDS,
  type AgentProfilesWire,
  type AgentProfileWire,
  type AgentWire,
  type AppAppearanceWire,
  type AppOutcomeWire,
  type AppSnapshotWire,
  type WorkspaceWire,
  TERMINAL_PALETTE_FIELDS,
  type TerminalPaletteWire,
  type TerminalThemeWire,
} from "../ipc/appShell.js";
import { type AppErrorCodeWire, type AppErrorWire } from "../ipc/failure.js";
import { sidebarOrder, sidebarWorkspaces } from "./sidebarOrder.js";
import { isPaletteColor } from "./palette.js";
import { sent } from "../ipc/sent.js";
import type { ConfigDiagnostic } from "./configError.js";
import { diagnosticText } from "./diagnosticReason.js";
import {
  APPEARANCE,
  type AppearanceConfig,
} from "./configTables/appearance.js";
import { settingValueRefusal } from "./configTables/declare.js";
import { wrongIn } from "./configTables/fileValues.js";
import { TERMINAL, type MacOptionIsMeta } from "./configTables/terminal.js";
import { builtinThemes, type Theme } from "./themes/theme.js";
import { DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME } from "./themes/selection.js";
import type { Reason } from "./refusal.js";
import { spelled } from "./tomlPath.js";

/** A projection that cannot be represented on the wire is a bug, not a state. */
export class SnapshotWireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotWireError";
  }
}

/**
 * The palettes a terminal wears: the colour theme DevHub wears, whichever
 * scheme the page is in — that theme is what decides the scheme. Without a
 * theme (a controller built in a test) DevHub's own two stand in.
 */
export function terminalThemeWire(worn: Theme | undefined): TerminalThemeWire {
  const named = (name: string): Theme => {
    const theme = builtinThemes().find((one) => one.name === name);
    if (!theme) throw new SnapshotWireError(`no built-in theme ${name}`);
    return theme;
  };
  return {
    light: sent(worn ?? named(DEFAULT_LIGHT_THEME), TERMINAL_PALETTE_FIELDS),
    dark: sent(worn ?? named(DEFAULT_DARK_THEME), TERMINAL_PALETTE_FIELDS),
  };
}

/**
 * A palette a pane can be given: sixteen ANSI colours and every other colour a
 * colour. The selection's foreground may be absent — a theme that leaves it
 * unset keeps each cell's own colour under the selection, as VS Code does.
 */
export function terminalPaletteIsValid(palette: TerminalPaletteWire): boolean {
  return (
    palette.palette.length === ANSI_COLOURS &&
    [
      palette.background,
      palette.foreground,
      palette.cursor,
      palette.cursorText,
      palette.selectionBackground,
      ...(palette.selectionForeground === undefined
        ? []
        : [palette.selectionForeground]),
      ...palette.palette,
    ].every(isPaletteColor)
  );
}

export function appearanceWire(
  config: AppearanceConfig,
  theme: Theme | undefined,
  macOptionIsMeta: MacOptionIsMeta = TERMINAL.keys.mac_option_is_meta.default,
  zoomPercent: number = TERMINAL_ZOOM_NONE,
): AppAppearanceWire {
  const wire: AppAppearanceWire = {
    titleBar: config.title_bar,
    terminalFontFamily: config.terminal_font_family,
    terminalFontSize: config.terminal_font_size,
    terminalLineHeight: config.terminal_line_height,
    terminalZoom: terminalZoomFactor(zoomPercent),
    terminalFontThicken: config.terminal_font_thicken,
    terminalScrollSensitivity: config.terminal_scroll_sensitivity,
    terminalMargin: config.terminal_margin,
    terminalTheme: terminalThemeWire(theme),
    terminalMacOptionIsMeta: macOptionIsMeta,
  };
  validateAppearanceWire(config, wire);
  return wire;
}

function validateAppearanceWire(
  config: AppearanceConfig,
  wire: AppAppearanceWire,
): void {
  if (
    wrongIn(APPEARANCE, config, [APPEARANCE.name]) !== undefined ||
    !isTerminalZoomPercent(Math.round(wire.terminalZoom * 100)) ||
    settingValueRefusal(
      TERMINAL.keys.mac_option_is_meta,
      wire.terminalMacOptionIsMeta,
    ) !== undefined ||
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
): AgentProfilesWire {
  const projected: AgentProfileWire[] = profiles.map((profile) => ({
    id: profile.id,
    displayName: profile.displayName,
    kind: profile.kind,
    presentation: profile.presentation,
    ...modelWire(profile),
  }));
  return {
    availability: "available",
    profiles: projected,
  };
}

/** Its `--model`, as a wire's `model`. */
function modelWire(profile: AgentProfile): { readonly model?: string } {
  const model = claudeModel(profile);
  return model === undefined ? {} : { model };
}

function agentWire(
  agent: AgentSnapshot,
  directOf: DirectOf,
  children: readonly AgentSnapshot[],
): AgentWire {
  const direct = directOf(agent.id);
  return {
    ...sent(agent, AGENT_FIELDS),
    drawn: drawnAgent(agent, children, direct),
    ...(direct ? { direct } : {}),
    ...modelWire(agent.profile),
    ...(agent.lastTurn?.stopped?.kind === "cut" ? { turnCut: true } : {}),
  };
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
export type DirectOf = (agentId: AgentId) => boolean;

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

export function promptCachesWire(
  agents: Iterable<Pick<AgentSnapshot, "id" | "promptCache">>,
): PromptCachesWire {
  const caches: Record<string, PromptCacheWire> = {};
  for (const { id, promptCache } of agents)
    if (promptCache !== undefined)
      caches[id] = sent(promptCache, PROMPT_CACHE_FIELDS);
  return caches;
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
  const children = snapshot.workspaces
    .flatMap((workspace) => workspace.agents)
    .filter((agent) => agent.parent !== undefined);
  const workspaces: WorkspaceWire[] = drawnWorkspaces(
    snapshot,
    repositoryOf,
  ).map((workspace) => ({
    id: workspace.id,
    label: workspace.label,
    location: sent(workspace.location, WORKSPACE_LOCATION_FIELDS),
    root: workspace.root,
    displayRoot: abbreviateHome(workspace.root, homeOf(workspace.location)),
    key: workspace.key,
    groupKey: groupKeyFor(workspace.key, repositoryOf(workspace.id)),
    state: sent(workspace.state, WORKSPACE_STATE_FIELDS),
    close: sent(workspace.close, CLOSE_FIELDS),
    agents: workspace.agents.map((agent) =>
      agentWire(
        agent,
        directOf,
        children.filter((child) => child.parent === agent.id),
      ),
    ),
    canCreateAgent: workspace.canCreateAgent,
    ...(workspace.lastAgentId === undefined
      ? {}
      : { lastAgentId: workspace.lastAgentId }),
    ...(workspace.managed ? { managed: true as const } : {}),
    ...(workspace.container === undefined
      ? {}
      : { container: sent(workspace.container, CONTAINER_FIELDS) }),
    ...(workspace.pinned ? { pinned: true as const } : {}),
    ...(workspace.terminalEnded === undefined
      ? {}
      : { terminalEnded: workspace.terminalEnded }),
    ...(Object.keys(workspace.terminalLabels).length === 0
      ? {}
      : { terminalLabels: workspace.terminalLabels }),
    ...(Object.keys(workspace.pageLooks).length === 0
      ? {}
      : { pageLooks: workspace.pageLooks }),
    ...(Object.keys(workspace.touches).length === 0
      ? {}
      : { touches: workspace.touches }),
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
    selection: {
      context: sent(snapshot.selection.context, CONTEXT_FIELDS),
    },
    ...(snapshot.showing === undefined ? {} : { showing: snapshot.showing }),
    workspaces,
    scratchWorkspaceId: snapshot.scratchWorkspaceId,
    ...(snapshot.orchestratorAgentId === undefined
      ? {}
      : { orchestratorAgentId: snapshot.orchestratorAgentId }),
    ...(snapshot.orchestratorWorkspaceId === undefined
      ? {}
      : { orchestratorWorkspaceId: snapshot.orchestratorWorkspaceId }),
    sidebar: sent(snapshot.sidebar, SIDEBAR_FIELDS),
    ...(snapshot.keepAwake ? { keepAwake: true as const } : {}),
    smartButtons: sent(snapshot.smartButtons, SMART_BUTTONS_FIELDS),
    history: sent(snapshot.history, HISTORY_FIELDS),
    ...(snapshot.historyEntry === undefined
      ? {}
      : { historyEntry: snapshot.historyEntry }),
    visited: snapshot.visited.map((context) => sent(context, CONTEXT_FIELDS)),
    orchestratorView: sent(snapshot.orchestratorView, ORCHESTRATOR_VIEW_FIELDS),
  };
  if (!isSidebarWidth(wire.sidebar.width)) {
    throw new SnapshotWireError("sidebar width is outside the App Shell range");
  }
  return wire;
}

/**
 * A snapshot as the pages are sent it (`Projection.shown`): what the Agents
 * and the terminals of a machine that does not answer are doing is not known
 * now, so what they did last is not said as if it were: an Agent is drawn as
 * not known, and terminals, which speak only when there is something to say,
 * say nothing. An end nobody has seen yet (idle, unread) is as true as it was.
 *
 * What is sent, and never what main decides by: an Agent's status there (may
 * its Workspace be closed?) is the last one known.
 */
export function asKnownNow(snapshot: AppSnapshotWire): AppSnapshotWire {
  if (snapshot.workspaces.every((one) => one.silence === undefined))
    return snapshot;
  return {
    ...snapshot,
    workspaces: snapshot.workspaces.map((workspace) => {
      if (workspace.silence === undefined) return workspace;
      const { terminals, ...rest } = workspace;
      return {
        ...rest,
        ...(terminals !== undefined && endedUnseen(terminals)
          ? { terminals }
          : {}),
        agents: workspace.agents.map((agent) =>
          endedUnseen(agent.drawn)
            ? agent
            : {
                ...agent,
                drawn: { ...agent.drawn, status: "unknown" as const },
              },
        ),
      };
    }),
  };
}

function endedUnseen(one: {
  readonly status: AgentStatus;
  readonly unread?: UnreadReason | undefined;
}): boolean {
  return one.status === "idle" && one.unread !== undefined;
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
        purpose: sent(outcome.purpose, CONFIRMATION_FIELDS),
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
    case "request_refused":
      return "request_refused";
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
    case "conversation_not_moved":
    case "machine_sign_in":
    case "not_started":
      // A conversation's failure, its machine's sign-in, or a launch an
      // earlier run left, is what an Agent's row says, never the refusal of a
      // port call.
      throw new Error(
        `${failure} is what an Agent's row says, not a port refusal`,
      );
  }
}

/**
 * `settings.toml` could not be used, said as itself: which file, which key
 * and why — the one thing a person can go and fix, where the failures that
 * follow from it (anything that needs settings) would only say that something
 * is unavailable.
 *
 * `instead` is what DevHub is doing instead, in a sentence of whoever runs
 * on it (`RunningSettings`), because the same refusal means two different
 * things: at launch there is no file's settings to run on, and later the
 * last settings accepted stay in effect.
 */
export function settingsRefused(
  file: string,
  diagnostic: ConfigDiagnostic,
  instead: string,
): AppErrorWire {
  // Its code is for a bug report.
  console.error(
    `[devhub] settings refused: ${file}: ${diagnostic.code}${diagnostic.path === undefined ? "" : ` at ${spelled(diagnostic.path)}`}`,
  );
  return withDetail(
    errorWireAt("settings_refused"),
    `${file}: ${diagnosticText(diagnostic)}${instead}`,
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
      return terminalAgentRefusal(
        "Orchestrator の管理下に置くことはできません",
      );
    case DomainErrorCode.ScratchCannotClose:
      return "Scratch は今日のフォルダで、閉じられません。";
    case DomainErrorCode.OrchestratorCannotClose:
      return "リーダーのワークスペースは Orchestrator の行そのもので、閉じられません。ふつうのワークスペースにするには、リーダーを止めてから、設定の orchestrator.root を別のフォルダにしてください。";
    case DomainErrorCode.AgentClosing:
      return "このエージェントは、いま閉じているところです。閉じられなかったときは、その行に理由が出ます。";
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
    case DomainErrorCode.AgentClosing:
    case DomainErrorCode.ScratchCannotClose:
    case DomainErrorCode.OrchestratorCannotClose:
      return "request_refused";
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
  reason?: Reason,
  /** The reference of the secret it was refused for the want of (`AppErrorWire.secret`). */
  secret?: string,
): NamedFailure {
  const wire = withReason(errorWireAt(agentRefusalCode(code)), reason);
  return new NamedFailure(secret === undefined ? wire : { ...wire, secret });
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
