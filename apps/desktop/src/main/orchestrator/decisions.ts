/**
 * The decision log: the master's decisions, and nothing else
 * (`docs/orchestrator.md`, "The decision log").
 *
 * A record is made when the master answers an escalation (`answer`),
 * corrects a member by talking to it directly (`correction`), or tells the
 * leader something — a request, an instruction about a task from its
 * popover, their words to it (`instruction`). It is made at once, with their words
 * as written, so it is searchable the moment they are said; a
 * `quick_text` step then summarises them into what was decided and its
 * scope (`decisionPrompt`), and the summary replaces the record's text
 * (`summarized`). The words stay on the record and are searched too.
 * Sessions only search it (`decisions search`, `decisions show`); nothing
 * else writes it.
 *
 * Kept as JSON lines (`decisions.jsonl`, beside the task store), read once
 * at start and appended line by line: a summary is the same id written
 * again, and the last line of an id is the record. A record of a kind no
 * longer made (the log before) is ignored.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Where a decision came from. */
export const DECISION_KINDS = ["answer", "correction", "instruction"] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

export interface Decision {
	readonly id: number;
	readonly at: number;
	readonly kind: DecisionKind;
	readonly task?: number;
	readonly escalation?: number;
	/** What was decided and its scope: as summarised, or the words as written until then. */
	readonly text: string;
	/** The master's words, as written. */
	readonly words?: string;
	/** The summary is still to come (`summarized` replaces the text). */
	readonly summarizing?: true;
}

export type NewDecision = Omit<Decision, "id" | "at">;

export interface DecisionQuery {
	/** Every word must appear (case-insensitive), anywhere in the record. */
	readonly words?: readonly string[];
	readonly task?: number;
	/** Records at or after this time. */
	readonly since?: number;
	readonly kind?: DecisionKind;
	/** The newest this many (default 20). */
	readonly limit?: number;
}

export const DECISIONS_FILE = "decisions.jsonl";
/** The most a record's text keeps. */
const TEXT_MAX = 2000;

function isKind(value: unknown): value is DecisionKind {
	return (DECISION_KINDS as readonly unknown[]).includes(value);
}

export class DecisionLog {
	readonly #records: Decision[] = [];
	/** The highest id in the file, those ignored too: ids are never reused. */
	#lastId = 0;

	private constructor(private readonly file: string | undefined) {}

	/** Kept in memory only (tests). */
	static inMemory(): DecisionLog {
		return new DecisionLog(undefined);
	}

