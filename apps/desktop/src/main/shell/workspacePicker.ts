/**
 * The workspace picker's search: the sources of `workspace_sources` run for one
 * query, and what they find streamed, so that the slowest is not waited for.
 *
 * A source is trusted to name paths and never to be fast: every walk is
 * depth-bounded and every command has a timeout. One that does not answer is
 * one source failing, not the search.
 *
 * **A path typed** (`~/work/al`, `/srv/`) is looked up besides
 * (`typedFolders`).
 */

import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import { isHiddenFrom } from "../../model/hiddenName.js";
import { meansAbsent } from "../../model/meansAbsent.js";
import { byName } from "../../model/nameOrder.js";
import { SETTINGS_HEADINGS } from "../../model/settingsSections.js";
import { endedAs, programEnded, succeeded } from "../../model/endedWords.js";
import { privacyRefusals } from "./privacyRefusals.js";
import { withPathShortfall } from "./loginEnvironment.js";
import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
	CommandSource,
	DateSource,
	FilesystemSource,
	WorkspaceSource,
} from "../../model/configTables/workspaceSources.js";
import type { Config } from "../../model/config.js";
import { deepestOf } from "../../model/configTables/workspaceSources.js";
import { expandDateTemplate } from "../../model/dateTemplate.js";
import type {
	FoundFolders,
	WorkspacePickerEvent,
	WorkspacePickerCandidate,
} from "../../ipc/workspaceOpening.js";
import { reasonOf } from "../../model/failure.js";
import { abbreviateHome } from "../../model/location.js";
import { matchNames, searchNames } from "../../model/fuzzy.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import { programWhy } from "../../model/programSaid.js";
import { ProgramFailure, runToEnd } from "../terminal/programRun.js";
import {
	CancellationToken,
	notOnPath,
	portFailure,
} from "../terminal/ports.js";
import { expandHome, isHomeOrAbsolutePath } from "../../model/homePath.js";
import { localRuntime } from "../runtime/registry.js";
import { readWorktreeFolder } from "./worktreeFolder.js";
import {
	baseName,
	stripSlashes,
	isAbsolutePath,
} from "../../model/pathNames.js";
import { limitLength } from "../../model/amounts.js";

/**
 * For one query. The rest are counted (`leftOut`), and typing more is what
 * reaches them.
 */
const MAX_CANDIDATES = 1000;

/**
 * What the person typed, for a list on screen; or every path `takes` says yes
 * to, however many, for a question whose answer would be wrong with one
 * missing.
 */
export type PickerQuery =
	| string
	| { readonly takes: (path: string) => boolean };

interface RunState {
	readonly searchId: string;
	sequence: number;
	readonly cancel: CancellationToken;
	candidateCount: number;
	readonly unanswered: Unanswered[];
	/** The paths a list on screen had no room for, once each. */
	readonly leftOut: Set<string>;
}

interface Unanswered {
	readonly rank: number;
	readonly id: string;
	readonly reason: Reason;
}

/**
 * One sentence for every reader of a search: a list is not all there is, and
 * "none was found" is not known.
 */
function unansweredSources(
	unanswered: readonly Unanswered[],
): Reason | undefined {
	if (unanswered.length === 0) return undefined;
	const each = unanswered.toSorted((left, right) => left.rank - right.rank);
	return {
		message: `Not every workspace source answered, so something may be missing: ${each.map((one) => `"${one.id}": ${one.reason.message}`).join("; ")}. Check them in Settings (workspace_sources in ${SETTINGS_FILE_NAME}).`,
		shown: `答えなかったソースがあるため、足りないものがあるかもしれません。${each.map((one) => `「${one.id}」: ${one.reason.shown}`).join("、")}。設定の「${SETTINGS_HEADINGS.sources}」を確かめてください。`,
	};
}

export type PickerEmit = (event: WorkspacePickerEvent) => void;

