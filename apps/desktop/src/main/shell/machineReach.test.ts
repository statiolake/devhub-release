/**
 * A machine that does not answer, to the person (`machineReach.ts`): one
 * condition however often it is asked, and reached again because they asked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { SYSTEM_CLOCK } from "../../model/clock.js";
import { machineOfHost } from "../../model/machineId.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { fakeOf } from "../../model/fake.testKit.js";
import {
	operationId,
	operationToken,
	requestedLocation,
	type ProviderEvent,
} from "../../model/intents.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { holdMachine } from "../runtime/machineHolds.js";
import type { TailscaleSignIn } from "../runtime/tailscaleCheck.js";
import { servicesWith } from "./lateServices.testKit.js";
import {
	machineNoticeKey,
	MachineReach,
	TROUBLE_STANDS_MS,
} from "./machineReach.js";
import { OpenedFolders, type OpenedFoldersPorts } from "./openedFolder.js";
import { quietNotices } from "./notices.testKit.js";
import { tailscaleSignInKey } from "./tailscaleSignInNotice.js";

const HOST = machineOfHost("example.com");
const ON_HOST = workspaceId("550e8400-e29b-41d4-a716-4466554400c0");
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400e0");
const claude = AgentProfile.create(
	agentProfileId("claude"),
	"Claude",
	"claude",
	"claude",
);

/** A model with a Workspace on the host. */
function withHost() {
	const model = scratchModel();
	model.addWorkspace(
		new Workspace(
			ON_HOST,
			workspaceLocation({ kind: "ssh", host: "example.com", path: "/srv/api" }),
		),
	);
	return model;
}

const machine = vi.hoisted(() => ({
	id: "ssh:example.com",
	names: { host: "example.com" },
	silence: vi.fn(),
	reach: vi.fn(),
	tailscaleSignIn: vi.fn<() => TailscaleSignIn | undefined>(),
	reading: () => ({ lastFailure: undefined }),
	realpath: vi.fn(),
	stat: () => Promise.resolve("directory"),
}));
/** Whether DevHub has a runtime for the machine; one that has none is made by asking for it. */
const live = vi.hoisted(() => ({ machine: true }));
const disposed = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../runtime/registry.js", async (original) => ({
	...(await original<typeof import("../runtime/registry.js")>()),
	runtimeById: () => machine,
	runtimeForRequested: () => machine,
	liveRuntimes: () => [
		{ id: "local", tailscaleSignIn: () => undefined },
		...(live.machine ? [machine] : []),
	],
	disposeRuntime: disposed,
}));

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	machine.tailscaleSignIn.mockReturnValue(undefined);
	live.machine = true;
	machine.silence.mockReturnValue({ since: 0 });
	machine.reach.mockResolvedValue(undefined);
});

/** Each `MachineReach` made: it hears of every hold until it is stopped. */
const made: MachineReach[] = [];
afterEach(() => {
	for (const each of made.splice(0)) each.stop();
	vi.useRealTimers();
});

function world() {
	const notices = quietNotices();
	/** The Workspaces open now; one on the host, or none. */
	const open = { model: withHost() };
	addRunningAgent(open.model, ON_HOST, AGENT, claude, "none");
	const forget = vi.fn();
	const reach = new MachineReach({
		model: () => open.model,
		services: servicesWith({
			terminals: { runtimes: { forget: () => undefined } },
		}),
		notices,
		devhubCommands: { forget },
		wakeAgents: () => undefined,
		clock: SYSTEM_CLOCK,
	});
	made.push(reach);
	const stands = () => notices.board.holds(machineNoticeKey(HOST));
	const silence = (since?: { readonly since: number }) => {
		machine.silence.mockReturnValue(since);
		reach.moved(HOST);
	};
	const settle = () => vi.advanceTimersByTime(TROUBLE_STANDS_MS);
	return { silence, settle, reach, open, notices, forget, stands };
}

