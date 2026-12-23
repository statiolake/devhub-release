import { itemGlyph } from "../itemGlyph";
import { worktreeOf } from "../../../model/worktrees";
import type { NeedsActionKind } from "../../../model/condition";
import {
  type Checks,
  type Conversations,
  gitHubItemUrl,
  ITEM_STATE_WORDS,
  type KnownItem,
  repositoryElsewhere,
  CHECK_WORDS,
} from "../../../model/github";
import type {
  CloseWire,
  AgentWire,
  WorkspaceLocationWire,
  WorkspaceWire,
} from "../../../ipc/appShell";
import type {
  AgentOrchestrationWire,
  TaskWire,
} from "../../../ipc/orchestratorBoard";
import type { TooltipFactLine, TooltipLine } from "../../tooltip/lines";
import type { WorkspaceRepositoryWire } from "../../../ipc/repositoryStatus";
import type { GlyphName } from "./icons";
import {
  PROJECT_SCOPE_HINT,
  projectsTooltip,
} from "../../../model/projectStatus";
import { clockTime } from "../../../model/clockTime";
import { type AgentStatus, agentStatusWord } from "../../../model/agentStatus";
import { abbreviateHome } from "../../../model/location";
import {
  silenceLine,
  type SilentWorkspace,
} from "../../../model/machineSilence";
import {
  NOT_OPENED_NOTE,
  openingNote,
} from "../../../model/workspaceOpeningWords";
import {
  QUEUED_WORDS,
  taskStateDisplayWords,
  type TaskStateKind,
} from "../../../model/taskState";
import { isGitHubPage } from "../../githubPage";
import { LOOP_SENTENCE } from "../../../model/agentLoop";
import {
  ASLEEP_SENTENCE,
  ASLEEP_WORD,
  CUT_SENTENCE,
  CUT_WORD,
  CLOSING_WORD,
} from "../../../model/stoppedAgent";
import {
  TROUBLE_STOPPED_WORD,
  troubleStopped,
  unreadShows,
} from "../StatusMark";
import { agentFailureLabel } from "../../../model/agentFailureWords";
import { launchNote } from "../../../model/agentLaunchWords";
import {
  closeDiagnosticLabel,
  closeFailureLabel,
} from "../../../model/closeFailureWords";
import { isHomePath } from "../../../model/homePath";

/**
 * The mark an Agent's row wears for its task's state: the hourglass for one
 * held (stopped, and fine), the △ for one nobody moves (放置); none for the
 * rest.
 */
export function taskGlyph(state: TaskStateKind): GlyphName | undefined {
  switch (state) {
    case "waiting":
    case "unread":
      return "orchestratorWaiting";
    case "neglected":
      return "orchestratorNeedsAction";
    default:
      return undefined;
  }
}

/** What needs action (`NeedsActionWire.kind`), in a person's words. */
const NEEDS_ACTION_WORDS: Readonly<Record<NeedsActionKind, string>> = {
  agent_untasked: "どのタスクにも紐づいていない",
  gate_check: "確認が必要",
};

/**
 * What a row knows, as a list of facts — for everyone who is not reading the
 * row itself.
 *
 * There are two such readers and they want the same facts in different forms. A
 * screen reader is given the row's accessible name and needs the words: it
 * cannot see a mark, so *branch* has to be said. The pointer is given the
 * tooltip and needs the opposite: it can see the mark, it is looking at a list
 * of workspaces, and a tooltip that read "widget workspace, path
 * /projects/widget, branch main" spent three quarters of its ink on label words
 * naming the categories of facts a person had already recognised.
 *
 * So there is one list of facts and two renderings of it. `rowSpoken` turns the
 * list into the sentence a reader hears — `spoken` where a fact has words of
 * its own, the fact itself where the fact *is* the words. `tooltipLines` turns
 * the same list into the lines the tooltip page draws, each behind the same
 * mark the row would have drawn. Neither is composed twice, which is how a row
 * used to end up naming its Issue to one reader and not the other with nobody
 * able to tell.
 *
 * The composition rule is the row's own facts, in the order a person asks for
 * them: what it is, where it is, what it is a checkout of, what it is on, what
 * it is for, how it is going out, and which machine it is all happening on.
 */
