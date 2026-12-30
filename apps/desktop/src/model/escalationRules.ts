/**
 * The rules of escalations (`docs/orchestrator.md`, "What stands on a task"
 * and "Raising one: a draft"): what the store checks when one is raised, raised
 * again, released, withdrawn or answered.
 * - **An escalation touches no gate, no edge and no plan**: its task waits on
 *   the master, and nothing else.
 * - **The person's answer is given now, to what stands now**: it is never
 *   checked against what stood when the question was asked, and never thrown
 *   away for what moved since.
 *
 * Pure: on the tasks file, handed `now`.
 */

import { subjectKey } from "./subject.js";
import { agentOfTask, idAndName, type TaskAgent } from "./taskAgents.js";
import { isOneOf } from "./oneOf.js";
import { mintId, type AgentId, type EscalationId, type TaskId } from "./ids.js";
import { type ReportActor, raiserOf, unreleased } from "./screening.js";
import { troubleRef, escalationRef } from "./raised.js";
import { type Condition, type AskOf, sameAsk } from "./condition.js";
import type { VerbCaller } from "./verbCards.js";
import type { EscalationNumber } from "./orchestrationNumbers.js";
import {
  isEscalationKind,
  askedMute,
  ASKED_KIND_FLAG,
  ASKED_KINDS,
  KIND_CARDS,
  kindOptions,
  type EscalationKind,
  type AskedKind,
} from "./escalationKinds.js";
import {
  refuse,
  EscalationError,
  checkLinks,
  checkMarkdown,
  checkTitle,
} from "./escalationChecks.js";
import {
  type EscalationState,
  answerEscalation,
  createEscalation,
  escalationState,
  isOpen,
  isDraft,
  isPending,
  isYes,
  screenEscalation,
  specialOf,
  standsFor,
  withdrawEscalation,
  type Escalation,
  type EscalationAnswer,
  type EscalationAnsweredBy,
  type EscalationScreener,
  type ScreenerReturn,
  type NewEscalation,
  type ShownHeads,
  pressedOf,
  answeredLastFirst,
  screenerJudged,
  isScreened,
  standsForCondition,
  answeredByLeader,
  MEANWHILE,
} from "./escalations.js";
import {
  RAISE_NEW,
  REPLY_IS_THE_SCREENERS,
  FOR_WHY,
  ONLY_ITS_RAISER_EDITS,
  REWORDED_IS_NEW,
  FIXED_AND_ANEW,
  LEADER_REWRITES_NONE,
  DRAFT_SHOWN_WHEN,
} from "./ruleCards.js";
import { NOT_HELD_SHOWN } from "./archive.js";
import type { TasksFile } from "./tasksFile.js";
import { overridingTrouble, isLiveRequest } from "./forMaster.js";

const ONLY_DRAFTS_EDITED = "escalation edit で直せるのは下書きだけです。";

export function escalationOf(
  file: Pick<TasksFile, "escalations">,
  id: EscalationId,
): Escalation | undefined {
  return file.escalations.find((one) => one.id === id);
}

function escalationIn(file: TasksFile, id: EscalationId): Escalation {
  const found = escalationOf(file, id);
  if (found === undefined)
    throw new EscalationError(
      NOT_HELD_SHOWN.escalation,
      NOT_HELD_SHOWN.escalation,
    );
  return found;
}

/**
 * What alone lets another answer the CLI's `prompt` for the person: their own
 * answer, the latest, to what DevHub raised on it. One a leader's turn gave
 * (`answer.by`) is none.
 */
export function promptAnswered(
  escalations: readonly Escalation[],
  prompt: AskOf,
): Escalation | undefined {
  return escalations
    .filter(
      (one) =>
        escalationState(one) === "answered" &&
        !answeredByLeader(one) &&
        one.condition?.kind === "permission" &&
        sameAsk(one.condition.marks, prompt),
    )
    .sort(answeredLastFirst)[0];
}

/** Undefined: the answer is words to be read, no choice. */
export function choiceAnswered<C extends { readonly label: string }>(
  answer: EscalationAnswer | undefined,
  choices: readonly C[],
): C | undefined {
  const said = answer === undefined ? undefined : pressedOf(answer);
  return choices.find((one) => one.label === said);
}

