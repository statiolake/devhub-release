/**
 * Escalations: one report to the person, raised on one task, answered once
 * (`docs/orchestrator.md`, "Escalations").
 *
 * A member raises one of the kinds it chooses itself (`MEMBER_KINDS`:
 * permission to `proceed` with a step that is hard to undo, something
 * agents cannot do by construction, a DevHub bug), held for a leader turn
 * that screens it (`screening`): sent back (withdrawn), answered by the
 * leader, or released to the person's board as written — never with its
 * kind changed. `task done` raises `done` straight to the board; DevHub
 * raises its own (a CLI's permission prompt, a question the leader
 * forwards, a DevHub bug, no usable profile). Answered or withdrawn, it is
 * closed for good: a follow-up is a new escalation, and a withdrawn one is
 * raised again with `escalation reraise`.
 *
 * **Its state is what it holds:** `screening` while it waits for the
 * leader's screening turn; `open` while it waits on the board; `answered`
 * or `withdrawn` once closed. A `proceed` keeps its premise (the task's
 * `premiseRev`, the pull request's head DevHub read at release), checked
 * again when 「すすめてよい」 arrives.
 *
 * Pure: no clock (every operation is handed `now`), no I/O. The store that
 * keeps them on disk, with their tasks, is `main/orchestrator/taskStore.ts`.
 */

import {
  formatDevhubLink,
  isDevhubLink,
  parseDevhubLink,
} from "./devhubLink.js";

/** Who raised it: a task's member, the leader (or an outside caller), or DevHub. */
export type EscalationOrigin = "member" | "leader" | "devhub";

/**
 * The kinds a member chooses from (`escalation new --kind`): permission to
 * go ahead with a step that is hard to undo, something agents cannot do by
 * construction (a credential, a secret, access), a DevHub bug. `done` is
 * `task done`'s, never `escalation new`'s.
 */
export const MEMBER_KINDS = [
  "proceed",
  "blocked_by_mechanism",
  "devhub_bug",
] as const;

export type MemberKind = (typeof MEMBER_KINDS)[number];

/**
 * Every kind on the board: the member's, `done` (`task done`), and
 * DevHub's own by rule — a CLI's permission prompt, a CLI's question the
 * leader forwards, a DevHub bug, no usable profile.
 */
export const ESCALATION_KINDS = [
  ...MEMBER_KINDS,
  "done",
  "permission",
  "member_question",
  "no_profile",
] as const;

export type EscalationKind = (typeof ESCALATION_KINDS)[number];

export function isMemberKind(kind: string): kind is MemberKind {
  return (MEMBER_KINDS as readonly string[]).includes(kind);
}

/** A CLI's prompt an escalation stands for (`permission`, `member_question`). */
export interface EscalationPrompt {
  readonly agentId: string;
  readonly requestId: string;
}

/** Whether it stands for a CLI's prompt: its life is the prompt's. */
export function isPromptKind(kind: EscalationKind): boolean {
  return kind === "permission" || kind === "member_question";
}

/**
 * Whether escalation `one` is withdrawn when its task moves (a delivery,
 * an instruction, a workflow state changed: "One escalation per task"):
 * every kind but a CLI's prompt (its life is the prompt's) and DevHub's own
 * bug and profiles (about DevHub, not the task's work; the hour still
 * applies). The service acts on it; the task popover's composer says it.
 */
export function movesWithTask(one: {
  readonly kind: EscalationKind;
  readonly origin: EscalationOrigin;
}): boolean {
  if (isPromptKind(one.kind) || one.kind === "no_profile") return false;
  return !(one.kind === "devhub_bug" && one.origin === "devhub");
}

/**
 * An escalation open this long (counted from its raise) is withdrawn by
 * DevHub, whatever its kind, and its task goes back through the loop
 * (`docs/orchestrator.md`, "The hour").
 */
export const ESCALATION_TTL_MS = 60 * 60_000;

/** The board's buttons of a `proceed`: go ahead, or redo. */
export const PROCEED_OPTIONS: readonly string[] = [
  "すすめてよい",
  "直してほしい",
];
/** The board's buttons of a `blocked_by_mechanism`. */
export const BLOCKED_OPTIONS: readonly string[] = ["済ませた", "できない"];
/** The board's buttons of a `done`: close it, or redo. */
export const DONE_OPTIONS: readonly string[] = ["完了", "直してほしい"];
/** A `proceed`'s go-ahead. */
export const PROCEED_YES = PROCEED_OPTIONS[0]!;
/** A `done`'s 「完了」: the task closed at once. */
export const DONE_YES = DONE_OPTIONS[0]!;

export type EscalationState = "screening" | "open" | "answered" | "withdrawn";

/** What "yes" means: the recommendation, safe to carry out on its own. */
export interface Recommendation {
  /** What "yes" does, in a line or a few. */
  readonly text: string;
  /** The quick reply it is, when the question has options. */
  readonly option?: string;
  /** Whether what "yes" does can be undone; `undo` says how. */
  readonly reversible: boolean;
  readonly undo?: string;
}

/** What it was released on, checked again when the answer arrives. */
export interface EscalationPremise {
  /** Its task's `premiseRev` (its substance), by id. */
  readonly tasks: Readonly<Record<string, number>>;
  /** An approval's pull request head DevHub read at release, by the pull request's key. */
  readonly branches: Readonly<Record<string, string>>;
  readonly at: number;
}

/** The orchestrator's question: rich Markdown, and quick replies. */
export interface EscalationQuestion {
  readonly markdown: string;
  /** When it was asked, ms since the epoch. */
  readonly at: number;
  /** Quick replies; the person may always write something else instead. */
  readonly options?: readonly string[];
}

