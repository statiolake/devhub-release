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
 * - **The premise** (an `approval`'s, never held for screening:
 *   `screenedKind`). Raised, it keeps its task's `premiseRev` and the pull
 *   request's head DevHub read; 「すすめてよい」 on
 *   a premise that moved records nothing (`stale`), and the leader is told
 *   「前提が変わっていた」 with the answer.
 * - **Idempotence.** An answer to one already closed changes nothing.
 *
 * Pure: on the tasks file, handed `now` and the heads.
 */

import {
  ASKED_KIND_FLAG,
  ASKED_KINDS,
  EscalationError,
  KIND_CARDS,
  answerEscalation,
  checkLinks,
  checkMarkdown,
  checkTitle,
  createEscalation,
  escalationState,
  heldUnderRef,
  isOpen,
  isDraft,
  isPending,
  isYes,
  OUTSIDE_RAISER,
  kindOptions,
  screenEscalation,
  specialOf,
  standsFor,
  withdrawEscalation,
  type Escalation,
  type EscalationCondition,
  type EscalationKind,
  type AskedKind,
  type NewEscalation,
} from "./escalations.js";
import { RAISE_NEW } from "./ruleCards.js";
import type { TasksFile } from "./tasks.js";
import { troubleRef } from "./troubles.js";
import { overridingTrouble } from "./forMaster.js";

/** A pull request's head now, by its key; undefined when it cannot be read. */
export type BranchHeads = (branch: string) => string | undefined;

function refuse(message: string): never {
  throw new EscalationError(message);
}

export interface RaiseOptions {
  /** Whether a task the file no longer holds was one (done, or dropped). */
  readonly finished?: (id: number) => boolean;
  /** The agent raising it, whose turn's stop shows its draft; absent: an outside caller. */
  readonly by?: string;
  /**
   * An `approval` (raised straight to the board, `screenedKind`): its pull
   * request's head DevHub read now, by the pull request's key, for its
   * premise.
   */
  readonly branches?: Readonly<Record<string, string>>;
}

/**
 * The most closed escalations (answered or withdrawn) the store keeps:
 * the board's past, `escalation show`, `escalation reraise`. The oldest
 * goes first.
 */
export const CLOSED_KEPT = 50;

/** The task's pending escalation, if any (one per task). */
export function pendingOn(
  file: TasksFile,
  taskId: number,
): Escalation | undefined {
  return file.escalations.find(
    (one) => one.taskId === taskId && isPending(one),
  );
}

/**
 * The file with an agent's escalation `request` registered as the task's
 * draft (`Escalation.draft`, raised by `by`), and it. Never refused for
 * another draft on the task: drafts wait their turn (`#promoteDrafts`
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
        ? `%${String(taskId)} は終わっています。エスカレーションは開いている作業について上げてください。`
        : `%${String(taskId)} はありません。task show で番号を確かめてください。`,
    );
  if (task.done !== undefined)
    refuse(
      `%${String(task.id)} は完了しています。エスカレーションは開いている作業について上げてください。`,
    );
  const id = given.nextEscalation;
  const made = onTheBoard(
    given,
    createEscalation(
      id,
      {
        ...request,
        draft: { ...(options.by === undefined ? {} : { by: options.by }) },
      },
      now,
    ),
    now,
    options.branches,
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
 * appended: a body is always written whole (statiolake/project-items#345).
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
 * by, so neither names a command the other refuses (statiolake/project-items#346):
 *
 * - a **draft** is its raiser's: amended in place (`editDraft`);
 * - a **withdrawn** one is raised again as it was (`reraiseRequest`), or,
 *   its words to change, followed by a new one (`RAISE_NEW`): a reraise
 *   never rewords;
 * - a **shown** one, in screening (the screener's and the leader's to read)
 *   or on the board (the master's), is no longer amended: what was read
 *   stays what was read. It is withdrawn when its member runs (the
 *   raiser is told), or by the leader's `escalation withdraw`, and then
 *   raised again;
 * - an **answered** one is followed by a new one.
 *
 * Said in the words the raiser reads, the command that works now named.
 */
