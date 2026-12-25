/**
 * The rules of escalations (`docs/orchestrator.md`, "Escalations"): what
 * the store checks when one is raised, raised again, released, withdrawn
 * or answered.
 *
 * - **Two slots per task, one each: its escalation and its draft.** What
 *   an agent raises (`escalation new`, `task done`) is the task's draft —
 *   not shown, amended by its raiser (`escalation edit`), refused while
 *   one is there — until its raiser's turn stops and the slot is empty
 *   (`promoteDraft`). What DevHub raises is shown at once
 *   (`raiseByDevhub`): on its task (by the precedence below, what is
 *   outranked there is put back to the draft), or, about no task, on a tracking
 *   task made for it (the store's) — never dropped, never mixed into
 *   another's. One stands per DevHub condition.
 * - **One thing is shown on a task at a time, the strongest**
 *   (`model/forMaster.ts`): a trouble, then a member's live request
 *   (DevHub's raise), then any other escalation. What is outranked is put
 *   back to the task's draft (`applyPrecedence`, on every write of the
 *   store) — a live request raised where one stands is held at once — and
 *   comes back by the draft's promotion once nothing stands there. Where a
 *   trouble stands, DevHub's raise is not made.
 * - **An escalation touches no gate, no edge and no plan**: its task
 *   waits on the master, and nothing else.
 * - **The person's answer is given now, to what stands now**: it is never
 *   checked against what stood when the question was asked, and never
 *   thrown away for what moved since.
 * - **Idempotence.** An answer to one already closed changes nothing.
 *
 * Pure: on the tasks file, handed `now`.
 */

import { type AgentId } from "./ids.js";
import { raiserOf, unreleased } from "./screening.js";
import { raisedRef, troubleRef, escalationRef } from "./raised.js";
import { isEscalationKind } from "./escalationKinds.js";
import type { Condition } from "./condition.js";
import type { TaskAgent } from "./taskAgents.js";
import type { VerbCaller } from "./verbCards.js";
import {
  taskMark,
  type TaskId,
  escalationId,
  type EscalationId,
} from "./orchestrationIds.js";
import {
  ASKED_KIND_FLAG,
  ASKED_KINDS,
  KIND_CARDS,
  kindOptions,
  type EscalationKind,
  type AskedKind,
} from "./escalationKinds.js";
import {
  EscalationError,
  checkLinks,
  checkMarkdown,
  checkTitle,
} from "./escalationChecks.js";
import {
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
} from "./escalations.js";
import { RAISE_NEW, sentBackWays } from "./ruleCards.js";
import { NOT_HELD_SHOWN } from "./archive.js";
import { unknownRefusal } from "./archiveForAgents.js";
import type { TasksFile } from "./tasksFile.js";
import { overridingTrouble } from "./forMaster.js";

function refuse(message: string): never {
  throw new EscalationError(message);
}

/** Escalation `id` of `file`, or the refusal that there is none. */
function escalationIn(file: TasksFile, id: EscalationId): Escalation {
  const found = file.escalations.find((one) => one.id === id);
  if (found === undefined)
    throw new EscalationError(
      unknownRefusal({ kind: "escalation", id }),
      NOT_HELD_SHOWN.escalation,
    );
  return found;
}

/**
 * The person's own answer to what DevHub raised on the CLI's prompt `marks`
 * (`permissionMarks`), the latest: what alone lets another answer the prompt
 * for them. One a leader's turn gave (`answer.by`) is none.
 */
export function promptAnswered(
  escalations: readonly Escalation[],
  marks: string,
): Escalation | undefined {
  return escalations
    .filter(
      (one) =>
        escalationState(one) === "answered" &&
        one.answer?.by === undefined &&
        one.condition?.kind === "permission" &&
        one.condition.marks === marks,
    )
    .sort((a, b) => (b.answer?.at ?? 0) - (a.answer?.at ?? 0))[0];
}