export function withEscalation(file: TasksFile, next: Escalation): TasksFile {
  return {
    ...file,
    escalations: file.escalations.map((one) =>
      one.id === next.id ? next : one,
    ),
  };
}

export interface RaiseOptions {
  /** Whether a task the file no longer holds was one (done, or dropped). */
  readonly finished?: (id: TaskId) => boolean;
}

/**
 * Of the closed ones: the board's past, `escalation show`, `escalation
 * reraise`. The oldest goes first.
 */
export const CLOSED_ESCALATIONS_KEPT = 50;

export interface AnsweredEscalation {
  readonly escalation: Escalation;
  readonly outcome: AnswerOutcome;
}

export interface EscalationInFile {
  readonly file: TasksFile;
  readonly escalation: Escalation;
}

const written = (
  file: TasksFile,
  escalation: Escalation,
): EscalationInFile => ({
  file: withEscalation(file, escalation),
  escalation,
});

/**
 * Registered as the task's draft. Never refused for another draft on the task:
 * drafts wait their turn (`ShownEscalations.promoteDrafts` shows them one at a
 * time, strongest first).
 */
export function raiseEscalation(
  given: TasksFile,
  request: NewEscalation,
  now: number,
  options: RaiseOptions = {},
): EscalationInFile {
  const taskId = request.taskId;
  const task = given.tasks.find((one) => one.id === taskId);
  if (task === undefined)
    refuse(
      options.finished?.(taskId) === true
        ? "このタスクは終わっています。エスカレーションは開いている作業について上げてください。"
        : NOT_HELD_SHOWN.task,
    );
  return withNewEscalation(given, (id, number) =>
    onTheBoard(createEscalation(id, number, { ...request, draft: {} }, now)),
  );
}

function withNewEscalation(
  file: TasksFile,
  made: (id: EscalationId, number: EscalationNumber) => Escalation,
): EscalationInFile {
  const number = file.nextNumbers.escalation;
  const escalation = made(mintId<EscalationId>(), number as EscalationNumber);
  return {
    file: {
      ...file,
      nextNumbers: { ...file.nextNumbers, escalation: number + 1 },
      escalations: [...file.escalations, escalation],
    },
    escalation,
  };
}

export interface WordsChanges {
  readonly title?: string;
  readonly markdown?: string;
  /** Set or cleared with `markdown`; without it, as it was. */
  readonly noVisualAppropriate?: boolean;
}

export function amendedWords(
  was: Pick<Escalation, "title" | "question">,
  changes: WordsChanges,
): Required<Pick<WordsChanges, "title" | "markdown">> {
  return {
    title: changes.title === undefined ? was.title : checkTitle(changes.title),
    markdown:
      changes.markdown === undefined
        ? was.question.markdown
        : checkMarkdown(changes.markdown),
  };
}

/**
 * The one fact `escalation edit` and `escalation reraise` both refuse by, so
 * neither names a command the other refuses: what the raiser may do in the
 * state it is in, in the words the raiser reads, the command that works now
 * named (`docs/orchestrator.md`, "Raising one: a draft").
 */
