/**
 * Tasks: the orchestrator's pieces of work, as DevHub keeps them.
 *
 * A task is an internal ticket — no thread, no body — that says what the
 * work is (a title), what it is about (its controlling Issue, set when it
 * is made and never changed, and the pull requests GitHub relates to that
 * Issue; or nothing), which agents work on it (bound, with
 * the CLI sessions they ran, so `agent resume <task>` brings the same
 * agent back), and whether it is done. The
 * orchestrator creates, edits and completes tasks freely (`devhub --tell
 * task …`); the person makes one with the board's +. DevHub's nudges and
 * events are about tasks (`main/orchestrator/`), and the person's
 * decisions are escalations on a task (`model/escalations.ts`). See
 * `docs/orchestrator.md`, "Tasks" and "The plan".
 *
 * **A task is a node of the plan** (`model/plan.ts`): it may come after
 * other tasks and gates (edges, kept in the file beside the tasks), carry
 * an estimate (S/M/L), a scope (the paths it changes) and a deadline of
 * its own. An integration (a merge conflict's fix) is an ordinary task
 * between the two it reconciles.
 *
 * **Its status is derived, never set:** `done` once completed; `answer`
 * (回答待ち) while an escalation on it is open; `waiting` (待機) while a
 * predecessor in the plan is not satisfied; else `in_progress` (処理中:
 * runnable). Nothing stores it.
 *
 * **`rev`** counts every change to it a plan edit can race with — its
 * title, its pull requests, estimate, scope, deadline, edges and completion
 * (not its agents or its request): a plan edit names the one it read
 * (`--rev`) and is refused if it moved.
 *
 * **`premiseRev`** counts only the changes to its substance — its title,
 * scope, its pull requests and completion: an escalation's premise records it, and a
 * question is withdrawn (a "yes" not carried out) on a task whose
 * substance moved since (`model/escalationRules.ts`). Plan bookkeeping —
 * the deadline, the estimate, edges, gates, the priority — never
 * moves it: a question about what the task is does not change when its
 * schedule does.
 *
 * Pure: no clock (every operation is handed `now`), no I/O.
 */

import type { IssuePair } from "./issueDependencies.js";
import { cardKey } from "./cardTree.js";
import { gitHubItemUrl, parseGitHubItemUrl } from "./github.js";
import {
  EscalationError,
  checkMarkdown,
  checkNote,
  checkTitle,
  escalationFrom,
  finiteTime,
  isRecord,
  strings,
  TITLE_LIMIT,
  type Escalation,
  type SuppressedEvent,
} from "./escalations.js";
import { conditionShort } from "./gateConditions.js";
import { isStandingKind, readStandings, type Standing } from "./standing.js";
import { troubleFrom, type Trouble } from "./troubles.js";
import { taskSubject } from "./subject.js";
import {
  lessonFailureFrom,
  lessonFrom,
  memoryGivenFrom,
  type LessonFailure,
  type MemoryLesson,
  type MemoryGiven,
} from "./leaderMemory.js";
import { FOLLOWED_KINDS } from "./sessionNames.js";
import type { SessionRuns } from "./conversation.js";
import type { FolderObstacle } from "./resumeObstacle.js";
import {
  ESTIMATES,
  Plan,
  checkEdge,
  isTaskRef,
  refId,
  refWords,
  edgeFrom,
  gateFrom,
  gateRef,
  normalizeScope,
  type Deadline,
  type Estimate,
  type Gate,
  type NodeRef,
  type PlanEdge,
  type Ownership,
} from "./plan.js";

/**
 * An agent bound to the task, and what it takes to bring it back: kept
 * after it stops and across restarts. The same conversation is the same
 * agent: one that goes on with a recorded session takes its entry's place.
 */
export interface TaskAgent {
  readonly agentId: string;
  readonly name: string;
  /** The name was given by a person or the orchestrator (`--name`). */
  readonly named?: boolean;
  readonly profileId?: string;
  /** The CLI: only Claude's and Codex's sessions are resumed. */
  readonly kind?: string;
  /** The model it ran on over its profile's own (`agentModel.ts`). */
  readonly model?: string;
  /**
   * The model and effort its session last said it runs on
   * (`sessionRuns`): what its pill says of it, kept once it has stopped.
   */
  readonly runs?: SessionRuns;
  readonly presentation?: "gui" | "tui";
  /** `local`, or `ssh:<host>`. */
  readonly machine?: string;
  /** The Workspace's folder it ran in. */
  readonly folder?: string;
  readonly branch?: string;
  /** The CLI sessions it ran, oldest first: the last is the one to resume. */
  readonly sessions: readonly string[];
  readonly boundAt: number;
  readonly seenAt?: number;
  /** Gone from the window (stopped, closed, its CLI ended) since. */
  readonly stoppedAt?: number;
  /**
   * The session (the last of `sessions`) its CLI was found no longer to
   * keep: asked of the CLI's store once when it stopped, and again only
   * when a resume of it is asked for (`sessionPresent`). The board reads
   * this record, never the CLI's store (`resumeObstacle.ts`). Dropped when
   * it runs again.
   */
  readonly sessionGone?: string;
  /**
   * Its folder (`folder`), found a file or gone with no one clone to make
   * it again: asked once when it stopped, and again only when a resume of
   * it is asked for, which writes what it found (or drops this when the
   * folder serves). The board reads this record, never the filesystem
   * (`resumeObstacle.ts`). Dropped when it runs again.
   */
  readonly folderGone?: FolderObstacle;
  /**
   * When it last started or ended a turn of work (not upkeep): what the
   * leader is shown of each agent when it chooses the primary.
   */
  readonly workedAt?: number;
  /**
   * The person talks with it directly, since then (`docs/orchestrator.md`,
   * "What is on the task"): set when they start (its pane's switch, or
   * writing to it), cleared when they end it. Meanwhile the loop delivers
   * nothing to it and runs no leader turn about its task; its end raises
   * `direct_talk` to the leader.
   */
  readonly directTalk?: number;
}

/**
 * A gate deleted (`withoutEmptyGates`, `withGateMet`): the file's own
 * record, so a later reference to its id is told what became of it.
 */
export interface EmptiedGate {
  readonly gate: number;
  readonly words: string;
  readonly at: number;
  /** Met, and what met it (`issue-closed acme/web#1`); absent: emptied. */
  readonly how?: string;
}

/** How many deleted gates the file keeps on record. */
export const EMPTIED_GATES_MAX = 30;

export interface Task {
  /** A small number, shown as `#12` and said `%12`; never reused. */
  readonly id: number;
  readonly title: string;
  /** Every change a plan edit can race with, counted (see the module). */
  readonly rev: number;
  /** Its substance's changes alone, counted: what a question rests on. */
  readonly premiseRev: number;
  /** S, M or L; absent: M (`model/plan.ts`, weights). */
  readonly estimate?: Estimate;
  /** The paths or areas it changes, normalized (`normalizeScope`). */
  readonly scope?: readonly string[];
  /**
   * A custom timer's scratch work (`task new --ephemeral`): off the person's
   * board, never escalated, closed by the leader itself (`task done`).
   */
  readonly ephemeral?: true;
  /**
   * Made to hold one escalation that names no task, or cannot be shown on
   * its own (docs/orchestrator.md, "Tracking tasks"): not the person's
   * work item. Like an ephemeral task it follows the default workflow
   * without the approval step; it closes at once when its escalation
   * closes, or on `task done`.
   */
  readonly tracking?: true;
  /** Its own deadline, with the denominators frozen when it was set. */
  readonly deadline?: Deadline;
  /**
   * Its controlling Issue's URL (`docs/orchestrator.md`, "One controlling
   * Issue"): set when it is made (`task new --issue`, `issue assign`,
   * adoption, a GitHub blocker's task) and never changed. Absent: a task
   * with no Issue, which has no cards and reads nothing from GitHub.
   */
  readonly issue?: string;
  /**
   * Its pull requests, by URL: the task's own record, and the one fact for
   * "this pull request is this task's". Attached by `task link T <pr>`, or
   * by DevHub for one GitHub relates to the Issue (a closing reference, a
   * Development connection: `#syncPulls`); taken off by `task unlink`.
   */
  readonly pulls: readonly string[];
  /** Oldest first: every agent bound to it, the primary among them. */
  readonly agents: readonly TaskAgent[];
  /**
   * Its primary member (主担当, `docs/orchestrator.md`, "The primary
   * member"): the `agentId` of one of `agents`, the one fact for "this
   * task's member". Its card and GitHub events, the master's words, the
   * leader's `agent send %T` and an extension's message to the task's agent
   * go to it; the others are secondary (副担当: a parallel verifier, say).
   * Set by the bind that names it (`--primary`) or `task primary`; it
   * follows its conversation (a resume takes the entry's place,
   * `succeedAgent`). Absent: none — the leader is told to choose or start
   * one (`start_member`), and what is for the member waits.
   */
  readonly primary?: string;
  /** Made from the person's request (the board's +): their words. */
  readonly request?: {
    readonly text: string;
    readonly at: number;
    /** Delivered to the orchestrator; absent while held (off, or none running). */
    readonly sentAt?: number;
  };
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly done?: { readonly at: number; readonly note?: string };
  /**
   * The steps the person let it proceed to (docs/orchestrator.md,
   * "Workflows": `approval = "<step>"`), by step: recorded on 「すすめてよい」
   * on an `approval` whose premise held. It lets the task enter a state of
   * the step; once entered (`entered`) it holds while the task stays in a
   * state of the step, and leaving consumes it.
   */
  readonly approvals?: Readonly<Record<string, TaskApproval>>;
  /**
   * The state of its workflow it was last read in without breaching a
   * guard (docs/orchestrator.md, "Guarded moves"), with its Project
   * placement then: what a move on GitHub that a guard forbids is judged
   * against, and where its member is told to move the card back to. Kept
   * across a restart; dropped when the task is done.
   */
  readonly placed?: TaskPlacement;
  /**
   * The events the person muted on it (docs/orchestrator.md, "Muting an
   * event: `suppress_event`"): 「通知を止めてよい」 on a `suppress_event`, by
   * event and subject (a `ci_failing` by its pull request). Kept across a
   * restart; dropped when the subject is read closed or merged, and with
   * the task.
   */
  readonly suppressed?: readonly SuppressedEvent[];
  /** Condition descriptions whose gates have been met for this task. */
  readonly metWaits?: readonly string[];
  /**
   * Words for its member waiting to be sent (`docs/orchestrator.md`, "What
   * is on the task"): the person's (the task popover's composer) and the
   * leader's (`agent send` to the member). The loop sends them into the
   * member's conversation even while it works, and they are cleared when
   * the member's CLI took them — never on a hand-off that might drop them.
   */
  readonly instruction?: readonly TaskWords[];
  /**
   * The person's answers to its escalations and board rows, for the
   * leader, oldest first: the loop gives the first to a leader turn about
   * the task and drops it when that turn took it, then the next — none is
   * ever overwritten by a later one. Each escalation closed with its
   * answer. Absent: none waits.
   */
  readonly escalationAnswers?: readonly EscalationAnswer[];
  /**
   * Its last start (the leader's, or the loop's resume) failed: why, and
   * how many in a row. Cleared when an agent of it comes up; the second
   * failure in a row raises `start_failed` (a rule kind, to the leader).
   */
  readonly startFailure?: StartFailure;
  /**
   * Its member stopped at its CLI's usage limit (docs/orchestrator.md,
   * "Usage limits"): the task waits on the reset and holds no slot
   * (`max_running`) until `resetsAt`, when DevHub resumes the member on its
   * session. Kept across a restart; cleared when the resume was taken, the
   * member was started afresh (「閉じて開き直す」), or the member moved on.
   */
  readonly usageWait?: UsageWait;
  /**
   * Its close or drop, decided (docs/orchestrator.md, "Completion"): the
   * task is ended from the moment it is written — by the master's 「完了」,
   * its workflow's `done = "auto"` state, a drop — and every pass closes
   * an ended task (level), whatever stopped its cleanup before (a restart,
   * a step that failed and was tried again): nothing else remembers the
   * decision. `leftovers` empty: its cleanup runs, or waits for its
   * failure's 「再試行」. Not empty: the cleanup stopped at work left in one
   * of its worktrees (the cleanup's hold): uncommitted or untracked
   * files, or commits not pushed; the task is 待機 (後片付け待ち) and the
   * leader is given `cleanup_leftovers` until it settles it: `task cleanup
   * T --discard`, or the work committed and pushed and `task cleanup T`
   * (`cleanupHeld`); nobody settling it, the master gets DevHub's report
   * for the hold, standing while it reads (#206). Level: its worktrees are
   * read again, and once nothing is left there it holds nothing and the
   * task closes as decided. Kept across a restart; it goes with the task,
   * once the cleanup has run.
   */
  readonly cleanupHold?: CleanupHold;
  /**
   * The last verdict of the watch on illegal waiting (`waitWatch.ts`,
   * `docs/orchestrator.md`, "Waiting on background work"): what, about which
   * agent, when, and what DevHub stopped. Shown on the task.
   */
  readonly waitVerdict?: WaitVerdictRecord;
  /**
   * Pinned by the person (`docs/orchestrator.md`, "Pinned tasks"): its
   * deliveries and its start go as in full whatever the mode — past off's
   * hold, saving's interval and every cap — and still count toward the
   * caps. `task done` drops it.
   */
  readonly pinned?: true;
  /**
   * Its priority (`model/priority.ts`): a real number, unique among the
   * open tasks, higher first — the run queue, the checks and every list
   * read the tasks by it. Every open task has one; a done task drops it.
   */
  readonly priority?: number;
}

