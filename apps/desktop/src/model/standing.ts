/**
 * The ledger (`docs/orchestrator.md`, "The ledger"): every event DevHub
 * observes — about a task, or about an Issue, an agent or a gate no task
 * holds — is one row, kept in the tasks file (`TasksFile.standings`) while
 * its condition holds, with the rungs of its ladder told so far. A restart
 * of DevHub reads the rows back, so nothing is told twice and no rung is
 * forgotten.
 *
 * - **Rules** are pure functions of the facts: each returns the conditions
 *   holding now within what it looked at (its scope). `standingsNow` turns
 *   them into rows: the same condition (subject, kind, marks) keeps its
 *   rungs, a new one starts with none, one that no longer holds is gone.
 * - **Marks.** Other marks are another event: its ladder starts again. A
 *   kind with a count (`count`: unresolved threads, comments) is the same
 *   event while the count only grows: its rungs are kept.
 * - **The kinds** differ only by their row in `STANDING_KINDS`: the first
 *   responder (`first`) and what tells it (`via`). There is no count and
 *   no "then": **the ladder** is fixed — member, leader, master — and an
 *   event starts on its first responder's rung (`nextRung`). Each rung is
 *   told once (`rungs`); the master's is a blocking trouble DevHub
 *   raises on the task (`model/troubles.ts`).
 *   - `event` kinds are the task's events: **one in flight per task**
 *     (`eventInFlight`), the rest waiting in its queue.
 *   - `screening` and `question` are an escalation's and a request's own
 *     handling, each by a leader turn of its own.
 *   - `own` kinds are told by a turn or message their rule sends itself
 *     (`untracked_issue`, `gate_check`, `illegal_wait`, …).
 *   - A **one-off** (`direct_talk`, `report_withdrawn`, `card_held`, and
 *     DevHub's own to the main leader: `gate_removed`, `links_changed`,
 *     `workflow_reset`, and a script's `emitted` while off) is told once
 *     and gone: it has no condition that stands. The member's `comment`,
 *     `mention`, `pr_closed`, `issue_closed`, `review_approved` and
 *     `changes_requested` are one-off occurrences too, each waiting its
 *     turn in the task's queue.
 * - **A task's member is its primary** (`Task.primary`): what is the
 *   member's goes to it alone; a task with no primary it can reach has
 *   `start_member` (the leader chooses or starts one), and its closed
 *   other agents `stale_members` (the leader takes them off or makes one
 *   the primary).
 * - **GitHub on a task's cards goes to its member** (statiolake/project-items#294):
 *   every event observed on its Issues and pull requests (CI, reviews and
 *   their verdicts, comments, conflicts, mentions, a pull request merged or
 *   closed, an Issue closed) starts on the member's rung, saying what to do
 *   next. A task with no member it can reach keeps its event waiting
 *   (`eventInFlight`; the leader is asked for one by `start_member`). A comment
 *   by the viewer (the person, or an agent on their token) is no event.
 *
 * Pure.
 */

import { clockTime } from "./clockTime.js";
import { DIRECT_TALK } from "./directTalk.js";
import { formatDevhubLink } from "./devhubLink.js";
import { taskSubject } from "./subject.js";

export const STANDING_KINDS_LIST = [
  "start_member",
  "stale_members",
  "no_progress",
  "start_failed",
  "wait_unrecorded",
  "workflow_unmatched",
  "cleanup_leftovers",
  "gate_overdue",
  "direct_talk",
  "report_withdrawn",
  "card_held",
  "screening",
  "question",
  "untracked_issue",
  "dependency_sync",
  "illegal_wait",
  "agent_untasked",
  "gate_check",
  "gate_removed",
  "links_changed",
  "workflow_reset",
  "emitted",
  "ci_failing",
  "review_comments",
  "pr_under_closed_issue",
  "comment",
  "conflict",
  "mention",
  "pr_closed",
  "issue_closed",
  "review_approved",
  "changes_requested",
  "cards_closed",
] as const;

export type StandingKind = (typeof STANDING_KINDS_LIST)[number];

/** A rung of the ladder: whom an event is told to (the master's is a trouble). */
export type Rung = "member" | "leader" | "master";