/** The person's answer. */
export interface EscalationAnswer {
  readonly markdown: string;
  readonly at: number;
  /** The quick reply it is, when the person picked one. */
  readonly option?: string;
  /** The option was explicitly selected in the approval UI. */
  readonly quickReply?: true;
  /** "Yes": the recommendation taken, its premise found unchanged. */
  readonly accepted?: true;
  /** What DevHub carried out of it itself (its action), in words. */
  readonly executed?: string;
  /**
   * Answered by DevHub's handler (or the router) on the person's behalf, not
   * by the person (`escalation answer`): who, why, and the decision or
   * earlier answer it rests on. Never an irreversible one, a review accepted
   * as complete, a request for a secret or a DevHub bug (`handlerAnswerRefusal`); the person can see
   * it and reverse it.
   */
  readonly by?: EscalationAnsweredBy;
}

/** Who answered for the person (`EscalationAnswer.by`). */
export interface EscalationAnsweredBy {
  readonly kind: "handler" | "router";
  readonly agentId: string;
  /** Why, citing the decision or answer it rests on. */
  readonly reason: string;
  /** The decision-log id it cites (`decisions show`). */
  readonly decision?: string;
  /** The undo, as the question declared it. */
  readonly undo?: string;
}

export interface Escalation {
  /** A small number, shown as `#12`; unique per profile, never reused. */
  readonly id: number;
  /** The task it is about. */
  readonly taskId: number;
  readonly title: string;
  readonly question: EscalationQuestion;
  /** Issues, pull requests, documents: `https://` or `devhub:` links. */
  readonly links: readonly string[];
  /** What a link is, in a line (`--link URL=LABEL`), by the link as stored. */
  readonly linkLabels?: Readonly<Record<string, string>>;
  readonly createdAt: number;
  readonly answer?: EscalationAnswer;
  /** Taken back by the orchestrator: when, and why. */
  readonly withdrawn?: {
    readonly at: number;
    readonly note?: string;
    /** An answer arrived on a premise that had moved: how it moved. */
    readonly stale?: readonly string[];
  };
  /** What "yes" means: DevHub's, for its own kinds (deny, リトライ); absent on a member's. */
  readonly recommendation?: Recommendation;
  /** A `proceed`'s premise, taken at release. */
  readonly premise?: EscalationPremise;
  /** Who raised it: a member, the leader (or an outside caller), DevHub. */
  readonly origin: EscalationOrigin;
  /** What it is: the member's choice, `task done`'s, or DevHub's own. */
  readonly kind: EscalationKind;
  /** The CLI prompt it stands for (`permission`, `member_question`). */
  readonly prompt?: EscalationPrompt;
  /**
   * What its kind is about beyond its task: a DevHub bug's own kind and
   * subject (`github-unread linked-cards`), the agent taken back
   * (`unmanaged`). With the kind, the task and the prompt, what makes it
   * one of a kind (`kindKey`).
   */
  readonly subject?: string;
  /**
   * Raised by a member (or a CLI's question) and not yet on the person's
   * board: a leader turn screens it (`escalation screen`, `agent
   * answer` / `forward`). `by`: the agent that raised it.
   */
  readonly screening?: { readonly by: string };
  /** A `proceed`'s workflow step (`--step`): a state's `approval`. */
  readonly step?: string;
  /**
   * The task's workflow state when it was raised: a reading of another
   * withdraws it (the task moved: "One escalation per task").
   */
  readonly workflowState?: string;
  /** The leader's screening turn released it to the person (`escalation screen … release`). */
  readonly screened?: {
    readonly at: number;
    readonly by: string;
    readonly reason: string;
  };
  /**
   * A DevHub bug seen again while this escalation about it was open
   * (`orchestratorService`'s anomalies): how many times in all, and when
   * last. Absent: seen once.
   */
  readonly repeats?: { readonly count: number; readonly lastAt: number };
  /**
   * The agent the question is from and the answer goes to: one of the
   * task's (`escalation new --agent`). Its pill is the one the question
   * shows. Absent: the task had no agent when it was asked.
   */
  readonly agentId?: string;
  /** What it was raised in (`EscalationCause`): recorded by DevHub. */
  readonly cause?: EscalationCause;
}

/**
 * What an escalation was raised in, recorded by DevHub when it is made
 * (never declared by the orchestrator): the delivery the fork that raised
 * it was handling — its event or state kinds and their subjects, and the
 * fork — or, raised by the router itself, what was last delivered to it
 * (else the person's conversation with it). Absent when it cannot be
 * told (a member's, DevHub's own); never a guess.
 */
export interface EscalationCause {
  /** The event or state types (`gate.check`, `task.notice`), or `router`. */
  readonly kinds: readonly string[];
  /** As a line says it: `gate.check (gate 5 「Bob の承認」)`. */
  readonly words: string;
  /** The fork that raised it: `fork-12`. */
  readonly fork?: string;
  /** Raised in the follow-up to a state still holding (`followUpMessage`). */
  readonly followUp?: true;
}

/** The most of a cause's `words` a line says (`causeWords`). */
export const CAUSE_WORDS_LIMIT = 160;

/**
 * A cause's `words` as one short line: a delivery's own text (a custom
 * event's whole prompt, hundreds of characters) is cut at its first
 * sentence, and the line at `CAUSE_WORDS_LIMIT`; `…` where it was cut.
 */
function shortCause(words: string): string {
  const flat = words.replace(/\s+/gu, " ").trim();
  const end = flat.indexOf("。");
  const first = end === -1 ? flat : flat.slice(0, end);
  const chars = [...first];
  if (chars.length > CAUSE_WORDS_LIMIT)
    return `${chars.slice(0, CAUSE_WORDS_LIMIT - 1).join("")}…`;
  return first.length < flat.length ? `${first} …` : first;
}

