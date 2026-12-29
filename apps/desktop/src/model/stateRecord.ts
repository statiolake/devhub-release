/**
 * DevHub's own state as `state.json` holds it, each shape declared once: the
 * records are snake_case and `kind`-tagged. A declaration is the reader of the
 * file, the check of a state made in this process, and the static type
 * (`stateReading.ts`); what no field can say alone (`problemOf`) is said once
 * the whole is read.
 *
 * The `tmux` section is what makes a terminal outlive the app. A DevHub
 * terminal is a client attached to a tmux session on DevHub's own socket, so
 * the durable facts are which socket is in effect and which sessions DevHub
 * created — and, if a socket change was interrupted, which phase it stopped in.
 */

import { isOrdinal } from "./agent.js";
import { modelOf } from "./agentModel.js";
import { cliSession, readMeta } from "./sessionMeta.js";
import { isValidSocketName } from "./configTables/runtimes.js";
import { AGENT_PROFILE_KINDS } from "./agentProfile.js";
import { AGENT_STATUSES } from "./agentStatus.js";
import { containerAttachment, type ContainerAttachment } from "./container.js";
import { devhubLabel } from "./agentName.js";
import { DIAGNOSTIC_CODES } from "./close.js";
import {
  type AgentId,
  type WorkspaceId,
  isAgentId,
  isWorkspaceId,
  workspaceIdWritten,
  agentIdWritten,
} from "./ids.js";
import { locationKey, sshHost, workspaceRoot } from "./location.js";
import { layoutWritten, readLayout, type StoredLayout } from "./layoutRead.js";
import { agentAliases, recentlyClosed } from "./recentlyClosed.js";
import { removedWorktrees } from "./removedWorktrees.js";
import { isSidebarWidth, SIDEBAR_DEFAULT_WIDTH } from "./sidebarWidth.js";
import { smartButtonsSpot } from "./smartButtons.js";
import {
  absolutePath,
  accepted,
  storedAgentName,
  called,
  checked,
  checkedUnsaid,
  defaulted,
  entriesOf,
  fail,
  listOf,
  mapOf,
  memberOf,
  number,
  optional,
  or,
  record,
  refuseState,
  tagged,
  storedMachineId,
  text,
  yesOrNo,
  type Mend,
  type OptionalRead,
  readAs,
  type ReadBy,
  profileId,
  modelName,
} from "./stateReading.js";
import { landedIn } from "./sidebarOrder.js";
import { isOwnSession } from "./ownSessions.js";
import { isTerminalZoomPercent, TERMINAL_ZOOM_NONE } from "./terminalZoom.js";
import { recordsIn } from "./record.js";

const BUTTONS_PLACE = "Smart Buttons の位置";

const AGENT_ZOOM = "エージェントの表示倍率";

const WHAT_WAS_SELECTED = "選んでいたもの";

/**
 * The version this build writes.
 *
 * It is raised when an older DevHub, reading a file written here, would lose
 * something without a word (a key it drops at its next save) or take it for
 * something else: with a newer number it says the file is from a newer DevHub
 * and leaves it alone. A key whose absence means what every older file means,
 * and whose loss loses no work, comes without a raise: `sidebar.collapsed`,
 * `recently_closed`.
 *
 * An older file loads. Where a key is new, its declaration below says what its
 * absence means; where a shape changed, `stateMigrations.ts` moves it forward.
 * What each version brought:
 *
 * - 2: `split`; `navigation.activity` gone. 3, then 4: a close is not in the
 *   file, for nothing runs one after a restart.
 * - 5: `workspaces[].location`. 6: `session_machines`. 7: `sidebar.order`.
 * - 8: a dev container as a location, which 12 took out again.
 * - 9: `terminal.zoom_offset`, in pixels, which 13 made `zoom_percent`.
 * - 10: Scratch is a Workspace, and no `navigation.context` is Scratch.
 * - 11: `agents[].presentation`, which 16 took out again.
 * - 14: `workspaces[].container` (`docs/container-workspaces.md`).
 * - 15: `profile_secret_env`, by reference, in place of `profile_secrets`.
 * - 23: a Workspace that is not open (`lifecycle`'s `not_opened`), which an
 *   older DevHub would take for one whose folder is there; `workspaces[].pinned`
 *   and the profile an Agent was launched with, always said; and
 *   `temporary_name` for a person's name alone, with no `named`. What is made
 *   again once DevHub runs is not in it: an Agent's close (`control_state`),
 *   its `runtime_health`, its `status`, its `provider_mapping`; a Workspace's
 *   `selected_path`; `split` (2); `tmux.transition`.
 *
 * `session_names`, which a file may have still, is `session-meta.json`'s now
 * and is taken there before the first write without it (`namesToTake`).
 */
