/**
 * The leader's memory: the few lessons the main leader is to keep from the
 * master's decisions, kept by DevHub so that they outlive the leader's
 * conversation (`docs/orchestrator.md`, "The leader's memory").
 *
 * Pure.
 */

import { ok, refused, type Result } from "./result.js";
import { textLength } from "./textLimits.js";
import { openingOf, wordAmong } from "./replyWord.js";
import {
  answeredLastFirst,
  screenerJudged,
  pressedOf,
  answeredByLeader,
  type Escalation,
  type EscalationAnswer,
} from "./escalations.js";
import { lineChanges } from "./lineDiff.js";
import type { ModelContext } from "./modelContext.js";
import { cutTo, linesJoined, saidLines } from "./cutText.js";
import type { AgentId, EscalationId } from "./ids.js";
import { approveAnswer } from "./escalationKinds.js";
import { injected } from "./injectedTexts.js";
import { scrubSecrets } from "./secretShapes.js";
import { fnv1a } from "./fnv1a.js";

export interface MemoryLesson {
  readonly text: string;
  /** When it was written, or last rewritten. */
  readonly at: number;
  /** The escalation it was drawn from; absent: the person wrote it. */
  readonly fromId?: EscalationId;
}

/**
 * The last lesson reading that failed. Cleared by the next reading that
 * succeeds; shown in the person's view of the list.
 */
export interface LessonFailure {
  readonly at: number;
  readonly reason: string;
  readonly fromId: EscalationId;
}

/**
 * The main leader's context the memory was last given in (its session absent
 * while DevHub did not know it yet), and the lines given: the copy that context
 * holds, which a change is told against (`memoryChanges`).
 */
export interface MemoryGiven extends ModelContext {
  readonly agentId: AgentId;
  readonly lines: readonly string[];
}

/** What the leader reads whole at each context's start. */
export const MEMORY_LINES = 30;
export const LESSON_CHARS = 150;

/** The most characters of each text of a case the question carries. */
const CASE_CHARS = 600;
const LEADER_ANSWERS = 3;

function clip(text: string, most: number): string {
  return cutTo(text.trim(), most);
}

export function masterWords(answer: EscalationAnswer): string {
  return pickedAnswer(answer.option?.trim(), answer.markdown.trim());
}

/** The option picked, and `text` where it says other than that. */
export function pickedAnswer(option: string | undefined, text: string): string {
  if (option === undefined || option === "" || option === text.trim())
    return `「${text}」`;
  return text === ""
    ? `選択肢「${option}」`
    : `選択肢「${option}」 補足「${text}」`;
}

/**
 * Why the master's answer to `escalation` is not read for a lesson at all;
 * undefined: it is read. No leader stood behind a question DevHub raised by
 * rule, and the approving button alone is the routine yes; any other answer to
 * those (a 「完了」 refused, words added) is read.
 */
export function lessonSkip(escalation: Escalation): string | undefined {
  const answer = escalation.answer;
  if (answer === undefined) return "not answered";
  if (answeredByLeader(escalation)) return "a leader turn's proxy answer";
  if (escalation.origin === "devhub") return "a question DevHub raised by rule";
  const yes = approveAnswer(escalation.kind);
  const text = answer.markdown.trim();
  if (
    yes !== undefined &&
    pressedOf(answer) === yes &&
    (text === "" || text === yes)
  )
    return `the routine yes (${yes})`;
  return undefined;
}

function caseText(
  escalation: Escalation,
  leaderAnswers: readonly Escalation[],
): string {
  const lines: string[] = [];
  const asked =
    escalation.summary ??
    `${escalation.title}\n${clip(escalation.question.markdown, CASE_CHARS)}`;
  lines.push(`■ エスカレーション (種類: ${escalation.kind})`);
  lines.push(clip(asked, CASE_CHARS));
  const raiser =
    escalation.origin === "leader"
      ? "リーダー自身がマスターに上げた (本文がリーダーの立場)"
      : "メンバーが上げた";
  lines.push(`上げたのは: ${raiser}`);
  if (escalation.recommendation !== undefined)
    lines.push(
      `上げた側の推奨: ${clip(linesJoined(escalation.recommendation.text), CASE_CHARS)}`,
    );
  const judged = screenerJudged(escalation);
  if (judged !== undefined)
    lines.push(
      `スクリーナーの振り分け: ${judged.verdict} (${clip(linesJoined(judged.reason), CASE_CHARS)})`,
    );
  if (escalation.screening?.released !== undefined)
    lines.push(
      `■ リーダーの立場: 自分では代理回答せずマスターに回した。理由: ${clip(linesJoined(escalation.screening.released.reason), CASE_CHARS)}`,
    );
  const earlier = leaderAnswers
    .filter((one) => one.id !== escalation.id && answeredByLeader(one))
    .sort(answeredLastFirst)
    .slice(0, LEADER_ANSWERS);
  if (earlier.length > 0) {
    lines.push(
      "■ 同じタスクでリーダーがマスターの代わりに答えたこと (新しい順)",
    );
    for (const one of earlier)
      lines.push(
        `- ${clip(linesJoined(one.summary ?? one.title), 120)} → 「${clip(linesJoined(one.answer?.markdown ?? ""), 160)}」 (理由: ${clip(linesJoined(one.answer?.by?.reason ?? ""), 160)})`,
      );
  }
  lines.push(
    `■ マスターの答え: ${clip(linesJoined(masterWords(escalation.answer ?? { markdown: "", at: 0 })), CASE_CHARS)}`,
  );
  return lines.join("\n");
}

