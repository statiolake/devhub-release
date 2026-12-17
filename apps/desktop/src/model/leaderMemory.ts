/**
 * The leader's memory (statiolake/project-items#329): the few lessons the
 * main leader is to keep from the master's decisions, kept by DevHub, so
 * that they outlive the leader's conversation — a new main leader (the
 * window's Start, a clean restart), the person's `/clear`, a compaction.
 *
 * Modelled on Claude Code's auto memory: kept only when it will be useful
 * in future, a short plain list put into the session's context when it
 * starts and again after a compaction, the person free to read and edit
 * it (Claude Code's `/memory`). Here:
 *
 * - **What is kept** (`MemoryLesson`, in the tasks file:
 *   `TasksFile.lessons`): one line each, a lesson generalised from a case
 *   where the leader's stance and the master's answer parted — never a
 *   transcript, never an agreement or a routine answer, never a leader's
 *   own proxy answer. Small on purpose: at most `MEMORY_LINES` lines of at
 *   most `LESSON_CHARS` characters (about 30 × 150 characters: a page the
 *   leader reads whole, nothing ranked or left out).
 * - **Who writes it**: a `quick_text` step after the master answers an
 *   escalation (`lessonSkip` decides which answers are not read at all,
 *   `lessonPrompt` asks, `lessonReplyOf` reads its one-line reply:
 *   nothing, a line to add, or one to rewrite so lines do not repeat), and
 *   the person, editing the list as text (`lessonsFromText`). No agent's
 *   verb writes it.
 * - **When the leader is given it** (`memoryCheck`): in each context the
 *   main leader has — a new session (with DevHub's first message to it),
 *   after each compaction, and after the list changed (each as a message of
 *   its own: `memoryNotice`) — told apart by `contextKey` and the list's
 *   digest.
 *
 * Pure.
 */

import {
  approveAnswer,
  isRecord,
  type Escalation,
  type EscalationAnswer,
} from "./escalations.js";
import { injected } from "./injectedTexts.js";
import { scrubSecrets } from "./describeFailure.js";

/** One lesson the main leader keeps. */
export interface MemoryLesson {
  /** The lesson, one line. */
  readonly text: string;
  /** When it was written (or last rewritten). */
  readonly at: number;
  /** The escalation it was drawn from (`!N`); absent: the person wrote it. */
  readonly from?: number;
}

/**
 * The main leader's context the memory was last given in: its agent, its
 * session (absent while DevHub did not know it yet), how many times that
 * session had been compacted (`contextKey`), and the list given
 * (`memoryDigest`).
 */
export interface MemoryGiven {
  readonly agentId: string;
  readonly session?: string;
  readonly compactions: number;
  readonly digest: string;
}

/**
 * The most lines kept, and the most characters of each: what the leader
 * reads whole at each context's start, and what the light step weighs a
 * new lesson against. Past it the step must merge (`REPLACE`), never add.
 */
export const MEMORY_LINES = 30;
export const LESSON_CHARS = 150;

/** The most of each text of a case the question carries. */
const CASE_CHARS = 600;
/** The most of the leader's earlier proxy answers on the task the question carries. */
const LEADER_ANSWERS = 3;

function clip(text: string, most: number): string {
  const chars = [...text.trim()];
  return chars.length <= most
    ? chars.join("")
    : `${chars.slice(0, most - 1).join("")}…`;
}

/** `text` on one line: its line breaks as ` / `. */
function oneLine(text: string): string {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" / ");
}

/** The master's answer in words: the option picked, and what they wrote with it. */
export function masterWords(answer: EscalationAnswer): string {
  const text = answer.markdown.trim();
  const option = answer.option?.trim();
  if (option === undefined || option === "" || option === text)
    return `「${text}」`;
  return text === ""
    ? `選択肢「${option}」`
    : `選択肢「${option}」 補足「${text}」`;
}

/**
 * Why the master's answer to `escalation` is not read for a lesson at all
 * (no step is started); undefined: it is read. Not read: no answer, a
 * leader turn's proxy answer (never the master's judgment), a DevHub rule's
 * own question (a usage limit, a browser handover, a CLI permission: no
 * leader stood behind it), and the approving button alone with no words of
 * the master's — 「完了」 on a completion, 「すすめてよい」 on an approval:
 * the routine yes. Any other answer to those (a 「完了」 refused, words
 * added) is read.
 */
