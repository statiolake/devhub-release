/**
 * What was closed lately, so that `Cmd+Q Shift+T` can open it again — the
 * browser's Reopen Closed Tab, for Workspaces, Agents and the pages of their
 * tabs (a file, a terminal, a web page).
 *
 * A stack, newest first and bounded (`RECENTLY_CLOSED_LIMIT`): each reopen
 * takes the newest entry, so pressing the chord again goes further back. It is
 * kept in `state.json` (`recently_closed`) beside the rest of DevHub's state,
 * so a restart does not forget it; a file written before it existed has no
 * such key and loads as the empty stack. No version bump, for the reason
 * `sidebar.collapsed` had none: an older DevHub drops the key on its next save
 * and loses only the history, never work.
 *
 * # What an entry remembers
 *
 * Exactly what opening the thing again *the same way* needs, and nothing that
 * would only be stale by then:
 *
 * - **A Workspace**: its place — the machine (`local`, or `ssh` and the host)
 *   and the canonical path — and the dev container its editor was attached
 *   to, if it was. Scratch never closes, so it is never here; yesterday's
 *   daily folder is an ordinary local folder. And the Agents that were
 *   running in it when it closed, each as an Agent entry would remember it.
 * - **An Agent**: the place of its Workspace (by place, not id — a Workspace
 *   closed and opened again is a new id for the same folder), the profile it
 *   was started from, its name and whether a person gave that name
 *   (`Agent.named`), where it was among its Workspace's rows and tabs, and
 *   the session id its CLI named — Claude's session, Codex's thread —
 *   which is what makes it something that can come back at all. And what of
 *   DevHub's own was in its journal and goes on with the session: its loop
 *   and its goal, both stopped, so that nothing is sent till somebody asks.
 *
 * - **A page the person closed** (`ClosedPageRecord`): its Workspace's place,
 *   what the tab called it, where the tab was, and what its kind needs to open
 *   it again: a file's path (the Editor's buffer keeps the cursor), a web
 *   page's address, the folder a terminal was in. Only the person's own close
 *   is remembered, never an Agent's or a program's end; and nothing of a
 *   secret browser tab is.
 *
 * # The decisions
 *
 * **A terminal comes back as a new shell in its folder.** Its program ended
 * with the close, so its row says 「新しいターミナル」, never that the old one is
 * kept.
 *
 * **An Agent comes back only as the session it was.** Reopening is resuming,
 * the way Restart Session resumes: an Agent with no
 * session id (its CLI had not said anything yet, or is a kind DevHub cannot
 * resume), or whose session is gone, is not started afresh under its old name
 * — that would be a new conversation pretending to be the closed one. The
 * reopen says why in a notice and drops the entry, so the next press goes
 * further back; `Cmd+Q c` starts a new Agent for whoever wants one.
 *
 * **A Workspace brings its Agents back.** Closing a Workspace closes its
 * Agents with it, and reopening it is undoing that close — so every Agent that
 * can be resumed is started again in it, resuming its session, with its name.
 * The ones that cannot are named in the notice and left behind.
 *
 * **A Workspace that is already open is focused, not opened twice.** Its
 * Agents are then not started again in it — somebody already opened it by hand
 * and may have resumed them already — but they are put back on the stack, so
 * the next press brings back each one deliberately.
 *
 * **A worktree its close deleted comes back as its branch.** Closing a
 * worktree deletes its folder (`closeWorkspaceOrWorktree`) but never its
 * branch, and the branch is the work: the entry remembers the repository and
 * the branch, and reopening makes the worktree again at the same path — where
 * the CLIs look for the Agents' sessions — the way the Workspace picker's
 * branch row and a resumed session of a gone worktree do (`sessionWorktree`).
 * Remembering only folders that survived their close made `Cmd+Q Shift+T`
 * do nothing after closing any worktree, which since the picker's branch rows
 * is most Workspaces. A detached worktree (no branch) has nothing to make
 * again and is not remembered (`closeRemembers`). A folder that is gone by the
 * time it is reopened (deleted by hand, a disk not mounted) and has no branch
 * to make it again from is said in a notice and the entry dropped.
 *
 * **A failure that may pass leaves the entry where it was.** A host that does
 * not answer, a launch that failed: the entry is put back, so pressing again
 * tries again rather than skipping something that was never reopened.
 *
 * The record shapes are the state file's own (snake_case, `kind`-tagged), and
 * the stack is kept as records: it is main's, like `session_machines`, never
 * the model's, because nothing on screen is drawn from it but its picker.
 */

