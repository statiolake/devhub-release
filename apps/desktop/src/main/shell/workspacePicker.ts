/**
 * The workspace picker's search.
 *
 * `config.toml` lists where a workspace can come from: directories to walk, and
 * commands that print paths. This runs those sources for one query and streams
 * what it finds, so the dialog fills in as results arrive rather than waiting
 * for the slowest source.
 *
 * Two rules keep it from being a hazard. A source is *configured*, so it is
 * trusted to name paths but never to be fast: every walk is depth-bounded and
 * every command has a timeout it cannot exceed. And a run is identified by its
 * operation id, so a stale source finishing after the person typed again cannot
 * put its results into the new list.
 *
 * **A path typed** (`~/work/al`, `/srv/`) is looked up besides: the folders
 * of the directory it is in that begin with its last part, the folder it names,
 * or, where nothing is there, an offer to make it.
 *
 * A source that does not answer is one source failing, not the search: the run
 * ends with what the others found, and with which did not answer and why
 * (`unansweredSources`), for the list to say that it may not be all.
 */

import { isHiddenFrom } from "../../model/hiddenName.js";
import { meansAbsent } from "../../model/meansAbsent.js";
import { byName } from "../../model/nameOrder.js";
import { SETTINGS_HEADINGS } from "../../model/settingsSections.js";
import { endedAs, programEnded } from "../../model/endedWords.js";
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
import { deepestOf } from "../../model/configTables/sourceKeys.js";
import { expandDateTemplate } from "../../model/dateTemplate.js";
import type {
	FoundFolders,
	WorkspacePickerEvent,
} from "../../ipc/workspaceOpening.js";
import { reasonOf } from "../../model/failure.js";
import { abbreviateHome } from "../../model/location.js";
import { fuzzyMatch, searchText } from "../../model/fuzzy.js";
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
import { baseName, stripSlashes } from "../../model/pathNames.js";
import { limitLength } from "../../model/amounts.js";

/**
 * How many rows a list on screen is given for one query. The rest are counted
 * (`leftOut`), and the list says so: typing more is what reaches them.
 */
const MAX_CANDIDATES = 1000;

/**
 * What a run looks for: what the person typed, scored, for a list on screen
 * (`MAX_CANDIDATES`); or every path `takes` says yes to, however many, for a
 * question whose answer would be wrong with one missing.
 */
export type PickerQuery =
	| string
	| { readonly takes: (path: string) => boolean };

interface RunState {
	readonly searchId: string;
	sequence: number;
	/**
	 * Cancelled when nobody waits for the run. The walk looks at it between
	 * directories; a command source's program is stopped by it.
	 */
	readonly cancel: CancellationToken;
	candidateCount: number;
	/** The sources that did not answer, as they failed. */
	readonly unanswered: Unanswered[];
	/** The paths a list on screen had no room for, once each. */
	readonly leftOut: Set<string>;
}

/** One source that did not answer. */
interface Unanswered {
	/** Its place in `workspace_sources`, which is the order they are said in. */
	readonly rank: number;
	/** Its id, which is its name in Settings. */
	readonly id: string;
	readonly reason: Reason;
}

/**
 * That sources did not answer, said once for every reader of a search: a list
 * is not all there is, and "none was found" is not known. Undefined when they
 * all answered.
 */
function unansweredSources(
	unanswered: readonly Unanswered[],
): Reason | undefined {
	if (unanswered.length === 0) return undefined;
	const each = unanswered.toSorted((left, right) => left.rank - right.rank);
	return {
		message: `Not every workspace source answered, so something may be missing: ${each.map((one) => `"${one.id}": ${one.reason.message}`).join("; ")}. Check them in Settings (workspace_sources in config.toml).`,
		shown: `答えなかったソースがあるため、足りないものがあるかもしれません。${each.map((one) => `「${one.id}」: ${one.reason.shown}`).join("、")}。設定の「${SETTINGS_HEADINGS.sources}」を確かめてください。`,
	};
}

export type PickerEmit = (event: WorkspacePickerEvent) => void;

/** One picker run. Cancel it by calling the returned function. */
export function startWorkspacePicker(
	config: Config,
	query: PickerQuery,
	searchId: string,
	emit: PickerEmit,
	/**
	 * What day it is, for the sources that name one.
	 *
	 * A parameter so a test can say. It is read once per run rather than once
	 * per source, so a search that starts a second before midnight offers one
	 * day's folder and not two.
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
	/** What a folder is found by: its path, and that path as a person writes it. */
	const namesOf = (path: string) =>
		searchText([path, abbreviateHome(path, home)]);
	/** How well `path` is what is looked for, or nothing when it is not. */
	const scoreOf = (path: string): number | undefined =>
		typeof query === "string"
			? fuzzyMatch(query, namesOf(path), { path: true })?.score
			: query.takes(path)
				? 0
				: undefined;

	/**
	 * What one source offers, tagged with which source it was.
	 *
	 * The `seen` set is per source rather than shared across all of them, and
	 * that is the whole of what makes the merged list reproducible. A path two
	 * sources both name used to be attributed to whichever source happened to
	 * reach it first, which is a race between a command and a directory walk —
	 * so the same path landed in a different place in the list on different
	 * runs. Now both sources offer it, both say who they are, and the rule for
	 * which one it belongs to is applied where the list is assembled: the first
	 * source in Settings that names a path is the source it came from.
	 */
	/** Every path some source has offered: none of them is left out. */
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
				searchText: namesOf(path),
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

	/** The folders the path typed names. */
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
				searchText: `${namesOf(path)}\n${path}/\n${written}/`,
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

	// `map` hands `runSource` each source's index, which *is* its rank: the
	// order of `workspace_sources` is the order the person wrote in Settings.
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

/**
 * Whether a folder a source names (its root, today's folder) is one. One
 * macOS refuses is said besides (`privacyRefusals.ts`): the person named it.
 */
async function isDirectory(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isDirectory();
	} catch (error: unknown) {
		privacyRefusals.saw("workspace_picker", error, path);
		return false;
	}
}