/** Who an event is told to first, and how. */
export interface KindRule {
  /** Its words, as a line. */
  readonly title: string;
  /** Its first responder: the rung it starts on. */
  readonly first: "leader" | "member";
  /**
   * What tells it: the task's ladder (`event`, one at a time per task), a
   * leader turn of its own (`screening`, `question`), or a turn or an act
   * its rule sends or does itself (`own`). Nothing of the ledger goes to the
   * person: the master's rung is a trouble, and what needs the person's
   * decision is an escalation (`model/escalations.ts`).
   */
  readonly via: "event" | "screening" | "question" | "own";
  /** Told once and gone: it has no condition that stands. */
  readonly oneOff?: true;
  /**
   * Whether a turn that tells it goes stale while it waits (a fork's slot,
   * a failed fork's hold): `false`, never — a one-off is off the ledger
   * once told, so nothing there tells whether it still holds.
   */
  readonly stale?: false;
  /**
   * Told once per marks, no ladder past it: a duty on a clock (`gate_check`,
   * `illegal_wait`), or an occurrence that stands for nothing to make
   * untrue (`comment`, `mention`, `pr_closed`, `issue_closed`, a review's
   * verdict: a member that does nothing about one leaves the task not
   * moving, which is `no_progress`).
   */
  readonly once?: true;
}

const leaderEvent = (title: string): KindRule => ({
  title,
  first: "leader",
  via: "event",
});
const memberEvent = (title: string, once = false): KindRule => ({
  title,
  first: "member",
  via: "event",
  ...(once ? { once: true as const } : {}),
});
const leaderOneOff = (title: string, via: KindRule["via"]): KindRule => ({
  title,
  first: "leader",
  via,
  oneOff: true,
  stale: false,
});

/** Every kind's rule: the one place a kind's handling is read from. */
export const STANDING_KINDS: Readonly<Record<StandingKind, KindRule>> = {
  start_member: leaderEvent("動ける主担当がいない"),
  stale_members: leaderEvent(
    "主担当でないエージェントが止まったまま残っている",
  ),
  no_progress: memberEvent("前のターンから何も動いていない"),
  start_failed: leaderEvent("起動に失敗した"),
  wait_unrecorded: leaderEvent("待ちが記録されていない"),
  workflow_unmatched: leaderEvent("ワークフローの工程に当てはまらない"),
  cleanup_leftovers: leaderEvent(
    "完了・外すときの後片付けが worktree に残った作業で止まった",
  ),
  gate_overdue: { title: "ゲートが予定を過ぎた", first: "leader", via: "own" },
  direct_talk: leaderOneOff(`マスターとの${DIRECT_TALK}が終わった`, "event"),
  report_withdrawn: leaderOneOff(
    "リーダーの報告を取り下げた (マスターが一括で再確認した、またはメンバーが動き出した)",
    "event",
  ),
  card_held: leaderOneOff("カードが保留・外す工程に移った", "event"),
  screening: {
    title: "メンバーのエスカレーションにリーダーの代理判断が出ない",
    first: "leader",
    via: "screening",
  },
  question: {
    title: "メンバーの質問に答えが出ない",
    first: "leader",
    via: "question",
  },
  untracked_issue: {
    title: "担当になった未追跡の Issue",
    first: "leader",
    via: "own",
  },
  dependency_sync: {
    title: "依存の GitHub 同期で取り込めないもの",
    first: "leader",
    via: "own",
  },
  illegal_wait: {
    title: "待たないように言った",
    first: "member",
    via: "own",
    once: true,
  },
  agent_untasked: {
    title: "管理下のエージェントがどのタスクにも紐づいていない",
    first: "leader",
    via: "own",
  },
  gate_check: {
    title: "外のことを待つゲートの確認の時期",
    first: "leader",
    via: "own",
    once: true,
  },
  gate_removed: leaderOneOff("DevHub がゲートを外した", "own"),
  links_changed: leaderOneOff("タスクのリンクを DevHub が直した", "own"),
  workflow_reset: leaderOneOff("起動時にワークフローの入口へ入れた", "own"),
  emitted: leaderOneOff(
    "off の間にスクリプトが送った知らせ (orchestrator emit)",
    "own",
  ),
  ci_failing: memberEvent("CI が落ちている"),
  review_comments: memberEvent("未解決のレビュー"),
  pr_under_closed_issue: memberEvent("閉じた Issue の下の PR"),
  comment: memberEvent("新しいコメント", true),
  conflict: memberEvent("PR が衝突している"),
  mention: memberEvent("メンション・レビュー依頼", true),
  pr_closed: memberEvent("PR が閉じた・マージされた", true),
  issue_closed: memberEvent("Issue が閉じた", true),
  review_approved: memberEvent("レビューで承認された", true),
  changes_requested: memberEvent("レビューで修正を求められた", true),
  cards_closed: memberEvent("カードがすべて閉じた", true),
};

