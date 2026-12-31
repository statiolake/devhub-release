import { anAgentProfileId } from "../../model/ids.testKit.js";
import { codex } from "../../model/agents.testKit.js";
import { needs } from "../../model/needs.testKit.js";
import { sessionId } from "../../model/ids.js";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { STATE_SCHEMA_VERSION } from "../../model/stateRecord.js";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AppModel } from "../../model/appModel.js";
import { applySnapshot, hydrateModel } from "../../model/stateProjection.js";
import { StateError } from "../../model/stateReading.js";
import {
	freshState,
	endedCleanly,
	markStarting,
} from "../../model/stateRecord.js";
import { scratchStateFile } from "../../model/stateFile.testKit.js";
import { JsonStateStore } from "./stateStore.js";
import { oldState } from "./written.testKit.js";
import { lacksPermissions } from "../../model/scratch.testKit.js";
import { localWorkspace } from "../../model/workspaces.testKit.js";
import {
	today,
	WS_A,
	AG_A,
	AG_B,
	emptied,
	populatedModel,
	stateFromSnapshot,
	freshDocument,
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

const stateFile = scratchStateFile();

describe("store", () => {
	it("returns a fresh state when there is no file", async () => {
		const load = await stateFile.store().loadState();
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
			agent_aliases: [],
			removed_worktrees: [],
			navigation: { context: { kind: "agent", agent_id: AG_A } },
			sidebar: { width: 300, collapsed: true, order: [WS_A] },
			terminal: { zoom_percent: 100 },
			smart_buttons: { gui: { kind: "anchored", edge: "side", along: 12 } },
			tmux: { effective_socket_name: "devhub" },
			shutdown: { clean: true, launch_generation: 7 },
		},
		undefined,
		2,
	)}\n`;

	it("writes a file it read as it was, byte for byte", async () => {
		await stateFile.write(WHOLE_FILE);
		const store = stateFile.store();
		const load = await store.loadState();
		expect(load.metadata.corruptionDetail).toBeUndefined();
		await store.saveState(load.state);
		expect(await readFile(stateFile.path, "utf8")).toBe(WHOLE_FILE);
	});

	/** The Agent it says no CLI of has its profile's. */
	it("goes on from the whole file of version 16", async () => {
		const file = oldState("whole");
		await stateFile.write(JSON.stringify(file));

		const store = stateFile.store([codex]);
		const load = await store.loadState();
		expect(load.metadata.origin).toBe("primary");
		expect(load.metadata.corruptionDetail).toBeUndefined();
		expect(load.metadata.mended).toBeUndefined();
		await store.saveState(load.state);
		expect(await readFile(stateFile.path, "utf8")).toBe(WHOLE_FILE);
	});

	it("round-trips a save and a load", async () => {
		const store = stateFile.store();
		const state = stateFromSnapshot(populatedModel().snapshot());
		await store.saveState(state);
		const load = await store.loadState();
		expect(load.metadata.origin).toBe("primary");
		expect(load.state).toEqual(state);
	});

	it("ignores an editor_view an older DevHub wrote, and writes none", async () => {
		const store = stateFile.store();
		await store.saveState(stateFromSnapshot(populatedModel().snapshot()));
		const raw = JSON.parse(await readFile(stateFile.path, "utf8")) as {
			workspaces: Record<string, unknown>[];
		};
		raw.workspaces[0]!["editor_view"] = "terminal";
		await stateFile.write(JSON.stringify(raw));
		const restored = hydrateModel(
			(await stateFile.store().loadState()).state,
			today(),
		);
		expect(restored.snapshot().workspaces).toHaveLength(2);
		expect(
			JSON.stringify(stateFromSnapshot(restored.snapshot())),
		).not.toContain("editor_view");
	});

	it("ignores a repository_id an older DevHub wrote, and writes none", async () => {
		const store = stateFile.store();
		await store.saveState(stateFromSnapshot(populatedModel().snapshot()));
		const raw = JSON.parse(await readFile(stateFile.path, "utf8")) as {
			workspaces: Record<string, unknown>[];
		};
		raw.workspaces[0]!["repository_id"] =
			"550e8400-e29b-41d4-a716-4466554400d0";
		const load = await stateFile.loadedFrom(raw);
		expect(load.metadata.origin).toBe("primary");
		const restored = hydrateModel(load.state, today());
		expect(restored.snapshot().workspaces).toHaveLength(2);
		expect(
			JSON.stringify(stateFromSnapshot(restored.snapshot())),
		).not.toContain("repository_id");
	});

	it("reads back a name a person gave, from the file", async () => {
		const store = stateFile.store();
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
		const store = stateFile.store();
		const first = stateFromSnapshot(populatedModel().snapshot());
		await store.saveState(first);
		await store.saveState(emptied(first));
		const backup: unknown = JSON.parse(
			await readFile(store.backupPath, "utf8"),
		);
		expect(backup).toEqual(first);
	});

	it("quarantines a corrupt primary and recovers from the backup", async () => {
		const store = stateFile.store();
		const good = stateFromSnapshot(populatedModel().snapshot());
		await store.saveState(good);
		await store.saveState(emptied(good));
		await stateFile.write("{ not json");
		const load = await store.loadState();
		expect(load.metadata.origin).toBe("backup");
		expect(load.metadata.recoveryReason).toBe("corrupt_primary");
		expect(load.metadata.setAside).toEqual([`${stateFile.path}.corrupt`]);
		expect(await readFile(`${stateFile.path}.corrupt`, "utf8")).toBe(
			"{ not json",
		);
		expect(load.state).toEqual(good);
	});

	it("says every file it set aside, and none for a first run", async () => {
		const store = stateFile.store();
		expect((await store.loadState()).metadata.setAside).toEqual([]);
		await stateFile.write("{ not json");
		await writeFile(store.backupPath, "{ nor this", { mode: 0o600 });
		const { origin, setAside } = (await store.loadState()).metadata;
		expect(origin).toBe("fresh");
		expect(setAside).toEqual([
			`${stateFile.path}.corrupt`,
			`${store.backupPath}.corrupt`,
		]);
	});

	it("never sets a file aside over one an earlier start set aside", async () => {
		const store = stateFile.store();
		await stateFile.write("{ first");
		await store.loadState();
		await stateFile.write("{ second");
		await store.loadState();
		expect(await readFile(`${stateFile.path}.corrupt`, "utf8")).toBe("{ first");
		expect(await readFile(`${stateFile.path}.corrupt.1`, "utf8")).toBe(
			"{ second",
		);
	});

	it(
		"refuses the load, and leaves the file, when it cannot be set aside",
		needs(lacksPermissions),
		async () => {
			await stateFile.write("{ not json");
			await chmod(stateFile.directory, 0o500);
			try {
				await expect(stateFile.store().loadState()).rejects.toThrow(StateError);
			} finally {
				await chmod(stateFile.directory, 0o700);
			}
			expect(await readFile(stateFile.path, "utf8")).toBe("{ not json");
		},
	);

	it(
		"names the file and the reason when a save cannot be written",
		needs(lacksPermissions),
		async () => {
			const store = new JsonStateStore(
				join(stateFile.directory, "locked", "state.json"),
			);
			await chmod(stateFile.directory, 0o500);
			try {
				await store.saveState(freshState());
				throw new Error("the save should not have succeeded");
			} catch (error) {
				expect(error).toBeInstanceOf(StateError);
				const described = (error as StateError).describe();
				// What the person reads has to be enough to go and look: which file,
				// and what the operating system said about it.
				expect(described).toContain("state.json");
				expect(described).toMatch(/権限|読み書きできませんでした/);
				expect(described).toContain("EACCES");
			} finally {
				await chmod(stateFile.directory, 0o700);
			}
		},
	);

	it("refuses a state file from a newer schema", async () => {
		await stateFile.write(JSON.stringify({ schema_version: 99 }));
		await expect(stateFile.store().loadState()).rejects.toThrow(StateError);
	});

	it("sets a file of a version no DevHub writes aside whole, says which, and reads the backup", async () => {
		const between = JSON.stringify({
			...oldState("whole"),
			schema_version: 19,
		});
		await stateFile.write(between);
		await writeFile(`${stateFile.path}.bak`, WHOLE_FILE, { mode: 0o600 });
		const { state, metadata } = await stateFile.store().loadState();
		expect(metadata.origin).toBe("backup");
		expect(metadata.corruptionDetail).toContain("schema_version is 19");
		expect(await readFile(metadata.setAside[0]!, "utf8")).toBe(between);
		expect(`${JSON.stringify(state, undefined, 2)}\n`).toBe(WHOLE_FILE);
		expect(await readFile(`${stateFile.path}.bak`, "utf8")).toBe(WHOLE_FILE);
	});

	it("refuses a world-readable state file rather than trusting it", async () => {
		await stateFile.write(JSON.stringify(freshState()));
		await chmod(stateFile.path, 0o644);
		await expect(stateFile.store().loadState()).rejects.toThrow(StateError);
	});

	it("brings the rail back exactly as it was left", async () => {
		const store = stateFile.store();
		await store.saveState({
			...freshState(),
			sidebar: { width: 321, collapsed: true, order: [] },
		});

		const load = await store.loadState();
		const model = hydrateModel(load.state, today());
		// The width too, which is what a collapsed rail goes back to.
		expect(model.snapshot().sidebar).toEqual({ width: 321, collapsed: true });
	});
});

describe("what was closed, across a restart", () => {
	const closedAgent = {
		kind: "agent" as const,
		closed_at: 1_700_000_000_000,
		place: { kind: "local" as const, path: "/src/app" },
		agent: {
			profile_id: anAgentProfileId("claude"),
			profile_kind: "claude" as const,
			display_name: "Reviewer",
			named: true,
			session: sessionId("0b6f4c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e"),
		},
	};

	it("loads a file written before it existed as nothing closed", async () => {
		const document = freshDocument();
		delete document["recently_closed"];
		const load = await stateFile.loadedFrom(document);
		expect(load.metadata.origin).toBe("primary");
		expect(load.state.recently_closed).toEqual([]);
	});

	it("keeps the worktrees DevHub removed across a save, a load and a snapshot; a file from before has none", async () => {
		const state = freshState();
		state.removed_worktrees = [
			{
				machine: THIS_MACHINE,
				repository: "/work/app",
				path: "/work/named",
				branch: "feat/x",
			},
		];
		const store = stateFile.store();
		await store.saveState(state);
		const load = await store.loadState();
		expect(load.state.removed_worktrees).toEqual(state.removed_worktrees);
		expect(
			applySnapshot(load.state, populatedModel().snapshot()).removed_worktrees,
		).toEqual(state.removed_worktrees);

		const document = freshDocument();
		delete document["removed_worktrees"];
		const before = await stateFile.loadedFrom(document);
		expect(before.metadata.origin).toBe("primary");
		expect(before.state.removed_worktrees).toEqual([]);
	});

	it("leaves out an arrangement written before pages had ids, and tells the person once", async () => {
		const document = JSON.parse(
			JSON.stringify(stateFromSnapshot(populatedModel().snapshot())),
		) as { schema_version: number; workspaces: Record<string, unknown>[] };
		document.schema_version = 23;
		document.workspaces[0]!["terminal_layout"] = {
			tabs: [
				{
					root: { kind: "pane", id: "rterm0001", of: "terminal" },
					focused: "rterm0001",
				},
			],
			active: 0,
		};
		delete document.workspaces[0]!["panes"];
		const load = await stateFile.loadedFrom(document);
		expect(load.metadata.origin).toBe("primary");
		expect(load.state.workspaces[0]?.panes).toBeUndefined();
		expect(load.metadata.mended).toBeUndefined();
		expect(load.metadata.migrationNotes).toContainEqual(
			expect.stringContaining("ペーンの並び"),
		);
		// Said once: the file as it is written again says nothing.
		await stateFile.store().saveState(load.state);
		expect(
			(await stateFile.store().loadState()).metadata.migrationNotes,
		).toEqual([]);
	});

	it("leaves out an arrangement that does not read, and tells the person once", async () => {
		const document = JSON.parse(
			JSON.stringify(stateFromSnapshot(populatedModel().snapshot())),
		) as { workspaces: Record<string, unknown>[] };
		// A tab on screen that is not there.
		document.workspaces[0]!["panes"] = {
			pages: [],
			layout: { tabs: [], activeId: "00000000-0000-4000-8000-0000000000b1" },
		};
		const load = await stateFile.loadedFrom(document);
		// The file loads, the arrangement is left out (what runs comes back as
		// tabs, `takeIn`).
		expect(load.metadata.origin).toBe("primary");
		expect(load.state.workspaces[0]?.panes).toBeUndefined();
		expect(load.metadata.mended).toEqual({
			file: `${stateFile.path}.corrupt`,
			mends: [
				{
					what: expect.stringContaining("ペーンの並び") as string,
					reason: expect.stringContaining(
						"workspaces[0].panes.layout should be tabs that hold the panes they name",
					) as string,
					how: "default",
				},
			],
		});
		// Said once: the file as it is written again says nothing.
		await stateFile.store().saveState(load.state);
		expect(
			(await stateFile.store().loadState()).metadata.mended,
		).toBeUndefined();
	});

	it("reads the names of sessions an older file has beside the state, and writes none", async () => {
		const names = [
			{
				kind: "claude",
				session: sessionId("s-1"),
				name: "Docs",
				at: 1_700_000_000_000,
			},
		];
		await stateFile.write(
			JSON.stringify({ ...freshState(), session_names: names }),
		);
		const store = stateFile.store();
		const load = await store.loadState();
		expect(load.sessionNames).toEqual(names);
		await store.saveState(load.state);
		expect((await stateFile.store().loadState()).sessionNames).toEqual([]);
	});

	it("writes the stack and reads it back, and a re-projection keeps it", async () => {
		const store = stateFile.store();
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
						profile_id: anAgentProfileId("codex"),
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
		const load = await stateFile.store().loadState();
		expect(load.state.recently_closed).toEqual(state.recently_closed);
		// Main owns it, as it owns `session_machines`: projecting the model over
		// the state does not drop it.
		const model = new AppModel(localWorkspace("/scratch", WS_A));
		expect(applySnapshot(load.state, model.snapshot()).recently_closed).toEqual(
			state.recently_closed,
		);
	});

	it("leaves out an entry that does not read rather than refusing the file", async () => {
		const document = freshDocument();
		document["recently_closed"] = [
			{ kind: "agent", closed_at: "yesterday", place: closedAgent.place },
			{ kind: "folder", closed_at: 1, place: closedAgent.place },
			{
				...closedAgent,
				agent: { ...closedAgent.agent, session: "--dangerously" },
			},
			closedAgent,
		];
		const load = await stateFile.loadedFrom(document);
		expect(load.metadata.origin).toBe("primary");
		expect(load.state.recently_closed).toEqual([closedAgent]);
		expect(load.metadata.mended?.mends.map((one) => one.what)).toEqual([
			"最近閉じた項目の 1 件",
			"最近閉じた項目の 1 件",
			"最近閉じた項目の 1 件",
		]);
	});
});
