/**
 * DevHub's `quick_text` steps: one short natural-language question to the
 * `quick_text` purpose's profile. Its uses: picking which of many open
 * escalations a person's worded answer touches (`relatedPrompt`), the
 * workflow state a task is in, and the wait audit's judgment of a member's
 * long turn (`waitPrompt`, `waitWatch.ts`), and the reading of a report
 * DevHub raised by itself before the person is alerted
 * (`model/troubleReading.ts`, `OrchestratorService.#readThenAlert`), and
 * the duplicate check of an agent's report before it is filed
 * (`model/troubleSame.ts`, `OrchestratorService.raiseTrouble`). The
 * first two are optimisations, skipped without a usable profile; the audit
 * makes no check without one, and a check that fails is a trouble; a
 * reading that fails is logged and the report alerted as raised (never a
 * report of its own); a duplicate check that gives no verdict files the
 * report unchecked and is a trouble of its own, one per cause.
 *
 * Each question is a GUI session of its own, run as every Agent is — the
 * same adapters, host, accounting and visibility (`docs/orchestrator.md`,
 * "quick_text steps"): DevHub starts a fresh session on the profile with the
 * question as its first message (`QuickSessionPorts.start`), reads the
 * answer off its conversation once that turn is over (`quickReplyOf`), and
 * closes it. A fresh session per question: no question carries an earlier
 * one's context, and a bare profile (`[[agent_profiles]] bare`) makes the
 * session's own prompt one line, so there is nothing worth keeping warm.
 */

import type { Transcript } from "../../model/conversation.js";
import { turnWordsAfter } from "../../model/turns.js";
import type { OtherEscalation } from "./events.js";

/** The longest a `quick_text` step may take, its session's start included. */
export const QUICK_ASK_TIMEOUT_MS = 60_000;

/** How often a question's conversation is read for its answer. */
export const QUICK_READ_EVERY_MS = 500;

/** How DevHub runs one question's session. */
export interface QuickSessionPorts {
	/**
	 * Start a fresh GUI session on the `quick_text` purpose's first usable
	 * profile (no fallback), `prompt` queued as its first message: its agent
	 * id. Undefined: no usable profile — the step is skipped.
	 */
	readonly start: (prompt: string) => Promise<string | undefined>;
	/** Its conversation as it stands. */
	readonly transcript: (
		agentId: string,
	) => Promise<Pick<Transcript, "entries" | "dropped" | "state">>;
	/** Close it: its row goes, its session stays. Reports its own failure. */
	readonly close: (agentId: string) => void;
	/** Waits `ms` (a test's clock). Absent: a timer. */
	readonly sleep?: (ms: number) => Promise<void>;
	/** Now, in ms (a test's clock). Absent: `Date.now`. */
	readonly now?: () => number;
}

/** What a question's conversation says so far. */
export type QuickReply =
	| { readonly kind: "waiting" }
	| { readonly kind: "answered"; readonly text: string }
	| { readonly kind: "failed"; readonly why: string };

/**
 * The answer, from the session's conversation: its one message's turn, over
 * and completed — its final text (trimmed; "" when it said nothing). A
 * conversation that broke, a message dropped or a turn that did not
 * complete is a failure, in the conversation's own words.
 */
export function quickReplyOf(
	transcript: Pick<Transcript, "entries" | "dropped" | "state">,
): QuickReply {
	if (transcript.state.phase === "broken") {
		const { code, detail } = transcript.state.failure;
		return { kind: "failed", why: `its session broke (${code}): ${detail}` };
	}
	const dropped = transcript.dropped[0];
	if (dropped !== undefined)
		return {
			kind: "failed",
			why: `its CLI dropped the question (${dropped.reason})`,
		};
	const asked = transcript.entries.findIndex(
		(entry) => entry.kind === "user" && entry.parent === null,
	);
	if (asked < 0) return { kind: "waiting" };
	const turn = turnWordsAfter(transcript.entries, asked);
	if (!turn.over) return { kind: "waiting" };
	if (turn.outcome !== "completed")
		return {
			kind: "failed",
			why: `its turn ended ${turn.outcome ?? "without an outcome"}`,
		};
	return { kind: "answered", text: (turn.text ?? "").trim() };
}

/**
 * Ask `prompt` in a session of its own: its answer; undefined when there is
 * no usable `quick_text` profile. Rejects — with the reason — when the
 * session could not start, failed, or did not answer within
 * `QUICK_ASK_TIMEOUT_MS`. The session is closed either way.
 */
export async function quickAsk(
	ports: QuickSessionPorts,
	prompt: string,
): Promise<string | undefined> {
	const now = ports.now ?? Date.now;
	const sleep =
		ports.sleep ??
		((ms: number) =>
			new Promise<void>((resolve) => {
				setTimeout(resolve, ms);
			}));
	const deadline = now() + QUICK_ASK_TIMEOUT_MS;
	const agentId = await ports.start(prompt);
	if (agentId === undefined) return undefined;
	try {
		for (;;) {
			const reply = quickReplyOf(await ports.transcript(agentId));
			if (reply.kind === "answered") return reply.text;
			if (reply.kind === "failed")
				throw new Error(
					`the quick_text session ${agentId} failed: ${reply.why}`,
				);
			if (now() >= deadline)
				throw new Error(
					`the quick_text session ${agentId} did not answer within ${String(QUICK_ASK_TIMEOUT_MS / 1000)} s`,
				);
			await sleep(QUICK_READ_EVERY_MS);
		}
	} finally {
		ports.close(agentId);
	}
}

/** The question an answer's related escalations are picked with. */
export function relatedPrompt(
	answer: {
		readonly id: number;
		readonly title: string;
		readonly text: string;
	},
	candidates: readonly OtherEscalation[],
): string {
	return [
		"You classify. Do not run tools. Reply with escalation ids only, comma-separated, or NONE.",
		`A person answered escalation !${String(answer.id)} 「${answer.title}」 with:`,
		answer.text,
		"Which of these other open escalations might this answer settle or change?",
		...candidates.map(
			(one) => `!${String(one.id)}: %${String(one.taskId)} 「${one.title}」`,
		),
	].join("\n");
}

/**
 * The ids of `candidates` a reply names; undefined when it names none and
 * does not say NONE (it did not answer the question: every one goes).
 */
export function relatedIds(
	reply: string,
	candidates: readonly OtherEscalation[],
): readonly number[] | undefined {
	const known = new Set(candidates.map((one) => one.id));
	const ids = [...reply.matchAll(/\d+/gu)]
		.map((match) => Number(match[0]))
		.filter((id) => known.has(id));
	if (ids.length > 0) return [...new Set(ids)];
	return /\bNONE\b/u.test(reply) ? [] : undefined;
}