export function startWorkspacePicker(
	config: Config,
	query: PickerQuery,
	searchId: string,
	emit: PickerEmit,
	/**
	 * Read once per run and not once per source, so that a search that starts a
	 * second before midnight offers one day's folder and not two.
	 */
	now: () => Date = () => new Date(),
): () => void {
	const state: RunState = {
		searchId,
		sequence: 0,
		cancel: new CancellationToken(),
		candidateCount: 0,
		unanswered: [],
		leftOut: new Set(),
	};

	const next = () => (state.sequence += 1);

	emit({
		kind: "started",
		searchId,
		sequence: next(),
		sourceCount: config.workspace_sources.length,
	});

	const home = homedir();
	/** A folder is found by its path, and by that path as a person writes it. */
	const namesOf = (path: string) =>
		searchNames([path, abbreviateHome(path, home)]);
	const scoreOf = (path: string): number | undefined =>
		typeof query === "string"
			? matchNames(query, namesOf(path), { path: true })?.score
			: query.takes(path)
				? 0
				: undefined;

	/** Offered by any source: none of them is left out. */
	const offered = new Set<string>();
	const offerFrom = (sourceId: string, sourceRank: number) => {
		const seen = new Set<string>();
		return async (
			path: string,
			label: string,
			missing = false,
		): Promise<void> => {
			if (state.cancel.isCancelled || seen.has(path)) return;
			const score = scoreOf(path);
			if (score === undefined) return;
			if (typeof query === "string" && state.candidateCount >= MAX_CANDIDATES) {
				if (!offered.has(path)) state.leftOut.add(path);
				return;
			}
			seen.add(path);
			offered.add(path);
			state.candidateCount += 1;
			const worktree = await isWorktree(path, missing);
			if (state.cancel.isCancelled) return;
			emit({
				kind: "candidate",
				searchId,
				sequence: next(),
				label,
				names: namesOf(path),
				path,
				written: abbreviateHome(path, home),
				score,
				sourceId,
				sourceRank,
				missing,
				worktree,
			});
		};
	};

	const runSource = async (
		source: WorkspaceSource,
		sourceRank: number,
	): Promise<void> => {
		const offer = offerFrom(source.id, sourceRank);
		try {
			if (source.type === "filesystem") {
				await walkFilesystemSource(source, state, offer);
			} else if (source.type === "date") {
				await runDateSource(source, now(), offer);
			} else {
				await runCommandSource(source, state, offer);
			}
		} catch (error: unknown) {
			state.unanswered.push({
				rank: sourceRank,
				id: source.id,
				reason: reasonOf(error),
			});
			return;
		}
		emit({
			kind: "source-completed",
			searchId,
			sequence: next(),
			sourceId: source.id,
			candidateCount: state.candidateCount,
		});
	};

	const lookUpTyped = async (typed: string): Promise<void> => {
		const { folders, missing } = await typedFolders(typed, home);
		for (const path of missing === undefined
			? folders
			: [...folders, missing]) {
			const isMissing = path === missing;
			const worktree = await isWorktree(path, isMissing);
			if (state.cancel.isCancelled) return;
			offered.add(path);
			const written = abbreviateHome(path, home);
			emit({
				kind: "candidate",
				searchId,
				sequence: next(),
				label: baseName(path),
				// With its slash too: typed so, it is still this folder.
				names: [...namesOf(path), `${path}/`, `${written}/`],
				path,
				written,
				score: 0,
				sourceRank: -1,
				missing: isMissing,
				worktree,
				...(isMissing ? { forQuery: typed } : {}),
			});
		}
	};
	const typed = typeof query === "string" ? query.trim() : "";

	void Promise.all([
		...(isHomeOrAbsolutePath(typed)
			? [
					lookUpTyped(typed).catch((error: unknown) => {
						state.unanswered.push({
							rank: -1,
							id: typed,
							reason: reasonOf(error),
						});
					}),
				]
			: []),
		...config.workspace_sources.map((source, rank) => runSource(source, rank)),
	]).then(() => {
		if (state.cancel.isCancelled) {
			emit({ kind: "cancelled", searchId, sequence: next() });
			return;
		}
		emit({
			kind: "completed",
			searchId,
			sequence: next(),
			candidateCount: state.candidateCount,
			cancelled: false,
			leftOut: state.leftOut.size,
			unanswered: unansweredSources(state.unanswered),
		});
	});

	return () => {
		state.cancel.cancel();
	};
}

