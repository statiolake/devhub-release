/**
 * The ledger (`docs/orchestrator.md`, "The ledger"): every condition DevHub
 * tells someone about — the leader, a task's member, the person — is one
 * row, kept in the tasks file (`TasksFile.standings`) while the condition
 * holds, with how many times it was said. One rule for all of them: while
 * condition C holds about subject S, say it to its reader at most `limit`
 * times per marks, and when it still holds after that, do what the kind's
 * row says (`then`). A restart of DevHub reads the rows back, so nothing
 * is said twice and no count is forgotten.
 *
 * - **Rules** are pure functions of the facts: each returns the conditions
 *   holding now within what it looked at (its scope). `standingsNow` turns
 *   them into rows: the same condition (subject, kind, marks) keeps its
 *   count, a new one starts at none, one that no longer holds is gone.
 * - **Marks.** Other marks are another condition: the count starts again.
 *   A kind with a count (`count`: unresolved threads, comments) is new
 *   again only when the count passes the highest recorded.
 * - **The kinds** differ only by their row in `STANDING_KINDS`: whom it is
 *   said to (`to`), what says it (`via`), how many times (`limit`), and what
 *   follows when it still holds after them (`then`).
 *   - `notice` kinds go to one leader turn about the task with its other
 *     notices; `screening` and `question` each by a leader turn of their
 *     own. Those that retry are given once and once more (the leader's one
 *     retry); then DevHub raises an escalation on it (`then`: a
 *     `devhub_bug`, `#raiseExhausted`), its condition the row's.
 *   - `own` kinds are said by a turn or message their rule sends itself
 *     (`untracked_issue`, `gate_check`, `illegal_wait`, …).
 *   - `member` kinds (`ci_failing`, `review_comments`, `comment`, …) are
 *     the task's observations: the loop's `deliver` gives the member all
 *     that wait in one message, each said once while it holds.
 *   - A **one-off** (`direct_talk`, `report_withdrawn`, `workflow_check`,
 *     and DevHub's own to the main leader: `gate_removed`, `links_changed`,
 *     `workflow_reset`, `workflow_guard`, and a script's `emitted` while off) is said once and gone: it has no condition that
 *     stands.
 *
 * Pure.
 */

import { taskSubject } from "./subject.js";

export const STANDING_KINDS_LIST = [
  "start_member",
  "stalled",
  "start_failed",
  "wait_unrecorded",
  "workflow_unmatched",
  "cleanup_leftovers",
  "gate_overdue",
  "deadline_passed",
  "direct_talk",
  "report_withdrawn",
  "screening",
  "question",
  "untracked_issue",
  "dependency_sync",
  "sync_refused",
  "illegal_wait",
  "agent_untasked",
  "gate_check",
  "gate_removed",
  "links_changed",
  "workflow_reset",
  "workflow_guard",
  "emitted",
  "ci_failing",
  "review_comments",
  "pr_under_closed_issue",
  "comment",
  "conflict",
  "mention",
  "pr_closed",
  "workflow_check",
] as const;

export type StandingKind = (typeof STANDING_KINDS_LIST)[number];

/** How the rows of one kind are said, and what follows when they are not settled. */
export interface KindRule {
  /** Its words, as a line and a DevHub bug name it. */
  readonly title: string;
  /** Whom it is said to. */
  readonly to: "leader" | "member" | "person";
  /**
   * What says it: a leader turn about the task with its other notices
   * (`notice`, the loop's `notify`), one of its own (`screening`,
   * `question`), a turn or an act its rule sends or does itself (`own`),
   * or the loop's message to the task's member with the task's other
   * observations (`member`, the loop's `deliver`). Nothing of the ledger
   * goes to the person: what needs the person is an escalation
   * (`model/escalations.ts`).
   */
  readonly via: "notice" | "screening" | "question" | "own" | "member";
  /** How many times it is said per marks: once, or once and its one retry. */
  readonly limit: 1 | 2;
  /** Said once and gone: it has no condition that stands. */
  readonly oneOff?: true;
  /**
   * Whether a turn that says it goes stale while it waits (a fork's slot,
   * a failed fork's hold): `false`, never — a one-off is off the ledger
   * once given, so nothing there tells whether it still holds; it goes
   * whatever waited beside it. Absent: it goes only while it still stands.
   */
  readonly stale?: false;
  /**
   * What DevHub does once it was said `limit` times and still holds: raise
   * an escalation on it (`model/escalations.ts`) — a DevHub bug
   * (`devhub_bug`: a failure that is almost always DevHub's own or a design
   * error, 「リトライ」 counting it afresh), or the member's question it is
   * (`forward`, which the person can answer); absent: nothing more. While
   * that escalation is pending, the row is said no more.
   */
  readonly then?: "devhub_bug" | "forward";
}

