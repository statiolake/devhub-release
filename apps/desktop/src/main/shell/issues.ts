/**
 * Finding the clone an Issue belongs to.
 *
 * The question the flow asks is "do I already have this repository?", and the
 * answer has to come from the same places the workspace picker looks — the
 * sources in `settings.toml` plus whatever is already open — or DevHub would
 * know about repositories in one dialog and not in another.
 *
 * So the picker's own sources are what is searched, for every directory whose
 * name is the repository's (or one of its worktrees, `{repo}_{…}`), and this
 * only decides which of those are really that repository: the ones whose
 * `origin` normalises to the same identity. The name narrows it cheaply; the
 * remote is what makes it true, because two people's `widget` are not the
 * same widget.
 *
 * Every one of them is asked about, however many: a clone passed over would
 * read as one the person does not have. What ends a search that takes too
 * long is its deadline (`deadlinedLookup`), which says so.
 */

import { othersWords } from "../../model/cutText.js";
import { endsPicker } from "../../ipc/workspaceOpening.js";
import type { WorkspaceId } from "../../model/ids.js";
import { worktreeFolderPrefix } from "../../model/worktrees.js";
import {
	locationKey,
	locationLabel,
	type RequestedLocation,
} from "../../model/location.js";
import type { Workspace } from "../../model/workspace.js";
import type { Config } from "../../model/config.js";
import { gitHubRemote } from "../../model/remoteIdentity.js";
import {
	type RepositoryReference,
	repositoryName,
} from "../../model/github.js";
import { baseName } from "../../model/pathNames.js";
import type {
	FoundClones,
	IssueRepository,
	WorkspacePickerEvent,
} from "../../ipc/workspaceOpening.js";
import { CancellationToken } from "../terminal/ports.js";
import { readCheckouts, readOrigin } from "./gitReadings.js";
import { type GitCommand, gitIn } from "./git.js";
import { startWorkspacePicker } from "./workspacePicker.js";
import { reasonOf } from "../../model/failure.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import { WorkspaceNotOpen } from "../../model/notOpen.js";

/**
 * Every clone of the Issue's repository DevHub can see, each with everywhere it
 * is checked out.
 *
 * `openRoots` are the workspaces already open, which the sources need not know
 * about: a folder opened with "Other…" is somewhere no source looks, and it is
 * still the clone the person means.
 *
 * The search finds *directories*; several of them are usually one repository,
 * because a worktree is a second place the same repository is checked out. So
 * each is asked `git worktree list`, and they are folded together by the main
 * worktree it names, which is the identity git itself answers with — two
 * directories are the same repository exactly when git says they are, and never
 * because their names look alike. Whose clone it is (`origin`) is asked once
 * for each repository: a hundred worktrees of one cost a hundred and one short
 * commands, not a reading of the repository each.
 *
 * That list is also where the worktrees come from, not what the search happened
 * to reach. The search only finds directories a source can see and whose name
 * follows the convention; git knows every worktree there is, including the one
 * somebody made by hand in a folder no source looks at.
 */
