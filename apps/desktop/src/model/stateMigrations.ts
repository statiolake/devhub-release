/**
 * What earlier versions of `state.json` said differently, moved forward on the
 * raw document before it is read, so that one shape is declared and
 * an old one in a file of this version does not read. What each version brought is
 * `STATE_SCHEMA_VERSION`'s to say (`stateRecord.ts`).
 */

import { isRecord, recordsIn, listIn } from "./record.js";
import {
  AGENT_PROFILE_KINDS,
  programOf,
  GUI_AGENT_KINDS,
  type AgentProfile,
} from "./agentProfile.js";
import { devhubRef, isSecretName, DEFAULT_NAMESPACE } from "./secretRef.js";

import { locationKey } from "./location.js";
import { terminalZoomFromOffset } from "./terminalZoom.js";

/** Scratch as a context of its own, taken out. */
function migrateToVersion10(object: Record<string, unknown>): void {
  const navigation = object["navigation"];
  if (
    isRecord(navigation) &&
    isRecord(navigation["context"]) &&
    navigation["context"]["kind"] === "global"
  ) {
    delete navigation["context"];
  }
}

/**
 * What the person is told of a document's terminal Agents whose CLI DevHub has
 * a conversation view for: each comes back as one. A record that does not read
 * here is the decoder's to refuse, never this note's.
 */
function terminalAgentsNote(
  object: Record<string, unknown>,
): string | undefined {
  const names = recordsIn(object["workspaces"])
    .flatMap((workspace) => recordsIn(workspace["agents"]))
    .filter(
      (agent) =>
        agent["presentation"] === "tui" &&
        GUI_AGENT_KINDS.some((kind) => kind === agent["profile_kind"]),
    )
    .map((agent) =>
      String(
        agent["temporary_name"] ??
          agent["profile_display_name"] ??
          agent["profile_id"],
      ),
    );
  if (names.length === 0) return undefined;
  return `エージェントのターミナル表示はなくなりました。ターミナルだった${names.map((name) => `「${name}」`).join("、")}は会話の表示になります。まだ動いている CLI は、DevHub が同じセッションで起動し直します（途中だったターンはそこで止まるので、続きは会話で頼んでください）。`;
}

/**
 * The dev container out of `location`. It answers the sentences a person has to
 * be told, because two things happen here that nobody asked for: Agents that
 * ran in a container are removed, and a Workspace that was open twice becomes
 * one.
 */