export interface RowFact extends TooltipFactLine {
  /**
   * What a reader is told instead of `text`, where the mark carries what the
   * words would have been. Absent when the fact already says itself.
   */
  readonly spoken?: string;
}

/** A URL as a tooltip link, when it is a GitHub page; nothing otherwise. */
function gitHubHref(url: string): { readonly href?: string } {
  return isGitHubPage(url) ? { href: url } : {};
}

function said(facts: readonly (RowFact | undefined)[]): RowFact[] {
  return facts.filter((fact): fact is RowFact => fact !== undefined);
}

/** The sentence a screen reader is given: one fact per line, in words. */
export function rowSpoken(facts: readonly RowFact[]): string {
  return facts.map((fact) => fact.spoken ?? fact.text).join("\n");
}

/** The same facts, as the tooltip page draws them. */
export function tooltipLines(facts: readonly RowFact[]): TooltipLine[] {
  return facts.map((fact) => ({
    ...(fact.icon === undefined ? {} : { icon: fact.icon }),
    text: fact.text,
    ...(fact.style === undefined ? {} : { style: fact.style }),
    ...(fact.tone === undefined ? {} : { tone: fact.tone }),
    ...(fact.href === undefined ? {} : { href: fact.href }),
    ...(fact.qualifier === undefined ? {} : { qualifier: fact.qualifier }),
    ...(fact.copy === undefined ? {} : { copy: fact.copy }),
    ...(fact.qualifierCopy === undefined
      ? {}
      : { qualifierCopy: fact.qualifierCopy }),
    ...(fact.qualifierCopyAfter === undefined
      ? {}
      : { qualifierCopyAfter: fact.qualifierCopyAfter }),
  }));
}

/**
 * Which silhouette a Workspace wears: a folder, or a folder somewhere else.
 *
 * Two, where there were four. A repository and a worktree of one used to have
 * marks of their own, and the column paid for it twice: three silhouettes that
 * have to be told apart at thirteen pixels are three silhouettes a person has
 * to *learn*, and what they bought was a distinction — this checkout is a
 * worktree — that changes nothing about what the row is or what you can do to
 * it. Every Workspace is a folder you have open. Which kind of checkout it is
 * is in the row's facts, where it is a word rather than a shape — a line in
 * the row's tooltip behind the `worktree` and `repository` marks, which are
 * drawn there and nowhere on the row.
 *
 * The one distinction that survives is *where*: a folder on another machine is
 * a different thing to open, a different thing to close and a different place
 * for an Agent to run, and it is the fact a person needs before any other. It
 * is also the only one this column can carry, being the only mark the rail
 * keeps.
 */
export function workspaceGlyphName(location: WorkspaceLocationWire): GlyphName {
  switch (location.kind) {
    case "local":
      return "folder";
    case "ssh":
      return "remote";
  }
}

/**
 * How a Workspace row introduces itself: its mark, and whether it can be
 * closed or moved.
 *
 * Scratch is today's daily folder, an ordinary Workspace (`scratchWorkspaceId`),
 * and this is the one place the page tells it apart. Its name is already
 * "Scratch" on the wire (main names it once); what the page adds is the
 * terminal in place of its folder's mark, and that it is neither closed nor
 * dragged — main refuses both, and a control main refuses is not drawn.
 * Everything else about it — its path, its branch, its Agents — is a Workspace
 * row's. Yesterday's folder is not Scratch any more and is any other row.
 */
export interface RowIdentity {
  readonly glyph: GlyphName;
  /** Scratch: always first, never closed, never dragged. */
  readonly fixed: boolean;
}

/**
 * One object per identity, so a memoised row given the same identity on
 * the next snapshot is given the same object (`WorkspaceRow.tsx`'s `memo`).
 */
const IDENTITIES = new Map<string, RowIdentity>();

function identity(glyph: GlyphName, fixed: boolean): RowIdentity {
  const key = `${glyph}${fixed ? "!" : ""}`;
  let one = IDENTITIES.get(key);
  if (one === undefined) {
    one = { glyph, fixed };
    IDENTITIES.set(key, one);
  }
  return one;
}