/** `起票のきっかけ: …`, as a view and `escalation show` say it. */
export function causeWords(cause: EscalationCause): string {
  return `${cause.followUp === true ? "追跡 (" : ""}${shortCause(cause.words)}${cause.followUp === true ? " のまま)" : ""}${cause.fork === undefined ? "" : ` — リーダー (${cause.fork})`}`;
}

/** The person's "yes": take the recommendation. */
export const YES_REPLY = "はい (推奨どおり)";

/** Whether the person's answer is "yes" to its recommendation. */
export function isYes(escalation: Escalation, text: string): boolean {
  const said = text.trim().toLowerCase();
  if (said === YES_REPLY.toLowerCase()) return true;
  if (/^(?:yes|y|ok|はい|うん|推奨どおり|推奨で)[。.!！]?$/u.test(said))
    return true;
  const option = escalation.recommendation?.option;
  return option !== undefined && said === option.toLowerCase();
}

/** Limits, checked at every door (the CLI, the socket, the page, the file). */
export const TITLE_LIMIT = 200;
export const MARKDOWN_LIMIT = 200_000;
export const OPTION_LIMIT = 200;
export const OPTIONS_MAX = 8;
export const LINKS_MAX = 16;
export const LINK_LABEL_LIMIT = 120;
export const NOTE_LIMIT = 2_000;
export const RECOMMENDATION_LIMIT = 2_000;

export class EscalationError extends Error {
  override readonly name = "EscalationError";
}

function refuse(message: string): never {
  throw new EscalationError(message);
}

export function escalationState(escalation: Escalation): EscalationState {
  if (escalation.answer !== undefined) return "answered";
  if (escalation.withdrawn !== undefined) return "withdrawn";
  if (escalation.screening !== undefined) return "screening";
  return "open";
}

/** Not closed: open on the board, or waiting for the leader's screening. */
export function isPending(escalation: Escalation): boolean {
  const state = escalationState(escalation);
  return state === "open" || state === "screening";
}

/**
 * The task's member has escalated (`docs/orchestrator.md`, "Escalations"):
 * one of the task's escalations is pending — waiting for the leader's
 * screening, or on the board (a CLI's prompt or question included). The
 * one fact every "has the member escalated?" reads: the loop's nag and
 * `stalled`, a nag on its way, the notices' pending.
 *
 * A report the leader sends back is withdrawn, so it does not count: the
 * send-back is a delivery to the member (it works on it, or its run waits
 * behind `max_running`, which is `is_working()` too), and once its turn
 * ends without raising again the ordinary nag applies. Answered and
 * withdrawn ones never count. Never `isOpen` (on the board for the person:
 * what 回答待ち reads).
 */
export function standsOnTask(escalation: Escalation): boolean {
  return isPending(escalation);
}

/** Whether any of a task's escalations stands (`standsOnTask`). */
export function escalatedOn(escalations: readonly Escalation[]): boolean {
  return escalations.some(standsOnTask);
}

export function isOpen(escalation: Escalation): boolean {
  return escalationState(escalation) === "open";
}

/** When it was closed (answered or withdrawn), or undefined while open. */
export function closedAt(escalation: Escalation): number | undefined {
  return escalation.answer?.at ?? escalation.withdrawn?.at;
}

// --- checking ---------------------------------------------------------------

// eslint-disable-next-line no-control-regex -- control characters are the point
const CONTROL = /[\u0000-\u001f\u007f]/u;

export function checkTitle(title: string, what = "an escalation"): string {
  const trimmed = title.trim();
  if (trimmed.length === 0) refuse(`${what} needs a title.`);
  if ([...trimmed].length > TITLE_LIMIT)
    refuse(`a title is at most ${String(TITLE_LIMIT)} characters.`);
  if (CONTROL.test(trimmed)) refuse("a title is one line of text.");
  return trimmed;
}

export function checkMarkdown(markdown: string, what = "the body"): string {
  if (markdown.trim().length === 0) refuse(`${what} is empty.`);
  if (markdown.length > MARKDOWN_LIMIT)
    refuse(`${what} is longer than ${String(MARKDOWN_LIMIT)} characters.`);
  return markdown.replace(/\s+$/u, "");
}

export function checkOptions(
  options: readonly string[] | undefined,
): readonly string[] | undefined {
  if (options === undefined || options.length === 0) return undefined;
  if (options.length > OPTIONS_MAX)
    refuse(`at most ${String(OPTIONS_MAX)} options.`);
  const checked = options.map((option) => {
    const trimmed = option.trim();
    if (trimmed.length === 0) refuse("an option is empty.");
    if ([...trimmed].length > OPTION_LIMIT)
      refuse(`an option is at most ${String(OPTION_LIMIT)} characters.`);
    if (CONTROL.test(trimmed)) refuse("an option is one line of text.");
    return trimmed;
  });
  if (new Set(checked).size !== checked.length)
    refuse("the same option is given twice.");
  return checked;
}

/**
 * A link: an http(s) URL, or a place inside DevHub (`model/devhubLink.ts`),
 * kept in its canonical spelling. Whether a `devhub:` link's target exists
 * is the command line's to check (`tell/service.ts`).
 */
