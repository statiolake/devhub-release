/**
 * What the phone's page reaches of DevHub (`phoneParts.ts`): a call nothing
 * answers is a defect, a command with nothing to act on says so, and the
 * conversations are followed on a port of main's own to the engine. What a
 * phone may call is `webCalls.test.ts`'s, how a conversation is followed
 * `webConversations.test.ts`'s.
 */

import type { WorkspacePickerEvent } from "../../ipc/workspaceOpening.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { InvariantViolation } from "../../model/invariant.js";
import type { ChordHost } from "../shell/keyboard.js";
import { claude, addRunningAgent } from "../../model/agents.testKit.js";
import { groundOf } from "../shell/chords.testKit.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { PHONE_EDIT_CALLS } from "../../ipc/conversation.js";
import { PHONE_PAGE_CALLS } from "../../ipc/webWire.js";
import type { ConversationHandle } from "../agent/conversation/handle.js";
import type { PhoneParts } from "./phoneParts.js";
import type { Config } from "../../model/config.js";
import { fakeOf } from "../../model/fake.testKit.js";

const ports: { readonly port1: object; readonly port2: object }[] = [];
vi.mock("../electron.js", () => ({
	electron: {
		MessageChannelMain: class {
			readonly port1 = {};
			readonly port2 = {
				on: () => undefined,
				start: () => undefined,
				close: () => undefined,
				postMessage: () => undefined,
			};
			constructor() {
				ports.push(this);
			}
		},
	},
}));

const { answerPhone } = await import("./phoneParts.js");

/** What only a phone asks, answered: what the server is given, and each call by its channel. */
function answered(parts: Partial<PhoneParts> = {}) {
	const own = new Map<string, (...given: unknown[]) => unknown>();
	const given = answerPhone(
		fakeOf<Parameters<typeof answerPhone>[0]>("PageIpc", {
			handle: (channel: string, answer: (...given: never[]) => unknown) => {
				own.set(channel, answer as (...given: unknown[]) => unknown);
			},
			on: () => undefined,
		}),
		{
			links: { devhubLinkText: (link) => `text of ${link}` },
			keys: () => ({}) as ChordHost,
			conversations: fakeOf<PhoneParts["conversations"]>(
				"GuiConversations",
				{},
			),
			engine: {
				attachPage: () => 1,
				onRestarted: () => undefined,
			},
			drafts: { forPage: async () => "" },
			config: () => fakeOf<Config>("Config", { workspace_sources: [] }),
			...parts,
		},
	);
	return { given, own };
}

describe("what a phone's calls run", () => {
	it("answers a search with all of its run, a newer one ending the one before", async () => {
		const { own } = answered();
		const find = own.get(PHONE_PAGE_CALLS.findWorkspaces.channel);
		const events = (await find?.(null, "")) as WorkspacePickerEvent[];
		expect(events[0]).toMatchObject({ kind: "started", sourceCount: 0 });
		expect(events.at(-1)).toMatchObject({ kind: "completed" });
	});

	it("is what the window's page is answered with, and a channel nothing answers is a defect", () => {
		expect(() => answered().given.handler("devhub:no-such-channel")).toThrow(
			InvariantViolation,
		);
	});

	it("says by its title that a command has nothing to act on", async () => {
		// The Orchestrator that already runs is not started.
		const model = scratchModel();
		addRunningAgent(model, model.scratchWorkspaceId, anAgentId("a-1"), claude);
		model.setOrchestratorAgent(anAgentId("a-1"));
		const keys: Pick<ChordHost, "ground"> = {
			ground: () => groundOf(model),
		};
		const { own } = answered({ keys: () => keys as ChordHost });
		const answer = await own.get(PHONE_PAGE_CALLS.runCommandLine.channel)!(
			{ sender: null },
			"orchestrator_start",
		);
		expect(answer).toMatchObject({ kind: "refused" });
	});
});

describe("a held message a phone opens to change", () => {
	it("is held for the phone of the sign-in that asked", async () => {
		const edits: unknown[][] = [];
		const heard =
			(what: string) =>
			(...given: unknown[]) => {
				edits.push([what, ...given]);
				return Promise.resolve();
			};
		const its = fakeOf<ConversationHandle>("ConversationHandle", {
			startEditingPending: heard("start"),
			stopEditingPending: heard("stop"),
		});
		const { own } = answered({
			conversations: fakeOf<PhoneParts["conversations"]>("GuiConversations", {
				of: () => Promise.resolve(its),
			}),
		});
		const agent = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
		for (const call of Object.values(PHONE_EDIT_CALLS))
			await own.get(call.channel)!({ sender: "S1" }, agent, "p1");
		expect(edits).toEqual([
			["start", "p1", "phone:S1"],
			["stop", "p1", "phone:S1"],
		]);
	});
});

describe("the conversations a phone follows", () => {
	it("begin again when the engine was replaced", () => {
		const onRestarted = vi.fn();
		answered({ engine: { attachPage: () => 1, onRestarted } });
		expect(onRestarted).toHaveBeenCalledOnce();
		// A port is opened only for a conversation that is followed.
		expect(ports).toEqual([]);
	});
});