import type { SessionId } from "./ids.js";
import { abbreviateHome, locationKey, locationLabel } from "./location.js";
import { AGENT_PROFILE_KINDS, isFollowedKind } from "./agentProfile.js";
import { readTrail } from "./browserTrail.js";
import { agoWords } from "./clockTime.js";
import type { WorktreeDisposition } from "./intents.js";
import { pageKindWords } from "./pageKinds.js";
import { cliSession } from "./sessionNames.js";
import {
  absolutePath,
  storedAgentName,
  checked,
  lenient,
  listOf,
  memberOf,
  notesOf,
  number,
  optional,
  record,
  tagged,
  text,
  type ReadBy,
} from "./stateReading.js";

/** How many closed things are remembered. The oldest is forgotten first. */
export const RECENTLY_CLOSED_LIMIT = 50;

/** What an Agent's id may spell, as `devhub:agent/` reads one. */
const AGENT_ID = /^[A-Za-z0-9-]{4,64}$/u;

/** A path, a branch or a host: never the empty one. */
const said = checked(text, (one) => one !== "", "not empty");

/** Where a closed Workspace was. */
const place = tagged("kind", {
  local: { path: absolutePath },
  ssh: { host: said, path: absolutePath },
});

export type ClosedPlaceRecord = ReadBy<typeof place>;

/** A closed Agent, as reopening it needs it. */
const index = (value: unknown): number | undefined =>
  Number.isSafeInteger(value) && (value as number) >= 0
    ? (value as number)
    : undefined;