/** Where a task was last read legitimately (`Task.placed`). */
export interface TaskPlacement {
  /** The workflow's Project, `OWNER/N`. */
  readonly project: string;
  /** The state's name. */
  readonly state: string;
  /** Its Status lane then; null: none. */
  readonly lane: string | null;
  /** Its assignees then, lower-cased and sorted. */
  readonly assignees: readonly string[];
  readonly at: number;
}

/** One proceeded step (`Task.approvals`). */
export interface TaskApproval {
  /** The `approval` the person answered 「すすめてよい」. */
  readonly escalation: number;
  readonly at: number;
  /** The task's `premiseRev` when it was released. */
  readonly premiseRev: number;
  /** The pull request's head DevHub read at release; absent: no pull request. */
  readonly head?: string;
  /**
   * The task was read in a state of the step since: the approval is in
   * use, and leaving every state of the step consumes it.
   */
  readonly entered?: true;
}

/**
 * The approvals after a reading of `task`'s workflow (docs/orchestrator.md,
 * "Workflows"): a step whose state the task is in now is `entered`; one
 * entered before and whose state it is no longer in is consumed (gone).
 * `steps`: the steps of the state the task is in now (its `approval`), or
 * empty; undefined: the reading did not decide, nothing changes.
 */
export function approvalsAfterReading(
  approvals: Task["approvals"],
  steps: readonly string[] | undefined,
): Task["approvals"] {
  if (approvals === undefined || steps === undefined) return approvals;
  const out: Record<string, TaskApproval> = {};
  for (const [step, one] of Object.entries(approvals)) {
    if (steps.includes(step)) out[step] = { ...one, entered: true };
    else if (one.entered !== true) out[step] = one;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/** The watch's last verdict on a task's member (`Task.waitVerdict`). */
export interface WaitVerdictRecord {
  readonly verdict: "background" | "foreground" | "progress" | "unclear";
  readonly agentId: string;
  readonly at: number;
  /**
   * A BACKGROUND or FOREGROUND verdict on a running turn: DevHub
   * interrupted it (its background work is never stopped).
   */
  readonly interrupted?: true;
}

/**
 * The watch's last verdict in words, as `task show`, the popover and the
 * task's page say it: 「待機判定: BACKGROUND 10:12 — 番を中断」.
 * `clock`: the time as the reader writes it.
 */
export function waitVerdictWords(
  verdict: Pick<WaitVerdictRecord, "verdict" | "at" | "interrupted">,
  clock: (at: number) => string,
): string {
  const interrupted = verdict.interrupted === true ? " — 番を中断" : "";
  return `待機判定: ${verdict.verdict.toUpperCase()} ${clock(verdict.at)}${interrupted}`;
}

/** Words for a task's member (`Task.instruction`). */
export interface TaskWords {
  /**
   * The person's (the task popover's composer), the leader's (`agent send`, its answers), or
   * DevHub's own notice (an escalation withdrawn at the re-check, direct talk
   * over, waiting stopped).
   */
  readonly from: "person" | "leader" | "devhub";
  readonly text: string;
  readonly at: number;
  /**
   * The person's pictures with the words: the paths of their copies in the
   * task's folder (`main/orchestrator/personPictures.ts`), sent as the
   * message's image blocks. Absent: none.
   */
  readonly pictures?: readonly string[];
}

/**
 * The person's answer to a task's escalation, for the leader
 * (`Task.escalationAnswers`): what they said and what stood when they
 * said it, kept as facts. The leader turn's event (`person.answered`) is
 * made of it when it is sent (`answeredEvent`), with the task's title and
 * agents as they are then.
 */
export interface EscalationAnswer {
  /** The escalation's number, or the board row's (`!N`). */
  readonly escalation: number;
  readonly at: number;
  /** The escalation's title (a row's first line), as it was answered. */
  readonly title: string;
  /** Its contact agent (`escalation new --agent`): the answer is for it. */
  readonly contact?: string;
  /** What they said: their words, the option they pressed, their pictures. */
  readonly answers: readonly AnswerWords[];
  /** "Yes": the recommendation taken — what to carry out. */
  readonly accepted?: { readonly recommendation: string };
  /** Its premise had moved when the answer came (how): it is withdrawn. */
  readonly premiseMoved?: readonly string[];
  /** The other open escalations the answer may settle. */
  readonly others?: readonly AnsweredOther[];
  /** Too many to list: the related ones follow in a message of their own. */
  readonly othersFollow?: true;
}

/** The person's words in an answer (`PersonWords`). */
export interface AnswerWords {
  readonly text: string;
  /** The quick reply pressed, when it was one of the question's options. */
  readonly option?: string;
  /** Their pictures' paths in the escalation's folder. */
  readonly pictures?: readonly string[];
}

/** Another open escalation, as an answer names it (`OtherEscalation`). */
export interface AnsweredOther {
  readonly id: number;
  /** Its task (`Escalation.taskId`). */
  readonly taskId: number;
  readonly title: string;
}

/** A member stopped at a usage limit (`Task.usageWait`). */
export interface UsageWait {
  /** The CLI at its limit (`claude`, `codex`). */
  readonly cli: string;
  /** The agent that stopped. */
  readonly agentId: string;
  /** The stop: its turn end in the agent's conversation. */
  readonly entry: string;
  /** When the limit resets (epoch ms); absent: nothing said when. */
  readonly resetsAt?: number;
  /** When DevHub first saw the stop. */
  readonly since: number;
}

/** What a close or a drop's cleanup ends in: the task closed, or dropped. */
export type CleanupWhat = "完了" | "外す";

/**
 * A close or drop decided (`Task.cleanupHold`), and what its cleanup
 * stopped at, if anything.
 */
export interface CleanupHold {
  /** What it was for: the close (完了), or the drop (外す). */
  readonly what: CleanupWhat;
  /** Why it was decided, in words (`マスターの「完了」`, `ワークフローが完了`). */
  readonly why: string;
  /** The close's note, kept for the close (`Task.done.note`). */
  readonly note?: string;
  /**
   * What was left, a line per worktree and per thing: `git status` lines,
   * commits not pushed. What `task cleanup --discard` would discard.
   * Empty: nothing held it (yet): the cleanup runs.
   */
  readonly leftovers: readonly string[];
  /** When it was decided, or when the cleanup last stopped at its leftovers. */
  readonly at: number;
  /**
   * The person deleted only the task (「タスクを削除」,
   * `main/shell/taskDeletion.ts`): its agents are stopped and its
   * worktrees kept, never read for leftovers nor removed — by this
   * cleanup and by every one run again for the decision (a retry, the
   * next pass).
   */
  readonly keepWorktrees?: true;
}

/**
 * Task `task`'s cleanup held at work left in its worktrees (the leader's
 * to settle: `task cleanup`); undefined: none — not decided, or decided and
 * running (`Task.cleanupHold`).
 */
export function cleanupHeld(task: {
  readonly cleanupHold?: CleanupHold;
}): CleanupHold | undefined {
  const hold = task.cleanupHold;
  return hold !== undefined && hold.leftovers.length > 0 ? hold : undefined;
}

/** A start that failed to launch, and why. */
export interface StartFailure {
  readonly at: number;
  readonly verb: string;
  readonly reason: string;
  /** How many in a row. */
  readonly count: number;
}

/**
 * A start as the leader typed it (`agent new --task`, `issue assign --task`,
 * `agent resume`): the command, whole, carried out by `run_background` when
 * its limit allows. Never kept: a restart forgets it, and the loop asks again.
 */
export interface StartCommand {
  readonly verb: "agent-new" | "issue-assign" | "agent-resume" | "agent-send";
  /** The `devhub --tell` command, parsed, every flag in it. */
  readonly command: Readonly<Record<string, unknown>>;
  /**
   * What the command settled when it was typed — the folder of an Issue's
   * branch, the Workspace of a new agent — so that only the launch waits.
   */
  readonly prepared?: Readonly<Record<string, unknown>>;
  /** Who asked (`TellCaller`): the command runs as theirs. */
  readonly caller?: Readonly<Record<string, unknown>>;
}

/** Pictures' paths as kept: a list of strings, none empty; else none. */
export function picturesFrom(value: unknown): {
  readonly pictures?: readonly string[];
} {
  if (!Array.isArray(value)) return {};
  const paths = value.filter(
    (one): one is string => typeof one === "string" && one !== "",
  );
  return paths.length === 0 ? {} : { pictures: paths };
}

function wordsFrom(value: unknown): Pick<Task, "instruction"> {
  if (!Array.isArray(value)) return {};
  const words = value.flatMap((one): TaskWords[] =>
    isRecord(one) &&
    (one["from"] === "person" ||
      one["from"] === "leader" ||
      one["from"] === "devhub") &&
    typeof one["text"] === "string" &&
    typeof one["at"] === "number"
      ? [
          {
            from: one["from"],
            text: one["text"],
            at: one["at"],
            ...picturesFrom(one["pictures"]),
          },
        ]
      : [],
  );
  return words.length === 0 ? {} : { instruction: words };
}

function waitVerdictFrom(value: unknown): Pick<Task, "waitVerdict"> {
  if (
    !isRecord(value) ||
    typeof value["agentId"] !== "string" ||
    typeof value["at"] !== "number" ||
    !["background", "foreground", "progress", "unclear"].includes(
      String(value["verdict"]),
    )
  )
    return {};
  return {
    waitVerdict: {
      verdict: value["verdict"] as WaitVerdictRecord["verdict"],
      agentId: value["agentId"],
      at: value["at"],
      ...(value["interrupted"] === true ? { interrupted: true as const } : {}),
    },
  };
}

/**
 * A task's answers waiting for the leader, read back. One that does not
 * read is the person's answer lost: the file is refused, never read
 * without it (`answerFrom`).
 */
function escalationAnswersFrom(
  value: unknown,
  where: string,
): Pick<Task, "escalationAnswers"> {
  if (value === undefined) return {};
  if (!Array.isArray(value))
    refuse(`${where}'s answers for the leader are not a list.`);
  const answers = value.map((one: unknown, at: number) => {
    const read = answerFrom(one);
    if (read === undefined)
      refuse(
        `${where}'s answer ${String(at + 1)} for the leader does not read: ${JSON.stringify(one)}.`,
      );
    return read;
  });
  return answers.length === 0 ? {} : { escalationAnswers: answers };
}

/** One answer for the leader as kept (`EscalationAnswer`); undefined: it does not read. */
export function answerFrom(value: unknown): EscalationAnswer | undefined {
  if (
    !isRecord(value) ||
    typeof value["escalation"] !== "number" ||
    typeof value["at"] !== "number" ||
    typeof value["title"] !== "string" ||
    !Array.isArray(value["answers"])
  )
    return undefined;
  const answers: AnswerWords[] = [];
  for (const one of value["answers"]) {
    if (!isRecord(one) || typeof one["text"] !== "string") return undefined;
    answers.push({
      text: one["text"],
      ...(typeof one["option"] === "string" ? { option: one["option"] } : {}),
      ...picturesFrom(one["pictures"]),
    });
  }
  const others: AnsweredOther[] = [];
  if (value["others"] !== undefined) {
    if (!Array.isArray(value["others"])) return undefined;
    for (const one of value["others"]) {
      if (
        !isRecord(one) ||
        typeof one["id"] !== "number" ||
        typeof one["taskId"] !== "number" ||
        typeof one["title"] !== "string"
      )
        return undefined;
      others.push({
        id: one["id"],
        taskId: one["taskId"],
        title: one["title"],
      });
    }
  }
  const accepted = value["accepted"];
  const moved = value["premiseMoved"];
  return {
    escalation: value["escalation"],
    at: value["at"],
    title: value["title"],
    ...(typeof value["contact"] === "string"
      ? { contact: value["contact"] }
      : {}),
    answers,
    ...(isRecord(accepted) && typeof accepted["recommendation"] === "string"
      ? { accepted: { recommendation: accepted["recommendation"] } }
      : {}),
    ...(Array.isArray(moved)
      ? {
          premiseMoved: moved.filter(
            (one): one is string => typeof one === "string",
          ),
        }
      : {}),
    ...(value["others"] === undefined ? {} : { others }),
    ...(value["othersFollow"] === true ? { othersFollow: true as const } : {}),
  };
}

/** A usage wait read back; undefined when it does not read. */
function usageWaitFrom(value: unknown): { usageWait?: UsageWait } {
  if (!isRecord(value)) return {};
  const { cli, agentId, entry, resetsAt, since } = value;
  if (
    typeof cli !== "string" ||
    typeof agentId !== "string" ||
    typeof entry !== "string" ||
    typeof since !== "number" ||
    !(resetsAt === undefined || typeof resetsAt === "number")
  )
    return {};
  return {
    usageWait: {
      cli,
      agentId,
      entry,
      since,
      ...(resetsAt === undefined ? {} : { resetsAt }),
    },
  };
}

/** A cleanup's hold read back; undefined when it does not read. */
function cleanupHoldFrom(value: unknown): { cleanupHold?: CleanupHold } {
  if (!isRecord(value)) return {};
  const { what, why, note, leftovers, at, keepWorktrees } = value;
  if (
    (what !== "完了" && what !== "外す") ||
    typeof why !== "string" ||
    typeof at !== "number" ||
    !(keepWorktrees === undefined || keepWorktrees === true) ||
    !(note === undefined || typeof note === "string") ||
    !Array.isArray(leftovers) ||
    !leftovers.every((one) => typeof one === "string")
  )
    return {};
  return {
    cleanupHold: {
      what,
      why,
      ...(note === undefined ? {} : { note }),
      leftovers: leftovers as string[],
      at,
      ...(keepWorktrees === true ? { keepWorktrees: true as const } : {}),
    },
  };
}

/** A start failure read back; undefined when it does not read. */
function startFailureFrom(value: unknown): { startFailure?: StartFailure } {
  if (!isRecord(value)) return {};
  const { verb, at, reason, count } = value;
  if (
    typeof verb !== "string" ||
    typeof at !== "number" ||
    typeof reason !== "string"
  )
    return {};
  return {
    startFailure: {
      at,
      verb,
      reason,
      count: typeof count === "number" && count >= 1 ? count : 1,
    },
  };
}

export const REQUEST_LIMIT = 20_000;
export const TASK_AGENTS_MAX = 8;
export const TASK_SESSIONS_MAX = 10;
export const SCOPES_MAX = 16;

function refuse(message: string): never {
  throw new EscalationError(message);
}

/**
 * Escalations by their task, each list in the order given (oldest first):
 * made once by a pass that asks of every task (the book, the invariant's
 * reading, the board), so the pass is linear rather than every task times
 * every escalation. Made and dropped with the pass; never kept.
 */
export function escalationsByTask(
  escalations: readonly Escalation[],
): ReadonlyMap<number, readonly Escalation[]> {
  const byTask = new Map<number, Escalation[]>();
  for (const one of escalations) {
    const list = byTask.get(one.taskId);
    if (list === undefined) byTask.set(one.taskId, [one]);
    else list.push(one);
  }
  return byTask;
}

// --- checking ---------------------------------------------------------------

export function checkEstimate(text: string): Estimate {
  const upper = text.trim().toUpperCase();
  if (!(ESTIMATES as readonly string[]).includes(upper))
    refuse(
      `--estimate には S、M、L を渡してください (0.5、1、2 単位。1 単位はエージェントで約 2 時間)。${JSON.stringify(text)} は使えません。`,
    );
  return upper as Estimate;
}

/** Each once, normalized, at most `SCOPES_MAX`. */
export function checkScopes(scopes: readonly string[]): readonly string[] {
  const kept: string[] = [];
  for (const one of scopes.map(normalizeScope))
    if (!kept.includes(one)) kept.push(one);
  if (kept.length > SCOPES_MAX)
    refuse(`--scope はタスクに ${String(SCOPES_MAX)} 個までです。`);
  return kept;
}

function openOnly(task: Task): void {
  if (task.done !== undefined)
    refuse(
      `%${String(task.id)} は完了しています。新しい作業は新しいタスクにしてください。`,
    );
}

/** What a decision rests on moved: counted (`rev`). */
export function bumped(task: Task, now: number): Task {
  return { ...task, rev: task.rev + 1, updatedAt: now };
}

/** Its substance moved: a plan edit and a question's premise both count it. */
export function substantive(task: Task, now: number): Task {
  return { ...bumped(task, now), premiseRev: task.premiseRev + 1 };
}

// --- what can happen to one ---------------------------------------------------

export interface NewTask {
  readonly title: string;
  /** Its controlling Issue's URL (`Task.issue`): given here or never. */
  readonly issue?: string;
  readonly request?: string;
  readonly estimate?: Estimate;
  readonly scope?: readonly string[];
  readonly ephemeral?: true;
  /** A request's tracking task (`Task.tracking`). */
  readonly tracking?: true;
}

/**
 * A GitHub Issue's URL, as a task keeps it (`https://github.com/o/r/issues/n`);
 * anything else is refused, naming what it is.
 */
export function checkIssueUrl(url: string): string {
  const item = parseGitHubItemUrl(url);
  if (item === undefined)
    refuse(
      `${JSON.stringify(url)} は GitHub の Issue の URL ではありません。タスクの Issue は https://github.com/<owner>/<repo>/issues/<n> です。タスクがリンクするのは、その Issue とその Issue の pull request だけです。`,
    );
  if (item.kind === "pull")
    refuse(
      `${url} は pull request で、Issue ではありません。タスクは Issue のために作り (task new --issue <Issue>)、pull request は task link で付けます (GitHub が Issue に関連付けたものは DevHub も付けます)。Issue のない pull request なら、先に Issue を作り (gh issue create)、pull request でそれを閉じてください (Fixes #n)。`,
    );
  return gitHubItemUrl(item);
}

/** A GitHub pull request's URL, as a task keeps it; anything else refused. */
export function checkPullUrl(url: string): string {
  const item = parseGitHubItemUrl(url);
  if (item === undefined || item.kind !== "pull")
    refuse(
      `${JSON.stringify(url)} は GitHub の pull request の URL ではありません。タスクの pull request は https://github.com/<owner>/<repo>/pull/<n> です。`,
    );
  return gitHubItemUrl(item);
}

/** Whether two URLs name one Issue or pull request. */
export function sameCard(a: string, b: string): boolean {
  const key = cardKey(a);
  return key !== undefined && key === cardKey(b);
}

/**
 * The title of the tracking task made for escalation `title`
 * (`Task.tracking`): 「… を追跡」, at most a title long.
 */
export function trackingTitle(title: string): string {
  const subject = title.trim();
  const tail = " を追跡";
  const room = TITLE_LIMIT - [...tail].length;
  const cut = [...subject];
  return `${cut.length > room ? `${cut.slice(0, room - 1).join("")}…` : subject}${tail}`;
}

export function createTask(id: number, request: NewTask, now: number): Task {
  const scope = checkScopes(request.scope ?? []);
  return {
    id,
    title: checkTitle(request.title, "タスク"),
    rev: 1,
    premiseRev: 1,
    ...(request.estimate === undefined ? {} : { estimate: request.estimate }),
    ...(scope.length === 0 ? {} : { scope }),
    ...(request.ephemeral === true ? { ephemeral: true as const } : {}),
    ...(request.tracking === true ? { tracking: true as const } : {}),
    ...(request.issue === undefined
      ? {}
      : { issue: checkIssueUrl(request.issue) }),
    pulls: [],
    agents: [],
    createdAt: now,
    updatedAt: now,
    ...(request.request === undefined
      ? {}
      : {
          request: {
            text: checkMarkdown(request.request, "依頼").slice(
              0,
              REQUEST_LIMIT,
            ),
            at: now,
          },
        }),
  };
}

export interface TaskEdit {
  readonly title?: string;
  readonly estimate?: Estimate;
  /** Replaces the scope; `[]` clears it. */
  readonly scope?: readonly string[];
}

export function editTask(task: Task, edit: TaskEdit, now: number): Task {
  if (
    edit.title === undefined &&
    edit.estimate === undefined &&
    edit.scope === undefined
  )
    refuse(
      "task edit には --title、--estimate、--scope のどれかを付けてください (期限は task deadline、辺は task after / task before)。",
    );
  let next: Task = task;
  let moved = false;
  // The title and the scope are its substance; the estimate is the plan's.
  let substance = false;
  if (edit.title !== undefined) {
    const title = checkTitle(edit.title, "タスク");
    substance ||= title !== task.title;
    next = { ...next, title };
  }
  if (edit.estimate !== undefined) {
    moved ||= edit.estimate !== task.estimate;
    next = { ...next, estimate: edit.estimate };
  }
  if (edit.scope !== undefined) {
    const scope = checkScopes(edit.scope);
    substance ||= JSON.stringify(scope) !== JSON.stringify(task.scope ?? []);
    const { scope: _scope, ...rest } = next;
    next = scope.length === 0 ? rest : { ...rest, scope };
  }
  return substance
    ? substantive(next, now)
    : moved
      ? bumped(next, now)
      : { ...next, updatedAt: now };
}

/** Its own deadline set (with its frozen denominators), or taken away. */
export function setDeadline(
  task: Task,
  deadline: Deadline | undefined,
  now: number,
): Task {
  openOnly(task);
  const { deadline: _old, ...rest } = task;
  return bumped(deadline === undefined ? rest : { ...rest, deadline }, now);
}

/**
 * Its pull requests, as DevHub read them related to its Issue (`pulls`,
 * by URL): attached and detached to match. Its substance when they moved;
 * the same task when they did not. A task with no Issue has none.
 */
export function syncPulls(
  task: Task,
  pulls: readonly string[],
  now: number,
): Task {
  if (task.issue === undefined && pulls.length > 0)
    refuse(
      `%${String(task.id)} には Issue がありません。タスクの pull request はその Issue のものです。`,
    );
  const next: string[] = [];
  for (const one of pulls.map(checkPullUrl))
    if (!next.some((each) => sameCard(each, one))) next.push(one);
  const same =
    next.length === task.pulls.length &&
    next.every((one) => task.pulls.some((each) => sameCard(each, one)));
  return same ? task : substantive({ ...task, pulls: next }, now);
}

/**
 * `task link T <pr>`: a pull request of T's work, attached to its record.
 * The record is the fact: nothing asks whether GitHub relates the pull
 * request to the Issue (GitHub has no API to make that relation,
 * statiolake/project-items#252).
 */
export function linkPull(task: Task, pull: string, now: number): Task {
  openOnly(task);
  const url = checkPullUrl(pull);
  if (task.issue === undefined)
    refuse(
      `%${String(task.id)} には Issue がないので、pull request もありません。タスクの pull request はその Issue の作業のもので、Issue はタスクを作るときに渡します (task new --issue <Issue>)。この pull request の Issue のタスクを作るか、先に Issue を作ってください (gh issue create)。`,
    );
  if (task.pulls.some((one) => sameCard(one, url))) return task;
  return syncPulls(task, [...task.pulls, url], now);
}

/** `task unlink T <pr>`: a pull request taken off T's record; refused for one not on it. */
export function unlinkPull(task: Task, pull: string, now: number): Task {
  openOnly(task);
  const url = checkPullUrl(pull);
  if (!task.pulls.some((one) => sameCard(one, url)))
    refuse(
      `${url} は %${String(task.id)} の pull request ではありません。何も変えていません。`,
    );
  return syncPulls(
    task,
    task.pulls.filter((one) => !sameCard(one, url)),
    now,
  );
}

/**
 * A task's agents, at most `TASK_AGENTS_MAX`, the oldest dropped first —
 * never its primary (`primary`), which stays while it is the primary.
 */
function keptAgents(
  agents: readonly TaskAgent[],
  primary: string | undefined,
): readonly TaskAgent[] {
  let over = agents.length - TASK_AGENTS_MAX;
  if (over <= 0) return agents;
  return agents.filter((one) => {
    if (over <= 0 || one.agentId === primary) return true;
    over -= 1;
    return false;
  });
}

/** How an agent is bound to a task: its primary member, or a secondary one. */
export type TaskRole = "primary" | "secondary";

/**
 * An agent bound (or bound again: its entry is brought to the end) as
 * `role`: `primary` makes it the task's primary (`Task.primary`; the one
 * before stays, secondary), `secondary` leaves the primary as it is —
 * none included. Never chosen for the caller (the CLI requires the role).
 */
export function bindAgent(
  task: Task,
  agent: { readonly agentId: string; readonly name: string },
  now: number,
  role: TaskRole,
): Task {
  openOnly(task);
  const earlier = task.agents.find((one) => one.agentId === agent.agentId);
  const entry: TaskAgent = earlier ?? {
    agentId: agent.agentId,
    name: agent.name,
    sessions: [],
    boundAt: now,
  };
  const {
    stoppedAt: _stopped,
    sessionGone: _gone,
    folderGone: _folder,
    ...live
  } = entry;
  // An agent on the task: the start that failed is answered.
  const { startFailure: _failure, primary: was, ...open } = task;
  const primary = role === "primary" ? agent.agentId : was;
  return {
    ...open,
    agents: keptAgents(
      [...task.agents.filter((one) => one.agentId !== agent.agentId), live],
      primary,
    ),
    ...(primary === undefined ? {} : { primary }),
    updatedAt: now,
  };
}

/**
 * The agent `agentId` going on with the conversation of the task's entry
 * `was` (`agent resume`, a switch of model or profile): the same agent
 * under a new id — the entry takes the new id in its place, its sessions,
 * its history and its role kept (the primary stays the primary), never
 * an entry beside the old one. The same as `bindAgent` (secondary) when
 * `was` is no entry of the task.
 */
export function succeedAgent(
  task: Task,
  was: string,
  agent: { readonly agentId: string; readonly name: string },
  now: number,
): Task {
  openOnly(task);
  const old = task.agents.find((one) => one.agentId === was);
  if (old === undefined) return bindAgent(task, agent, now, "secondary");
  const {
    stoppedAt: _stopped,
    sessionGone: _gone,
    folderGone: _folder,
    ...kept
  } = old;
  const entry: TaskAgent = { ...kept, agentId: agent.agentId };
  const { startFailure: _failure, ...open } = task;
  return {
    ...open,
    agents: [
      ...task.agents.filter(
        (one) => one.agentId !== was && one.agentId !== agent.agentId,
      ),
      entry,
    ],
    ...(task.primary === was ? { primary: agent.agentId } : {}),
    updatedAt: now,
  };
}

/**
 * `task primary T <agent>`: `agentId`, one of its agents, made its primary
 * (the one before stays, secondary). Refused for one not bound to it,
 * saying which are.
 */
export function choosePrimary(task: Task, agentId: string, now: number): Task {
  openOnly(task);
  if (!task.agents.some((one) => one.agentId === agentId))
    refuse(
      `エージェント ${agentId} は %${String(task.id)} に付いていません。タスクのエージェント: ${
        task.agents.length === 0
          ? "なし (agent new --task " +
            String(task.id) +
            " --primary … で始めてください)"
          : task.agents
              .map((one) => `${one.agentId.slice(0, 8)} (${one.name})`)
              .join(", ")
      }。`,
    );
  if (task.primary === agentId) return task;
  return { ...task, primary: agentId, updatedAt: now };
}

/**
 * `task`'s entries that are provably an earlier copy of another: stopped,
 * and its conversation (its last session) one a later entry went on with
 * (that entry's sessions hold it) — the same agent superseded by a resume
 * under a new id that was bound beside it instead of in its place. Dropped,
 * its role going to the entry that took its conversation. Anything else
 * is the leader's to close (`task unbind`). The same task when none is.
 */
export function withoutSuperseded(task: Task): Task {
  let primary = task.primary;
  const agents = task.agents.filter((one, at) => {
    const last = one.sessions.at(-1);
    if (one.stoppedAt === undefined || last === undefined) return true;
    const later = task.agents
      .slice(at + 1)
      .find(
        (other) =>
          other.agentId !== one.agentId && other.sessions.includes(last),
      );
    if (later === undefined) return true;
    if (primary === one.agentId) primary = later.agentId;
    return false;
  });
  if (agents.length === task.agents.length) return task;
  const { primary: _was, ...rest } = task;
  return {
    ...rest,
    agents,
    ...(primary === undefined ? {} : { primary }),
  };
}

/** The task's primary member and the others bound to it (`primaryOf`). */
export interface TaskAgentPick {
  readonly agent: TaskAgent;
  /** The task's other agents among those it chose from, latest first. */
  readonly others: readonly TaskAgent[];
}

/**
 * The one agent a task names when its member is wanted (`agent resume %T`,
 * `agent send %T`, its events, the master's words, a stall's nudge): its
 * primary (`Task.primary`), never another — none recorded is none.
 * `among` narrows it (the ones open now, for a message): a primary it
 * does not allow is none. Undefined: no primary, or not allowed.
 */
export function primaryOf(
  task: Task,
  among: (agent: TaskAgent) => boolean = () => true,
): TaskAgentPick | undefined {
  const agent = task.agents.find((one) => one.agentId === task.primary);
  if (agent === undefined || !among(agent)) return undefined;
  return {
    agent,
    others: [...task.agents].reverse().filter((one) => one !== agent),
  };
}

/**
 * The entry of `agentId` with the person's direct talk started at `since`,
 * or ended (undefined); the same task when it is not bound, or nothing
 * moved. Not a change of the task's substance: no `rev`, no `premiseRev`.
 */
export function withDirectTalk(
  task: Task,
  agentId: string,
  since: number | undefined,
): Task {
  const entry = task.agents.find((one) => one.agentId === agentId);
  if (entry === undefined || entry.directTalk === since) return task;
  return {
    ...task,
    agents: task.agents.map((one) => {
      if (one.agentId !== agentId) return one;
      const { directTalk: _gone, ...rest } = one;
      void _gone;
      return since === undefined ? rest : { ...rest, directTalk: since };
    }),
  };
}

/** The entry of `agentId`, with a turn of its work started or ended at `now`. */
export function markWorked(task: Task, agentId: string, now: number): Task {
  if (!task.agents.some((one) => one.agentId === agentId)) return task;
  return {
    ...task,
    agents: task.agents.map((one) =>
      one.agentId === agentId ? { ...one, workedAt: now } : one,
    ),
  };
}

/**
 * The agent taken off the task; the primary taken off leaves none (never
 * another chosen for the leader: `start_member` asks it).
 */
export function unbindAgent(task: Task, agentId: string, now: number): Task {
  if (!task.agents.some((one) => one.agentId === agentId))
    refuse(`エージェント ${agentId} は %${String(task.id)} に付いていません。`);
  const { primary, ...rest } = task;
  return {
    ...rest,
    agents: task.agents.filter((one) => one.agentId !== agentId),
    ...(primary === undefined || primary === agentId ? {} : { primary }),
    updatedAt: now,
  };
}

export function completeTask(
  task: Task,
  note: string | undefined,
  now: number,
): Task {
  openOnly(task);
  const checked = checkNote(note);
  // The loop's fields go with it: a done task is sent nothing.
  // Nor is it pinned: there is nothing left to push through.
  // Its priority goes too: only open tasks hold one.
  const {
    instruction: _instruction,
    escalationAnswers: _answers,
    startFailure: _failure,
    usageWait: _usage,
    cleanupHold: _hold,
    waitVerdict: _wait,
    pinned: _pinned,
    priority: _priority,
    approvals: _approvals,
    placed: _placed,
    suppressed: _suppressed,
    ...rest
  } = task;
  return substantive(
    {
      ...rest,
      done: { at: now, ...(checked === undefined ? {} : { note: checked }) },
    },
    now,
  );
}

/** A managed agent open now, as the store's `observe` reads it. */
export interface LiveTaskAgent {
  readonly agentId: string;
  readonly name: string;
  readonly named: boolean;
  readonly profileId: string;
  readonly kind: string;
  /** The model it was given over its profile's own (`agentModel.ts`). */
  readonly model?: string;
  /** What its session says it runs on now (`sessionRuns`); GUI only. */
  readonly runs?: SessionRuns;
  readonly presentation: "gui" | "tui";
  readonly machine: string;
  readonly folder: string;
  readonly branch?: string;
  /** The session its CLI runs, when known. */
  readonly session?: string;
}

/**
 * Whether the task's agent record `entry` takes `agent` now — the one rule
 * for who a record is, read by `TaskStore.observe`, the adoption of a GUI
 * agent (`main/shell/workAgents.ts`), the terminal that holds a task
 * (`terminalAgentOf`) and the agents followed as a task's
 * (`liveWorkAgents`): `named`, the agent it names; `continues`, while the
 * agent it names is not open (`isOpen`), one going on with the session the
 * record resumes (its last) — never with one of its earlier sessions.
 */
export function recordTakes(
  entry: { readonly agentId: string; readonly sessions: readonly string[] },
  agent: { readonly id: string; readonly session?: string | undefined },
  isOpen: (agentId: string) => boolean,
): "named" | "continues" | undefined {
  if (entry.agentId === agent.id) return "named";
  if (
    agent.session !== undefined &&
    !isOpen(entry.agentId) &&
    entry.sessions.at(-1) === agent.session
  )
    return "continues";
  return undefined;
}

/**
 * An open agent as presence reads it (`presenceOf`): one roster, built in
 * one place (`AppController.liveAgents`), for the loop, the terminal a task
 * holds, the wire and `agent send` alike.
 */
export interface PresenceAgent {
  readonly id: string;
  readonly presentation: "gui" | "tui";
  /** Under the orchestrator's management (a GUI agent's Manage). */
  readonly managed?: boolean;
  /** Its profile's CLI (`claude`, `codex`, `opencode`, …). */
  readonly kind?: string;
  /** The CLI session it runs, as the session-meta keeper knows it. */
  readonly session?: string;
}

/**
 * How the orchestrator follows an open agent: `followed`, a managed GUI
 * agent of a followed kind (not the orchestrator itself); `terminal`, any
 * terminal (`turnReadable`: nothing of its turns is read); `unfollowed`,
 * the rest — a GUI agent not managed, or of a kind not followed.
 */
export type Follow = "followed" | "terminal" | "unfollowed";

export function followOf(
  agent: PresenceAgent,
  orchestrator: string | undefined,
): Follow {
  if (agent.presentation !== "gui") return "terminal";
  return agent.managed === true &&
    FOLLOWED_KINDS.has(agent.kind ?? "") &&
    agent.id !== orchestrator
    ? "followed"
    : "unfollowed";
}

/**
 * Where a task's agent record stands now, read off the roster alone
 * (`recordTakes`): `closed`, no open agent is the record's; `open`, the
 * agent that is — the one it names, or one going on with the session it
 * resumes — and how it is followed. Derived every time, never kept: no
 * save, no observe, no restart changes it.
 */
export type Presence<A extends PresenceAgent = PresenceAgent> =
  | { readonly kind: "closed" }
  | { readonly kind: "open"; readonly agent: A; readonly follow: Follow };

export function presenceOf<A extends PresenceAgent>(
  record: { readonly agentId: string; readonly sessions: readonly string[] },
  roster: readonly A[],
  orchestrator: string | undefined,
): Presence<A> {
  const isOpen = (id: string) => roster.some((one) => one.id === id);
  let continuing: A | undefined;
  for (const agent of roster) {
    const takes = recordTakes(record, agent, isOpen);
    if (takes === "named")
      return { kind: "open", agent, follow: followOf(agent, orchestrator) };
    if (takes === "continues") continuing ??= agent;
  }
  return continuing === undefined
    ? { kind: "closed" }
    : {
        kind: "open",
        agent: continuing,
        follow: followOf(continuing, orchestrator),
      };
}

/**
 * The open task whose agent record takes the agent `agentId` now — the one
 * answer to "which task is this agent's", read by every reader of a task's
 * agents (`OrchestratorService`, `TaskStore.taskOfAgent`): a record that
 * names it (open or not), else one whose presence (`presenceOf`, over
 * `roster`) is it — an agent going on with the session the record resumes,
 * the agent the record names not open. A name beats a continuation, in
 * whichever task either is.
 */
export function taskTaking<
  T extends {
    readonly done?: unknown;
    readonly agents: readonly {
      readonly agentId: string;
      readonly sessions: readonly string[];
    }[];
  },
>(
  tasks: readonly T[],
  agentId: string,
  roster: readonly PresenceAgent[],
): T | undefined {
  const open = tasks.filter((task) => task.done === undefined);
  return (
    open.find((task) => task.agents.some((one) => one.agentId === agentId)) ??
    open.find((task) =>
      task.agents.some((record) => {
        const presence = presenceOf(record, roster, undefined);
        return presence.kind === "open" && presence.agent.id === agentId;
      }),
    )
  );
}

/**
 * The agent record of `task` that takes the agent `agentId` now
 * (`taskTaking`'s rule): the one naming it, else the one whose presence it
 * is. What a write keyed by the record (direct talk) goes to, before a
 * save's observe takes the record to the agent.
 */
export function recordTaking<
  R extends { readonly agentId: string; readonly sessions: readonly string[] },
>(
  task: { readonly agents: readonly R[] },
  agentId: string,
  roster: readonly PresenceAgent[],
): R | undefined {
  return (
    task.agents.find((one) => one.agentId === agentId) ??
    task.agents.find((record) => {
      const presence = presenceOf(record, roster, undefined);
      return presence.kind === "open" && presence.agent.id === agentId;
    })
  );
}

/**
 * Every open agent of `roster` by the open task that takes it
 * (`taskTaking`), read once for a whole moment: what `agentsTaken` is for
 * one task.
 */
export function agentsByTask<
  A extends PresenceAgent,
  T extends {
    readonly id: number;
    readonly done?: unknown;
    readonly agents: readonly {
      readonly agentId: string;
      readonly sessions: readonly string[];
    }[];
  },
>(tasks: readonly T[], roster: readonly A[]): ReadonlyMap<number, A[]> {
  const out = new Map<number, A[]>();
  for (const agent of roster) {
    const task = taskTaking(tasks, agent.id, roster);
    if (task === undefined) continue;
    const list = out.get(task.id);
    if (list === undefined) out.set(task.id, [agent]);
    else list.push(agent);
  }
  return out;
}

/**
 * The open agents of `roster` that open task `task` takes now
 * (`taskTaking`, so an agent is never two tasks'): what a task's turns,
 * questions and work are read off.
 */
export function agentsTaken<
  A extends PresenceAgent,
  T extends {
    readonly id: number;
    readonly done?: unknown;
    readonly agents: readonly {
      readonly agentId: string;
      readonly sessions: readonly string[];
    }[];
  },
>(task: T, tasks: readonly T[], roster: readonly A[]): A[] {
  if (task.done !== undefined) return [];
  return roster.filter(
    (agent) => taskTaking(tasks, agent.id, roster)?.id === task.id,
  );
}

/**
 * Who holds a task now, by the presence of its records (`presenceOf`):
 * `terminal`, a terminal is one of its agents (any record, not only the
 * member: nothing of it is read, so nothing else is true of the task);
 * else its primary's record (`primaryOf`) — `live`, open, followed and
 * not stopping; `unfollowed`, open and not followed; `resumable`, closed
 * with a session of a kind that resumes; `sessionsNotRead`, closed while the
 * roster's sessions are not read yet (a launch, before the first save
 * reads them: an agent going on with its session would not be seen);
 * `none`, the rest. `record` is the member's record, its `agentId` the
 * open agent's when one goes on with its session.
 */
export type Holder<A extends PresenceAgent = PresenceAgent> =
  | { readonly kind: "terminal"; readonly agent: A }
  | { readonly kind: "live"; readonly agent: A; readonly record: TaskAgent }
  | {
      readonly kind: "unfollowed";
      readonly agent: A;
      readonly record: TaskAgent;
    }
  | { readonly kind: "resumable"; readonly record: TaskAgent }
  | { readonly kind: "sessionsNotRead"; readonly record: TaskAgent }
  | { readonly kind: "none" };

export function holderOf<
  A extends PresenceAgent & { readonly stopping?: boolean },
>(
  task: Task,
  roster: readonly A[],
  orchestrator: string | undefined,
  sessionsRead: boolean,
): Holder<A> {
  for (const record of task.agents) {
    const presence = presenceOf(record, roster, orchestrator);
    if (presence.kind === "open" && presence.follow === "terminal")
      return { kind: "terminal", agent: presence.agent };
  }
  const picked = primaryOf(task)?.agent;
  if (picked === undefined) return { kind: "none" };
  const presence = presenceOf(picked, roster, orchestrator);
  if (presence.kind === "open") {
    const record =
      presence.agent.id === picked.agentId
        ? picked
        : { ...picked, agentId: presence.agent.id };
    if (presence.follow === "unfollowed")
      return { kind: "unfollowed", agent: presence.agent, record };
    return presence.agent.stopping === true
      ? { kind: "none" }
      : { kind: "live", agent: presence.agent, record };
  }
  if (!sessionsRead) return { kind: "sessionsNotRead", record: picked };
  if (picked.sessions.length > 0 && FOLLOWED_KINDS.has(picked.kind ?? ""))
    return { kind: "resumable", record: picked };
  return { kind: "none" };
}

/**
 * `task` with its stopped agent `agentId` recorded as running `session`, a
 * session its CLI no longer keeps (`TaskAgent.sessionGone`). The same task
 * when no entry of it is that agent on that session, or it says so already.
 */
export function withSessionGone(
  task: Task,
  agentId: string,
  session: string,
): Task {
  let moved = false;
  const agents = task.agents.map((entry) => {
    if (
      entry.agentId !== agentId ||
      entry.sessions.at(-1) !== session ||
      entry.sessionGone === session
    )
      return entry;
    moved = true;
    return { ...entry, sessionGone: session };
  });
  return moved ? { ...task, agents } : task;
}

/** One folder, however many slashes end it. */
function sameFolder(one: string, other: string): boolean {
  return one.replace(/\/+$/u, "") === other.replace(/\/+$/u, "");
}

/**
 * `task` with its stopped agent `agentId`'s folder recorded as found
 * (`TaskAgent.folderGone`): `gone`, a folder that is a file or of no one
 * clone, or undefined, a folder that serves. Only an entry that ran in
 * that folder takes it. The same task when nothing moved.
 */
export function withFolderGone(
  task: Task,
  agentId: string,
  folder: string,
  gone: FolderObstacle | undefined,
): Task {
  let moved = false;
  const agents = task.agents.map((entry) => {
    if (
      entry.agentId !== agentId ||
      entry.folder === undefined ||
      !sameFolder(entry.folder, folder) ||
      JSON.stringify(entry.folderGone) === JSON.stringify(gone)
    )
      return entry;
    moved = true;
    const { folderGone: _was, ...rest } = entry;
    return gone === undefined ? rest : { ...rest, folderGone: gone };
  });
  return moved ? { ...task, agents } : task;
}

/**
 * `entry` brought up to date with what is seen of it now (`live`, under its
 * id or continuing one of its sessions), or marked stopped when it is not
 * seen; the same entry when nothing moved.
 */
export function observedAgent(
  entry: TaskAgent,
  live: LiveTaskAgent | undefined,
  now: number,
): TaskAgent {
  if (live === undefined)
    return entry.stoppedAt !== undefined ? entry : { ...entry, stoppedAt: now };
  const sessions =
    live.session === undefined
      ? entry.sessions
      : [
          ...entry.sessions.filter((one) => one !== live.session),
          live.session,
        ].slice(-TASK_SESSIONS_MAX);
  const next: TaskAgent = {
    agentId: live.agentId,
    name: live.name,
    ...(live.named ? { named: true } : {}),
    profileId: live.profileId,
    kind: live.kind,
    ...(live.model === undefined ? {} : { model: live.model }),
    // A session that has not said yet (just resumed) keeps what it last said.
    ...((live.runs ?? entry.runs) === undefined
      ? {}
      : { runs: live.runs ?? entry.runs }),
    presentation: live.presentation,
    machine: live.machine,
    folder: live.folder,
    ...(live.branch === undefined ? {} : { branch: live.branch }),
    sessions,
    boundAt: entry.boundAt,
    seenAt: entry.seenAt ?? now,
    ...(entry.workedAt === undefined ? {} : { workedAt: entry.workedAt }),
    ...(entry.directTalk === undefined ? {} : { directTalk: entry.directTalk }),
  };
  const same =
    JSON.stringify({ ...entry, seenAt: 0 }) ===
      JSON.stringify({ ...next, seenAt: 0 }) &&
    entry.seenAt !== undefined &&
    now - entry.seenAt < 60 * 60_000;
  return same ? entry : { ...next, seenAt: now };
}

// --- on disk ------------------------------------------------------------------

/**
 * 10: each task records its primary member (`Task.primary`,
 * `migrateTasksV9`).
 * 7: the escalations, the ledger's rows to the person and the past alarms
 * are one store of escalations (`migrateTasksV6`).
 * 6: the person's answers waiting for the leader are facts, the event made
 * of them when it goes (`EscalationAnswer`); what the reader once took
 * from older shapes on every load is converted once instead (a direct
 * talk's escalation, the run-queue list, a met gate kept, an escalation
 * from before the kinds or the contact agent, `human.*` answers, a gate
 * past its time about each task it held). 5: what DevHub keeps for the main leader (a gate it took off, the links
 * it changed) is rows of the ledger, not lists of its own. 4: prompts and
 * alarms are rows of the ledger to the person, numbered on the board. 3: the ledger beside the tasks (`standings`). 2: the plan — no
 * stored status, gates and edges beside the tasks. An older file is
 * converted once on load (`model/taskMigration.ts`, `migrateTasksV1`,
 * `migrateTasksV2`, `migrateTasksV3`, `migrateTasksV4`, `migrateTasksV5`,
 * `migrateTasksV6`).
 */
export const TASKS_FILE_VERSION = 11;

export interface TasksFile {
  readonly version: typeof TASKS_FILE_VERSION;
  /** The numbers the next task and the next escalation (or row on the board) get. */
  readonly nextTask: number;
  readonly nextEscalation: number;
  /** The agent assigned to the Orchestrator row, when one is. */
  readonly orchestratorAgentId?: string;
  /** The DevHub version the leader last started on: a change is told to it. */
  readonly devhubVersion?: string;
  /**
   * When the last plan review (`timer.review_plan`) went to the orchestrator, epoch ms:
   * The plan review (`PLAN_REVIEW_EVERY_MS`, 30m) counts the next one from it, across launches.
   */
  readonly reviewedAt?: number;
  readonly tasks: readonly Task[];
  readonly escalations: readonly Escalation[];
  /**
   * The troubles (`model/troubles.ts`): DevHub said wrong, apart from
   * the escalations, numbered apart (`trouble N`).
   */
  readonly troubles?: readonly Trouble[];
  /** The number the next trouble gets. */
  readonly nextTrouble?: number;
  /** The plan's gates (`model/plan.ts`), numbered apart from the tasks. */
  readonly gates: readonly Gate[];
  readonly nextGate: number;
  /** The plan's edges: `to` after `from`. */
  readonly edges: readonly PlanEdge[];
  /** The gates deleted as empty, newest last (`withoutEmptyGates`). */
  readonly emptiedGates?: readonly EmptiedGate[];
  /**
   * The provenance of the sync with GitHub's "blocked by": the pairs of
   * Issues (blocked, blocker) last seen on both sides
   * (`model/issueDependencies.ts`). Only these cross a removal.
   */
  readonly issueDependencies?: readonly IssuePair[];
  /**
   * The ledger (`model/standing.ts`): every condition DevHub tells someone
   * about, about its subject, with how many times it was said.
   */
  readonly standings?: readonly Standing[];
  /**
   * The leader's memory (`model/leaderMemory.ts`): the lessons drawn from
   * the master's answers where the leader's stance and theirs parted, and
   * the person's own edits.
   */
  readonly lessons?: readonly MemoryLesson[];
  /** The main leader's context the memory was last given in (`memoryCheck`). */
  readonly memoryGiven?: MemoryGiven;
  /**
   * The last lesson reading for the memory that failed (`LessonFailure`):
   * shown in the person's view of the memory; gone with the next reading
   * that succeeds.
   */
  readonly lessonFailure?: LessonFailure;
}

export const EMPTY_TASKS: TasksFile = {
  version: TASKS_FILE_VERSION,
  nextTask: 1,
  nextEscalation: 1,
  tasks: [],
  escalations: [],
  gates: [],
  nextGate: 1,
  edges: [],
};

/**
 * A record's `folderGone`, when it is one; anything else is no record of
 * it (the resume asks again).
 */
function folderGoneFrom(
  value: unknown,
): { readonly folderGone: FolderObstacle } | Record<string, never> {
  if (!isRecord(value) || typeof value["folder"] !== "string") return {};
  const folder = value["folder"];
  if (value["kind"] === "folder_file")
    return { folderGone: { kind: "folder_file", folder } };
  const clones = value["clones"];
  if (
    value["kind"] === "clone_unknown" &&
    Array.isArray(clones) &&
    clones.every((one) => typeof one === "string")
  )
    return {
      folderGone: { kind: "clone_unknown", folder, clones: clones as string[] },
    };
  return {};
}

function agentFrom(value: unknown, where: string): TaskAgent {
  if (!isRecord(value)) refuse(`${where} is not an agent.`);
  const agentId = value["agentId"];
  const name = value["name"];
  if (typeof agentId !== "string" || agentId === "")
    refuse(`${where} has no agent id.`);
  const text = (key: string) =>
    typeof value[key] === "string" ? { [key]: value[key] } : {};
  const presentation = value["presentation"];
  return {
    agentId,
    name: typeof name === "string" ? name : agentId,
    ...(value["named"] === true ? { named: true } : {}),
    ...text("profileId"),
    ...text("kind"),
    ...text("model"),
    ...(() => {
      const runs = value["runs"];
      if (!isRecord(runs)) return {};
      const model = runs["model"];
      const effort = runs["effort"];
      if (typeof model !== "string" && typeof effort !== "string") return {};
      return {
        runs: {
          ...(typeof model === "string" ? { model } : {}),
          ...(typeof effort === "string" ? { effort } : {}),
        },
      };
    })(),
    ...(presentation === "gui" || presentation === "tui"
      ? { presentation }
      : {}),
    ...text("machine"),
    ...text("folder"),
    ...text("branch"),
    sessions: strings(value["sessions"], `${where}'s sessions`).slice(
      -TASK_SESSIONS_MAX,
    ),
    boundAt: finiteTime(value["boundAt"], `${where}'s binding`),
    ...(typeof value["seenAt"] === "number" ? { seenAt: value["seenAt"] } : {}),
    ...(typeof value["stoppedAt"] === "number"
      ? { stoppedAt: value["stoppedAt"] }
      : {}),
    ...text("sessionGone"),
    ...folderGoneFrom(value["folderGone"]),
    ...(typeof value["workedAt"] === "number"
      ? { workedAt: value["workedAt"] }
      : {}),
    ...(typeof value["directTalk"] === "number"
      ? { directTalk: value["directTalk"] }
      : {}),
  } as TaskAgent;
}

function taskFrom(value: unknown, index: number): Task {
  const where = `task ${String(index + 1)}`;
  if (!isRecord(value)) refuse(`${where} is not a task.`);
  const id = value["id"];
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1)
    refuse(`${where}'s id is not a positive whole number.`);
  if (typeof value["title"] !== "string") refuse(`${where} has no title.`);
  const agents = Array.isArray(value["agents"]) ? value["agents"] : [];
  const request = value["request"];
  const done = value["done"];
  const rev = value["rev"];
  const premiseRev = value["premiseRev"];
  const estimate = value["estimate"];
  const deadline = value["deadline"];
  const scope = strings(value["scope"], `${where}'s scope`);
  return {
    id,
    title: checkTitle(value["title"], "a task"),
    rev: typeof rev === "number" && Number.isInteger(rev) && rev >= 1 ? rev : 1,
    // Kept before the split: its rev, so the premises recorded then hold.
    premiseRev:
      typeof premiseRev === "number" &&
      Number.isInteger(premiseRev) &&
      premiseRev >= 1
        ? premiseRev
        : typeof rev === "number" && Number.isInteger(rev) && rev >= 1
          ? rev
          : 1,
    ...((ESTIMATES as readonly unknown[]).includes(estimate)
      ? { estimate: estimate as Estimate }
      : {}),
    ...(scope.length === 0 ? {} : { scope: checkScopes(scope) }),
    ...(value["ephemeral"] === true ? { ephemeral: true as const } : {}),
    ...(value["tracking"] === true ? { tracking: true as const } : {}),
    ...(isRecord(deadline) &&
    typeof deadline["at"] === "number" &&
    typeof deadline["setAt"] === "number" &&
    typeof deadline["weight0"] === "number"
      ? {
          deadline: {
            at: deadline["at"],
            setAt: deadline["setAt"],
            weight0: deadline["weight0"],
            ...(typeof deadline["escalated"] === "number"
              ? { escalated: deadline["escalated"] }
              : {}),
          },
        }
      : {}),
    // A file from before one controlling Issue (`links`, `linkLabels`,
    // `relations`) was converted with version 6 (`migrateTasksV5`,
    // `model/oneIssuePerTask.ts`): only what the task keeps now is read.
    ...(typeof value["issue"] === "string"
      ? { issue: checkIssueUrl(value["issue"]) }
      : {}),
    pulls: strings(value["pulls"], `${where}'s pull requests`).map(
      checkPullUrl,
    ),
    agents: agents.map((one: unknown, at: number) =>
      agentFrom(one, `${where}'s agent ${String(at + 1)}`),
    ),
    ...primaryFrom(value["primary"], agents, where),
    ...(isRecord(request) && typeof request["text"] === "string"
      ? {
          request: {
            text: request["text"],
            at: finiteTime(request["at"], `${where}'s request time`),
            ...(typeof request["sentAt"] === "number"
              ? { sentAt: request["sentAt"] }
              : {}),
          },
        }
      : {}),
    createdAt: finiteTime(value["createdAt"], `${where}'s creation`),
    updatedAt: finiteTime(value["updatedAt"], `${where}'s update`),
    ...(isRecord(done)
      ? {
          done: {
            at: finiteTime(done["at"], `${where}'s completion`),
            ...(typeof done["note"] === "string" && done["note"] !== ""
              ? { note: done["note"] }
              : {}),
          },
        }
      : {}),
    // `lastReview` (the retired 完了 review) is the loader's to drop, said
    // (`model/taskMigration.ts`, `withoutLeftovers`).
    ...(isRecord(done) ? {} : approvalsFrom(value["approvals"])),
    ...(isRecord(done) ? {} : placedFrom(value["placed"])),
    ...(isRecord(done) ? {} : suppressedFrom(value["suppressed"])),
    ...(Array.isArray(value["metWaits"])
      ? {
          metWaits: value["metWaits"].filter(
            (one): one is string => typeof one === "string",
          ),
        }
      : {}),
    // The loop's fields (`queuedStart`, `lastNeedsHandling`: the retired
    // run queue's and reminder's) are the loader's to drop, said.
    ...(isRecord(done) ? {} : startFailureFrom(value["startFailure"])),
    ...(isRecord(done) ? {} : usageWaitFrom(value["usageWait"])),
    ...(isRecord(done) ? {} : cleanupHoldFrom(value["cleanupHold"])),
    ...(isRecord(done) ? {} : wordsFrom(value["instruction"])),
    ...(isRecord(done)
      ? {}
      : escalationAnswersFrom(value["escalationAnswers"], where)),
    ...(isRecord(done) ? {} : waitVerdictFrom(value["waitVerdict"])),
    ...(!isRecord(done) && value["pinned"] === true
      ? { pinned: true as const }
      : {}),
    ...(!isRecord(done) &&
    typeof value["priority"] === "number" &&
    Number.isFinite(value["priority"])
      ? { priority: value["priority"] }
      : {}),
  };
}

/**
 * A task's `primary`, read back: one of its agents' ids, or refused — a
 * primary that names no agent of the task is a corrupt file, not a task
 * with no primary.
 */
function primaryFrom(
  value: unknown,
  agents: readonly unknown[],
  where: string,
): { primary?: string } {
  if (value === undefined) return {};
  if (
    typeof value !== "string" ||
    !agents.some((one) => isRecord(one) && one["agentId"] === value)
  )
    refuse(
      `${where}'s primary ${JSON.stringify(value)} is not one of its agents.`,
    );
  return { primary: value };
}

/** A task's `suppressed`, read back; one that does not read is left out. */
function suppressedFrom(value: unknown): { suppressed?: Task["suppressed"] } {
  if (!Array.isArray(value)) return {};
  const suppressed = value.flatMap((one): SuppressedEvent[] => {
    if (!isRecord(one)) return [];
    const { event, subject, escalation, trouble, at } = one;
    if (
      typeof event !== "string" ||
      !isStandingKind(event) ||
      typeof subject !== "string" ||
      (typeof escalation !== "number" && typeof trouble !== "number") ||
      typeof at !== "number"
    )
      return [];
    return [
      {
        event,
        subject,
        ...(typeof escalation === "number" ? { escalation } : {}),
        ...(typeof trouble === "number" ? { trouble } : {}),
        at,
      },
    ];
  });
  return suppressed.length === 0 ? {} : { suppressed };
}

/** A task's `placed`, read back; one that does not read is left out. */
function placedFrom(value: unknown): { placed?: TaskPlacement } {
  if (!isRecord(value)) return {};
  const { project, state, lane, assignees, at } = value;
  if (
    typeof project !== "string" ||
    project === "" ||
    typeof state !== "string" ||
    state === "" ||
    (lane !== null && typeof lane !== "string") ||
    !Array.isArray(assignees) ||
    !assignees.every((one) => typeof one === "string") ||
    typeof at !== "number"
  )
    return {};
  return {
    placed: { project, state, lane, assignees: assignees as string[], at },
  };
}

/** A task's `approvals`, read back; one that does not read is left out. */
function approvalsFrom(value: unknown): { approvals?: Task["approvals"] } {
  if (!isRecord(value)) return {};
  const approvals = Object.fromEntries(
    Object.entries(value).flatMap(([step, one]) =>
      isRecord(one) &&
      step !== "" &&
      typeof one["escalation"] === "number" &&
      typeof one["at"] === "number" &&
      typeof one["premiseRev"] === "number"
        ? [
            [
              step,
              {
                escalation: one["escalation"],
                at: one["at"],
                premiseRev: one["premiseRev"],
                ...(typeof one["head"] === "string" && one["head"] !== ""
                  ? { head: one["head"] }
                  : {}),
                ...(one["entered"] === true ? { entered: true as const } : {}),
              },
            ] as const,
          ]
        : [],
    ),
  );
  return Object.keys(approvals).length === 0 ? {} : { approvals };
}

/**
 * The stored rows of the ledger in a tasks file (`value`, as parsed) that
 * do not read (`readStandings`): one line each, for the load to say —
 * left out, never in silence.
 */
export function unparsedStandings(value: unknown): readonly string[] {
  if (!isRecord(value)) return [];
  return readStandings(value["standings"]).unparsed.map(
    (one) =>
      `a stored row of the ledger does not read and was left out: ${JSON.stringify(one)}`,
  );
}

function nextNumber(value: unknown, highest: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > highest
    ? value
    : highest + 1;
}

/** A file read back: refused whole, as the corrupt file it is, or accepted whole. */
export function tasksFromJson(value: unknown): TasksFile {
  if (!isRecord(value)) refuse("the tasks file is not a JSON object.");
  if (value["version"] !== TASKS_FILE_VERSION)
    refuse(
      `the tasks file is version ${String(value["version"])}, and this DevHub reads ${String(TASKS_FILE_VERSION)}.`,
    );
  if (!Array.isArray(value["tasks"]) || !Array.isArray(value["escalations"]))
    refuse("the tasks file has no list of tasks and escalations.");
  const tasks = value["tasks"].map(taskFrom);
  const seen = new Map<number, number>();
  for (const one of tasks) {
    if (one.done !== undefined || one.priority === undefined) continue;
    const other = seen.get(one.priority);
    if (other !== undefined)
      refuse(
        `tasks #${String(other)} and #${String(one.id)} are open with one priority, ${String(one.priority)}.`,
      );
    seen.set(one.priority, one.id);
  }
  const escalations = value["escalations"].map((one: unknown, at: number) =>
    escalationFrom(one, `escalation ${String(at + 1)}`),
  );
  const taskIds = new Set(tasks.map((one) => one.id));
  if (taskIds.size !== tasks.length)
    refuse("the tasks file has two tasks with one id.");
  const escalationIds = new Set(escalations.map((one) => one.id));
  if (escalationIds.size !== escalations.length)
    refuse("the tasks file has two escalations with one id.");
  // A trouble that does not read refuses the file: one left out would
  // let a task its blocking report holds go.
  const troubles = (() => {
    const raw = value["troubles"];
    if (raw === undefined) return [];
    if (!Array.isArray(raw))
      refuse("the tasks file's troubles are not a list.");
    return raw.map((one: unknown, at: number) => {
      const read = troubleFrom(one);
      if (read === undefined)
        refuse(
          `trouble ${String(at + 1)} of the tasks file does not read: ${JSON.stringify(one)}`,
        );
      return read;
    });
  })();
  const troubleIds = new Set(troubles.map((one) => one.id));
  if (troubleIds.size !== troubles.length)
    refuse("the tasks file has two troubles with one id.");
  // Every escalation is on a task (`escalationFrom` refuses one on none:
  // version 7's are converted, `migrateTasksV7`); a closed one may name a
  // task no longer held. What the board held apart before version 7 is
  // not here (`migrateTasksV6`).
  if (value["pastAlarms"] !== undefined)
    refuse(
      "the tasks file has `pastAlarms`, which version 7 keeps as escalations: a file of an older DevHub is converted when it is read.",
    );
  if (Array.isArray(value["standings"]))
    for (const row of value["standings"])
      if (
        isRecord(row) &&
        (row["board"] !== undefined ||
          row["answered"] !== undefined ||
          row["note"] !== undefined)
      )
        refuse(
          `a row of the ledger is on the person's board (${JSON.stringify(row)}), which version 7 keeps as an escalation: a file of an older DevHub is converted when it is read.`,
        );
  const orchestrator = value["orchestratorAgentId"];
  if (orchestrator !== undefined && typeof orchestrator !== "string")
    refuse("the tasks file's orchestrator is not an agent id.");
  const reviewedAt = value["reviewedAt"];
  const devhubVersion = value["devhubVersion"];
  // A gate or an edge that does not read refuses the file: one left out
  // would let the tasks after it go.
  const listed = (key: string): readonly unknown[] => {
    const one = value[key];
    if (one === undefined) return [];
    if (!Array.isArray(one)) refuse(`the tasks file's ${key} are not a list.`);
    return one;
  };
  const gates = listed("gates").map((one, at) => {
    const gate = gateFrom(one);
    if (gate === undefined)
      refuse(
        `gate ${String(at + 1)} of the tasks file does not read: ${JSON.stringify(one)}`,
      );
    return gate;
  });
  const gateIds = new Set(gates.map((one) => one.id));
  if (gateIds.size !== gates.length)
    refuse("the tasks file has two gates with one id.");
  const there = (ref: NodeRef) =>
    ref.startsWith("t")
      ? taskIds.has(Number(ref.slice(1)))
      : gateIds.has(Number(ref.slice(1)));
  const edges: PlanEdge[] = [];
  for (const one of listed("edges")) {
    const edge = edgeFrom(one);
    if (edge === undefined || !there(edge.from) || !there(edge.to))
      refuse(
        `an edge of the tasks file ${edge === undefined ? "does not read" : "names a node that is not there"}: ${JSON.stringify(one)}`,
      );
    if (!edges.some((kept) => kept.from === edge.from && kept.to === edge.to))
      edges.push(edge);
  }
  return {
    version: TASKS_FILE_VERSION,
    nextTask: nextNumber(value["nextTask"], Math.max(0, ...taskIds)),
    nextEscalation: nextNumber(
      value["nextEscalation"],
      Math.max(0, ...escalationIds),
    ),
    ...(orchestrator === undefined
      ? {}
      : { orchestratorAgentId: orchestrator }),
    ...(typeof devhubVersion === "string" ? { devhubVersion } : {}),
    // A time that is not one is left out: the next review is due.
    ...(typeof reviewedAt === "number" && Number.isFinite(reviewedAt)
      ? { reviewedAt }
      : {}),
    tasks,
    escalations,
    ...(troubles.length === 0 ? {} : { troubles }),
    ...(troubles.length === 0 && value["nextTrouble"] === undefined
      ? {}
      : {
          nextTrouble: nextNumber(
            value["nextTrouble"],
            Math.max(0, ...troubleIds),
          ),
        }),
    gates,
    nextGate: nextNumber(value["nextGate"], Math.max(0, ...gateIds)),
    edges,
    ...(() => {
      const emptied = emptiedFrom(value["emptiedGates"]);
      return emptied.length === 0 ? {} : { emptiedGates: emptied };
    })(),
    ...(() => {
      const raw = value["issueDependencies"];
      const pairs = Array.isArray(raw)
        ? raw.flatMap((one: unknown): IssuePair[] =>
            isRecord(one) &&
            typeof one["blocked"] === "string" &&
            typeof one["blocker"] === "string"
              ? [
                  {
                    blocked: one["blocked"],
                    blocker: one["blocker"],
                    ...(one["left"] === true ? { left: true as const } : {}),
                  },
                ]
              : [],
          )
        : [];
      return pairs.length === 0 ? {} : { issueDependencies: pairs };
    })(),
    ...(() => {
      // A row about a task that is not open is gone with it.
      const open = new Set(
        tasks
          .filter((one) => one.done === undefined)
          .map((one) => taskSubject(one.id)),
      );
      const standings = readStandings(value["standings"]).standings.filter(
        (one) => !one.subject.startsWith("task ") || open.has(one.subject),
      );
      return standings.length === 0 ? {} : { standings };
    })(),
    ...(() => {
      const lessons = readLessons(value["lessons"]).lessons;
      return lessons.length === 0 ? {} : { lessons };
    })(),
    ...(() => {
      const given = memoryGivenFrom(value["memoryGiven"]);
      return given === undefined ? {} : { memoryGiven: given };
    })(),
    ...(() => {
      const failure = lessonFailureFrom(value["lessonFailure"]);
      return failure === undefined ? {} : { lessonFailure: failure };
    })(),
  };
}

/**
 * The stored memory (`TasksFile.lessons`): the lessons that read, and
 * those that do not, which are left out — said by the load
 * (`unparsedMemory`), never refusing the tasks file for them.
 */
function readLessons(value: unknown): {
  readonly lessons: readonly MemoryLesson[];
  readonly unparsed: readonly unknown[];
} {
  if (!Array.isArray(value)) return { lessons: [], unparsed: [] };
  const lessons: MemoryLesson[] = [];
  const unparsed: unknown[] = [];
  for (const one of value as unknown[]) {
    const lesson = lessonFrom(one);
    if (
      lesson === undefined ||
      lessons.some((kept) => kept.text === lesson.text)
    )
      unparsed.push(one);
    else lessons.push(lesson);
  }
  return { lessons, unparsed };
}

/**
 * The load's lines for the memory: its lessons that do not read
 * (`readLessons`), its last failed reading if it does not read, and the first version's record of every answered
 * escalation (`memory`, with its `memoryGiven`), discarded once — the
 * memory keeps only lessons now, and none can be drawn from that record.
 */
export function unparsedMemory(value: unknown): readonly string[] {
  if (!isRecord(value)) return [];
  const said: string[] = [];
  const old = value["memory"];
  if (old !== undefined)
    said.push(
      `the leader's memory of the first version (${Array.isArray(old) ? `${String(old.length)} answered escalations` : "not a list"}) was discarded: the memory keeps only the lessons a quick_text step draws from the master's answers now`,
    );
  const raw = value["lessons"];
  if (raw !== undefined && !Array.isArray(raw))
    said.push(
      `the leader's memory is not a list and was left out: ${JSON.stringify(raw)}`,
    );
  for (const one of readLessons(raw).unparsed)
    said.push(
      `a line of the leader's memory does not read (or repeats another) and was left out: ${JSON.stringify(one)}`,
    );
  const failure = value["lessonFailure"];
  if (failure !== undefined && lessonFailureFrom(failure) === undefined)
    said.push(
      `the last failed lesson reading of the leader's memory does not read and was left out: ${JSON.stringify(failure)}`,
    );
  return said;
}

/**
 * The latest moment the file records (a task's last change, a gate's
 * making): when an emptied gate's record says it went, for a change that
 * names no time of its own (the store's commit, a load).
 */
export function latestMoment(file: TasksFile): number {
  return Math.max(
    0,
    ...file.tasks.map((one) => Math.max(one.updatedAt, one.done?.at ?? 0)),
    ...file.gates.map((one) => one.createdAt),
  );
}

/**
 * The file with every **empty** gate deleted: one that holds nothing — no
 * open task after it, and no gate after it that holds something (its tasks
 * done, its edges out removed, an escalation releasing it, its successors
 * gone) — or one with no condition left. Repeated until none is: a gate
 * whose only successor was an empty gate is empty in turn. Each one goes
 * with its edges and its record on the file (`emptiedGates`). Plan
 * bookkeeping and nothing more: no task's `rev` moves, and nothing is
 * said of it — it held nothing.
 */
export function withoutEmptyGates(
  file: TasksFile,
  now: number,
  _before?: TasksFile,
): TasksFile {
  let next = file;
  for (;;) {
    const open = new Set(
      next.tasks.filter((one) => one.done === undefined).map((one) => one.id),
    );
    const gateIds = new Set(next.gates.map((one) => one.id));
    const empty = next.gates.find((gate) => {
      if (gate.conditions.length === 0) return true;
      const ref = gateRef(gate.id);
      return !next.edges.some(
        (edge) =>
          edge.from === ref &&
          (isTaskRef(edge.to)
            ? open.has(refId(edge.to))
            : gateIds.has(refId(edge.to))),
      );
    });
    if (empty === undefined) return next;
    const ref = gateRef(empty.id);
    const words = empty.conditions.map(conditionShort).join(" / ");
    next = {
      ...next,
      gates: next.gates.filter((one) => one.id !== empty.id),
      edges: next.edges.filter((edge) => edge.from !== ref && edge.to !== ref),
      emptiedGates: [
        ...(next.emptiedGates ?? []),
        { gate: empty.id, words, at: now },
      ].slice(-EMPTIED_GATES_MAX),
    };
  }
}

/** `emptiedGates`, read back; an entry that does not read is left out. */
function emptiedFrom(value: unknown): EmptiedGate[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[])
    .flatMap((one): EmptiedGate[] =>
      isRecord(one) &&
      typeof one["gate"] === "number" &&
      typeof one["at"] === "number"
        ? [
            {
              gate: one["gate"],
              words: typeof one["words"] === "string" ? one["words"] : "",
              at: one["at"],
              ...(typeof one["how"] === "string" ? { how: one["how"] } : {}),
            },
          ]
        : [],
    )
    .slice(-EMPTIED_GATES_MAX);
}

