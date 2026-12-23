import { needs } from "../../model/needs.testKit.js";
import { sessionId } from "../../model/ids.js";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { STATE_SCHEMA_VERSION } from "../../model/stateRecord.js";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppModel } from "../../model/appModel.js";
import { applySnapshot, hydrateModel } from "../../model/stateProjection.js";
import { StateError } from "../../model/stateReading.js";
import {
	freshState,
	endedCleanly,
	markStarting,
} from "../../model/stateRecord.js";
import { LAYOUT_RESET_NOTICE } from "../../model/stateMigrations.js";
import { JsonStateStore } from "./stateStore.js";
import { oldState } from "./written.testKit.js";
import {
	makeScratchDir,
	removeScratchDir,
	lacksPermissions,
} from "../../model/scratch.testKit.js";
import { localWorkspace } from "../../model/workspaces.testKit.js";
import {
	today,
	WS_A,
	AG_A,
	AG_B,
	codex,
	emptied,
	populatedModel,
	stateFromSnapshot,
} from "../../model/state.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

describe("shutdown metadata", () => {
	it("marks a launch unclean and a shutdown clean again", () => {
		const state = freshState();
		markStarting(state);
		expect(state.shutdown).toEqual({ clean: false, launch_generation: 1 });
		state.shutdown = endedCleanly(state.shutdown);
		expect(state.shutdown).toEqual({ clean: true, launch_generation: 1 });
	});
});