function migrateToVersion12(object: Record<string, unknown>): string[] {
  const notes: string[] = [];
  const workspaces = object["workspaces"];
  const sessionMachines = object["session_machines"];
  if (Array.isArray(sessionMachines)) {
    object["session_machines"] = sessionMachines.filter(
      (machine) =>
        !(typeof machine === "string" && machine.startsWith("container:")),
    );
  }
  if (!Array.isArray(workspaces)) return notes;

  const hostKey = (record: Record<string, unknown>): string | undefined => {
    const location = record["location"];
    const path = record["canonical_path"];
    if (typeof path !== "string") return undefined;
    if (!isRecord(location) || location["kind"] !== "ssh")
      return locationKey({ kind: "local", path });
    const host = location["host"];
    return typeof host === "string"
      ? locationKey({ kind: "ssh", host, path })
      : undefined;
  };
  // The records that already are the host folder, by key.
  const plain = new Map<string, Record<string, unknown>>();
  for (const record of workspaces) {
    if (!isRecord(record)) continue;
    const location = record["location"];
    if (isRecord(location) && location["kind"] === "container") continue;
    const key = hostKey(record);
    if (key !== undefined) plain.set(key, record);
  }

  /** Which Workspace a dropped one's references now point at. */
  const survivorOf = new Map<string, string>();
  /** Every Agent removed, and the Workspace it belonged to. */
  const removedAgents = new Map<string, string>();
  const kept: unknown[] = [];
  for (const record of workspaces) {
    const location = isRecord(record) ? record["location"] : undefined;
    if (
      !isRecord(record) ||
      !isRecord(location) ||
      location["kind"] !== "container"
    ) {
      kept.push(record);
      continue;
    }
    const folder = location["workspace_folder"];
    const id = record["workspace_id"];
    if (typeof folder !== "string" || typeof id !== "string") {
      // Not a record this migration can read; the decoder will say why.
      kept.push(record);
      continue;
    }
    const agents = listIn(record["agents"]);
    for (const agent of agents) {
      if (isRecord(agent) && typeof agent["agent_id"] === "string") {
        removedAgents.set(agent["agent_id"], id);
      }
    }
    if (agents.length > 0) {
      notes.push(
        `${folder} の Dev Container の中で動いていたエージェント ${String(agents.length)} 件を削除しました。` +
          `エージェントは今、ワークスペースのあるマシンで動きます。`,
      );
    }
    const here = locationKey({ kind: "local", path: folder });
    const existing = plain.get(here);
    if (
      existing !== undefined &&
      typeof existing["workspace_id"] === "string"
    ) {
      survivorOf.set(id, existing["workspace_id"]);
      notes.push(
        `${folder} はこのマシンと Dev Container の両方で開いていたため、1 つのワークスペースにまとめました。`,
      );
      continue;
    }
    record["canonical_path"] = folder;
    record["location"] = { kind: "local" };
    record["agents"] = [];
    delete record["last_agent_id"];
    plain.set(here, record);
    kept.push(record);
  }
  object["workspaces"] = kept;

  // Everything that named a Workspace that went, or an Agent that went.
  const navigation = object["navigation"];
  const context = isRecord(navigation) ? navigation["context"] : undefined;
  if (isRecord(navigation) && isRecord(context)) {
    const workspaceId = context["workspace_id"];
    const agentId = context["agent_id"];
    if (context["kind"] === "workspace" && typeof workspaceId === "string") {
      const survivor = survivorOf.get(workspaceId);
      if (survivor !== undefined) context["workspace_id"] = survivor;
    }
    if (context["kind"] === "agent" && typeof agentId === "string") {
      const owner = removedAgents.get(agentId);
      if (owner !== undefined) {
        navigation["context"] = {
          kind: "workspace",
          workspace_id: survivorOf.get(owner) ?? owner,
        };
      }
    }
  }
  const sidebar = object["sidebar"];
  if (isRecord(sidebar) && Array.isArray(sidebar["order"])) {
    sidebar["order"] = sidebar["order"].filter(
      (id) => !(typeof id === "string" && survivorOf.has(id)),
    );
  }
  return notes;
}

/**
 * What the person is told of the keys of `smart_buttons` nothing reads. The
 * file opens all the same (it is the record of the Workspaces and their Agents
 * too), and the next save is without them, so this is said once.
 */
function smartButtonsNote(object: Record<string, unknown>): string | undefined {
  const table = object["smart_buttons"];
  if (!isRecord(table)) return undefined;
  const unread = Object.keys(table).filter((key) => key !== "gui");
  const unknown = unread.filter((key) => key !== "tui");
  const notes = [
    ...(unread.includes("tui")
      ? [
          "ターミナルのエージェントの Smart Buttons の位置は廃止されました（Smart Buttons は会話の表示だけにあります）。保存されていた位置は使いません。会話の表示での位置はそのままです。",
        ]
      : []),
    ...(unknown.length > 0
      ? [
          `前回の状態の Smart Buttons の位置に、DevHub の知らない項目がありました: ${unknown.map((key) => `「${key}」`).join("、")}。使わずに取り除きます。`,
        ]
      : []),
  ];
  return notes.length === 0 ? undefined : notes.join("");
}

/** The zoom's pixel offset as the step nearest the size it made. */
function migrateToVersion13(object: Record<string, unknown>): void {
  const terminal = object["terminal"];
  if (!isRecord(terminal)) return;
  const offset = terminal["zoom_offset"];
  if (typeof offset !== "number") return;
  // Version 9's own bound: the widest the 9–24 px range is apart. Outside
  // it, left as it is, for the decoder to refuse with the rest of the file.
  if (!Number.isInteger(offset) || Math.abs(offset) > 15) return;
  object["terminal"] = { zoom_percent: terminalZoomFromOffset(offset) };
}

