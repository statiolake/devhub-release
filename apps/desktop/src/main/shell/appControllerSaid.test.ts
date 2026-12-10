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

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
				detail: expect.stringContaining(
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
				detail: expect.stringContaining("the workspace is closing") as unknown,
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
		expect(published.map((one) => one.detail)).toEqual([
			"sidebar: its renderer went (crashed, 11); reloaded",
			"agents: it did not respond for 30s; reloaded",
		]);
		vi.restoreAllMocks();
	});
});