function numbered(lessons: readonly MemoryLesson[]): string {
  return lessons.length === 0
    ? "(まだありません)"
    : lessons
        .map((one, index) => `${String(index + 1)}. ${one.text}`)
        .join("\n");
}

export function lessonPrompt(
  escalation: Escalation,
  leaderAnswers: readonly Escalation[],
  lessons: readonly MemoryLesson[],
): string {
  return injected("memory_lesson", {
    MAX: String(MEMORY_LINES),
    CHARS: String(LESSON_CHARS),
    MEMORY: numbered(lessons),
    ANSWERS:
      lessons.length >= MEMORY_LINES
        ? injected("memory_lesson_full", { MAX: String(MEMORY_LINES) })
        : injected("memory_lesson_room"),
    CASE: caseText(escalation, leaderAnswers),
  });
}

export type LessonChange =
  | { readonly kind: "none" }
  | { readonly kind: "add"; readonly text: string }
  | {
      readonly kind: "replace";
      /** The line rewritten, by its number in the question (1-based). */
      readonly line: number;
      readonly text: string;
    };

const LESSON_FORMS = { NONE: "NONE", ADD: "ADD:", REPLACE: "REPLACE n:" };
const LESSON_WORDS = [
  "NONE",
  "ADD",
  "REPLACE",
] as const satisfies readonly (keyof typeof LESSON_FORMS)[];
const LESSON_LINE = LESSON_WORDS.map((word) => LESSON_FORMS[word]).join("・");

/**
 * Exactly one line of the grammar, `n` a line of the list it was given
 * (`given`: how many it had), else why it does not read, in the person's words.
 */
export function lessonReplyOf(
  reply: string,
  given: number,
): LessonChange | { readonly kind: "unreadable"; readonly reason: string } {
  const lines = saidLines(reply).flatMap((line): readonly LessonChange[] => {
    const said = openingOf(line);
    if (said === undefined) return [];
    switch (wordAmong(LESSON_WORDS, said.word)) {
      case "NONE":
        return [{ kind: "none" }];
      case "ADD":
        return said.colon ? [{ kind: "add", text: said.rest }] : [];
      case "REPLACE": {
        const at = openingOf(said.rest);
        const line = Number(at?.word);
        return at?.colon === true && Number.isInteger(line)
          ? [{ kind: "replace", line, text: at.rest }]
          : [];
      }
      default:
        return [];
    }
  });
  if (lines.length !== 1)
    return {
      kind: "unreadable",
      reason:
        lines.length === 0
          ? `答えが ${LESSON_LINE} のどれでもありませんでした (「${clip(linesJoined(reply), 80)}」)`
          : `答えに ${LESSON_LINE} の行が ${String(lines.length)} 行ありました (1 行だけのはず)`,
    };
  const said = lines[0]!;
  if (said.kind === "none") return said;
  const text = scrubSecrets(clip(said.text, LESSON_CHARS));
  if (text === "") return { kind: "unreadable", reason: "教訓が空でした" };
  if (said.kind === "add")
    return given >= MEMORY_LINES
      ? {
          kind: "unreadable",
          reason: `記憶が ${String(MEMORY_LINES)} 行で満杯なのに、行を選んで置き換えず ADD で答えました`,
        }
      : { kind: "add", text };
  const at = said.line;
  if (at < 1 || at > given)
    return {
      kind: "unreadable",
      reason: `REPLACE ${String(at)} は今の記憶 (${String(given)} 行) にない行です`,
    };
  return { kind: "replace", line: at, text };
}

