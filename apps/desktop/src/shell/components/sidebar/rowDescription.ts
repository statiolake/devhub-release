import type { RunsOn } from "../../../model/agentModel.js";
import { IN_NO_TASK } from "../../../model/row";
import { BILLED_BECAUSE } from "../../../model/apiKey";
import { isClosing } from "../../../model/close";
import type { WorkspaceId } from "../../../model/ids";
import type { WorkspaceRepository } from "../../../model/workspaceRepository";
import { taskMark } from "../../../model/orchestrationNumbers";
import { itemGlyph } from "../itemGlyph";
import { worktreeOf } from "../../../model/worktrees";
import type { NeedsActionKind } from "../../../model/condition";
import {
  type Checks,
  anyUnresolved,
  conversationsText,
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
import type { GlyphName } from "./icons";
import {
  PROJECT_SCOPE_HINT,
  projectsTooltip,
} from "../../../model/projectStatus";
import { clockTime } from "../../../model/clockTime";
import { agentStatusWord } from "../../../model/agentStatus";
import { sshHostWords, abbreviateHome } from "../../../model/location";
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
import { LOOP_SENTENCE, LOOP_WORD } from "../../../model/agentLoop";
import {
  ASLEEP_SENTENCE,
  ASLEEP_WORD,
  CUT_SENTENCE,
  CUT_WORD,
  CLOSING_WORD,
} from "../../../model/stoppedAgent";
import {
  agentStatus,
  TROUBLE_STOPPED_WORD,
  troubleStopped,
} from "../StatusMark";
import { agentFailureLabel } from "../../../model/agentFailureWords";
import { launchNote } from "../../../model/agentLaunchWords";
import {
  closeDiagnosticLabel,
  closeFailureLabel,
} from "../../../model/closeFailureWords";
import { isHomePath } from "../../../model/homePath";
import { agentWord, withUnread } from "./status";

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

const NEEDS_ACTION_WORDS: Readonly<Record<NeedsActionKind, string>> = {
  agent_untasked: IN_NO_TASK,
  gate_check: "確認が必要",
};

/**
 * What a row knows, as a list of facts, for everyone who is not reading the row
 * itself: in the order a person asks for them.
 *
 * One list with two renderings, so a row never names its Issue to one reader
 * and not the other. A screen reader cannot see a mark, so it is given the
 * words (`rowSpoken`). The pointer can, and label words in its tooltip would be
 * most of its ink (`tooltipLines`).
 */
export interface RowFact extends TooltipFactLine {
  /**
   * What a reader is told instead of `text`, where the mark carries what the
   * words would have been.
   */
  readonly spoken?: string;
}

function gitHubHref(url: string): { readonly href?: string } {
  return isGitHubPage(url) ? { href: url } : {};
}

function said(facts: readonly (RowFact | undefined)[]): RowFact[] {
  return facts.filter((fact): fact is RowFact => fact !== undefined);
}

export function rowSpoken(facts: readonly RowFact[]): string {
  return facts.map((fact) => fact.spoken ?? fact.text).join("\n");
}

export function tooltipLines(facts: readonly RowFact[]): TooltipLine[] {
  return facts.map((fact) => ({
    ...(fact.icon === undefined ? {} : { icon: fact.icon }),
    ...(fact.status === undefined ? {} : { status: fact.status }),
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
 * A folder, or a folder somewhere else, which is the fact a person needs before
 * any other, and the rail's only mark. None of its own for a repository or a
 * worktree of one: silhouettes that have to be told apart at thirteen pixels
 * are silhouettes a person has to *learn*, for a distinction that changes
 * nothing about what can be done to the row. The tooltip says it in a word.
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
 * How a Workspace row introduces itself. Scratch is an ordinary Workspace
 * (`scratchWorkspaceId`), and this is the one place the page tells it apart:
 * the terminal in place of its folder's mark, and neither closed nor dragged,
 * since main refuses both and a control main refuses is not drawn.
 */
export interface RowIdentity {
  readonly glyph: GlyphName;
  /** Never closed, never dragged. */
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

/** The row of the Orchestrator's helper Agents. */
export const ORCHESTRATOR_IDENTITY = identity("orchestrator", true);

export function rowIdentity(
  workspace: WorkspaceWire,
  scratchWorkspaceId: WorkspaceId | undefined,
): RowIdentity {
  return workspace.id === scratchWorkspaceId
    ? identity("terminal", true)
    : identity(workspaceGlyphName(workspace.location), false);
}

function itemMark(item: KnownItem): string {
  return `#${String(item.number)} ${item.title}`;
}

/** For a reader who cannot see the mark beside it. */
export function itemLabel(item: KnownItem): string {
  const kind = item.kind === "pull" ? "プルリクエスト" : "Issue";
  return `${kind} #${String(item.number)}、${ITEM_STATE_WORDS[item.state]}: ${item.title}`;
}

function itemFact(item: KnownItem): RowFact {
  return {
    icon: itemGlyph(item),
    text: itemMark(item),
    spoken: itemLabel(item),
    style: "muted",
    ...gitHubHref(gitHubItemUrl(item)),
  };
}

export function issueProjectLine(issue: KnownItem): string | undefined {
  if (issue.boards.length > 0) return projectsTooltip(issue.boards);
  return issue.boardsUnread === "unreadable" ? PROJECT_SCOPE_HINT : undefined;
}

/**
 * At least one conversation *known* to be unresolved. One that went uncounted
 * is said in words and not drawn.
 */
export function hasUnresolvedConversations(pullRequest: KnownItem): boolean {
  return (pullRequest.pull?.conversations.unresolved ?? 0) > 0;
}

const CHECKS_GLYPH: Record<Checks["state"], GlyphName> = {
  passing: "checksPassing",
  failing: "checksFailing",
  pending: "checksPending",
};

/**
 * A pull request's CI, in words, with the number somebody acts on: the checks
 * in the verdict's own state. A passing rollup has nothing in it to act on, so
 * it says only how many reported. A verdict none of whose counts landed in its
 * own state (a rollup GitHub calls failing while every counted check is fine,
 * say) says the verdict alone rather than "0 of 12".
 */
export function checksText(checks: Checks): string {
  const checksOf = (count: number) => `${String(count)} 件のチェック`;
  const partOf = (count: number) =>
    `${checksOf(checks.total)}中 ${String(count)} 件`;
  switch (checks.state) {
    case "failing":
      return checks.failing === 0
        ? `CI: ${CHECK_WORDS.failing}`
        : `CI: ${CHECK_WORDS.failing}（${partOf(checks.failing)}）`;
    case "pending":
      return checks.pending === 0
        ? `CI: ${CHECK_WORDS.pending}`
        : `CI: ${CHECK_WORDS.pending}（${partOf(checks.pending)}）`;
    case "passing":
      return `CI: ${CHECK_WORDS.passing}（${checksOf(checks.total)}）`;
  }
}

/**
 * None when everything passed: a green mark on every such row would be ink that
 * is almost always there and so is never read. A failure and a run still going
 * are the two worth a glance.
 */
export function checksBadge({
  pull,
}: Pick<KnownItem, "pull">): GlyphName | undefined {
  const checks = pull?.checks;
  if (checks === undefined || checks.state === "passing") return undefined;
  return CHECKS_GLYPH[checks.state];
}

/**
 * For the row's tooltip and the pull request mark's own, in the badges' order:
 * top-right before bottom-right.
 */
export function pullRequestFacts(pullRequest: KnownItem): RowFact[] {
  const { pull } = pullRequest;
  const conversations =
    pull && anyUnresolved(pull.conversations)
      ? conversationsText(pull.conversations)
      : undefined;
  return said([
    itemFact(pullRequest),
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

export function unavailableText(
  unavailable: NonNullable<WorkspaceRepository["unavailable"]>,
): string {
  return unavailable.number === undefined
    ? unavailable.reason.shown
    : `#${String(unavailable.number)} · ${unavailable.reason.shown}`;
}

export function pendingText(
  pending: NonNullable<WorkspaceRepository["pending"]>,
  now: number = Date.now(),
): string {
  return pending.until === undefined
    ? `#${String(pending.number)} を読み込み中`
    : `#${String(pending.number)} は GitHub のレート制限のため、${clockTime(pending.until, now)} 以降に読み込み`;
}

/**
 * A path on the Workspace's machine, written the way its own path is. Which
 * home directory is `~` is main's to know (`WorkspaceWire.displayRoot`), so it
 * is read off that: where `displayRoot` is `~/…`, the home is `root` with that
 * tail taken off.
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

function repositoryPage(url: string): string {
  return url.replace(/^https:\/\//, "");
}

export const branchText = (
  branch: string,
  { unborn }: Pick<WorkspaceRepository, "unborn">,
): string => (unborn ? `${branch} · 空` : branch);

export function workspaceRowFacts(
  workspace: WorkspaceWire,
  repository: WorkspaceRepository | undefined,
): RowFact[] {
  const issue = repository?.issue;
  const elsewhere =
    issue && repositoryElsewhere(issue, repository?.repositoryUrl);
  const pullRequest = repository?.pullRequest;
  const mainCheckout = worktreeOf(repository);
  const whereabouts = [
    workspace.location.kind === "ssh"
      ? sshHostWords(workspace.location.host)
      : undefined,
  ].filter((part): part is string => part !== undefined);
  const spokenWhereabouts = [
    workspace.location.kind === "ssh"
      ? `${workspace.location.host} 上`
      : undefined,
  ].filter((part): part is string => part !== undefined);
  return said([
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
    repository?.repositoryUrl === undefined
      ? undefined
      : {
          icon: "repository",
          text: repositoryPage(repository.repositoryUrl),
          spoken: `リポジトリ ${repositoryPage(repository.repositoryUrl)}`,
          style: "muted",
          ...gitHubHref(repository.repositoryUrl),
        },
    // The path is the one fact a row never draws, and two workspaces with the
    // same folder name are told apart by nothing else. A worktree says what it
    // was cut from on the same line, so the box never holds two bare paths for
    // a reader to tell apart.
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
            qualifierCopyAfter: writtenLikeRoot(workspace, mainCheckout),
          }),
    },
    closeFailedFact(workspace.close),
    // The mark on the row is the Agents' (`StatusMark`). This is the same fact
    // for a reader and for the rail, where the mark is not drawn.
    workspace.terminals === undefined
      ? undefined
      : workspace.terminals.status === "working"
        ? {
            status: "working",
            text: "ターミナルでコマンドを実行中",
            spoken: "ターミナル処理中",
          }
        : {
            status: "unread",
            text: "ターミナルのコマンドが終了",
            spoken: "ターミナル終了、未読",
          },
    repository?.branch === undefined
      ? undefined
      : {
          icon: "branch",
          text: branchText(repository.branch, repository),
          spoken: repository.unborn
            ? `ブランチ ${repository.branch}、コミットなし`
            : `ブランチ ${repository.branch}`,
          style: "muted",
        },
    issue ? itemFact(issue) : undefined,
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
    repository?.unavailable
      ? {
          icon: "warning",
          text: `使用不可: ${unavailableText(repository.unavailable)}`,
          spoken: `Issue を使用不可: ${unavailableText(repository.unavailable)}`,
          style: "danger",
        }
      : undefined,
  ]);
}

/**
 * Labelled with what the row's × does about it now, for the × has no hover of
 * its own. Said as well, since the row's colour is only what a sighted reader
 * gets.
 */
function closeFailedFact(close: CloseWire): RowFact | undefined {
  if (close.kind !== "failed") return undefined;
  const why = closeFailureLabel(close);
  return {
    icon: "warning",
    text: `閉じる処理を再試行: ${why}`,
    spoken: `閉じる処理に失敗: ${why}`,
    style: "danger",
  };
}

/** Not one cut in the middle of a turn: `CUT_WORD` says that. */
export function agentAsleep(agent: AgentWire): boolean {
  return agent.asleep === true && agent.turnCut !== true;
}

/** Why this Agent may not be doing what its status says. */
export function agentNote(agent: AgentWire): string | undefined {
  const { close } = agent;
  if (isClosing(agent)) return CLOSING_WORD;
  if (close.kind === "failed") return closeDiagnosticLabel(close.diagnostic);
  if (agent.failure) return agentFailureLabel(agent.failure);
  if (agent.launch?.kind === "under_way") return launchNote(agent.launch.step);
  return undefined;
}

/** The facts beside this one, its Agents' among them, are of the time it names. */
export function silenceFact(workspace: SilentWorkspace): RowFact | undefined {
  const text = silenceLine(workspace, Date.now());
  return text === undefined
    ? undefined
    : { icon: "remote", text, style: "note" };
}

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

/** Who pays for it, where that is not the plan it was started on: the row's tags, in words. */
function payingFacts(agent: AgentWire): (RowFact | undefined)[] {
  return [
    agent.billing === "api"
      ? {
          text: `API 課金: ${BILLED_BECAUSE[agent.billingVia === "profile" ? "profile" : "api_switch"]}`,
          style: "muted",
        }
      : undefined,
    agent.account === undefined
      ? undefined
      : {
          text: `Claude アカウント「${agent.account}」で実行中: 起動時のアカウントが上限に達した`,
          style: "muted",
        },
  ];
}

export function agentRowFacts(
  agent: AgentWire,
  owner?: Pick<RowFact, "icon" | "text">,
): RowFact[] {
  const note = agentNote(agent);
  return said([
    { text: agent.name, style: "name" },
    // Unread is part of this fact and not one of its own (`unreadShows`). An
    // Agent that has not started does nothing yet: its note says how far it is.
    agent.launch !== undefined
      ? undefined
      : {
          status: agentStatus(agent.drawn),
          text: agentWord(agent.drawn),
          spoken: withUnread(
            `${agentStatusWord(agent.drawn.status)} エージェント`,
            agent.drawn,
          ),
        },
    agent.activity === undefined
      ? undefined
      : { text: agent.activity, style: "muted" },
    agent.turnCut === true
      ? { text: CUT_WORD, style: "muted" }
      : agentAsleep(agent)
        ? { text: ASLEEP_WORD, style: "muted" }
        : undefined,
    agent.loop !== undefined ? { text: LOOP_WORD, style: "muted" } : undefined,
    ...payingFacts(agent),
    note === undefined ? undefined : { text: note, style: "note" },
    owner === undefined ? undefined : { ...owner, style: "muted" },
  ]);
}

/**
 * An Agent's tooltip: what its row has no room to say, and on the rail the only
 * place to read any of it. The spoken sentence is not cut down with it
 * (`agentRowFacts`): its reader has no mark to look at.
 */
export function agentTooltipFacts(
  agent: AgentWire,
  orchestration?: Pick<AgentOrchestrationWire, "needsAction" | "notManaged">,
  task?: TaskWire,
  /** Given over its profile's own (`AgentProfile.chosen`). */
  chosen: RunsOn = {},
): RowFact[] {
  // A close that failed is said below, with what the row's × does about it.
  const note = agent.close.kind === "failed" ? undefined : agentNote(agent);
  return said([
    {
      status: agentStatus(agent.drawn),
      text: agent.name,
    },
    // Faded out on a full row, and nowhere else on the rail.
    note === undefined ? undefined : { text: note, style: "note" },
    agent.activity !== undefined
      ? { text: agent.activity, style: "muted" }
      : undefined,
    chosen.model === undefined
      ? undefined
      : { text: `モデル: ${chosen.model}`, style: "muted" },
    chosen.effort === undefined
      ? undefined
      : { text: `Effort: ${chosen.effort}`, style: "muted" },
    ...payingFacts(agent),
    agent.managed === true
      ? {
          icon: "orchestrator",
          text: "Orchestrator が管理",
          style: "muted",
        }
      : undefined,
    task === undefined
      ? undefined
      : {
          icon: taskGlyph(task.state.kind) ?? "orchestrator",
          text: `${taskMark(task.number)} (${taskStateDisplayWords(task.state)}${task.queued === true ? ` · ${QUEUED_WORDS}` : ""}): ${task.title}`,
          style: "muted",
        },
    troubleStopped(task)
      ? { status: "failed", text: TROUBLE_STOPPED_WORD, style: "danger" }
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
    // Somebody's notes about the Agent (`model/agentMeta.ts`), never the row's
    // business.
    ...Object.entries(agent.meta ?? {}).map(
      ([key, value]): RowFact => ({ text: `${key}: ${value}`, style: "muted" }),
    ),
    closeFailedFact(agent.close),
  ]);
}