	/**
	 * The log in `directory`. A torn line is skipped; a record of a kind no
	 * longer made is ignored (`log` says how many).
	 */
	static at(directory: string, log?: (line: string) => void): DecisionLog {
		const file = join(directory, DECISIONS_FILE);
		const out = new DecisionLog(file);
		let ignored = 0;
		// Records whose summary never came (DevHub quit first): kept as written.
		const unsummarized = new Set<number>();
		if (existsSync(file))
			for (const line of readFileSync(file, "utf8").split("\n")) {
				if (line.trim() === "") continue;
				let record: Partial<Decision>;
				try {
					record = JSON.parse(line) as Partial<Decision>;
				} catch {
					// A torn last line: skipped, the rest kept.
					continue;
				}
				if (typeof record.id === "number")
					out.#lastId = Math.max(out.#lastId, record.id);
				if (
					typeof record.id === "number" &&
					typeof record.at === "number" &&
					typeof record.text === "string" &&
					isKind(record.kind)
				)
					out.#put({
						id: record.id,
						at: record.at,
						kind: record.kind,
						...(typeof record.task === "number" ? { task: record.task } : {}),
						...(typeof record.escalation === "number"
							? { escalation: record.escalation }
							: {}),
						text: record.text,
						...(typeof record.words === "string"
							? { words: record.words }
							: {}),
					});
				else ignored += 1;
				if (record.summarizing === true) unsummarized.add(record.id!);
				else unsummarized.delete(record.id!);
			}
		if (unsummarized.size > 0)
			log?.(
				`[devhub] decision log: ${String(unsummarized.size)} record(s) whose summary never came (DevHub quit first) kept as written: ${[...unsummarized].map((id) => `#${String(id)}`).join(", ")}`,
			);
		if (ignored > 0)
			log?.(
				`[devhub] decision log: ${String(ignored)} record(s) of kinds no longer kept ignored`,
			);
		return out;
	}

	/** A record read, or written again: the last of an id is the record, in its first place. */
	#put(record: Decision): void {
		const at = this.#records.findIndex((one) => one.id === record.id);
		if (at < 0) this.#records.push(record);
		else this.#records[at] = record;
	}

	#write(record: Decision): void {
		this.#put(record);
		if (this.file !== undefined) {
			mkdirSync(dirname(this.file), { recursive: true });
			appendFileSync(this.file, `${JSON.stringify(record)}\n`);
		}
	}

	append(decision: NewDecision, at: number): Decision {
		this.#lastId += 1;
		const words = decision.words?.trim().slice(0, TEXT_MAX);
		const record: Decision = {
			id: this.#lastId,
			at,
			kind: decision.kind,
			...(decision.task === undefined ? {} : { task: decision.task }),
			...(decision.escalation === undefined
				? {}
				: { escalation: decision.escalation }),
			text: decision.text.trim().slice(0, TEXT_MAX),
			...(words === undefined || words === "" ? {} : { words }),
			...(decision.summarizing === true ? { summarizing: true as const } : {}),
		};
		this.#write(record);
		return record;
	}

	/**
	 * Record `id`'s summary come: its text replaced, the words kept, its id
	 * and time unchanged. A record that is not there is an anomaly: thrown.
	 */
	summarized(id: number, text: string): Decision {
		const one = this.show(id);
		if (one === undefined)
			throw new Error(`decision #${String(id)} is not in the log`);
		const { summarizing: _done, ...rest } = one;
		const record: Decision = { ...rest, text: text.trim().slice(0, TEXT_MAX) };
		this.#write(record);
		return record;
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
			if (query.kind !== undefined && one.kind !== query.kind) continue;
			if (words.length > 0) {
				const hay =
					`${one.kind} ${one.task === undefined ? "" : `%${String(one.task)}`} ${one.escalation === undefined ? "" : `!${String(one.escalation)}`} ${one.text} ${one.words ?? ""}`.toLowerCase();
				if (!words.every((word) => hay.includes(word))) continue;
			}
			out.push(one);
			if (out.length >= limit) break;
		}
		return out;
	}
}

/** One record on a line, as `decisions search` prints it. */
export function decisionLine(
	one: Decision,
	when: (at: number) => string,
): string {
	const refs = [
		one.task === undefined ? undefined : `%${String(one.task)}`,
		one.escalation === undefined ? undefined : `!${String(one.escalation)}`,
	].filter((ref) => ref !== undefined);
	const first = one.text.replace(/\s*\n\s*/gu, " / ");
	return `#${String(one.id)} ${when(one.at)} [${one.kind}]${refs.length === 0 ? "" : ` ${refs.join(" ")}`}${one.summarizing === true ? " (要約中)" : ""} ${first.length > 200 ? `${first.slice(0, 199)}…` : first}`;
}

/** What the master's words were in reply to, for their summary. */
export interface DecisionSource {
	readonly kind: DecisionKind;
	/** The master's words, as written. */
	readonly words: string;
	/** What they answered or spoke to: an escalation's title and question, an agent and its task. */
	readonly context: string;
}

/** The `quick_text` question a decision is summarised with. */
export function decisionPrompt(source: DecisionSource): string {
	return [
		"You summarise. Do not run tools. Reply in the language of the master's words, two lines exactly:",
		"決定: <what the master decided, one sentence>",
		"範囲: <what it applies to: this task only, this kind of case, or all work>",
		`Context (${source.kind}): ${source.context}`,
		"The master's words:",
		source.words,
	].join("\n");
}