export const STATE_SCHEMA_VERSION = 23;

/** The version before it: no DevHub writes one between the two. */
export const LAST_STATE_SCHEMA_VERSION = 16;

// ------------------------------------------------------------ what a field is

const agentUuid = checked(text, isAgentId, "an identity");
const workspaceUuid = checked(text, isWorkspaceId, "an identity");

const socketName = checked(text, isValidSocketName, "a tmux socket's name");

// ----------------------------------------------------------------- an Agent

const agentAsk = record({
  extra_args: optional(listOf(text)),
  resume: optional(cliSession),
  model: optional(record({ name: modelName, chosen: yesOrNo })),
});
export type AgentAskRecord = ReadBy<typeof agentAsk>;

const agentFields = record({
  agent_id: agentUuid,
  workspace_id: workspaceUuid,
  profile_id: profileId,
  /** The profile it was launched with, as it was at launch (`profile_*`). */
  profile_kind: memberOf(AGENT_PROFILE_KINDS),
  profile_display_name: storedAgentName,
  // What may be a program, its arguments and its environment is the model's
  // to say (`AgentProfile.create`), as the Agent is made of its record.
  profile_command: optional(text),
  profile_args: optional(listOf(text)),
  profile_env: optional(mapOf(text)),
  /**
   * The snapshot's `secret_env`: each variable's secret reference, never a
   * value (`AgentProfile.secretEnv`). Written only when there is one.
   */
  profile_secret_env: optional(mapOf(text)),
  /** The model its start chose over its profile's (`AgentProfile.chosenModel`). */
  profile_chosen_model: optional(modelName),
  /** Its profile was bare (`AgentProfile.bare`). Written only when so. */
  profile_bare: optional(yesOrNo),
  ordinal: checked(number, isOrdinal, "a non-zero whole number"),
  /** The name a person gave it (`Agent.givenName`). */
  temporary_name: optional(storedAgentName),
  /** Its own key/value pairs (`agentMeta.ts`). */
  meta: optional(readMeta),
  /** Under the orchestrator's management (`Agent.managed`); absent is not. */
  managed: optional(yesOrNo),
  /** Why this Agent is owed a look, or absent if it has been read. */
  unread: optional(
    defaulted(memberOf(AGENT_STATUSES), undefined, "エージェントの未読の印"),
  ),
  /**
   * It has not started: what it was asked for with (`AgentAsk`), which its
   * next launch is made from. Absent is started.
   *
   * Its record has no `profile_command`, `profile_args` or `profile_env`,
   * which any other has:
   * nothing runs from them, the next launch reads its profile again, and a
   * profile refused for giving a key as plain text would put the key in here.
   */
  not_started: optional(agentAsk),
});

const agent = checkedUnsaid(
  checkedUnsaid(
    agentFields,
    (one) =>
      one.not_started !== undefined ||
      (one.profile_command !== undefined &&
        one.profile_args !== undefined &&
        one.profile_env !== undefined),
    "started from a program, its arguments and its environment (profile_command, profile_args, profile_env)",
  ),
  // One whose two disagree was not written by this code.
  ({ profile_chosen_model: chosen, profile_args: args }) =>
    chosen === undefined || (args !== undefined && modelOf(args) === chosen),
  "started on the model it says was chosen (profile_chosen_model)",
);
export type AgentStateRecord = ReadBy<typeof agent>;