/** The Orchestrator's helper Agents: its glyph, fixed where they are. */
export const ORCHESTRATOR_IDENTITY = identity("orchestrator", true);

export function rowIdentity(
  workspace: WorkspaceWire,
  scratchWorkspaceId: string,
): RowIdentity {
  return workspace.id === scratchWorkspaceId
    ? identity("terminal", true)
    : identity(workspaceGlyphName(workspace.location), false);
}

/** The Issue, as the row draws it: which one, and what it is called. */
export function issueMark(issue: KnownItem): string {
  return `#${String(issue.number)} ${issue.title}`;
}

/** The Issue, in full, for a reader who cannot see the mark beside it. */
export function issueLabel(issue: KnownItem): string {
  return `Issue #${String(issue.number)}、${ITEM_STATE_WORDS[issue.state]}: ${issue.title}`;
}

/**
 * The Issue's Projects line for a tooltip: boards and lanes, or the one hint
 * that the token cannot read them. Undefined when there is nothing to say.
 */
export function issueProjectLine(issue: KnownItem): string | undefined {
  if (issue.boards.length > 0) return projectsTooltip(issue.boards);
  return issue.boardsUnread === "unreadable" ? PROJECT_SCOPE_HINT : undefined;
}

/** The pull request, as the row draws it. */
export function pullRequestMark(pullRequest: KnownItem): string {
  return `#${String(pullRequest.number)} ${pullRequest.title}`;
}

/** The pull request, in full. */
export function pullRequestLabel(pullRequest: KnownItem): string {
  return `プルリクエスト #${String(pullRequest.number)}、${ITEM_STATE_WORDS[pullRequest.state]}: ${pullRequest.title}`;
}

/**
 * A pull request's unresolved review conversations, in words — or nothing,
 * when there are none and none went uncounted.
 *
 * A count read from only the first page of threads says so, rather than being
 * drawn as the whole of it: "2 unresolved conversations" about a pull request
 * with two hundred threads, most of them never looked at, would be a number
 * that is merely what fitted.
 */
export function unresolvedConversationsText(
  conversations: Conversations,
): string | undefined {
  const { unresolved, uncounted } = conversations;
  if (unresolved === 0 && uncounted === 0) return undefined;
  const counted = `未解決の会話 ${String(unresolved)} 件`;
  return uncounted === 0
    ? counted
    : `${counted}、ほか未集計 ${String(uncounted)} 件`;
}

/**
 * Whether the pull request mark carries the badge that says somebody is still
 * waiting on an answer in it: at least one conversation known to be unresolved.
 * One that went uncounted is not known to be, so it is said in words and not
 * drawn.
 */
export function hasUnresolvedConversations(pullRequest: KnownItem): boolean {
  return (pullRequest.pull?.conversations.unresolved ?? 0) > 0;
}

/** The mark each CI verdict is drawn with, in a tooltip line and as a badge. */
const CHECKS_GLYPH: Record<Checks["state"], GlyphName> = {
  passing: "checksPassing",
  failing: "checksFailing",
  pending: "checksPending",
};

/**
 * A pull request's CI, in words: the verdict, and how many of how many checks
 * earned it.
 *
 * The count is the checks in the verdict's own state — failing ones for a
 * failing rollup, unfinished ones for a pending one — because that is the
 * number somebody acts on. A passing rollup has nothing in it to act on, so it
 * says only how many reported. A verdict none of whose counts landed in its own
 * state (a rollup GitHub calls failing while every counted check is fine, say)
 * says the verdict alone rather than "0 of 12".
 */
export function checksText(checks: Checks): string {
  const checksOf = (count: number) => `${String(count)} 件のチェック`;
  switch (checks.state) {
    case "failing":
      return checks.failing === 0
        ? `CI: ${CHECK_WORDS.failing}`
        : `CI: ${CHECK_WORDS.failing}（${checksOf(checks.total)}中 ${String(checks.failing)} 件）`;
    case "pending":
      return checks.pending === 0
        ? `CI: ${CHECK_WORDS.pending}`
        : `CI: ${CHECK_WORDS.pending}（${checksOf(checks.total)}中 ${String(checks.pending)} 件）`;
    case "passing":
      return `CI: ${CHECK_WORDS.passing}（${checksOf(checks.total)}）`;
  }
}

