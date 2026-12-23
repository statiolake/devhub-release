/**
 * The model out of what `state.json` holds (`hydrateModel`), and back into it
 * (`applySnapshot`).
 */

import {
  AppModel,
  type AppSnapshot,
  type WorkspaceSnapshot,
} from "./appModel.js";
import { AgentProfile } from "./agentProfile.js";
import {
  agentId as parseAgentId,
  agentProfileId as parseAgentProfileId,
  workspaceId as parseWorkspaceId,
  type AgentId,
  type WorkspaceId,
} from "./ids.js";
import { Workspace, type WorkspaceAsk } from "./workspace.js";
import { workspaceLocation, type WorkspaceLocation } from "./location.js";
import type { AgentAsk } from "./agentLaunch.js";
import type { NavigationContext } from "./navigationContext.js";
import type { ContainerAttachment } from "./container.js";
import { plaintextSecrets } from "./profileSecrets.js";
import { withoutPages } from "./layoutTree.js";
import { OPENING_CUT_SHORT } from "./workspaceOpeningWords.js";
import type { WorktreeWanted } from "./worktrees.js";
import { pageHeld } from "./pageKinds.js";
import { isOwnSession } from "./ownSessions.js";
import { landedIn } from "./sidebarOrder.js";
import { heldSnapshot } from "./snapshotKeys.js";
import { mending, refuseRecord, type Mend } from "./stateReading.js";
import {
  agentCalled,
  containerAttachmentFromRecord,
  validateState,
  type AgentAskRecord,
  type AgentStateRecord,
  type NavigationContextRecord,
  type NavigationState,
  type PersistedAppState,
  type WorkspaceLifecycleRecord,
  type WorktreeRecord,
  type WorkspaceLocationRecord,
  type ContainerAttachmentRecord,
} from "./stateRecord.js";

/**
 * The profile an Agent was launched with: its record's own, whatever the
 * settings say of that profile now, because the Agent was started with it.
 * One that has not started has only what it is shown by: its next launch
 * reads its profile again.
 */
function launchProfile(record: AgentStateRecord): AgentProfile {
  return refuseRecord(`agent ${record.agent_id}'s profile`, () =>
    AgentProfile.create(
      parseAgentProfileId(record.profile_id),
      record.profile_display_name,
      record.profile_kind,
      record.profile_command ?? record.profile_kind,
      record.profile_args ?? [],
      new Map(Object.entries(record.profile_env ?? {})),
      record.profile_chosen_model,
      new Map(Object.entries(record.profile_secret_env ?? {})),
      record.profile_bare === true,
    ),
  );
}

/**
 * Build the live model from a saved state. An Agent is what its record says
 * it was started from, whether or not its profile is configured now.
 *
 * `validateState` is the gate, and it is the only one. Past it, this function
 * is total for shape: every field it reads has been checked to be there and to
 * be what it claims, so there is no throw path here for a malformed record and
 * no `TypeError` a state file can produce. What still refuses is what only the
 * domain can judge — a path that climbs out of its root, a display name the
 * domain will not have — and that comes back as `STATE_INVALID` naming the
 * record, through `refuseRecord`. A throw of any other kind is a bug in this
 * code and is left alone to crash with its cause attached.
 */