/** The one of the CLI's `choices` that `answer` is, by its button or its words; undefined: words to be read. */
export function choiceAnswered<C extends { readonly label: string }>(
  answer: EscalationAnswer | undefined,
  choices: readonly C[],
): C | undefined {
  const said = answer?.option ?? answer?.markdown.trim();
  return choices.find((one) => one.label === said);
}

/** `file` with escalation `next` in the place of the one of its number. */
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
 * The most closed escalations (answered or withdrawn) the store keeps:
 * the board's past, `escalation show`, `escalation reraise`. The oldest
 * goes first.
 */
export const CLOSED_ESCALATIONS_KEPT = 50;

/**
 * The file with an agent's escalation `request` registered as the task's
 * draft (`Escalation.draft`), and it. Never refused for
 * another draft on the task: drafts wait their turn (`ShownEscalations.promoteDrafts`
 * shows them one at a time, strongest first), so no state blocks a raise.
 */
export function raiseEscalation(
  given: TasksFile,
  request: NewEscalation,
  now: number,
  options: RaiseOptions = {},
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const taskId = request.taskId;
  const task = given.tasks.find((one) => one.id === taskId);
  if (task === undefined)
    refuse(
      options.finished?.(taskId) === true
        ? `${taskMark(taskId)} は終わっています。エスカレーションは開いている作業について上げてください。`
        : `${taskMark(taskId)} はありません。task show で番号を確かめてください。`,
    );
  if (task.done !== undefined)
    refuse(
      `${taskMark(task.id)} は完了しています。エスカレーションは開いている作業について上げてください。`,
    );
  const id = escalationId(given.nextEscalation);
  const made = onTheBoard(
    createEscalation(
      id,
      {
        ...request,
        draft: {},
      },
      now,
    ),
  );
  return {
    file: {
      ...given,
      nextEscalation: id + 1,
      escalations: [...given.escalations, made],
    },
    escalation: made,
  };
}

/**
 * What its raiser changes of a draft's words (`escalation edit`): `title`
 * and `markdown` (`--title`, `--body`) each replace that field whole;
 * whatever is not given is carried as it was (`amendedWords`). Nothing is
 * appended: a body is always written whole.
 */
export interface WordsChanges {
  readonly title?: string;
  readonly markdown?: string;
  /**
   * With `markdown`: whether the new body is raised with
   * `--no-visual-appropriate` (`Escalation.noVisualAppropriate`), set or
   * cleared with it. Without `markdown`, as it was.
   */
  readonly noVisualAppropriate?: boolean;
}

/**
 * Escalation `was`'s words with `changes` (`WordsChanges`): the whole
 * current text, every field the raiser did not replace carried.
 */
export function amendedWords(
  was: Pick<Escalation, "title" | "question">,
  changes: WordsChanges,
): { readonly title: string; readonly markdown: string } {
  return {
    title: changes.title === undefined ? was.title : checkTitle(changes.title),
    markdown:
      changes.markdown === undefined
        ? was.question.markdown
        : checkMarkdown(changes.markdown),
  };
}

/**
 * How the raiser changes escalation `one`'s words in the state it is in
 * now — the one fact `escalation edit` and `escalation reraise` both refuse
 * by, so neither names a command the other refuses:
 *
 * - a **draft** is its raiser's: amended in place (`editDraft`);
 * - a **withdrawn** one is raised again as it was (`reraiseRequest`), or,
 *   its words to change, followed by a new one (`RAISE_NEW`): a reraise
 *   never rewords;
 * - a **shown** one, in screening (the screener's and the leader's to read)
 *   or on the board (the master's), is no longer amended: what was read
 *   stays what was read. It is withdrawn when its member runs (the
 *   raiser is told), or by its raiser's or the leader's `escalation withdraw`, and then
 *   raised again;
 * - an **answered** one is followed by a new one.
 *
 * Said in the words the raiser reads, the command that works now named.
 */