/**
 * The badge the pull request mark wears for its CI, by glyph name — or none.
 *
 * None when nothing has reported, and none when everything passed: a passing
 * pull request is the ordinary case and the one that asks nothing, so a green
 * mark on every such row would be ink that is almost always there and so is
 * never read. A failure and a run still going are the two worth a glance; the
 * tooltip still says "passing" for the one that is.
 */
export function checksBadge(pullRequest: KnownItem): GlyphName | undefined {
  const checks = pullRequest.pull?.checks;
  if (checks === undefined || checks.state === "passing") return undefined;
  return CHECKS_GLYPH[checks.state];
}

/**
 * The pull request, as facts: the pull request itself, then its unresolved
 * conversations when it has any, then its CI when anything has reported. One
 * list, used by the row's tooltip and by the pull request mark's own, so the
 * two cannot come to say differently. The order is the badges' own, top-right
 * before bottom-right.
 */
export function pullRequestFacts(pullRequest: KnownItem): RowFact[] {
  const { pull } = pullRequest;
  const conversations = pull && unresolvedConversationsText(pull.conversations);
  return said([
    {
      icon: itemGlyph(pullRequest),
      text: pullRequestMark(pullRequest),
      spoken: pullRequestLabel(pullRequest),
      style: "muted",
      ...gitHubHref(gitHubItemUrl(pullRequest)),
    },
    conversations === undefined
      ? undefined
      : { icon: "conversation", text: conversations, style: "muted" },
    pull?.checks === undefined
      ? undefined
      : {
          icon: CHECKS_GLYPH[pull.checks.state],
          text: checksText(pull.checks),
          style: "muted",
        },
  ]);
}

/** Why the row cannot say what it is working on, in the words the row draws. */
export function unavailableText(
  unavailable: NonNullable<WorkspaceRepositoryWire["unavailable"]>,
): string {
  return unavailable.number === undefined
    ? unavailable.reason.shown
    : `#${String(unavailable.number)} · ${unavailable.reason.shown}`;
}

/** The Issue is not read yet: it is being read, or GitHub's limit says from when. */
export function pendingText(
  pending: NonNullable<WorkspaceRepositoryWire["pending"]>,
  now: number = Date.now(),
): string {
  return pending.until === undefined
    ? `#${String(pending.number)} を読み込み中`
    : `#${String(pending.number)} は GitHub のレート制限のため、${clockTime(pending.until, now)} 以降に読み込み`;
}

/**
 * A path on the Workspace's machine, written the way its own path is.
 *
 * Which home directory is `~` is main's to know (`WorkspaceWire.displayRoot`),
 * so it is read off the one answer main gave: where `displayRoot` is `~/…`,
 * the home is `root` with that tail taken off, and a path under that home is
 * written with `~` too. Anything else is written as it is.
 */
export function writtenLikeRoot(
  workspace: Pick<WorkspaceWire, "root" | "displayRoot">,
  path: string,
): string {
  const { root, displayRoot } = workspace;
  if (!isHomePath(displayRoot)) return path;
  const tail = displayRoot.slice(1);
  if (!root.endsWith(tail)) return path;
  return abbreviateHome(path, root.slice(0, root.length - tail.length));
}

