/**
 * What the workspace picker's search says about where a candidate came from.
 *
 * The ordering rule lives across two files — main tags each candidate with its
 * source's rank, the sheet sorts by it — and this is main's half: every
 * candidate says which source named it, sources are ranked by their position in
 * `workspace_sources`, and a path two sources both name is offered by both so
 * the sheet can apply one rule about which it belongs to rather than the answer
 * being decided by which source finished first.
 */

import { aFilesystemSource } from "../../model/configTables/workspaceSources.testKit.js";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspacePickerEvent } from "../../ipc/workspaceOpening.js";
import type { Config } from "../../model/config.js";
import { abbreviateHome } from "../../model/location.js";
import type { WorkspaceSource } from "../../model/configTables/workspaceSources.js";
import { defaultConfig } from "../../model/config.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import {
	collectParentDirectories,
	type PickerQuery,
	startWorkspacePicker,
} from "./workspacePicker.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	establishChildEnvironment,
	resetChildEnvironmentForTests,
} from "./loginEnvironment.js";

let root: string;

beforeEach(() => {
	root = makeScratchDir("picker");
});

afterEach(() => {
	vi.unstubAllEnvs();
	resetChildEnvironmentForTests();
	removeScratchDir(root);
});

function configWith(sources: readonly WorkspaceSource[]): Config {
	return { ...defaultConfig(), workspace_sources: [...sources] };
}

function directorySource(id: string, path: string): WorkspaceSource {
	return aFilesystemSource({
		id,
		path,
		min_depth: 1,
		max_depth: 1,
		kinds: ["directory"],
	});
}

/** A source that names `/projects/p1` to `/projects/p{count}`, in that order, then `after`. */
function manySource(
	id: string,
	count: number,
	...after: readonly string[]
): WorkspaceSource {
	return {
		type: "command",
		id,
		command: [
			"sh",
			"-c",
			[
				`seq -f /projects/p%g ${String(count)}`,
				...after.map((path) => `echo ${path}`),
			].join("; "),
		],
		timeout_ms: 30_000,
	};
}

/** Runs one search to completion and returns everything it emitted. */
function run(
	config: Config,
	query: PickerQuery,
): Promise<WorkspacePickerEvent[]> {
	return new Promise((resolve) => {
		const events: WorkspacePickerEvent[] = [];
		startWorkspacePicker(config, query, "op-1", (event) => {
			events.push(event);
			if (event.kind === "completed") resolve(events);
		});
	});
}

/** Runs one search with the clock held still, and returns everything it emitted. */
function runAt(config: Config, now: Date): Promise<WorkspacePickerEvent[]> {
	return new Promise((resolve) => {
		const events: WorkspacePickerEvent[] = [];
		startWorkspacePicker(
			config,
			"",
			"op-1",
			(event) => {
				events.push(event);
				if (event.kind === "completed") resolve(events);
			},
			() => now,
		);
	});
}

function candidates(events: readonly WorkspacePickerEvent[]) {
	return events.flatMap((event) =>
		event.kind === "candidate"
			? [
					{
						path: event.path,
						sourceId: event.sourceId,
						sourceRank: event.sourceRank,
						missing: event.missing,
					},
				]
			: [],
	);
}

describe("the workspace picker's search", () => {
	it("tags every candidate with the source that named it and its rank", async () => {
		const alpha = join(root, "alpha");
		const beta = join(root, "beta");
		await mkdir(join(alpha, "one"), { recursive: true });
		await mkdir(join(beta, "two"), { recursive: true });

		const events = await run(
			configWith([
				directorySource("alpha", alpha),
				directorySource("beta", beta),
			]),
			"",
		);

		expect(
			candidates(events).toSorted((a, b) => a.path.localeCompare(b.path)),
		).toEqual([
			{
				path: join(alpha, "one"),
				sourceId: "alpha",
				sourceRank: 0,
				missing: false,
			},
			{
				path: join(beta, "two"),
				sourceId: "beta",
				sourceRank: 1,
				missing: false,
			},
		]);
	});

	it("lets both sources offer a path they both name", async () => {
		// Deliberately the same root twice. Suppressing the second offer would
		// attribute the path to whichever source won a race, and the same search
		// would then order its results differently on different runs.
		await mkdir(join(root, "shared"), { recursive: true });

		const events = await run(
			configWith([
				directorySource("first", root),
				directorySource("second", root),
			]),
			"",
		);

		expect(
			candidates(events)
				.map((entry) => entry.sourceRank)
				.toSorted(),
		).toEqual([0, 1]);
	});

	it("does not offer the same path twice from one source", async () => {
		await mkdir(join(root, "once"), { recursive: true });
		const events = await run(configWith([directorySource("only", root)]), "");
		expect(candidates(events)).toHaveLength(1);
	});
});