export function howToReword(one: Escalation): string {
  const id = String(one.id);
  const ref = escalationRef(one.id);
  const words = `--title "…" で題を、--body - で本文をまるごと置き換えます`;
  switch (escalationState(one)) {
    case "draft":
      return `${ref} は下書き (draft) です。上げ直すのではなく escalation edit ${id} … で直してください (${words})。`;
    case "withdrawn": {
      const back = screenerSentBack(one);
      if (back !== undefined)
        return `${ref} はスクリーナーが${back.verdict === "return" ? "差し戻した" : "リーダーが決められるとした"}ものです (${back.reason})。上げ直すには、その理由への返事が要ります。escalation edit で直せるのは下書きだけです。${back.verdict === "leader" ? "自分で決めて進めるか、" : ""}${sentBackWays(id)}`;
      return `${ref} は取り下げられています (withdrawn${one.withdrawn?.note === undefined ? "" : `: ${one.withdrawn.note}`})。escalation edit で直せるのは下書きだけです。同じ文面のまま要るなら escalation reraise ${id} で上げ直せます (題・本文・種類・ボタン・リンク・添付などはそのまま)。文面を変えるなら、上げ直さず ${RAISE_NEW}。`;
    }
    case "screening":
    case "open":
      return `${ref} はもう下書きではないので直せません (${escalationState(one) === "screening" ? "screening: 審査中で、スクリーナーかリーダーが読んでいます" : "open: ボードに出ていて、マスターが読みます"})。読まれている文面は変えません (リーダーも直さず、直すべきなら上げた者に差し戻します)。タスクのメンバーが動き出すと DevHub が取り下げて上げた者に伝えます (待てないなら、上げた本人かリーダーが escalation withdraw ${id} で取り下げられます)。差し戻されたり取り下げられたりしたら、文面を変えるものは ${RAISE_NEW}。`;
    case "answered":
      return `${ref} には答えが出ています。続きの問いは ${RAISE_NEW} (答えに書かれたことも、要るなら本文に)。`;
  }
}

/**
 * What raising withdrawn escalation `one` again as a new one takes, said
 * to its raiser after the notice (`Escalations.tellRaiser`):
 * every flag it carried, named again (nothing is carried: `RAISE_NEW`),
 * and the rules `escalation new` would refuse this one by, read from the
 * same facts the refusals read (`ruledKinds` through the card's own
 * buttons, `CONTACT_RULE`), so one retry is enough.
 * `agents`: its task's agents now. The
 * leader's (`report_withdrawn`) is raised again by a leader turn, an
 * agent, so on a task with agents it names its contact; a member's is
 * itself by default. Empty for what `escalation new` does not raise
 * (`task done`'s, DevHub's).
 */
export function reattachWords(
  one: Escalation,
  agents: readonly { readonly agentId: AgentId; readonly name: string }[],
): string {
  if (one.origin === "devhub") return "";
  if (!(ASKED_KINDS as readonly string[]).includes(one.kind)) return "";
  const kind = one.kind as AskedKind;
  const flags: string[] = [];
  if (one.step !== undefined) flags.push(`--step ${one.step}`);
  if (one.suppress !== undefined)
    flags.push(
      `--event ${one.suppress.event}${one.suppress.subject === "" ? "" : ` --pr ${one.suppress.subject}`}`,
    );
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
    const kept =
      one.agentId === undefined
        ? undefined
        : agents.find((agent) => agent.agentId === one.agentId);
    if (kept !== undefined) flags.push(`--agent ${kept.agentId}`);
    rules.push(
      `${taskMark(one.taskId)} にはエージェントがいるので、リーダーが上げるときも --agent が要ります${kept === undefined ? ` (${agents.map((agent) => `${agent.agentId} (${agent.name})`).join("、")} のどれか)` : ` (前と同じ ${kept.agentId} (${kept.name}))`}`,
    );
  }
  const named =
    flags.length === 0
      ? "題と本文のほかに付け直すフラグはありません"
      : `付け直すもの: ${flags.join(" ")}`;
  return `${escalationRef(one.id)} を escalation new で新しく上げるなら、${named}。${rules.map((rule) => `${rule}。`).join("")}`;
}