export function howToReword(one: Escalation): string {
  const id = String(one.id);
  const words = `--title "…" で題を、--body - で本文をまるごと置き換えます`;
  switch (escalationState(one)) {
    case "draft":
      return `!${id} は下書き (draft) です。上げ直すのではなく escalation edit ${id} で直してください (${words})。`;
    case "withdrawn":
      if (screenerSentBack(one))
        return `!${id} はスクリーナーが${one.screener?.verdict === "return" ? "差し戻した" : "リーダーが決められるとした"}ものなので、同じ文面のままでは上げ直せません (${one.screener?.reason ?? ""})。escalation edit で直せるのは下書きだけです。${one.screener?.verdict === "leader" ? "自分で決めて進めるか、" : ""}理由を踏まえて書き直し、${RAISE_NEW}。`;
      return `!${id} は取り下げられています (withdrawn${one.withdrawn?.note === undefined ? "" : `: ${one.withdrawn.note}`})。escalation edit で直せるのは下書きだけです。同じ文面のまま要るなら escalation reraise ${id} で上げ直せます (題・本文・種類・ボタン・リンク・添付などはそのまま)。文面を変えるなら、上げ直さず ${RAISE_NEW}。`;
    case "screening":
    case "open":
      return `!${id} はもう下書きではないので直せません (${escalationState(one) === "screening" ? "screening: 審査中で、スクリーナーかリーダーが読んでいます" : "open: ボードに出ていて、マスターが読みます"})。読まれている文面は変えません (リーダーも直さず、直すべきなら上げた者に差し戻します)。タスクのメンバーが動き出すと DevHub が取り下げて上げた者に伝えます (リーダーなら escalation withdraw ${id} で取り下げられます)。差し戻されたり取り下げられたりしたら、文面を変えるものは ${RAISE_NEW}。`;
    case "answered":
      return `!${id} には答えが出ています。続きの問いは ${RAISE_NEW} (答えに書かれたことも、要るなら本文に)。`;
  }
}

/**
 * What raising withdrawn escalation `one` again as a new one takes, said
 * to its raiser after the notice (`OrchestratorService.#tellRaiser`):
 * every flag it carried, named again (nothing is carried: `RAISE_NEW`),
 * and the rules `escalation new` would refuse this one by, read from the
 * same facts the refusals read (`ruledKinds` through the card's own
 * buttons, `CONTACT_RULE`), so one retry is enough
 * (statiolake/project-items#387). `agents`: its task's agents now. The
 * leader's (`report_withdrawn`) is raised again by a leader turn, an
 * agent, so on a task with agents it names its contact; a member's is
 * itself by default. Empty for what `escalation new` does not raise
 * (`task done`'s, DevHub's).
 */
export function reattachWords(
  one: Escalation,
  agents: readonly { readonly agentId: string; readonly name: string }[],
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
      `%${String(one.taskId)} にはエージェントがいるので、リーダーが上げるときも --agent が要ります${kept === undefined ? ` (${agents.map((agent) => `${agent.agentId} (${agent.name})`).join("、")} のどれか)` : ` (前と同じ ${kept.agentId} (${kept.name}))`}`,
    );
  }
  const named =
    flags.length === 0
      ? "題と本文のほかに付け直すフラグはありません"
      : `付け直すもの: ${flags.join(" ")}`;
  return `!${String(one.id)} を escalation new で新しく上げるなら、${named}。${rules.map((rule) => `${rule}。`).join("")}`;
}

/**
 * Who raised escalation `one`, when an agent did and it is known: its
 * draft's raiser, its screening's, else a member's contact (the member
 * asks for itself). Undefined: an outside caller's, or not known.
 */
function raiserOf(one: Escalation): string | undefined {
  const by = one.draft?.by ?? one.screening?.by;
  if (by !== undefined) return by === OUTSIDE_RAISER ? undefined : by;
  return one.origin === "member" ? one.agentId : undefined;
}

