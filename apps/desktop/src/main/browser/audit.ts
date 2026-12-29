/**
 * The log of what Agents did in DevHub's browser: one JSON line per action,
 * both roads, in `<profile>/browser-audit.jsonl` (`docs/browser.md`,
 * "Security").
 *
 * Typed text is never written, only its length: an Agent types passwords and
 * codes, and a log is a file anyone reading over the person's shoulder can
 * open. Reads (a snapshot, a CDP `Runtime.evaluate`) are folded into one line
 * per burst, so a Playwright session's hundreds of calls are a readable log,
 * and so is one failure said again and again.
 * What was done in a page nothing is kept of (`keeps`, `browserContainer.ts`)
 * is a line of this run's only: never in the file, so a private tab leaves no
 * address there. The Agent and the pane read it while DevHub runs.
 * Lines older than `KEEP_DAYS` are dropped when the log is opened. A line that
 * cannot be written stops nothing it is about: it waits in memory and is said
 * to be missing (`storage/appendedFile.ts`).
 */

import type { AgentId } from "../../model/ids.js";
import { DAY_MS } from "../../model/clock.js";
import { existsSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { failureText } from "../../model/failure.js";
import {
	detailOf,
	memberOf,
	number,
	optional,
	record,
	tagged,
	text,
	type ReadBy,
} from "../../model/stateReading.js";
import { handedOut } from "../secrets/handedOut.js";
import type { AppendedFile } from "../storage/appendedFile.js";
import { type FileBehind, isBehind } from "../storage/unwrittenFiles.js";
import { TYPING_METHODS } from "./keys.js";
import type { BrowserCommand } from "./verbs.js";
import { writeFileAtomic } from "../../model/atomicFile.js";

export const KEEP_DAYS = 30;
/** How many of the latest lines are given to who does not say how many. */
const LATEST = 50;
/** Reads closer together than this are one line. */
const FOLD_MS = 2_000;

/** The road an Agent acts in a browser by: a verb, the DevTools protocol, a `browser run`. */
export type AgentRoad = Exclude<AuditEntry["road"], "page" | "ssh">;

/** An Agent and the road it came by: whose an act or an answer is. */
export interface AgentOnRoad {
	readonly agentId: AgentId;
	readonly road: AgentRoad;
}

/** Who a line is of. */
const callers = {
	agent: { agentId: text },
	/** Nobody's Agent: what a terminal ran. */
	terminal: {},
	/** DevHub's own ssh, for the host it was opening. */
	devhub: { host: text },
	/** A line that has who it is of as `agentId`, an Agent's id or words: what it says. */
	said: { agentId: text },
};

/** A line of the log, as it is read back: what `AuditEntry` is declared by. */
const auditEntry = record({
	at: number,
	by: tagged("kind", callers),
	/**
	 * `cli`, `cdp` or `script` (a `browser run`'s own actions): which road it
	 * came by; `page`, what the page the Agent had did by itself (a download
	 * saved, a dialog it opened) and how that was answered. `ssh`: a
	 * password, passphrase or signature DevHub gave an ssh
	 * (`main/secrets/ssh/`), in `credentials-audit.jsonl`.
	 */
	road: memberOf(["cli", "cdp", "script", "page", "ssh"]),
	tab: optional(number),
	url: optional(text),
	/** The verb (`click`), or the CDP method. */
	action: text,
	/** What it acted on: a ref's role and name, a URL, a key. */
	target: optional(text),
	/** How long text typed was; never the text. */
	textLength: optional(number),
	outcome: memberOf(["ok", "refused", "failed", "held"]),
	detail: optional(text),
	/** How many reads, or same failures, this line stands for, when it is a fold. */
	count: optional(number),
});

/** A line of the file. One with no `by` has its `agentId`, and is read by it. */
function entryOf(line: string): AuditEntry {
	const raw = JSON.parse(line) as Record<string, unknown> | null;
	return auditEntry(
		"",
		typeof raw?.["agentId"] === "string" && raw["by"] === undefined
			? { ...raw, by: { kind: "said", agentId: raw["agentId"] } }
			: raw,
	);
}

/** What a line's age is read by. */
const dated = record({ at: number });

export type AuditEntry = Readonly<ReadBy<typeof auditEntry>>;

/** How a use of a secret came out: `ok`, or why not. */
export type SecretOutcome = Exclude<AuditEntry["outcome"], "held">;

/** Who DevHub writes a line of. */
export type AuditCaller = Exclude<AuditEntry["by"], { readonly kind: "said" }>;

/** What came of an act, for its line, and by whose rule the line is kept. */
export interface AuditedAct extends Omit<AuditEntry, "at" | "by"> {
	readonly by: AuditCaller;
	/**
	 * Whether the line outlives this run: as the page it was on does (`keeps`);
	 * that of an act on no page does, and of a secret's use, which is the
	 * person's record of it.
	 */
	readonly kept: boolean;
}

/** The log's latest lines, and what of them could not be read, for whoever asked for it. */
export interface AuditHistory {
	/** Oldest first. */
	readonly entries: readonly AuditEntry[];
	readonly unread?: string;
}

/** The verbs that only read, and a script's one (`page.screenshot`). */
const READS: ReadonlySet<string> = new Set<
	BrowserCommand["verb"] | "screenshot"
>(["snapshot", "status", "tabs-list", "screenshot"]);

/** What an Agent sends that only reads: folded rather than logged each. */
export function isRead(action: string): boolean {
	return (
		READS.has(action) ||
		/^(Runtime\.(evaluate|callFunctionOn|getProperties|releaseObject|releaseObjectGroup)|DOM\.(describeNode|getBoxModel|getContentQuads|getDocument|resolveNode|querySelector|querySelectorAll|getNodeForLocation)|Accessibility\.|Page\.(getFrameTree|getLayoutMetrics|captureScreenshot|getNavigationHistory)|Network\.getResponseBody)/u.test(
			action,
		)
	);
}

/**
 * Whether two entries are one line with a count: the reads of an Agent on one
 * road, whatever they read, and the same failure of the same act on the same
 * page. A refusal is always a line of its own.
 */
function sameLine(one: AuditEntry, other: AuditEntry): boolean {
	if (!isDeepStrictEqual(one.by, other.by) || one.road !== other.road)
		return false;
	if (one.outcome === "ok" && other.outcome === "ok")
		return isRead(one.action) && isRead(other.action);
	return (
		one.outcome === "failed" &&
		other.outcome === "failed" &&
		one.tab === other.tab &&
		one.url === other.url &&
		one.action === other.action &&
		one.target === other.target &&
		one.textLength === other.textLength &&
		one.detail === other.detail
	);
}

/**
 * The text-bearing parameters of a CDP method, reduced to their length. The
 * parameters themselves are never logged; this is the one fact kept of them.
 */
export function typedLength(
	method: string,
	params: Readonly<Record<string, unknown>>,
): number | undefined {
	if (!TYPING_METHODS.has(method)) return undefined;
	return typeof params["text"] === "string" ? params["text"].length : 0;
}

export class AuditLog {
	private readonly file: AppendedFile | undefined;
	private readonly now: () => number;
	private pending:
		| { entry: AuditEntry; count: number; kept: boolean }
		| undefined;
	/** The line being folded, for the last write as DevHub quits; nothing to do once it is written. */
	private readonly unfolded: FileBehind | undefined;
	private flushTimer: ReturnType<typeof setTimeout> | undefined;
	/** The latest lines, newest last, for `browser log` and the pane. */
	private readonly recent: AuditEntry[] = [];

	/** `file` absent keeps the log in memory only (tests). */
	constructor(file: AppendedFile | undefined, now: () => number = Date.now) {
		this.file = file;
		this.now = now;
		this.unfolded =
			file === undefined
				? undefined
				: {
						path: file.path,
						flush: () => this.flush(),
						// What the file lacks is the file's own to try again.
						again: () => undefined,
					};
		if (file !== undefined) this.prune(file.path);
	}

	/**
	 * One action. One that says no more than the last did (`sameLine`) and is
	 * close to it is folded into it.
	 */
	record({ kept, ...entry }: AuditedAct): void {
		const full = handedOut.masked<AuditEntry>({ at: this.now(), ...entry });
		const { pending } = this;
		if (
			pending !== undefined &&
			pending.kept === kept &&
			sameLine(pending.entry, full) &&
			full.at - pending.entry.at <= FOLD_MS
		) {
			pending.count += 1;
			return;
		}
		this.flush();
		if (!sameLine(full, full)) {
			this.write(full, kept);
			return;
		}
		this.pending = { entry: full, count: 1, kept };
		// DevHub may quit before the line is written.
		if (kept && this.unfolded !== undefined) isBehind(this.unfolded);
		this.flushTimer = setTimeout(() => this.flush(), FOLD_MS);
		this.flushTimer.unref?.();
	}

	/** Write the line being folded, now. */
	flush(): void {
		if (this.flushTimer !== undefined) clearTimeout(this.flushTimer);
		this.flushTimer = undefined;
		const pending = this.pending;
		this.pending = undefined;
		if (pending === undefined) return;
		const { entry, count, kept } = pending;
		this.write(
			count === 1
				? entry
				: {
						...entry,
						// The reads of a burst are of several kinds; a failure's are one.
						...(entry.outcome === "ok" ? { action: "reads" } : {}),
						count,
					},
			kept,
		);
	}

	/** The latest lines of one Agent, oldest first. */
	lines(agentId: AgentId, last = LATEST): readonly AuditEntry[] {
		this.flush();
		return this.recent
			.filter(({ by }) => by.kind === "agent" && by.agentId === agentId)
			.slice(-last);
	}

	/**
	 * The latest lines of every Agent, oldest first: the file's when there is
	 * one (earlier runs' too) and those still to be written to it, else this
	 * run's. What cannot be read is left out, and said (`unread`).
	 */
	history(last = LATEST): AuditHistory {
		this.flush();
		if (this.file === undefined || !existsSync(this.file.path))
			return { entries: this.recent.slice(-last) };
		const { path } = this.file;
		let lines: string[];
		try {
			lines = readFileSync(path, "utf8")
				.split("\n")
				.filter((line) => line.length > 0);
		} catch (error: unknown) {
			return {
				entries: this.recent.slice(-last),
				unread: `${path} を読めないため、DevHub が起動してからの分だけです (${failureText(error)})。`,
			};
		}
		const entries: AuditEntry[] = [];
		const whys: string[] = [];
		for (const line of [...lines, ...this.file.waiting].slice(-last))
			try {
				entries.push(entryOf(line));
			} catch (error: unknown) {
				whys.push(detailOf(error));
			}
		return whys.length === 0
			? { entries }
			: {
					entries,
					unread: `${path} の ${String(whys.length)} 行は、読めないため省きました (${whys[0]!})。`,
				};
	}

	private write(entry: AuditEntry, kept: boolean): void {
		this.recent.push(entry);
		if (this.recent.length > 1_000) this.recent.splice(0, 200);
		if (kept) this.file?.append(JSON.stringify(entry));
	}

	/** Drop the lines older than `KEEP_DAYS`. */
	private prune(path: string): void {
		if (!existsSync(path)) return;
		try {
			const cutoff = this.now() - KEEP_DAYS * DAY_MS;
			let undated = 0;
			const kept = readFileSync(path, "utf8")
				.split("\n")
				.filter((line) => {
					if (line.length === 0) return false;
					try {
						// Its age alone: a line this build cannot read whole is
						// said to whoever reads the log, not deleted here.
						return dated("", JSON.parse(line)).at >= cutoff;
					} catch {
						undated += 1;
						return false;
					}
				});
			if (undated > 0)
				console.error(
					`[devhub] ${String(undated)} lines of ${path} did not say when they were written, and were dropped`,
				);
			writeFileAtomic(path, kept.length === 0 ? "" : `${kept.join("\n")}\n`);
		} catch (error: unknown) {
			// Nothing is missing from it: the old lines are there one more
			// run, and dropping them is no reason not to start.
			console.error(
				`[devhub] the lines of ${path} older than ${String(KEEP_DAYS)} days could not be dropped: ${failureText(error)}`,
			);
		}
	}
}