/**
 * The kinds DevHub observes on a task's cards (`TaskObservations`): their
 * rows are written by the observations alone (`#recordEvents`), every
 * other kind of a task's by the service's own reading of the task.
 */
export const OBSERVED_KINDS: ReadonlySet<StandingKind> = new Set<StandingKind>([
  "ci_failing",
  "review_comments",
  "pr_under_closed_issue",
  "comment",
  "conflict",
  "mention",
  "pr_closed",
  "issue_closed",
  "review_approved",
  "changes_requested",
  "cards_closed",
]);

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
  /** The rungs of its ladder told so far, oldest first (`nextRung`). */
  readonly rungs?: readonly RungTold[];
  /**
   * Not news, never told: DevHub's side or the person (the viewer) wrote
   * it, or a card's comments first read (a baseline).
   */
  readonly quiet?: true;
}

/**
 * A rung told: to whom, when, and what was said (the leader's audit quotes
 * the member's). The master's is recorded once the master closed its trouble
 * report quietly (「閉じる」, `TroubleHandling`): the ladder is over for
 * this event, told to nobody again while it stands as it is.
 */
export interface RungTold {
  readonly to: "member" | "leader" | "master";
  readonly at: number;
  readonly text: string;
  /**
   * The leader turn that carried it failed (its words lost, or never acted
   * on): told to nobody, and DevHub's own failure says so. The ladder waits
   * on it — no rung after it — until the person's 「再試行」 takes it off and
   * the event is told on this rung again.
   */
  readonly failed?: true;
  /**
   * The agent that took it (statiolake/project-items#205): the member's,
   * or the leader turn's — its fork, or the router that carried it. What
   * that agent said back is quoted when the ladder runs out
   * (`lastWordsSection`). Absent: a rung told before it was recorded, or
   * the master's.
   */
  readonly agentId?: string;
  /**
   * The last words of the turn that took it, read when that turn was over
   * (a leader's fork, whose conversation closes with it; cut at
   * `SAID_KEPT_CHARS`); "" when it ended saying nothing. Absent: not read
   * then — read from the agent's conversation when needed.
   */
  readonly said?: string;
  /**
   * What that turn did — its words and its calls, in order
   * (`accountAfter`) — read with `said`, for the same reason: a fork's
   * conversation closes with its turn, so the account cannot be read when
   * the ladder runs out (statiolake/devhub#253). Absent: not read then —
   * read from the agent's conversation when needed, up to that moment.
   */
  readonly did?: string;
}

/** The most of a told agent's last words, and of its account, a rung keeps (`RungTold.said`, `did`). */
export const SAID_KEPT_CHARS = 20_000;

/** Whether `row` was told at all. */
export function told(row: Pick<Standing, "rungs">): boolean {
  return (row.rungs?.length ?? 0) > 0;
}

/**
 * The rung `row` is told on next: its first responder's when it was told
 * nothing; the leader after the member; the master after the leader.
 */
export function nextRung(
  row: Pick<Standing, "kind" | "rungs" | "quiet">,
): Rung | undefined {
  if (row.quiet === true) return undefined;
  if (row.rungs?.at(-1)?.failed === true) return undefined;
  const last = row.rungs?.at(-1)?.to;
  if (last === undefined) return STANDING_KINDS[row.kind].first;
  if (last === "master") return undefined;
  const rule = STANDING_KINDS[row.kind];
  if (rule.once === true || rule.oneOff === true) return undefined;
  return last === "member" ? "leader" : "master";
}

/** `row` told on rung `to` at `at`, saying `text`. */
export function withRung(
  row: Standing,
  to: RungTold["to"],
  at: number,
  text: string,
  failed = false,
  by?: RungTaker,
): Standing {
  return {
    ...row,
    rungs: [
      ...(row.rungs ?? []),
      {
        to,
        at,
        text,
        ...(failed ? { failed: true as const } : {}),
        ...(by === undefined ? {} : { agentId: by.agentId }),
        ...(by?.said === undefined
          ? {}
          : { said: by.said.slice(0, SAID_KEPT_CHARS) }),
        ...(by?.did === undefined
          ? {}
          : { did: by.did.slice(-SAID_KEPT_CHARS) }),
      },
    ],
  };
}

/** Who took a rung, and what its turn said and did if that is known already (`RungTold`). */
export interface RungTaker {
  readonly agentId: string;
  readonly said?: string;
  readonly did?: string;
}