describe("a search that finds more than a list on screen is given", () => {
	const paths = (events: readonly WorkspacePickerEvent[]) =>
		events.flatMap((event) => (event.kind === "candidate" ? [event.path] : []));

	it("gives a list a thousand, and says how many more there are", async () => {
		const events = await run(configWith([manySource("one", 1005)]), "");
		expect(paths(events)).toHaveLength(1000);
		expect(events.at(-1)).toMatchObject({ kind: "completed", leftOut: 5 });
	});

	it("reaches the rest as the person types", async () => {
		const events = await run(configWith([manySource("one", 1005)]), "p1005");
		expect(paths(events)).toContain("/projects/p1005");
		expect(events.at(-1)).toMatchObject({ kind: "completed", leftOut: 0 });
	});

	it("counts a folder two sources name once", async () => {
		const events = await run(
			configWith([manySource("one", 1005), manySource("two", 1005)]),
			"",
		);
		const given = new Set(paths(events));
		expect(events.at(-1)).toMatchObject({
			kind: "completed",
			leftOut: 1005 - given.size,
		});
	});

	it("gives every one to a question that must not miss any", async () => {
		const events = await run(configWith([manySource("one", 1005)]), {
			takes: (path) => path !== "/projects/p1",
		});
		expect(paths(events)).toHaveLength(1004);
		expect(paths(events)).toContain("/projects/p1005");
		expect(events.at(-1)).toMatchObject({ kind: "completed", leftOut: 0 });
	});
});

describe("a source that does not answer", () => {
	const command = (
		id: string,
		argv: readonly string[],
		timeout_ms = 30_000,
	): WorkspaceSource => ({
		type: "command",
		id,
		command: [...argv],
		timeout_ms,
	});
	/** Why the search is not all there is, as it says it at its end. */
	const unanswered = async (...sources: readonly WorkspaceSource[]) => {
		const last = (await run(configWith(sources), "")).at(-1);
		return last?.kind === "completed" ? last.unanswered : undefined;
	};

	it("is said with the reason and what to do, in the order of Settings, and the others' folders are given", async () => {
		await mkdir(join(root, "here", "widget"), { recursive: true });
		const gone = join(root, "gone");
		const events = await run(
			configWith([
				directorySource("gone", gone),
				directorySource("here", join(root, "here")),
				command("repos", [
					"sh",
					"-c",
					"echo 'fatal: no such host' >&2; echo 'closing' >&2; exit 3",
				]),
			]),
			"",
		);
		expect(candidates(events).map((one) => one.sourceId)).toEqual(["here"]);
		const last = events.at(-1);
		expect(last).toMatchObject({
			kind: "completed",
			unanswered: {
				shown: `答えなかったソースがあるため、足りないものがあるかもしれません。「gone」: ${gone} を読めません（ファイルかフォルダがありません）、「repos」: sh が終了コード 3 で終わりました（fatal: no such host）。設定の「ワークスペースのソース」を確かめてください。`,
				message: expect.stringMatching(
					/^Not every workspace source answered, so something may be missing: "gone": .*ENOENT.*; "repos": sh ended \(exit code 3\) \(fatal: no such host\)\. Check them in Settings/u,
				),
			},
		});
	});

	it("is one whose command is not there, on a PATH that cannot all be searched too", async () => {
		// Another user's home on PATH: the system then says EACCES of a name
		// that is nowhere on it (for root, who may search it, ENOENT).
		const closed = join(root, "closed");
		await mkdir(closed, { mode: 0o000 });
		for (const path of ["/usr/bin:/bin", `${closed}:/usr/bin:/bin`]) {
			vi.stubEnv("PATH", path);
			expect(
				(await unanswered(command("repos", ["devhub-no-such-command"])))?.shown,
			).toContain(
				"「repos」: devhub-no-such-command を実行できません（コマンドが見つかりません）。",
			);
		}
	});

	it("is said with why PATH may be short, of a command that is not on it", async () => {
		establishChildEnvironment(
			{
				kind: "failed",
				shell: "/bin/zsh",
				reason: { message: "it timed out.", shown: "時間切れ。" },
			},
			{ PATH: "/usr/bin:/bin" },
		);
		const short = "/bin/zsh から環境を読み取れなかった: 時間切れ。";
		expect(
			(await unanswered(command("repos", ["devhub-no-such-command"])))?.shown,
		).toContain(
			`「repos」: devhub-no-such-command を実行できません（コマンドが見つかりません。${short}`,
		);
		expect(
			(await unanswered(command("repos", ["/no/such/command"])))?.shown,
		).not.toContain(short);
	});

	it("is one whose command is a file that may not be run", async () => {
		const plain = join(root, "plain");
		await writeFile(plain, "");
		expect((await unanswered(command("repos", [plain])))?.shown).toContain(
			`「repos」: ${plain} を実行できません（権限がありません）。`,
		);
	});

	it("is one that takes longer than its timeout", async () => {
		expect(
			(await unanswered(command("slow", ["sleep", "30"], 100)))?.shown,
		).toContain("「slow」: sleep が 0.1 秒以内に終わりませんでした。");
	});

	it("is not one that has nothing", async () => {
		expect(
			await unanswered(
				directorySource("here", root),
				command("none", ["true"]),
			),
		).toBeUndefined();
	});
});