export function howToReword(one: Escalation): string {
  const id = String(one.number);
  const ref = escalationRef(one.number);
  const words = `--title "…" で題を、--body - で本文をまるごと置き換えます`;
  switch (escalationState(one)) {
    case "draft":
      return `${ref} は下書き (draft) です。上げ直すのではなく escalation edit ${id} … で直してください (${words})。`;
    case "withdrawn": {
      const back = screenerSentBack(one);
      if (back !== undefined)
        return `${ref} はスクリーナーが${back.verdict === "return" ? "差し戻した" : "リーダーが決められるとした"}ものです (${back.reason})。上げ直すには、その理由への返事が要ります。${ONLY_DRAFTS_EDITED}${back.verdict === "leader" ? "自分で決めて進めるか、" : ""}理由が当たらないなら (例: マスターに必ず確認するよう指示されている)、文面はそのままで escalation reraise ${id} --reply "<なぜマスターが要るか>" と返事を付けて上げ直します。理由が当たるなら書き直し、--returned ${id} --reply "<何を直したか>" も付けて、${RAISE_NEW}。返事は${REPLY_IS_THE_SCREENERS}もので、マスターには見えません: 判断に要ることは本文に書きます。`;
      return `${ref} は取り下げられています (withdrawn${one.withdrawn?.note === undefined ? "" : `: ${one.withdrawn.note}`})。${ONLY_DRAFTS_EDITED}同じ文面のまま要るなら escalation reraise ${id} で上げ直せます (題・本文・種類・ボタン・リンク・添付などはそのまま)。${REWORDED_IS_NEW}。`;
    }
    case "screening":
    case "open":
      return `${ref} はもう下書きではないので直せません (${isScreened(one) ? "screening: 代理判断待ちで、スクリーナーかリーダーが読んでいます" : "open: ボードに出ていて、マスターが読みます"})。読まれている文面は変えません (リーダーも直さず、直すべきなら上げた者に差し戻します)。${standsForCondition(one) ? "" : `答えの前に取り下げられることがあります (タスクのメンバーが動き出すと、DevHub が取り下げて上げた者に伝える)。`}上げた本人かリーダーは escalation withdraw ${id} で取り下げられます。差し戻されたり取り下げられたりしたら、文面を変えるものは ${RAISE_NEW}。`;
    case "answered":
      return `${ref} には答えが出ています。続きの問いは ${RAISE_NEW} (答えに書かれたことも、要るなら本文に)。`;
  }
}

/**
 * Said to its raiser after the notice (`Escalations.tellRaiser`), as nothing is
 * carried to a new one (`RAISE_NEW`): every flag it had, named again, and the
 * rules `escalation new` would refuse this one by, so one retry is enough.
 * `agents`: its task's agents now.
 *
 * The leader's is raised again by a leader turn, an agent, so on a task with
 * agents it names its contact; a member's is itself by default. Empty for what
 * `escalation new` does not raise (`task done`'s, DevHub's).
 */
export function reattachWords(
  one: Escalation,
  agents: readonly Pick<TaskAgent, "agentId" | "name" | "ranAs">[],
): string {
  if (one.origin === "devhub") return "";
  if (!isOneOf(ASKED_KINDS, one.kind)) return "";
  const kind = one.kind as AskedKind;
  const flags: string[] = [];
  if (one.step !== undefined) flags.push(`--step ${one.step}`);
  if (one.suppress !== undefined) {
    const { event, subject } = askedMute(one.suppress);
    flags.push(`--event ${event}${subject === "" ? "" : ` --pr ${subject}`}`);
  }
  const own = KIND_CARDS[kind].options;
  if (own === undefined)
    for (const option of one.question.options ?? [])
      flags.push(`--option ${JSON.stringify(option)}`);
  for (const link of one.links) flags.push(`--link ${link}`);
  const rules: string[] = [];
  const flag = ASKED_KIND_FLAG[kind];
  if (own !== undefined && flag !== undefined)
    rules.push(
      `${flag} の問いなのでボタンは規則で${own.map((button) => `「${button}」`).join("/")}と決まり、--option は付けません`,
    );
  if (one.origin === "leader" && agents.length > 0) {
    const kept = agentOfTask({ agents }, one.agentId);
    if (kept !== undefined) flags.push(`--agent ${kept.agentId}`);
    rules.push(
      `このタスクにはエージェントがいるので、リーダーが上げるときも --agent が要ります${kept === undefined ? ` (${agents.map(idAndName).join("、")} のどれか)` : ` (前と同じ ${idAndName(kept)})`}`,
    );
  }
  const named =
    flags.length === 0
      ? "題と本文のほかに付け直すフラグはありません"
      : `付け直すもの: ${flags.join(" ")}`;
  return `${escalationRef(one.number)} を新しく上げるときに、${named}。${rules.map((rule) => `${rule}。`).join("")}`;
}

/** How the member that raised an escalation hears what to mend in it. */
const TELL_ITS_RAISER = "agent send で上げた本人に直すべき点を伝えてください";