/** Every kind's rule: the one place a kind's handling is read from. */
export const STANDING_KINDS: Readonly<Record<StandingKind, KindRule>> = {
  start_member: {
    title: "担当のメンバーがいない",
    to: "leader",
    via: "notice",
    limit: 2,
    then: "devhub_bug",
  },
  stalled: {
    title: "止まっている",
    to: "leader",
    via: "notice",
    limit: 2,
    then: "devhub_bug",
  },
  start_failed: {
    title: "起動に失敗した",
    to: "leader",
    via: "notice",
    limit: 2,
    then: "devhub_bug",
  },
  wait_unrecorded: {
    title: "待ちが記録されていない",
    to: "leader",
    via: "notice",
    limit: 2,
    then: "devhub_bug",
  },
  workflow_unmatched: {
    title: "ワークフローの工程に当てはまらない",
    to: "leader",
    via: "notice",
    limit: 2,
    then: "devhub_bug",
  },
  cleanup_leftovers: {
    title: "完了・外すときの後片付けが worktree に残った作業で止まった",
    to: "leader",
    via: "notice",
    limit: 2,
    then: "devhub_bug",
  },
  gate_overdue: {
    title: "ゲートが予定を過ぎた",
    to: "leader",
    via: "own",
    limit: 1,
  },
  deadline_passed: {
    title: "期限を過ぎた",
    to: "leader",
    via: "notice",
    limit: 1,
  },
  direct_talk: {
    title: "マスターとの直接対話が終わった",
    to: "leader",
    via: "notice",
    limit: 1,
    oneOff: true,
    stale: false,
  },
  report_withdrawn: {
    title:
      "リーダーの報告を取り下げた (1 時間たった、またはメンバーが動き出した)",
    to: "leader",
    via: "notice",
    limit: 1,
    oneOff: true,
    stale: false,
  },
  screening: {
    title: "メンバーのエスカレーションの審査に判定が出ない",
    to: "leader",
    via: "screening",
    limit: 2,
    then: "devhub_bug",
  },
  question: {
    title: "メンバーの質問に答えが出ない",
    to: "leader",
    via: "question",
    limit: 2,
    then: "forward",
  },

  untracked_issue: {
    title: "担当になった未追跡の Issue",
    to: "leader",
    via: "own",
    limit: 1,
  },
  dependency_sync: {
    title: "依存の GitHub 同期で取り込めないもの",
    to: "leader",
    via: "own",
    limit: 1,
  },
  sync_refused: {
    title: "GitHub の blocked-by に書けなかった",
    to: "leader",
    via: "own",
    limit: 1,
  },
  illegal_wait: {
    title: "待たないように言った",
    to: "member",
    via: "own",
    limit: 1,
  },
  agent_untasked: {
    title: "管理下のエージェントがどのタスクにも紐づいていない",
    to: "leader",
    via: "own",
    limit: 1,
  },
  gate_check: {
    title: "外のことを待つゲートの確認の時期",
    to: "leader",
    via: "own",
    limit: 1,
  },
  gate_removed: {
    title: "DevHub がゲートを外した",
    to: "leader",
    via: "own",
    limit: 1,
    oneOff: true,
    stale: false,
  },
  links_changed: {
    title: "タスクのリンクを DevHub が直した",
    to: "leader",
    via: "own",
    limit: 1,
    oneOff: true,
    stale: false,
  },
  workflow_reset: {
    title: "起動時にワークフローの入口へ入れた",
    to: "leader",
    via: "own",
    limit: 1,
    oneOff: true,
    stale: false,
  },
  workflow_guard: {
    title: "承認のない工程の移動を GitHub で戻した (戻せなかった)",
    to: "leader",
    via: "own",
    limit: 1,
    oneOff: true,
    stale: false,
  },
  emitted: {
    title: "off の間にスクリプトが送った知らせ (orchestrator emit)",
    to: "leader",
    via: "own",
    limit: 1,
    oneOff: true,
    stale: false,
  },
  ci_failing: { title: "CI が落ちた", to: "member", via: "member", limit: 1 },
  review_comments: {
    title: "未解決のレビュー",
    to: "member",
    via: "member",
    limit: 1,
  },
  pr_under_closed_issue: {
    title: "閉じた Issue の下の PR",
    to: "member",
    via: "member",
    limit: 1,
  },
  comment: { title: "新しいコメント", to: "member", via: "member", limit: 1 },
  conflict: {
    title: "PR が衝突している",
    to: "member",
    via: "member",
    limit: 1,
  },
  mention: {
    title: "メンション・レビュー依頼",
    to: "member",
    via: "member",
    limit: 1,
  },
  pr_closed: {
    title: "PR が閉じた・マージされた",
    to: "member",
    via: "member",
    limit: 1,
  },
  workflow_check: {
    title: "ワークフローの工程を直す",
    to: "member",
    via: "member",
    limit: 1,
    oneOff: true,
  },
};