export function checkLink(link: string): string {
  if (isDevhubLink(link)) {
    const parsed = parseDevhubLink(link);
    if (!parsed.ok)
      refuse(
        `${JSON.stringify(link)} is not a devhub: link: ${parsed.problem}`,
      );
    return formatDevhubLink(parsed.link);
  }
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    refuse(`${JSON.stringify(link)} is not a URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    refuse(
      `a link is an http(s) URL or a devhub: link, not ${JSON.stringify(link)}.`,
    );
  return url.toString();
}

export function checkLinkLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed === "") refuse("a link's label is empty.");
  if ([...trimmed].length > LINK_LABEL_LIMIT)
    refuse(`a link's label is at most ${String(LINK_LABEL_LIMIT)} characters.`);
  if (CONTROL.test(trimmed)) refuse("a link's label is one line of text.");
  return trimmed;
}

export function checkNote(note: string | undefined): string | undefined {
  const trimmed = (note ?? "").trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > NOTE_LIMIT)
    refuse(`a note is at most ${String(NOTE_LIMIT)} characters.`);
  return trimmed;
}

/**
 * `links` (checked, kept once each, at most `LINKS_MAX`) and their labels,
 * keyed by the stored spelling; only labels of links in the list are kept.
 */
export function checkLinks(
  links: readonly string[],
  labels: Readonly<Record<string, string>> | undefined,
  before: {
    readonly links: readonly string[];
    readonly linkLabels?: Readonly<Record<string, string>>;
  } = { links: [] },
): {
  readonly links: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
} {
  const all = [...before.links];
  for (const one of links.map(checkLink)) if (!all.includes(one)) all.push(one);
  if (all.length > LINKS_MAX) refuse(`at most ${String(LINKS_MAX)} links.`);
  const next: Record<string, string> = { ...before.linkLabels };
  for (const [link, label] of Object.entries(labels ?? {})) {
    const stored = checkLink(link);
    if (!all.includes(stored))
      refuse(`${JSON.stringify(link)} is labelled and not one of its links.`);
    next[stored] = checkLinkLabel(label);
  }
  return Object.keys(next).length === 0
    ? { links: all }
    : { links: all, linkLabels: next };
}

// --- what can happen to one ---------------------------------------------------

export interface NewEscalation {
  readonly taskId: number;
  readonly title: string;
  readonly markdown: string;
  readonly options?: readonly string[];
  readonly links?: readonly string[];
  /** What each link is (`--link URL=LABEL`), by the link as given. */
  readonly linkLabels?: Readonly<Record<string, string>>;
  /** What "yes" does: DevHub's own kinds' (deny, リトライ); absent on a member's. */
  readonly recommendation?: Recommendation;
  /** Who raised it: always said, never guessed. */
  readonly origin: EscalationOrigin;
  readonly kind: EscalationKind;
  /** A `proceed`'s step (a state's `approval`). */
  readonly step?: string;
  /** The task's workflow state now (`Escalation.workflowState`). */
  readonly workflowState?: string;
  readonly prompt?: EscalationPrompt;
  readonly subject?: string;
  /** The contact agent (`--agent`): one of the task's. */
  readonly agentId?: string;
  /** What it was raised in, as DevHub found it. */
  readonly cause?: EscalationCause;
  /** A member's: held for the leader's screening (`Escalation.screening`). */
  readonly screeningBy?: string;
}

/** A recommendation, checked: refused when it is not one. */
export function checkRecommendation(
  recommendation: Recommendation | undefined,
  options: readonly string[] | undefined,
): Recommendation {
  if (recommendation === undefined || recommendation.text.trim() === "")
    refuse(
      "an escalation needs a recommendation (--recommend: what \"yes\" does), safe to carry out on its own. With no safe one the question is not ready: plan an investigation first (task new --title '調査: …' --before <task>), or split the task.",
    );
  const text = recommendation.text.trim();
  if (text.length > RECOMMENDATION_LIMIT)
    refuse(
      `a recommendation is at most ${String(RECOMMENDATION_LIMIT)} characters.`,
    );
  if (
    recommendation.option !== undefined &&
    !(options ?? []).includes(recommendation.option)
  )
    refuse(
      `--recommend-option ${JSON.stringify(recommendation.option)} is not one of the --option given.`,
    );
  // With options, "yes" is one of them: the person sees one button that
  // does what is recommended, never a separate 推奨 beside them.
  if (recommendation.option === undefined && (options ?? []).length > 0)
    refuse(
      `--recommend-option is required with --option: name which of ${(options ?? []).map((one) => JSON.stringify(one)).join(", ")} you recommend ("yes" is that option).`,
    );
  const undo = checkNote(recommendation.undo);
  if (!recommendation.reversible && undo !== undefined)
    refuse(
      "--undo says how to undo a reversible one; this one is --irreversible.",
    );
  return {
    text,
    ...(recommendation.option === undefined
      ? {}
      : { option: recommendation.option }),
    reversible: recommendation.reversible,
    ...(undo === undefined ? {} : { undo }),
  };
}

/** Make an escalation, held for screening if a member raised it. */
export function createEscalation(
  id: number,
  request: NewEscalation,
  now: number,
): Escalation {
  const options = checkOptions(request.options);
  const recommendation =
    request.recommendation === undefined
      ? undefined
      : checkRecommendation(request.recommendation, options);
  return {
    id,
    taskId: request.taskId,
    title: checkTitle(request.title),
    question: {
      markdown: checkMarkdown(request.markdown),
      at: now,
      ...(options === undefined ? {} : { options }),
    },
    ...checkLinks(request.links ?? [], request.linkLabels),
    createdAt: now,
    ...(recommendation === undefined ? {} : { recommendation }),
    origin: request.origin,
    kind: request.kind,
    ...(request.step === undefined ? {} : { step: request.step }),
    ...(request.workflowState === undefined
      ? {}
      : { workflowState: request.workflowState }),
    ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
    ...(request.subject === undefined ? {} : { subject: request.subject }),
    ...(request.agentId === undefined ? {} : { agentId: request.agentId }),
    ...(request.cause === undefined ? {} : { cause: request.cause }),
    ...(request.screeningBy === undefined
      ? {}
      : { screening: { by: request.screeningBy } }),
  };
}