/**
 * Why `by` may not change escalation `one`'s words, which another raised
 * (statiolake/project-items#368): the leader stands in for the master and
 * never rewrites what a member wrote — the member is its author. What is to
 * be fixed goes back to the member, who fixes it and raises it anew: in
 * screening, by the leader's proxy answer (`escalation screen N answer`,
 * its words the member's instruction); on the board, withdrawn and the
 * member told (`agent send`). A draft's is `editDraft`'s own refusal.
 */
function othersToReword(one: Escalation): string {
  const id = String(one.id);
  const how =
    escalationState(one) === "screening"
      ? `代理判断の番なら escalation screen ${id} answer --text "<直すべき点。直して escalation new で新しく上げ直すこと>" --reason "<理由>" でメンバーに差し戻してください`
      : `マスターが答える前に直すべきなら、escalation withdraw ${id} で取り下げ、agent send で上げた本人に直すべき点を伝えてください (本人が直して escalation new で新しく上げます)`;
  return `!${id} はほかの者 (${raiserOf(one) ?? OUTSIDE_RAISER}) が上げたものなので、直せるのは上げた本人だけです。リーダーはマスターの代理で、メンバーのエスカレーションの文面を直しません: 直させるのはメンバーです。${how}。`;
}

/**
 * Whether the screener sent withdrawn `one` back to its raiser: `return`,
 * or, the leader's own, `leader` (the leader's to decide). The same words
 * raised again would be judged the same: never reraised as they are.
 */
function screenerSentBack(one: Escalation): boolean {
  const verdict = one.screener?.verdict;
  return (
    verdict === "return" || (verdict === "leader" && one.origin === "leader")
  );
}

/** What `escalation edit N` changes of the draft (`WordsChanges`). */
export type DraftChanges = WordsChanges;

/**
 * The file with draft `id` amended by `by` (`escalation edit`): refused
 * when it is not a draft, or `by` did not raise it.
 */
export function editDraft(
  file: TasksFile,
  id: number,
  by: string | undefined,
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
  id: number,
  by: string | undefined,
): Escalation {
  const one = file.escalations.find((each) => each.id === id);
  if (one === undefined)
    refuse(
      `!${String(id)} はありません。escalation list で番号を確かめてください。`,
    );
  const raiser = raiserOf(one);
  if (!isDraft(one))
    refuse(
      // A member's, still being read, by another: back to its raiser,
      // never rewritten.
      one.origin === "member" &&
        raiser !== undefined &&
        raiser !== by &&
        isPending(one)
        ? othersToReword(one)
        : howToReword(one),
    );
  if (one.draft?.held !== undefined)
    refuse(
      `!${String(id)} は一度マスターに出て、いまは ${heldUnderRef(one.draft.held)} の下で待っているので直せません (マスターが読んだかもしれません)。それが済めば元のまま出ます。もう要ることを言っていなければ escalation withdraw ${String(id)} で取り下げ、新しく上げてください。`,
    );
  if (one.draft?.by !== by)
    refuse(
      `!${String(id)} は ${one.draft?.by === undefined ? OUTSIDE_RAISER : one.draft.by} の下書きです。直せるのは上げた本人だけです。${one.origin === "member" ? `リーダーはメンバーのエスカレーションの文面を直しません: agent send で本人に直すべき点を伝えてください (本人が escalation edit ${String(id)} で直します)。` : ""}`,
    );
  return one;
}

function amendDraft(
  file: TasksFile,
  one: Escalation,
  changes: DraftChanges,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const id = one.id;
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
    file: {
      ...file,
      escalations: file.escalations.map((each) =>
        each.id === id ? edited : each,
      ),
    },
    escalation: edited,
  };
}

/**
 * The file with draft `id` made its task's escalation (`now`: its hour
 * runs from here): its raiser stopped and the slot empty, which the
 * caller read. A member's waits for the leader's screening, any other is
 * on the board.
 */
