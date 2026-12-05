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
 *     retry); then the row itself goes onto the person's board (`then`).
 *   - `own` kinds are said by a turn or message their rule sends itself
 *     (`untracked_issue`, `gate_check`, `illegal_wait`, …).
 *   - `member` kinds (`ci_failing`, `review_comments`, `comment`, …) are
 *     the task's observations: the loop's `deliver` gives the member all
 *     that wait in one message, each said once while it holds.
 *   - A **one-off** (`direct_talk`, `report_withdrawn`, `workflow_check`,
 *     and DevHub's own to the main leader: `gate_removed`, `links_changed`,
 *     `workflow_reset`) is said once and gone: it has no condition that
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
  "gate_overdue",
  "deadline_passed",
  "direct_talk",
  "report_withdrawn",
  "screening",
  "question",
  "github_unread",
  "devhub_bug",
  "no_profile",
  "question_untasked",
  "permission",
  "untracked_issue",
  "dependency_sync",
  "sync_refused",
  "illegal_wait",
  "agent_untasked",
  "gate_check",
  "gate_removed",
  "links_changed",
  "workflow_reset",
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
   * the loop's message to the task's member with the task's other
   * observations (`member`, the loop's `deliver`), or the person's board
   * (`board`: a row to the person is on the board with its number,
   * `Standing.board`, as it is recorded — a prompt or an alarm).
   */
  readonly via:
    | "notice"
    | "screening"
    | "question"
    | "own"
    | "member"
    | "board";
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
   * What DevHub does once it was said `limit` times and still holds: turn
   * the row itself to the person, on the board under its number (`board`)
   * — as DevHub's alarm (`devhub_bug`: a failure that is almost always
   * DevHub's own or a design error), or as the prompt it is (`forward`: a
   * member's question, which the person can answer); absent: nothing
   * more.
   */
  readonly then?: "devhub_bug" | "forward";
  /**
   * A row to the person: what its 「リトライ」 has DevHub do, in a line
   * (the board's recommendation). Absent: the person answers in words.
   */
  readonly retry?: string;
  /**
   * A row to the person about a failure (`devhub_bug`): no condition
   * stands, so answered it goes, and 「リトライ」 takes it off for DevHub
   * to find again. Absent: a condition's row — answered, it stays off the
   * board while it holds; 「リトライ」 tries the condition again, the row
   * standing until it no longer holds.
   */
  readonly failure?: true;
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
  gate_overdue: {
    title: "ゲートが予定を過ぎた",
    to: "leader",
    via: "notice",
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
    title: "リーダーの報告を 1 時間で取り下げた",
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
  github_unread: {
    title: "タスクがリンクするカードを GitHub から読めていない",
    to: "person",
    via: "board",
    limit: 1,
    retry: "カードを読めたかをもう一度確かめ、まだなら改めて挙げる",
  },
  devhub_bug: {
    title: "DevHub の不具合",
    to: "person",
    via: "board",
    limit: 1,
    retry: "DevHub が失敗したことをやり直す",
    failure: true,
  },
  no_profile: {
    title: "使えるプロファイルがない",
    to: "person",
    via: "board",
    limit: 1,
    retry: "保留中の配信をいま起動し直す",
  },
  question_untasked: {
    title: "タスクのない管理下のエージェントが質問して待っている",
    to: "person",
    via: "board",
    limit: 1,
  },
  permission: {
    title: "エージェントの CLI が権限の確認で止まっている",
    to: "person",
    via: "board",
    limit: 1,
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
    title: "ワークフローの工程を直した",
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
  /**
   * When the person answered it on the board: off the board while it
   * holds (a prompt's answer is on its way to the CLI, so while the
   * prompt still reads nothing more is given for it).
   */
  readonly answered?: number;
  /**
   * Why it is on the board, when who put it there said (a member's
   * question the leader forwarded, its words).
   */
  readonly note?: string;
  /**
   * Its number on the person's board (`!N`, from the escalations' own
   * count): a row to the person has it from when it is recorded, and keeps
   * it while it stands — a restart included. On the board while it stands
   * unanswered (`onBoard`).
   */
  readonly board?: number;
}

/**
 * `rows` with a one-off to the main leader about no task (`gate_removed`,
 * `links_changed`, `workflow_reset`) for each of `texts`, kept until it is
 * said: its marks are its words, so the same words kept twice are one row.
 */
export function withOneOffs(
  rows: readonly Standing[],
  kind: "gate_removed" | "links_changed" | "workflow_reset",
  texts: readonly string[],
  at: number,
): readonly Standing[] {
  const out = [...rows];
  for (const text of texts) {
    const row: Standing = {
      subject: "devhub",
      kind,
      marks: text,
      text,
      at,
      given: 0,
    };
    if (!out.some((one) => sameCondition(one, row))) out.push(row);
  }
  return out;
}

/** A row on the person's board, by its number. */
export type BoardRow = Standing & { readonly board: number };

/** Whether `row` waits on the person's board: numbered, and not answered. */
export function onBoard(row: Standing): row is BoardRow {
  return row.board !== undefined && row.answered === undefined;
}

/**
 * Whether `row` is a notice turned to the person (`then`), on the board:
 * a row whose reader is the leader or the member, said to the person
 * because its sayings did not settle it. It is its condition said, never
 * a fact that condition reads: "the member waits on the person" does not
 * count it, or the condition, read off its own row, would clear it and
 * find itself again next pass under a new number.
 */
export function turnedOnBoard(row: Standing): row is BoardRow {
  return onBoard(row) && STANDING_KINDS[row.kind].to !== "person";
}

/**
 * `rows` with each row to the person numbered (`Standing.board`), in
 * order from `next`: a row to the person is said by being on the board,
 * so it is said once numbered (`given` 1). The next number after them.
 */
export function numberedRows(
  rows: readonly Standing[],
  next: number,
): { readonly rows: readonly Standing[]; readonly next: number } {
  let at = next;
  const out = rows.map((one) => {
    if (one.board !== undefined || STANDING_KINDS[one.kind].to !== "person")
      return one;
    at += 1;
    return { ...one, board: at - 1, given: Math.max(one.given, 1) };
  });
  return { rows: at === next ? rows : out, next: at };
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
 * The rows a rule looked at (`before`, its scope), after it found
 * `holding`: each condition holding now kept (with its count when its
 * marks are the same, else afresh), a one-off kept until it was said,
 * everything else gone. `added`: one-offs raised since (direct talk
 * ended).
 */
export function standingsNow(
  before: readonly Standing[],
  holding: readonly Condition[],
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
  return out;
}

/**
 * The rows to be said now by `via`: under their limit, neither on the
 * board nor answered.
 */
export function standingsDue(
  rows: readonly Standing[],
  via: KindRule["via"],
): readonly Standing[] {
  return rows.filter(
    (one) =>
      STANDING_KINDS[one.kind].via === via &&
      one.board === undefined &&
      one.answered === undefined &&
      one.given < STANDING_KINDS[one.kind].limit,
  );
}

/**
 * The rows said `limit` times that still hold, of a kind with something
 * that follows (`then`), not yet followed: not on the person's board
 * (`board`), and not answered there.
 */
export function standingsExhausted(
  rows: readonly Standing[],
): readonly Standing[] {
  return rows.filter(
    (one) =>
      STANDING_KINDS[one.kind].then !== undefined &&
      one.answered === undefined &&
      one.board === undefined &&
      one.given >= STANDING_KINDS[one.kind].limit,
  );
}

/**
 * What 「リトライ」 on `row` has DevHub do, in a line; undefined: it has
 * none (the person answers in words). A row turned to the person
 * (`promoted`) is counted afresh for the leader.
 */
export function retryOf(row: Standing): string | undefined {
  return promoted(row)
    ? "通知を数え直して、もう一度リーダーに知らせる"
    : STANDING_KINDS[row.kind].retry;
}

/**
 * Whether `row` is on the board because its sayings did not settle it
 * (`then: "devhub_bug"`): a row to the leader turned to the person.
 */
export function promoted(row: Standing): boolean {
  return (
    row.board !== undefined && STANDING_KINDS[row.kind].then === "devhub_bug"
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
 * `rows` after a turn that said `given` was dropped before its reader saw
 * it (stale: another of them no longer stood): each still standing gets
 * back the saying counted for it, so none runs out on sayings never heard.
 */
export function standingsTakenBack(
  rows: readonly Standing[],
  given: readonly Pick<Standing, "subject" | "kind" | "marks">[],
): readonly Standing[] {
  return rows.map((one) =>
    one.given > 0 && given.some((each) => sameCondition(each, one))
      ? { ...one, given: one.given - 1 }
      : one,
  );
}

/**
 * The ledger read back, and the stored rows that do not read (`unread`,
 * as stored): left out, and said by the store's load, never dropped in
 * silence.
 */
export function readStandings(value: unknown): {
  readonly standings: readonly Standing[];
  readonly unread: readonly unknown[];
} {
  // Absent: none. Anything else that is not a list does not read, whole.
  if (value === undefined) return { standings: [], unread: [] };
  if (!Array.isArray(value)) return { standings: [], unread: [value] };
  const unread: unknown[] = [];
  const standings = value.flatMap((one: unknown): Standing[] => {
    const read = standingFrom(one);
    if (read === undefined) unread.push(one);
    return read === undefined ? [] : [read];
  });
  return { standings, unread };
}

/** One stored row, read back; undefined when it does not read. */
function standingFrom(one: unknown): Standing | undefined {
  if (typeof one !== "object" || one === null) return undefined;
  const record = one as Record<string, unknown>;
  const {
    subject,
    kind,
    marks,
    text,
    at,
    given,
    count,
    answered,
    note,
    board,
  } = record;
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
    ...(typeof answered === "number" ? { answered } : {}),
    ...(typeof note === "string" ? { note } : {}),
    ...(typeof board === "number" ? { board } : {}),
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