export type LessonsMade = Result<readonly MemoryLesson[]>;

/**
 * The list with `change` made by the light step reading escalation `fromId`,
 * against the list it was given (`asked`, which the person may have edited
 * since), or why it is left as it is, for the log.
 */
export function withLesson(
  lessons: readonly MemoryLesson[],
  asked: readonly MemoryLesson[],
  change: Exclude<LessonChange, { readonly kind: "none" }>,
  fromId: EscalationId,
  now: number,
): LessonsMade {
  const made: MemoryLesson = { text: change.text, at: now, fromId };
  if (lessons.some((one) => one.text === change.text))
    return refused("the same line is kept already");
  if (change.kind === "add") {
    if (lessons.length >= MEMORY_LINES)
      return refused(
        `the list became full (${String(MEMORY_LINES)} lines) meanwhile`,
      );
    return ok([...lessons, made]);
  }
  const was = asked[change.line - 1];
  const at =
    was === undefined ? -1 : lessons.findIndex((one) => one.text === was.text);
  if (at < 0)
    return refused(
      `line ${String(change.line)} it rewrites was changed or removed meanwhile`,
    );
  return ok(lessons.map((one, index) => (index === at ? made : one)));
}

export function lessonsAsText(lessons: readonly MemoryLesson[]): string {
  return lessons.map((one) => one.text).join("\n");
}

export function memoryLines(text: string): readonly string[] {
  return text.split("\n").filter((line) => line.trim() !== "");
}

/**
 * The list as text with its line `at` (from 1, as `memory show` numbers it) put
 * as `text`, or gone with none; `was`: the line before.
 */
export function withLine(
  lessons: readonly MemoryLesson[],
  at: number,
  text: string | undefined,
): Result<{
  readonly text: string;
  readonly was: string;
  readonly count: number;
}> {
  const lines = memoryLines(lessonsAsText(lessons));
  const was = lines[at - 1];
  if (was === undefined)
    return refused(
      `リーダーの記憶に ${String(at)} 行目はありません (いま ${String(lines.length)} 行)。memory show で番号を確かめてください。`,
    );
  if (text !== undefined && /[\r\n]/u.test(text))
    return refused(
      "記憶は 1 行 1 件です。--text は 1 行で書いてください (分けるなら別の行を書き直してください)。",
    );
  const next = lines.flatMap((line, index) =>
    index !== at - 1 ? [line] : text === undefined ? [] : [text],
  );
  return ok({ text: next.join("\n"), was, count: next.length });
}

/**
 * The person's edit of the list read back: a line kept as it was keeps when and
 * where it came from.
 */
export function lessonsFromText(
  text: string,
  before: readonly MemoryLesson[],
  now: number,
): LessonsMade {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/^[-*・]\s+/u, ""))
    .filter((line) => line !== "");
  if (lines.length > MEMORY_LINES)
    return refused(
      `記憶は ${String(MEMORY_LINES)} 行までです (いま ${String(lines.length)} 行)。まとめるか消してください。`,
    );
  const long = lines.findIndex((line) => textLength(line) > LESSON_CHARS);
  if (long >= 0)
    return refused(
      `${String(long + 1)} 行目が長すぎます。1 行は ${String(LESSON_CHARS)} 字までです。`,
    );
  const seen = new Set<string>();
  const lessons: MemoryLesson[] = [];
  for (const line of lines) {
    if (seen.has(line)) continue;
    seen.add(line);
    lessons.push(
      before.find((one) => one.text === line) ?? { text: line, at: now },
    );
  }
  return ok(lessons);
}

/**
 * Changes exactly when a line does (FNV-1a over the lines), so that an edit
 * made on a list that changed meanwhile is refused.
 */
export function memoryDigest(lessons: readonly MemoryLesson[]): string {
  return `${String(lessons.length)}-${fnv1a(lessonsAsText(lessons))}`;
}

export function memoryText(lessons: readonly MemoryLesson[]): string {
  return [
    injected("memory_head", { COUNT: String(lessons.length) }),
    ...(lessons.length === 0
      ? [injected("memory_empty")]
      : lessons.map((one) => `- ${one.text}`)),
  ].join("\n");
}

export type MemoryDue = "context" | "compaction" | "changed";

export function memoryNotice(
  memory: string,
  due: Exclude<MemoryDue, "context">,
): string {
  return injected("memory_notice", {
    WHY:
      due === "compaction"
        ? "会話が要約されたので、DevHub が保存しているリーダーの記憶を渡します"
        : "リーダーの記憶が変わったので、変わったところを渡します",
    MEMORY: memory,
  });
}