async function isDirectory(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isDirectory();
	} catch (error: unknown) {
		privacyRefusals.saw("workspace_picker", error, path);
		return false;
	}
}

/** Of a directory a typed path lists. */
const MAX_TYPED = 200;

/**
 * The folders in its directory whose names begin with its last part, the one it
 * names first; and, where nothing is there by that name, that path, to be made.
 * A file's path is neither.
 */
async function typedFolders(
	typed: string,
	home: string,
): Promise<{
	readonly folders: readonly string[];
	readonly missing: string | undefined;
}> {
	const whole = expandHome(typed, home);
	const named = stripSlashes(whole);
	const cut = whole.lastIndexOf("/");
	const directory = whole.slice(0, cut) || "/";
	const begins = whole.slice(cut + 1);
	const like = begins.toLowerCase();
	const folders: string[] = [];
	const there = await stat(named).then(
		(stats) => stats,
		() => undefined,
	);
	if (there?.isDirectory() === true) folders.push(named);
	let entries: readonly Dirent[] = [];
	try {
		entries = await readdir(directory, { withFileTypes: true });
	} catch (error: unknown) {
		// A directory that is not there has no folders.
		if (!meansAbsent(error)) {
			privacyRefusals.saw("workspace_picker", error, directory);
			throw error;
		}
	}
	for (const entry of entries
		.filter((one) => one.name.toLowerCase().startsWith(like))
		.sort((a, b) => byName(a.name, b.name))) {
		if (folders.length >= MAX_TYPED) break;
		if (isHiddenFrom(entry.name, begins)) continue;
		const path = join(directory, entry.name);
		if (path === named) continue;
		if (
			entry.isDirectory() ||
			(entry.isSymbolicLink() && (await isDirectory(path)))
		)
			folders.push(path);
	}
	return { folders, missing: there === undefined ? named : undefined };
}

type Offer = (path: string, label: string, missing?: boolean) => Promise<void>;

/**
 * Without git: the folder is on this machine, and its `.git` says it. A
 * directory is a repository's. A file is a worktree's where it names a
 * worktree's record, else a repository's whose git directory is elsewhere, a
 * submodule.
 */
async function gitCheckout(
	path: string,
): Promise<"git_repository" | "git_worktree" | undefined> {
	try {
		const stats = await stat(join(path, ".git"));
		if (stats.isDirectory()) return "git_repository";
		return (await readWorktreeFolder(localRuntime(), path)) === undefined
			? "git_repository"
			: "git_worktree";
	} catch {
		return undefined;
	}
}

async function isWorktree(path: string, missing: boolean): Promise<boolean> {
	return !missing && (await gitCheckout(path)) === "git_worktree";
}

async function matchesKind(
	path: string,
	kinds: readonly FilesystemSource["kinds"][number][],
): Promise<boolean> {
	if (kinds.includes("directory")) return true;
	const checkout = await gitCheckout(path);
	return checkout !== undefined && kinds.includes(checkout);
}

/**
 * No walk and no program (`model/dateTemplate.ts` says why).
 *
 * A folder that is not there yet is offered when the source says so: the moment
 * a person wants today's folder is the moment before anything has made it.
 */
async function runDateSource(
	source: DateSource,
	now: Date,
	offer: Offer,
): Promise<void> {
	const path = expandHome(expandDateTemplate(source.path, now), homedir());
	const label = baseName(path);
	if (await isDirectory(path)) {
		await offer(path, label);
		return;
	}
	if (source.create_if_missing) await offer(path, label, true);
}

async function walkFilesystemSource(
	source: FilesystemSource,
	state: RunState,
	offer: Offer,
): Promise<void> {
	const root = expandHome(source.path, homedir());
	const maxDepth = deepestOf(source);
	const excluded = new Set(source.exclude_names);

	const visit = async (directory: string, depth: number): Promise<void> => {
		if (state.cancel.isCancelled || depth > maxDepth) return;
		let entries;
		try {
			entries = await readdir(directory, { withFileTypes: true });
		} catch (error: unknown) {
			// A folder the walk only passes through, and cannot read, is passed by. The
			// root the person named, and without it the source has no answer.
			if (directory !== root) return;
			privacyRefusals.saw("workspace_picker", error, directory);
			const why = reasonOf(error);
			throw new Refusal(
				`${source.path} could not be read (${why.message})`,
				`${source.path} を読めません（${why.shown}）`,
			);
		}
		for (const entry of entries) {
			if (state.cancel.isCancelled) return;
			if (!entry.isDirectory()) continue;
			if (excluded.has(entry.name)) continue;
			if (!source.include_hidden && entry.name.startsWith(".")) continue;
			const path = join(directory, entry.name);
			if (
				depth >= source.min_depth &&
				(await matchesKind(path, source.kinds))
			) {
				await offer(path, entry.name);
			}
			await visit(path, depth + 1);
		}
	};

	await visit(root, 1);
}