/** The page a repository mark leads to, as it would be written down. */
function repositoryPage(url: string): string {
  return url.replace(/^https:\/\//, "");
}

export function workspaceRowFacts(
  workspace: WorkspaceWire,
  repository: WorkspaceRepositoryWire | undefined,
): RowFact[] {
  const issue = repository?.issue;
  const elsewhere =
    issue && repositoryElsewhere(issue, repository?.repositoryUrl);
  const pullRequest = repository?.pullRequest;
  const mainCheckout = worktreeOf(repository);
  // Where it is, when that is not simply a folder on this Mac: said beside
  // the name in the heading, subdued, rather than as lines of their own.
  const whereabouts = [
    workspace.location.kind === "ssh"
      ? `SSH: ${workspace.location.host}`
      : undefined,
  ].filter((part): part is string => part !== undefined);
  const spokenWhereabouts = [
    workspace.location.kind === "ssh"
      ? `${workspace.location.host} 上`
      : undefined,
  ].filter((part): part is string => part !== undefined);
  return said([
    // What it is. The name, and it is the only fact in the list that is set as
    // one — everything under it qualifies it.
    {
      text: workspace.label,
      spoken: [`${workspace.label} ワークスペース`, ...spokenWhereabouts].join(
        ", ",
      ),
      style: "name",
      ...(whereabouts.length === 0
        ? {}
        : { qualifier: `· ${whereabouts.join(" · ")}` }),
    },
    silenceFact(workspace),
    openingFact(workspace.state),
    // What it is a checkout of, and the link to it: the folder glyph is an
    // inert mark, so this line is the way to the repository on GitHub. First
    // after the name, before the path.
    repository?.repositoryUrl === undefined
      ? undefined
      : {
          icon: "repository",
          text: repositoryPage(repository.repositoryUrl),
          spoken: `リポジトリ ${repositoryPage(repository.repositoryUrl)}`,
          style: "muted",
          ...gitHubHref(repository.repositoryUrl),
        },
    // Where it is. The path is the one fact a row never draws and always has,
    // because two workspaces with the same folder name are told apart by
    // nothing else.
    //
    // `displayRoot` and not `root`: the same folder, written the way the person
    // whose folder it is writes it, with their home directory as `~`. Which
    // home that is, is main's to know — a Workspace on a host is under that
    // machine's home — so the page reads the answer and never computes one. See
    // `WorkspaceWire.displayRoot`.
    //
    // One path line. A worktree says what it was cut from on the same line,
    // subdued, written with `~` the way this
    // folder's path is, so the box never holds two bare paths for a reader to
    // tell apart. Each path carries its absolute form for the box's copy
    // button, drawn inline right after the path it copies.
    {
      text: workspace.displayRoot,
      spoken:
        mainCheckout === undefined
          ? `パス ${workspace.displayRoot}`
          : `パス ${workspace.displayRoot}、${writtenLikeRoot(workspace, mainCheckout)} のワークツリー`,
      style: "muted",
      copy: workspace.root,
      ...(mainCheckout === undefined
        ? {}
        : {
            qualifier: `（ワークツリー元: ${writtenLikeRoot(workspace, mainCheckout)}）`,
            qualifierCopy: mainCheckout,
            // The copy button sits right after the path it copies, inside the
            // bracket, rather than after the bracket.
            qualifierCopyAfter: writtenLikeRoot(workspace, mainCheckout),
          }),
    },
    closeFailedFact(workspace.close),
    // What its own terminals are doing, when there is anything to say. The
    // mark on the row is the Agents' (`StatusMark`); this is the same fact for
    // a reader and for the rail, where the mark is not drawn.
    workspace.terminals === undefined
      ? undefined
      : workspace.terminals.status === "working"
        ? {
            icon: "statusWorking",
            text: "ターミナルでコマンドを実行中",
            spoken: "ターミナル処理中",
            tone: "working",
          }
        : {
            icon: "statusUnread",
            text: "ターミナルのコマンドが終了",
            spoken: "ターミナル終了、未読",
            tone: "idle",
          },
    // What it is on.
    repository?.branch === undefined
      ? undefined
      : {
          icon: "branch",
          text: repository.unborn
            ? `${repository.branch} · 空`
            : repository.branch,
          spoken: repository.unborn
            ? `ブランチ ${repository.branch}、コミットなし`
            : `ブランチ ${repository.branch}`,
          style: "muted",
        },
    // What it is for, and how it is going out.
    issue
      ? {
          icon: itemGlyph(issue),
          text: issueMark(issue),
          spoken: issueLabel(issue),
          style: "muted",
          ...gitHubHref(gitHubItemUrl(issue)),
        }
      : undefined,
    // Which repository the Issue is numbered in, when that is not the
    // checkout's own — an upstream's Issues, say. The same repository twice
    // would be one fact on two lines.
    elsewhere !== undefined
      ? {
          icon: "repository",
          text: `${elsewhere} の Issue`,
          style: "muted",
        }
      : undefined,
    issue && issueProjectLine(issue) !== undefined
      ? {
          icon: "project",
          text: issueProjectLine(issue) as string,
          style: "muted",
        }
      : undefined,
    ...(pullRequest ? pullRequestFacts(pullRequest) : []),
    repository?.pending
      ? {
          text: pendingText(repository.pending),
          spoken: pendingText(repository.pending),
          style: "muted",
        }
      : undefined,
    // Why it cannot say what it is working on.
    repository?.unavailable
      ? {
          icon: "statusError",
          text: `使用不可: ${unavailableText(repository.unavailable)}`,
          spoken: `Issue を使用不可: ${unavailableText(repository.unavailable)}`,
          style: "danger",
        }
      : undefined,
  ]);
}

/**
 * A close that stopped, a Workspace's or an Agent's. Said and not only drawn:
 * the row's colour is what a sighted reader gets, and this is the same
 * statement for everyone else. Labelled with what the row's × does about it
 * now, for the × has no hover of its own.
 */
function closeFailedFact(close: CloseWire): RowFact | undefined {
  if (close.kind !== "failed") return undefined;
  const why = closeFailureLabel(close);
  return {
    icon: "statusError",
    text: `閉じる処理を再試行: ${why}`,
    spoken: `閉じる処理に失敗: ${why}`,
    style: "danger",
  };
}

/** Whether its CLI is stopped with nothing of it cut (`CUT_WORD` says that one). */
export function agentAsleep(agent: AgentWire): boolean {
  return agent.asleep === true && agent.turnCut !== true;
}

/**
 * Why this Agent may not be doing what its status says.
 *
 * The row draws it and the sentence says it, from here, so the two cannot
 * disagree about what stopped.
 */
export function agentNote(agent: AgentWire): string | undefined {
  const { close } = agent;
  if (close.kind === "running") return CLOSING_WORD;
  if (close.kind === "failed") return closeDiagnosticLabel(close.diagnostic);
  if (agent.failure) return agentFailureLabel(agent.failure);
  if (agent.launch?.kind === "under_way") return launchNote(agent.launch.step);
  return undefined;
}

const STATUS_GLYPH: Record<AgentStatus, GlyphName> = {
  working: "statusWorking",
  background: "statusBackground",
  waiting: "statusWaiting",
  idle: "statusIdle",
  error: "statusError",
  unknown: "statusUnknown",
};

/**
 * The machine of `workspace` does not answer: the facts beside this one, its
 * Agents' among them, are of the time it names.
 */
export function silenceFact(workspace: SilentWorkspace): RowFact | undefined {
  const text = silenceLine(workspace, Date.now());
  return text === undefined
    ? undefined
    : { icon: "remote", text, style: "note" };
}

/** The Workspace is not open: that it is being opened, or why it is not. */
function openingFact(state: WorkspaceWire["state"]): RowFact | undefined {
  switch (state.kind) {
    case "under_way":
      return { text: openingNote(state.step), style: "note" };
    case "failed":
      return { text: `${NOT_OPENED_NOTE}: ${state.detail}`, style: "note" };
    default:
      return undefined;
  }
}

export function agentRowFacts(
  agent: AgentWire,
  /** The Workspace this Agent is in, for the fact that says which. */
  owner?: { readonly label: string; readonly icon: GlyphName },
): RowFact[] {
  const note = agentNote(agent);
  const unread = unreadShows(agent.drawn.status, agent.drawn.unread);
  return said([
    { text: agent.name, style: "name" },
    // What it is doing, in its own colour — the one coloured thing anywhere in
    // this window, and the reason a person looked at the row at all. Unread is
    // part of this fact and not a fact of its own: it shows only while
    // the status says nothing to look at. See `unreadShows`.
    // One that has not started does nothing yet: its note says how far it is.
    agent.launch !== undefined
      ? undefined
      : {
          icon: unread ? "statusUnread" : STATUS_GLYPH[agent.drawn.status],
          text: unread
            ? `${agentStatusWord(agent.drawn.status)} · 未読`
            : agentStatusWord(agent.drawn.status),
          spoken: unread
            ? `${agentStatusWord(agent.drawn.status)} エージェント、未読`
            : `${agentStatusWord(agent.drawn.status)} エージェント`,
          tone:
            agent.drawn.unread !== undefined && unread
              ? agent.drawn.unread
              : agent.drawn.status,
        },
    // What it says it is doing, in its own words.
    agent.activity === undefined
      ? undefined
      : { text: agent.activity, style: "muted" },
    // Its CLI is stopped, in the middle of a turn or idle.
    agent.turnCut === true
      ? { text: CUT_WORD, style: "muted" }
      : agentAsleep(agent)
        ? { text: ASLEEP_WORD, style: "muted" }
        : undefined,
    agent.loop !== undefined
      ? { text: "繰り返し中", style: "muted" }
      : undefined,
    // Why it may not be doing what its status says.
    note === undefined ? undefined : { text: note, style: "note" },
    owner === undefined
      ? undefined
      : { icon: owner.icon, text: owner.label, style: "muted" },
  ]);
}

/**
 * An Agent's tooltip: its mark with its name, what it says it is doing, and
 * what its row has no room to say. On the rail it is the only place to read
 * any of it. The mark and its tone are the row's, taken from the same place
 * `agentRowFacts` takes them.
 *
 * The spoken sentence is not cut down with it: `agentRowFacts` is what the
 * row's `aria-label` is composed from, for a reader with no mark to look at.
 */
export function agentTooltipFacts(
  agent: AgentWire,
  orchestration?: Pick<AgentOrchestrationWire, "needsAction" | "notManaged">,
  /** The task it is bound to, off the board (`agentTask`). */
  task?: TaskWire,
  /** The model it was given over its profile's own (`chosenModel`). */
  model?: string,
): RowFact[] {
  const unread = unreadShows(agent.drawn.status, agent.drawn.unread);
  return said([
    {
      icon: unread ? "statusUnread" : STATUS_GLYPH[agent.drawn.status],
      text: agent.name,
      tone:
        agent.drawn.unread !== undefined && unread
          ? agent.drawn.unread
          : agent.drawn.status,
    },
    agent.activity !== undefined
      ? { text: agent.activity, style: "muted" }
      : undefined,
    model === undefined
      ? undefined
      : { text: `モデル: ${model}`, style: "muted" },
    agent.managed === true
      ? {
          icon: "orchestrator",
          text: "Orchestrator が管理",
          style: "muted",
        }
      : undefined,
    // What the orchestration says of it: the task it is bound to (and its
    // state), and needing action (and the clause it fails).
    task === undefined
      ? undefined
      : {
          icon: taskGlyph(task.state.kind) ?? "orchestrator",
          // 処理中 held for a run slot says so (`TaskWire.queued`).
          text: `%${String(task.id)} (${taskStateDisplayWords(task.state)}${task.queued === true ? ` · ${QUEUED_WORDS}` : ""}): ${task.title}`,
          style: "muted",
        },
    troubleStopped(task)
      ? { icon: "statusError", text: TROUBLE_STOPPED_WORD, style: "danger" }
      : undefined,
    agent.turnCut === true
      ? { text: CUT_SENTENCE, style: "muted" }
      : agentAsleep(agent)
        ? { text: ASLEEP_SENTENCE, style: "muted" }
        : undefined,
    agent.loop !== undefined
      ? { icon: "loop", text: LOOP_SENTENCE, style: "muted" }
      : undefined,
    ...[
      orchestration?.needsAction === undefined
        ? undefined
        : NEEDS_ACTION_WORDS[orchestration.needsAction],
      orchestration?.notManaged === undefined
        ? undefined
        : `管理下に置けない: ${orchestration.notManaged}`,
    ].map((words): RowFact | undefined =>
      words === undefined
        ? undefined
        : {
            icon: "orchestratorNeedsAction",
            text: `要対応: ${words}`,
            tone: "waiting",
          },
    ),
    // Its own key/value pairs (`model/agentMeta.ts`), quietly, one a line:
    // somebody's notes about the Agent, never the row's business.
    ...Object.entries(agent.meta ?? {}).map(
      ([key, value]): RowFact => ({ text: `${key}: ${value}`, style: "muted" }),
    ),
    closeFailedFact(agent.close),
  ]);
}
