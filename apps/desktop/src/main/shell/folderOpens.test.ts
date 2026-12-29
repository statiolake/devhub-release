/**
 * The ways a folder is opened (`folderOpens.ts`): whose row it is, what is
 * selected and what follows. Over a real coordinator and its queue; the
 * folder is found as it was named.
 */

import { anAgentProfileId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { sidebarWorkspaces } from "../../model/sidebarOrder.js";
import { agentId, workspaceId } from "../../model/ids.js";
import { workspaceLocation, requestedAtPath } from "../../model/location.js";
import { requestedLocation, type IntentOutcome } from "../../model/intents.js";
import {
	wireOf,
	coordinatorFor,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import type { AskForAgent } from "./askedAgent.js";
import { FolderOpens } from "./folderOpens.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { Operations } from "./operations.js";
import type { SecretsWiring } from "./secretsWiring.js";
import type { SheetAct } from "./sheetActs.js";
import { BY_PERSON, WorkspaceOpenings } from "./workspaceOpenings.js";

const WS = workspaceId("550e8400-e29b-41d4-a716-4466554400c0");
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const FOLDER = "/dev/widget";
const AT = requestedLocation({ kind: "local", path: FOLDER });

function world() {
	const noted: BoardNotice[] = [];
	const notices = noticesInto(noted);
	const coordinator = coordinatorFor(scratchModel(), {
		workspaceId: () => WS,
	});
	const operations: Operations = new Operations({
		coordinator,
		notices,
		secrets: {} as SecretsWiring,
		waitsForTrust: () => false,
		moved: () => undefined,
		perform: async (effect) => {
			if (effect.kind === "persist_state")
				operations.accept({ type: "state_persisted", token: effect.token });
			else if (effect.kind === "resolve_workspace_path")
				operations.accept({
					type: "workspace_path_resolved",
					token: effect.token,
					location: workspaceLocation(
						requestedAtPath(effect.location, effect.location.path),
					),
				});
		},
	});
	const snapshot = () => wireOf(coordinator.model, coordinator.readiness);
	const keyboard = { inSidebar: true };
	const wentTo = vi.fn();
	const agents: AskForAgent[] = [];
	const openings = new WorkspaceOpenings({
		model: () => coordinator.model,
		dispatch: (intent, began) => operations.dispatch(intent, began),
		rowOf: (operation) => coordinator.rowOf(operation),
		repositoryOf: () => undefined,
		directOf: () => false,
		keyboard,
		dispatchOwn: (intent) => operations.dispatchOwn(intent),
		labelOf: () => "widget",
		report: (notice) => noted.push(notice),
	});
	const folders = new FolderOpens({
		model: () => coordinator.model,
		openings,
		keyboard,
		notices,
		askForAgent: async (start) => {
			agents.push(start);
			return {
				id: AGENT,
				started: Promise.resolve({
					kind: "updated",
					snapshot: coordinator.model.snapshot(),
				} satisfies IntentOutcome),
			};
		},
		wentTo,
		gitCommand: () => Promise.reject(new Error("no git here")),
		worktrees: { expected: () => AT },
		homeOf: () => undefined,
	});
	const rows = () => sidebarWorkspaces(snapshot()).rows.map((row) => row.id);
	const selected = () => coordinator.model.selectedWorkspaceId();
	return { folders, rows, selected, keyboard, wentTo, agents, noted };
}

describe("a folder opened as the person", () => {
	it.each(["automatic", "below-selection"] as const)(
		"on the way to an Agent is listed among their rows (%s)",
		async (placement) => {
			const { folders, rows } = world();
			expect(
				await (
					await folders.ask({
						location: AT,
						placement,
						to: "agent",
						by: BY_PERSON,
					})
				).opened,
			).toBe(WS);
			expect(rows()).toContain(WS);
		},
	);

	it("is gone to, keyboard and all, and starts the Agent asked for with it", async () => {
		const { folders, selected, keyboard, wentTo, agents } = world();
		await folders.open({ location: AT });
		expect(selected()).toBe(WS);
		expect(keyboard.inSidebar).toBe(false);
		expect(wentTo).toHaveBeenCalledWith(AT);
		expect(agents).toEqual([]);
		await folders.open(
			{ location: AT },
			{ profileId: anAgentProfileId("claude") },
		);
		expect(agents).toEqual([{ workspaceId: WS, profileId: "claude" }]);
	});

	it("has its branches for the picker, or why git did not list them", async () => {
		const { folders } = world();
		await folders.open({ location: AT });
		await expect(folders.selectionBranches()).rejects.toThrow("no git here");
	});
});

describe("a folder opened with nobody going there", () => {
	it("selects nothing and moves no keyboard, and is a row only when the person asked", async () => {
		const { folders, rows, selected, keyboard } = world();
		expect(
			await (
				await folders.ask({ location: AT, to: "nowhere", by: {} })
			).opened,
		).toBe(WS);
		expect(selected()).not.toBe(WS);
		expect(keyboard.inSidebar).toBe(true);
		expect(rows()).not.toContain(WS);
		await folders.ask({ location: AT, to: "nowhere", by: BY_PERSON });
		expect(rows()).toContain(WS);
	});

	it("from a sheet the person left says that it is there, with the way to it", async () => {
		const { folders, selected, noted, agents } = world();
		await folders.fromSheet(
			{ left: true } as SheetAct,
			"/dev/widget を作成しました。",
			FOLDER,
			{ profileId: anAgentProfileId("claude") },
		);
		expect(selected()).not.toBe(WS);
		expect(agents).toEqual([
			{ workspaceId: WS, profileId: "claude", focus: "none" },
		]);
		expect(noted).toMatchObject([
			{ level: "info", summary: "/dev/widget を作成しました。" },
		]);
		await noted[0]?.actions?.[0]?.run();
		expect(selected()).toBe(WS);
	});
});