export function hydrateModel(
  given: PersistedAppState,
  /**
   * A Workspace for today's daily folder with an id nobody has used. If the
   * file already has a Workspace for that folder, that one is Scratch and
   * this is dropped. Every other Workspace — yesterday's folder included — is
   * an ordinary row.
   */
  today: Workspace,
  /**
   * Given, for a state read from a file (`stateReading.ts`): an Agent the
   * domain refuses is left out of the model and of `given`, and is in here.
   * Looked at now and not as the file is read: its keys are moved out of its
   * snapshot first (`startState`), and one that has a key in it is refused.
   */
  mends?: Mend[],
): AppModel {
  const state = validateState(given);
  // Every row there was, before the Agents that do not come back are taken
  // out of the records: where the selection lands is told from its place.
  const saved = state.workspaces.map((record) => ({
    id: record.workspace_id as WorkspaceId,
    agents: record.agents.map((agent) => ({ id: agent.agent_id as AgentId })),
  }));
  const restored = state.workspaces.map((record) => {
    const where = `workspace ${record.workspace_id}`;
    const workspace = refuseRecord(
      where,
      () =>
        new Workspace(
          parseWorkspaceId(record.workspace_id),
          workspaceLocation({
            ...record.location,
            path: record.canonical_path,
          }),
          record.lifecycle.kind === "not_opened"
            ? askFromRecord(record.lifecycle.worktree)
            : undefined,
        ),
    );
    workspace.setManaged(record.managed === true);
    workspace.setPinned(record.pinned);
    if (record.container !== undefined) {
      const container = record.container;
      workspace.setContainer(
        refuseRecord(`${where}'s container`, () =>
          containerAttachmentFromRecord(container),
        ),
      );
    }
    return { record, where, workspace };
  });
  const scratch =
    restored.find(({ workspace }) => workspace.key === today.key)?.workspace ??
    today;
  const model = new AppModel(scratch);
  for (const { record, where, workspace } of restored) {
    const id = workspace.id;
    if (workspace !== scratch) {
      refuseRecord(where, () => {
        model.addWorkspace(workspace);
      });
    }
    refuseRecord(`${where}'s lifecycle`, () => {
      switch (record.lifecycle.kind) {
        case "available":
          break;
        case "unavailable":
          model.markWorkspaceUnavailable(id, record.lifecycle.reason);
          break;
        case "not_opened":
          model.workspaceOpeningFailed(
            id,
            record.lifecycle.detail ?? OPENING_CUT_SHORT,
          );
          break;
      }
    });

    const restore = (agentRecord: AgentStateRecord): void => {
      const ask = agentRecord.not_started;
      refuseRecord(`agent ${agentRecord.agent_id}`, () => {
        model.restoreAgent({
          id: parseAgentId(agentRecord.agent_id),
          workspaceId: id,
          profile: launchProfile(agentRecord),
          ordinal: agentRecord.ordinal,
          givenName: agentRecord.temporary_name,
          ...(agentRecord.meta === undefined ? {} : { meta: agentRecord.meta }),
          ...(agentRecord.managed === true ? { managed: true } : {}),
          unread: agentRecord.unread,
          ...(ask === undefined
            ? {}
            : {
                ask: {
                  extraArgs: ask.extra_args ?? [],
                  ...(ask.resume === undefined ? {} : { resume: ask.resume }),
                  ...(ask.model === undefined ? {} : { model: ask.model }),
                },
              }),
        });
      });
    };
    const agents = record.agents.filter((agentRecord) =>
      // Held (`heldSnapshot`): not brought back while its key is in the file.
      heldSnapshot(agentRecord)
        ? true
        : mending(
            mends,
            { what: agentCalled(agentRecord), how: "out" },
            () => {
              restore(agentRecord);
              return true;
            },
            () => false,
          ),
    );

    if (
      record.last_agent_id !== undefined &&
      !record.agents.some(
        (agent) =>
          agent.agent_id === record.last_agent_id && heldSnapshot(agent),
      )
    ) {
      const lastAgentId = record.last_agent_id;
      refuseRecord(`${where}'s last agent`, () => {
        model.restoreLastAgent(id, parseAgentId(lastAgentId));
      });
    }
    record.agents = agents;
  }
  if (mends !== undefined) given.workspaces = state.workspaces;

  refuseRecord("the sidebar and the layouts", () => {
    model.restoreSidebar(state.sidebar.width, state.sidebar.collapsed);
    // Not validated against the workspaces that came back: an id whose folder
    // is closed is a row that goes back where it was if it is opened again,
    // and the order is read as a permutation request over whatever is there.
    model.setWorkspaceOrder(state.sidebar.order.map(parseWorkspaceId));
    model.restoreTerminalLayouts(
      new Map(
        state.workspaces.flatMap((record) =>
          record.terminal_layout === undefined
            ? []
            : [[parseWorkspaceId(record.workspace_id), record.terminal_layout]],
        ),
      ),
    );
    model.setTerminalZoomPercent(state.terminal.zoom_percent);
    model.placeSmartButtons(state.smart_buttons.gui);
  });

  refuseRecord("the selection", () => {
    const { context } = state.navigation;
    const landed =
      context === undefined
        ? undefined
        : landedIn(contextFromRecord(context), saved, (tab) => {
            if (tab.kind === "workspace")
              return model.workspace(tab.workspaceId) !== undefined;
            const agent = model.agent(tab.agentId);
            // A session of DevHub's own is no row (`AppModel.parentOf`).
            return agent !== undefined && !isOwnSession(agent.meta);
          });
    model.selectContext(
      landed ?? { kind: "workspace", workspaceId: model.scratchWorkspaceId },
    );
  });
  // Back starts at the restored selection, not at the Scratch the model was
  // built on a moment ago. See `AppModel.resetHistory`.
  model.resetHistory();
  return model;
}