async function runCommandSource(
	source: CommandSource,
	state: RunState,
	offer: Offer,
): Promise<void> {
	const [command, ...args] = source.command;
	if (!command)
		throw new Refusal(
			"it has no command to run",
			"実行するコマンドがありません",
		);
	const ended = await runToEnd({
		file: command,
		args,
		timeoutMs: source.timeout_ms,
		cancel: state.cancel,
	}).catch((failure: unknown) => {
		throw commandNotRun(command, source.timeout_ms, failure);
	});
	if (!succeeded(ended)) {
		const said = programWhy(ended.stderr);
		throw new Refusal(
			`${command} ended (${endedAs(ended)})${said === "" ? "" : ` (${said})`}`,
			`${programEnded(command, ended)}${said === "" ? "" : `（${said}）`}`,
		);
	}
	for (const line of ended.stdout.toString("utf8").split("\n")) {
		const path = line.trim();
		if (!isAbsolutePath(path)) continue;
		await offer(path, baseName(path));
	}
}

function commandNotRun(
	command: string,
	timeoutMs: number,
	failure: unknown,
): unknown {
	if (!(failure instanceof ProgramFailure)) return failure;
	if (failure.end === "timed-out") {
		return new Refusal(
			`${command} did not finish in ${limitLength(timeoutMs, "en")} (its timeout_ms)`,
			`${command} が ${limitLength(timeoutMs)}以内に終わりませんでした`,
		);
	}
	const cause = failure.cause;
	const why = notOnPath(
		command,
		(cause as NodeJS.ErrnoException | undefined)?.code,
	)
		? withPathShortfall({
				message: "it is not on DevHub's PATH",
				shown: "コマンドが見つかりません",
			})
		: reasonOf(cause ?? failure);
	return new Refusal(
		`${command} could not be run (${why.message})`,
		`${command} を実行できません（${why.shown}）`,
	);
}

/**
 * Every folder a clone could go into: the parents of the projects the sources
 * find, so that nobody has to configure a second list, and it cannot drift from
 * the first. They are in the sources' own order, and a parent named by two
 * keeps the earlier place.
 */
export function collectParentDirectories(
	config: Config,
	cancel?: CancellationToken,
): Promise<FoundFolders> {
	return new Promise((resolve, reject) => {
		const found: Pick<
			WorkspacePickerCandidate,
			"path" | "sourceRank" | "sequence"
		>[] = [];
		const stop = startWorkspacePicker(
			config,
			{ takes: () => true },
			"parents",
			(event) => {
				if (event.kind === "candidate") {
					found.push(event);
					return;
				}
				if (event.kind === "cancelled") {
					// The parents found so far are a prefix of the real list and nothing marks
					// them as one: the sheet would show a short list that looks complete.
					reject(portFailure("cancelled"));
					return;
				}
				if (event.kind !== "completed") return;
				const ordered = found.toSorted((left, right) =>
					left.sourceRank === right.sourceRank
						? left.sequence - right.sequence
						: left.sourceRank - right.sourceRank,
				);
				const parents: string[] = [];
				const seen = new Set<string>();
				for (const candidate of ordered) {
					const parent = dirname(candidate.path);
					// The root's parent is itself: a Workspace at the root has no folder above
					// it to clone into.
					if (parent === candidate.path || seen.has(parent)) continue;
					seen.add(parent);
					parents.push(parent);
				}
				resolve({ folders: parents, unanswered: event.unanswered });
			},
		);
		cancel?.onCancelled(stop);
	});
}