const closedAgent = record({
  profile_id: text,
  profile_kind: memberOf(AGENT_PROFILE_KINDS),
  display_name: storedAgentName,
  /** The name is a person's word, not DevHub's label. See `Agent.named`. */
  named: lenient<boolean>((value) => (value === true ? true : undefined)),
  /** Claude's session id, Codex's thread id. Absent: nothing to resume. */
  session: optional(cliSession),
  /**
   * The id it had, which a `devhub:agent/<id>` link names it by
   * (`model/devhubLink.ts`): a link to it, opened once it is closed, reopens
   * it (`closedAgentNamed`). Absent in an entry written before links could,
   * and where it does not read: that is only a link that cannot find it.
   */
  agent_id: lenient((value) =>
    typeof value === "string" && AGENT_ID.test(value) ? value : undefined,
  ),
  /**
   * Its loop and DevHub's goal, stopped, as the journal of the Agent that
   * goes on with its session takes them (`ConversationFacts.carries`).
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

/** A deleted worktree, as making it again needs it. */
const closedWorktree = record({
  /** The repository's main worktree, where git is run to make it again. */
  repository: absolutePath,
  branch: said,
});

export type ClosedWorktreeRecord = ReadBy<typeof closedWorktree>;

/** A closed page, as its kind opens it again (`PageKindPort.closed`). */
const closedPage = tagged("of", {
  /** Where it was: a folder, or the container's shell. */
  terminal: {
    cwd: optional(absolutePath),
    container: lenient<true>((value) => (value === true ? true : undefined)),
  },
  /** The file; absent: the file tree. */
  editor: { path: optional(absolutePath) },
  /** Where it was, and its Back and Forward if it had any. */
  browser: { url: said, trail: lenient(readTrail) },
  /** The extension whose page it is, by its repository. */
  page: { page: said },
});

export type ClosedPageRecord = ReadBy<typeof closedPage>;

/** A closed web page. */
export type ClosedWebPage = Extract<ClosedPageRecord, { of: "browser" }>;

const closedEntry = tagged("kind", {
  workspace: {
    /** When it was closed, in ms since the epoch. */
    closed_at: number,
    place,
    /** The Agents that were running in it when it closed, in sidebar order. */
    agents: listOf(closedAgent),
    /**
     * The worktree its close deleted, to be made again at `place.path`:
     * the repository's main worktree and the branch it had checked out.
     * Absent: its folder was left where it was.
     */
    worktree: optional(closedWorktree),
  },
  agent: {
    closed_at: number,
    /** Its Workspace's place. */
    place,
    agent: closedAgent,
    /**
     * Where it was among its Workspace's rows and tabs, from 0
     * (`AgentSpot`). Absent: not known, and it comes back last.
     */
    row: lenient(index),
    tab: lenient(index),
  },
  page: {
    closed_at: number,
    /** Its Workspace's place. */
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
 * Whether a Workspace's close is remembered, and with which worktree.
 *
 * Every way of closing a Workspace — the Sidebar row's button, its menu, the
 * File menu, `Cmd+Q W`, Vim's `:qa`, the terminal view's shell exiting, the
 * confirmation sheet's Close — ends in one close with one of these
 * dispositions, so this is the one place it is decided. A folder left where
 * it was is remembered as itself; a worktree the close deletes is remembered
 * as its branch, read before the close (`repository`), and only a worktree
 * on no branch is not remembered at all.
 */
export function closeRemembers(
  disposition: WorktreeDisposition,
  repository:
    | { readonly mainWorktree?: string; readonly branch?: string }
    | undefined,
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

/**
 * The place for a person, as its row in the Sidebar says it: from `home`,
 * its machine's, and `host:path` when it is not this machine.
 */
export function closedPlaceLabel(
  place: ClosedPlaceRecord,
  home: string | undefined,
): string {
  return locationLabel({ ...place, path: abbreviateHome(place.path, home) });
}

/**
 * Remember one more closed thing, newest first.
 *
 * A Workspace closed again replaces the older entry for the same folder: two
 * entries for one folder would reopen it once and focus it the second time.
 * Agents are not merged — two Agents closed from one folder are two
 * conversations.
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

/** The stack without the entry at `index`. */
export function withoutEntry(
  stack: readonly ClosedEntryRecord[],
  index: number,
): ClosedEntryRecord[] {
  return stack.filter((_each, at) => at !== index);
}

/** The stack with `entry` put back at `index` (clamped), still bounded. */
export function restoreEntry(
  stack: readonly ClosedEntryRecord[],
  index: number,
  entry: ClosedEntryRecord,
  limit: number = RECENTLY_CLOSED_LIMIT,
): ClosedEntryRecord[] {
  const at = Math.max(0, Math.min(index, stack.length));
  return [...stack.slice(0, at), entry, ...stack.slice(at)].slice(0, limit);
}

/** A Workspace's Agents, each as an entry of its own — newest last, so the first is on top. */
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

/**
 * The session an Agent comes back as, or why it cannot come back.
 *
 * Only Claude, Codex and OpenCode keep sessions DevHub can resume; an Agent of another
 * CLI, or one whose CLI had not named its session yet, has none.
 */
export function resumableSession(
  agent: ClosedAgentRecord,
): { kind: "session"; session: SessionId } | { kind: "none"; reason: string } {
  if (!isFollowedKind(agent.profile_kind)) {
    return {
      kind: "none",
      reason: `「${agent.display_name}」は ${agent.profile_kind} の CLI で動いており、再開できるセッションが残りません。`,
    };
  }
  if (agent.session === undefined) {
    return {
      kind: "none",
      reason: `「${agent.display_name}」は閉じた時点でセッションを始めていなかったため、再開できるセッションがありません。`,
    };
  }
  return { kind: "session", session: agent.session };
}

/** One entry, said for a person: what the picker and the notices call it. `home` is its machine's. */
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
      return entry.page.of === "terminal"
        ? `新しいターミナル「${entry.page.cwd === undefined ? entry.label : closedPlaceLabel({ ...entry.place, path: entry.page.cwd }, home)}」`
        : entry.page.of === "page"
          ? entry.label
          : `${pageKindWords(entry.page.of)}「${entry.label}」`;
  }
}

/** The picker's second line: what came with it or where it was, and when it closed. */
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

/**
 * The state file's `recently_closed`. An absent key is the empty stack, which
 * is what every older file means.
 */
export const recentlyClosed = notesOf(
  closedEntry,
  RECENTLY_CLOSED_LIMIT,
  "最近閉じたもの",
);

// --- links to a closed Agent -------------------------------------------------

/** A closed Agent a link names, and the entry it is in. */
export interface ClosedAgentFound {
  /** An Agent's own entry, or the Workspace's it was closed with. */
  readonly entry: ClosedEntryRecord;
  readonly agent: ClosedAgentRecord;
}

/** Every Agent on the stack, its own entries and those closed with a Workspace, newest first. */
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

/** What the Agent closed last on this session of `cli` left for the one that goes on with it. */
export function carriedInto(
  stack: readonly ClosedEntryRecord[],
  cli: string,
  session: SessionId,
): readonly string[] {
  return (
    closedAgents(stack).find(
      ({ agent }) => agent.profile_kind === cli && agent.session === session,
    )?.agent.carries ?? []
  );
}

/**
 * The closed Agent `name` names — its id, or a unique prefix of 4+
 * characters, the rule `devhub:agent/` has for an open one — among every
 * Agent on the stack, its own entries and those closed with a Workspace.
 * Newest first, so an id closed twice is the latest close.
 */
export function closedAgentNamed(
  stack: readonly ClosedEntryRecord[],
  name: string,
): ClosedAgentFound | undefined {
  const lower = name.toLowerCase();
  const all = closedAgents(stack)
    .filter(({ agent }) => agent.agent_id !== undefined)
    .map((one) => ({ ...one, id: one.agent.agent_id!.toLowerCase() }));
  const exact = all.find((one) => one.id === lower);
  if (exact !== undefined) return { entry: exact.entry, agent: exact.agent };
  if (lower.length < 4) return undefined;
  const ids = new Set(
    all.filter((one) => one.id.startsWith(lower)).map((one) => one.id),
  );
  if (ids.size !== 1) return undefined;
  const one = all.find((each) => ids.has(each.id))!;
  return { entry: one.entry, agent: one.agent };
}

const aliasId = checked(text, (id) => AGENT_ID.test(id), "an Agent's id");

/**
 * A closed Agent brought back: the id it had, and the id it has now.
 *
 * Reopening starts a new Agent on the closed one's session, under a new id
 * (an id names an Agent's terminal, its journal and its files, which went
 * with it). A `devhub:agent` link written before the close names the old
 * one, so the pair is kept in `state.json` (`agent_aliases`) and the link
 * goes on leading to the Agent that took its place (`aliasedAgent`).
 */
const agentAlias = record({ from: aliasId, to: aliasId });

export type AgentAliasRecord = ReadBy<typeof agentAlias>;

/** How many reopened Agents' old ids are remembered. The oldest goes first. */
export const AGENT_ALIAS_LIMIT = 200;

/**
 * `aliases` with `from` → `to` first, bounded. An alias that led to `from`
 * now leads to `to` too, so an Agent closed and reopened twice is still one
 * hop from every id it had.
 */
export function rememberAlias(
  aliases: readonly AgentAliasRecord[],
  from: string,
  to: string,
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

/** The id that took the place of the one `name` names (its id or a 4+ prefix). */
export function aliasedAgent(
  aliases: readonly AgentAliasRecord[],
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  const exact = aliases.find((alias) => alias.from.toLowerCase() === lower);
  if (exact !== undefined) return exact.to;
  if (lower.length < 4) return undefined;
  const prefixed = aliases.filter((alias) =>
    alias.from.toLowerCase().startsWith(lower),
  );
  return prefixed.length === 1 ? prefixed[0]!.to : undefined;
}

/** The state file's `agent_aliases`. */
export const agentAliases = notesOf(
  agentAlias,
  AGENT_ALIAS_LIMIT,
  "再開したエージェントの以前の ID",
);

/** What a `devhub:agent` link naming no open Agent does. */
export type ClosedAgentLink =
  /** It came back under another id, which is open: select that one. */
  | { readonly kind: "successor"; readonly agentId: string }
  /**
   * It is closed and its session can be resumed: reopen `entry` (its own,
   * or its Workspace's), unless an open Agent already runs `session`.
   */
  | {
      readonly kind: "reopen";
      readonly entry: ClosedEntryRecord;
      readonly agent: ClosedAgentRecord;
      readonly session: SessionId;
    }
  /** Closed and cannot come back, or never known: said, in Japanese. */
  | { readonly kind: "gone"; readonly reason: string };

/**
 * The one decision for a link to an Agent that is not open: an Agent
 * reopened since the link was written is followed to its new id; one on
 * Recently Closed that can be resumed is reopened, directly — that is what
 * the link asks for, and closing it again undoes it; one that cannot is
 * said to be gone, with why.
 */
export function closedAgentLink(
  name: string,
  state: {
    readonly aliases: readonly AgentAliasRecord[];
    readonly stack: readonly ClosedEntryRecord[];
    /** Whether an Agent with this id is open now. */
    readonly isOpen: (agentId: string) => boolean;
  },
): ClosedAgentLink {
  const successor = aliasedAgent(state.aliases, name);
  if (successor !== undefined && state.isOpen(successor))
    return { kind: "successor", agentId: successor };
  const closed =
    (successor === undefined
      ? undefined
      : closedAgentNamed(state.stack, successor)) ??
    closedAgentNamed(state.stack, name);
  if (closed === undefined)
    return {
      kind: "gone",
      reason: "このエージェントは開いておらず、最近閉じたものにもありません。",
    };
  const resumable = resumableSession(closed.agent);
  if (resumable.kind === "none")
    return {
      kind: "gone",
      reason: `「${closed.agent.display_name}」は閉じられていて、再開できるセッションがありません。${resumable.reason}`,
    };
  return {
    kind: "reopen",
    entry: closed.entry,
    agent: closed.agent,
    session: resumable.session,
  };
}

/** `5 分前に閉じた`, and `たった今閉じた` without the particle. */
function closedWhen(ago: string): string {
  return ago === "たった今" ? "たった今閉じた" : `${ago}に閉じた`;
}