/** The most folders of a directory a typed path lists. */
const MAX_TYPED = 200;

/**
 * What a path typed stands for, `home` being what its `~` is: the folders in
 * its directory whose names begin with its last part (a hidden one only when a
 * dot is typed), the folder it names first; and, where nothing is there by
 * that name, that path, to be made. A file's path is neither.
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
		// A directory that is not there has no folders; one that cannot be read
		// is said.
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

/** Offers one folder. Awaited, so a source's rows arrive in its own order. */
type Offer = (path: string, label: string, missing?: boolean) => Promise<void>;

/**
 * What kind of git checkout a folder is, or `undefined` when it is none.
 *
 * A `.git` directory is a repository's. A `.git` file is a worktree's where
 * it names a worktree's record (`readWorktreeFolder`), else a repository's
 * whose git directory is elsewhere: a submodule. Neither needs git itself to
 * be run, and the folder is on this machine, so a file is read and no more.
 * The one reading of a folder's
 * kind, for both questions asked of it: whether a filesystem source's `kinds`
 * take it, and whether the row it becomes is a worktree.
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

/** Whether the folder a row is of is a worktree; one that is not there yet (`missing`) is no checkout of anything. */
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
 * The one folder a date source names, today.
 *
 * There is no walk and no program: the template says which folder, and the
 * clock says which day. That is the whole reason this kind of source exists —
 * "today's workspace" used to be an external command, which meant the default
 * configuration only worked on a machine that already had that command
 * installed, and a default has to mean something on a computer that has just
 * run DevHub for the first time.
 *
 * A folder that is not there yet is offered anyway when the source says so,
 * marked as missing. That is not an oversight to be tidied: the moment a person
 * wants today's folder is the moment before anything has made it, and a source
 * that went quiet exactly then would be quiet on every day that matters.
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
			// A folder the walk only passes through on its way, and cannot read,
			// is passed by: it is not the person's to be told about. The root is:
			// they named it, and without it the source has no answer. What macOS
			// refuses there is a notice too (`privacyRefusals.ts`).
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
	if (ended.code !== 0) {
		const said = programWhy(ended.stderr);
		throw new Refusal(
			`${command} ended (${endedAs(ended)})${said === "" ? "" : ` (${said})`}`,
			`${programEnded(command, ended)}${said === "" ? "" : `（${said}）`}`,
		);
	}
	for (const line of ended.stdout.toString("utf8").split("\n")) {
		const path = line.trim();
		if (path.length === 0 || !path.startsWith("/")) continue;
		await offer(path, baseName(path));
	}
}

/** Why a source's command did not run to its end, as part of the list's sentence. */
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
 * Every folder a workspace could be created *beside*, from the same sources.
 *
 * The list a clone is given to choose from, and it is derived rather than
 * configured: the folders a person keeps projects in are the parents of the
 * projects the picker already finds. `~/dev/github/devhub` is a workspace, so
 * `~/dev/github` is somewhere a repository goes. Nobody has to write the second
 * list down, and it cannot drift from the first.
 *
 * One search of every source, for every path, gathered rather than streamed:
 * this answers a modal question that is not re-asked as the person types —
 * `Picker` filters what it is given locally — so a single call is the whole of
 * it. The order is the sources' own (see `sourceRank`), and a parent named by
 * two sources keeps the place the earlier one gave it.
 */
export function collectParentDirectories(
	config: Config,
	/**
	 * Ends the walk, and kills any command source still running.
	 *
	 * This answers a question somebody is looking at — the folder list the clone
	 * sheet draws — so it is abandonable for the same reason every other lookup
	 * is: a source configured to run something slow must not keep the sheet on
	 * "Searching…" after the person has gone.
	 */
	cancel?: CancellationToken,
	now: () => Date = () => new Date(),
): Promise<FoundFolders> {
	return new Promise((resolve, reject) => {
		const found: { path: string; rank: number; sequence: number }[] = [];
		const stop = startWorkspacePicker(
			config,
			{ takes: () => true },
			"parents",
			(event) => {
				if (event.kind === "candidate") {
					found.push({
						path: event.path,
						rank: event.sourceRank,
						sequence: event.sequence,
					});
					return;
				}
				if (event.kind === "cancelled") {
					// A cancelled walk never answers. The parents found so far are a
					// prefix of the real list and nothing marks them as one, so
					// resolving with them would hand the sheet a short list that
					// looks complete — the same confusion a cancelled clone lookup
					// would cause by answering "no clones".
					reject(portFailure("cancelled"));
					return;
				}
				if (event.kind !== "completed") return;
				const ordered = found.toSorted((left, right) =>
					left.rank === right.rank
						? left.sequence - right.sequence
						: left.rank - right.rank,
				);
				const parents: string[] = [];
				const seen = new Set<string>();
				for (const candidate of ordered) {
					const parent = dirname(candidate.path);
					// `dirname("/")` is `"/"`. A workspace at the root has no folder
					// above it to clone into, and offering the root as one is offering
					// somewhere nobody can write.
					if (parent === candidate.path || seen.has(parent)) continue;
					seen.add(parent);
					parents.push(parent);
				}
				resolve({ folders: parents, unanswered: event.unanswered });
			},
			now,
		);
		cancel?.onCancelled(stop);
	});
}
