/**
 * Keeps every request to a model that was used (`usageStore.ts`), and answers
 * reports from it (`model/tokenReport.ts`).
 *
 * **Two sayings of a request.** An Agent's own CLI is heard as it answers
 * (`heard`), on any machine: its request is counted at once. The transcripts
 * are read too, and complete it: a CLI run outside DevHub is in them alone, and
 * so is what a subagent's answer came to in the end, which the live output of
 * its CLI may give as of when it began.
 *
 * Main keeps no timer for the transcripts: a reading is asked for — by the
 * Token Manager while it is visible, by `devhub --tell usage --by …`, by a sum
 * of the API's spend — and one reading at a time is made, a second ask waiting
 * on the one under way. A reading lists each CLI folder's transcripts and
 * reads each file only from where it was last read, at most `CHUNK_BYTES` of
 * it, so a first reading of months of transcripts catches up over a few
 * readings rather than holding one up (the source says it is `catchingUp`).
 *
 * **SSH hosts are read less often**: through the host's `Runtime`, at most
 * every `REMOTE_EVERY_MS`; this Mac's folders at every reading.
 *
 * **Who ran a session** is kept with it: what DevHub saw an Agent run, so a
 * session's tokens stay the Agent's after it is closed and after a restart.
 */

import type { SessionId } from "../../model/ids.js";
import {
	claudeSubagentLabel,
	claudeSubagentMeta,
	claudeTranscriptOf,
} from "../agent/conversation/claude/sessionFiles.js";
import { rolloutThread } from "../agent/conversation/codex/sessionFiles.js";
import type { ReadExtraUsage } from "../../model/usageClis.js";
import { failureText } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import type { LiveRequest, UsageRecord } from "../../model/tokenRequest.js";
import {
	apiBilledCost,
	type SpendUnread,
	apiBilledTotals,
	type BilledCost,
	buildTokenReport,
	startOfMonthUtc,
	resolveRange,
	type PlanWindows,
	type SessionOwner,
	type TokenTask,
	type TokenWorkspace,
} from "../../model/tokenReport.js";
import {
	claudeUsage,
	codexUsage,
	wholeLines,
	type TokenCli,
	type TranscriptState,
} from "../../model/tokenTranscripts.js";
import type {
	ApiCreditWire,
	TokenQueryWire,
	TokenReportWire,
	TokenSourceWire,
} from "../../ipc/tokenUsage.js";
import {
	READ_BUDGET_BYTES,
	type ListedFile,
	type ReadRequest,
	type TranscriptMachine,
	type TranscriptRoot,
} from "./transcriptMachine.js";
import { type MachineId, isThisMachine } from "../../model/machineId.js";
import type { FileBehind } from "../storage/unwrittenFiles.js";
import {
	couldNotWrite,
	isBehind,
	isWritten,
} from "../storage/unwrittenFiles.js";
import type { Billed } from "./importEarlier.js";
import type { UsageStore } from "./usageStore.js";

/** How much of one file one reading reads. */
export const CHUNK_BYTES = 4 * 1024 * 1024;
/** How much one reading reads of one source, at most. */
const SOURCE_BUDGET_BYTES = {
	local: 96 * 1024 * 1024,
	remote: 16 * 1024 * 1024,
};
/** An SSH host's folders are read again no sooner than this. */
export const REMOTE_EVERY_MS = 60_000;
/** How long after its last line a transcript is looked at still: 35 days. */
export const TRANSCRIPTS_BACK_MS = 35 * 24 * 60 * 60 * 1000;

export interface TokenSource {
	readonly root: TranscriptRoot;
	readonly machine: TranscriptMachine;
}

/** A CLI of this machine whose folder could not be told, so that nothing of it is read. */
export interface LostSource {
	readonly cli: TokenCli;
	readonly lost: string;
}

