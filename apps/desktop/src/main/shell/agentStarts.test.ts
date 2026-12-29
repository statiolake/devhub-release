import { OWNER } from "../terminal/tmux.testKit.js";
import { describe, expect, it, vi } from "vitest";
import type { Workspace } from "../../model/workspace.js";
import type { Agent } from "../../model/agent.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import { AgentStarts } from "./agentStarts.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type { AgentHosts } from "./agentHosts.js";
import { aMachine } from "../runtime/runtime.testKit.js";

const WORKSPACE = workspaceId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const AGENT = agentId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
/** The person's own command: the fewest steps a launch has. */
const PROFILE = AgentProfile.create(
	agentProfileId("mine"),
	"Mine",
	"custom",
	"mine",
	[],
	new Map(),
);

function starting(
	session: () => Promise<void>,
	/** The Agent as the model has it. */
	agent?: Pick<Agent, "launch" | "ask">,
) {
	const sessions = {
		launch: vi.fn(session),
		terminate: vi.fn(() => Promise.resolve()),
	};
	const removeTree = vi.fn(() => Promise.resolve());
	const starts = new AgentStarts(
		{
			owner: OWNER,
			model: () =>
				fakeOf("AppModel", {
					agent: () => agent,
					workspace: () => fakeOf<Workspace>("Workspace", { machine: "local" }),
				}),
			machineRuntime: () =>
				aMachine({
					removeTree,
				}),
			report: () => {},
		},
		{
			sessions: fakeOf("AgentSessions", sessions),
			registry: fakeOf("ConversationRegistry", {
				close: () => Promise.resolve(),
			}),
			hosts: fakeOf("AgentHosts", {
				forget: () => {},
				signInOf: () => undefined,
				machineOfAgent: () => "local",
				stateDirectory: () => Promise.resolve("/home/user/state/agent"),
				launched: async (
					...[, profile, { ready }]: Parameters<AgentHosts["launched"]>
				) => {
					await ready();
					return { file: profile.command, args: [], env: {} };
				},
				inSession: (...[, command]: Parameters<AgentHosts["inSession"]>) =>
					command,
			}),
		},
	);
	const launch = () =>
		starts.launch(
			WORKSPACE,
			AGENT,
			PROFILE,
			Promise.resolve(
				fakeOf<Workspace>("Workspace", { id: WORKSPACE, root: "/srv/api" }),
			),
			{ step: () => {}, held: () => {} },
		);
	return { starts, sessions, removeTree, launch };
}

describe("an Agent's launch", () => {
	it("is over at once when its Agent is closed, and what it made goes behind it", async () => {
		let made = () => {};
		const { starts, sessions, launch } = starting(
			() => new Promise<void>((resolve) => (made = resolve)),
		);
		const launched = launch();
		await vi.waitFor(() => expect(sessions.launch).toHaveBeenCalled());

		expect(await starts.close(AGENT)).toBe(true);
		expect(await launched).toEqual({ kind: "closed" });
		expect(sessions.terminate).not.toHaveBeenCalled();

		made();
		await vi.waitFor(() =>
			expect(sessions.terminate).toHaveBeenCalledWith({
				machine: "local",
				agentId: AGENT,
			}),
		);
		expect(await starts.close(AGENT)).toBe(false);
	});

	it("ends the wait for its start when its Agent is closed, which waits for who waited", async () => {
		const { starts, launch } = starting(() => new Promise(() => undefined));
		void launch();
		const waited = starts.untilStarted(AGENT);
		expect(await starts.close(AGENT)).toBe(true);
		await expect(waited).rejects.toThrow("closed before it had started");
	});

	it("that failed is waited for until one after it has started", async () => {
		const answers = [
			() => Promise.reject(new Error("no answer")),
			() => Promise.resolve(),
		];
		const { starts, launch } = starting(() => answers.shift()!());

		expect(await launch()).toMatchObject({ kind: "failed" });
		let started = false;
		const waited = starts.untilStarted(AGENT).then(() => (started = true));
		await Promise.resolve();
		expect(started).toBe(false);

		expect(await launch()).toEqual({ kind: "started", profile: PROFILE });
		await waited;
		expect(await starts.close(AGENT)).toBe(false);
	});

	it("an earlier run left has what it may have made removed, by a try and by a close", async () => {
		const left = {
			launch: { kind: "failed" as const },
			ask: { extraArgs: [], stays: true, earlierRun: true as const },
		};
		const tried = starting(() => Promise.resolve(), left);
		// Its conversation asks first, and waits.
		void tried.starts.untilStarted(AGENT);
		expect(await tried.launch()).toEqual({ kind: "started", profile: PROFILE });
		const [removed] = tried.sessions.terminate.mock.invocationCallOrder;
		const [made] = tried.sessions.launch.mock.invocationCallOrder;
		expect(removed).toBeLessThan(made!);
		expect(tried.removeTree).toHaveBeenCalledWith("/home/user/state/agent");

		const closed = starting(() => Promise.resolve(), left);
		expect(await closed.starts.close(AGENT)).toBe(true);
		await vi.waitFor(() =>
			expect(closed.removeTree).toHaveBeenCalledWith("/home/user/state/agent"),
		);
		expect(closed.sessions.terminate).toHaveBeenCalledWith({
			machine: "local",
			agentId: AGENT,
		});
	});
});