/**
 * Project the live model back into records, ready to write.
 *
 * What does not stay without being there is left out, with whatever names
 * it: an Agent that has not started (`passing`), and a Workspace that is not
 * open, unless an Agent that stays is in it.
 */
function projected(live: AppSnapshot) {
  const snapshot = staying(live);
  const selected = landedIn(
    live.selection.context,
    live.workspaces,
    (tab) =>
      snapshot.workspaces.some((workspace) =>
        tab.kind === "workspace"
          ? workspace.id === tab.workspaceId
          : workspace.agents.some((agent) => agent.id === tab.agentId),
      ),
    live,
  );
  return {
    workspaces: snapshot.workspaces.map((workspace) => ({
      workspace_id: workspace.id,
      canonical_path: workspace.root,
      location: locationRecord(workspace.location),
      last_agent_id: workspace.lastAgentId,
      ...(workspace.managed ? { managed: true } : {}),
      pinned: workspace.pinned,
      ...(workspace.container === undefined
        ? {}
        : { container: containerAttachmentRecord(workspace.container) }),
      ...(workspace.terminalLayout === undefined
        ? {}
        : { terminal_layout: workspace.terminalLayout }),
      lifecycle: lifecycleRecord(workspace),
      agents: workspace.agents.map((agent) => ({
        agent_id: agent.id,
        workspace_id: agent.workspaceId,
        profile_id: agent.profile.id,
        profile_kind: agent.profile.kind,
        profile_display_name: agent.profile.displayName,
        ...(agent.ask === undefined
          ? snapshotRecord(agent.profile)
          : { not_started: askRecord(agent.ask) }),
        ordinal: agent.ordinal,
        ...(agent.named ? { temporary_name: agent.name } : {}),
        ...(Object.keys(agent.meta).length === 0
          ? {}
          : { meta: { ...agent.meta } }),
        ...(agent.managed ? { managed: true } : {}),
        unread: agent.unread,
      })),
    })),
    navigation: navigationRecord(selected, live.scratchWorkspaceId),
    sidebar: {
      width: snapshot.sidebar.width,
      collapsed: snapshot.sidebar.collapsed,
      order: [...snapshot.workspaceOrder],
    },
    terminal: { zoom_percent: snapshot.terminalZoomPercent },
    smart_buttons: { ...snapshot.smartButtons },
  } satisfies Partial<PersistedAppState>;
}

/** A container attachment, as the file spells it. */
function containerAttachmentRecord(
  attachment: ContainerAttachment,
): ContainerAttachmentRecord {
  const ref = attachment.ref;
  return {
    ref:
      ref.by === "devcontainer"
        ? { by: "devcontainer", config_file: ref.configFile }
        : { ...ref },
    ...(attachment.user === undefined ? {} : { user: attachment.user }),
    ...(attachment.startedId === undefined
      ? {}
      : { started_id: attachment.startedId }),
  };
}

