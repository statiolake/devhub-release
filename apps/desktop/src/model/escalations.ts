/**
 * Escalations: one question the orchestrator asks the person, and their
 * one answer.
 *
 * An escalation belongs to exactly one task (`model/tasks.ts`): the piece
 * of work the decision is about. It is raised by the orchestrator
 * (`devhub --tell escalation new --task T`), answered by the person in
 * DevHub's window and only there, or withdrawn by the orchestrator when the
 * question no longer stands. Answered or withdrawn, it is closed for good:
 * a follow-up question is a new escalation on the same task, never a
 * reopen. See `docs/orchestrator.md`, "Escalations".
 *
 * **Its state is what it holds:** `waiting` while it is asked after other
 * questions whose answers it depends on (`after`) and not shown yet;
 * `open` while it has neither an answer nor a withdrawal; `answered` once
 * the person answered; `withdrawn` once the orchestrator took it back, or
 * DevHub did (a "yes" whose premise had moved). Nothing moves on by a
 * deadline: what the person is asked waits for the person.
 *
 * **"Yes" in any order breaks nothing** (`model/escalationRules.ts`): each
 * carries a recommendation that is safe on its own (what "yes" does,
 * whether it can be undone, maybe an action DevHub carries out itself),
 * the footprint it touches (tasks, scopes, branches), and the premise it
 * was asked on (those tasks' `premiseRev`, the branches' heads), checked again
 * when "yes" arrives.
 *
 * Pure: no clock (every operation is handed `now`), no I/O. The store that
 * keeps them on disk, with their tasks, is `main/orchestrator/taskStore.ts`.
 */

import {
  formatDevhubLink,
  isDevhubLink,
  parseDevhubLink,
} from "./devhubLink.js";
import { SECRET_OPTIONS } from "./escalationBrief.js";

export type EscalationState =
  | "screening"
  | "returned"
  | "waiting"
  | "open"
  | "answered"
  | "withdrawn";

export const ESCALATION_STATES: readonly EscalationState[] = [
  "screening",
  "returned",
  "waiting",
  "open",
  "answered",
  "withdrawn",
];

/**
 * What DevHub itself carries out on "yes", beside telling the orchestrator:
 * a deadline moved, an edge added (`task` after `after`), a task done.
 */
export type EscalationAction =
  | { readonly kind: "deadline"; readonly task: number; readonly at: number }
  | { readonly kind: "after"; readonly task: number; readonly after: string }
  | { readonly kind: "done"; readonly task: number };

/** What "yes" means: the recommendation, safe to carry out on its own. */
export interface Recommendation {
  /** What "yes" does, in a line or a few. */
  readonly text: string;
  /** The quick reply it is, when the question has options. */
  readonly option?: string;
  /** Whether what "yes" does can be undone; `undo` says how. */
  readonly reversible: boolean;
  readonly undo?: string;
  readonly action?: EscalationAction;
}

/** What an escalation touches: two open ones never share any of it. */
export interface EscalationFootprint {
  readonly tasks: readonly number[];
  readonly scopes: readonly string[];
  readonly branches: readonly string[];
}

