/**
 * The orchestrator's own Agent and its folder (`orchestratorHome.ts`), over
 * folders of a scratch directory: which Agent it is while it is being started,
 * where it starts and starts again, and the row's Workspace opened at its
 * folder. What a restart takes along is `orchestrator/restart.test.ts`'s.
 */

import { loopTurn } from "../../model/waiting.testKit.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claude, addRunningAgent } from "../../model/agents.testKit.js";
import { agentId } from "../../model/ids.js";
import { operationId } from "../../model/intents.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import {
	coordinatorFor,
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { questionsFor } from "../questions/questions.testKit.js";
import { servicesWith } from "./lateServices.testKit.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { OrchestratorHome } from "./orchestratorHome.js";
import { configWith } from "../../model/config.testKit.js";

const LEADER = agentId("550e8400-e29b-41d4-a716-4466554400f1");
const NEXT = agentId("550e8400-e29b-41d4-a716-4466554400f2");

/** `[orchestrator] root`, not made yet, and a folder that is there. */
let settingsRoot = "";
let elsewhere = "";
beforeEach(() => {
	const parent = makeTempDir("devhub-orchestrator-home-");
	settingsRoot = join(parent, "new", "orchestrator");
	elsewhere = join(parent, "elsewhere");
	mkdirSync(elsewhere);
});

function world(
	options: {
		/** The orchestrator runs, in `elsewhere`. */
		readonly running?: boolean;
		/** The row the person picks. */
		readonly picks?: string;
		readonly opens?: (path: string) => Promise<void>;
		readonly launches?: () => Promise<void>;
	} = {},
) {
	const model = scratchModel();
	const coordinator = coordinatorFor(model);
	const did: string[] = [];
	const said: BoardNotice[] = [];
	const service = {
		orchestratorAgentId: undefined as string | undefined,
		startLeading: (id: string, prompt: string | undefined) => {
			service.orchestratorAgentId = id;
			did.push(`leads, told ${prompt ?? "init"}`);
		},
		leaderTurns: {
			requeueLeaderTurns: () => 0,
			carryAcrossRestart: () => undefined,
		},
	};
	if (options.running === true) {
		const there = localWorkspace(elsewhere);
		model.addWorkspace(there);
		addRunningAgent(model, there.id, LEADER, claude);
		service.orchestratorAgentId = LEADER;
	}
	const { questions, drawn } = questionsFor((question) =>
		Promise.resolve(
			question.rows.findIndex((row) => row.label === options.picks),
		),
	);
	/** What was known of the Agent when its launch would have asked. */
	const atLaunch: { readonly isIt: boolean; readonly rowsRoot?: string }[] = [];
	const home: OrchestratorHome = new OrchestratorHome({
		services: servicesWith({ orchestrator: service }),
		model: () => model,
		config: () => configWith({ orchestrator: { root: settingsRoot } }),
		apply: (intent) => {
			coordinator.dispatchUser(intent, operationId(randomUUID()));
		},
		questions,
		notices: noticesInto(said),
		acts: {
			restartAgent: (id) => {
				did.push(`restart ${id}`);
				return Promise.resolve({ busy: false });
			},
			closeAgent: (id) => {
				did.push(`stop ${id}`);
				service.orchestratorAgentId = undefined;
				return Promise.resolve({ busy: false, retried: false });
			},
			setAgentMeta: (_id, key, value) => {
				did.push(`${key}=${String(value)}`);
				return Promise.resolve();
			},
		},
		openFolder: async ({ location }) => {
			if (location.kind !== "local") throw new Error("not on this machine");
			const path: string = location.path;
			did.push(`open ${path}`);
			await options.opens?.(path);
			const open = model.workspaces.find((one) => one.root === path);
			if (open !== undefined)
				return { id: open.id, opened: Promise.resolve(open.id) };
			const made = localWorkspace(path);
			model.addWorkspace(made);
			return { id: made.id, opened: Promise.resolve(made.id) };
		},
		startAgent: async (id, start, _placed, _context, asked) => {
			did.push(`start ${start.profile}`);
			addRunningAgent(model, id, NEXT, claude);
			asked(NEXT);
			atLaunch.push({
				isIt: home.isOrchestratorAgent(NEXT),
				...(model.orchestratorWorkspaceId === id
					? { rowsRoot: model.workspace(id)!.root }
					: {}),
			});
			await options.launches?.();
			return NEXT;
		},
		syncOrchestrator: () => undefined,
		checkLinked: (_machine, path) =>
			Promise.resolve({
				path,
				kind: !existsSync(path)
					? "absent"
					: statSync(path).isDirectory()
						? "directory"
						: "file",
			}),
		showInEditor: (workspace, target, position, { focus }) => {
			did.push(
				`edit ${target.path}:${String(position?.line)} in ${workspace.root}${focus ? ", keys there" : ""}`,
			);
			return Promise.resolve();
		},
		publishLayoutState: () => undefined,
	});
	return { model, home, service, did, said, drawn, atLaunch };
}

/** That row, or a Workspace's, on screen, and what follows it. */
function shown(
	{ model, home }: Pick<ReturnType<typeof world>, "model" | "home">,
	kind: "workspace" | "orchestrator",
): void {
	model.selectContext(
		kind === "orchestrator"
			? { kind }
			: { kind, workspaceId: model.workspaces[0]!.id },
	);
	home.wantWorkspace();
}