describe("store", () => {
	let directory: string;
	let path: string;

	beforeEach(() => {
		directory = makeScratchDir("state");
		path = join(directory, "state.json");
	});

	afterEach(() => {
		removeScratchDir(directory);
	});

	it("returns a fresh state when there is no file", async () => {
		const load = await new JsonStateStore(path).loadState();
		expect(load.metadata.origin).toBe("fresh");
		expect(load.metadata.recoveryReason).toBe("missing");
		expect(load.state).toEqual(freshState());
	});

	/**
	 * Every key in its place, every one that may be absent there once: a key
	 * that moves, goes or is written where it was not changes this text.
	 */
	const WHOLE_FILE = `${JSON.stringify(
		{
			schema_version: STATE_SCHEMA_VERSION,
			workspaces: [
				{
					workspace_id: WS_A,
					canonical_path: "/dev/a",
					location: { kind: "ssh", host: "build.example.com" },
					last_agent_id: AG_A,
					managed: true,
					pinned: false,
					container: {
						ref: { by: "compose", project: "api", service: "web" },
						user: "dev",
						started_id: "0123456789ab",
					},
					lifecycle: { kind: "available" },
					agents: [
						{
							agent_id: AG_A,
							workspace_id: WS_A,
							profile_id: "codex",
							profile_kind: "codex",
							profile_display_name: "Codex",
							profile_command: "codex",
							profile_args: ["--model", "example-model"],
							profile_env: { EXAMPLE: "1" },
							profile_secret_env: { EXAMPLE_KEY: "devhub://local/example" },
							profile_chosen_model: "example-model",
							profile_bare: true,
							ordinal: 1,
							temporary_name: "Investigator",
							meta: { task: "example" },
							managed: true,
							unread: "waiting",
						},
						{
							agent_id: AG_B,
							workspace_id: WS_A,
							profile_id: "codex",
							profile_kind: "codex",
							profile_display_name: "Codex",
							ordinal: 2,
							not_started: {
								extra_args: ["--example"],
								resume: "session",
								model: { name: "example-model", chosen: true },
							},
						},
					],
				},
			],
			session_machines: ["local", "ssh:build.example.com"],
			recently_closed: [],
			session_names: [],
			agent_aliases: [],
			removed_worktrees: [],
			navigation: { context: { kind: "agent", agent_id: AG_A } },
			sidebar: { width: 300, collapsed: true, order: [WS_A] },
			terminal: { zoom_percent: 100 },
			smart_buttons: { gui: { anchored: "side", along: 12 } },
			tmux: { effective_socket_name: "devhub" },
			shutdown: { clean: true, launch_generation: 7 },
		},
		undefined,
		2,
	)}\n`;

	it("writes a file it read as it was, byte for byte", async () => {
		await writeFile(path, WHOLE_FILE, { mode: 0o600 });
		const store = new JsonStateStore(path);
		const load = await store.loadState();
		expect(load.metadata.corruptionDetail).toBeUndefined();
		await store.saveState(load.state);
		expect(await readFile(path, "utf8")).toBe(WHOLE_FILE);
	});

	/**
	 * The whole of what a DevHub of version 16 wrote, as it wrote it: nothing in
	 * it is refused, mended or set aside, and what is written next is today's. The
	 * Agent it says no CLI of has its profile's.
	 */
	it("goes on from the whole file of version 16", async () => {
		const file = oldState("whole");
		await writeFile(path, JSON.stringify(file), { mode: 0o600 });

		const store = new JsonStateStore(path, [codex]);
		const load = await store.loadState();
		expect(load.metadata.origin).toBe("primary");
		expect(load.metadata.corruptionDetail).toBeUndefined();
		expect(load.metadata.mended).toBeUndefined();
		await store.saveState(load.state);
		expect(await readFile(path, "utf8")).toBe(WHOLE_FILE);
	});

	it("round-trips a save and a load", async () => {
		const store = new JsonStateStore(path);
		const state = stateFromSnapshot(populatedModel().snapshot());
		await store.saveState(state);
		const load = await store.loadState();
		expect(load.metadata.origin).toBe("primary");
		expect(load.state).toEqual(state);
	});

	it("ignores an editor_view an older DevHub wrote, and writes none", async () => {
		const store = new JsonStateStore(path);
		await store.saveState(stateFromSnapshot(populatedModel().snapshot()));
		const raw = JSON.parse(await readFile(path, "utf8")) as {
			workspaces: Record<string, unknown>[];
		};
		raw.workspaces[0]!["editor_view"] = "terminal";
		await writeFile(path, JSON.stringify(raw));
		const restored = hydrateModel(
			(await new JsonStateStore(path).loadState()).state,
			today(),
		);
		expect(restored.snapshot().workspaces).toHaveLength(2);
		expect(
			JSON.stringify(stateFromSnapshot(restored.snapshot())),
		).not.toContain("editor_view");
	});

	it("ignores a repository_id an older DevHub wrote, and writes none", async () => {
		const store = new JsonStateStore(path);
		await store.saveState(stateFromSnapshot(populatedModel().snapshot()));
		const raw = JSON.parse(await readFile(path, "utf8")) as {
			workspaces: Record<string, unknown>[];
		};
		raw.workspaces[0]!["repository_id"] =
			"550e8400-e29b-41d4-a716-4466554400d0";
		await writeFile(path, JSON.stringify(raw));
		const load = await new JsonStateStore(path).loadState();
		expect(load.metadata.origin).toBe("primary");
		const restored = hydrateModel(load.state, today());
		expect(restored.snapshot().workspaces).toHaveLength(2);
		expect(
			JSON.stringify(stateFromSnapshot(restored.snapshot())),
		).not.toContain("repository_id");
	});

	it("reads back a name a person gave, from the file", async () => {
		const store = new JsonStateStore(path);
		const model = populatedModel();
		model.renameAgent(AG_A, "Investigator");
		await store.saveState(stateFromSnapshot(model.snapshot()));
		const load = await store.loadState();
		expect(load.state.workspaces[0]!.agents[0]!.temporary_name).toBe(
			"Investigator",
		);
		expect(
			hydrateModel(load.state, today()).snapshot().workspaces[0]!.agents[0]!
				.named,
		).toBe(true);
	});

	it("keeps a backup of the last file that parsed", async () => {
		const store = new JsonStateStore(path);
		const first = stateFromSnapshot(populatedModel().snapshot());
		await store.saveState(first);
		await store.saveState(emptied(first));
		const backup: unknown = JSON.parse(
			await readFile(store.backupPath, "utf8"),
		);
		expect(backup).toEqual(first);
	});

	it("quarantines a corrupt primary and recovers from the backup", async () => {
		const store = new JsonStateStore(path);
		const good = stateFromSnapshot(populatedModel().snapshot());
		await store.saveState(good);
		await store.saveState(emptied(good));
		await writeFile(path, "{ not json", { mode: 0o600 });
		const load = await store.loadState();
		expect(load.metadata.origin).toBe("backup");
		expect(load.metadata.recoveryReason).toBe("corrupt_primary");
		expect(load.metadata.setAside).toEqual([`${path}.corrupt`]);
		expect(await readFile(`${path}.corrupt`, "utf8")).toBe("{ not json");
		expect(load.state).toEqual(good);
	});

	it("says every file it set aside, and none for a first run", async () => {
		const store = new JsonStateStore(path);
		expect((await store.loadState()).metadata.setAside).toEqual([]);
		await writeFile(path, "{ not json", { mode: 0o600 });
		await writeFile(store.backupPath, "{ nor this", { mode: 0o600 });
		const { origin, setAside } = (await store.loadState()).metadata;
		expect(origin).toBe("fresh");
		expect(setAside).toEqual([
			`${path}.corrupt`,
			`${store.backupPath}.corrupt`,
		]);
	});

	it("never sets a file aside over one an earlier start set aside", async () => {
		const store = new JsonStateStore(path);
		await writeFile(path, "{ first", { mode: 0o600 });
		await store.loadState();
		await writeFile(path, "{ second", { mode: 0o600 });
		await store.loadState();
		expect(await readFile(`${path}.corrupt`, "utf8")).toBe("{ first");
		expect(await readFile(`${path}.corrupt.1`, "utf8")).toBe("{ second");
	});

	it(
		"refuses the load, and leaves the file, when it cannot be set aside",
		needs(lacksPermissions),
		async () => {
			await writeFile(path, "{ not json", { mode: 0o600 });
			await chmod(directory, 0o500);
			try {
				await expect(new JsonStateStore(path).loadState()).rejects.toThrow(
					StateError,
				);
			} finally {
				await chmod(directory, 0o700);
			}
			expect(await readFile(path, "utf8")).toBe("{ not json");
		},
	);

	it(
		"names the file and the reason when a save cannot be written",
		needs(lacksPermissions),
		async () => {
			const store = new JsonStateStore(join(directory, "locked", "state.json"));
			await chmod(directory, 0o500);
			try {
				await store.saveState(freshState());
				throw new Error("the save should not have succeeded");
			} catch (error) {
				expect(error).toBeInstanceOf(StateError);
				const described = (error as StateError).describe();
				// What the person reads has to be enough to go and look: which file,
				// and what the operating system said about it.
				expect(described).toContain("state.json");
				expect(described).toMatch(/permission|could not be written/);
				expect(described).toContain("EACCES");
			} finally {
				await chmod(directory, 0o700);
			}
		},
	);

	it("refuses a state file from a newer schema", async () => {
		await writeFile(path, JSON.stringify({ schema_version: 99 }), {
			mode: 0o600,
		});
		await expect(new JsonStateStore(path).loadState()).rejects.toThrow(
			StateError,
		);
	});

	it("sets a file of a version no DevHub writes aside whole, says which, and reads the backup", async () => {
		const between = JSON.stringify({
			...oldState("whole"),
			schema_version: 19,
		});
		await writeFile(path, between, { mode: 0o600 });
		await writeFile(`${path}.bak`, WHOLE_FILE, { mode: 0o600 });
		const { state, metadata } = await new JsonStateStore(path).loadState();
		expect(metadata.origin).toBe("backup");
		expect(metadata.corruptionDetail).toContain("schema_version is 19");
		expect(await readFile(metadata.setAside[0]!, "utf8")).toBe(between);
		expect(`${JSON.stringify(state, undefined, 2)}\n`).toBe(WHOLE_FILE);
		expect(await readFile(`${path}.bak`, "utf8")).toBe(WHOLE_FILE);
	});

	it("refuses a world-readable state file rather than trusting it", async () => {
		await writeFile(path, JSON.stringify(freshState()), { mode: 0o600 });
		await chmod(path, 0o644);
		await expect(new JsonStateStore(path).loadState()).rejects.toThrow(
			StateError,
		);
	});

	it("brings the rail back exactly as it was left", async () => {
		const store = new JsonStateStore(path);
		await store.saveState({
			...freshState(),
			sidebar: { width: 321, collapsed: true, order: [] },
		});

		const load = await store.loadState();
		const model = hydrateModel(load.state, today());
		// Both facts, because there are two: the rail is what is on screen, and
		// the width is what it goes back to.
		expect(model.snapshot().sidebar).toEqual({ width: 321, collapsed: true });
	});
});