/** What it was asked on, checked again when "yes" arrives. */
export interface EscalationPremise {
  /** Each footprint task's `premiseRev` (its substance), by id. */
  readonly tasks: Readonly<Record<string, number>>;
  /** Each branch's head, by name (`--branch NAME@SHA`). */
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

/**
 * A gate the question took off its task when it was raised (`releaseGates`
 * in `escalationRules.ts`): asking means the situation changed, so the task
 * waits on the answer, not on the gate.
 */
export interface ReleasedGate {
  readonly id: number;
  /** On the card: 「Bob の承認」. */
  readonly words: string;
  /** Its conditions as `--until` takes them, enough to put it back. */
  readonly until: string;
  /** Its satisfier as `--by` takes it. */
  readonly by: string;
  /** Out of the plan (the task was all it held); else only its edge to the task. */
  readonly whole: boolean;
  /** Where its targets open (`conditionUrls`). */
  readonly urls?: readonly string[];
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
    /**
     * The router sent it back to its worker (`escalation return`): why,
     * and who. The member can revise and resubmit it.
     */
    readonly returned?: { readonly by: string; readonly reason: string };
    /**
     * DevHub took it back: its premise moved (DevHub watches it while it is
     * open, and withdraws it before the person answers), how.
     */
    readonly stale?: readonly string[];
  };
  /** A draft the leader returned to its member for revision. */
  readonly returned?: {
    readonly at: number;
    readonly by: string;
    readonly reason: string;
    readonly member: string;
  };
  /** What "yes" means; absent only on one kept from before recommendations. */
  readonly recommendation?: Recommendation;
  readonly footprint?: EscalationFootprint;
  /** The escalations whose answers it depends on: shown once they close. */
  readonly after?: readonly number[];
  /** When it was shown (a `waiting` one, once its turn came). */
  readonly activatedAt?: number;
  readonly premise?: EscalationPremise;
  /** Raised by DevHub itself (a deadline passed): not the orchestrator's. */
  readonly byDevhub?: true;
  /** `--review`: a review of a deliverable — the person's call alone. */
  readonly review?: true;
  /**
   * `--secret`: asks the person for a credential or secret only they have (a
   * login, an API key, an OAuth approval): only they can answer it.
   */
  readonly secret?: true;
  /**
   * Written by a worker and not yet passed by the router: not on the
   * person's board. The router returns it, answers it for the person, or
   * passes it on (`escalation release`), which turns it `open`.
   */
  readonly screening?: { readonly by: string };
  /** The router passed it to the person (`escalation release`). */
  readonly screened?: {
    readonly at: number;
    readonly by: string;
    readonly reason: string;
  };
  /**
   * DevHub's rule that raised it (`direct agent=…`, `unmanage agent=…`,
   * `ladder %7 ci_failing`): one open per rule, never closed by DevHub.
   */
  readonly rule?: string;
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
  /** The gates before its task it took off when shown (`ReleasedGate`). */
  readonly gatesReleased?: readonly ReleasedGate[];
  /** What it was raised in (`EscalationCause`): recorded by DevHub. */
  readonly cause?: EscalationCause;
  /** Its hourly re-check (`EscalationRecheck`); absent: never re-checked. */
  readonly recheck?: EscalationRecheck;
}

/**
 * An open escalation is re-checked every `RECHECK_MS` unanswered
 * (docs/orchestrator.md "Re-checked every hour"): who raised it says
 * whether it still stands. Kept in the file, so a restart counts on.
 */
export interface EscalationRecheck {
  /** When it was last confirmed still standing, or its words brought up to date. */
  readonly checkedAt?: number;
  /** A re-check asked and not answered yet: when, and of which agent. */
  readonly asked?: { readonly at: number; readonly of: string };
  /** The last ask went unanswered: when it was asked ("not re-checked"). */
  readonly missedAt?: number;
}

/** How long an open escalation goes unanswered before it is re-checked. */
export const RECHECK_MS = 60 * 60_000;

/** The moment its next re-check counts from: its raise, or its last re-check. */
export function recheckBase(escalation: Escalation): number {
  return Math.max(
    escalation.activatedAt ?? escalation.createdAt,
    escalation.screened?.at ?? 0,
    escalation.recheck?.checkedAt ?? 0,
    escalation.recheck?.missedAt ?? 0,
  );
}

function recheckFrom(value: unknown): Pick<Escalation, "recheck"> {
  if (!isRecord(value)) return {};
  const time = (one: unknown) =>
    typeof one === "number" && Number.isFinite(one) ? one : undefined;
  const checkedAt = time(value["checkedAt"]);
  const missedAt = time(value["missedAt"]);
  const asked = value["asked"];
  const askedAt = isRecord(asked) ? time(asked["at"]) : undefined;
  const of =
    isRecord(asked) && typeof asked["of"] === "string"
      ? asked["of"]
      : undefined;
  const recheck: EscalationRecheck = {
    ...(checkedAt === undefined ? {} : { checkedAt }),
    ...(askedAt === undefined || of === undefined
      ? {}
      : { asked: { at: askedAt, of } }),
    ...(missedAt === undefined ? {} : { missedAt }),
  };
  return Object.keys(recheck).length === 0 ? {} : { recheck };
}

/**
 * What an escalation was raised in, recorded by DevHub when it is made
 * (never declared by the orchestrator): the delivery the fork that raised
 * it was handling — its event or state kinds and their subjects, and the
 * fork — or, raised by the router itself, what was last delivered to it
 * (else the person's conversation with it). `unknown` when it cannot be
 * told; never a guess.
 */
export interface EscalationCause {
  /** The event or state types (`gate.check`, `task.needs_handling`), or `router` / `unknown`. */
  readonly kinds: readonly string[];
  /** As a line says it: `gate.check (gate 5 「Bob の承認」)`. */
  readonly words: string;
  /** The fork that raised it: `fork-12`. */
  readonly fork?: string;
  /** Raised in the follow-up to a state still holding (`followUpMessage`). */
  readonly followUp?: true;
}