/** The place, as the file spells it. The path travels in `canonical_path`. */
function locationRecord(location: WorkspaceLocation): WorkspaceLocationRecord {
  switch (location.kind) {
    case "local":
      return { kind: "local" };
    case "ssh":
      return { kind: "ssh", host: location.host };
  }
}

/** The launch snapshot of an Agent that has started, as its record keeps it. */
function snapshotRecord(profile: AgentProfile) {
  return {
    profile_command: profile.command,
    profile_args: [...profile.args],
    profile_env: Object.fromEntries(profile.env),
    ...(profile.secretEnv.size === 0
      ? {}
      : { profile_secret_env: Object.fromEntries(profile.secretEnv) }),
    ...(profile.chosenModel === undefined
      ? {}
      : { profile_chosen_model: profile.chosenModel }),
    ...(profile.bare ? { profile_bare: true } : {}),
  };
}

function askRecord({ extraArgs, resume, model }: AgentAsk): AgentAskRecord {
  return {
    ...(extraArgs.length === 0 ? {} : { extra_args: [...extraArgs] }),
    ...(resume === undefined ? {} : { resume }),
    ...(model === undefined
      ? {}
      : { model: { name: model.name, chosen: model.chosen } }),
  };
}

/**
 * Whether an Agent that has not started is one no later DevHub is to have:
 * the program that asked for it is told how its launch ends and has the next
 * word (`AgentAsk.stays`), or its own arguments give a key as plain text,
 * which every launch refuses and no file keeps.
 */
function passing(ask: AgentAsk): boolean {
  return (
    !ask.stays ||
    plaintextSecrets({ env: [], args: ask.extraArgs }).arguments.length > 0
  );
}

/** `snapshot` without what is only passing (`projected`). */
function staying(snapshot: AppSnapshot): AppSnapshot {
  const gone = new Set(
    snapshot.workspaces.flatMap((workspace) =>
      workspace.agents
        .filter((agent) => agent.ask !== undefined && passing(agent.ask))
        .map((agent) => agent.id),
    ),
  );
  const workspaces = snapshot.workspaces
    .map((workspace) =>
      workspace.agents.some((agent) => gone.has(agent.id))
        ? withoutAgents(workspace, gone)
        : workspace,
    )
    .filter(({ ask, agents }) => ask?.stays !== false || agents.length > 0);
  const left = new Set(snapshot.workspaces.map((one) => one.id));
  for (const { id } of workspaces) left.delete(id);
  return {
    ...snapshot,
    workspaces,
    // (An order names Workspaces closed since too.)
    workspaceOrder: snapshot.workspaceOrder.filter((id) => !left.has(id)),
  };
}

function withoutAgents(
  workspace: WorkspaceSnapshot,
  gone: ReadonlySet<AgentId>,
): WorkspaceSnapshot {
  const { terminalLayout: layout, lastAgentId, ...rest } = workspace;
  const kept =
    layout === undefined
      ? undefined
      : withoutPages(
          layout,
          (page) => page.of === "agent" && gone.has(pageHeld(page) as AgentId),
        );
  return {
    ...rest,
    agents: workspace.agents.filter((agent) => !gone.has(agent.id)),
    lastAgentId:
      lastAgentId === undefined || gone.has(lastAgentId)
        ? undefined
        : lastAgentId,
    ...(kept === undefined ? {} : { terminalLayout: kept }),
  };
}

/**
 * Re-project the model onto an existing state, keeping what the model
 * does not own: an Agent it holds no row of, and main's own keys.
 */