export function promoteDraft(
  file: TasksFile,
  id: number,
  now: number,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const one = file.escalations.find((each) => each.id === id);
  if (one === undefined || !isDraft(one))
    refuse(`!${String(id)} は下書きではありません。`);
  const { draft: _draft, ...rest } = one;
  void _draft;
  const promoted: Escalation = {
    ...rest,
    createdAt: now,
    question: { ...rest.question, at: now },
  };
  return {
    file: {
      ...file,
      escalations: file.escalations.map((each) =>
        each.id === id ? promoted : each,
      ),
    },
    escalation: promoted,
  };
}

/** What DevHub raises (`raiseByDevhub`): an escalation on its condition. */
export interface DevhubRaise {
  /**
   * The open task to show it on, when it may be shown there; absent: it
   * names none (DevHub's own, an agent on no task) or may not be shown on
   * it — the store puts it on a tracking task made for it.
   */
  readonly taskId?: number;
  readonly condition: EscalationCondition;
  readonly title: string;
  readonly markdown: string;
  /** The agent it is about, when it is about one. */
  readonly agentId?: string;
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
  condition: EscalationCondition,
): Escalation | undefined {
  return file.escalations.find((one) => standsFor(one, condition));
}

/**
 * Whether DevHub's raise may be shown on task `taskId` (see the module):
 * it is open and its slot is free (nothing pending on it: shown or
 * screened).
 */