describe("a candidate's kind", () => {
	it("says which folders are worktrees, whatever the source looked for", async () => {
		// A repository's `.git` is a directory and a worktree's is a file that
		// names its record; a submodule's is a file too, and it is no worktree;
		// a plain folder has neither. The source takes every directory, so the
		// kind is read from the folder rather than from what the source asked.
		await mkdir(join(root, "repository", ".git"), { recursive: true });
		await mkdir(join(root, "worktree"), { recursive: true });
		await writeFile(
			join(root, "worktree", ".git"),
			"gitdir: ../repository/.git/worktrees/worktree\n",
		);
		await mkdir(join(root, "submodule"), { recursive: true });
		await writeFile(
			join(root, "submodule", ".git"),
			"gitdir: ../repository/.git/modules/submodule\n",
		);
		await mkdir(join(root, "plain"), { recursive: true });

		const events = await run(configWith([directorySource("all", root)]), "");
		expect(
			events
				.flatMap((event) =>
					event.kind === "candidate"
						? [{ path: event.path, worktree: event.worktree }]
						: [],
				)
				.toSorted((a, b) => a.path.localeCompare(b.path)),
		).toEqual([
			{ path: join(root, "plain"), worktree: false },
			{ path: join(root, "repository"), worktree: false },
			{ path: join(root, "submodule"), worktree: false },
			{ path: join(root, "worktree"), worktree: true },
		]);
	});
});