/**
 * Why another than its raiser may not change its words, and how what is to be
 * fixed goes back to the member (`docs/orchestrator.md`, "Screening: the
 * screener, then the leader"). A draft's is `editableDraft`'s own refusal.
 */
function othersToReword(one: Escalation): string {
  const id = String(one.number);
  const ref = escalationRef(one.number);
  const how = isScreened(one)
    ? `代理判断の番なら escalation screen ${id} answer --text "<直すべき点。${FIXED_AND_ANEW}こと>" ${FOR_WHY} でメンバーに差し戻してください`
    : `マスターが答える前に直すべきなら、リーダーが escalation withdraw ${id} で取り下げ、${TELL_ITS_RAISER} (本人が${FIXED_AND_ANEW})`;
  return `${ref} はほかの者 (${raiserOf(one)}) が上げたものなので、${ONLY_ITS_RAISER_EDITS}です (${LEADER_REWRITES_NONE})。${how}。`;
}

/** Who takes an escalation back (`escalation withdraw`). */
export interface Withdrawer {
  readonly who: VerbCaller;
  readonly agentId?: AgentId;
}

function raised(
  one: Pick<Escalation, "raisedBy">,
  by: AgentId | undefined,
): boolean {
  return one.raisedBy === by;
}

/**
 * Undefined: they may. DevHub's own stands on what it saw: only the person's
 * answer, or that reading false, takes it down, never a command (a CLI's prompt
 * answered around the person, `agent answer`).
 */
export function withdrawRefusal(
  one: Escalation,
  by: Withdrawer,
): string | undefined {
  const may =
    by.who === "person" ||
    by.who === "leader" ||
    // No Agent named says nothing of who asks: never its raiser.
    (by.agentId !== undefined && raised(one, by.agentId));
  if (may)
    return one.condition === undefined && one.origin !== "devhub"
      ? undefined
      : `${escalationRef(one.number)} は DevHub が見たことから上げたもの (${one.condition?.kind ?? one.kind}) です。答えるのはマスターだけで、そうでなければ元のことが終わると消えます。${MEANWHILE}`;
  return `${escalationRef(one.number)} は ${raiserOf(one)} が上げたものなので、取り下げられるのは上げた本人とリーダー、マスターだけです。何もしていません。もう要らないと思うなら、そのわけを添えてリーダーに頼んでください。`;
}

/** `leader`, the leader's to decide, goes back on the leader's own. */
export function goesBackToRaiser(
  origin: Escalation["origin"],
  verdict: EscalationScreener["verdict"],
): boolean {
  return verdict === "return" || (verdict === "leader" && origin === "leader");
}

/**
 * Raised again, it takes its raiser's reply to that (`returnsAnswered`): the
 * same words with nothing said would be judged the same.
 */
function screenerSentBack(
  one: Escalation,
): Exclude<EscalationScreener, { readonly verdict: "failed" }> | undefined {
  const screener = screenerJudged(one);
  return screener !== undefined &&
    goesBackToRaiser(one.origin, screener.verdict)
    ? screener
    : undefined;
}

export function editDraft(
  file: TasksFile,
  id: EscalationId,
  by: AgentId | undefined,
  changes: WordsChanges,
): EscalationInFile {
  return amendDraft(file, editableDraft(file, id, by), changes);
}

/**
 * Asked before anything is written for a new body (its pictures). Refused,
 * saying what works instead, when `by` may not amend it now.
 */
export function editableDraft(
  file: TasksFile,
  id: EscalationId,
  by: AgentId | undefined,
): Escalation {
  const one = escalationIn(file, id);
  const own = raised(one, by);
  if (!isDraft(one))
    refuse(
      // A member's, still being read, by another: back to its raiser.
      one.origin === "member" &&
        one.raisedBy !== undefined &&
        !own &&
        isPending(one)
        ? othersToReword(one)
        : howToReword(one),
    );
  if (one.draft?.held !== undefined)
    refuse(
      `${escalationRef(one.number)} は一度マスターに出て、いまは${one.draft.held.under.kind === "trouble" ? "困りごと" : "別のエスカレーション"}の下で待っているので直せません (マスターが読んだかもしれません)。それが済めば元のまま出ます。もう要ることを言っていなければ escalation withdraw ${String(one.number)} で取り下げ、新しく上げてください。`,
    );
  if (!own)
    refuse(
      `${escalationRef(one.number)} は ${raiserOf(one)} の下書きです。${ONLY_ITS_RAISER_EDITS}です。${one.origin === "member" ? `${LEADER_REWRITES_NONE}: ${TELL_ITS_RAISER} (本人が escalation edit ${String(one.number)} … で直します)。` : ""}`,
    );
  return one;
}