export type MemoryChange =
  | { readonly kind: "add"; readonly text: string }
  | { readonly kind: "remove"; readonly text: string }
  | { readonly kind: "replace"; readonly was: string; readonly text: string };

/**
 * What changed from `held` (the lines the leader's context holds) to `lines`
 * (the list now): the lines of their longest common run stand; each stretch
 * between them is its lines rewritten (a removed line and an added one at the
 * same place, paired in order), the rest removed or added.
 */
export function memoryChanges(
  held: readonly string[],
  lines: readonly string[],
): readonly MemoryChange[] {
  return lineChanges(held, lines).flatMap(({ start, count, was }) => {
    const added = lines.slice(start - 1, start - 1 + count);
    return [
      ...was.map((text, at): MemoryChange => {
        const now = added[at];
        return now === undefined
          ? { kind: "remove", text }
          : { kind: "replace", was: text, text: now };
      }),
      ...added
        .slice(was.length)
        .map((text): MemoryChange => ({ kind: "add", text })),
    ];
  });
}

function changesText(changes: readonly MemoryChange[], count: number): string {
  return injected("memory_changes", {
    COUNT: String(count),
    CHANGES: changes
      .map((one) =>
        one.kind === "add"
          ? `- 追加: ${one.text}`
          : one.kind === "remove"
            ? `- 削除: ${one.text}`
            : `- 書き換え: 「${one.was}」→「${one.text}」`,
      )
      .join("\n"),
  });
}

export interface MemoryCheck {
  /** Undefined: it holds the memory as it is. */
  readonly due: MemoryDue | undefined;
  /**
   * To record once it has it; when not due, what was recorded, its session
   * learnt once known.
   */
  readonly next: MemoryGiven;
  /** The copy the context holds, where the list changed since. */
  readonly held?: readonly string[];
}

/** `docs/orchestrator.md`, "The leader's memory": what is given. */
export function memoryGiving(
  lessons: readonly MemoryLesson[],
  check: Pick<MemoryCheck, "held"> & { readonly due: MemoryDue },
): string {
  if (check.due !== "changed" || check.held === undefined)
    return memoryText(lessons);
  const changes = memoryChanges(
    check.held,
    lessons.map((one) => one.text),
  );
  return changes.length >= Math.max(lessons.length, 1)
    ? memoryText(lessons)
    : changesText(changes, lessons.length);
}

/**
 * Whether the memory is due in the main leader `agentId`'s context `now`
 * (undefined: DevHub cannot tell), and why: the session and its compactions
 * DevHub observes against those it was given in. A list with nothing on it is
 * due only as a change: a context that never had the memory lacks nothing of
 * it.
 */
export function memoryCheck(
  given: MemoryGiven | undefined,
  agentId: AgentId,
  now: ModelContext | undefined,
  lessons: readonly MemoryLesson[],
): MemoryCheck {
  const found = memoryLacked(given, agentId, now, lessons);
  return lessons.length === 0 && found.due !== "changed"
    ? { due: undefined, next: found.next }
    : found;
}

/** Whatever is on the list. */
function memoryLacked(
  given: MemoryGiven | undefined,
  agentId: AgentId,
  now: ModelContext | undefined,
  lessons: readonly MemoryLesson[],
): MemoryCheck {
  const lines = lessons.map((one) => one.text);
  const fresh: MemoryGiven = {
    agentId,
    ...(now?.session === undefined ? {} : { session: now.session }),
    compactions: now?.compactions ?? 0,
    lines,
  };
  if (given === undefined || given.agentId !== agentId)
    return { due: "context", next: fresh };
  if (
    now !== undefined &&
    given.session !== undefined &&
    now.session !== undefined &&
    given.session !== now.session
  )
    return { due: "context", next: fresh };
  const sessionId = now?.session ?? given.session;
  const kept: MemoryGiven = {
    ...fresh,
    ...(sessionId === undefined ? {} : { session: sessionId }),
    compactions: now?.compactions ?? given.compactions,
  };
  if (now !== undefined && now.compactions !== given.compactions)
    return { due: "compaction", next: kept };
  if (
    given.lines.length !== lines.length ||
    given.lines.some((line, index) => line !== lines[index])
  )
    return { due: "changed", next: kept, held: given.lines };
  // The session DevHub did not know when it gave it, learnt.
  return { due: undefined, next: kept };
}