describe("what was closed, across a restart", () => {
	const closedAgent = {
		kind: "agent" as const,
		closed_at: 1_700_000_000_000,
		place: { kind: "local" as const, path: "/src/app" },
		agent: {
			profile_id: "claude",
			profile_kind: "claude" as const,
			display_name: "Reviewer",
			named: true,
			session: sessionId("0b6f4c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e"),
		},
	};

	it("loads a file written before it existed as nothing closed", async () => {
		const directory = makeScratchDir("state");
		const path = join(directory, "state.json");
		const document = JSON.parse(JSON.stringify(freshState())) as Record<
			string,
			unknown
		>;
		delete document["recently_closed"];
		await writeFile(path, JSON.stringify(document), { mode: 0o600 });
		const load = await new JsonStateStore(path).loadState();
		expect(load.metadata.origin).toBe("primary");
		expect(load.state.recently_closed).toEqual([]);
		removeScratchDir(directory);
	});

	it("keeps the worktrees DevHub removed across a save, a load and a snapshot; a file from before has none", async () => {
		const directory = makeScratchDir("state");
		const path = join(directory, "state.json");
		const state = freshState();
		state.removed_worktrees = [
			{
				machine: THIS_MACHINE,
				repository: "/work/app",
				path: "/work/named",
				branch: "feat/x",
			},
		];
		const store = new JsonStateStore(path);
		await store.saveState(state);
		const load = await store.loadState();
		expect(load.state.removed_worktrees).toEqual(state.removed_worktrees);
		expect(
			applySnapshot(load.state, populatedModel().snapshot()).removed_worktrees,
		).toEqual(state.removed_worktrees);

		const document = JSON.parse(JSON.stringify(freshState())) as Record<
			string,
			unknown
		>;
		delete document["removed_worktrees"];
		await writeFile(path, JSON.stringify(document), { mode: 0o600 });
		const before = await new JsonStateStore(path).loadState();
		expect(before.metadata.origin).toBe("primary");
		expect(before.state.removed_worktrees).toEqual([]);
		removeScratchDir(directory);
	});

	it("leaves out an arrangement written in the old words, and tells the person once", async () => {
		const directory = makeScratchDir("state");
		const path = join(directory, "state.json");
		const document = JSON.parse(
			JSON.stringify(stateFromSnapshot(populatedModel().snapshot())),
		) as { workspaces: Record<string, unknown>[] };
		// As it was written before panes and pages had these names.
		document.workspaces[0]!["terminal_layout"] = {
			tabs: [
				{
					root: {
						kind: "split",
						axis: "row",
						children: [
							{
								node: { kind: "resident", id: "rterm0001", of: "terminal" },
								weight: 1,
							},
							{
								node: {
									kind: "resident",
									id: "ragent001",
									of: "agent",
									subject: "a-1",
								},
								weight: 1,
							},
						],
					},
					focused: "rterm0001",
				},
			],
			active: 0,
		};
		await writeFile(path, JSON.stringify(document), { mode: 0o600 });
		const load = await new JsonStateStore(path).loadState();
		// The same path as any arrangement that does not read: the file loads,
		// the arrangement is left out (what runs comes back as tabs, `takeIn`).
		expect(load.metadata.origin).toBe("primary");
		expect(load.state.workspaces[0]?.terminal_layout).toBeUndefined();
		expect(load.metadata.migrationNotes).toEqual([LAYOUT_RESET_NOTICE]);
		expect(LAYOUT_RESET_NOTICE).toMatch(/^[^A-Za-z]+。$/u);
		// Said once: the file as it is written again says nothing.
		await new JsonStateStore(path).saveState(load.state);
		expect(
			(await new JsonStateStore(path).loadState()).metadata.migrationNotes,
		).toEqual([]);
		removeScratchDir(directory);
	});

	it("keeps the names sessions' Agents were given, and loads a file without them as none", async () => {
		const directory = makeScratchDir("state");
		const path = join(directory, "state.json");
		const store = new JsonStateStore(path);
		const state = freshState();
		state.session_names = [
			{
				kind: "claude",
				session: sessionId("s-1"),
				name: "Docs",
				at: 1_700_000_000_000,
			},
		];
		await store.saveState(state);
		const load = await new JsonStateStore(path).loadState();
		expect(load.state.session_names).toEqual(state.session_names);
		const model = new AppModel(localWorkspace("/scratch", WS_A));
		expect(applySnapshot(load.state, model.snapshot()).session_names).toEqual(
			state.session_names,
		);
		const document = JSON.parse(JSON.stringify(freshState())) as Record<
			string,
			unknown
		>;
		delete document["session_names"];
		await writeFile(path, JSON.stringify(document), { mode: 0o600 });
		expect(
			(await new JsonStateStore(path).loadState()).state.session_names,
		).toEqual([]);
		removeScratchDir(directory);
	});

	it("writes the stack and reads it back, and a re-projection keeps it", async () => {
		const directory = makeScratchDir("state");
		const path = join(directory, "state.json");
		const store = new JsonStateStore(path);
		const state = freshState();
		state.recently_closed = [
			closedAgent,
			{
				kind: "workspace",
				closed_at: 1_699_999_000_000,
				place: {
					kind: "ssh",
					host: "build.example.com",
					path: "/srv/api",
				},
				agents: [
					{
						profile_id: "codex",
						profile_kind: "codex",
						display_name: "Codex 1",
					},
				],
			},
			{
				kind: "workspace",
				closed_at: 1_699_999_500_000,
				place: { kind: "local", path: "/Users/d/src/app-feat" },
				agents: [],
				worktree: { repository: "/Users/d/src/app", branch: "feat" },
			},
		];
		await store.saveState(state);
		const load = await new JsonStateStore(path).loadState();
		expect(load.state.recently_closed).toEqual(state.recently_closed);
		// Main owns it, as it owns `session_machines`: projecting the model over
		// the state does not drop it.
		const model = new AppModel(localWorkspace("/scratch", WS_A));
		expect(applySnapshot(load.state, model.snapshot()).recently_closed).toEqual(
			state.recently_closed,
		);
		removeScratchDir(directory);
	});

	it("leaves out an entry that does not read rather than refusing the file", async () => {
		const directory = makeScratchDir("state");
		const path = join(directory, "state.json");
		const document = JSON.parse(JSON.stringify(freshState())) as Record<
			string,
			unknown
		>;
		document["recently_closed"] = [
			{ kind: "agent", closed_at: "yesterday", place: closedAgent.place },
			{ kind: "folder", closed_at: 1, place: closedAgent.place },
			{
				...closedAgent,
				agent: { ...closedAgent.agent, session: "--dangerously" },
			},
			closedAgent,
		];
		await writeFile(path, JSON.stringify(document), { mode: 0o600 });
		const load = await new JsonStateStore(path).loadState();
		expect(load.metadata.origin).toBe("primary");
		expect(load.state.recently_closed).toEqual([closedAgent]);
		expect(load.metadata.mended?.mends.map((one) => one.what)).toEqual([
			"最近閉じたものの 1 件",
			"最近閉じたものの 1 件",
			"最近閉じたものの 1 件",
		]);
		removeScratchDir(directory);
	});
});
