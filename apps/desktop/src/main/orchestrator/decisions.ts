/**
 * The orchestrator's decision log: what was decided, and why, kept where
 * any session can search it (`docs/orchestrator.md`, "The decision log").
 *
 * A forked delivery reads its decisions from the router's transcript; a
 * scratch delivery (`[orchestrator] delivery = "scratch"`) has no
 * transcript, and this is its memory instead. DevHub appends to it itself —
 * the person's words and requests, escalation questions and answers, plan
 * changes with their reasons, `task done` notes, each delivery's summary —
 * and a session may add one (`decisions add`). Searched with `decisions
 * search <words> [--task T] [--since …] [--kind …]`.
 *
 * Kept as JSON lines (`decisions.jsonl`, beside the task store): DevHub
 * ships no SQLite, the log grows by a few hundred lines a day, and a scan of
 * it in memory is instant. Read once at start; appended line by line.
 */

import type { SessionContext } from "./sessionContext.js";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface Decision {
	readonly id: number;
	readonly at: number;
	/**
	 * What kind of record: `person.words`, `person.request`,
	 * `escalation.question`, `escalation.answer`, `plan.order`,
	 * `plan.deadline`, `plan.gate`, `task.done`, `delivery.summary`,
	 * `decision` (added by a session).
	 */
	readonly kind: string;
	readonly task?: number;
	readonly escalation?: number;
	readonly text: string;
	/** The handler (a fork or scratch session's agent id) that made it. */
	readonly by?: string;
	/** What it changed, and how each is undone (`decisions revert`). */
	readonly effects?: readonly DecisionEffect[];
	/** The decision a correction (`review.ng`, `review.revert`) is about. */
	readonly of?: number;
	/**
	 * The session that made it: its role and subject (`sessionContext.ts`,
	 * read with `contextWords`), and whether it also acted on another subject
	 * than its own (`also`).
	 */
	readonly context?: SessionContext;
	readonly also?: true;
}

/**
 * One change a handler's command made, as `decisions revert` undoes it:
 * the run queue's order before, a deadline before, a gate made (removed),
 * an agent started (stopped), an escalation raised (withdrawn); else what
 * cannot be undone, said.
 */
export type DecisionEffect =
	| { readonly kind: "order"; readonly before: readonly number[] }
	| {
			readonly kind: "deadline";
			readonly task: number;
			readonly before?: number;
	  }
	| { readonly kind: "gate"; readonly gate: number }
	| { readonly kind: "agent"; readonly agent: string }
	| { readonly kind: "escalation"; readonly escalation: number }
	| { readonly kind: "irreversible"; readonly what: string };

export type NewDecision = Omit<Decision, "id" | "at">;

export interface DecisionQuery {
	/** Every word must appear (case-insensitive), anywhere in the record. */
	readonly words?: readonly string[];
	readonly task?: number;
	/** Records at or after this time. */
	readonly since?: number;
	/** A kind, or a family (`escalation.*`). */
	readonly kind?: string;
	/** The newest this many (default 20). */
	readonly limit?: number;
}

export const DECISIONS_FILE = "decisions.jsonl";
/** The most a record's text keeps. */
const TEXT_MAX = 4000;

export class DecisionLog {
	readonly #records: Decision[] = [];

	private constructor(private readonly file: string | undefined) {}

	/** Kept in memory only (tests). */
	static inMemory(): DecisionLog {
		return new DecisionLog(undefined);
	}

	/** The log in `directory`, read as it is; a line that does not parse is skipped. */
	static at(directory: string): DecisionLog {
		const file = join(directory, DECISIONS_FILE);
		const log = new DecisionLog(file);
		if (existsSync(file))
			for (const line of readFileSync(file, "utf8").split("\n")) {
				if (line.trim() === "") continue;
				try {
					const record = JSON.parse(line) as Decision;
					if (typeof record.id === "number" && typeof record.text === "string")
						log.#records.push(record);
				} catch {
					// A torn last line: skipped, the rest kept.
				}
			}
		return log;
	}

	append(decision: NewDecision, at: number): Decision {
		const text = decision.text.trim().slice(0, TEXT_MAX);
		const record: Decision = {
			id: (this.#records.at(-1)?.id ?? 0) + 1,
			at,
			kind: decision.kind,
			...(decision.task === undefined ? {} : { task: decision.task }),
			...(decision.escalation === undefined
				? {}
				: { escalation: decision.escalation }),
			text,
			...(decision.by === undefined ? {} : { by: decision.by }),
			...(decision.effects === undefined || decision.effects.length === 0
				? {}
				: { effects: decision.effects }),
			...(decision.of === undefined ? {} : { of: decision.of }),
			...(decision.context === undefined ? {} : { context: decision.context }),
			...(decision.also === true ? { also: true as const } : {}),
		};
		this.#records.push(record);
		if (this.file !== undefined) {
			mkdirSync(dirname(this.file), { recursive: true });
			appendFileSync(this.file, `${JSON.stringify(record)}\n`);
		}
		return record;
	}

	/** What a handler (`by`) recorded at or after `since`, oldest first. */
	byHandler(by: string, since = 0): readonly Decision[] {
		return this.#records.filter((one) => one.by === by && one.at >= since);
	}

	/** Whether a record was reverted already (`review.revert` of it). */
	reverted(id: number): boolean {
		return this.#records.some(
			(one) => one.kind === "review.revert" && one.of === id,
		);
	}

	show(id: number): Decision | undefined {
		return this.#records.find((one) => one.id === id);
	}

	/** The newest matches first. */
	search(query: DecisionQuery = {}): readonly Decision[] {
		const words = (query.words ?? [])
			.map((one) => one.toLowerCase())
			.filter((one) => one.length > 0);
		const out: Decision[] = [];
		const limit = query.limit ?? 20;
		for (let at = this.#records.length - 1; at >= 0; at--) {
			const one = this.#records[at]!;
			if (query.task !== undefined && one.task !== query.task) continue;
			if (query.since !== undefined && one.at < query.since) continue;
			if (query.kind !== undefined && !kindMatches(query.kind, one.kind))
				continue;
			if (words.length > 0) {
				const hay =
					`${one.kind} ${one.task === undefined ? "" : `task=${String(one.task)}`} ${one.escalation === undefined ? "" : `esc=${String(one.escalation)}`} ${one.text}`.toLowerCase();
				if (!words.every((word) => hay.includes(word))) continue;
			}
			out.push(one);
			if (out.length >= limit) break;
		}
		return out;
	}
}

/** `escalation.*` matches `escalation.answer`; anything else, itself. */
export function kindMatches(pattern: string, kind: string): boolean {
	return pattern.endsWith(".*")
		? kind.startsWith(pattern.slice(0, -1))
		: pattern === kind;
}

/** One record on a line, as `decisions search` prints it. */
export function decisionLine(
	one: Decision,
	when: (at: number) => string,
): string {
	const refs = [
		one.task === undefined ? undefined : `task=${String(one.task)}`,
		one.escalation === undefined ? undefined : `esc=${String(one.escalation)}`,
	].filter((ref) => ref !== undefined);
	const first = one.text.split("\n")[0] ?? "";
	return `#${String(one.id)} ${when(one.at)} [${one.kind}]${refs.length === 0 ? "" : ` ${refs.join(" ")}`} ${first.length > 160 ? `${first.slice(0, 159)}…` : first}`;
}