/**
 * An Agent's `profile_secrets` (names in DevHub's store) as references in
 * `devhub://local/`, where `devhub --tell secrets migrate` moves the store's
 * items. A value that is not a name is left as it is, for the profile to
 * refuse.
 */
function migrateToVersion15(object: Record<string, unknown>): void {
  for (const workspace of recordsIn(object["workspaces"])) {
    for (const agent of recordsIn(workspace["agents"])) {
      const secrets = agent["profile_secrets"];
      if (!isRecord(secrets)) continue;
      agent["profile_secret_env"] = Object.fromEntries(
        Object.entries(secrets).map(([variable, name]) => [
          variable,
          typeof name === "string" && isSecretName(name)
            ? devhubRef(DEFAULT_NAMESPACE, name).uri
            : name,
        ]),
      );
      delete agent["profile_secrets"];
    }
  }
}

/**
 * The profile an Agent was launched with, said in its record where it was
 * not. What is absent is its configured profile's (`profiles`); with none
 * configured, its CLI is told from the program it ran or from the session it
 * goes on with (`session_names`), and it ran that CLI with nothing over it.
 *
 * An Agent whose CLI nothing tells is kept as one that has not started, for
 * the person to try again or close, and is named in what is returned. None is
 * ever left out for what its record lacks.
 */
function sayLaunchProfile(
  agent: Record<string, unknown>,
  profiles: readonly AgentProfile[],
  sessions: readonly Record<string, unknown>[],
): string | undefined {
  const configured = profiles.find(({ id }) => id === agent["profile_id"]);
  const ask = agent["not_started"];
  const resumed = isRecord(ask) ? ask["resume"] : undefined;
  const kind =
    agent["profile_kind"] ??
    configured?.kind ??
    AGENT_PROFILE_KINDS.find(
      (one) =>
        programOf(one) !== undefined &&
        programOf(one) === agent["profile_command"],
    ) ??
    (resumed === undefined || resumed === null
      ? undefined
      : sessions.find(({ session }) => session === resumed)?.["kind"]);
  agent["profile_kind"] = kind ?? "custom";
  agent["profile_display_name"] ??=
    configured?.displayName ?? agent["temporary_name"] ?? agent["profile_id"];
  if (kind === undefined) {
    // What it ran is its CLI's to read, and its next launch reads its profile.
    for (const key of [
      "profile_command",
      "profile_args",
      "profile_env",
      "profile_secret_env",
      "profile_chosen_model",
      "profile_chosen_effort",
      "profile_bare",
    ])
      delete agent[key];
    agent["not_started"] ??= {};
  } else if (!isRecord(agent["not_started"])) {
    agent["profile_command"] ??= configured?.command ?? kind;
    agent["profile_args"] ??= [...(configured?.args ?? [])];
    // Its secrets with its environment: a record with the one has the other.
    if (agent["profile_env"] === undefined || agent["profile_env"] === null) {
      agent["profile_env"] = Object.fromEntries(configured?.env ?? []);
      if (configured !== undefined && configured.secretEnv.size > 0)
        agent["profile_secret_env"] = Object.fromEntries(configured.secretEnv);
    }
  }
  return kind === undefined
    ? String(agent["temporary_name"] ?? agent["profile_display_name"])
    : undefined;
}

/**
 * What an older file left to be inferred, said, and the words this build has no
 * more, as what they mean now; and what the person has to be told of it, if
 * anything.
 * - A Workspace with no `location` (version 4) was a folder on this machine.
 * - One with no `pinned` was the person's when it was not managed, and one that
 *   holds a managed Agent is managed.
 * - An Agent's `temporary_name` was its label too, whoever gave it, with
 *   `named` when a person had: one that is only DevHub's label (its profile's
 *   name, with its number or without) is nobody's name.
 * - An Agent's `unread` was yes or no: yes was a question it had waiting.
 * - A Workspace was written down in the middle of its close. That close was
 *   never finished and cannot be resumed: the Workspace is open.
 * - A Workspace was unavailable because its VS Code would not run. None has
 *   one, and nothing is known to be wrong with it.
 */