/** `起票のきっかけ: …`, as a view and `escalation show` say it. */
export function causeWords(cause: EscalationCause): string {
  return `${cause.followUp === true ? "追跡 (" : ""}${cause.words}${cause.followUp === true ? " のまま)" : ""}${cause.fork === undefined ? "" : ` — リーダー (${cause.fork})`}`;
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
  if (escalation.returned !== undefined) return "returned";
  if (escalation.screening !== undefined) return "screening";
  if (
    (escalation.after ?? []).length > 0 &&
    escalation.activatedAt === undefined
  )
    return "waiting";
  return "open";
}

/** Not closed: open, or waiting for its turn. */
export function isPending(escalation: Escalation): boolean {
  const state = escalationState(escalation);
  return state === "open" || state === "waiting" || state === "screening";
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
  /** What "yes" does. */
  readonly recommendation: Recommendation;
  /** More tasks it is about, beside its own. */
  readonly about?: readonly number[];
  readonly scopes?: readonly string[];
  /** `NAME@SHA`: a branch it rests on, and its head now. */
  readonly branches?: readonly string[];
  readonly byDevhub?: true;
  /** `--review`: a review of a deliverable. */
  readonly review?: true;
  /** `--secret`: a credential or secret only the person has. */
  readonly secret?: true;
  /** DevHub's rule that raised it (`Escalation.rule`). */
  readonly rule?: string;
  /** The contact agent (`--agent`): one of the task's. */
  readonly agentId?: string;
  /** What it was raised in, as DevHub found it. */
  readonly cause?: EscalationCause;
  /** A worker's: held for the router's screening (`Escalation.screening`). */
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
    ...(recommendation.action === undefined
      ? {}
      : { action: recommendation.action }),
  };
}

/**
 * A review recommends its completion (完了) and a request for a secret
 * that the person did it (済ませた), when it names no option of its own
 * and has that one: "yes" is then the one button that does it.
 */
function withDefaultOption(
  request: NewEscalation,
  options: readonly string[] | undefined,
): Recommendation | undefined {
  const recommendation = request.recommendation;
  if (recommendation === undefined || recommendation.option !== undefined)
    return recommendation;
  const fallback =
    request.review === true
      ? REVIEW_DONE
      : request.secret === true
        ? SECRET_OPTIONS[0]
        : undefined;
  return fallback !== undefined && (options ?? []).includes(fallback)
    ? { ...recommendation, option: fallback }
    : recommendation;
}

/** Make an escalation, held for screening if a member raised it. */
export function createEscalation(
  id: number,
  request: NewEscalation,
  now: number,
): Escalation {
  const options = checkOptions(request.options);
  const recommendation = checkRecommendation(
    withDefaultOption(request, options),
    options,
  );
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
    recommendation,
    ...(request.byDevhub === true ? { byDevhub: true as const } : {}),
    ...(request.review === true ? { review: true as const } : {}),
    ...(request.secret === true ? { secret: true as const } : {}),
    ...(request.rule === undefined ? {} : { rule: request.rule }),
    ...(request.agentId === undefined ? {} : { agentId: request.agentId }),
    ...(request.cause === undefined ? {} : { cause: request.cause }),
    ...(request.screeningBy === undefined
      ? {}
      : { screening: { by: request.screeningBy } }),
  };
}

/**
 * The router passes a screened escalation to the person: it is asked now
 * (or `waiting` for its `after`). The caller activates it (`activateWaiting`
 * in the rules, which takes its gates off and records its premise).
 */
export function screenEscalation(
  escalation: Escalation,
  by: string,
  reason: string,
  now: number,
): Escalation {
  if (escalation.screening === undefined)
    refuse(`!${String(escalation.id)} is not waiting for the router.`);
  const { screening: _screening, ...rest } = escalation;
  void _screening;
  const checked = checkNote(reason);
  if (checked === undefined)
    refuse("--reason is required: why the person must decide this one.");
  return { ...rest, screened: { at: now, by, reason: checked } };
}