describe("a machine that does not answer", () => {
	it("is told once it has been so for a while, in the machine's name, and once", () => {
		const { reach, silence, settle, notices, stands } = world();
		silence({ since: 0 });
		reach.failed(HOST, undefined);
		expect(stands()).toBe(false);
		settle();
		expect(stands()).toBe(true);
		reach.failed(HOST, "もう一度");
		silence({ since: 0 });
		settle();
		expect(notices.board.history().map((one) => one.summary)).toEqual([
			"example.com から応答がありません。",
		]);
	});

	it("does not come and go with a connection that answers now and then", () => {
		const { silence, settle, stands, notices } = world();
		silence(undefined);
		for (let time = 0; time < 5; time += 1) {
			silence({ since: 0 });
			vi.advanceTimersByTime(TROUBLE_STANDS_MS - 1);
			silence(undefined);
		}
		expect(notices.board.history()).toEqual([]);
		silence({ since: 0 });
		settle();
		for (let time = 0; time < 5; time += 1) {
			silence(undefined);
			vi.advanceTimersByTime(TROUBLE_STANDS_MS - 1);
			expect(stands()).toBe(true);
			silence({ since: 0 });
		}
		silence(undefined);
		settle();
		expect(stands()).toBe(false);
	});

	it("is not begun with to ask, once it is let go of", () => {
		const { silence, settle, stands } = world();
		live.machine = false;
		silence({ since: 0 });
		settle();
		expect(machine.silence).not.toHaveBeenCalled();
		expect(stands()).toBe(false);
	});

	it("is said by its rows alone when no Agent is on it", () => {
		const { silence, settle, stands, open } = world();
		open.model = withHost();
		silence({ since: 0 });
		settle();
		expect(stands()).toBe(false);
	});

	it("is not said of one that answers, whose Agents cannot be read: that is", () => {
		const { reach, silence, settle, notices, stands } = world();
		silence(undefined);
		reach.failed(HOST, "tmux が応答しません。");
		settle();
		expect(notices.board.history()[0]).toMatchObject({
			summary: "example.com のエージェントの状態を読み取れません。",
			detail: "tmux が応答しません。DevHub は自動で読み取りを続けます。",
		});
		reach.answered(HOST);
		settle();
		expect(stands()).toBe(false);
	});

	it("is reached when the person asks for something on it, and says at once when it was not", async () => {
		const { reach, open, silence, stands } = world();
		open.model = withHost();
		expect(await reach.reach(HOST)).toBe(true);
		machine.reach.mockRejectedValue(new Error("no route"));
		expect(await reach.reach(HOST)).toBe(false);
		expect(stands()).toBe(true);
		// What DevHub does about it moves, and it still does not answer.
		silence({ since: 1 });
		expect(stands()).toBe(true);
		silence(undefined);
		expect(stands()).toBe(false);
	});

	it("is not reached when it answers", async () => {
		machine.silence.mockReturnValue(undefined);
		const { reach } = world();
		expect(await reach.reach(HOST)).toBe(true);
		expect(machine.reach).not.toHaveBeenCalled();
	});
});

describe("a machine whose sign-in did not finish", () => {
	it("says so again when the person goes to it, and only to it", () => {
		const { reach, notices } = world();
		const signIn: TailscaleSignIn = {
			kind: "failed",
			host: "example.com",
			reason: "timed-out",
		};
		machine.tailscaleSignIn.mockReturnValue(signIn);
		const again = vi.spyOn(notices.board, "again");
		reach.wentTo({ kind: "local" });
		expect(again).not.toHaveBeenCalled();
		reach.wentTo({ kind: "ssh", host: "example.com" });
		expect(again).toHaveBeenCalledExactlyOnceWith(
			tailscaleSignInKey(HOST, "failed"),
		);
	});
});

describe("a machine no Workspace is on", () => {
	it("is let go of, with what stands about it; one with a Workspace is kept", () => {
		const { reach, open, forget, stands, silence, settle } = world();
		silence({ since: 0 });
		settle();
		expect(stands()).toBe(true);
		reach.releaseIdle();
		expect(disposed).not.toHaveBeenCalled();
		expect(reach.silenceOf(ON_HOST)).toEqual({ silence: { since: 0 } });
		open.model = scratchModel();
		reach.releaseIdle();
		expect(disposed).toHaveBeenCalledExactlyOnceWith(HOST);
		expect(forget).toHaveBeenCalledWith(HOST);
		expect(stands()).toBe(false);
	});

	it("is kept while DevHub is on it for itself, and let go of after", () => {
		const { reach, open } = world();
		open.model = scratchModel();
		const release = holdMachine(HOST);
		reach.releaseIdle();
		expect(disposed).not.toHaveBeenCalled();
		release();
		expect(disposed).toHaveBeenCalledExactlyOnceWith(HOST);
	});

	it("is kept while a folder on it is being opened, until it is open or left", async () => {
		const { reach, open } = world();
		open.model = scratchModel();
		let found: (path: string) => void = () => undefined;
		machine.realpath.mockReturnValue(
			new Promise<string>((resolve) => (found = resolve)),
		);
		const token = operationToken(
			operationId("550e8400-e29b-41d4-a716-446655440000"),
			1,
		);
		const events: string[] = [];
		const folders = new OpenedFolders(
			fakeOf<OpenedFoldersPorts>("OpenedFoldersPorts", {
				accept: (event: ProviderEvent) => {
					events.push(event.type);
				},
			}),
		);
		const ask = () =>
			folders.find({
				kind: "resolve_workspace_path",
				token,
				location: requestedLocation({
					kind: "ssh",
					host: "example.com",
					path: "/srv/api",
				}),
			});
		const opening = ask();
		reach.releaseIdle();
		expect(disposed).not.toHaveBeenCalled();
		found("/srv/api");
		await opening;
		expect(events).toEqual(["workspace_path_resolved"]);
		// Nothing opened it here, so nothing is on it from then.
		expect(disposed).toHaveBeenCalledExactlyOnceWith(HOST);

		disposed.mockClear();
		void ask();
		reach.releaseIdle();
		expect(disposed).not.toHaveBeenCalled();
		folders.leave({ kind: "leave_opening", agentIds: [], resolving: token });
		expect(disposed).toHaveBeenCalledExactlyOnceWith(HOST);
	});
});
