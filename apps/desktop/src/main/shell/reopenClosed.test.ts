/**
 * The window's opens that go on to an Agent (`openFolder`'s `for-agent`):
 * a closed place brought back (`Cmd+Q Shift+T`, Recently Closed, a link to a
 * closed Agent) and a session resumed in another worktree from the agent
 * picker or `/resume`. Each is the person's own open, so the Workspace is
 * one of their rows. Its methods are called
 * on an object holding only what they read, over a real coordinator and a
 * real folder: the whole controller needs Electron.
 */

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sidebarWorkspaces } from "../../ipc/appShell.js";
import type { Effect } from "../../model/coordinator.js";
import {
	displayPath,
	workspaceId,
	workspaceLocation,
} from "../../model/domain.js";
import {
	intentId,
	operationId,
	requestedAtPath,
	type ProviderEvent,
	type UserIntent,
} from "../../model/intents.js";
import type { ClosedPlaceRecord } from "../../model/recentlyClosed.js";
import { coordinatorFor, scratchModel } from "../../model/testWorkspaces.js";
import { snapshotWire } from "../../model/wire.js";
import { AppController } from "./appController.js";
import type { GitCommand } from "./git.js";
import type { Notice } from "./noticeBoard.js";
import { ResumeRefused } from "../../model/resumeObstacle.js";
import { localRuntime } from "../runtime/registry.js";
import { claudeProjectName } from "../agent/conversation/resume.js";

const WS = workspaceId("550e8400-e29b-41d4-a716-4466554400c0");

/** A controller that dispatches on a real coordinator and answers its effects. */
function controller(overrides: Record<string, unknown> = {}) {
	const notices: Notice[] = [];
	const coordinator = coordinatorFor(scratchModel());
	let ids = 0;
	let cursor = 0;
	const fresh = () =>
		`550e8400-e29b-41d4-a716-${(++ids).toString(16).padStart(12, "0")}`;
	const accept = (event: ProviderEvent) =>
		coordinator.acceptProviderEvent({ eventId: fresh() as never, event });
	const effects = (): Effect[] => {
		const read = coordinator.subscribeFrom(cursor);
		cursor = read.cursor;
		return read.events.flatMap(({ event }) =>
			event.kind === "effect" ? [event.effect] : [],
		);
	};
	const run = () => {
		for (let next = effects(); next.length > 0; next = effects())
			for (const effect of next) {
				if (effect.kind === "persist_state")
					accept({ type: "state_persisted", token: effect.token });
				else if (effect.kind === "resolve_workspace_path")
					accept({
						type: "workspace_path_resolved",
						token: effect.token,
						location: workspaceLocation(
							requestedAtPath(effect.location, effect.location.path),
						),
						selectedPath: displayPath(effect.location.path),
					});
				else if (effect.kind === "generate_workspace_id")
					accept({
						type: "workspace_id_generated",
						token: effect.token,
						workspaceId: WS,
					});
			}
	};
	const dispatchAwaiting = async (intent: UserIntent) => {
		coordinator.dispatchUser({
			intentId: intentId(fresh()),
			operationId: operationId(fresh()),
			intent,
		});
		run();
		return { kind: "updated", snapshot: coordinator.model.snapshot() };
	};
	const fields = {
		coordinator,
		// A worktree that is there is resumed in as it is; git is not asked.
		gitCommand: async (runtime: unknown) => ({ runtime }),
		sessionsProfile: async () => ({ profile: { kind: "codex" } }),
		keyboardInSidebar: false,
		dispatchAwaiting,
		repositoryOf: () => undefined,
		homeOf: () => undefined,
		directOf: () => false,
		// An outcome's snapshot carries the extensions' task entries: none.
		enabledExtensionsValue: [],
		// ...and the bell's count, from the notice board: nothing said.
		board: { unread: () => 0 },
		report: (notice: Notice) => {
			notices.push(notice);
			return notices.length;
		},
		...overrides,
	};
	const app = Object.assign(Object.create(AppController.prototype), fields);
	const rows = () =>
		sidebarWorkspaces(
			snapshotWire(
				coordinator.model.snapshot(),
				coordinator.readiness,
				fields.repositoryOf,
				fields.homeOf,
				fields.directOf,
			),
		).rows.map((workspace) => workspace.id);
	return { app, rows, notices };
}