/** `row` without the rungs a failed leader turn recorded (`RungTold.failed`): told on that rung again. */
export function withoutFailedRungs(row: Standing): Standing {
  const rungs = (row.rungs ?? []).filter((one) => one.failed !== true);
  const { rungs: _rungs, ...rest } = row;
  void _rungs;
  return rungs.length === 0 ? rest : { ...rest, rungs };
}

/**
 * `rows` with a one-off to the main leader about no task (`gate_removed`,
 * `links_changed`, `workflow_reset`) for each of `texts`, kept until it is
 * said: its marks are its words, so the same words kept twice are one row.
 */
export function withOneOffs(
  rows: readonly Standing[],
  kind: "gate_removed" | "links_changed" | "workflow_reset" | "emitted",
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
  a: {
    readonly subject: string;
    readonly kind: string;
    readonly marks: string;
  },
  b: {
    readonly subject: string;
    readonly kind: string;
    readonly marks: string;
  },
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
    if (STANDING_KINDS[one.kind].oneOff === true && !told(one)) out.push(one);
  for (const one of added)
    if (!out.some((kept) => sameCondition(kept, one)))
      out.push({ ...one, at: now });
  for (const one of holding) {
    if (STANDING_KINDS[one.kind].oneOff === true) continue;
    const was = before.find((old) => sameCondition(old, one));
    // A count past the highest recorded (a new comment, more threads
    // waiting on us) is a new fact: told afresh, from its first rung.
    const more = (one.count ?? 0) > (was?.count ?? 0);
    out.push(
      was === undefined || more
        ? { ...one, at: now }
        : { ...was, text: one.text },
    );
  }
  for (const one of before)
    if (notRead(one) && !out.some((kept) => sameCondition(kept, one)))
      out.push(one);
  return out;
}

/**
 * The rows of `via` not told yet: a one-off, a duty, a screening, a
 * question, or an event of no task — each told on its own first rung.
 */
export function standingsUntold(
  rows: readonly Standing[],
  via: KindRule["via"],
): readonly Standing[] {
  return rows.filter(
    (one) => STANDING_KINDS[one.kind].via === via && !told(one),
  );
}

/**
 * The task's event in flight (docs/orchestrator.md, "One event at a
 * time"), of its rows `rows`: **one at a time**, at whatever rung. The one
 * already told is in flight until its condition is read false; with none,
 * the queue's head — the leader's events before the member's (a member
 * cannot settle a CI failure while the task has no member, or while its
 * step is wrong), then the oldest (`at`), `no_progress` last and only when
 * nothing else waits. **Reach first**: an event in flight for the member
 * while the task has no member (`member` false) waits at the queue's
 * head, its rung kept, and the leader's (`start_member`) is taken.
 */
export function eventInFlight(
  rows: readonly Standing[],
  member: boolean,
): Standing | undefined {
  const events = rows.filter((one) => STANDING_KINDS[one.kind].via === "event");
  const rung = (one: Standing) => nextRung(one);
  const reachable = (one: Standing) =>
    rung(one) !== undefined && (member || rung(one) !== "member");
  const flying = events
    .filter((one) => told(one))
    .sort((a, b) => (a.rungs?.[0]?.at ?? 0) - (b.rungs?.[0]?.at ?? 0))
    .find(reachable);
  if (flying !== undefined) return flying;
  const queue = events
    .filter((one) => !told(one) && reachable(one))
    .sort((a, b) => rank(a) - rank(b) || a.at - b.at);
  return queue[0];
}

/** Its place in a task's queue: the leader's first, `no_progress` last. */
function rank(row: Standing): number {
  if (row.kind === "no_progress") return 2;
  return STANDING_KINDS[row.kind].first === "leader" ? 0 : 1;
}