function amendDraft(
  file: TasksFile,
  one: Escalation,
  changes: WordsChanges,
): EscalationInFile {
  const words = amendedWords(one, changes);
  const { noVisualAppropriate: _was, ...rest } = one;
  void _was;
  const noVisual =
    changes.markdown === undefined
      ? one.noVisualAppropriate === true
      : changes.noVisualAppropriate === true;
  const edited: Escalation = {
    ...rest,
    title: words.title,
    question: { ...one.question, markdown: words.markdown },
    ...(noVisual ? { noVisualAppropriate: true as const } : {}),
  };
  return written(file, edited);
}

/**
 * `now`: its hour runs from here. That its raiser stopped and the slot is
 * empty, the caller read.
 *
 * An `approval` keeps where its pull request was (`heads`; absent: not known)
 * as it was first shown: held back and shown again, it is the same question.
 */
export function promoteDraft(
  file: TasksFile,
  id: EscalationId,
  now: number,
  heads?: ShownHeads,
): EscalationInFile {
  const one = escalationOf(file, id);
  if (one === undefined) refuse(NOT_HELD_SHOWN.escalation);
  if (!isDraft(one))
    refuse(`${escalationRef(one.number)} は下書きではありません。`);
  const { draft: _draft, ...rest } = one;
  void _draft;
  const promoted: Escalation = {
    ...rest,
    createdAt: now,
    question: { ...rest.question, at: now },
    ...(rest.kind !== "approval" ||
    rest.shownHeads !== undefined ||
    heads === undefined
      ? {}
      : { shownHeads: heads }),
  };
  return written(file, promoted);
}

/**
 * `own`: the `HEAD` of the worktree of task `taskId`'s member
 * (`ShownHeads.own`). The file itself when none waits for it.
 */
export function fillOwnHead(
  file: TasksFile,
  taskId: TaskId,
  own: string,
): TasksFile {
  const waits = (one: Escalation) =>
    one.taskId === taskId &&
    isPending(one) &&
    one.shownHeads !== undefined &&
    one.shownHeads.own === undefined;
  if (!file.escalations.some(waits)) return file;
  return {
    ...file,
    escalations: file.escalations.map((one) =>
      waits(one) ? { ...one, shownHeads: { ...one.shownHeads!, own } } : one,
    ),
  };
}

export interface DevhubRaise
  extends Pick<
    NewEscalation,
    | "title"
    | "markdown"
    | "agentId"
    | "options"
    | "recommendation"
    | "links"
    | "linkLabels"
  > {
  /**
   * Absent: it names none (DevHub's own, an agent on no task) or may not be
   * shown on it, and the store puts it on a tracking task made for it.
   */
  readonly taskId?: TaskId;
  readonly condition: Condition;
  /** Why it is raised, when someone said (the leader's `agent forward --note`). */
  readonly origin?: "devhub" | "leader";
}

export type DevhubRaised =
  /** One stands for the condition already: nothing changed. */
  | { readonly kind: "stands"; readonly escalation: Escalation }
  | { readonly kind: "raised"; readonly escalation: Escalation };

export function standingFor(
  file: TasksFile,
  condition: Condition,
): Escalation | undefined {
  return file.escalations.find((one) => standsFor(one, condition));
}

/**
 * Pending on task `taskId`: the store's precedence (`applyPrecedence`) then
 * puts back to the draft whichever of it and what the task showed is outranked.
 * The store picks `taskId` (its task, else a tracking task): one not open, or
 * one where a trouble stands (`overridingTrouble`: the caller holds the raise),
 * is a DevHub bug, thrown.
 */