function migrateToVersion23(
  object: Record<string, unknown>,
  profiles: readonly AgentProfile[],
): string | undefined {
  const sessions = recordsIn(object["session_names"]);
  const untold: string[] = [];
  for (const workspace of recordsIn(object["workspaces"])) {
    workspace["location"] ??= { kind: "local" };
    const lifecycle = workspace["lifecycle"];
    if (
      isRecord(lifecycle) &&
      (lifecycle["kind"] === "closing" ||
        lifecycle["kind"] === "closing_failed" ||
        (lifecycle["kind"] === "unavailable" &&
          (lifecycle["reason"] === "editor_restart_exhausted" ||
            lifecycle["reason"] === "editor_unavailable")))
    )
      workspace["lifecycle"] = { kind: "available" };
    const agents = recordsIn(workspace["agents"]);
    if (agents.some((agent) => agent["managed"] === true))
      workspace["managed"] = true;
    workspace["pinned"] ??= workspace["managed"] !== true;
    for (const agent of agents) {
      const told = sayLaunchProfile(agent, profiles, sessions);
      if (told !== undefined) untold.push(`「${told}」`);
      const label = agent["profile_display_name"];
      const name = agent["temporary_name"];
      if (
        agent["named"] !== true &&
        (name === label ||
          name === `${String(label)} ${String(agent["ordinal"])}`)
      )
        delete agent["temporary_name"];
      delete agent["named"];
      if (agent["unread"] === true) agent["unread"] = "waiting";
      if (agent["unread"] === false) delete agent["unread"];
    }
  }
  return untold.length === 0
    ? undefined
    : `${untold.join("、")}がどの CLI で動いていたかを、保存されていた状態からは確かめられませんでした。エージェントは起動していないものとして残しています。行から再試行するか、閉じてください。`;
}

/**
 * What was closed, and where the Smart Buttons are, is named by its `kind`; the
 * panes' arrangement is not read.
 */
function migrateToVersion24(
  object: Record<string, unknown>,
): string | undefined {
  for (const entry of recordsIn(object["recently_closed"])) {
    const page = entry["page"];
    if (entry["kind"] !== "page" || !isRecord(page)) continue;
    const { of, page: extension, ...rest } = page;
    entry["page"] =
      of === "page"
        ? { ...rest, kind: "extension", extension }
        : { ...rest, kind: of };
  }
  const buttons = object["smart_buttons"];
  if (isRecord(buttons) && isRecord(buttons["gui"])) {
    const { anchored, ...at } = buttons["gui"];
    buttons["gui"] =
      anchored === undefined
        ? { ...at, kind: "free" }
        : { ...at, kind: "anchored", edge: anchored };
  }
  return recordsIn(object["workspaces"]).some(
    (workspace) => workspace["terminal_layout"] !== undefined,
  )
    ? "ペーンの並びは、今回の更新で一度だけ既定に戻りました。動いているターミナルとエージェントは、それぞれ 1 つのタブに並んでいます。"
    : undefined;
}

/**
 * In place; what is answered is what the person has to be told, a sentence
 * each.
 */
export function moveForward(
  object: Record<string, unknown>,
  version: number,
  /** The settings' profiles, for what an older record leaves to its Agent's. */
  profiles: readonly AgentProfile[],
): string[] {
  if (version < 10) migrateToVersion10(object);
  const migrationNotes = version < 12 ? migrateToVersion12(object) : [];
  const terminals = version < 16 ? terminalAgentsNote(object) : undefined;
  if (terminals !== undefined) migrationNotes.push(terminals);
  const smartButtons = smartButtonsNote(object);
  if (smartButtons !== undefined) migrationNotes.push(smartButtons);
  if (version < 13) migrateToVersion13(object);
  if (version < 15) migrateToVersion15(object);
  const untold =
    version < 23 ? migrateToVersion23(object, profiles) : undefined;
  if (untold !== undefined) migrationNotes.push(untold);
  const rearranged = version < 24 ? migrateToVersion24(object) : undefined;
  if (rearranged !== undefined) migrationNotes.push(rearranged);
  return migrationNotes;
}
