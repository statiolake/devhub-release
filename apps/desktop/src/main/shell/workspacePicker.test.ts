/**
 * Main's half of the ordering: each candidate says which source named it, by
 * its place in `workspace_sources`, and the sheet sorts by that.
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
	collectParentDirectories,
	type PickerQuery,
	startWorkspacePicker,
} from "./workspacePicker.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	establishChildEnvironment,
	resetChildEnvironmentForTests,
} from "./loginEnvironment.js";
import { makeTempDir } from "../../model/temp.testKit.js";

let root: string;

beforeEach(() => {
	root = makeTempDir("picker-");
});

afterEach(() => {
	vi.unstubAllEnvs();
	resetChildEnvironmentForTests();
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

function command(
	id: string,
	argv: readonly string[],
	timeout_ms = 30_000,
): WorkspaceSource {
	return { type: "command", id, command: [...argv], timeout_ms };
}

/** Names `/projects/p1` and on to `count`, then `after`. */
function manySource(
	id: string,
	count: number,
	...after: readonly string[]
): WorkspaceSource {
	return command(id, [
		"sh",
		"-c",
		[
			`seq -f /projects/p%g ${String(count)}`,
			...after.map((path) => `echo ${path}`),
		].join("; "),
	]);
}

function run(
	config: Config,
	query: PickerQuery,
	now = new Date(),
): Promise<WorkspacePickerEvent[]> {
	return new Promise((resolve) => {
		const events: WorkspacePickerEvent[] = [];
		startWorkspacePicker(
			config,
			query,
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
		// The same root twice. If the second offer were dropped, the source that won
		// a race would have the path, and one search would order its results
		// differently from run to run.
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
		// Another user's home on PATH: the system then says EACCES of a name that is
		// nowhere on it (for root, who may search it, ENOENT).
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
		// A repository's `.git` is a directory; a worktree's and a submodule's are
		// files. The source takes every directory, so the kind is not from what it
		// asked.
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
	 * The root is bracketed because a template expands its tokens everywhere in
	 * the path, `mm` and `ss` among them, and the scratch root ends in six random
	 * characters that may hold one: about one run in 130 did.
	 */
	const dailyTemplate = () => join(`[${root}]`, "YYYY", "MMDD");
	const dailyFolder = () => join(root, "2026", "0901");

	const dated = (create_if_missing: boolean): WorkspaceSource => ({
		type: "date",
		id: "daily",
		path: dailyTemplate(),
		create_if_missing,
	});
	const NOW = new Date(2026, 8, 1);
	const LAST_SECOND_OF_THE_DAY = new Date(2026, 8, 1, 23, 59, 59);

	it("offers the one folder today's date names", async () => {
		const today = dailyFolder();
		await mkdir(today, { recursive: true });

		const events = await run(configWith([dated(false)]), "", NOW);
		expect(candidates(events)).toEqual([
			{ path: today, sourceId: "daily", sourceRank: 0, missing: false },
		]);
	});

	it("still offers today's folder in the last second of the day", async () => {
		const today = dailyFolder();
		await mkdir(today, { recursive: true });

		const events = await run(
			configWith([dated(false)]),
			"",
			LAST_SECOND_OF_THE_DAY,
		);
		expect(candidates(events)).toEqual([
			{ path: today, sourceId: "daily", sourceRank: 0, missing: false },
		]);
	});

	it("offers a folder nothing has made yet, and says it is not there", async () => {
		const today = dailyFolder();
		const events = await run(configWith([dated(true)]), "", NOW);
		expect(candidates(events)).toEqual([
			{ path: today, sourceId: "daily", sourceRank: 0, missing: true },
		]);
	});

	it("says nothing about a missing folder it was told not to offer", async () => {
		const events = await run(configWith([dated(false)]), "", NOW);
		expect(candidates(events)).toEqual([]);
	});

	it("runs no program and reports no failure", async () => {
		const events = await run(configWith([dated(true)]), "", NOW);
		expect(events.at(-1)).toMatchObject({ unanswered: undefined });
	});
});

describe("the default configuration's sources", () => {
	it("has none, because where somebody keeps projects is not guessable", () => {
		expect(defaultConfig().workspace_sources).toEqual([]);
	});
});

describe("the folders a clone could go into", () => {
	it("is the parents of what the sources find, deduplicated", async () => {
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

		const { folders: parents } = await collectParentDirectories(
			configWith([
				directorySource("one", join(root, "first")),
				directorySource("two", join(root, "second")),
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
		expect(await collectParentDirectories(configWith([]))).toEqual({
			folders: [],
			unanswered: undefined,
		});
	});
});

describe("a search that is cancelled", () => {
	/** It cannot have ended by itself, and leaves nothing behind for long. */
	const slow = command("slow", ["sleep", "30"]);
	/** By the kill, not by `sleep` or the timeout. */
	const KILLED_WITHIN_MS = 5_000;

	it("kills a command source that is still running", async () => {
		const started = Date.now();
		await new Promise<void>((resolve) => {
			const cancel = startWorkspacePicker(
				configWith([slow]),
				"",
				"cancel-test",
				(event) => {
					if (event.kind === "completed" || event.kind === "cancelled")
						resolve();
				},
			);
			setTimeout(cancel, 100);
		});
		expect(Date.now() - started).toBeLessThan(KILLED_WITHIN_MS);
	});

	it("ends a question that needs every folder with a refusal", async () => {
		const cancel = new CancellationToken();
		const started = Date.now();
		const walk = collectParentDirectories(configWith([slow]), cancel);
		setTimeout(() => {
			cancel.cancel();
		}, 100);
		await expect(walk).rejects.toThrow();
		expect(Date.now() - started).toBeLessThan(KILLED_WITHIN_MS);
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