/**
 * The leader's screening turn passes a report to the person: it is open
 * now. The caller (`releaseScreened` in the rules) gives a `proceed` its
 * premise.
 */
export function screenEscalation(
  escalation: Escalation,
  by: string,
  reason: string,
  now: number,
): Escalation {
  if (escalation.screening === undefined)
    refuse(`!${String(escalation.id)} is not waiting for screening.`);
  const { screening: _screening, ...rest } = escalation;
  void _screening;
  const checked = checkNote(reason);
  if (checked === undefined)
    refuse("--reason is required: why only the person can settle this one.");
  return { ...rest, screened: { at: now, by, reason: checked } };
}

/**
 * The contact agent of a question kept from before there was one: the
 * task's most recently active agent (seen, stopped or bound last).
 */
export function latestAgentOf(
  agents: readonly {
    readonly agentId: string;
    readonly boundAt: number;
    readonly seenAt?: number;
    readonly stoppedAt?: number;
  }[],
): string | undefined {
  let best: { id: string; at: number } | undefined;
  for (const one of agents) {
    const at = Math.max(one.boundAt, one.seenAt ?? 0, one.stoppedAt ?? 0);
    if (best === undefined || at >= best.at) best = { id: one.agentId, at };
  }
  return best?.id;
}

/**
 * The person's answer: closes it. **The window's only.** No command line
 * path reaches this (`tell/service.ts` has no port that can).
 */
export function answerEscalation(
  escalation: Escalation,
  markdown: string,
  now: number,
  choice?: string,
): Escalation {
  if (!isOpen(escalation))
    refuse(
      `!${String(escalation.id)} is ${escalationState(escalation)}: a follow-up is a new escalation.`,
    );
  const text = checkMarkdown(markdown, "the answer");
  if (
    choice !== undefined &&
    !escalationQuickReplies(escalation).includes(choice)
  )
    refuse("The selected answer is not a quick reply on this escalation.");
  const option =
    choice ?? escalation.question.options?.find((one) => one === text.trim());
  return {
    ...escalation,
    answer: {
      markdown: text,
      at: now,
      ...(option === undefined ? {} : { option }),
      ...(choice === undefined ? {} : { quickReply: true as const }),
    },
  };
}

export function escalationQuickReplies(escalation: {
  readonly question: { readonly options?: readonly string[] };
  readonly recommendation?: { readonly option?: string };
}): readonly string[] {
  const options = escalation.question.options ?? [];
  return escalation.recommendation !== undefined &&
    escalation.recommendation.option === undefined
    ? [YES_REPLY, ...options]
    : options;
}

/** The orchestrator takes it back: the question no longer stands. */
export function withdrawEscalation(
  escalation: Escalation,
  note: string | undefined,
  now: number,
  stale?: readonly string[],
): Escalation {
  if (!isPending(escalation))
    refuse(
      `!${String(escalation.id)} is ${escalationState(escalation)} already.`,
    );
  const checked = checkNote(note);
  // Withdrawn, it waits for no screening: its state is what it holds, and
  // one left `screening` was screened again on every pass (sent back, or
  // withdrawn at its hour, it was sent to the leader for ever).
  const { screening: _screening, ...rest } = escalation;
  void _screening;
  return {
    ...rest,
    withdrawn: {
      at: now,
      ...(checked === undefined ? {} : { note: checked }),
      ...(stale === undefined || stale.length === 0 ? {} : { stale }),
    },
  };
}

// --- on disk ------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function finiteTime(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    refuse(`${what} is not a time.`);
  return value;
}

export function strings(value: unknown, what: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((one) => typeof one !== "string"))
    refuse(`${what} is not a list of strings.`);
  return value as string[];
}

export function labelsFrom(
  value: unknown,
  where: string,
): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) refuse(`${where}'s link labels are not a record.`);
  return Object.fromEntries(
    Object.entries(value).map(([link, label]) => {
      if (typeof label !== "string")
        refuse(`${where}'s label of ${link} is not text.`);
      return [link, label];
    }),
  );
}

/**
 * One escalation read back from the file; refused when it does not read.
 * Undefined: one this DevHub no longer keeps — a rule kind once held for
 * the leader, which is a notice now (the next pass notices its condition
 * again). One from before the kinds is migrated once (`kindOf`).
 */