// -------------------------------------------------------------- a Workspace

/**
 * Which machine the folder is on. The path is in `canonical_path`, which every
 * version of this file has held.
 */
const location = tagged("kind", {
  local: {},
  ssh: { host: accepted(text, sshHost) },
});
export type WorkspaceLocationRecord = ReadBy<typeof location>;

const containerFields = record({
  ref: tagged("by", {
    name: { name: text },
    compose: { project: text, service: text },
    devcontainer: { config_file: text },
  }),
  user: optional(text),
  started_id: optional(text),
});
export type ContainerAttachmentRecord = ReadBy<typeof containerFields>;

/** The attachment a record is, checked by the domain. */
export function containerAttachmentFromRecord(
  from: ContainerAttachmentRecord,
): ContainerAttachment {
  const ref = from.ref;
  return containerAttachment({
    ref:
      ref.by === "devcontainer"
        ? { by: "devcontainer", configFile: ref.config_file }
        : ref,
    user: from.user,
    startedId: from.started_id,
  });
}

/**
 * The worktree a Workspace that is not open is to be opened on
 * (`WorktreeWanted`). Not the fetch it began with (`origin`): the next try is
 * another day's, and fetches for itself.
 */
const worktree = record({
  clone: text,
  branch: text,
  work: tagged("kind", {
    issue: { number },
    pull: { number },
    branch: { create: optional(yesOrNo) },
  }),
  folder: optional(text),
  folder_name: optional(text),
  for_orchestrator: optional(yesOrNo),
  allow_stale_base: optional(yesOrNo),
});
export type WorktreeRecord = ReadBy<typeof worktree>;

/**
 * Where a Workspace stands (`WorkspaceState`), and nothing about a close: a
 * file is only read by a launch that is not the one that wrote it, so a close
 * named in a file would be a close nothing is running.
 */
const lifecycle = tagged("kind", {
  available: {},
  unavailable: { reason: memberOf(DIAGNOSTIC_CODES) },
  /**
   * It was not open yet: what its next opening is made from
   * (`WorkspaceAsk`), and why the last one failed. Absent, it was still
   * being opened.
   */
  not_opened: { detail: optional(text), worktree: optional(worktree) },
});
export type WorkspaceLifecycleRecord = ReadBy<typeof lifecycle>;

/** An Agent's name as its record has it (`Agent.name`), as far as the record reads. */
export function recordedName(entry: unknown): string | undefined {
  const from = (entry ?? {}) as Readonly<Record<string, unknown>>;
  const { profile_display_name: displayName, ordinal } = from;
  return [
    from["temporary_name"],
    typeof displayName === "string" && typeof ordinal === "number"
      ? devhubLabel({ displayName }, ordinal)
      : displayName,
    from["profile_id"],
  ].find((one) => typeof one === "string");
}

/** What the person is told an entry left out was. */
export function agentCalled(entry: unknown): string {
  return called("エージェント", "name")({ name: recordedName(entry) });
}
const workspaceCalled = called("ワークスペース", "canonical_path");

const readArrangement = defaulted(
  optional(
    readAs((value) => {
      const layout = readLayout(value);
      return layout === undefined ? undefined : layoutWritten(layout);
    }, "an arrangement of panes"),
  ),
  undefined,
  "ワークスペースのペーンの並び（開いていたものをそれぞれ 1 つのタブに並べ直しました）",
);
/** A Workspace's layout, as it is kept (`layoutWritten`). Left out in this process too: where its panes were must not keep the work beside it from being saved. */
const arrangement: OptionalRead<StoredLayout> = Object.assign(
  (where: string, value: unknown, mends: Mend[] = []) =>
    readArrangement(where, value, mends),
  { optional: true as const },
);