describe("a date source", () => {
	/**
	 * The template a daily source is configured with, under the scratch root.
	 *
	 * The root is bracketed, and that is load-bearing rather than tidiness. A
	 * template expands its tokens *everywhere* in the path — `mm` and `ss`
	 * among them — and the scratch root ends in six random characters drawn
	 * from an alphabet that contains both. Roughly one run in 130 drew a root
	 * whose suffix held a token, the expansion renamed the root out from under
	 * the folder the test had just made, and the source offered nothing. That
	 * is what `[...]` is for: the root is text that is not a date, so it is
	 * written as text that is not a date.
	 */
	const dailyTemplate = () => join(`[${root}]`, "YYYY", "MMDD");
	/** The folder that template names on `NOW`. */
	const dailyFolder = () => join(root, "2026", "0901");

	const dated = (create_if_missing: boolean): WorkspaceSource => ({
		type: "date",
		id: "daily",
		path: dailyTemplate(),
		create_if_missing,
	});
	// A day chosen so the expanded path is unmistakable in a failure message.
	//
	// Both instants are written in local time, which is the notion of "day"
	// `expandDateTemplate` states and reads (see its module comment). That is
	// what makes the expected path below a constant rather than something this
	// file would have to recompute per timezone — and it is why neither of them
	// is `Date.now()`. A test that asked the clock and a picker that asked the
	// clock are two readings, and a run that crossed midnight between them
	// failed for no reason anyone could see.
	const NOW = new Date(2026, 8, 1);
	const LAST_SECOND_OF_THE_DAY = new Date(2026, 8, 1, 23, 59, 59);

	it("offers the one folder today's date names", async () => {
		const today = dailyFolder();
		await mkdir(today, { recursive: true });

		const events = await runAt(configWith([dated(false)]), NOW);
		expect(candidates(events)).toEqual([
			{ path: today, sourceId: "daily", sourceRank: 0, missing: false },
		]);
	});

	it("still offers today's folder in the last second of the day", async () => {
		// The boundary the run is most likely to sit on, and the one where a
		// second reading of the clock would have named tomorrow: a second before
		// midnight is still today, so it is still today's folder.
		const today = dailyFolder();
		await mkdir(today, { recursive: true });

		const events = await runAt(
			configWith([dated(false)]),
			LAST_SECOND_OF_THE_DAY,
		);
		expect(candidates(events)).toEqual([
			{ path: today, sourceId: "daily", sourceRank: 0, missing: false },
		]);
	});

	it("offers a folder nothing has made yet, and says it is not there", async () => {
		// The case the source exists for: the moment a person wants today's
		// workspace is the moment before anything has made it.
		const today = dailyFolder();
		const events = await runAt(configWith([dated(true)]), NOW);
		expect(candidates(events)).toEqual([
			{ path: today, sourceId: "daily", sourceRank: 0, missing: true },
		]);
	});

	it("says nothing about a missing folder it was told not to offer", async () => {
		const events = await runAt(configWith([dated(false)]), NOW);
		expect(candidates(events)).toEqual([]);
	});

	it("runs no program and reports no failure", async () => {
		// The whole point: a default configuration cannot depend on a command
		// being installed, so a date source has nothing that can be missing.
		const events = await runAt(configWith([dated(true)]), NOW);
		expect(events.at(-1)).toMatchObject({ unanswered: undefined });
	});
});

describe("the default configuration's sources", () => {
	it("has none, because where somebody keeps projects is not guessable", () => {
		// Every default this ever had was one person's layout, and a source whose
		// root is not there *fails* rather than going quiet — so a shipped guess
		// opens a new installation's first picker onto errors about folders the
		// person has never heard of. The picker says so instead.
		expect(defaultConfig().workspace_sources).toEqual([]);
	});
});

describe("the folders a clone could go into", () => {
	it("is the parents of what the sources find, deduplicated", async () => {
		// Two projects side by side and one somewhere else: two parents, not
		// three, and the shared one named once.
		await mkdir(join(root, "code", "alpha"), { recursive: true });
		await mkdir(join(root, "code", "beta"), { recursive: true });
		await mkdir(join(root, "work", "gamma"), { recursive: true });

		const source: WorkspaceSource = aFilesystemSource({
			id: "all",
			path: root,
			min_depth: 2,
			max_depth: 2,
			kinds: ["directory"],
		});
		const { folders: parents } = await collectParentDirectories(
			configWith([source]),
		);

		expect([...parents].sort()).toEqual([
			join(root, "code"),
			join(root, "work"),
		]);
	});

	it("reads down the sources in the order Settings lists them", async () => {
		await mkdir(join(root, "second", "b"), { recursive: true });
		await mkdir(join(root, "first", "a"), { recursive: true });

		const at = (id: string, path: string): WorkspaceSource =>
			aFilesystemSource({
				id,
				path,
				min_depth: 1,
				max_depth: 1,
				kinds: ["directory"],
			});
		const { folders: parents } = await collectParentDirectories(
			configWith([
				at("one", join(root, "first")),
				at("two", join(root, "second")),
			]),
		);

		expect(parents).toEqual([join(root, "first"), join(root, "second")]);
	});

	it("is the parents of every folder, however many there are", async () => {
		expect(
			await collectParentDirectories(
				configWith([manySource("one", 1005, "/elsewhere/last")]),
			),
		).toEqual({ folders: ["/projects", "/elsewhere"], unanswered: undefined });
	});

	it("says which source did not answer, beside what the others imply", async () => {
		await mkdir(join(root, "projects", "widget"), { recursive: true });
		const { folders, unanswered } = await collectParentDirectories(
			configWith([
				directorySource("gone", join(root, "gone")),
				directorySource("here", join(root, "projects")),
			]),
		);
		expect(folders).toEqual([join(root, "projects")]);
		expect(unanswered?.shown).toContain(
			`「gone」: ${join(root, "gone")} を読めません（ファイルかフォルダがありません）。`,
		);
	});

	it("offers nothing when no source names anything", async () => {
		// What a configuration with no sources produces. The fallback to somewhere
		// a clone can actually go is the controller's, not this function's — this
		// one answers only for the sources.
		expect(await collectParentDirectories(configWith([]))).toEqual({
			folders: [],
			unanswered: undefined,
		});
	});
});