/** Return a screened escalation to its member as an editable draft. */
export function returnEscalation(
  escalation: Escalation,
  by: string,
  reason: string,
  now: number,
): Escalation {
  if (escalation.screening === undefined)
    refuse(`!${String(escalation.id)} is not waiting for the router.`);
  const checked = checkNote(reason);
  if (checked === undefined)
    refuse("--reason is required: what the worker must write again.");
  const { screening: _screening, ...rest } = escalation;
  void _screening;
  return {
    ...rest,
    returned: { at: now, by, reason: checked, member: escalation.screening.by },
  };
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
  if (!isPending(escalation) && escalationState(escalation) !== "returned")
    refuse(
      `!${String(escalation.id)} is ${escalationState(escalation)} already.`,
    );
  const checked = checkNote(note);
  return {
    ...escalation,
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

/** One escalation read back from the file; refused when it does not read. */
export function escalationFrom(value: unknown, where: string): Escalation {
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
  const options = checkOptions(
    strings(question["options"], `${where}'s options`),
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
    ...(withdrawn === undefined || answer !== undefined
      ? {}
      : {
          withdrawn: {
            at: finiteTime(withdrawn["at"], `${where}'s withdrawal time`),
            ...(typeof withdrawn["note"] === "string" &&
            withdrawn["note"] !== ""
              ? { note: withdrawn["note"] }
              : {}),
            ...(isRecord(withdrawn["returned"]) &&
            typeof withdrawn["returned"]["by"] === "string" &&
            typeof withdrawn["returned"]["reason"] === "string"
              ? {
                  returned: {
                    by: withdrawn["returned"]["by"],
                    reason: withdrawn["returned"]["reason"],
                  },
                }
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
    ...returnedFrom(value["returned"]),
    ...ruleFieldsFrom(value),
    ...recheckFrom(value["recheck"]),
  };
}

function returnedFrom(value: unknown): Pick<Escalation, "returned"> {
  if (!isRecord(value)) return {};
  const { at, by, reason, member } = value;
  if (
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    typeof by !== "string" ||
    typeof reason !== "string" ||
    typeof member !== "string"
  )
    return {};
  return { returned: { at, by, reason, member } };
}

function numbers(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter(
        (one): one is number =>
          typeof one === "number" && Number.isInteger(one) && one >= 1,
      )
    : [];
}

function textList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];
}

function actionFrom(value: unknown): EscalationAction | undefined {
  if (!isRecord(value) || typeof value["task"] !== "number") return undefined;
  const task = value["task"];
  if (value["kind"] === "deadline" && typeof value["at"] === "number")
    return { kind: "deadline", task, at: value["at"] };
  if (value["kind"] === "after" && typeof value["after"] === "string")
    return { kind: "after", task, after: value["after"] };
  if (value["kind"] === "done") return { kind: "done", task };
  return undefined;
}

/** The recommendation, footprint, premise and order, read back. */
function ruleFieldsFrom(
  value: Record<string, unknown>,
): Partial<
  Pick<
    Escalation,
    | "recommendation"
    | "footprint"
    | "after"
    | "activatedAt"
    | "premise"
    | "byDevhub"
    | "review"
    | "secret"
    | "rule"
    | "repeats"
    | "agentId"
    | "gatesReleased"
    | "cause"
    | "screening"
    | "screened"
  >
> {
  const recommendation = value["recommendation"];
  const footprint = value["footprint"];
  const premise = value["premise"];
  const after = numbers(value["after"]);
  const action = isRecord(recommendation)
    ? actionFrom(recommendation["action"])
    : undefined;
  return {
    ...(isRecord(recommendation) && typeof recommendation["text"] === "string"
      ? {
          recommendation: {
            text: recommendation["text"],
            ...(typeof recommendation["option"] === "string"
              ? { option: recommendation["option"] }
              : {}),
            reversible: recommendation["reversible"] === true,
            ...(typeof recommendation["undo"] === "string"
              ? { undo: recommendation["undo"] }
              : {}),
            ...(action === undefined ? {} : { action }),
          },
        }
      : {}),
    ...(isRecord(footprint)
      ? {
          footprint: {
            tasks: numbers(footprint["tasks"]),
            scopes: textList(footprint["scopes"]),
            branches: textList(footprint["branches"]),
          },
        }
      : {}),
    ...(after.length === 0 ? {} : { after }),
    ...(typeof value["activatedAt"] === "number"
      ? { activatedAt: value["activatedAt"] }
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
    ...(value["byDevhub"] === true ? { byDevhub: true as const } : {}),
    ...(value["review"] === true ? { review: true as const } : {}),
    ...(value["secret"] === true ? { secret: true as const } : {}),
    ...(isRecord(value["screening"]) &&
    typeof value["screening"]["by"] === "string"
      ? { screening: { by: value["screening"]["by"] } }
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
    ...(typeof value["rule"] === "string" && value["rule"] !== ""
      ? { rule: value["rule"] }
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
    ...releasedFrom(value["gatesReleased"]),
    ...causeFrom(value["cause"]),
  };
}

/** `cause`, read back; one that does not read is left out. */
function causeFrom(value: unknown): { cause?: EscalationCause } {
  if (!isRecord(value) || typeof value["words"] !== "string") return {};
  const kinds = textList(value["kinds"]);
  return {
    cause: {
      kinds: kinds.length === 0 ? ["unknown"] : kinds,
      words: value["words"],
      ...(typeof value["fork"] === "string" ? { fork: value["fork"] } : {}),
      ...(value["followUp"] === true ? { followUp: true as const } : {}),
    },
  };
}

/** `gatesReleased`, read back; an entry that does not read is left out. */
function releasedFrom(value: unknown): { gatesReleased?: ReleasedGate[] } {
  if (!Array.isArray(value)) return {};
  const out: ReleasedGate[] = [];
  for (const one of value as unknown[]) {
    if (!isRecord(one)) continue;
    const id = one["id"];
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1) continue;
    const text = (key: string) =>
      typeof one[key] === "string" ? (one[key] as string) : "";
    out.push({
      id,
      words: text("words"),
      until: text("until"),
      by: text("by"),
      whole: one["whole"] === true,
      ...(Array.isArray(one["urls"])
        ? {
            urls: (one["urls"] as unknown[]).filter(
              (url): url is string => typeof url === "string",
            ),
          }
        : {}),
    });
  }
  return out.length === 0 ? {} : { gatesReleased: out };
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

/** Whether `rule` is a 「DevHub の不具合:」 bug escalation's (`devhub-bug …`). */
export function isBugRule(rule: string | undefined): boolean {
  return rule !== undefined && rule.startsWith("devhub-bug ");
}

/** A request for a DevHub feature, to the person: 「DevHub への要望: …」. */
export const REQUEST_PREFIX = "DevHub への要望:";

/** A review's "redo" reply (`REVIEW_OPTIONS`' second). */
export const REVIEW_REDO = "直してほしい";
/** A review's "done" reply (`REVIEW_OPTIONS`' first). */
export const REVIEW_DONE = "完了";

/**
 * Whether answering `escalation` with `markdown` accepts a review as
 * complete: 完了, "yes" to a recommendation, or the option of one whose
 * action is `done`.
 */
export function acceptsReview(
  escalation: Escalation,
  markdown: string,
): boolean {
  const said = markdown.trim();
  const done = escalation.recommendation?.action?.kind === "done";
  if (escalation.review !== true && !done) return false;
  if (said === REVIEW_DONE) return true;
  if (said === REVIEW_REDO) return false;
  return isYes(escalation, said);
}

/**
 * Why DevHub's handler or router may not answer `escalation` with
 * `markdown` for the person; undefined: it may (`escalation answer`).
 * Enforced in the service, not only in the charter. The person keeps only
 * what they take responsibility for or alone can do: an irreversible
 * question, accepting a deliverable as complete (完了), a request for a
 * credential or secret (`--secret`), and DevHub's own bug reports. Everything
 * else — a review sent back 直してほしい with the reason, DevHub's
 * rule-based escalations (agent stopped, ladder end, direct talk, unmanage,
 * a deadline) — the handler decides on the person's behalf.
 */
export function handlerAnswerRefusal(
  escalation: Escalation,
  markdown = "",
): string | undefined {
  const id = `!${String(escalation.id)}`;
  const state = escalationState(escalation);
  if (state !== "open" && state !== "screening")
    return `${id} is ${state}: only an open question is answered.`;
  if (isBugRule(escalation.rule))
    return `${id} is a DevHub bug report (DevHub の不具合): it stays with the person.`;
  if (escalation.title.startsWith(REQUEST_PREFIX))
    return `${id} is a request for DevHub (${REQUEST_PREFIX}): it stays with the person.`;
  if (escalation.secret === true)
    return `${id} asks the person for a credential or secret (--secret): only they can provide it, so it is never answered for them. If it needs nothing from them after all, return it (screening) or withdraw it.`;
  const recommendation = escalation.recommendation;
  if (recommendation === undefined)
    return `${id} declares no recommendation, so whether its answer can be undone is unknown: it stays with the person.`;
  if (!recommendation.reversible)
    return `${id} is --irreversible (force-push, delete, publish…): never answered for the person.`;
  if (acceptsReview(escalation, markdown))
    return `${id} is a review of a deliverable: accepting it as complete (完了) is the person's call. Sending it back (--option ${REVIEW_REDO} with --reason) is yours.`;
  return undefined;
}

/** `#12`, `12`, `E12` or `!12`: the id it names, or undefined. */
export function parseEscalationId(text: string): number | undefined {
  const match = /^(?:!|#|e|E|esc=)?(\d{1,9})$/u.exec(text.trim());
  if (match === null) return undefined;
  const id = Number(match[1]);
  return id >= 1 ? id : undefined;
}