export function lessonSkip(escalation: Escalation): string | undefined {
  const answer = escalation.answer;
  if (answer === undefined) return "not answered";
  if (answer.by !== undefined) return "a leader turn's proxy answer";
  if (escalation.origin === "devhub") return "a question DevHub raised by rule";
  const yes = approveAnswer(escalation.kind);
  const text = answer.markdown.trim();
  if (
    yes !== undefined &&
    (answer.option ?? text) === yes &&
    (text === "" || text === yes)
  )
    return `the routine yes (${yes})`;
  return undefined;
}

/** The case as the question gives it: what was asked, the stances, the answer. */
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
      `上げた側の推奨: ${clip(oneLine(escalation.recommendation.text), CASE_CHARS)}`,
    );
  if (
    escalation.screener !== undefined &&
    escalation.screener.verdict !== "failed"
  )
    lines.push(
      `スクリーナーの振り分け: ${escalation.screener.verdict} (${clip(oneLine(escalation.screener.reason), CASE_CHARS)})`,
    );
  if (escalation.screened !== undefined)
    lines.push(
      `■ リーダーの立場: 自分では代理回答せずマスターに回した。理由: ${clip(oneLine(escalation.screened.reason), CASE_CHARS)}`,
    );
  const earlier = leaderAnswers
    .filter((one) => one.id !== escalation.id && one.answer?.by !== undefined)
    .sort((a, b) => (b.answer?.at ?? 0) - (a.answer?.at ?? 0))
    .slice(0, LEADER_ANSWERS);
  if (earlier.length > 0) {
    lines.push(
      "■ 同じタスクでリーダーがマスターの代わりに答えたこと (新しい順)",
    );
    for (const one of earlier)
      lines.push(
        `- ${clip(oneLine(one.summary ?? one.title), 120)} → 「${clip(oneLine(one.answer?.markdown ?? ""), 160)}」 (理由: ${clip(oneLine(one.answer?.by?.reason ?? ""), 160)})`,
      );
  }
  lines.push(
    `■ マスターの答え: ${clip(oneLine(masterWords(escalation.answer ?? { markdown: "", at: 0 })), CASE_CHARS)}`,
  );
  return lines.join("\n");
}

/** The list as the question numbers it. */
function numbered(lessons: readonly MemoryLesson[]): string {
  return lessons.length === 0
    ? "(まだありません)"
    : lessons
        .map((one, index) => `${String(index + 1)}. ${one.text}`)
        .join("\n");
}

/**
 * The question a master's answer is read with (`memory_lesson`): the case
 * (`caseText`: what was asked, the leader's stance — its release reason,
 * its own question, its proxy answers on the same task — and the master's
 * answer) and the list as it is, numbered, every secret its words carry
 * replaced.
 */
export function lessonPrompt(
  escalation: Escalation,
  leaderAnswers: readonly Escalation[],
  lessons: readonly MemoryLesson[],
): string {
  return scrubSecrets(
    injected("memory_lesson", {
      MAX: String(MEMORY_LINES),
      CHARS: String(LESSON_CHARS),
      MEMORY: numbered(lessons),
      CASE: caseText(escalation, leaderAnswers),
    }),
  );
}

/** What the light step's reply asks of the list. */
export type LessonChange =
  | { readonly kind: "none" }
  | { readonly kind: "add"; readonly text: string }
  | {
      readonly kind: "replace";
      /** The line rewritten, by its number in the question (1-based). */
      readonly line: number;
      readonly text: string;
    };

/**
 * The reply read: exactly one line of the grammar — `NONE`, `ADD: <lesson>`
 * or `REPLACE <n>: <lesson>`, `n` a line of the list it was given — else why
 * it does not read (logged by the caller, the list unchanged). The lesson
 * is cut to `LESSON_CHARS`, any secret replaced.
 */
