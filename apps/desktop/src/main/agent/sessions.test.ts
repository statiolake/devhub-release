import { describe, expect, it, vi } from "vitest";
import { FakePtyServer } from "../pty/fakePtyServer.js";
import { AgentSessions, PASTE_SUBMIT_DELAY_MS } from "./sessions.js";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const WORKSPACE = "11111111-1111-4111-8111-111111111111";

function sessions() {
	const local = new FakePtyServer();
	const host = new FakePtyServer();
	const agents = new AgentSessions(async (machine) =>
		machine === "local" ? local : host,
	);
	return { local, host, agents };
}

const spec = {
	machine: "local" as const,
	agentId: AGENT,
	workspaceId: WORKSPACE,
	root: "/w",
	command: { file: "claude", args: [], env: {} },
	runs: "cli" as const,
};

describe("an Agent's PTY, through the PTY server", () => {
	it("starts on its Workspace's machine and is listed while it runs", async () => {
		const { local, host, agents } = sessions();
		await agents.launch(spec);
		expect([...local.ptys.keys()]).toEqual([AGENT]);
		expect(host.ptys.size).toBe(0);
		expect(await agents.list("local")).toEqual([
			{ agentId: AGENT, workspaceId: WORKSPACE, activity: "0" },
		]);
		local.end(AGENT);
		expect(await agents.list("local")).toEqual([]);
	});

	it("reads the screens asked for, with the title its program set", async () => {
		const { local, agents } = sessions();
		await agents.launch(spec);
		local.show(AGENT, "> ready", "✳ Claude");
		const round = await agents.round("local", [AGENT]);
		expect(round.screens.get(AGENT)).toEqual({
			agentId: AGENT,
			screen: "> ready",
			oscTitle: "✳ Claude",
			oscProgress: "",
		});
		expect(round.live[0]?.activity).toBe("1");
	});

	it("delivers a message as a bracketed paste and a Return of its own, after an Escape that interrupts", async () => {
		vi.useFakeTimers();
		try {
			const { local, agents } = sessions();
			await agents.launch(spec);
			const sent = agents.inject("local", AGENT, "one\ntwo", true);
			await vi.advanceTimersByTimeAsync(PASTE_SUBMIT_DELAY_MS * 2);
			await sent;
			expect(
				local.typed.map(({ id, input }) => ({
					id,
					sent:
						input.kind === "keys"
							? input.keys.map((key) => key.spelled).join("")
							: input.kind === "text"
								? input.text
								: input.kind,
				})),
			).toEqual([
				{ id: AGENT, sent: "<Esc>" },
				{ id: AGENT, sent: "\u001b[200~one\rtwo\u001b[201~" },
				{ id: AGENT, sent: "<CR>" },
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("tells its program's pid, and ends the PTY on terminate", async () => {
		const { local, agents } = sessions();
		await agents.launch(spec);
		expect(await agents.panePid("local", AGENT)).toBe(1000);
		await agents.terminate("local", AGENT);
		await agents.terminate("local", AGENT);
		expect(local.killed).toEqual([AGENT]);
	});

	it("starts a GUI Agent's host as the Agent's host, not as a CLI to view", async () => {
		const { local, agents } = sessions();
		await agents.launch({ ...spec, runs: "host" });
		expect(local.ptys.get(AGENT)?.spec.owner).toEqual({
			kind: "agent-host",
			agentId: AGENT,
		});
	});

	it("counts an Agent as launching until its PTY runs, and a restart too", async () => {
		const { local, agents } = sessions();
		let release!: () => void;
		const spawn = local.spawn.bind(local);
		local.spawn = async (pty) => {
			await new Promise<void>((resolve) => {
				release = resolve;
			});
			await spawn(pty);
		};
		const launching = agents.launch(spec);
		await Promise.resolve();
		expect(agents.isLaunching(AGENT)).toBe(true);
		release();
		await launching;
		expect(agents.isLaunching(AGENT)).toBe(false);
		await agents.respawn(spec);
		expect(local.respawned).toEqual([AGENT]);
	});
});