export function escalationFrom(
  value: unknown,
  where: string,
): Escalation | undefined {
  if (!isRecord(value)) refuse(`${where} is not an escalation.`);
  const id = value["id"];
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1)
    refuse(`${where}'s id is not a positive whole number.`);
  const taskId = value["taskId"];
  if (typeof taskId !== "number" || !Number.isInteger(taskId) || taskId < 1)
    refuse(`${where} belongs to no task.`);
  if (typeof value["title"] !== "string") refuse(`${where} has no title.`);
  const question = value["question"];
  if (!isRecord(question) || typeof question["markdown"] !== "string")
    refuse(`${where} has no question.`);
  const read = kindOf(value);
  if (read === undefined) return undefined;
  const proceed = read.kind === "proceed";
  const options = checkOptions(
    strings(question["options"], `${where}'s options`).map((one) =>
      proceed ? proceedOption(one) : one,
    ),
  );
  const answer = value["answer"];
  if (answer !== undefined && !isRecord(answer))
    refuse(`${where}'s answer is not a record.`);
  const withdrawn = value["withdrawn"];
  if (withdrawn !== undefined && !isRecord(withdrawn))
    refuse(`${where}'s withdrawal is not a record.`);
  return {
    id,
    taskId,
    title: checkTitle(value["title"]),
    question: {
      markdown: checkMarkdown(question["markdown"]),
      at: finiteTime(question["at"], `${where}'s question time`),
      ...(options === undefined ? {} : { options }),
    },
    ...checkLinks(
      strings(value["links"], `${where}'s links`),
      labelsFrom(value["linkLabels"], where),
    ),
    createdAt: finiteTime(value["createdAt"], `${where}'s creation`),
    ...(answer === undefined
      ? {}
      : {
          answer: {
            markdown: checkMarkdown(
              typeof answer["markdown"] === "string" ? answer["markdown"] : "",
              `${where}'s answer`,
            ),
            at: finiteTime(answer["at"], `${where}'s answer time`),
            ...(typeof answer["option"] === "string"
              ? { option: answer["option"] }
              : {}),
            ...(answer["accepted"] === true ? { accepted: true as const } : {}),
            ...(answer["quickReply"] === true
              ? { quickReply: true as const }
              : {}),
            ...(typeof answer["executed"] === "string"
              ? { executed: answer["executed"] }
              : {}),
            ...answeredByFrom(answer["by"]),
          },
        }),
    ...(read.withdraw !== undefined &&
    answer === undefined &&
    withdrawn === undefined
      ? {
          withdrawn: {
            at: finiteTime(value["createdAt"], `${where}'s creation`),
            note: read.withdraw,
          },
        }
      : {}),
    ...(withdrawn === undefined || answer !== undefined
      ? {}
      : {
          withdrawn: {
            at: finiteTime(withdrawn["at"], `${where}'s withdrawal time`),
            ...(typeof withdrawn["note"] === "string" &&
            withdrawn["note"] !== ""
              ? { note: withdrawn["note"] }
              : {}),
            ...(Array.isArray(withdrawn["stale"])
              ? {
                  stale: withdrawn["stale"].filter(
                    (one): one is string => typeof one === "string",
                  ),
                }
              : {}),
          },
        }),
    ...ruleFieldsFrom(value, read.kind, read.withdraw !== undefined),
    origin: read.origin,
    kind: read.kind,
    ...(read.prompt === undefined ? {} : { prompt: read.prompt }),
    ...(read.subject === undefined ? {} : { subject: read.subject }),
  };
}

function textList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];
}

/**
 * The class a report was released as before the kinds (or a mark from
 * before the class: `review`, `secret`, a DevHub request's title).
 */
function oldClassOf(value: Record<string, unknown>): string | undefined {
  if (typeof value["class"] === "string") return value["class"];
  if (value["review"] === true) return "approval";
  if (value["secret"] === true) return "secret";
  // A DevHub request from before its class: its title said it.
  if (
    typeof value["title"] === "string" &&
    value["title"].trim().startsWith(OLD_REQUEST_PREFIX) &&
    value["byDevhub"] !== true &&
    !isRecord(value["screening"]) &&
    !isRecord(value["screened"])
  )
    return "devhub_request";
  return undefined;
}

/** The title a DevHub request was raised with before the kinds. */
const OLD_REQUEST_PREFIX = "DevHub への要望:";

/** An old approval's 承認 (and its 完了 before that), as 「すすめてよい」 now. */
function proceedOption(option: string): string {
  return option === "承認" || option === "完了" ? PROCEED_YES : option;
}

/** The note a stored escalation is withdrawn with on load (`kindOf`). */
export const KINDS_CHANGED_NOTE =
  "エスカレーションの種類が変わったので取り下げ: 種類を選んで上げ直す (escalation reraise N --kind proceed|blocked_by_mechanism|devhub_bug)";

/** What a stored escalation is now, read once (`escalationFrom`). */
interface ReadKind {
  readonly origin: EscalationOrigin;
  readonly kind: EscalationKind;
  readonly prompt?: EscalationPrompt;
  readonly subject?: string;
  /** Migrated closed: withdrawn on load, with this note. */
  readonly withdraw?: string;
}

/** The rule kinds that were held for the leader: notices now. */
const OLD_LEADER_KINDS = new Set([
  "stalled",
  "wait_unrecorded",
  "gate_overdue",
  "deadline_passed",
  "workflow_unmatched",
  "unmanaged",
  "direct_talk",
  "start_failed",
  "ladder",
  "task-needs-handling",
  "unmanage",
]);

/**
 * A stored escalation's kind, origin, prompt and subject. One from before
 * the kinds is migrated once: an approval is a `proceed`, a secret
 * `blocked_by_mechanism`, a DevHub request `devhub_bug`; a question, a
 * report still waiting for screening and one sent back are withdrawn
 * (`KINDS_CHANGED_NOTE`: raised again with a kind); a rule kind once held
 * for the leader is dropped (a notice now). A stored `rule` string from
 * before `origin` reads as its kind (`legacyRule`); a kind or rule this
 * DevHub does not know is kept as the DevHub bug it is
 * (`unknown-rule …`), never dropped or guessed.
 */
