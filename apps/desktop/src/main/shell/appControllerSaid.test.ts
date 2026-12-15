/**
 * Nothing DevHub does for the person fails in silence.
 *
 * Each of these was a `.catch(() => undefined)` or a line on the log only:
 * Manage with Orchestrator refused (the orchestrator's own Agent, a terminal)
 * and nothing on screen moved; the orchestrator's release of a Workspace
 * refused, said nowhere; the agent skills not written, and the Agents started
 * without them; a page whose renderer died reloaded with no word. Each is
 * said on the toast now.
 */

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Notice } from "./noticeBoard.js";
import { NamedFailure } from "../../model/wire.js";
import { AppController } from "./appController.js";

/** An `AppController` that has only `fields`. */
function controller(fields: object) {
	return Object.assign(Object.create(AppController.prototype), fields) as {
		manageAgent(agentId: string): void;
		releaseWorkspace(workspaceId: string): void;
		pageReloaded(page: string, what: string): void;
	};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const model = {
	agent: () => ({ displayName: "Codex 1" }),
};

describe("a refusal the person's own act met", () => {
	it("Manage with Orchestrator refused is said on the toast", async () => {
		const published: Notice[] = [];
		const app = controller({
			coordinator: { model },
			handAgentOver: () =>
				Promise.reject(
					new Error("a terminal Agent cannot be managed by the orchestrator"),
				),
			report: (notice: Notice) => published.push(notice),
		});
		app.manageAgent("5d7fd0e2-2a0e-4a2b-9f3e-9a1a0a0b1c2d");
		await settle();
		expect(published).toEqual([
			expect.objectContaining({
				summary: expect.stringContaining("Codex 1") as unknown,
				// The exception's words are copied, never the sentence.
				technical: expect.stringContaining(
					"a terminal Agent cannot be managed",
				) as unknown,
			}),
		]);
	});

	it("a worded refusal keeps its own words", async () => {
		const published: Notice[] = [];
		const refusal = new NamedFailure({
			code: "invalid_intent",
			module: "app",
			summary: "オーケストレーター自身は管理下に置けません。",
			actions: [],
			runtimeVersion: "test",
			timestampMs: 0,
		});
		const app = controller({
			coordinator: { model },
			handAgentOver: () => Promise.reject(refusal),
			report: (notice: Notice) => published.push(notice),
		});
		app.manageAgent("5d7fd0e2-2a0e-4a2b-9f3e-9a1a0a0b1c2d");
		await settle();
		expect(published.map((one) => one.summary)).toEqual([
			"オーケストレーター自身は管理下に置けません。",
		]);
	});

	it("the orchestrator's release of a Workspace refused is said", async () => {
		const published: Notice[] = [];
		const app = controller({
			dispatchAwaiting: () =>
				Promise.reject(new Error("the workspace is closing")),
			report: (notice: Notice) => published.push(notice),
		});
		app.releaseWorkspace("workspace-1");
		await settle();
		expect(published).toEqual([
			expect.objectContaining({
				technical: expect.stringContaining(
					"the workspace is closing",
				) as unknown,
			}),
		]);
	});
});

describe("an agent skill that cannot be written", () => {
	it("is said on the toast, not only on the log", () => {
		const dir = mkdtempSync(join(tmpdir(), "skill-"));
		try {
			// A file where the skills' folder has to be: nothing can be made in it.
			const userData = join(dir, "user-data");
			writeFileSync(userData, "not a folder");
			const noted: Notice[] = [];
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			const app = controller({
				report: (notice: Notice) => noted.push(notice),
			}) as unknown as {
				writeAgentSkill(path: string): unknown;
				writeOrchestratorSkill(path: string): unknown;
			};
			expect(app.writeAgentSkill(userData)).toBeUndefined();
			expect(app.writeOrchestratorSkill(userData)).toBeUndefined();
			expect(noted.map((one) => one.summary)).toEqual([
				expect.stringContaining("/devhub") as unknown,
				expect.stringContaining("/devhub-orchestrator") as unknown,
			]);
		} finally {
			vi.restoreAllMocks();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("a DevHub page reloaded because its renderer died or hung", () => {
	it("is said once per page per run", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const published: Notice[] = [];
		const app = controller({
			pagesReloaded: new Set<string>(),
			report: (notice: Notice) => published.push(notice),
		});
		app.pageReloaded("sidebar", "its renderer went (crashed, 11); reloaded");
		app.pageReloaded("sidebar", "its renderer went (crashed, 11); reloaded");
		app.pageReloaded("agents", "it did not respond for 30s; reloaded");
		// A result, one line; which page and why are journaled.
		expect(published.map((one) => one.level)).toEqual(["info", "info"]);
		expect(published.map((one) => one.technical)).toEqual([
			"sidebar: its renderer went (crashed, 11); reloaded",
			"agents: it did not respond for 30s; reloaded",
		]);
		vi.restoreAllMocks();
	});
});

/**
 * A failure DevHub can run again as it was is said with 「再試行」, and the
 * action runs the operation that failed: the closure taken where it failed,
 * not a button of its own (`retryAction`, `noticeOf`'s `retry`).
 */
describe("a failure said with the operation that retries it", () => {
	/** The one 「再試行」 on `notice`, run. */
	const retried = (notice: Notice | undefined): unknown => {
		const actions = (notice?.actions ?? []).filter(
			(action) => action.label === "再試行",
		);
		expect(actions).toHaveLength(1);
		return actions[0]?.run();
	};

	it("an agent skill not written is written by 「再試行」 once its folder can be made", () => {
		const dir = mkdtempSync(join(tmpdir(), "skill-"));
		try {
			const userData = join(dir, "user-data");
			writeFileSync(userData, "not a folder");
			const noted: Notice[] = [];
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			const app = controller({
				report: (notice: Notice) => noted.push(notice),
			}) as unknown as {
				writeAgentSkill(path: string): unknown;
				writeOrchestratorSkill(path: string): unknown;
			};
			app.writeAgentSkill(userData);
			app.writeOrchestratorSkill(userData);
			expect(noted).toHaveLength(2);
			rmSync(userData);
			mkdirSync(userData);
			retried(noted[0]);
			retried(noted[1]);
			expect(noted).toHaveLength(2);
			expect(
				existsSync(
					join(
						userData,
						"devhub",
						"agent-skill",
						".claude",
						"skills",
						"devhub",
						"SKILL.md",
					),
				),
			).toBe(true);
			expect(existsSync(join(userData, "devhub", "orchestrator-skill"))).toBe(
				true,
			);
		} finally {
			vi.restoreAllMocks();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("the state file not saved is saved again by 「再試行」", async () => {
		const noted: Notice[] = [];
		const saveState = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("EACCES"))
			.mockResolvedValue(undefined);
		const app = controller({
			saveState,
			stateStore: { path: "/state.json" },
			report: (notice: Notice) => noted.push(notice),
		}) as unknown as { saveStateSaid(): void };
		app.saveStateSaid();
		await settle();
		expect(noted.map((one) => one.key)).toEqual(["state_not_saved"]);
		retried(noted[0]);
		await settle();
		expect(saveState).toHaveBeenCalledTimes(2);
		expect(noted).toHaveLength(1);
	});

	it("a side page a chord could not show is shown again by 「再試行」", async () => {
		const noted: Notice[] = [];
		const showWorkspacePage = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("no such page"))
			.mockResolvedValue(undefined);
		const app = controller({
			showWorkspacePage,
			report: (notice: Notice) => noted.push(notice),
		}) as unknown as { showWorkspacePageSaid(id: string, tab: string): void };
		app.showWorkspacePageSaid("w1", "browser");
		await settle();
		retried(noted[0]);
		await settle();
		expect(showWorkspacePage.mock.calls).toEqual([
			["w1", "browser", { focus: true }],
			["w1", "browser", { focus: true }],
		]);
		expect(noted).toHaveLength(1);
	});

	it("an extension page a chord could not show is shown again by 「再試行」", async () => {
		const noted: Notice[] = [];
		const pageShown = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("its frame did not load"))
			.mockResolvedValue(undefined);
		const app = controller({
			pageShown,
			pointToExtensionSettings: () => false,
			report: (notice: Notice) => noted.push(notice),
		}) as unknown as { showPage(id: string, repository: string): void };
		app.showPage("w1", "acme/charts");
		await settle();
		retried(noted[0]);
		await settle();
		expect(pageShown.mock.calls).toEqual([
			["w1", "acme/charts"],
			["w1", "acme/charts"],
		]);
		expect(noted).toHaveLength(1);
	});

	it("a link the document let go of that did not open is opened again by 「再試行」", async () => {
		const noted: Notice[] = [];
		const openLink = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("no browser"))
			.mockResolvedValue(undefined);
		const app = controller({
			openLink,
			report: (notice: Notice) => noted.push(notice),
		}) as unknown as {
			openLinkSaid(url: string): Promise<void>;
		};
		await app.openLinkSaid("https://example.com/");
		await retried(noted[0]);
		expect(openLink.mock.calls).toEqual([
			["https://example.com/", undefined],
			["https://example.com/", undefined],
		]);
		expect(noted).toHaveLength(1);
	});

	it("the notification history that did not open is opened again by 「再試行」", async () => {
		const noted: Notice[] = [];
		const openNotificationHistory = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("no window"))
			.mockResolvedValue(undefined);
		const app = controller({
			openNotificationHistory,
			report: (notice: Notice) => noted.push(notice),
		}) as unknown as { openNotificationHistorySaid(): void };
		app.openNotificationHistorySaid();
		await settle();
		retried(noted[0]);
		await settle();
		expect(openNotificationHistory).toHaveBeenCalledTimes(2);
		expect(noted).toHaveLength(1);
	});
});