/**
 * Why `by` may not change escalation `one`'s words, which another raised:
 * the leader stands in for the master and
 * never rewrites what a member wrote — the member is its author. What is to
 * be fixed goes back to the member, who fixes it and raises it anew: in
 * screening, by the leader's proxy answer (`escalation screen N answer`,
 * its words the member's instruction); on the board, withdrawn and the
 * member told (`agent send`). A draft's is `editDraft`'s own refusal.
 */
function othersToReword(one: Escalation): string {
  const id = String(one.id);
  const ref = escalationRef(one.id);
  const how =
    escalationState(one) === "screening"
      ? `代理判断の番なら escalation screen ${id} answer --text "<直すべき点。直して escalation new で新しく上げ直すこと>" --reason "<理由>" でメンバーに差し戻してください`
      : `マスターが答える前に直すべきなら、リーダーが escalation withdraw ${id} で取り下げ、agent send で上げた本人に直すべき点を伝えてください (本人が直して escalation new で新しく上げます)`;
  return `${ref} はほかの者 (${raiserOf(one)}) が上げたものなので、直せるのは上げた本人だけです。リーダーはマスターの代理で、メンバーのエスカレーションの文面を直しません: 直させるのはメンバーです。${how}。`;
}

/** Who takes an escalation back (`escalation withdraw`). */
export interface Withdrawer {
  readonly who: VerbCaller;
  readonly agentId?: AgentId;
}

/**
 * Whether `by` raised `one`: the Agent that did, under whatever id it goes now
 * (`TaskAgent.ranAs`; `agents`: its task's), or, neither named, an outside
 * caller. The one answer, for its words and for its end.
 */
function raised(
  one: Pick<Escalation, "raisedBy">,
  by: AgentId | undefined,
  agents: readonly TaskAgent[],
): boolean {
  const { raisedBy } = one;
  return (
    raisedBy === by ||
    (raisedBy !== undefined &&
      agents.some(
        (agent) => agent.agentId === by && agent.ranAs?.includes(raisedBy),
      ))
  );
}

/**
 * Why `by` may not take back `one`: it is its raiser's own to end, and the
 * leader's and the person's. DevHub's own stands on what it saw: only the
 * person's answer, or that reading false, takes it down, never a command (a
 * CLI's prompt answered around the person, `agent answer`). Undefined: they
 * may.
 */
export function withdrawRefusal(
  one: Escalation,
  by: Withdrawer,
  agents: readonly TaskAgent[],
): string | undefined {
  const may =
    by.who === "person" ||
    by.who === "leader" ||
    // No Agent named says nothing of who asks: never its raiser.
    (by.agentId !== undefined && raised(one, by.agentId, agents));
  if (may)
    return one.condition === undefined && one.origin !== "devhub"
      ? undefined
      : `${escalationRef(one.id)} は DevHub が見たことから上げたもの (${one.condition?.kind ?? one.kind}) です。答えるのはマスターだけで、そうでなければ元のことが終わると消えます。それまでにすることをメンバーに伝えてください (agent send)。`;
  return `${escalationRef(one.id)} は ${raiserOf(one)} が上げたものなので、取り下げられるのは上げた本人とリーダー、マスターだけです。何もしていません。もう要らないと思うなら、そのわけを添えてリーダーに頼んでください。`;
}

/**
 * The verdict by which the screener sent withdrawn `one` back to its raiser:
 * `return`, or, the leader's own, `leader` (the leader's to decide). Raised
 * again, it takes its raiser's reply to that (`returnsAnswered`): the same
 * words with nothing said would be judged the same.
 */
function screenerSentBack(
  one: Escalation,
): Exclude<EscalationScreener, { readonly verdict: "failed" }> | undefined {
  const { screener, origin } = one;
  return screener !== undefined &&
    screener.verdict !== "failed" &&
    (screener.verdict === "return" ||
      (screener.verdict === "leader" && origin === "leader"))
    ? screener
    : undefined;
}