const workspace = record({
  workspace_id: workspaceUuid,
  canonical_path: accepted(absolutePath, workspaceRoot),
  location,
  // No Issue: a Workspace's Issue is its checked-out branch's, read each time.
  /**
   * The Agent this Workspace was last selected in, if any: what `Cmd+Q Cmd+J`
   * comes back to. An id whose Agent did not come back is dropped on the first
   * read (`AppModel.lastAgentIn`).
   */
  last_agent_id: optional(
    defaulted(agentUuid, undefined, "最後に選んでいたエージェント"),
  ),
  /** Under the orchestrator's management (`Workspace.managed`); absent is not. */
  managed: optional(yesOrNo),
  /**
   * The person opened it explicitly (`Workspace.pinned`): the one fact the
   * Sidebar lists by. Kept in the list where it is not known: nothing takes
   * it out unasked.
   */
  pinned: defaulted(yesOrNo, true, "ワークスペースの固定"),
  /** Its toolchain's container (`Workspace.container`); absent: none. */
  container: optional(accepted(containerFields, containerAttachmentFromRecord)),
  /** Whether it is open, and its folder there, looked at again once DevHub runs. */
  lifecycle: defaulted(
    lifecycle,
    { kind: "available" },
    "ワークスペースの状態",
  ),
  agents: entriesOf(agent, agentCalled),
  /**
   * Its terminal's layout (`layoutTree.ts`), as it writes it; absent: none.
   * One that does not read is left out, and said: the panes still running
   * come back as tabs of their own (`main/pane/treeLayout.ts`).
   */
  terminal_layout: arrangement,
});
export type WorkspaceStateRecord = ReadBy<typeof workspace>;

// --------------------------------------------------------------- the window

/** What was selected, or absent for Scratch: whichever day's folder Scratch is when the file is read. */
const navigation = record({
  context: optional(
    defaulted(
      tagged("kind", {
        workspace: { workspace_id: workspaceUuid },
        agent: { agent_id: agentUuid },
        orchestrator: {},
      }),
      undefined,
      WHAT_WAS_SELECTED,
    ),
  ),
});
export type NavigationState = ReadBy<typeof navigation>;
export type NavigationContextRecord = NonNullable<NavigationState["context"]>;

const sidebar = record({
  width: defaulted(
    checked(number, isSidebarWidth, "a width the sidebar can have"),
    SIDEBAR_DEFAULT_WIDTH,
    "サイドバーの幅",
  ),
  /**
   * Whether the Sidebar was left as its icon rail. Here and not in
   * `settings.toml` because it is not a taste, it is where the Sidebar's
   * trailing edge was, as `width` is.
   */
  collapsed: or(yesOrNo, false, "サイドバーの折りたたみ"),
  /**
   * The top-level rows in the order the person put them, as Workspace ids.
   * Empty means nobody has arranged anything, which is the automatic order
   * (`model/workspaceOrder.ts`).
   *
   * Ids of Workspaces that are no longer open are kept: a folder closed and
   * reopened comes back where it was, and pruning the list on save would make
   * closing one Workspace a way of forgetting where its neighbours went.
   */
  order: or(
    entriesOf(workspaceUuid, () => "ワークスペースの並び順の 1 件"),
    [],
    "ワークスペースの並び順",
  ),
});

/** How far the Agent panes are zoomed, in percent (`model/terminalZoom.ts`). */
const terminal = record({
  zoom_percent: defaulted(
    checked(number, isTerminalZoomPercent, "a step of the zoom"),
    TERMINAL_ZOOM_NONE,
    AGENT_ZOOM,
  ),
});

/**
 * Where the GUI Agents' Smart Buttons were dragged to (`model/smartButtons.ts`):
 * anchored to an edge of the composer, or free in whole pixels from the pane's
 * right and bottom edges. Absent, they are in their default spot. Any other
 * key is told to the person (`smartButtonsNote`).
 */
