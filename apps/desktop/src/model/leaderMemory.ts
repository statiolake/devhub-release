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
 *   nothing, a line to add, or one to rewrite so lines do not repeat; when
 *   the list is full, nothing or a rewrite only), and
 *   the person, editing the list as text (`lessonsFromText`), and the
 *   leader (the main leader, a fork), rewriting or forgetting a line by
 *   its number (`devhub --tell memory edit|forget`, through the person's
 *   same save, statiolake/project-items#357). No agent adds a line.
 * - **When the leader is given it** (`memoryCheck`): in each context the
 *   main leader has — a new session (with DevHub's first message to it),
 *   after each compaction, and after the list changed (each as a message of
 *   its own: `memoryNotice`) — told apart by `contextKey` and the lines it
 *   was last given (`MemoryGiven.lines`). **What it is given**
 *   (`memoryGiving`, statiolake/project-items#351): the whole list where
 *   its context lacks it (a new session, a compaction); where the context
 *   holds the copy given before (the same session, not compacted since),
 *   only what changed against that copy (`memoryChanges`).
 * - **A reading that failed** (`LessonFailure`, `TasksFile.lessonFailure`):
 *   the last one, when and why in the person's words, shown in their view
 *   of the list until a later reading succeeds. Never a notification.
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
 * The last lesson reading that failed (`TasksFile.lessonFailure`): its
 * reply did not read (an `ADD` to a full list among them), it failed, it
 * did not come in time, or no profile could run it. Cleared by the next
 * reading that succeeds; shown in the person's view of the list.
 */
export interface LessonFailure {
  /** When it failed. */
  readonly at: number;
  /** Why, in the person's words (Japanese). */
  readonly reason: string;
  /** The escalation it read (`!N`). */
  readonly from: number;
}

/**
 * The main leader's context the memory was last given in: its agent, its
 * session (absent while DevHub did not know it yet), how many times that
 * session had been compacted (`contextKey`), and the lines given — the copy
 * that context holds, which a change is told against (`memoryChanges`).
 */
export interface MemoryGiven {
  readonly agentId: string;
  readonly session?: string;
  readonly compactions: number;
  readonly lines: readonly string[];
}

/**
 * The most lines kept, and the most characters of each: what the leader
 * reads whole at each context's start, and what the light step weighs a
 * new lesson against. At it the step is offered only `NONE` and `REPLACE`
 * (`memory_lesson_full`), and an `ADD` does not read.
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
      ANSWERS:
        lessons.length >= MEMORY_LINES
          ? injected("memory_lesson_full", { MAX: String(MEMORY_LINES) })
          : injected("memory_lesson_room"),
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
 * or `REPLACE <n>: <lesson>`, `n` a line of the list it was given; `ADD`
 * only while the list given had room (`MEMORY_LINES`) — else why it does
 * not read, in the person's words (the caller logs it and records it as
 * the failure: `LessonFailure`). The lesson is cut to `LESSON_CHARS`, any
 * secret replaced.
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
          ? `答えが NONE・ADD:・REPLACE n: のどれでもありませんでした (「${clip(oneLine(reply), 80)}」)`
          : `答えに NONE・ADD:・REPLACE n: の行が ${String(lines.length)} 行ありました (1 行だけのはず)`,
    };
  const line = lines[0]!;
  if (line.startsWith("NONE")) return { kind: "none" };
  const replace = /^REPLACE\s+(\d+)\s*:(.*)$/u.exec(line);
  const text = scrubSecrets(
    clip(oneLine(replace?.[2] ?? line.replace(/^ADD\s*:/u, "")), LESSON_CHARS),
  );
  if (text === "") return { kind: "unreadable", why: "教訓が空でした" };
  if (replace === null)
    return given >= MEMORY_LINES
      ? {
          kind: "unreadable",
          why: `記憶が ${String(MEMORY_LINES)} 行で満杯なのに、行を選んで置き換えず ADD で答えました`,
        }
      : { kind: "add", text };
  const at = Number(replace[1]);
  if (at < 1 || at > given)
    return {
      kind: "unreadable",
      why: `REPLACE ${String(at)} は今の記憶 (${String(given)} 行) にない行です`,
    };
  return { kind: "replace", line: at, text };
}

/**
 * The list with `change` made, by the light step reading escalation `from`
 * at `now`, against the list it was given (`asked`, which the person may
 * have edited since): the new list, or why it is left as it is (for the
 * log). A line to add when the list became full meanwhile (the person
 * filled it), or one to rewrite that is no longer there as it was given,
 * is not made.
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
        refused: `the list became full (${String(MEMORY_LINES)} lines) meanwhile`,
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

/** The lines of the list as text (`lessonsAsText`), as `memory show` numbers them. */
export function memoryLines(text: string): readonly string[] {
  return text.split("\n").filter((line) => line.trim() !== "");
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
 * The memory as a message of its own (`memory_notice`): after a compaction
 * the whole list, after the list changed what changed (`memoryGiving`),
 * with why it comes.
 */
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

/** One change of the list against the copy the leader holds. */
export type MemoryChange =
  | { readonly kind: "add"; readonly text: string }
  | { readonly kind: "remove"; readonly text: string }
  | { readonly kind: "replace"; readonly was: string; readonly text: string };

/**
 * What changed from `held` (the lines the leader's context holds) to
 * `lines` (the list now), line by line: the lines kept in order (their
 * longest common run) stand; each stretch between them is its lines
 * rewritten (a removed line and an added one at the same place, paired in
 * order), the rest removed or added. Whatever made it — the light step's
 * ADD or REPLACE, the person's edit (deleting, reordering, rewriting), or
 * several at once while the leader was off — the same reading.
 */
export function memoryChanges(
  held: readonly string[],
  lines: readonly string[],
): readonly MemoryChange[] {
  // The longest common subsequence, from the ends (30 lines at most).
  const rows = held.length + 1;
  const columns = lines.length + 1;
  const common: number[] = new Array<number>(rows * columns).fill(0);
  for (let i = held.length - 1; i >= 0; i -= 1)
    for (let j = lines.length - 1; j >= 0; j -= 1)
      common[i * columns + j] =
        held[i] === lines[j]
          ? common[(i + 1) * columns + j + 1]! + 1
          : Math.max(
              common[(i + 1) * columns + j]!,
              common[i * columns + j + 1]!,
            );
  const changes: MemoryChange[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const settle = () => {
    const paired = Math.min(removed.length, added.length);
    for (let k = 0; k < paired; k += 1)
      changes.push({ kind: "replace", was: removed[k]!, text: added[k]! });
    for (const text of removed.slice(paired))
      changes.push({ kind: "remove", text });
    for (const text of added.slice(paired)) changes.push({ kind: "add", text });
    removed = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < held.length || j < lines.length) {
    if (i < held.length && j < lines.length && held[i] === lines[j]) {
      settle();
      i += 1;
      j += 1;
    } else if (
      j >= lines.length ||
      (i < held.length &&
        common[(i + 1) * columns + j]! >= common[i * columns + j + 1]!)
    ) {
      removed.push(held[i]!);
      i += 1;
    } else {
      added.push(lines[j]!);
      j += 1;
    }
  }
  settle();
  return changes;
}

/** The changes as the leader reads them (`memory_changes`): a line each. */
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

/**
 * What of the memory goes to the main leader, as `check` found it due
 * (statiolake/project-items#351): where its context lacks the memory (a new
 * context, a compaction) the whole list (`memoryText`); where it holds the
 * copy given before (`changed`) only what changed against that copy
 * (`memoryChanges`) — the whole list when telling the changes would take
 * as many lines as the list itself.
 */
export function memoryGiving(
  lessons: readonly MemoryLesson[],
  check: { readonly due: MemoryDue; readonly held?: readonly string[] },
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
 * Whether the memory (its lines now `lessons`) is due in the main leader
 * `agentId`'s context, now `key` (`contextKey`; undefined: DevHub cannot
 * tell) — and why: `context`, it has not had it in this conversation
 * (another agent, another session); `compaction`, the conversation was
 * compacted since; `changed`, the list changed since, the context holding
 * the copy given before (`held`) — with what to record once it has it
 * (`next`; when not due, what was recorded, its session learnt once known).
 * Whether the context holds the memory is this one fact, derived: the
 * session and its compactions DevHub observes (`contextKey`) against those
 * it was given in.
 */
export function memoryCheck(
  given: MemoryGiven | undefined,
  agentId: string,
  key: string | undefined,
  lessons: readonly MemoryLesson[],
): {
  readonly due: MemoryDue | undefined;
  readonly next: MemoryGiven;
  readonly held?: readonly string[];
} {
  const parts = key === undefined ? undefined : contextParts(key);
  const lines = lessons.map((one) => one.text);
  const fresh: MemoryGiven = {
    agentId,
    ...(parts?.session === undefined ? {} : { session: parts.session }),
    compactions: parts?.compactions ?? 0,
    lines,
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
  if (
    given.lines.length !== lines.length ||
    given.lines.some((line, index) => line !== lines[index])
  )
    return { due: "changed", next: kept, held: given.lines };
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

/** A stored `LessonFailure` read back; undefined: none, or it does not read. */
export function lessonFailureFrom(value: unknown): LessonFailure | undefined {
  if (!isRecord(value)) return undefined;
  const { at, reason, from } = value;
  if (
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    typeof reason !== "string" ||
    reason.trim() === "" ||
    typeof from !== "number" ||
    !Number.isInteger(from)
  )
    return undefined;
  return { at, reason, from };
}

/** A stored `MemoryGiven` read back; undefined: none, or it does not read. */
export function memoryGivenFrom(value: unknown): MemoryGiven | undefined {
  if (!isRecord(value)) return undefined;
  const { agentId, session, compactions, lines } = value;
  if (
    typeof agentId !== "string" ||
    (session !== undefined && typeof session !== "string") ||
    typeof compactions !== "number" ||
    !Number.isInteger(compactions) ||
    compactions < 0 ||
    !Array.isArray(lines) ||
    !lines.every((line) => typeof line === "string")
  )
    return undefined;
  return {
    agentId,
    ...(session === undefined ? {} : { session }),
    compactions,
    lines: lines as string[],
  };
}