export function isStandingKind(value: string): value is StandingKind {
  return (STANDING_KINDS_LIST as readonly string[]).includes(value);
}

/** One row of the ledger. */
export interface Standing {
  /** What it is about (`subjectKey`). */
  readonly subject: string;
  readonly kind: StandingKind;
  /** The condition's marks: other marks are another condition. */
  readonly marks: string;
  /** What it says: the condition and its evidence, in a few lines. */
  readonly text: string;
  /** When the condition was first recorded with these marks. */
  readonly at: number;
  /**
   * A count where more is new (unresolved threads, comments): the highest
   * recorded while it holds — only a count past it is a new condition.
   */
  readonly count?: number;
  /** How many times it was said. */
  readonly given: number;
}

/**
 * `rows` with a one-off to the main leader about no task (`gate_removed`,
 * `links_changed`, `workflow_reset`) for each of `texts`, kept until it is
 * said: its marks are its words, so the same words kept twice are one row.
 */
export function withOneOffs(
  rows: readonly Standing[],
  kind:
    | "gate_removed"
    | "links_changed"
    | "workflow_reset"
    | "workflow_guard"
    | "emitted",
  texts: readonly string[],
  at: number,
): readonly Standing[] {
  const out = [...rows];
  for (const text of texts) {
    const row: Standing = {
      subject: "devhub",
      kind,
      // Identical texts fold into one row (an `emitted` text starts with
      // its type: the same type and text are one).
      marks: text,
      text,
      at,
      given: 0,
    };
    if (!out.some((one) => sameCondition(one, row))) out.push(row);
  }
  return out;
}

/** What a rule finds holding now. */
export interface Condition {
  readonly subject: string;
  readonly kind: StandingKind;
  readonly marks: string;
  readonly text: string;
  readonly count?: number;
}

/** A row's condition, as a line that says it carries it (`conditions`). */
export function conditionOf(row: Standing): Condition {
  return {
    subject: row.subject,
    kind: row.kind,
    marks: row.marks,
    text: row.text,
    ...(row.count === undefined ? {} : { count: row.count }),
  };
}

/** The same condition: one subject, kind and marks. */
export function sameCondition(
  a: Pick<Standing, "subject" | "kind" | "marks">,
  b: Pick<Standing, "subject" | "kind" | "marks">,
): boolean {
  return a.subject === b.subject && a.kind === b.kind && a.marks === b.marks;
}

/**
 * What a rule could not read now, as a test on a row's condition: a row it
 * covers stands as it is — its count, its turns, its number on the board —
 * neither cleared nor said afresh, until the rule reads it. NotRead is not
 * false: a row is cleared only when its rule read the condition false.
 * Every rule says it (`standingsNow`); one that read everything in its
 * scope says `READ_IN_FULL`.
 */
export type NotRead = (
  row: Pick<Standing, "subject" | "kind" | "marks">,
) => boolean;

/** A rule that read every condition in its scope now. */
export const READ_IN_FULL: NotRead = () => false;

/**
 * The rows a rule looked at (`before`, its scope), after it found
 * `holding` and could not read `notRead`: each condition holding now kept
 * (with its count when its marks are the same, else afresh), a one-off
 * kept until it was said, a row it could not read kept as it stands,
 * everything else — read and false — gone. `added`: one-offs raised since
 * (direct talk ended).
 */
export function standingsNow(
  before: readonly Standing[],
  holding: readonly Condition[],
  notRead: NotRead,
  now: number,
  added: readonly Condition[] = [],
): readonly Standing[] {
  const out: Standing[] = [];
  for (const one of before)
    if (STANDING_KINDS[one.kind].oneOff === true && one.given === 0)
      out.push(one);
  for (const one of added)
    if (!out.some((kept) => sameCondition(kept, one)))
      out.push({ ...one, at: now, given: 0 });
  for (const one of holding) {
    if (STANDING_KINDS[one.kind].oneOff === true) continue;
    const was = before.find((old) => sameCondition(old, one));
    const more = (one.count ?? 0) > (was?.count ?? 0);
    out.push(
      was === undefined || more
        ? { ...one, at: now, given: 0 }
        : { ...was, text: one.text },
    );
  }
  for (const one of before)
    if (notRead(one) && !out.some((kept) => sameCondition(kept, one)))
      out.push(one);
  return out;
}