function kindOf(value: Record<string, unknown>): ReadKind | undefined {
  const origin = value["origin"];
  if (
    origin !== undefined &&
    origin !== "member" &&
    origin !== "leader" &&
    origin !== "devhub"
  )
    refuse(`an escalation's origin ${JSON.stringify(origin)} is not one.`);
  const prompt =
    isRecord(value["prompt"]) &&
    typeof value["prompt"]["agentId"] === "string" &&
    typeof value["prompt"]["requestId"] === "string"
      ? {
          agentId: value["prompt"]["agentId"],
          requestId: value["prompt"]["requestId"],
        }
      : undefined;
  const subject =
    typeof value["subject"] === "string" && value["subject"] !== ""
      ? value["subject"]
      : undefined;
  const kind = value["kind"];
  if (origin !== undefined && kind !== undefined) {
    if (typeof kind !== "string") refuse("an escalation's kind is not text.");
    if (OLD_LEADER_KINDS.has(kind)) return undefined;
    if ((ESCALATION_KINDS as readonly string[]).includes(kind))
      return {
        origin,
        kind: kind as EscalationKind,
        ...(prompt === undefined ? {} : { prompt }),
        ...(subject === undefined ? {} : { subject }),
      };
    return {
      origin: "devhub",
      kind: "devhub_bug",
      subject: `unknown-rule ${kind}`,
    };
  }
  const rule = typeof value["rule"] === "string" ? value["rule"] : "";
  if (origin === undefined && (value["byDevhub"] === true || rule !== "")) {
    const legacy = legacyRule(rule);
    return legacy === undefined ? undefined : { origin: "devhub", ...legacy };
  }
  // A report, or a DevHub request: by the class it was released as.
  const sentBack = isRecord(value["returned"]);
  const was = oldClassOf(value);
  const by: EscalationOrigin =
    origin ??
    (was === "devhub_request" &&
    !isRecord(value["screened"]) &&
    !isRecord(value["screening"])
      ? "leader"
      : "member");
  switch (was) {
    case "approval":
      return sentBack
        ? { origin: by, kind: "proceed", withdraw: KINDS_CHANGED_NOTE }
        : { origin: by, kind: "proceed" };
    case "secret":
      return { origin: by, kind: "blocked_by_mechanism" };
    case "devhub_request":
      return { origin: by, kind: "devhub_bug" };
    default:
      // A question, or a report with no class yet: not one of the kinds.
      return { origin: by, kind: "proceed", withdraw: KINDS_CHANGED_NOTE };
  }
}

/** The recommendation, premise and the rule's fields, read back. */
function ruleFieldsFrom(
  value: Record<string, unknown>,
  kind: EscalationKind,
  withdrawn: boolean,
): Partial<
  Pick<
    Escalation,
    | "recommendation"
    | "premise"
    | "repeats"
    | "agentId"
    | "cause"
    | "screening"
    | "screened"
    | "step"
    | "workflowState"
  >
> {
  const recommendation = value["recommendation"];
  const premise = value["premise"];
  return {
    ...(isRecord(recommendation) && typeof recommendation["text"] === "string"
      ? {
          recommendation: {
            text: recommendation["text"],
            ...(typeof recommendation["option"] === "string"
              ? {
                  option:
                    kind === "proceed"
                      ? proceedOption(recommendation["option"])
                      : recommendation["option"],
                }
              : {}),
            reversible: recommendation["reversible"] === true,
            ...(typeof recommendation["undo"] === "string"
              ? { undo: recommendation["undo"] }
              : {}),
          },
        }
      : {}),
    ...(isRecord(premise) &&
    isRecord(premise["tasks"]) &&
    isRecord(premise["branches"]) &&
    typeof premise["at"] === "number"
      ? {
          premise: {
            tasks: Object.fromEntries(
              Object.entries(premise["tasks"]).filter(
                (entry): entry is [string, number] =>
                  typeof entry[1] === "number",
              ),
            ),
            branches: Object.fromEntries(
              Object.entries(premise["branches"]).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === "string",
              ),
            ),
            at: premise["at"],
          },
        }
      : {}),
    ...(!withdrawn &&
    isRecord(value["screening"]) &&
    typeof value["screening"]["by"] === "string"
      ? { screening: { by: value["screening"]["by"] } }
      : {}),
    ...(typeof value["step"] === "string" && value["step"] !== ""
      ? { step: value["step"] }
      : {}),
    ...(typeof value["workflowState"] === "string" &&
    value["workflowState"] !== ""
      ? { workflowState: value["workflowState"] }
      : {}),
    ...(isRecord(value["screened"]) &&
    typeof value["screened"]["at"] === "number" &&
    typeof value["screened"]["by"] === "string" &&
    typeof value["screened"]["reason"] === "string"
      ? {
          screened: {
            at: value["screened"]["at"],
            by: value["screened"]["by"],
            reason: value["screened"]["reason"],
          },
        }
      : {}),
    ...(typeof value["agentId"] === "string" && value["agentId"] !== ""
      ? { agentId: value["agentId"] }
      : {}),
    ...(isRecord(value["repeats"]) &&
    typeof value["repeats"]["count"] === "number" &&
    typeof value["repeats"]["lastAt"] === "number"
      ? {
          repeats: {
            count: value["repeats"]["count"],
            lastAt: value["repeats"]["lastAt"],
          },
        }
      : {}),
    ...causeFrom(value["cause"]),
  };
}

/**
 * A stored `rule` string from before `origin` (`kindOf`), as its kind and
 * what it is about: `permission agent=… request=…`, `question …`,
 * `devhub-bug <kind> <subject>`, `purposes-exhausted`. A rule kind once
 * held for the leader (`stalled %7`, `unmanaged agent=…`, the older
 * `unmanage`, `ladder`, `task-needs-handling`, a deadline's `byDevhub` with
 * no rule) is a notice now: undefined, dropped. The person's direct talk
 * (`direct-mode agent=…`) is no escalation: the tasks file's reader makes
 * it the agent's `directTalk` (`model/tasks.ts`) before this sees it. A
 * rule it does not know is kept as a DevHub bug (`unknown-rule <rule>`).
 */