export function raiseByDevhub(
  file: TasksFile,
  raise: DevhubRaise,
  taskId: TaskId,
  now: number,
): { readonly file: TasksFile; readonly raised: DevhubRaised } {
  const standing = standingFor(file, raise.condition);
  if (standing !== undefined)
    return { file, raised: { kind: "stands", escalation: standing } };
  if (!file.tasks.some((one) => one.id === taskId))
    throw new Error(
      `DevHub bug: DevHub's escalation on ${raise.condition.kind} ${subjectKey(raise.condition.subject)} was put on task ${taskId}, which is not open.`,
    );
  const trouble = overridingTrouble(file, taskId);
  if (trouble !== undefined)
    throw new Error(
      `DevHub bug: DevHub's escalation on ${raise.condition.kind} ${subjectKey(raise.condition.subject)} was put on task ${taskId}, where ${troubleRef(trouble.number)} stands: never both.`,
    );
  const kind = devhubKindOf(raise.condition);
  const options = raise.options ?? [];
  const made = withNewEscalation(file, (id, number) =>
    createEscalation(
      id,
      number,
      {
        taskId,
        title: raise.title,
        markdown: raise.markdown,
        ...(options.length === 0 ? {} : { options }),
        ...(raise.recommendation === undefined
          ? {}
          : { recommendation: raise.recommendation }),
        origin: raise.origin ?? "devhub",
        kind,
        ...(raise.agentId === undefined ? {} : { agentId: raise.agentId }),
        ...(raise.links === undefined ? {} : { links: raise.links }),
        ...(raise.linkLabels === undefined
          ? {}
          : { linkLabels: raise.linkLabels }),
        condition: raise.condition,
      },
      now,
    ),
  );
  return {
    file: made.file,
    raised: { kind: "raised", escalation: made.escalation },
  };
}

/** The condition's own kind, where its buttons act on it (`KIND_CARDS`). */
export function devhubKindOf(condition: Condition): EscalationKind {
  return isEscalationKind(condition.kind) ? condition.kind : "question";
}

export function withdrawInFile(
  file: TasksFile,
  id: EscalationId,
  note: string | undefined,
  now: number,
): EscalationInFile {
  const one = escalationIn(file, id);
  const withdrawn = withdrawEscalation(one, note, now);
  return written(file, withdrawn);
}

/**
 * What the screener is to be shown (`Escalation.returns`), now that its raiser
 * answers the last with `reply`, raising again on `taskId`. Refused where
 * nothing was sent back.
 */
export function returnsAnswered(
  file: TasksFile,
  id: EscalationId,
  reply: string,
  taskId: TaskId,
): readonly ScreenerReturn[] {
  const old = escalationIn(file, id);
  const back = screenerSentBack(old);
  if (back === undefined || escalationState(old) !== "withdrawn")
    refuse(
      `${escalationRef(old.number)} はスクリーナーに差し戻されたものではないので、--reply は付けられません。--reply${old.taskId === taskId ? "" : " と --returned"} を外してください。`,
    );
  if (old.taskId !== taskId)
    refuse(
      `${escalationRef(old.number)} は別のタスクのものなので、このタスクのエスカレーションの --returned には付けられません。`,
    );
  if (reply.trim() === "")
    refuse(
      `--reply が空です。差し戻しの理由 (${back.reason}) への返事を書いてください。`,
    );
  return [...(old.returns ?? []), { reason: back.reason, reply: reply.trim() }];
}

/**
 * A new escalation, the withdrawn one as it was, never reworded (`RAISE_NEW`).
 * Refused when the screener sent it back and no `reply` to its reason comes
 * with it. Its attachments are copied by the caller.
 */