/**
 * The rows to be said now by `via`: under their limit (the caller leaves
 * out those an escalation stands for).
 */
export function standingsDue(
  rows: readonly Standing[],
  via: KindRule["via"],
): readonly Standing[] {
  return rows.filter(
    (one) =>
      STANDING_KINDS[one.kind].via === via &&
      one.given < STANDING_KINDS[one.kind].limit,
  );
}

/**
 * The rows said `limit` times that still hold, of a kind with something
 * that follows (`then`): an escalation raised on each (the caller leaves
 * out those one stands for already).
 */
export function standingsExhausted(
  rows: readonly Standing[],
): readonly Standing[] {
  return rows.filter(
    (one) =>
      STANDING_KINDS[one.kind].then !== undefined &&
      one.given >= STANDING_KINDS[one.kind].limit,
  );
}

/** `rows` with each of `given` said once more. */
export function standingsGiven(
  rows: readonly Standing[],
  given: readonly Pick<Standing, "subject" | "kind" | "marks">[],
): readonly Standing[] {
  return rows.map((one) =>
    given.some((each) => sameCondition(each, one))
      ? { ...one, given: one.given + 1 }
      : one,
  );
}

/**
 * The ledger read back, and the stored rows that do not parse (`unparsed`,
 * as stored): left out, and said by the store's load, never dropped in
 * silence.
 */
export function readStandings(value: unknown): {
  readonly standings: readonly Standing[];
  readonly unparsed: readonly unknown[];
} {
  // Absent: none. Anything else that is not a list does not read, whole.
  if (value === undefined) return { standings: [], unparsed: [] };
  if (!Array.isArray(value)) return { standings: [], unparsed: [value] };
  const unparsed: unknown[] = [];
  const standings = value.flatMap((one: unknown): Standing[] => {
    const read = standingFrom(one);
    if (read === undefined) unparsed.push(one);
    return read === undefined ? [] : [read];
  });
  return { standings, unparsed };
}

/** One stored row, read back; undefined when it does not read. */
function standingFrom(one: unknown): Standing | undefined {
  if (typeof one !== "object" || one === null) return undefined;
  const record = one as Record<string, unknown>;
  const { subject, kind, marks, text, at, given, count } = record;
  // A row of the person's board before version 7 (`board`, `answered`,
  // `note`): an escalation now, converted once on load — never read as a
  // row and its number dropped in silence.
  if ("board" in record || "answered" in record || "note" in record)
    return undefined;
  if (
    typeof subject !== "string" ||
    typeof kind !== "string" ||
    !isStandingKind(kind) ||
    typeof marks !== "string" ||
    typeof text !== "string" ||
    typeof at !== "number" ||
    typeof given !== "number"
  )
    return undefined;
  return {
    subject,
    kind,
    marks,
    text,
    at,
    given,
    ...(typeof count === "number" ? { count } : {}),
  };
}

/** Task `id`'s rows of `rows`. */
export function taskStandings(
  rows: readonly Standing[],
  id: number,
): readonly Standing[] {
  const subject = taskSubject(id);
  return rows.filter((one) => one.subject === subject);
}

/**
 * The escalation DevHub raises on row `row` its sayings did not settle
 * (`then: "devhub_bug"`): almost always a DevHub bug or a design error —
 * what the row says, and that the leader was told it `given` times.
 */
export function unsettledNotice(row: Standing): {
  readonly title: string;
  readonly markdown: string;
} {
  const rule = STANDING_KINDS[row.kind];
  const about = row.subject.startsWith("task ")
    ? `%${row.subject.slice("task ".length)} の `
    : "";
  return {
    title:
      `DevHub の不具合: ${about}${row.kind} がリーダーの ${String(rule.limit)} 回の番で片づかない`.slice(
        0,
        200,
      ),
    markdown: [
      `DevHub は ${row.kind} (${rule.title}) をリーダーに ${String(row.given)} 回知らせたが、条件が続いている。たいていは DevHub の不具合か設計の誤り。`,
      "",
      row.text,
    ].join("\n"),
  };
}
