/**
 * `state.json`'s contents and their writing (`savedState.ts`): the order a
 * save goes in, and a save that did not happen.
 */

import { machineOfHost } from "../../model/machineId.js";
import { describe, expect, it, vi } from "vitest";
import { Workspace } from "../../model/workspace.js";
import { workspaceId } from "../../model/ids.js";
import { workspaceLocation } from "../../model/location.js";
import {
	operationId,
	operationToken,
	type ProviderEvent,
} from "../../model/intents.js";
import { freshState, type PersistedAppState } from "../../model/stateRecord.js";
import type { JsonStateStore } from "../storage/stateStore.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { SavedState } from "./savedState.js";
import { fakeOf } from "../../model/fake.testKit.js";

const TOKEN = operationToken(
	operationId("550e8400-e29b-41d4-a716-000000000001"),
	1,
);

function world(save: () => Promise<void> = async () => undefined) {
	const did: string[] = [];
	const accepted: ProviderEvent[] = [];
	const noted: BoardNotice[] = [];
	const written: PersistedAppState[] = [];
	const model = scratchModel();
	model.addWorkspace(
		new Workspace(
			workspaceId("550e8400-e29b-41d4-a716-4466554400c0"),
			workspaceLocation({ kind: "ssh", host: "example.com", path: "/srv/api" }),
		),
	);
	const loaded = freshState();
	const saved: SavedState = new SavedState(loaded, {
		store: fakeOf<JsonStateStore>("JsonStateStore", {
			path: "/state.json",
			saveState: async (state: PersistedAppState) => {
				did.push("written");
				written.push(state);
				await save();
			},
		}),
		model: () => model,
		snapshot: () => model.snapshot(),
		notices: noticesInto(noted),
		accept: (event) => accepted.push(event),
		beforeTaken: () => {
			did.push(saved.current === loaded ? "before" : "before, too late");
		},
		taken: () => {
			did.push(saved.current === loaded ? "taken, too early" : "taken");
		},
	});
	return { saved, did, accepted, noted, written };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a save the model asks for", () => {
	it("takes the model into the state between those told before and after, then writes it", async () => {
		const { saved, did, accepted, written } = world();
		await saved.persist({ kind: "persist_state", token: TOKEN });
		expect(did).toEqual(["before", "taken", "written"]);
		expect(accepted).toEqual([{ type: "state_persisted", token: TOKEN }]);
		// The machines DevHub has had sessions on are in it.
		expect(written[0]?.session_machines).toEqual(
			expect.arrayContaining(["local", "ssh:example.com"]),
		);
	});

	it("that did not happen is the model's to know, with the reason, and is not drawn here", async () => {
		const { saved, accepted, noted } = world(() =>
			Promise.reject(new Error("EACCES")),
		);
		await saved.persist({ kind: "persist_state", token: TOKEN });
		expect(accepted).toEqual([
			{
				type: "state_persistence_failed",
				token: TOKEN,
				reason: expect.stringContaining("/state.json: ") as unknown,
			},
		]);
		expect(noted).toEqual([]);
	});
});

describe("a change made in passing", () => {
	it("is written with the next save, or at once", async () => {
		const { saved, written } = world();
		saved.change("agent_aliases", () => [{ from: "a", to: "b" }]);
		await settle();
		expect(written).toEqual([]);
		saved.changeNow("session_machines", () => [
			machineOfHost("other.example.com"),
		]);
		await settle();
		expect(written).toHaveLength(1);
		expect(written[0]?.agent_aliases).toEqual([{ from: "a", to: "b" }]);
		expect(written[0]?.session_machines).toContain("ssh:other.example.com");
	});

	it("that was not written is written again by 「再試行」", async () => {
		const save = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("EACCES"))
			.mockResolvedValue(undefined);
		const { saved, noted } = world(save);
		saved.changeNow("agent_aliases", (was) => was);
		expect(save).not.toHaveBeenCalled();
		saved.changeNow("agent_aliases", () => [{ from: "a", to: "b" }]);
		await settle();
		expect(noted.map((one) => one.key)).toEqual(["state_not_saved"]);
		await noted[0]?.actions?.find((one) => one.label === "再試行")?.run();
		await settle();
		expect(save).toHaveBeenCalledTimes(2);
		expect(noted).toHaveLength(1);
	});

	it("saves the model in passing, a failure said the same way", async () => {
		const save = vi
			.fn<() => Promise<void>>()
			.mockResolvedValueOnce(undefined)
			.mockRejectedValue(new Error("EACCES"));
		const { saved, noted, written } = world(save);
		saved.saveModelSaid();
		await settle();
		expect(written[0]?.workspaces.map((one) => one.canonical_path)).toContain(
			"/srv/api",
		);
		expect(noted).toEqual([]);
		saved.saveModelSaid();
		await settle();
		expect(noted.map((one) => one.key)).toEqual(["state_not_saved"]);
	});
});