export async function findClones(
	config: Config,
	gitFor: (place: RequestedLocation) => Promise<GitCommand>,
	repository: RepositoryReference,
	openPlaces: readonly RequestedLocation[],
	/**
	 * The token that abandons this lookup.
	 *
	 * A lookup is somebody watching a spinner, and this is what stops it being
	 * unbounded: the search walk ends, the `git` in flight is killed, and the
	 * loop below stops before it starts the next one. Defaulted so that the
	 * callers which genuinely cannot be abandoned — a test, a background
	 * refresh — read the same as they did.
	 */
	cancel: CancellationToken = new CancellationToken(),
): Promise<FoundClones> {
	const wanted = gitHubRemote(repository);
	const named = (path: string): boolean =>
		namesRepository(path, repository.repository);
	// The sources walk *this* machine's disk, so what they find is on it. A
	// Workspace that is already open may be anywhere, and it arrives with the
	// machine it is on — which is what makes the git below the right git, and
	// what stops a path from a host being handed to this Mac's git and coming
	// back "not a repository".
	const candidates = new Map<string, RequestedLocation>();
	const { paths, unanswered } = await searchSources(config, named, cancel);
	for (const place of [
		...openPlaces,
		...paths.map((path): RequestedLocation => ({ kind: "local", path })),
	]) {
		if (named(place.path)) candidates.set(locationKey(place), place);
	}

	/** The repositories met so far, the wanted one's clones or not, by their main worktree. */
	const met = new Set<string>();
	const found: IssueRepository[] = [];
	const unread: UnreadFolder[] = [];
	for (const place of candidates.values()) {
		// The person is watching a spinner for all of them. This is the seam
		// where an abandoned lookup stops costing anything: the git in flight was
		// killed by the token, and the next one is never started.
		cancel.check();
		// One directory git will not answer about is one candidate lost, not the
		// question. These are *candidates* — whatever has a matching name — so a
		// broken checkout, a stale mount or a host out of reach is an ordinary
		// thing to meet here, and losing the other clones over it is not: it is
		// said beside them. (One that is no repository, or not there any more, is
		// an answer.) Cancellation is not one of these: it is the caller saying
		// stop, and it goes on up.
		try {
			const git = gitIn(await gitFor(place), place.path);
			const checkouts = await readCheckouts(git, cancel);
			const first = checkouts?.[0];
			if (checkouts === undefined || first === undefined) continue;
			// A repository's worktrees are on the same machine as the checkout git
			// read them from; there is nowhere else they could be.
			const main = { ...place, path: first.path };
			if (met.has(locationKey(main))) continue;
			const origin = await readOrigin(git, cancel);
			met.add(locationKey(main));
			if (origin !== wanted) continue;
			found.push({
				place: main,
				// The repository itself first, as git lists them. It is the answer
				// most of the time; its worktrees are the ones the person has to
				// think about, so they come after it.
				worktrees: checkouts.map(({ path }) => ({ ...place, path })),
			});
		} catch (failure: unknown) {
			cancel.check();
			unread.push({ place, reason: reasonOf(failure) });
		}
	}
	// A cancelled lookup never *answers*. Every step above stops early when the
	// token fires, so the honest result of stopping early is a short list — and
	// a short list is indistinguishable from the real one. "Nobody is waiting
	// any more" and "this machine has no clone of it" would then arrive as the
	// same value, and the second one sends a person off to clone a repository
	// they already have.
	cancel.check();
	return {
		repositories: found,
		unanswered: bothReasons(unanswered, unreadFolders(unread)),
	};
}

/** A folder of the repository's name that git did not answer about. */
interface UnreadFolder {
	readonly place: RequestedLocation;
	readonly reason: Reason;
}

/** How many of them are named. */
const UNREAD_NAMED = 3;

/** That git did not answer about folders that may be clones; undefined with none. */
function unreadFolders(unread: readonly UnreadFolder[]): Reason | undefined {
	if (unread.length === 0) return undefined;
	const named = unread.slice(0, UNREAD_NAMED);
	const more = unread.length - named.length;
	return {
		message: `git did not answer about ${String(unread.length)} folder(s) of that name, which may be clones: ${named.map((one) => `${locationLabel(one.place)}: ${one.reason.message}`).join("; ")}${more > 0 ? `; and ${String(more)} more` : ""}`,
		shown: `同じ名前のフォルダのうち、クローンかどうか確かめられなかったものがあります。${named.map((one) => `「${locationLabel(one.place)}」: ${one.reason.shown}`).join("、")}${more > 0 ? `、${othersWords(more, "個")}` : ""}`,
	};
}

function bothReasons(
	one: Reason | undefined,
	other: Reason | undefined,
): Reason | undefined {
	if (one === undefined || other === undefined) return one ?? other;
	return {
		message: `${one.message} ${other.message}`,
		shown: `${one.shown}${other.shown}`,
	};
}

/** The open Workspaces in a clone: its main checkout or one of its worktrees. */
function openIn(
	clone: IssueRepository,
	open: readonly Workspace[],
): readonly Workspace[] {
	const keys = new Set([
		locationKey(clone.place),
		...clone.worktrees.map((tree) => locationKey(tree)),
	]);
	return open.filter((one) => keys.has(locationKey(one.location)));
}

/**
 * The clone `issue assign` works in, out of every clone `findClones` found of
 * the repository: the one rule, so the command line never guesses.
 *
 * `named` (`--workspace`, an open Workspace's id) is the clone that Workspace
 * is in — its machine whatever it is, because the person named it.
 *
 * Without it, a clone the repository is already open in as a Workspace — on
 * this machine or on an SSH host alike — is where the work goes: exactly one
 * such clone is taken (however many of its worktrees are open), several are
 * a refusal naming each with its Workspaces. Only when none is open does the
 * search of this machine count: a clone here comes before one on an SSH
 * host, and exactly one is taken; several, or none, is a refusal — none
 * with the sources that did not answer, where a clone may be all the same.
 *
 * The place comes back as found, its machine with it.
 */