/** What `escalation edit N` changes of the draft (`WordsChanges`). */
export type DraftChanges = WordsChanges;

/**
 * The file with draft `id` amended by `by` (`escalation edit`): refused
 * when it is not a draft, or `by` did not raise it.
 */
export function editDraft(
  file: TasksFile,
  id: EscalationId,
  by: AgentId | undefined,
  changes: DraftChanges,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const one = editableDraft(file, id, by);
  if (changes.title === undefined && changes.markdown === undefined)
    refuse("escalation edit には --title か --body を付けてください。");
  return amendDraft(file, one, changes);
}

/**
 * Escalation `id`, when `by` may amend its words now (`editDraft`): its
 * own draft, not held. Refused, saying what works instead, otherwise —
 * asked before anything is written for a new body (its pictures).
 */
export function editableDraft(
  file: TasksFile,
  id: EscalationId,
  by: AgentId | undefined,
): Escalation {
  const one = escalationIn(file, id);
  const own = raised(
    one,
    by,
    file.tasks.find((task) => task.id === one.taskId)?.agents ?? [],
  );
  if (!isDraft(one))
    refuse(
      // A member's, still being read, by another: back to its raiser,
      // never rewritten.
      one.origin === "member" &&
        one.raisedBy !== undefined &&
        !own &&
        isPending(one)
        ? othersToReword(one)
        : howToReword(one),
    );
  if (one.draft?.held !== undefined)
    refuse(
      `${escalationRef(id)} は一度マスターに出て、いまは ${raisedRef(one.draft.held.under)} の下で待っているので直せません (マスターが読んだかもしれません)。それが済めば元のまま出ます。もう要ることを言っていなければ escalation withdraw ${String(id)} で取り下げ、新しく上げてください。`,
    );
  if (!own)
    refuse(
      `${escalationRef(id)} は ${raiserOf(one)} の下書きです。直せるのは上げた本人だけです。${one.origin === "member" ? `リーダーはメンバーのエスカレーションの文面を直しません: agent send で本人に直すべき点を伝えてください (本人が escalation edit ${String(id)} … で直します)。` : ""}`,
    );
  return one;
}

function amendDraft(
  file: TasksFile,
  one: Escalation,
  changes: DraftChanges,
): { readonly file: TasksFile; readonly escalation: Escalation } {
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
  return {
    file: withEscalation(file, edited),
    escalation: edited,
  };
}

/**
 * The file with draft `id` made its task's escalation (`now`: its hour
 * runs from here): its raiser stopped and the slot empty, which the
 * caller read. A member's waits for the leader's screening, any other is
 * on the board. An `approval` keeps where its pull request was
 * (`heads`; absent: not known) as it was first shown: held back and shown
 * again, it is the same question.
 */
export function promoteDraft(
  file: TasksFile,
  id: EscalationId,
  now: number,
  heads?: ShownHeads,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const one = file.escalations.find((each) => each.id === id);
  if (one === undefined || !isDraft(one))
    refuse(`${escalationRef(id)} は下書きではありません。`);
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
  return {
    file: withEscalation(file, promoted),
    escalation: promoted,
  };
}

/**
 * The file with `own`, the `HEAD` of task `taskId`'s member's worktree,
 * filled in on its approvals shown before git had answered it
 * (`ShownHeads.own`); the file itself when none waits for it.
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

/** What DevHub raises (`raiseByDevhub`): an escalation on its condition. */
export interface DevhubRaise {
  /**
   * The open task to show it on, when it may be shown there; absent: it
   * names none (DevHub's own, an agent on no task) or may not be shown on
   * it — the store puts it on a tracking task made for it.
   */
  readonly taskId?: TaskId;
  readonly condition: Condition;
  readonly title: string;
  readonly markdown: string;
  /** The agent it is about, when it is about one. */
  readonly agentId?: AgentId;
  /** Its buttons (a CLI's choices, words for the leader to act on). */
  readonly options?: readonly string[];
  /** What "yes" does (a CLI's choice DevHub would pick). */
  readonly recommendation?: Escalation["recommendation"];
  /** Why it is raised, when someone said (the leader's `agent forward --note`). */
  readonly origin?: "devhub" | "leader";
  /** Its links (a `devhub:` link to where the person acts), with labels. */
  readonly links?: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
}