/** `#12`, `12`, `T12` or `%12`: the id it names, or undefined. */
export function parseTaskId(text: string): number | undefined {
  const match = /^(?:%|#|t|T|task=)?(\d{1,9})$/u.exec(text.trim());
  if (match === null) return undefined;
  const id = Number(match[1]);
  return id >= 1 ? id : undefined;
}

// --- the plan, on the file ------------------------------------------------------

/** The plan the file holds (`model/plan.ts`). */
export function planOf(file: TasksFile, ownership?: Ownership): Plan {
  return new Plan({
    tasks: file.tasks,
    gates: file.gates,
    edges: file.edges,
    ...ownership,
  });
}

/** Whether open task `task` is waiting in the file's plan. */
export function waitingIn(file: TasksFile, task: Task): boolean {
  return planOf(file).taskState(task.id) === "waiting";
}

/**
 * The file with edges `from → to` added (each refused when it names a
 * node not there or closes a cycle, the earlier ones of the call
 * included), and every task an edge touches counted as moved (`rev`).
 */
export function withEdges(
  file: TasksFile,
  edges: readonly PlanEdge[],
  now: number,
): TasksFile {
  let next = file;
  for (const edge of edges) {
    if (next.edges.some((one) => one.from === edge.from && one.to === edge.to))
      continue;
    checkEdge(planOf(next), edge.from, edge.to);
    next = touch({ ...next, edges: [...next.edges, edge] }, edge, now);
  }
  return next;
}

/**
 * The file with gate `id` met and deleted (a met gate holds nothing):
 * the gate and its edges out of the plan, its record on the file
 * (`emptiedGates`, with what met it), each task after it counted as moved
 * for a plan edit (`rev`, not `premiseRev`: plan bookkeeping), so a task
 * it alone held is a root. If
 * the orchestrator needs to wait again, it adds a new gate.
 */
export function withGateMet(
  file: TasksFile,
  id: number,
  how: string,
  now: number,
  /** False on load: a record moved, nothing changed since it was read. */
  count = true,
): TasksFile {
  const gate = file.gates.find((one) => one.id === id);
  if (gate === undefined) return file;
  const ref = gateRef(id);
  const after = new Set(
    file.edges
      .filter((edge) => edge.from === ref && isTaskRef(edge.to))
      .map((edge) => refId(edge.to)),
  );
  const record: EmptiedGate = {
    gate: id,
    words: gate.conditions.map(conditionShort).join(" / "),
    at: now,
    how,
  };
  return {
    ...file,
    gates: file.gates.filter((one) => one.id !== id),
    edges: file.edges.filter((edge) => edge.from !== ref && edge.to !== ref),
    tasks: file.tasks.map((one) => {
      if (!after.has(one.id)) return one;
      const task = count ? bumped(one, now) : one;
      return {
        ...task,
        metWaits: [...new Set([...(one.metWaits ?? []), record.words])],
      };
    }),
    emptiedGates: [...(file.emptiedGates ?? []), record].slice(
      -EMPTIED_GATES_MAX,
    ),
  };
}

/** The file without edges `edges` (refused for one not there). */
export function withoutEdges(
  file: TasksFile,
  edges: readonly PlanEdge[],
  now: number,
): TasksFile {
  let next = file;
  for (const edge of edges) {
    if (!next.edges.some((one) => one.from === edge.from && one.to === edge.to))
      refuse(
        `${refWords(edge.to)} is not after ${refWords(edge.from)} in the plan.`,
      );
    next = touch(
      {
        ...next,
        edges: next.edges.filter(
          (one) => one.from !== edge.from || one.to !== edge.to,
        ),
      },
      edge,
      now,
    );
  }
  return next;
}

function touch(file: TasksFile, edge: PlanEdge, now: number): TasksFile {
  const ids = new Set(
    [edge.from, edge.to].filter(isTaskRef).map((ref) => refId(ref)),
  );
  return {
    ...file,
    tasks: file.tasks.map((one) => (ids.has(one.id) ? bumped(one, now) : one)),
  };
}