/** `rows` with each of `given` told on rung `to` at `at`, saying `text`. */
export function standingsTold(
  rows: readonly Standing[],
  given: readonly Pick<Standing, "subject" | "kind" | "marks">[],
  to: RungTold["to"],
  at: number,
  text: (row: Standing) => string = (row) => row.text,
  /** The turn that carried them failed (`RungTold.failed`). */
  failed = false,
  /** Who took them (`RungTold.agentId`, `said`). */
  by?: RungTaker,
): readonly Standing[] {
  return rows.map((one) =>
    given.some((each) => sameCondition(each, one))
      ? withRung(one, to, at, text(one), failed, by)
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
  const { subject, kind, marks, text, at, count, rungs } = record;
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
    typeof at !== "number"
  )
    return undefined;
  const told = Array.isArray(rungs)
    ? rungs.flatMap((one: unknown): RungTold[] => {
        if (typeof one !== "object" || one === null) return [];
        const rung = one as Record<string, unknown>;
        return (rung["to"] === "member" ||
          rung["to"] === "leader" ||
          rung["to"] === "master") &&
          typeof rung["at"] === "number" &&
          typeof rung["text"] === "string"
          ? [
              {
                to: rung["to"],
                at: rung["at"],
                text: rung["text"],
                ...(rung["failed"] === true ? { failed: true as const } : {}),
                ...(typeof rung["agentId"] === "string"
                  ? { agentId: rung["agentId"] }
                  : {}),
                ...(typeof rung["said"] === "string"
                  ? { said: rung["said"] }
                  : {}),
                ...(typeof rung["did"] === "string"
                  ? { did: rung["did"] }
                  : {}),
              },
            ]
          : [];
      })
    : [];
  return {
    subject,
    kind,
    marks,
    text,
    at,
    ...(typeof count === "number" ? { count } : {}),
    ...(told.length === 0 ? {} : { rungs: told }),
    ...(record["quiet"] === true ? { quiet: true as const } : {}),
  };
}

/** Who a rung was told to, as a report says it. */
const RUNG_WORDS: Readonly<Record<RungTold["to"], string>> = {
  member: "メンバー",
  leader: "リーダー",
  master: "マスター",
};

/** Task `id`'s rows of `rows`. */
export function taskStandings(
  rows: readonly Standing[],
  id: number,
): readonly Standing[] {
  const subject = taskSubject(id);
  return rows.filter((one) => one.subject === subject);
}

/**
 * The trouble DevHub raises on event `row` nobody on its ladder made
 * untrue (the master's rung): titled 「誰も解消できなかった: …」, with the
 * event, every rung told and when, and the facts DevHub believes (`facts`:
 * each with where and when it was read) — so the master can spot the wrong
 * one — and what each agent told on its ladder said back (`words`,
 * statiolake/project-items#205).
 */
export function unsettledEvent(
  row: Standing,
  facts: readonly string[],
  /** What each rung's agent said back (`lastWordsSection`); absent: not quoted. */
  words?: readonly (ToldWords | undefined)[],
  shown: ReportWords = { now: Date.now(), name: () => undefined },
): { readonly title: string; readonly markdown: string } {
  const rule = STANDING_KINDS[row.kind];
  const about = row.subject.startsWith("task ")
    ? `%${row.subject.slice("task ".length)} の `
    : "";
  const when = (at: number) => clockTime(at, shown.now);
  return {
    title: `誰も解消できなかった: ${about}${rule.title}`.slice(0, 200),
    markdown: [
      "## 問題",
      "メンバーもリーダーもこれを解消しなかった。DevHub の事実認識が誤っている可能性がある。",
      "",
      "## DevHub が見ている事実",
      `- ${rule.title}: ${row.text}`,
      ...facts.map((one) => `- ${one}`),
      "",
      // What each was told, its first line, without the kind's id that
      // heads a line to an agent.
      "## 通知",
      ...(row.rungs ?? []).map(
        (one) =>
          `- ${RUNG_WORDS[one.to]} (${when(one.at)}): ${(one.text.split("\n")[0] ?? "").replace(/^\[[a-z_.]+\] /u, "")}`,
      ),
      ...(words === undefined
        ? []
        : ["", lastWordsSection(row.rungs ?? [], words, shown)]),
    ].join("\n"),
  };
}

/**
 * What a report's words to the person need of the moment it is written:
 * when "now" is (times are said on the person's clock, `clockTime`) and
 * what an agent is called. The report is the person's to read: no kind's
 * id, no agent's id, no UTC stamp in it — those are the journal's.
 */
export interface ReportWords {
  readonly now: number;
  /** An agent's name; undefined: not known any more (closed, never named). */
  readonly name: (agentId: string) => string | undefined;
}

/**
 * What an agent told on a rung said back (`lastWordsSection`): the last
 * words of the turn that took it ("" — it ended that turn saying nothing);
 * or why there are none — no turn on it has ended (`no_turn`: not taken
 * yet, or still at it), its conversation carries no such message
 * (`not_found`), there is no conversation to read any more (`gone`), or it
 * could not be read (`unread`).
 */
export type ToldWords =
  | { readonly kind: "said"; readonly text: string; readonly did?: string }
  | { readonly kind: "no_turn"; readonly did?: string }
  | { readonly kind: "not_found" }
  | { readonly kind: "gone" }
  | { readonly kind: "unread"; readonly why: string };