export function cloneForAssignment(
	repository: RepositoryReference,
	{ repositories: found, unanswered }: FoundClones,
	open: readonly Workspace[],
	named: WorkspaceId | undefined,
): RequestedLocation {
	const name = repositoryName(repository);
	const how =
		"Name one with --workspace <id>; for a clone with no open Workspace, 'devhub --tell workspace open <path>' opens one first and --workspace then picks it.";
	const describe = (clone: IssueRepository): string => {
		const holders = openIn(clone, open);
		return `${locationLabel(clone.place)} (${holders.length === 0 ? "no open Workspace" : `Workspace ${holders.map((one) => one.id).join(", ")}`})`;
	};
	if (named !== undefined) {
		const workspace = open.find((one) => one.id === named);
		if (workspace === undefined) throw new WorkspaceNotOpen(named);
		const its = found.find((clone) => openIn(clone, [workspace]).length > 0);
		if (its === undefined)
			throw new Refusal(
				`Workspace ${named} (${locationLabel(workspace.location)}) is not in a clone of ${name} that git confirms.`,
				`${locationLabel(workspace.location)} は ${name} のクローンではありません。`,
			);
		return its.place;
	}
	const noneChosen = (
		clones: typeof found,
		said: string,
		are: string,
	): Refusal =>
		new Refusal(
			`${said}, and issue assign does not pick one: ${clones.map(describe).join(", ")}. ${how}`,
			`${name} のクローンが ${String(clones.length)} 個${are}、どれを使うか決められません: ${clones.map((one) => locationLabel(one.place)).join("、")}`,
		);
	const opened = found.filter((clone) => openIn(clone, open).length > 0);
	if (opened.length === 1) return opened[0]!.place;
	if (opened.length > 1)
		throw noneChosen(
			opened,
			`${name} is open as a Workspace in ${String(opened.length)} clones`,
			"開いていて",
		);
	const local = found.filter((clone) => clone.place.kind === "local");
	const chosen =
		local.length > 0
			? local
			: found.filter((clone) => clone.place.kind === "ssh");
	if (chosen.length === 0)
		throw new Refusal(
			`no clone of ${name} was found in the workspace sources or the open Workspaces: clone it, or open it as a Workspace (an SSH one is only seen while it is open).${unanswered === undefined ? "" : ` ${unanswered.message}`}`,
			`${name} のクローンが見つかりません。クローンするか、ワークスペースとして開いてください。SSH のものは開いている間だけ見つかります。${unanswered?.shown ?? ""}`,
		);
	if (chosen.length > 1)
		throw noneChosen(
			chosen,
			`${name} has ${String(chosen.length)} clones ${local.length > 0 ? "on this machine" : "on SSH hosts"}`,
			"あり",
		);
	return chosen[0]!.place;
}

/**
 * `widget`, or a worktree of it: `widget_128`, or `widget_feature_128-tidy` as
 * earlier versions named them. Anything else with `widget` somewhere in its
 * path is some other directory, not a clone of this repository.
 */
function namesRepository(path: string, repository: string): boolean {
	const name = baseName(path);
	return (
		name === repository || name.startsWith(worktreeFolderPrefix(repository))
	);
}

/**
 * Every path the workspace picker's sources name that `takes` says yes to,
 * collected rather than streamed, and the sources that did not answer.
 *
 * The token ends the walk where it has got to and answers with what it found so
 * far. A search nobody is waiting for is not worth finishing, and the paths it
 * already has cost nothing to hand back — the caller checks the token again
 * before it does anything with them.
 */
function searchSources(
	config: Config,
	takes: (path: string) => boolean,
	cancel: CancellationToken,
): Promise<
	Pick<FoundClones, "unanswered"> & { readonly paths: readonly string[] }
> {
	return new Promise((resolve) => {
		const paths: string[] = [];
		const stop = startWorkspacePicker(
			config,
			{ takes },
			"issue-clone-search",
			(event: WorkspacePickerEvent) => {
				if (event.kind === "candidate") paths.push(event.path);
				else if (endsPicker(event)) {
					stop();
					resolve({
						paths,
						unanswered:
							event.kind === "completed" ? event.unanswered : undefined,
					});
				}
			},
		);
		cancel.onCancelled(stop);
	});
}