const smartButtons = record({
  gui: optional(
    defaulted(
      readAs(smartButtonsSpot, "a spot in whole pixels"),
      undefined,
      BUTTONS_PLACE,
    ),
  ),
});

// ------------------------------------------------------------------- tmux

const tmux = record({
  effective_socket_name: socketName,
  /**
   * The sockets left for another one with a machine unasked, as no Workspace
   * was on it: DevHub's sessions on them are ended by that machine's next
   * sweep (`main/shell/sessionSweep.ts`). Absent: none.
   */
  left: optional(
    defaulted(
      entriesOf(
        record({ machine: storedMachineId, socket_name: socketName }),
        () => "前のソケットに残ったセッションの 1 件",
      ),
      undefined,
      "前のソケットに残ったセッション",
    ),
  ),
});

// -------------------------------------------------------------- the document

const document = record({
  schema_version: () => STATE_SCHEMA_VERSION,
  workspaces: or(entriesOf(workspace, workspaceCalled), []),
  /**
   * Every machine DevHub has owned tmux sessions on, whether or not a
   * Workspace is still open there: the set the startup sweep walks. A
   * Workspace closed while its host was unreachable leaves sessions running on
   * it, and without this list nothing left would know to ask that host again.
   * An entry is dropped once a sweep found nothing to reap there and no
   * Workspace remains. An entry that names no machine is left out.
   */
  session_machines: or(
    entriesOf(storedMachineId, () => "セッションのあるマシンの 1 件"),
    [],
  ),
  // History, not work: absent is none. Main's: the model holds none.
  /** What was closed lately, newest first (`model/recentlyClosed.ts`). */
  recently_closed: recentlyClosed,
  /**
   * Reopened Agents' old ids and the ids they came back as, newest first, so a
   * `devhub:agent` link written before a close still leads somewhere.
   */
  agent_aliases: agentAliases,
  /** The worktrees DevHub removed and the clone each was of (`model/removedWorktrees.ts`). */
  removed_worktrees: removedWorktrees,
  navigation: or(navigation, {}, WHAT_WAS_SELECTED),
  sidebar: or(sidebar, { width: SIDEBAR_DEFAULT_WIDTH }, "サイドバーの表示"),
  terminal: or(terminal, { zoom_percent: TERMINAL_ZOOM_NONE }, AGENT_ZOOM),
  smart_buttons: or(smartButtons, {}, BUTTONS_PLACE),
  tmux: or(tmux, { effective_socket_name: "devhub" }),
  shutdown: or(record({ clean: yesOrNo, launch_generation: number }), {
    clean: true,
    launch_generation: 0,
  }),
});
export type PersistedAppState = ReadBy<typeof document>;

/** What DevHub keeps that its model does not hold: each is changed where it comes about. */
export type BesidesModel = Pick<
  PersistedAppState,
  | "agent_aliases"
  | "recently_closed"
  | "removed_worktrees"
  | "session_machines"
  | "shutdown"
  | "tmux"
>;

/** The state of a DevHub with no file: every key at what its absence means. */
export function freshState(): PersistedAppState {
  return document("", {});
}

/**
 * The Workspaces and their Agents, each there once: of two that are one, the
 * first is kept. Given `mends`, the other is left out as an entry that does not
 * read is; without, it is a refusal.
 */
