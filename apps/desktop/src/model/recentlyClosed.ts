/**
 * What was closed lately, so that `reopen_closed` can open it again: what an
 * entry remembers, and which closes are remembered (`docs/window-and-pages.md`,
 * "What was closed comes back"). `main/shell/recentlyClosed.ts` brings it back.
 *
 * The record shapes are the state file's own (snake_case, `kind`-tagged), and
 * the stack is kept as records: it is main's, like `session_machines`, never
 * the model's, because nothing on screen is drawn from it but its picker.
 */

import type { WorkspaceRepository } from "./workspaceRepository.js";
import type { CliSession } from "./draft.js";
import { clamp } from "./clamp.js";
import { isWhole } from "./wholeNumber.js";
import { type SessionId, type AgentId } from "./ids.js";
import {
  abbreviateHome,
  locationKey,
  locationLabel,
  type RequestedLocation,
} from "./location.js";
import { AGENT_PROFILE_KINDS } from "./agentProfile.js";
import {
  obstacleSaid,
  resumableSession,
  type ResumeObstacle,
} from "./resumeObstacle.js";
import { readTrail } from "./browserTrail.js";
import { agoWords, JUST_NOW } from "./clockTime.js";
import type { WorktreeDisposition } from "./intents.js";
import { PAGE_KIND } from "./page.js";
import { type ExtensionKey } from "./extensionKey.js";
import { cliSession } from "./sessionMeta.js";
import {
  called,
  entriesOf,
  absolutePath,
  storedAgentName,
  checked,
  lenient,
  memberOf,
  notesOf,
  number,
  optional,
  record,
  tagged,
  text,
  type ReadBy,
  type Read,
  profileId,
} from "./stateReading.js";
import { isIdOrPrefix, onlyNamed } from "./idNames.js";

export const RECENTLY_CLOSED_LABEL = "最近閉じた項目";

export const RECENTLY_CLOSED_LIMIT = 50;

const said = checked(text, (one) => one !== "", "not empty");

const place = tagged("kind", {
  local: { path: absolutePath },
  ssh: { host: said, path: absolutePath },
});

const isAliasId = (value: string): value is AgentId => isIdOrPrefix(value);

const index = (value: unknown): number | undefined =>
  isWhole(value, 0) ? value : undefined;

const closedAgent = record({
  profile_id: profileId,
  profile_kind: memberOf(AGENT_PROFILE_KINDS),
  display_name: storedAgentName,
  named: lenient<boolean>((value) => (value === true ? true : undefined)),
  /** Claude's session id, Codex's thread id. Absent: nothing to resume. */
  session: optional(cliSession),
  /**
   * The id a `devhub:agent/<id>` link names it by. Absent in an entry written
   * before links could, and where it does not read: that is only a link that
   * cannot find it.
   */
  agent_id: lenient((value) =>
    typeof value === "string" && isAliasId(value) ? value : undefined,
  ),
  /**
   * Its loop and DevHub's goal, stopped, so that nothing is sent till somebody
   * asks (`ConversationFacts.carries`).
   */
  carries: lenient((value) =>
    Array.isArray(value) && value.length > 0 && value.every(isJournalLine)
      ? (value as readonly string[])
      : undefined,
  ),
});