export function lessonReplyOf(
  reply: string,
  given: number,
): LessonChange | { readonly kind: "unreadable"; readonly why: string } {
  const lines = reply
    .split(/\r?\n/u)
    .map((line) =>
      line
        .trim()
        .replace(/^`+|`+$/gu, "")
        .trim(),
    )
    .filter((line) => /^(NONE\b|ADD\s*:|REPLACE\s+\d+\s*:)/u.test(line));
  if (lines.length !== 1)
    return {
      kind: "unreadable",
      why:
        lines.length === 0
          ? `no line reads NONE, ADD: or REPLACE n: (${JSON.stringify(clip(reply, 200))})`
          : `${String(lines.length)} lines of the grammar, one expected`,
    };
  const line = lines[0]!;
  if (line.startsWith("NONE")) return { kind: "none" };
  const replace = /^REPLACE\s+(\d+)\s*:(.*)$/u.exec(line);
  const text = scrubSecrets(
    clip(oneLine(replace?.[2] ?? line.replace(/^ADD\s*:/u, "")), LESSON_CHARS),
  );
  if (text === "") return { kind: "unreadable", why: "the lesson is empty" };
  if (replace === null) return { kind: "add", text };
  const at = Number(replace[1]);
  if (at < 1 || at > given)
    return {
      kind: "unreadable",
      why: `REPLACE ${String(at)} names no line of the ${String(given)} given`,
    };
  return { kind: "replace", line: at, text };
}

/**
 * The list with `change` made, by the light step reading escalation `from`
 * at `now`, against the list it was given (`asked`, which the person may
 * have edited since): the new list, or why it is left as it is (for the
 * log). A line to add when the list is full, or one to rewrite that is no
 * longer there as it was given, is not made.
 */
export function withLesson(
  lessons: readonly MemoryLesson[],
  asked: readonly MemoryLesson[],
  change: Exclude<LessonChange, { readonly kind: "none" }>,
  from: number,
  now: number,
):
  | { readonly lessons: readonly MemoryLesson[] }
  | { readonly refused: string } {
  const made: MemoryLesson = { text: change.text, at: now, from };
  if (lessons.some((one) => one.text === change.text))
    return { refused: "the same line is kept already" };
  if (change.kind === "add") {
    if (lessons.length >= MEMORY_LINES)
      return {
        refused: `the list is full (${String(MEMORY_LINES)} lines) and the step added rather than merged`,
      };
    return { lessons: [...lessons, made] };
  }
  const was = asked[change.line - 1];
  const at =
    was === undefined ? -1 : lessons.findIndex((one) => one.text === was.text);
  if (at < 0)
    return {
      refused: `line ${String(change.line)} it rewrites was changed or removed meanwhile`,
    };
  return { lessons: lessons.map((one, index) => (index === at ? made : one)) };
}

/** The list as the person edits it: one lesson a line. */
export function lessonsAsText(lessons: readonly MemoryLesson[]): string {
  return lessons.map((one) => one.text).join("\n");
}

/**
 * The person's edit of the list (`lessonsAsText`) read back at `now`: a
 * line each, blank lines dropped, a line kept as it was keeping when and
 * where it came from — or why it is refused (in Japanese, for the person:
 * too many lines, a line too long).
 */
export function lessonsFromText(
  text: string,
  before: readonly MemoryLesson[],
  now: number,
):
  | { readonly lessons: readonly MemoryLesson[] }
  | { readonly refused: string } {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/^[-*・]\s+/u, ""))
    .filter((line) => line !== "");
  if (lines.length > MEMORY_LINES)
    return {
      refused: `記憶は ${String(MEMORY_LINES)} 行までです (いま ${String(lines.length)} 行)。まとめるか消してください。`,
    };
  const long = lines.findIndex((line) => [...line].length > LESSON_CHARS);
  if (long >= 0)
    return {
      refused: `${String(long + 1)} 行目が長すぎます。1 行は ${String(LESSON_CHARS)} 字までです。`,
    };
  const seen = new Set<string>();
  const lessons: MemoryLesson[] = [];
  for (const line of lines) {
    if (seen.has(line)) continue;
    seen.add(line);
    lessons.push(
      before.find((one) => one.text === line) ?? { text: line, at: now },
    );
  }
  return { lessons };
}

/**
 * The list's digest: changes exactly when a line does (FNV-1a over the
 * lines), so a list given is told from one changed since (`memoryCheck`)
 * and an edit made on a list that changed meanwhile is refused.
 */