describe("starting the orchestrator", () => {
	it("opens its folder as the Orchestrator row's, and knows the Agent before it is launched", async () => {
		const { home, did, atLaunch } = world();
		await expect(
			home.start({ root: elsewhere, prompt: "はじめて" }),
		).resolves.toBe(NEXT);
		expect(did).toEqual([
			`open ${elsewhere}`,
			"start devhub-orchestrator",
			"role=orchestrator",
			"leads, told はじめて",
		]);
		expect(atLaunch).toEqual([{ isIt: true, rowsRoot: elsewhere }]);
		expect(home.folder()).toBe(elsewhere);
	});

	it("is refused while one runs, and leaves nothing behind when its Agent does not start", async () => {
		const running = world({ running: true });
		await expect(
			running.home.start({ root: elsewhere, prompt: undefined }),
		).rejects.toThrow(LEADER);
		expect(running.did).toEqual([]);

		const failing = world({
			launches: () => Promise.reject(new Error("no CLI")),
		});
		await expect(
			failing.home.start({ root: elsewhere, prompt: undefined }),
		).rejects.toThrow("no CLI");
		expect(failing.atLaunch).toEqual([{ isIt: true, rowsRoot: elsewhere }]);
		expect(failing.home.isOrchestratorAgent(NEXT)).toBe(false);
		expect(failing.home.folder()).toBe(settingsRoot);
	});

	it("is refused while one is being started", async () => {
		let launched: () => void = () => undefined;
		const { home, did } = world({
			launches: () =>
				new Promise((resolve) => {
					launched = resolve;
				}),
		});
		const first = home.start({ root: elsewhere, prompt: undefined });
		await loopTurn();
		await expect(
			home.start({ root: elsewhere, prompt: undefined }),
		).rejects.toThrow("もう起動しているところです");
		launched();
		await expect(first).resolves.toBe(NEXT);
		expect(did.filter((one) => one.startsWith("start "))).toHaveLength(1);
	});

	it("makes the setting's folder from the window, and asks a command line's to be there", async () => {
		const typed = world();
		await expect(
			typed.home.start({ root: settingsRoot, prompt: undefined }),
		).rejects.toThrow(settingsRoot);
		expect(typed.did).toEqual([]);
		expect(existsSync(settingsRoot)).toBe(false);

		const { home, did } = world();
		await home.startAsSet();
		expect(existsSync(settingsRoot)).toBe(true);
		expect(did[0]).toBe(`open ${settingsRoot}`);
	});
});

describe("restarting it from the window", () => {
	it("goes on in its session without a question", async () => {
		const { home, did, drawn } = world({ running: true });
		await home.restart(false);
		expect(did).toEqual([`restart ${LEADER}`]);
		expect(drawn).toEqual([]);
	});

	it("starts a clean one where the last one ran, once the person says so", async () => {
		const asked = world({ running: true, picks: "キャンセル" });
		await asked.home.restart(true);
		expect(asked.drawn).toHaveLength(1);
		expect(asked.did).toEqual([]);

		const { home, did } = world({ running: true, picks: "クリーン再起動" });
		await home.restart(true);
		expect(did.slice(0, 3)).toEqual([
			`stop ${LEADER}`,
			`open ${elsewhere}`,
			"start devhub-orchestrator",
		]);
		expect(did.at(-1)).toBe("leads, told init");
	});
});

describe("the Orchestrator row's Workspace", () => {
	it("is opened once when the row is shown, at a folder made for it", async () => {
		const { home, did, model } = world();
		shown({ model, home }, "workspace");
		expect(did).toEqual([]);
		shown({ model, home }, "orchestrator");
		shown({ model, home }, "orchestrator");
		await vi.waitFor(() => {
			expect(model.workspaces.map((one) => one.root)).toContain(settingsRoot);
		});
		expect(did).toEqual([`open ${settingsRoot}`]);
	});

	it("is not tried again after it would not open, until the row is left", async () => {
		const { model, home, did, said } = world({
			opens: () => Promise.reject(new Error("no")),
		});
		shown({ model, home }, "orchestrator");
		await vi.waitFor(() => {
			expect(said).toHaveLength(1);
		});
		await loopTurn();
		shown({ model, home }, "orchestrator");
		expect(did).toHaveLength(1);
		shown({ model, home }, "workspace");
		shown({ model, home }, "orchestrator");
		expect(did).toHaveLength(2);
	});
});

describe("a file opened there", () => {
	it("is shown in the Editor of the row's Workspace, at the line named", async () => {
		const { home, did } = world({ running: true });
		const file = join(elsewhere, "notes.md");
		writeFileSync(file, "");
		await home.openFile(file, { line: 3, column: 1 });
		expect(did).toEqual([
			`open ${elsewhere}`,
			`edit ${file}:3 in ${elsewhere}, keys there`,
		]);
	});

	it("is refused when it is no path, not there, or a folder", async () => {
		const { home, did } = world({ running: true });
		await expect(home.openFile("notes.md", undefined)).rejects.toThrow(
			"notes.md",
		);
		await expect(
			home.openFile(join(elsewhere, "gone.md"), undefined),
		).rejects.toThrow("gone.md");
		await expect(home.openFile(elsewhere, undefined)).rejects.toThrow(
			elsewhere,
		);
		expect(did).toEqual([]);
	});
});