/** The most of one agent's last words quoted where its rung is (the rest at the report's end). */
export const QUOTED_WORDS_CHARS = 2_000;

/** The most of one agent's account a report carries: its end, where the ladder ran out. */
export const ACCOUNT_CHARS = 6_000;

/** An agent's account (`TurnWords.did`) as a report carries it: fenced, its end kept. */
function accountBlock(did: string | undefined): readonly string[] {
  if (did === undefined) return [];
  const kept =
    did.length > ACCOUNT_CHARS ? `…${did.slice(-ACCOUNT_CHARS)}` : did;
  return [
    "",
    "伝えてからしたこと (伝えた後に受けた語・発言・実行した操作。この報告を上げた時点まで):",
    "",
    "```text",
    kept.replace(/```/gu, "ʼʼʼ"),
    "```",
  ];
}

/**
 * The section a report raised when the ladder ran out carries
 * (statiolake/project-items#205): for each rung told to an agent — the
 * member's, the leader's — the last words of the turn in which it had the
 * chance, quoted as its own; or why there are none. A quote past
 * `QUOTED_WORDS_CHARS` is cut there, its whole (as kept) under 「全文」 at
 * the end. `words` is each rung's, in `rungs`' order (undefined: the rung
 * names no agent — told before DevHub recorded whom).
 */
export function lastWordsSection(
  rungs: readonly RungTold[],
  words: readonly (ToldWords | undefined)[],
  shown: ReportWords = { now: Date.now(), name: () => undefined },
): string {
  const when = (at: number) => clockTime(at, shown.now);
  const whole: string[] = [];
  const quote = (text: string) =>
    text
      .split("\n")
      .map((line) => (line === "" ? ">" : `> ${line}`))
      .join("\n");
  const parts = rungs.flatMap((rung, index) => {
    if (rung.to === "master") return [];
    const who = RUNG_WORDS[rung.to];
    // Named by its name, a link to it; one whose name is not known any
    // more is its role alone (never its id).
    const name =
      rung.agentId === undefined ? undefined : shown.name(rung.agentId);
    const agent =
      rung.agentId === undefined || name === undefined
        ? ""
        : ` [${name.replace(/[[\]]/gu, "")}](${formatDevhubLink({ kind: "agent", agent: rung.agentId })})`;
    const head = `### ${who}${agent} (${when(rung.at)} に伝えた)`;
    const said = words[index];
    const body = ((): string => {
      if (rung.failed === true)
        return "(そのターンは失敗した: 伝えた語は誰にも読まれていない)";
      if (said === undefined) return "(誰に伝えたか記録がない: 言葉を読めない)";
      switch (said.kind) {
        case "said": {
          if (said.text.trim() === "") return "(何も言わずにターンを終えた)";
          if (said.text.length <= QUOTED_WORDS_CHARS) return quote(said.text);
          whole.push(`### ${who}${agent}\n\n${quote(said.text)}`);
          return `${quote(said.text.slice(0, QUOTED_WORDS_CHARS))}\n\n(ここまで ${String(QUOTED_WORDS_CHARS)} 字。全 ${String(said.text.length)} 字は末尾の「全文」に)`;
        }
        case "no_turn":
          return "(伝えた語を受けたターンが終わっていない: 取っていないか、まだ動いている)";
        case "not_found":
          return "(伝えた語がその会話に見つからない: 届いていないか、会話が読み直された)";
        case "gone":
          return "(その会話はもうない: エージェントが閉じられた)";
        case "unread":
          return `(会話を読めなかった: ${said.why})`;
      }
    })();
    const did =
      rung.failed !== true &&
      (said?.kind === "said" || said?.kind === "no_turn")
        ? accountBlock(said.did)
        : [];
    return [head, "", body, ...did, ""];
  });
  return [
    "## 最後のセリフ",
    "伝えた相手が、それを受けたターンの最後に言ったこと (本人の言葉のまま) と、伝えてからしたこと。",
    "",
    ...parts,
    ...(whole.length === 0 ? [] : ["## 全文", "", ...whole]),
  ]
    .join("\n")
    .trimEnd();
}

/** One key per condition (subject, kind, marks): what `sameCondition` compares. */
export function conditionKey(
  row: Pick<Condition, "subject" | "kind" | "marks">,
): string {
  return `${row.subject}\t${row.kind}\t${row.marks}`;
}