describe("reopening a closed Workspace", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-reopen-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("lists it among the person's rows again", async () => {
		const { app, rows } = controller();
		const place: ClosedPlaceRecord = { kind: "local", path: dir };
		const progress = { opened: false };

		const opened = await app.openClosedPlace(place, progress);

		expect(opened).toBe(WS);
		expect(progress.opened).toBe(true);
		expect(rows()).toContain(WS);
	});
});

describe("resuming a session of another worktree from the window", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-resume-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("lists the worktree's Workspace among the person's rows", async () => {
		const { app, rows } = controller();
		const root = join(dir, "worktree");
		mkdirSync(root);

		await app.resumeSessionElsewhere({
			place: { kind: "local", path: dir },
			profileId: "codex",
			session: "session-1",
			worktree: { root, branch: "topic" },
			presentation: "gui",
		});

		expect(rows()).toContain(WS);
	});
});

describe("a resume that cannot start", () => {
	const GIT_ENV = {
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_SYSTEM: "/dev/null",
		GIT_AUTHOR_NAME: "DevHub Test",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "DevHub Test",
		GIT_COMMITTER_EMAIL: "test@example.com",
	};
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, {
			cwd,
			env: { ...process.env, ...GIT_ENV },
			stdio: "pipe",
		});
	const gitCommand = async (): Promise<GitCommand> => ({
		runtime: localRuntime(),
		git: "git",
		addedEnvironment: GIT_ENV,
	});

	let dir: string;
	let repository: string;
	let config: string;
	beforeEach(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "devhub-refused-")));
		repository = join(dir, "widget");
		config = join(dir, "claude");
		mkdirSync(repository);
		git(repository, "init", "-q", "-b", "main");
		git(repository, "commit", "-q", "--allow-empty", "-m", "first");
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	/** A Claude profile keeping its sessions under `config`. */
	const claude = () => ({
		runtime: localRuntime(),
		profile: {
			id: "claude",
			kind: "claude",
			displayName: "Claude",
			command: "claude",
			args: [],
			env: new Map([["CLAUDE_CONFIG_DIR", config]]),
			secrets: new Map(),
		},
	});
	const keep = (cwd: string, session: string) => {
		const project = join(config, "projects", claudeProjectName(cwd));
		mkdirSync(project, { recursive: true });
		writeFileSync(join(project, `${session}.jsonl`), "{}\n");
		return join(project, `${session}.jsonl`);
	};

	it("draws nothing and says so once, with the way on as its answer, when the branch is gone", async () => {
		// The owner's case: the row was offered, and by the time it is
		// chosen the worktree's branch has been deleted.
		const gone = join(dir, "widget_topic");
		keep(gone, "session-1");
		const { app, rows, notices } = controller({
			gitCommand,
			sessionsProfile: async () => claude(),
		});
		const before = rows();
		const request = {
			place: { kind: "local", path: repository },
			profileId: "claude",
			session: "session-1",
			worktree: { root: gone, branch: "topic", present: false },
			cwd: gone,
			presentation: "gui",
		};

		expect(await app.resumeElsewhereAnswered(request)).toBeUndefined();

		// Nothing opened, nothing made.
		expect(rows()).toEqual(before);
		expect(existsSync(gone)).toBe(false);
		expect(notices).toHaveLength(1);
		const [notice] = notices;
		expect(notice!.summary).toBe("このセッションを続けられません。");
		expect(notice!.detail).toBe(
			`ワークツリー widget_topic は削除済みで、ブランチ topic ももうないため、作り直せません。\n会話はこのワークスペース（${repository}）で続けられます。`,
		);
		expect(notice!.technical).toContain("refused: branch_gone");
		expect(notice!.actions?.map((action) => action.label)).toEqual([
			"このワークスペースで続ける",
		]);

		// The answer: the conversation goes on in the Workspace the list was
		// read for, its session carried where Claude looks for it there.
		await notice!.actions![0]!.run();
		expect(rows()).toContain(WS);
		expect(
			readFileSync(
				join(
					config,
					"projects",
					claudeProjectName(repository),
					"session-1.jsonl",
				),
				"utf8",
			),
		).toBe("{}\n");
		expect(notices).toHaveLength(1);
	});

	it("draws nothing and says so once when the session recorded no branch for its removed worktree", async () => {
		const gone = join(dir, "widget_x");
		const { app, rows, notices } = controller({
			gitCommand,
			sessionsProfile: async () => ({ profile: { kind: "codex" } }),
		});
		const before = rows();

		expect(
			await app.resumeElsewhereAnswered({
				place: { kind: "local", path: repository },
				profileId: "codex",
				session: "thread-1",
				worktree: { root: gone, present: false },
				presentation: "gui",
			}),
		).toBeUndefined();

		expect(rows()).toEqual(before);
		expect(notices).toHaveLength(1);
		expect(notices[0]!.detail).toContain(
			"セッションがどのブランチにいたかの記録がないため、作り直せません。",
		);
		expect(notices[0]!.actions?.map((action) => action.label)).toEqual([
			"このワークスペースで続ける",
		]);
	});

	it("makes no worktree and says so once, with no answer, when Claude no longer keeps the session", async () => {
		// The worktree could be made again, but there is nothing to go on
		// with in it: asked first, so no folder is made on the way to saying so.
		git(repository, "branch", "topic");
		const gone = join(dir, "widget_topic");
		const { app, rows, notices } = controller({
			gitCommand,
			sessionsProfile: async () => claude(),
		});
		const before = rows();

		expect(
			await app.resumeElsewhereAnswered({
				place: { kind: "local", path: repository },
				profileId: "claude",
				session: "session-1",
				worktree: { root: gone, branch: "topic", present: false },
				cwd: gone,
				presentation: "gui",
			}),
		).toBeUndefined();

		expect(rows()).toEqual(before);
		expect(existsSync(gone)).toBe(false);
		expect(notices).toHaveLength(1);
		expect(notices[0]!.summary).toBe("このセッションを続けられません。");
		expect(notices[0]!.detail).toBe(
			`Claude はこのセッションの記録をもう持っていません（${gone}）。`,
		);
		expect(notices[0]!.actions).toBeUndefined();
	});

	it("leaves any other failure to whoever asked", async () => {
		const { app, notices } = controller({
			gitCommand,
			sessionsProfile: async () => {
				throw new Error("the machine did not answer");
			},
		});
		await expect(
			app.resumeElsewhereAnswered({
				place: { kind: "local", path: repository },
				profileId: "claude",
				session: "session-1",
				worktree: { root: join(dir, "widget_y"), branch: "y", present: false },
				cwd: join(dir, "widget_y"),
			}),
		).rejects.toThrow("the machine did not answer");
		expect(notices).toHaveLength(0);
	});

	it("says a task agent's refused resume once in the person's words, shows nothing, and has the board read the obstacles again", async () => {
		let reads = 0;
		const { app, rows, notices } = controller({
			tellFromCli: async () => {
				throw new ResumeRefused(
					{ kind: "branch_gone", folder: "/src/app_128", branch: "128-fix" },
					"%1's agent ran in /src/app_128, which no longer exists, and its branch 128-fix is gone too",
				);
			},
			refreshResumeObstacles: async () => {
				reads += 1;
			},
		});
		const before = rows();

		expect(await app.resumeTaskAgent("dddd4444-0000")).toBeUndefined();

		expect(rows()).toEqual(before);
		expect(notices).toEqual([
			{
				summary: "このセッションを続けられません。",
				detail:
					"ワークツリー app_128 は削除済みで、ブランチ 128-fix ももうないため、作り直せません。",
				technical:
					"%1's agent ran in /src/app_128, which no longer exists, and its branch 128-fix is gone too",
			},
		]);
		expect(reads).toBe(1);
	});

	it("leaves a task agent's resume that failed for any other reason to whoever asked", async () => {
		const { app, notices } = controller({
			tellFromCli: async () => {
				throw new Error("the machine did not answer");
			},
		});
		await expect(app.resumeTaskAgent("dddd4444-0000")).rejects.toThrow(
			"the machine did not answer",
		);
		expect(notices).toHaveLength(0);
	});
});