/** What a report needs of the app besides the requests. */
export interface TokenReportContext {
	readonly tasks: readonly TokenTask[];
	readonly workspaces: readonly TokenWorkspace[];
	readonly windows: PlanWindows;
	/** Who ran a session DevHub has no owner of its own for (tasks, session metadata). */
	readonly ownerOf?: (
		machine: MachineId,
		cli: string,
		session: SessionId,
	) => SessionOwner | undefined;
	/** This month on the API, where it is used: the report carries `api`. */
	readonly api?: {
		/** The month's credit as last read (`apiSpend.ts`). */
		readonly credit: ApiCreditWire;
	};
	/** Claude's extra usage this month, as its usage endpoint last said. */
	readonly extraUsage?: ReadExtraUsage;
}

export interface TokenUsageDeps {
	/** Every folder to read, now. */
	sources(): Promise<readonly (TokenSource | LostSource)[]>;
	readonly store: UsageStore;
	/** Where the store is, as the person is told of one that cannot be written. */
	readonly path: string;
	/** Take in what an earlier DevHub kept, before the first reading. */
	earlier(store: UsageStore): Promise<void>;
	/** Which requests of a transcript the API key paid for. */
	readonly billed: Billed;
	now(): number;
}

/** What an Agent's CLI was heard to use. */
export interface HeardUse {
	readonly cli: TokenCli;
	readonly owner: SessionOwner;
	readonly request: LiveRequest;
	/** The API key paid for it. */
	readonly api: boolean;
}

/** A transcript's path, as what it is a transcript of. */
export interface TranscriptOf {
	readonly session: SessionId;
	readonly subagent?: string;
}

/** What `path`, under `cli`'s root, is the transcript of; undefined: not one. */
export function transcriptOfFile(
	cli: TokenCli,
	root: string,
	path: string,
): TranscriptOf | undefined {
	if (cli === "claude") return claudeTranscriptOf(root, path);
	const session = rolloutThread(path);
	return session === undefined ? undefined : { session };
}

/** One folder of one CLI on one machine. */
export const sourceKey = (root: TranscriptRoot) =>
	`${root.machine}\u0000${root.cli}\u0000${root.root}`;
/** Why what Claude used on the machine of `sources` is not all read. */
function unreadOf(
	sources: readonly (LostSource | TokenSourceWire)[],
): SpendUnread | undefined {
	let reading = false;
	for (const source of sources) {
		if (source.cli !== "claude") continue;
		const why = "lost" in source ? source.lost : source.problem;
		if (why !== undefined) return { kind: "failed", why };
		if (!("lost" in source) && source.catchingUp === true) reading = true;
	}
	return reading ? { kind: "reading" } : undefined;
}

export class TokenUsageService implements FileBehind {
	readonly #status = new Map<string, TokenSourceWire>();
	readonly #remoteAt = new Map<string, number>();
	/** Subagent meta files already looked at, so a missing one is not asked again. */
	readonly #labelsAsked = new Set<string>();
	#earlier: Promise<void> | undefined;
	#reading: Promise<void> | undefined;
	/** Heard, and not in the store yet. */
	#waiting: HeardUse[] = [];
	/** When the first of those could not be written. */
	#since = "";
	/** Why this machine's Claude transcripts are not all read; the first reading is one to come. */
	#unread: SpendUnread | undefined = { kind: "reading" };

	constructor(private readonly deps: TokenUsageDeps) {}

	get path(): string {
		return this.deps.path;
	}

	/** Every request kept, the oldest first. */
	records(): readonly UsageRecord[] {
		return [...this.deps.store.requests(0, Number.MAX_SAFE_INTEGER)];
	}

	/**
	 * Requests an Agent's CLI just answered: kept at once. What cannot be
	 * written waits in memory and is tried again (`unwrittenFiles.ts`).
	 */
	heard(uses: readonly HeardUse[]): void {
		if (uses.length === 0) return;
		const behind = this.#waiting.length > 0;
		this.#waiting.push(...uses);
		if (behind) return;
		this.#since = new Date().toLocaleString();
		isBehind(this);
		this.again();
	}