function legacyRule(
  rule: string,
): Pick<ReadKind, "kind" | "prompt" | "subject"> | undefined {
  // A deadline's escalation was DevHub's with no rule.
  if (rule === "") return undefined;
  const prompt = /^(permission|question) agent=(\S+) request=(.+)$/u.exec(rule);
  if (prompt !== null)
    return {
      kind: prompt[1] === "permission" ? "permission" : "member_question",
      prompt: { agentId: prompt[2]!, requestId: prompt[3]! },
    };
  const bug = /^devhub-bug (.+)$/u.exec(rule);
  if (bug !== null) return { kind: "devhub_bug", subject: bug[1]! };
  if (rule === "purposes-exhausted") return { kind: "no_profile" };
  const head = rule.split(" ")[0]!;
  if (OLD_LEADER_KINDS.has(head)) return undefined;
  // Not one this DevHub knows: kept, as the DevHub bug it is (on the
  // person's board), never dropped or guessed.
  return { kind: "devhub_bug", subject: `unknown-rule ${rule}` };
}

/**
 * `cause`, read back; one that does not read is left out, and so is the
 * "unknown" one DevHub once stored where it knew none (it says nothing).
 */
function causeFrom(value: unknown): { cause?: EscalationCause } {
  if (!isRecord(value) || typeof value["words"] !== "string") return {};
  const kinds = textList(value["kinds"]);
  if (
    kinds.length === 0 ||
    kinds.includes("unknown") ||
    value["words"] === "unknown" ||
    value["words"] === ""
  )
    return {};
  return {
    cause: {
      kinds,
      words: value["words"],
      ...(typeof value["fork"] === "string" ? { fork: value["fork"] } : {}),
      ...(value["followUp"] === true ? { followUp: true as const } : {}),
    },
  };
}

/** An answer's `by`, read back; anything that does not read is left out. */
function answeredByFrom(value: unknown): { by?: EscalationAnsweredBy } {
  if (!isRecord(value)) return {};
  const kind = value["kind"];
  const agentId = value["agentId"];
  const reason = value["reason"];
  if (kind !== "handler" && kind !== "router") return {};
  if (typeof agentId !== "string" || agentId === "") return {};
  if (typeof reason !== "string") return {};
  const decision = value["decision"];
  const undo = value["undo"];
  return {
    by: {
      kind,
      agentId,
      reason,
      ...(typeof decision === "string" && decision !== "" ? { decision } : {}),
      ...(typeof undo === "string" && undo !== "" ? { undo } : {}),
    },
  };
}

// --- DevHub's own kinds ---------------------------------------------------------

/**
 * What makes one of DevHub's kinds one of its kind: one pending per key
 * (`permission agent=… request=…`, `devhub_bug github-unread linked-cards`,
 * `devhub_bug %7`, `no_profile`).
 */
export function kindKey(one: {
  readonly taskId: number;
  readonly kind: EscalationKind;
  readonly prompt?: EscalationPrompt | undefined;
  readonly subject?: string | undefined;
}): string {
  if (one.prompt !== undefined)
    return `${one.kind} agent=${one.prompt.agentId} request=${one.prompt.requestId}`;
  if (one.subject !== undefined) return `${one.kind} ${one.subject}`;
  if (one.kind === "no_profile") return one.kind;
  return `${one.kind} %${String(one.taskId)}`;
}

/**
 * Whether `kind` stands beside a pending `devhub_bug` on its task ("One
 * escalation per task"): a CLI's prompt, which holds a live agent and
 * cannot wait, and `no_profile`, which is about no task's work.
 */
export function standsBesideBug(kind: EscalationKind): boolean {
  return isPromptKind(kind) || kind === "no_profile";
}

/**
 * The board's buttons of `kind`, as raised or released: a `proceed`'s, a
 * `blocked_by_mechanism`'s, a `done`'s; undefined: its own (a CLI's
 * choices, DevHub's リトライ, a DevHub request's).
 */
export function kindOptions(
  kind: EscalationKind,
): readonly string[] | undefined {
  switch (kind) {
    case "proceed":
      return PROCEED_OPTIONS;
    case "blocked_by_mechanism":
      return BLOCKED_OPTIONS;
    case "done":
      return DONE_OPTIONS;
    default:
      return undefined;
  }
}

/**
 * Whether answering `escalation` with `markdown` is its go-ahead:
 * 「すすめてよい」 on a `proceed`, 「完了」 on a `done`, or "yes" to its
 * recommendation. Any other kind: never.
 */
export function goesAhead(escalation: Escalation, markdown: string): boolean {
  const said = markdown.trim();
  if (escalation.kind === "proceed") return said === PROCEED_YES;
  if (escalation.kind === "done") return said === DONE_YES;
  return false;
}

/**
 * Why the leader may not answer `escalation` (`escalation screen N
 * answer`); undefined: it may. Enforced in the service, not only in the
 * charter (`docs/orchestrator.md`, "The person's answer, and the
 * leader's"): the leader answers what waits for its screening, and nothing
 * on the board.
 */
export function handlerAnswerRefusal(
  escalation: Escalation,
): string | undefined {
  const id = `!${String(escalation.id)}`;
  const state = escalationState(escalation);
  if (state === "screening") return undefined;
  if (state !== "open")
    return `${id} is ${state}: only a pending one is answered.`;
  return `${id} is on the person's board: only they answer it. Tell the member what to do meanwhile (agent send), or withdraw it if it no longer stands.`;
}

/** `#12`, `12`, `E12` or `!12`: the id it names, or undefined. */
export function parseEscalationId(text: string): number | undefined {
  const match = /^(?:!|#|e|E|esc=)?(\d{1,9})$/u.exec(text.trim());
  if (match === null) return undefined;
  const id = Number(match[1]);
  return id >= 1 ? id : undefined;
}