/** What `raiseByDevhub` did. */
export type DevhubRaised =
  /** One stands for the condition already: nothing changed. */
  | { readonly kind: "stands"; readonly escalation: Escalation }
  | { readonly kind: "raised"; readonly escalation: Escalation };

/** What stands for DevHub's `condition` in `file`, if anything. */
export function standingFor(
  file: TasksFile,
  condition: Condition,
): Escalation | undefined {
  return file.escalations.find((one) => standsFor(one, condition));
}

/**
 * The file with DevHub's escalation `raise` registered on task `taskId`
 * (see the module): nothing while one stands for its condition; else
 * raised on it, of its kind (`devhubKindOf`), pending: the store's
 * precedence (`applyPrecedence`) then puts back to the draft whichever of
 * it and what the task showed is outranked. The store picks `taskId` (its
 * task, else a tracking task): one not open, or one where a trouble
 * stands (`overridingTrouble`: the caller holds the raise), is a DevHub bug,
 * thrown.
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
  const task = file.tasks.find((one) => one.id === taskId);
  if (task === undefined || task.done !== undefined)
    throw new Error(
      `DevHub bug: DevHub's escalation on ${raise.condition.kind} ${raise.condition.subject} was put on ${taskMark(taskId)}, which is not open.`,
    );
  // A trouble standing there overrides it (`model/forMaster.ts`): the
  // caller holds it (`overridingTrouble`), its condition read again each pass.
  const trouble = overridingTrouble(file, taskId);
  if (trouble !== undefined)
    throw new Error(
      `DevHub bug: DevHub's escalation on ${raise.condition.kind} ${raise.condition.subject} was put on ${taskMark(taskId)}, where ${troubleRef(trouble.id)} stands: never both.`,
    );
  const kind = devhubKindOf(raise.condition);
  const options = raise.options ?? [];
  const made = createEscalation(
    escalationId(file.nextEscalation),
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
  );
  return {
    file: {
      ...file,
      nextEscalation: file.nextEscalation + 1,
      escalations: [...file.escalations, made],
    },
    raised: { kind: "raised", escalation: made },
  };
}

/**
 * The kind of what DevHub raises on `condition`: the condition's own, where
 * its buttons act on it (`KIND_CARDS`: a usage limit, a browser handed over,
 * a question about a secret); any other — a CLI's permission prompt or
 * question — is a plain `question`.
 */
export function devhubKindOf(condition: Condition): EscalationKind {
  return isEscalationKind(condition.kind) ? condition.kind : "question";
}

/** The file with escalation `id` withdrawn (`note`): closed, kept as it was. */
export function withdrawInFile(
  file: TasksFile,
  id: EscalationId,
  note: string | undefined,
  now: number,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const one = escalationIn(file, id);
  const withdrawn = withdrawEscalation(one, note, now);
  return {
    file: withEscalation(file, withdrawn),
    escalation: withdrawn,
  };
}