	flush(): void {
		if (this.#waiting.length === 0) return;
		try {
			this.deps.store.heard(
				this.#waiting.map(({ cli, owner, request, api }) => ({
					machine: owner.machine,
					cli,
					session: request.session,
					owner,
					request,
					api,
				})),
			);
		} catch (error: unknown) {
			couldNotWrite(this, error, `${this.#since} 以後に使用したトークン`);
			throw error;
		}
		this.#waiting = [];
		isWritten(this, true);
	}

	again(): void {
		try {
			this.flush();
		} catch {
			// Told as every file's is (`couldNotWrite`).
		}
	}

	/** What DevHub sees each Agent run now: kept as the session's owner. */
	observe(
		running: readonly {
			readonly cli: TokenCli;
			readonly session: SessionId;
			readonly owner: SessionOwner;
		}[],
	): void {
		this.deps.store.owned(
			running.map(({ cli, session, owner }) => ({
				machine: owner.machine,
				cli,
				session,
				owner,
			})),
		);
	}

	ownerOf(
		machine: MachineId,
		cli: string,
		session: SessionId,
	): SessionOwner | undefined {
		return this.deps.store.ownerOf(machine, cli, session);
	}

	/**
	 * What DevHub's API key paid for between `from` and `to`, at list price
	 * (`tokenPrices.ts`): DevHub's own use, nothing else.
	 *
	 * Summed from what is kept so far, at once; who asks has the transcripts
	 * read on (`refresh`, `apiSpend.ts`). A sum that is not whole says so
	 * (`unread`): this machine's first reading is not over, one failed, or the
	 * store could not be read.
	 */
	apiBilledCost(
		from: number,
		to: number,
	): BilledCost & { readonly unread?: SpendUnread } {
		try {
			return {
				...apiBilledCost([
					...this.deps.store.requests(from, to, "api"),
					// Not written yet, and spent all the same.
					...this.#waiting.flatMap(({ api, request }) =>
						api && request.at >= from && request.at <= to ? [request] : [],
					),
				]),
				...(this.#unread === undefined ? {} : { unread: this.#unread }),
			};
		} catch (error: unknown) {
			return {
				cost: 0,
				countedCost: 0,
				unpricedModels: [],
				unread: { kind: "failed", why: failureText(error) },
			};
		}
	}

	/** Over once the spend's transcripts have been read to their end, or could not be. */
	async spendRead(): Promise<void> {
		if (this.#unread === undefined) return;
		do await this.refresh();
		while (this.#unread?.kind === "reading");
	}

	/** One reading: this Mac's folders, and the hosts' when they are due. */
	refresh(options: { readonly remote?: "due" | "now" } = {}): Promise<void> {
		if (this.#reading) return this.#reading;
		const reading = this.#read(options.remote ?? "due").finally(() => {
			this.#reading = undefined;
		});
		this.#reading = reading;
		return reading;
	}

	async #read(remote: "due" | "now"): Promise<void> {
		this.#earlier ??= this.deps.earlier(this.deps.store);
		await this.#earlier;
		const now = this.deps.now();
		const named = await this.deps.sources();
		const sources = named.filter((one) => "root" in one);
		await Promise.all(
			sources.map(async (source) => {
				const key = sourceKey(source.root);
				const local = isThisMachine(source.root.machine);
				if (!local && remote === "due") {
					const last = this.#remoteAt.get(key);
					if (last !== undefined && now - last < REMOTE_EVERY_MS) return;
				}
				if (!local) this.#remoteAt.set(key, now);
				try {
					const catchingUp = await this.#readSource(source);
					this.#status.set(key, {
						...source.root,
						files: this.#filesOf(source.root),
						readAt: now,
						...(catchingUp ? { catchingUp: true } : {}),
					});
				} catch (error: unknown) {
					// Said with the source; the next reading tries again.
					this.#status.set(key, {
						...source.root,
						files: this.#filesOf(source.root),
						...(this.#status.get(key)?.readAt === undefined
							? {}
							: { readAt: this.#status.get(key)!.readAt! }),
						problem: failureText(error),
					});
				}
			}),
		);
		// Sources no longer asked about are not said.
		const asked = new Set(sources.map((source) => sourceKey(source.root)));
		for (const key of this.#status.keys())
			if (!asked.has(key)) this.#status.delete(key);
		this.#unread = unreadOf([
			...named.filter((one) => "lost" in one),
			...[...this.#status.values()].filter(({ machine }) =>
				isThisMachine(machine),
			),
		]);
		this.deps.store.forgetFiles(now - TRANSCRIPTS_BACK_MS);
	}

	#filesOf({ machine, cli, root }: TranscriptRoot): number {
		return this.deps.store.filesUnder(machine, cli, root);
	}

	/** Whether some of its files are left to read. */
	async #readSource(source: TokenSource): Promise<boolean> {
		const { root } = source;
		const days = Math.ceil(TRANSCRIPTS_BACK_MS / (24 * 60 * 60 * 1000)) + 1;
		const listed = await source.machine.list(root, days);
		const there = new Set(listed.map((one) => one.path));
		const { store } = this.deps;
		const wanted: {
			file: ListedFile;
			of: TranscriptOf;
			start: number;
			state: TranscriptState;
		}[] = [];
		for (const file of listed) {
			const of = transcriptOfFile(root.cli, root.root, file.path);
			if (of === undefined) continue;
			const known = store.file(root.machine, file.path);
			// One shorter than it was read was rewritten: read from its start.
			const from =
				known === undefined || file.size < known.readTo ? undefined : known;
			const start = from?.readTo ?? 0;
			if (start >= file.size) continue;
			wanted.push({ file, of, start, state: from?.state ?? {} });
		}
		// The most recently written first: what is going on now is shown first.
		wanted.sort((a, b) => b.file.mtimeMs - a.file.mtimeMs);
		const budget = isThisMachine(root.machine)
			? SOURCE_BUDGET_BYTES.local
			: SOURCE_BUDGET_BYTES.remote;
		let spent = 0;
		let left = false;
		const batches: (typeof wanted)[] = [[]];
		for (const one of wanted) {
			const length = Math.min(CHUNK_BYTES, one.file.size - one.start);
			if (spent + length > budget) {
				left = true;
				break;
			}
			if (one.start + length < one.file.size) left = true;
			spent += length;
			const batch = batches[batches.length - 1]!;
			const size = batch.reduce(
				(sum, b) => sum + Math.min(CHUNK_BYTES, b.file.size - b.start),
				0,
			);
			if (size + length > READ_BUDGET_BYTES) batches.push([one]);
			else batch.push(one);
		}
		let unreadable: string | undefined;
		for (const batch of batches) {
			if (batch.length === 0) continue;
			const requests: ReadRequest[] = batch.map((one) => ({
				path: one.file.path,
				offset: one.start,
				length: Math.min(CHUNK_BYTES, one.file.size - one.start),
			}));
			const labels = new Map<string, string>();
			for (const one of batch) {
				if (one.of.subagent === undefined) continue;
				const meta = claudeSubagentMeta(one.file.path);
				const { machine, cli } = root;
				const { session, subagent } = one.of;
				if (
					store.labelled({ machine, cli, session }, subagent) ||
					!there.has(meta) ||
					this.#labelsAsked.has(meta)
				)
					continue;
				this.#labelsAsked.add(meta);
				labels.set(one.file.path, meta);
				requests.push({ path: meta, offset: 0, length: 16 * 1024 });
			}
			const reads = await source.machine.read(requests);
			for (const one of batch) {
				const data = reads.get(one.file.path);
				// Listed, with more to read, and it gave nothing.
				if (data === undefined || data.length === 0) {
					unreadable ??= one.file.path;
					continue;
				}
				const meta = labels.get(one.file.path);
				const label = meta === undefined ? undefined : reads.get(meta);
				this.#ingest(
					{ root, ...one, data },
					label === undefined ? undefined : claudeSubagentLabel(label),
				);
				// Parsing is main's own time: a file at a time, between turns.
				await new Promise((resolve) => setImmediate(resolve));
			}
		}
		if (unreadable !== undefined)
			throw new Refusal(`${unreadable} を読めませんでした`);
		return left;
	}

	#ingest(
		read: {
			readonly root: TranscriptRoot;
			readonly file: ListedFile;
			readonly of: TranscriptOf;
			readonly start: number;
			readonly data: Buffer;
			readonly state: TranscriptState;
		},
		label: string | undefined,
	): void {
		const { root, file, of, start } = read;
		let { state } = read;
		let data: Uint8Array = read.data;
		let skipped = 0;
		// A line longer than a whole chunk was being passed over: up to its end.
		if (state.skipToLine === true) {
			const end = data.indexOf(10);
			if (end < 0) {
				skipped = data.length;
				data = new Uint8Array();
			} else {
				skipped = end + 1;
				data = data.subarray(end + 1);
				const { skipToLine: _, ...rest } = state;
				state = rest;
			}
		}
		const lines = wholeLines(data);
		let consumed = skipped + lines.bytes;
		if (lines.bytes === 0 && skipped === 0 && data.length >= CHUNK_BYTES) {
			// One line is longer than a chunk: no request's usage is that
			// long, so it is passed over rather than read whole.
			consumed = data.length;
			state = { ...state, skipToLine: true };
		}
		const parsed =
			root.cli === "claude"
				? claudeUsage(lines.text, state)
				: codexUsage(lines.text, state);
		const { machine, cli } = root;
		this.deps.store.read(
			{ machine, cli, path: file.path, ...of },
			{
				readTo: start + consumed,
				mtimeMs: file.mtimeMs,
				state: parsed.state,
				events: parsed.events,
				...(label === undefined ? {} : { label }),
			},
			({ at }) => cli === "claude" && this.deps.billed(machine, of.session, at),
		);
	}

	sources(): readonly TokenSourceWire[] {
		return [...this.#status.values()];
	}

	/** A report, from what is kept so far. */
	report(query: TokenQueryWire, context: TokenReportContext): TokenReportWire {
		const now = this.deps.now();
		const ownerOf = (machine: MachineId, cli: string, session: SessionId) =>
			this.ownerOf(machine, cli, session) ??
			context.ownerOf?.(machine, cli, session);
		const built = this.#build(query, context, now, ownerOf);
		const report =
			context.extraUsage === undefined
				? built
				: { ...built, extraUsage: context.extraUsage };
		const { api } = context;
		if (api === undefined) return report;
		const from = startOfMonthUtc(now);
		return {
			...report,
			api: {
				from,
				credit: api.credit,
				devhub: apiBilledTotals(this.deps.store.requests(from, now, "api")),
			},
		};
	}

	#build(
		query: TokenQueryWire,
		context: TokenReportContext,
		now: number,
		ownerOf: (
			machine: MachineId,
			cli: string,
			session: SessionId,
		) => SessionOwner | undefined,
	): TokenReportWire {
		const range = resolveRange(query.range, now, context.windows, {
			...(query.from === undefined ? {} : { from: query.from }),
			...(query.to === undefined ? {} : { to: query.to }),
		});
		return buildTokenReport({
			records: this.deps.store.requests(range.from, range.to),
			ownerOf,
			tasks: context.tasks,
			workspaces: context.workspaces,
			range,
			by: query.by,
			takenAt: now,
			sources: this.sources(),
		});
	}
}