export function slotFree(file: TasksFile, taskId: number): boolean {
  const task = file.tasks.find((one) => one.id === taskId);
  return (
    task !== undefined &&
    task.done === undefined &&
    pendingOn(file, taskId) === undefined
  );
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
  taskId: number,
  now: number,
): { readonly file: TasksFile; readonly raised: DevhubRaised } {
  const standing = standingFor(file, raise.condition);
  if (standing !== undefined)
    return { file, raised: { kind: "stands", escalation: standing } };
  const task = file.tasks.find((one) => one.id === taskId);
  if (task === undefined || task.done !== undefined)
    throw new Error(
      `DevHub bug: DevHub's escalation on ${raise.condition.kind} ${raise.condition.subject} was put on %${String(taskId)}, which is not open.`,
    );
  // A trouble standing there overrides it (`model/forMaster.ts`): the
  // caller holds it (`overridingTrouble`), its condition read again each pass.
  const trouble = overridingTrouble(file, taskId);
  if (trouble !== undefined)
    throw new Error(
      `DevHub bug: DevHub's escalation on ${raise.condition.kind} ${raise.condition.subject} was put on %${String(taskId)}, where ${troubleRef(trouble.id)} stands: never both.`,
    );
  const kind = devhubKindOf(raise.condition);
  const options = raise.options ?? [];
  const made = createEscalation(
    file.nextEscalation,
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
 * The condition DevHub raises a `browser_handover` on: a member's `browser
 * ask` waiting on the person (`browserHandoverMarks`).
 */
export const BROWSER_HANDOVER_CONDITION = "browser_handover";

/**
 * A `browser_handover`'s marks: the agent and when it asked — each ask its
 * own condition, so a new ask is raised afresh and a decline reaches only
 * the ask it was raised on.
 */
export function browserHandoverMarks(agentId: string, since: number): string {
  return `agent=${agentId} since=${String(since)}`;
}

/** The agent and the ask's time a `browser_handover`'s marks name. */
export function readBrowserHandoverMarks(
  marks: string,
): { readonly agentId: string; readonly since: number } | undefined {
  const match = /^agent=(\S+) since=(\d+)$/u.exec(marks);
  if (match === null) return undefined;
  return { agentId: match[1]!, since: Number(match[2]) };
}

/** The condition DevHub raises a `usage_limit` on (`Task.usageWait`). */
export const USAGE_LIMIT_CONDITION = "usage_limit";

/**
 * The kind of what DevHub raises on `condition`: a member stopped at a
 * usage limit is a `usage_limit`, a `browser ask` a `browser_handover`
 * (each a live request whose buttons act on it); anything else — a CLI's
 * permission prompt or question — a plain `question`.
 */
export function devhubKindOf(condition: EscalationCondition): EscalationKind {
  if (condition.kind === USAGE_LIMIT_CONDITION) return "usage_limit";
  if (condition.kind === BROWSER_HANDOVER_CONDITION) return "browser_handover";
  return "question";
}

/** The file with escalation `id` withdrawn (`note`): closed, kept as it was. */
export function withdrawInFile(
  file: TasksFile,
  id: number,
  note: string | undefined,
  now: number,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const one = file.escalations.find((each) => each.id === id);
  if (one === undefined)
    refuse(
      `!${String(id)} はありません。escalation list で番号を確かめてください。`,
    );
  const withdrawn = withdrawEscalation(one, note, now);
  return {
    file: {
      ...file,
      escalations: file.escalations.map((each) =>
        each.id === id ? withdrawn : each,
      ),
    },
    escalation: withdrawn,
  };
}

/**
 * The escalation to raise again for withdrawn `id` (`escalation reraise`):
 * a new escalation, the withdrawn one as it was — its title and body, kind,
 * step or event, buttons, recommendation, links and contact. Never
 * reworded: changed words are a new escalation (`RAISE_NEW`). Refused when
 * `id` was not withdrawn (an answered one's follow-up is new), and when the
 * screener sent it back (`return`, or, the leader's own, `leader`): the
 * same words would be judged the same, so its reason is said and what to
 * do instead. Raising it is `raiseEscalation`'s; its attachments are
 * copied by the caller.
 */
export function reraiseRequest(file: TasksFile, id: number): NewEscalation {
  const old = file.escalations.find((one) => one.id === id);
  if (old === undefined)
    refuse(
      `!${String(id)} はもう残っていません (閉じたものは最後の ${String(CLOSED_KEPT)} 件だけ残ります)。${RAISE_NEW}。`,
    );
  if (old.condition !== undefined)
    refuse(
      `!${String(id)} は DevHub が上げたものです。上げた理由がまだマスターを要する間は、DevHub が自分で上げ直します。`,
    );
  if (escalationState(old) !== "withdrawn" || screenerSentBack(old))
    refuse(howToReword(old));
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
  id: number,
  by: string,
  reason: string,
  now: number,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const was = file.escalations.find((one) => one.id === id);
  if (was === undefined)
    refuse(
      `!${String(id)} はありません。escalation list で番号を確かめてください。`,
    );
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
    file: {
      ...file,
      escalations: file.escalations.map((one) =>
        one.id === id ? passed : one,
      ),
    },
    escalation: passed,
  };
}

/**
 * An escalation raised straight to the board (not held for screening: the
 * leader's, DevHub's, `done`, an `approval`) as a release makes it: its
 * kind's buttons unless it brought its own, and an `approval`'s premise
 * taken now: the task's substance and the pull request's head DevHub read
 * (`branches`), checked again when 「すすめてよい」 arrives.
 */
export function onTheBoard(
  file: TasksFile,
  made: Escalation,
  now: number,
  branches: Readonly<Record<string, string>> = {},
): Escalation {
  if (made.screening !== undefined) return made;
  const options = made.question.options ?? kindOptions(made.kind);
  return {
    ...made,
    question: {
      ...made.question,
      ...(options === undefined ? {} : { options }),
    },
    ...(made.step !== undefined
      ? { premise: { tasks: revOf(file, made.taskId), branches, at: now } }
      : {}),
  };
}

/** Its task's `premiseRev`, by id: what an approval rests on. */
function revOf(
  file: TasksFile,
  taskId: number | undefined,
): Record<string, number> {
  const task = file.tasks.find((one) => one.id === taskId);
  return task === undefined ? {} : { [String(taskId)]: task.premiseRev };
}

/** How `one`'s premise moved since it was asked; empty: it holds. */
export function premiseProblems(
  file: TasksFile,
  one: Escalation,
  heads: BranchHeads,
): string[] {
  const premise = one.premise;
  if (premise === undefined) return [];
  const out: string[] = [];
  for (const [id, rev] of Object.entries(premise.tasks)) {
    const task = file.tasks.find((candidate) => String(candidate.id) === id);
    if (task === undefined) out.push(`%${id} がなくなった`);
    else if (task.premiseRev !== rev)
      out.push(
        `%${id} が変わった (rev ${String(rev)} → ${String(task.premiseRev)})`,
      );
  }
  for (const [name, head] of Object.entries(premise.branches)) {
    // An approval's pull request is kept by its key (`…/pull/12`).
    const what = /\/pull\/\d+$/u.test(name)
      ? `PR ${name} の head`
      : `branch ${name}`;
    const now = heads(name)?.toLowerCase();
    if (now === undefined) out.push(`${what} の先頭を読めない`);
    else if (!now.startsWith(head) && !head.startsWith(now))
      out.push(`${what} が動いた (${head.slice(0, 7)} → ${now.slice(0, 7)})`);
  }
  return out;
}

export type AnswerOutcome =
  /** Closed already: nothing changed. */
  | { readonly kind: "unchanged"; readonly state: string }
  /**
   * Words (and a quick reply that is no special button): recorded, for
   * the leader to act on — with how the premise had moved, if it had.
   */
  | { readonly kind: "answered"; readonly moved?: readonly string[] }
  /**
   * A special button (「すすめてよい」, 「完了」) or "yes" to
   * the recommendation, its premise holding: DevHub carries it out by
   * rule, and the answer goes to the leader.
   */
  | { readonly kind: "accepted" }
  /**
   * The go-ahead on a premise that moved: nothing carried out, the answer
   * recorded and on its way to the leader with how it moved.
   */
  | { readonly kind: "stale"; readonly reasons: readonly string[] };

/** The person's answer to escalation `id`, applied (see the module). */
export function answerInFile(
  file: TasksFile,
  id: number,
  markdown: string,
  now: number,
  heads: BranchHeads,
  choice?: string,
): {
  readonly file: TasksFile;
  readonly escalation: Escalation;
  readonly outcome: AnswerOutcome;
} {
  let found = file.escalations.find((candidate) => candidate.id === id);
  if (found === undefined)
    refuse(
      `!${String(id)} はありません。escalation list で番号を確かめてください。`,
    );
  if (choice !== undefined && !isOpen(found))
    refuse("答えられるのは開いているエスカレーションだけです。");
  // A draft is not shown yet: nobody answers it (its raiser amends it).
  if (isDraft(found))
    refuse(
      `!${String(id)} はまだ下書きで、マスターには出ていません。上げた者が止まり、タスクのメンバーが動いていないときに出ます。`,
    );
  // The leader's screening turn answers it (`escalation screen N answer`):
  // no longer waiting for screening, it is answered as an open one.
  if (found.screening !== undefined) {
    const { screening: _held, ...shown } = found;
    void _held;
    const unscreened: Escalation = shown;
    found = unscreened;
    file = {
      ...file,
      escalations: file.escalations.map((candidate) =>
        candidate.id === id ? unscreened : candidate,
      ),
    };
  }
  const one = found;
  if (!isOpen(one))
    return {
      file,
      escalation: one,
      outcome: { kind: "unchanged", state: escalationState(one) },
    };
  const replace = (base: TasksFile, next: Escalation): TasksFile => ({
    ...base,
    escalations: base.escalations.map((candidate) =>
      candidate.id === id ? next : candidate,
    ),
  });
  const base = answerEscalation(one, markdown, now, choice);
  const decision = choice ?? markdown;
  const special = specialOf(one, decision);
  const yes =
    special !== undefined ||
    (KIND_CARDS[one.kind].specials === undefined &&
      one.recommendation !== undefined &&
      isYes(one, decision));
  const reasons = premiseProblems(file, one, heads);
  if (!yes)
    return {
      file: replace(file, base),
      escalation: base,
      outcome: {
        kind: "answered",
        ...(reasons.length === 0 ? {} : { moved: reasons }),
      },
    };
  if (reasons.length > 0)
    return {
      file: replace(file, base),
      escalation: base,
      outcome: { kind: "stale", reasons },
    };
  const answered: Escalation = {
    ...base,
    answer: { ...base.answer!, accepted: true },
  };
  return {
    file: replace(file, answered),
    escalation: answered,
    outcome: { kind: "accepted" },
  };
}