/**
 * What the screener is to be shown of the times `id` was sent back
 * (`Escalation.returns`), now that its raiser answers the last with `reply`,
 * raising again on `taskId`. Refused where nothing was sent back.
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
      `${escalationRef(id)} はスクリーナーに差し戻されたものではないので、--reply は付けられません。--reply${old.taskId === taskId ? "" : " と --returned"} を外してください。`,
    );
  if (old.taskId !== taskId)
    refuse(
      `${escalationRef(id)} は ${taskMark(old.taskId)} のものなので、${taskMark(taskId)} のエスカレーションの --returned には付けられません。`,
    );
  if (reply.trim() === "")
    refuse(
      `--reply が空です。差し戻しの理由 (${back.reason}) への返事を書いてください。`,
    );
  return [...(old.returns ?? []), { reason: back.reason, reply: reply.trim() }];
}

/**
 * The escalation to raise again for withdrawn `id` (`escalation reraise`):
 * a new escalation, the withdrawn one as it was — its title and body, kind,
 * step or event, buttons, recommendation, links and contact. Never
 * reworded: changed words are a new escalation (`RAISE_NEW`). Refused when
 * `id` was not withdrawn (an answered one's follow-up is new), and when the
 * screener sent it back and no `reply` to its reason comes with it
 * (`returnsAnswered`). Raising it is `raiseEscalation`'s; its attachments are
 * copied by the caller.
 */
export function reraiseRequest(
  file: TasksFile,
  id: EscalationId,
  reply?: string,
): NewEscalation {
  const old = file.escalations.find((one) => one.id === id);
  if (old === undefined)
    refuse(
      `${escalationRef(id)} はもう残っていません (閉じたものは最後の ${String(CLOSED_ESCALATIONS_KEPT)} 件だけ残ります)。${RAISE_NEW}。`,
    );
  if (old.condition !== undefined)
    refuse(
      `${escalationRef(id)} は DevHub が上げたものです。上げた理由がまだマスターを要する間は、DevHub が自分で上げ直します。`,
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
    ...(old.suppress === undefined ? {} : { suppress: old.suppress }),
    ...(old.agentId === undefined ? {} : { agentId: old.agentId }),
    // Its words as they were: so is its raiser's word on a visual.
    ...(returns === undefined ? {} : { returns }),
    ...(old.noVisualAppropriate === true
      ? { noVisualAppropriate: true as const }
      : {}),
    // Its buttons as they were raised: a question's own, a kind's card's.
    ...(old.question.options === undefined
      ? {}
      : { options: old.question.options }),
  };
}

/**
 * The leader's screening turn releases escalation `id` to the person
 * (`escalation screen … release`): shown now, as the member wrote it, with
 * its kind's buttons. Never an `approval`'s (`screenedKind`). Whether it
 * was screened is the caller's, before.
 */
export function releaseScreened(
  file: TasksFile,
  id: EscalationId,
  by: string,
  reason: string,
  now: number,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const was = escalationIn(file, id);
  const screened = screenEscalation(was, by, reason, now);
  const options = kindOptions(screened.kind);
  const passed: Escalation = {
    ...screened,
    question: {
      ...screened.question,
      ...(options === undefined ? {} : { options }),
    },
  };
  return {
    file: withEscalation(file, passed),
    escalation: passed,
  };
}

/**
 * An escalation raised straight to the board (not held for screening: the
 * leader's, DevHub's, `done`, an `approval`) as a release makes it: its
 * kind's buttons unless it brought its own.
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
  | { readonly kind: "unchanged"; readonly state: string }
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

/** The person's answer to escalation `id`, applied (see the module). */
export function answerInFile(
  file: TasksFile,
  id: EscalationId,
  markdown: string,
  now: number,
  choice?: string,
  /** Answered by DevHub's handler or router for the person: recorded on it. */
  by?: EscalationAnsweredBy,
): {
  readonly file: TasksFile;
  readonly escalation: Escalation;
  readonly outcome: AnswerOutcome;
} {
  const found = escalationIn(file, id);
  if (choice !== undefined && !isOpen(found))
    refuse("答えられるのは開いているエスカレーションだけです。");
  // A draft is not shown yet: nobody answers it (its raiser amends it).
  if (isDraft(found))
    refuse(
      `${escalationRef(id)} はまだ下書きで、マスターには出ていません。上げた者が止まり、タスクのメンバーが動いていないときに出ます。`,
    );
  // Open, or in the leader's screening, whose turn answers it
  // (`escalation screen N answer`).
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