function onlyOnce(
  workspaces: readonly WorkspaceStateRecord[],
  mends: Mend[] | undefined,
): WorkspaceStateRecord[] {
  const drop = (what: string, reason: string): false => {
    if (mends === undefined) refuseState(reason);
    mends.push({ what, reason, how: "out" });
    return false;
  };
  const ids = new Set<WorkspaceId>();
  // The place, machine included, as in the model: two hosts' `/src/api` are
  // two Workspaces and must both survive a reload.
  const places = new Set<string>();
  const agents = new Set<AgentId>();
  return workspaces.flatMap((one) => {
    const what = workspaceCalled(one);
    const id = one.workspace_id;
    if (ids.has(id)) {
      drop(what, `two Workspaces have one identity (${id})`);
      return [];
    }
    const place = locationKey({ ...one.location, path: one.canonical_path });
    if (places.has(place)) {
      drop(what, `two Workspaces are one folder (${one.canonical_path})`);
      return [];
    }
    ids.add(id);
    places.add(place);
    const kept = one.agents.filter((each) => {
      const name = agentCalled(each);
      if (agents.has(each.agent_id))
        return drop(name, `two Agents have one identity (${each.agent_id})`);
      if (each.workspace_id !== id)
        return drop(
          name,
          `an Agent under Workspace ${id} says it is another's`,
        );
      agents.add(each.agent_id);
      return true;
    });
    return [{ ...one, agents: kept }];
  });
}

/**
 * What was selected, with an Agent that was left out as the file was read
 * landed where closing it would have (`landedIn`), by the rows of the file:
 * with the ids as they are written: a row whose id is none did not come back.
 */
function landed(
  state: PersistedAppState,
  from: Readonly<Record<string, unknown>>,
): NavigationState {
  const { context, ...navigation } = state.navigation;
  if (context?.kind !== "agent") return state.navigation;
  const row = landedIn(
    { kind: "agent", agentId: context.agent_id },
    recordsIn(from["workspaces"]).flatMap((workspace) => {
      const id = workspaceIdWritten(workspace["workspace_id"]);
      const agents = recordsIn(workspace["agents"]).flatMap((one) => {
        const agentId = agentIdWritten(one["agent_id"]);
        return agentId === undefined ? [] : [{ id: agentId }];
      });
      return id === undefined ? [] : [{ id, agents }];
    }),
    (tab) =>
      state.workspaces.some((workspace) =>
        tab.kind === "workspace"
          ? workspace.workspace_id === tab.workspaceId
          : workspace.agents.some(
              // A session of DevHub's own is no row (`AppModel.parentOf`).
              (agent) =>
                agent.agent_id === tab.agentId &&
                !isOwnSession(agent.meta ?? {}),
            ),
      ),
  );
  if (row === undefined) return navigation;
  switch (row.kind) {
    case "agent":
      return {
        ...navigation,
        context: { kind: "agent", agent_id: row.agentId },
      };
    case "workspace":
      return {
        ...navigation,
        context: { kind: "workspace", workspace_id: row.workspaceId },
      };
    case "orchestrator":
      return { ...navigation, context: { kind: "orchestrator" } };
  }
}

/**
 * A document of this version, or the refusal of the first thing in it that is
 * not what it should be. Given `mends`, only of its frame: the rest is mended,
 * and what was is in there (`stateReading.ts`).
 */
export function readState(
  from: Readonly<Record<string, unknown>>,
  mends?: Mend[],
): PersistedAppState {
  const state = document("", from, mends);
  state.workspaces = onlyOnce(state.workspaces, mends);
  if (mends !== undefined) state.navigation = landed(state, from);
  return state;
}

/**
 * `state`, checked by the declaration a file is read by, with nothing mended:
 * one gate for a state that was read and one made in this process, so past it
 * nothing need be asked again.
 */
export function validateState(state: PersistedAppState): PersistedAppState {
  if (state.schema_version !== STATE_SCHEMA_VERSION) {
    fail("STATE_NEWER_VERSION");
  }
  return readState(state);
}

/** This start of DevHub, written: not ended cleanly until `endedCleanly` says so. */
export function markStarting(state: PersistedAppState): void {
  state.shutdown.clean = false;
  state.shutdown.launch_generation += 1;
}

/** This run of DevHub, ended as it should. */
export function endedCleanly(
  shutdown: PersistedAppState["shutdown"],
): PersistedAppState["shutdown"] {
  return { ...shutdown, clean: true };
}