export function memoryDigest(lessons: readonly MemoryLesson[]): string {
  let hash = 0x811c9dc5;
  for (const char of lessonsAsText(lessons)) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${String(lessons.length)}-${hash.toString(16)}`;
}

/** What the main leader is given of the list: `memory_head` and a line each. */
export function memoryText(lessons: readonly MemoryLesson[]): string {
  return [
    injected("memory_head", { COUNT: String(lessons.length) }),
    ...(lessons.length === 0
      ? [injected("memory_empty")]
      : lessons.map((one) => `- ${one.text}`)),
  ].join("\n");
}

/** Why the memory is due in the main leader's context (`memoryCheck`). */
export type MemoryDue = "context" | "compaction" | "changed";

/**
 * The memory as a message of its own (`memory_notice`): after a compaction,
 * or after the list changed, the whole list with why it comes.
 */
export function memoryNotice(
  lessons: readonly MemoryLesson[],
  due: Exclude<MemoryDue, "context">,
): string {
  return injected("memory_notice", {
    WHY:
      due === "compaction"
        ? "会話が要約されたので、DevHub が保存しているリーダーの記憶を渡します"
        : "リーダーの記憶が変わったので、今の記憶を渡します",
    MEMORY: memoryText(lessons),
  });
}

/** `contextKey`'s parts: the session (absent: not known yet) and its compactions. */
function contextParts(
  key: string,
): { readonly session?: string; readonly compactions: number } | undefined {
  const at = key.lastIndexOf(":");
  if (at < 0) return undefined;
  const compactions = Number(key.slice(at + 1));
  if (!Number.isInteger(compactions) || compactions < 0) return undefined;
  const session = key.slice(0, at);
  return session === "-" || session === ""
    ? { compactions }
    : { session, compactions };
}

/**
 * Whether the memory (its digest now `digest`) is due in the main leader
 * `agentId`'s context, now `key` (`contextKey`; undefined: DevHub cannot
 * tell) — and why: `context`, it has not had it in this conversation
 * (another agent, another session); `compaction`, the conversation was
 * compacted since; `changed`, the list changed since — with what to record
 * once it has it (`next`; when not due, what was recorded, its session
 * learnt once known).
 */
export function memoryCheck(
  given: MemoryGiven | undefined,
  agentId: string,
  key: string | undefined,
  digest: string,
): { readonly due: MemoryDue | undefined; readonly next: MemoryGiven } {
  const parts = key === undefined ? undefined : contextParts(key);
  const fresh: MemoryGiven = {
    agentId,
    ...(parts?.session === undefined ? {} : { session: parts.session }),
    compactions: parts?.compactions ?? 0,
    digest,
  };
  if (given === undefined || given.agentId !== agentId)
    return { due: "context", next: fresh };
  if (
    parts !== undefined &&
    given.session !== undefined &&
    parts.session !== undefined &&
    given.session !== parts.session
  )
    return { due: "context", next: fresh };
  const session = parts?.session ?? given.session;
  const kept: MemoryGiven = {
    ...fresh,
    ...(session === undefined ? {} : { session }),
    compactions: parts?.compactions ?? given.compactions,
  };
  if (parts !== undefined && parts.compactions !== given.compactions)
    return { due: "compaction", next: kept };
  if (given.digest !== digest) return { due: "changed", next: kept };
  // The same context: the session DevHub did not know when it gave it, learnt.
  return { due: undefined, next: kept };
}

/** A stored lesson read back; undefined: it does not read. */
export function lessonFrom(value: unknown): MemoryLesson | undefined {
  if (!isRecord(value)) return undefined;
  const { text, at, from } = value;
  if (
    typeof text !== "string" ||
    text.trim() === "" ||
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    (from !== undefined &&
      (typeof from !== "number" || !Number.isInteger(from)))
  )
    return undefined;
  return { text, at, ...(from === undefined ? {} : { from }) };
}

/** A stored `MemoryGiven` read back; undefined: none, or it does not read. */
export function memoryGivenFrom(value: unknown): MemoryGiven | undefined {
  if (!isRecord(value)) return undefined;
  const { agentId, session, compactions, digest } = value;
  if (
    typeof agentId !== "string" ||
    (session !== undefined && typeof session !== "string") ||
    typeof compactions !== "number" ||
    !Number.isInteger(compactions) ||
    compactions < 0 ||
    typeof digest !== "string"
  )
    return undefined;
  return {
    agentId,
    ...(session === undefined ? {} : { session }),
    compactions,
    digest,
  };
}