export function reraiseRequest(
  file: TasksFile,
  id: EscalationId,
  reply?: string,
): NewEscalation {
  const old = escalationOf(file, id);
  if (old === undefined)
    refuse(
      `このエスカレーションはもう残っていません (閉じたものは最後の ${String(CLOSED_ESCALATIONS_KEPT)} 件だけ残ります)。${RAISE_NEW}。`,
    );
  if (isLiveRequest(old))
    refuse(
      `${escalationRef(old.number)} は DevHub が上げたものです。上げた理由がまだマスターを要する間は、DevHub が自分で上げ直します。`,
    );
  if (
    escalationState(old) !== "withdrawn" ||
    (screenerSentBack(old) !== undefined && reply === undefined)
  )
    refuse(howToReword(old));
  const returns =
    reply === undefined
      ? old.returns
      : returnsAnswered(file, id, reply, old.taskId);
  const kind = old.kind;
  return {
    taskId: old.taskId,
    title: old.title,
    markdown: old.question.markdown,
    ...checkLinks(old.links, old.linkLabels),
    ...(old.recommendation === undefined
      ? {}
      : { recommendation: old.recommendation }),
    kind,
    origin: old.origin,
    ...(old.step === undefined ? {} : { step: old.step }),
    ...(old.suppress === undefined
      ? {}
      : { suppress: askedMute(old.suppress) }),
    ...(old.agentId === undefined ? {} : { agentId: old.agentId }),
    // Its words as they were: so is its raiser's word on a visual.
    ...(returns === undefined ? {} : { returns }),
    ...(old.noVisualAppropriate === true
      ? { noVisualAppropriate: true as const }
      : {}),
    ...(old.question.options === undefined
      ? {}
      : { options: old.question.options }),
  };
}

/** As the member wrote it, with its kind's buttons. */
export function releaseScreened(
  file: TasksFile,
  id: EscalationId,
  by: ReportActor,
  reason: string,
  now: number,
): EscalationInFile {
  const was = escalationIn(file, id);
  const screened = screenEscalation(was, by, reason, now);
  const passed = onTheBoard(screened);
  return written(file, passed);
}

/**
 * With its kind's buttons unless it brought its own; one held for screening
 * gets them at its release.
 */
export function onTheBoard(made: Escalation): Escalation {
  if (unreleased(made)) return made;
  const options = made.question.options ?? kindOptions(made.kind);
  return {
    ...made,
    question: {
      ...made.question,
      ...(options === undefined ? {} : { options }),
    },
  };
}

export type AnswerOutcome =
  /** Closed already: nothing changed. */
  | { readonly kind: "unchanged"; readonly state: EscalationState }
  /**
   * Words (and a quick reply that is no special button): recorded, for
   * the leader to act on.
   */
  | { readonly kind: "answered" }
  /**
   * A special button (「すすめてよい」, 「完了」) or "yes" to
   * the recommendation: DevHub carries it out by rule, and the answer
   * goes to the leader.
   */
  | { readonly kind: "accepted" };

export function answerInFile(
  file: TasksFile,
  id: EscalationId,
  markdown: string,
  now: number,
  choice?: string,
  by?: EscalationAnsweredBy,
): EscalationInFile & AnsweredEscalation {
  const found = escalationIn(file, id);
  if (choice !== undefined && !isOpen(found))
    refuse("答えられるのは開いているエスカレーションだけです。");
  // Nobody answers it: it is not shown yet.
  if (isDraft(found))
    refuse(
      `${escalationRef(found.number)} はまだ下書きで、マスターには出ていません。上げた者が止まり、${DRAFT_SHOWN_WHEN}に出ます。`,
    );
  const one = found;
  if (!isPending(one))
    return {
      file,
      escalation: one,
      outcome: { kind: "unchanged", state: escalationState(one) },
    };
  const said = answerEscalation(one, markdown, now, choice);
  const base: Escalation =
    by === undefined ? said : { ...said, answer: { ...said.answer!, by } };
  const decision = choice ?? markdown;
  const special = specialOf(one, decision);
  const yes =
    special !== undefined ||
    (KIND_CARDS[one.kind].specials === undefined &&
      one.recommendation !== undefined &&
      isYes(one, decision));
  if (!yes)
    return {
      file: withEscalation(file, base),
      escalation: base,
      outcome: { kind: "answered" },
    };
  const answered: Escalation = {
    ...base,
    answer: { ...base.answer!, accepted: true },
  };
  return {
    file: withEscalation(file, answered),
    escalation: answered,
    outcome: { kind: "accepted" },
  };
}
