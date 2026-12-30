import { type PtyId, readId } from "../../model/ids.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import { AgentSessions } from "./sessions.js";
import { isThisMachine, THIS_MACHINE } from "../../model/machineId.js";

const AGENT = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
const WORKSPACE = aWorkspaceId("11111111-1111-4111-8111-111111111111");

function sessions() {
	const local = new FakePtyServer();
	const host = new FakePtyServer();
	const agents = new AgentSessions(async (machine) =>
		isThisMachine(machine) ? local : host,
	);
	return { local, host, agents };
}

const spec = {
	machine: THIS_MACHINE,
	agentId: AGENT,
	workspaceId: WORKSPACE,
	root: "/w",
	command: { file: "claude", args: [], env: {} },
	runs: "cli" as const,
};

/** The PTY the Agent was given, by the id minted for it. */
function ptyIn(server: FakePtyServer): PtyId {
	const [id] = server.ptys.keys();
	if (id === undefined) throw new Error("no PTY runs");
	return readId<PtyId>(id)!;
}

describe("an Agent's PTY, through the PTY server", () => {
	it("starts on its Workspace's machine and is listed while it runs", async () => {
		const { local, host, agents } = sessions();
		await agents.launch(spec);
		expect([...local.ptys.values()].map((one) => one.spec.owner)).toEqual([
			{ kind: "agent", agentId: AGENT },
		]);
		const ptyId = ptyIn(local);
		expect(host.ptys.size).toBe(0);
		expect(await agents.list(THIS_MACHINE)).toEqual([
			{
				ptyId,
				agentId: AGENT,
				workspaceId: WORKSPACE,
				runs: "cli",
				title: "",
			},
		]);
		local.end(ptyId);
		expect(await agents.list(THIS_MACHINE)).toEqual([]);
	});

	it("says the title its program set, which is its own word for what it does", async () => {
		const { local, agents } = sessions();
		await agents.launch(spec);
		local.show(ptyIn(local), "> ready", "npm test");
		expect((await agents.list(THIS_MACHINE))[0]?.title).toBe("npm test");
	});

	it("tells its program's pid, and ends the PTY on terminate", async () => {
		const { local, agents } = sessions();
		await agents.launch(spec);
		expect(
			await agents.panePid({ machine: THIS_MACHINE, agentId: AGENT }),
		).toBe(1000);
		const ptyId = ptyIn(local);
		await agents.terminate({ machine: THIS_MACHINE, agentId: AGENT });
		await agents.terminate({ machine: THIS_MACHINE, agentId: AGENT });
		expect(local.killed).toEqual([ptyId]);
	});

	it("starts a GUI Agent's host as the Agent's host, not as a CLI to view", async () => {
		const { local, agents } = sessions();
		await agents.launch({ ...spec, runs: "host" });
		expect(local.ptys.get(ptyIn(local))?.spec.owner).toEqual({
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
		expect(local.respawned).toEqual([ptyIn(local)]);
	});
});