describe("a search that is cancelled", () => {
	it("kills a command source that is still running", async () => {
		// A command source is trusted to name paths and never to be fast, and the
		// flag the walk checks between directories is invisible to a child
		// process. Before this, cancelling the search left the process running:
		// the dialog was gone and something was still going on behind it.
		const source: WorkspaceSource = {
			type: "command",
			id: "slow",
			// Long enough that it cannot have exited on its own, and bounded so a
			// failing test leaves nothing behind.
			command: ["sleep", "30"],
			timeout_ms: 30_000,
		};

		let exited: number | undefined;
		const started = Date.now();
		const done = new Promise<void>((resolve) => {
			const cancel = startWorkspacePicker(
				configWith([source]),
				"",
				"cancel-test",
				(event: WorkspacePickerEvent) => {
					if (event.kind === "completed" || event.kind === "cancelled") {
						exited = Date.now() - started;
						resolve();
					}
				},
			);
			// Once the child is certainly spawned, stop caring about it.
			setTimeout(cancel, 100);
		});

		await done;
		// The run ends when the child is killed, not when `sleep` would have
		// finished: it is the kill that is being tested, and a timeout expiring
		// would prove nothing about cancellation.
		expect(exited).toBeLessThan(5_000);
	});
});

describe("the folders a clone could go into", () => {
	it("stops when the question it answers is abandoned", async () => {
		// The clone sheet's "Choose the folder…" step waits on this, and a source
		// that is a command can hang. Before this the walk could not be stopped
		// at all, and a run that *was* cancelled resolved never — a promise the
		// sheet held for the life of the window.
		const source: WorkspaceSource = {
			type: "command",
			id: "slow",
			command: ["sleep", "30"],
			timeout_ms: 30_000,
		};
		const cancel = new CancellationToken();
		const started = Date.now();
		const walk = collectParentDirectories(configWith([source]), cancel);
		setTimeout(() => {
			cancel.cancel();
		}, 100);

		// It refuses rather than answering: the parents found so far are a prefix
		// of the real list with nothing marking them as one, so a short list
		// would look exactly like a complete one.
		await expect(walk).rejects.toThrow();
		expect(Date.now() - started).toBeLessThan(5_000);
	});

	it("still answers normally when nothing cancels it", async () => {
		await mkdir(join(root, "projects", "widget"), { recursive: true });
		const { folders: parents } = await collectParentDirectories(
			configWith([directorySource("one", join(root, "projects"))]),
			new CancellationToken(),
		);
		expect(parents).toEqual([join(root, "projects")]);
	});
});

describe("a path typed", () => {
	const rows = async (query: string) =>
		(await run(configWith([]), `${root}${query}`)).flatMap((event) =>
			event.kind === "candidate"
				? [
						// As a person writes it: from `~` where the checkout is in the home.
						event.written.replace(abbreviateHome(root, homedir()), "") +
							(event.missing
								? ` (made for ${String(event.forQuery).replace(root, "")})`
								: ""),
					]
				: [],
		);

	beforeEach(async () => {
		await mkdir(join(root, "work/alpha/src"), { recursive: true });
		await mkdir(join(root, "work/Alto"), { recursive: true });
		await mkdir(join(root, "work/.hidden"), { recursive: true });
		await writeFile(join(root, "work/album.txt"), "");
	});

	it("lists the folders it can still become, and offers to make what is not there", async () => {
		expect(await rows("/work/al")).toEqual([
			"/work/alpha",
			"/work/Alto",
			"/work/al (made for /work/al)",
		]);
		expect(await rows("/work/.h")).toEqual([
			"/work/.hidden",
			"/work/.h (made for /work/.h)",
		]);
	});

	it("is a folder that is there first, with the folders in it after its slash", async () => {
		expect(await rows("/work/alpha")).toEqual(["/work/alpha"]);
		expect(await rows("/work/")).toEqual([
			"/work",
			"/work/alpha",
			"/work/Alto",
		]);
	});

	it("offers nothing for a file's path", async () => {
		expect(await rows("/work/album.txt")).toEqual([]);
	});
});