function isJournalLine(value: unknown): value is string {
  if (typeof value !== "string" || value.includes("\n")) return false;
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

export type ClosedAgentRecord = ReadBy<typeof closedAgent>;

const closedWorktree = record({
  /** The repository's main worktree, where git is run to make it again. */
  repository: absolutePath,
  branch: said,
});

export type ClosedWorktreeRecord = ReadBy<typeof closedWorktree>;

const closedPage = tagged("kind", {
  /** Its folder, or the container's shell. */
  terminal: {
    cwd: optional(absolutePath),
    container: lenient<true>((value) => (value === true ? true : undefined)),
  },
  /** Absent: the file tree. */
  editor: { path: optional(absolutePath) },
  /** `trail`: its Back and Forward, if it had any. */
  browser: { url: said, trail: lenient(readTrail) },
  /** The extension whose page it is, by its repository. */
  extension: { extension: said as Read<ExtensionKey> },
});

export type ClosedPageRecord = ReadBy<typeof closedPage>;

export type ClosedWebPage = Extract<ClosedPageRecord, { kind: "browser" }>;

const closedEntry = tagged("kind", {
  workspace: {
    /** In ms since the epoch. */
    closed_at: number,
    place,
    /** The ones running in it when it closed, in sidebar order. */
    agents: entriesOf(
      closedAgent,
      called("閉じたエージェント", "display_name"),
    ),
    /**
     * The worktree its close deleted, to be made again at `place.path`. Absent:
     * its folder was left where it was.
     */
    worktree: optional(closedWorktree),
  },
  agent: {
    closed_at: number,
    /** Its Workspace's. */
    place,
    agent: closedAgent,
    /** As `AgentSpot`. Absent: not known, and it comes back last. */
    row: lenient(index),
    tab: lenient(index),
  },
  page: {
    closed_at: number,
    /** Its Workspace's. */
    place,
    page: closedPage,
    /** What its tab called it. */
    label: text,
    /** Where its tab was, or the place after the tab it was a pane of. */
    tab: lenient(index),
  },
});

export type ClosedEntryRecord = ReadBy<typeof closedEntry>;

/**
 * Whether a Workspace's close is remembered, and with which worktree: every way
 * of closing one ends in one close with one of these dispositions. `repository`
 * is read before the close, while git still knows the worktree. One on no
 * branch is not remembered: nothing could make it again.
 */
export function closeRemembers(
  disposition: WorktreeDisposition,
  repository: Pick<WorkspaceRepository, "mainWorktree" | "branch"> | undefined,
):
  | { readonly remember: false }
  | { readonly remember: true; readonly worktree?: ClosedWorktreeRecord } {
  if (disposition === "keep") return { remember: true };
  const mainWorktree = repository?.mainWorktree;
  const branch = repository?.branch;
  if (mainWorktree === undefined || branch === undefined || branch === "") {
    return { remember: false };
  }
  return { remember: true, worktree: { repository: mainWorktree, branch } };
}

/** The place as its row in the Sidebar says it: `home` is its machine's. */
export function closedPlaceLabel(
  place: RequestedLocation,
  home: string | undefined,
): string {
  return locationLabel({ ...place, path: abbreviateHome(place.path, home) });
}

/**
 * A Workspace closed again replaces the older entry for its folder: two would
 * reopen it once and focus it the second time. Agents are not merged: two
 * closed from one folder are two conversations.
 */
export function rememberClosed(
  stack: readonly ClosedEntryRecord[],
  entry: ClosedEntryRecord,
  limit: number = RECENTLY_CLOSED_LIMIT,
): ClosedEntryRecord[] {
  const key = locationKey(entry.place);
  const rest =
    entry.kind === "workspace"
      ? stack.filter(
          (each) =>
            each.kind !== "workspace" || locationKey(each.place) !== key,
        )
      : stack;
  return [entry, ...rest].slice(0, limit);
}

export function withoutEntry(
  stack: readonly ClosedEntryRecord[],
  index: number,
): ClosedEntryRecord[] {
  return stack.filter((_each, at) => at !== index);
}

export function restoreEntry(
  stack: readonly ClosedEntryRecord[],
  index: number,
  entry: ClosedEntryRecord,
  limit: number = RECENTLY_CLOSED_LIMIT,
): ClosedEntryRecord[] {
  const at = clamp(index, 0, stack.length);
  return [...stack.slice(0, at), entry, ...stack.slice(at)].slice(0, limit);
}

/** Newest last, so the first is on top once each is remembered. */
export function agentEntriesOf(
  entry: Extract<ClosedEntryRecord, { kind: "workspace" }>,
): Extract<ClosedEntryRecord, { kind: "agent" }>[] {
  return entry.agents.map((agent) => ({
    kind: "agent",
    closed_at: entry.closed_at,
    place: entry.place,
    agent,
  }));
}

export const closedSession = (agent: ClosedAgentRecord) =>
  resumableSession({
    name: agent.display_name,
    session: agent.session,
    kind: agent.profile_kind,
  });

/**
 * What is in the way of the closed Agent `name`, told with its name: of a
 * Workspace's, one says whose it is.
 */
export function closedObstacleSaid(
  name: string,
  obstacle: ResumeObstacle,
): string {
  const said = obstacleSaid(obstacle);
  return "agent" in obstacle ? said : `「${name}」: ${said}`;
}

/** `home` is its machine's. */
export function closedEntryLabel(
  entry: ClosedEntryRecord,
  home: string | undefined,
): string {
  switch (entry.kind) {
    case "workspace":
      return `ワークスペース ${closedPlaceLabel(entry.place, home)}`;
    case "agent":
      return `${entry.agent.display_name} のエージェント「${closedPlaceLabel(entry.place, home)}」`;
    case "page":
      return entry.page.kind === "terminal"
        ? `新しいターミナル「${entry.page.cwd === undefined ? entry.label : closedPlaceLabel({ ...entry.place, path: entry.page.cwd }, home)}」`
        : entry.page.kind === "extension"
          ? entry.label
          : `${PAGE_KIND[entry.page.kind].word}「${entry.label}」`;
  }
}

/** The picker's second line. */
export function closedEntryDetail(
  entry: ClosedEntryRecord,
  now: number,
  home: string | undefined,
): string {
  const ago = agoWords(now - entry.closed_at);
  if (entry.kind === "page") {
    return `${closedPlaceLabel(entry.place, home)} · ${closedWhen(ago)}`;
  }
  if (entry.kind === "agent") {
    return closedWhen(ago);
  }
  const count = entry.agents.length;
  const agents =
    count === 0
      ? "エージェントなし"
      : count === 1
        ? "エージェント 1 件"
        : `エージェント ${count} 件`;
  const branch =
    entry.worktree === undefined
      ? ""
      : ` · ${entry.worktree.branch} のワークツリー`;
  return `${agents}${branch} · ${closedWhen(ago)}`;
}

export const recentlyClosed = notesOf(
  closedEntry,
  RECENTLY_CLOSED_LIMIT,
  RECENTLY_CLOSED_LABEL,
);

export interface ClosedAgentFound {
  /** An Agent's own entry, or the Workspace's it was closed with. */
  readonly entry: ClosedEntryRecord;
  readonly agent: ClosedAgentRecord;
}

function closedAgents(
  stack: readonly ClosedEntryRecord[],
): readonly ClosedAgentFound[] {
  return stack.flatMap((entry) =>
    (entry.kind === "agent"
      ? [entry.agent]
      : entry.kind === "workspace"
        ? entry.agents
        : []
    ).map((agent) => ({ entry, agent })),
  );
}

/**
 * What the Agent closed last on this session of `cli` left for the one that
 * goes on with it.
 */
export function carriedInto(
  stack: readonly ClosedEntryRecord[],
  { cli, session }: CliSession,
): readonly string[] {
  return (
    closedAgents(stack).find(
      ({ agent }) => agent.profile_kind === cli && agent.session === session,
    )?.agent.carries ?? []
  );
}

/**
 * The closed Agent a `devhub:agent/` link names, by its id or a prefix as for
 * an open one (`onlyNamed`). Newest first, so an id closed twice is the latest
 * close.
 */
export function closedAgentNamed(
  stack: readonly ClosedEntryRecord[],
  name: string,
): ClosedAgentFound | undefined {
  return onlyNamed(closedAgents(stack), name, ({ agent }) => agent.agent_id);
}

const aliasId = checked(text, isAliasId, "an Agent's id");

/**
 * A closed Agent brought back: the id it had, and the id it has now. An id
 * names an Agent's terminal, its journal and its files, which went with it, so
 * the one reopened has another.
 */
const agentAlias = record({ from: aliasId, to: aliasId });

export type AgentAliasRecord = ReadBy<typeof agentAlias>;

export const AGENT_ALIAS_LIMIT = 200;

/**
 * An alias that led to `from` now leads to `to` too, so an Agent closed and
 * reopened twice is still one hop from every id it had.
 */
export function rememberAlias(
  aliases: readonly AgentAliasRecord[],
  from: AgentId,
  to: AgentId,
  limit: number = AGENT_ALIAS_LIMIT,
): AgentAliasRecord[] {
  if (from === to) return [...aliases];
  return [
    { from, to },
    ...aliases
      .filter((alias) => alias.from !== from)
      .map((alias) => (alias.to === from ? { from: alias.from, to } : alias)),
  ].slice(0, limit);
}

export function aliasedAgent(
  aliases: readonly AgentAliasRecord[],
  name: string,
): AgentId | undefined {
  return onlyNamed(aliases, name, (alias) => alias.from)?.to;
}

export const agentAliases = notesOf(
  agentAlias,
  AGENT_ALIAS_LIMIT,
  "再開したエージェントの以前の ID",
);

/** What a `devhub:agent` link naming no open Agent does. */
export type ClosedAgentLink =
  /**
   * `entry` is its own, or its Workspace's. An open Agent may run `session`
   * already: whoever reopens looks first.
   */
  | (ClosedAgentFound & {
      readonly kind: "reopen";
      readonly session: SessionId;
    })
  /** Closed and cannot come back, or never known: said, in Japanese. */
  | { readonly kind: "gone"; readonly reason: string };

/**
 * `names`: what the link calls the Agent and the ids it had since, oldest
 * first.
 */
export function closedAgentLink(
  names: readonly string[],
  stack: readonly ClosedEntryRecord[],
): ClosedAgentLink {
  const closed = [...names]
    .reverse()
    .flatMap((name) => closedAgentNamed(stack, name) ?? [])[0];
  if (closed === undefined)
    return {
      kind: "gone",
      reason: `このエージェントは開いておらず、${RECENTLY_CLOSED_LABEL}にもありません。`,
    };
  const resumable = closedSession(closed.agent);
  if (resumable.kind === "refused")
    return {
      kind: "gone",
      reason: `「${closed.agent.display_name}」は閉じられています。${obstacleSaid(resumable.refusal)}`,
    };
  return {
    kind: "reopen",
    entry: closed.entry,
    agent: closed.agent,
    session: resumable.value.sessionId,
  };
}

function closedWhen(ago: string): string {
  return ago === JUST_NOW ? `${JUST_NOW}閉じた` : `${ago}に閉じた`;
}
