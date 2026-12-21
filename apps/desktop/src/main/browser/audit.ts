/**
 * The log of what Agents did in DevHub's browser: one JSON line per action,
 * both roads, in `<profile>/browser-audit.jsonl` (`docs/browser.md`,
 * "Security").
 *
 * Typed text is never written, only its length: an Agent types passwords and
 * codes, and a log is a file anyone reading over the person's shoulder can
 * open. Reads (a snapshot, a CDP `Runtime.evaluate`) are folded into one line
 * per burst, so a Playwright session's hundreds of calls are a readable log.
 * Lines older than `KEEP_DAYS` are dropped when the log is opened.
 */

import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export const KEEP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Reads closer together than this are one line. */
const FOLD_MS = 2_000;

export interface AuditEntry {
	readonly at: number;
	readonly agentId: string;
	/**
	 * `cli`, `cdp` or `script` (a `browser run`'s own actions): which road it
	 * came by; `page`, what the page the Agent had did by itself (a download
	 * saved, a dialog it opened) and how that was answered. `ssh`: a
	 * password, passphrase or signature DevHub gave an ssh
	 * (`main/secrets/ssh/`), in `credentials-audit.jsonl`.
	 */
	readonly road: "cli" | "cdp" | "script" | "page" | "ssh";
	readonly tab?: number;
	readonly url?: string;
	/** The verb (`click`), or the CDP method. */
	readonly action: string;
	/** What it acted on: a ref's role and name, a URL, a key. */
	readonly target?: string;
	/** How long text typed was; never the text. */
	readonly textLength?: number;
	readonly outcome: "ok" | "refused" | "failed" | "held";
	readonly detail?: string;
	/** How many reads this line stands for, when it is a fold. */
	readonly count?: number;
}

/** What an Agent sends that only reads: folded rather than logged each. */
export function isRead(action: string): boolean {
	return (
		action === "snapshot" ||
		action === "read" ||
		action === "status" ||
		action === "tabs" ||
		action === "screenshot" ||
		/^(Runtime\.(evaluate|callFunctionOn|getProperties|releaseObject|releaseObjectGroup)|DOM\.(describeNode|getBoxModel|getContentQuads|getDocument|resolveNode|querySelector|querySelectorAll|getNodeForLocation)|Accessibility\.|Page\.(getFrameTree|getLayoutMetrics|captureScreenshot|getNavigationHistory)|Network\.getResponseBody)/u.test(
			action,
		)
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
	if (method === "Input.insertText" || method === "Input.imeSetComposition") {
		return typeof params["text"] === "string" ? params["text"].length : 0;
	}
	if (method === "Input.dispatchKeyEvent") {
		return typeof params["text"] === "string" ? params["text"].length : 0;
	}
	return undefined;
}

export class AuditLog {
	private readonly path: string | undefined;
	private readonly now: () => number;
	private pending: { entry: AuditEntry; count: number } | undefined;
	private flushTimer: ReturnType<typeof setTimeout> | undefined;
	/** The latest lines, newest last, for `browser log` and the pane. */
	private readonly recent: AuditEntry[] = [];

	/** `path` absent keeps the log in memory only (tests, and a profile with no directory). */
	constructor(path: string | undefined, now: () => number = Date.now) {
		this.path = path;
		this.now = now;
		if (path !== undefined) this.prune(path);
	}

	/** One action. A read close to the last read of the same Agent and road is folded into it. */
	record(entry: Omit<AuditEntry, "at">): void {
		const full: AuditEntry = { at: this.now(), ...entry };
		if (isRead(full.action) && full.outcome === "ok") {
			const pending = this.pending;
			if (
				pending !== undefined &&
				pending.entry.agentId === full.agentId &&
				pending.entry.road === full.road &&
				full.at - pending.entry.at <= FOLD_MS
			) {
				pending.count += 1;
				return;
			}
			this.flush();
			this.pending = { entry: full, count: 1 };
			this.flushTimer = setTimeout(() => this.flush(), FOLD_MS);
			this.flushTimer.unref?.();
			return;
		}
		this.flush();
		this.write(full);
	}

	/** Write the read being folded, now. */
	flush(): void {
		if (this.flushTimer !== undefined) clearTimeout(this.flushTimer);
		this.flushTimer = undefined;
		const pending = this.pending;
		this.pending = undefined;
		if (pending === undefined) return;
		this.write(
			pending.count === 1
				? pending.entry
				: { ...pending.entry, action: "reads", count: pending.count },
		);
	}

	/** The latest lines of one Agent, oldest first. */
	lines(agentId: string, last = 50): readonly AuditEntry[] {
		this.flush();
		return this.recent.filter((one) => one.agentId === agentId).slice(-last);
	}

	/**
	 * The latest lines of every Agent, oldest first: the file's when there is
	 * one (earlier runs' too), else this run's.
	 */
	history(last = 50): readonly AuditEntry[] {
		this.flush();
		if (this.path === undefined || !existsSync(this.path))
			return this.recent.slice(-last);
		try {
			return readFileSync(this.path, "utf8")
				.split("\n")
				.filter((line) => line.length > 0)
				.slice(-last)
				.flatMap((line) => {
					try {
						return [JSON.parse(line) as AuditEntry];
					} catch {
						return [];
					}
				});
		} catch {
			return this.recent.slice(-last);
		}
	}

	private write(entry: AuditEntry): void {
		this.recent.push(entry);
		if (this.recent.length > 1_000) this.recent.splice(0, 200);
		if (this.path === undefined) return;
		try {
			mkdirSync(dirname(this.path), { recursive: true });
			appendFileSync(this.path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
		} catch {
			// A log that cannot be written must not stop the person's
			// browser; the lines stay in memory for `browser log`.
		}
	}

	/** Drop the lines older than `KEEP_DAYS`. */
	private prune(path: string): void {
		if (!existsSync(path)) return;
		try {
			const cutoff = this.now() - KEEP_DAYS * DAY_MS;
			const kept = readFileSync(path, "utf8")
				.split("\n")
				.filter((line) => {
					if (line.length === 0) return false;
					try {
						const at = (JSON.parse(line) as { at?: unknown }).at;
						return typeof at === "number" && at >= cutoff;
					} catch {
						return false;
					}
				});
			writeFileSync(path, kept.length === 0 ? "" : `${kept.join("\n")}\n`, {
				mode: 0o600,
			});
		} catch {
			// As above: the log is never a reason the browser does not start.
		}
	}
}