export function applySnapshot(
  state: PersistedAppState,
  snapshot: AppSnapshot,
): PersistedAppState {
  const now: Pick<PersistedAppState, keyof ReturnType<typeof projected>> =
    projected(snapshot);
  for (const workspace of now.workspaces) {
    const previous = state.workspaces.find(
      (candidate) => candidate.workspace_id === workspace.workspace_id,
    );
    if (!previous) continue;
    // An Agent held out of the model (`heldSnapshot`) keeps its record, key
    // and all, until a start moves its key: the model has no row to write
    // it from.
    workspace.agents.push(
      ...previous.agents.filter(
        (agent) =>
          heldSnapshot(agent) &&
          !workspace.agents.some((one) => one.agent_id === agent.agent_id),
      ),
    );
  }
  const next: PersistedAppState = { ...state, ...now };
  validateState(next);
  return next;
}

/**
 * The selection, with Scratch itself written as absent so that a restart on
 * another day comes back to *that* day's Scratch rather than to the folder
 * that was Scratch when the file was written.
 */
function navigationRecord(
  context: NavigationContext | undefined,
  scratch: WorkspaceId,
): NavigationState {
  if (
    context === undefined ||
    (context.kind === "workspace" && context.workspaceId === scratch)
  ) {
    return {};
  }
  return { context: contextRecord(context) };
}

function contextRecord(context: NavigationContext): NavigationContextRecord {
  switch (context.kind) {
    case "orchestrator":
      return { kind: "orchestrator" };
    case "workspace":
      return { kind: "workspace", workspace_id: context.workspaceId };
    case "agent":
      return { kind: "agent", agent_id: context.agentId };
  }
}

function contextFromRecord(record: NavigationContextRecord): NavigationContext {
  switch (record.kind) {
    case "orchestrator":
      return { kind: "orchestrator" };
    case "workspace":
      return {
        kind: "workspace",
        workspaceId: parseWorkspaceId(record.workspace_id),
      };
    case "agent":
      return { kind: "agent", agentId: parseAgentId(record.agent_id) };
  }
}

function lifecycleRecord({
  state,
  ask,
}: Pick<WorkspaceSnapshot, "state" | "ask">): WorkspaceLifecycleRecord {
  switch (state.kind) {
    case "available":
      return { kind: "available" };
    case "unavailable":
      return { kind: "unavailable", reason: state.reason };
    case "under_way":
    case "failed":
      return {
        kind: "not_opened",
        ...(state.kind === "failed" ? { detail: state.detail } : {}),
        ...(ask?.worktree === undefined
          ? {}
          : { worktree: worktreeRecord(ask.worktree) }),
      };
  }
}

function worktreeRecord(wanted: WorktreeWanted): WorktreeRecord {
  const { work } = wanted;
  return {
    clone: wanted.clone,
    branch: wanted.branch,
    work:
      work.kind === "branch"
        ? { kind: "branch", ...(work.create === true ? { create: true } : {}) }
        : { kind: work.kind, number: work.number },
    ...(wanted.folder === undefined ? {} : { folder: wanted.folder }),
    ...(wanted.folderName === undefined
      ? {}
      : { folder_name: wanted.folderName }),
    ...(wanted.forOrchestrator === true ? { for_orchestrator: true } : {}),
    ...(wanted.allowStaleBase === true ? { allow_stale_base: true } : {}),
  };
}

/** What a Workspace that comes back not open is asked for with: it stays. */
function askFromRecord(wanted: WorktreeRecord | undefined): WorkspaceAsk {
  if (wanted === undefined) return { stays: true };
  return {
    worktree: {
      clone: wanted.clone,
      branch: wanted.branch,
      work: wanted.work,
      ...(wanted.folder === undefined ? {} : { folder: wanted.folder }),
      ...(wanted.folder_name === undefined
        ? {}
        : { folderName: wanted.folder_name }),
      ...(wanted.for_orchestrator === true ? { forOrchestrator: true } : {}),
      ...(wanted.allow_stale_base === true ? { allowStaleBase: true } : {}),
    },
    stays: true,
  };
}
