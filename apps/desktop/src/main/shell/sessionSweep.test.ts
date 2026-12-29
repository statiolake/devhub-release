import { hushed } from "../../model/console.testKit.js";
import { OTHER_OWNER, OWNER } from "../terminal/tmux.testKit.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import type { AgentId } from "../../model/ids.js";
import type { MachineId } from "../../model/machineId.js";
import { describe, expect, it, vi } from "vitest";
import { heldMachines } from "../runtime/machineHolds.js";
import {
	sweepAccounting,
	type SweepAccounting,
} from "../terminal/sessionAccounting.js";
import { SessionSweeper } from "./sessionSweep.js";
import { heldAgentIds } from "../../model/snapshotKeys.js";
import { refuseEnding, toAdopt } from "../terminal/owner.js";
import { portFailure } from "../terminal/ports.js";
import type { SessionSweepWorld, SweepAdapter } from "./sessionSweep.js";
import type { MarkedSession, OwnedSessionRecord } from "../terminal/ports.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";
import type { AgentHostFiles } from "../agent/conversation/hostCommand.js";
import {
	heldState,
	before,
	theirs,
	mine,
	accounting,
	agentSession,
	workspaceSession,
	AGENT_TWO,
	AGENT_ONE,
	WORKSPACE_ONE,
} from "../terminal/sessionAccounting.testKit.js";
const WORKSPACE_TWO = aWorkspaceId("22222222-2222-4222-8222-222222222222");

const SCRATCH: OwnedSessionRecord = {
	kind: "scratch",
	sessionName: "devhub-scratch",
};

/**
 * One machine's tmux, as a sweep sees it.
 *
 * `unreachable` is a machine that does not answer at all, which is what an
 * `SshRuntime` whose host is down produces: the adapter never exists.
 */
class FakeMachine implements SweepAdapter {
	adapterAvailable = true;
	unreachable: string | undefined;
	readonly killed: string[] = [];
	readonly adopted: string[] = [];
	listings = 0;
	owner = OWNER;
	marked: MarkedSession[];

	personCommand(args: readonly string[]): string {
		return ["tmux", ...args].join(" ");
	}

	/** `records` are this DevHub's own; `marked` says otherwise. */
	constructor(records: OwnedSessionRecord[]) {
		this.marked = records.map((record) => ({ record, owner: OWNER }));
	}

	get sessions(): OwnedSessionRecord[] {
		return this.marked.map((one) => one.record);
	}

	set sessions(records: OwnedSessionRecord[]) {
		this.marked = records.map((record) => ({ record, owner: OWNER }));
	}

	readonly endedOn: string[] = [];
	async beginTransition() {
		return () => undefined;
	}
	async transitionEndOwn(socket: string): Promise<void> {
		this.endedOn.push(socket);
	}

	async markedSessions(): Promise<readonly MarkedSession[]> {
		this.listings += 1;
		return [...this.marked];
	}

	async closeMarkedSession(record: OwnedSessionRecord): Promise<void> {
		// As the runtime's (`OwnedSessions`): the server's own session never,
		// and one that is gone already done.
		if (record.kind === "pty-session") throw portFailure("conflict");
		const found = this.marked.find(
			(one) => one.record.sessionName === record.sessionName,
		);
		if (found === undefined) return;
		refuseEnding(record.sessionName, found.owner, this.owner);
		this.killed.push(record.sessionName);
		this.marked = this.marked.filter(
			(one) => one.record.sessionName !== record.sessionName,
		);
	}

	async adoptMarkedSession(record: OwnedSessionRecord): Promise<void> {
		if (record.kind === "pty-session") return;
		const found = this.marked.find(
			(one) => one.record.sessionName === record.sessionName,
		);
		if (
			found === undefined ||
			!toAdopt(record.sessionName, found.owner, this.owner)
		)
			return;
		this.adopted.push(record.sessionName);
		this.marked = this.marked.map((one) =>
			one === found ? { ...one, owner: this.owner } : one,
		);
	}
}

/** One machine's GUI Agent host directories, by Agent id. */
class FakeHostFiles implements AgentHostFiles {
	readonly removed: string[] = [];
	readonly adopted: string[] = [];
	/** What a directory says instead of being this DevHub's. */
	readonly owners = new Map<AgentId, string | undefined>();
	constructor(public directories: AgentId[] = []) {}

	async list() {
		return this.directories.map((agentId) => ({
			agentId,
			owner: this.owners.has(agentId) ? this.owners.get(agentId) : OWNER,
		}));
	}

	async adopt(agentId: AgentId, owner: string): Promise<void> {
		this.adopted.push(agentId);
		this.owners.set(agentId, owner);
	}

	async remove(agentId: AgentId): Promise<void> {
		this.removed.push(agentId);
		this.directories = this.directories.filter((one) => one !== agentId);
	}
}

class FakeWorld implements SessionSweepWorld {
	readonly adapters = new Map<MachineId, FakeMachine>();
	readonly hostFiles = new Map<MachineId, FakeHostFiles>();
	remembered_: MachineId[] = [];
	workspaceMachines_: MachineId[] = [THIS_MACHINE];
	accounted_: SweepAccounting = accounting([], []);
	readonly forgotten: MachineId[] = [];
	readonly postponements: [MachineId, string | undefined][] = [];
	readonly asked: MachineId[] = [];
	readonly hanging = new Set<MachineId>();
	/** Hosts that would ask for a Tailscale sign-in to be opened. */
	readonly checked = new Set<MachineId>();
	readonly openedQuietly: MachineId[] = [];

	async opensQuietly(machine: MachineId): Promise<boolean> {
		this.openedQuietly.push(machine);
		if (this.checked.has(machine)) return false;
		const found = this.adapters.get(machine);
		return found !== undefined && found.unreachable === undefined;
	}

	async adapterFor(machine: MachineId): Promise<SweepAdapter> {
		this.asked.push(machine);
		if (this.hanging.has(machine)) return new Promise(() => undefined);
		const found = this.adapters.get(machine);
		if (!found) throw new Error(`DevHub cannot reach ${machine}`);
		if (found.unreachable !== undefined) throw new Error(found.unreachable);
		return found;
	}

	async hostFilesFor(machine: MachineId): Promise<AgentHostFiles> {
		let files = this.hostFiles.get(machine);
		if (!files) {
			files = new FakeHostFiles();
			this.hostFiles.set(machine, files);
		}
		return files;
	}

	accounted(): SweepAccounting {
		return this.accounted_;
	}

	workspaceMachines(): readonly MachineId[] {
		return this.workspaceMachines_;
	}

	remembered(): readonly MachineId[] {
		return this.remembered_;
	}

	forget(machine: MachineId): void {
		this.forgotten.push(machine);
		this.remembered_ = this.remembered_.filter((one) => one !== machine);
	}

	left: { machine: MachineId; socket: string }[] = [];
	leftSockets(machine: MachineId): readonly string[] {
		return this.left.flatMap((one) =>
			one.machine === machine ? [one.socket] : [],
		);
	}
	socketEmptied(machine: MachineId, socket: string): void {
		this.left = this.left.filter(
			(one) => one.machine !== machine || one.socket !== socket,
		);
	}

	postponed(machine: MachineId, reason: string | undefined): void {
		this.postponements.push([machine, reason]);
	}

	readonly strayReports: [MachineId, string[]][] = [];
	strays(machine: MachineId, sessions: readonly MarkedSession[]): void {
		this.strayReports.push([
			machine,
			sessions.map((one) => one.record.sessionName),
		]);
	}
}

describe("an Agent held for a key its snapshot gives that could not be moved", () => {
	const model = [{ id: WORKSPACE_ONE, agents: [{ id: AGENT_ONE }] }];

	it("keeps its session and host files through a sweep", async () => {
		const world = new FakeWorld();
		world.adapters.set(
			THIS_MACHINE,
			new FakeMachine([
				agentSession(anAgentId(AGENT_TWO), aWorkspaceId(WORKSPACE_ONE)),
			]),
		);
		world.hostFiles.set(THIS_MACHINE, new FakeHostFiles([AGENT_TWO]));
		// What `appController` accounts with: the model's, and the held ones of
		// its state.
		world.accounted_ = sweepAccounting(model, heldAgentIds(heldState()), true);
		await new SessionSweeper(world).sweep(THIS_MACHINE);
		expect(world.adapters.get(THIS_MACHINE)!.killed).toEqual([]);
		expect(world.hostFiles.get(THIS_MACHINE)!.removed).toEqual([]);
	});

	it("closes and removes nothing in a run that did not begin from the last state saved, and goes on asking that machine", async () => {
		hushed("info");
		const world = new FakeWorld();
		world.workspaceMachines_ = [];
		world.adapters.set(
			THIS_MACHINE,
			new FakeMachine([
				SCRATCH,
				agentSession(anAgentId(AGENT_TWO), WORKSPACE_TWO),
			]),
		);
		world.hostFiles.set(THIS_MACHINE, new FakeHostFiles([AGENT_TWO]));
		world.accounted_ = accounting([], [], false);
		await new SessionSweeper(world).sweep(THIS_MACHINE);
		expect(world.adapters.get(THIS_MACHINE)!.killed).toEqual([]);
		expect(world.adapters.get(THIS_MACHINE)!.adopted).toEqual([]);
		expect(world.hostFiles.get(THIS_MACHINE)!.removed).toEqual([]);
		expect(world.forgotten).toEqual([]);
		// The next run knows, and takes them.
		world.accounted_ = accounting([], []);
		await new SessionSweeper(world).sweep(THIS_MACHINE);
		expect(world.adapters.get(THIS_MACHINE)!.killed).toHaveLength(2);
		expect(world.hostFiles.get(THIS_MACHINE)!.removed).toEqual([AGENT_TWO]);
		vi.restoreAllMocks();
	});
});

it("ends what is on a socket left while the machine was not asked, once, and not in a run that knows nothing", async () => {
	const world = new FakeWorld();
	const host = machineOfHost("test-host");
	world.workspaceMachines_ = [];
	const machine = new FakeMachine([]);
	world.adapters.set(host, machine);
	world.left = [
		{ machine: host, socket: "before" },
		{ machine: THIS_MACHINE, socket: "before" },
	];
	world.accounted_ = accounting([], [], false);
	await new SessionSweeper(world).sweep(host);
	expect(machine.endedOn).toEqual([]);
	world.accounted_ = accounting([], []);
	await new SessionSweeper(world).sweep(host);
	await new SessionSweeper(world).sweep(host);
	expect(machine.endedOn).toEqual(["before"]);
	expect(world.left).toEqual([{ machine: THIS_MACHINE, socket: "before" }]);
});

it("a run that does not know whether another machine goes by its id sweeps this one only, and asks the others again", async () => {
	hushed("warn");
	const world = Object.assign(new FakeWorld(), {
		doubted: "this machine did not say its own id",
	});
	world.workspaceMachines_ = [];
	const host = machineOfHost("test-host");
	for (const machine of [THIS_MACHINE, host])
		world.adapters.set(
			machine,
			new FakeMachine([agentSession(anAgentId(AGENT_TWO), WORKSPACE_TWO)]),
		);
	const sweeper = new SessionSweeper(world);
	expect(await sweeper.sweep(host)).toMatchObject({ kind: "postponed" });
	await sweeper.sweep(THIS_MACHINE);
	expect(world.adapters.get(host)!.listings).toBe(0);
	expect(world.adapters.get(THIS_MACHINE)!.killed).toHaveLength(1);
	expect(world.forgotten).not.toContain(host);
	vi.restoreAllMocks();
});

describe("whose sessions a sweep may close", () => {
	it("two profiles of one Mac on one host keep apart: each closes only its own", async () => {
		const world = new FakeWorld();
		const host = new FakeMachine([]);
		host.marked = [
			mine(agentSession(anAgentId(AGENT_ONE), aWorkspaceId(WORKSPACE_ONE))),
			theirs(agentSession(anAgentId(AGENT_TWO), WORKSPACE_TWO)),
		];
		world.adapters.set(machineOfHost("example"), host);
		world.workspaceMachines_ = [THIS_MACHINE, machineOfHost("example")];
		// Neither Agent is in this profile's model any more.
		world.accounted_ = accounting([], []);
		await new SessionSweeper(world).sweep(machineOfHost("example"));
		expect(host.killed).toEqual([`ag-${AGENT_ONE}`]);
		expect(host.sessions.map((one) => one.sessionName)).toEqual([
			`ag-${AGENT_TWO}`,
		]);
		expect(world.strayReports).toEqual([["ssh:example", [`ag-${AGENT_TWO}`]]]);
	});

	it("adopts before it closes, so an Agent from before owners runs on", async () => {
		const world = new FakeWorld();
		const local = new FakeMachine([]);
		local.marked = [
			before(agentSession(anAgentId(AGENT_ONE), aWorkspaceId(WORKSPACE_ONE))),
		];
		world.adapters.set(THIS_MACHINE, local);
		world.accounted_ = accounting([WORKSPACE_ONE], [AGENT_ONE]);
		const sweeper = new SessionSweeper(world);
		await sweeper.sweep(THIS_MACHINE);
		expect(local.adopted).toEqual([`ag-${AGENT_ONE}`]);
		expect(local.killed).toEqual([]);
		// Adopted, it is this DevHub's: once the Agent is gone, it is closed.
		world.accounted_ = accounting([WORKSPACE_ONE], []);
		await sweeper.sweep(THIS_MACHINE);
		expect(local.killed).toEqual([`ag-${AGENT_ONE}`]);
	});
});

describe("sweeping the machines DevHub has owned sessions on", () => {
	it("reaps the leftover terminal and Agent sessions on a host no Workspace uses", async () => {
		const world = new FakeWorld();
		const host = new FakeMachine([
			workspaceSession(WORKSPACE_TWO),
			agentSession(anAgentId(AGENT_TWO), WORKSPACE_TWO),
		]);
		world.adapters.set(machineOfHost("example"), host);
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));
		// The Workspace that was on it has been closed, so the machine is only
		// in the persisted set — which is the whole case this exists for.
		world.remembered_ = [machineOfHost("example")];

		await new SessionSweeper(world).sweepAll();

		expect(host.killed).toEqual([
			`ws-${WORKSPACE_TWO.slice(0, 20)}`,
			`ag-${AGENT_TWO}`,
		]);
		// It stays in the set: something was there this time, so it is asked
		// again next time rather than dropped on the strength of one clean run.
		expect(world.forgotten).toEqual([]);
	});

	it("touches nothing on a machine whose sessions the model still accounts for", async () => {
		const world = new FakeWorld();
		const host = new FakeMachine([
			workspaceSession(aWorkspaceId(WORKSPACE_ONE)),
			agentSession(anAgentId(AGENT_ONE), aWorkspaceId(WORKSPACE_ONE)),
		]);
		world.adapters.set(machineOfHost("example"), host);
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));
		world.workspaceMachines_ = [THIS_MACHINE, machineOfHost("example")];
		world.accounted_ = accounting([WORKSPACE_ONE], [AGENT_ONE]);

		await new SessionSweeper(world).sweepAll();

		expect(host.killed).toEqual([]);
		expect(world.forgotten).toEqual([]);
	});

	it("never sees a session that is not DevHub's, because the adapter never lists one", async () => {
		// The rule is the runtime's and this is the statement of what it buys:
		// a sweep can only kill what `markedSessions` returned, and that is only
		// what carries DevHub's whole marker tuple on DevHub's own socket. A
		// foreign session — another profile's, or a person's own tmux — is not
		// in the listing at all, so there is no decision here that could go
		// wrong about it.
		const world = new FakeWorld();
		const host = new FakeMachine([]);
		world.adapters.set(machineOfHost("example"), host);
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));
		world.remembered_ = [machineOfHost("example")];

		await new SessionSweeper(world).sweepAll();

		expect(host.killed).toEqual([]);
	});

	it("drops a machine that came up clean and has no Workspace left", async () => {
		const world = new FakeWorld();
		world.adapters.set(machineOfHost("example"), new FakeMachine([]));
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));
		world.remembered_ = [machineOfHost("example")];

		await new SessionSweeper(world).sweepAll();

		expect(world.forgotten).toEqual(["ssh:example"]);
		expect(world.remembered_).toEqual([]);
	});

	it("keeps this Mac even when it is clean, because a Workspace is always on it", async () => {
		const world = new FakeWorld();
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));

		await new SessionSweeper(world).sweepAll();

		expect(world.forgotten).toEqual([]);
	});

	it("leaves a host no Workspace is on pending when it would ask for a sign-in, and sweeps it when it connects", async () => {
		const world = new FakeWorld();
		const host = new FakeMachine([workspaceSession(WORKSPACE_TWO)]);
		world.adapters.set(machineOfHost("example"), host);
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));
		world.remembered_ = [machineOfHost("example")];
		// No master up, and Tailscale would hold a connection for a check.
		world.checked.add(machineOfHost("example"));
		const sweeper = new SessionSweeper(world);

		await sweeper.sweepAll();

		// Tried quietly, and let go of: no sign-in in front of the person for
		// a host they are not using, and nothing of it listed.
		expect(world.openedQuietly).toEqual(["ssh:example"]);
		expect(world.asked).toEqual(["local"]);
		expect(sweeper.pending).toEqual(["ssh:example"]);
		expect(world.forgotten).toEqual([]);

		world.checked.delete(machineOfHost("example"));
		sweeper.machineCameBack(machineOfHost("example"));
		await sweeper.sweep(machineOfHost("example"));

		expect(host.killed).toEqual([`ws-${WORKSPACE_TWO.slice(0, 20)}`]);
		expect(sweeper.pending).toEqual([]);
	});

	it("is on a machine no Workspace is on until it has swept it, and says so", async () => {
		const world = new FakeWorld();
		const host = new FakeMachine([workspaceSession(WORKSPACE_TWO)]);
		world.adapters.set(machineOfHost("example"), host);
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));
		world.remembered_ = [machineOfHost("example")];
		const sweeper = new SessionSweeper(world);

		const swept = sweeper.sweepAll();
		// While it is opened, and then while its sessions are listed.
		expect(heldMachines()).toEqual(["ssh:example"]);
		const list = vi.spyOn(host, "markedSessions");
		list.mockImplementation(async () => {
			expect(heldMachines()).toEqual(["ssh:example"]);
			return [];
		});
		await swept;
		expect(list).toHaveBeenCalled();
		list.mockRestore();
		expect(heldMachines()).toEqual([]);

		// Not opened, it is not on it any more either.
		world.checked.add(machineOfHost("example"));
		world.remembered_ = [machineOfHost("example")];
		await sweeper.sweepAll();
		expect(sweeper.pending).toEqual(["ssh:example"]);
		expect(heldMachines()).toEqual([]);

		// One with a Workspace on it is held by that alone.
		world.workspaceMachines_ = [THIS_MACHINE, machineOfHost("example")];
		const again = sweeper.sweep(machineOfHost("example"));
		expect(heldMachines()).toEqual([]);
		await again;
	});

	it("opens a machine a Workspace is on as it is, not quietly", async () => {
		const world = new FakeWorld();
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));
		world.adapters.set(machineOfHost("example"), new FakeMachine([]));
		world.workspaceMachines_ = [THIS_MACHINE, machineOfHost("example")];
		await new SessionSweeper(world).sweepAll();
		expect(world.openedQuietly).toEqual([]);
		expect([...world.asked].sort()).toEqual(["local", "ssh:example"]);
	});

	it("is not held up by a machine that does not answer", async () => {
		const world = new FakeWorld();
		const local = new FakeMachine([SCRATCH]);
		world.adapters.set(THIS_MACHINE, local);
		world.workspaceMachines_ = [machineOfHost("waiting"), THIS_MACHINE];
		// A host waiting on a sign-in: its adapter does not come back.
		world.hanging.add(machineOfHost("waiting"));
		const sweeper = new SessionSweeper(world);

		void sweeper.sweepAll();
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(local.killed).toEqual(["devhub-scratch"]);
	});

	it("keeps an unreachable machine pending, and sweeps it when it comes back", async () => {
		const world = new FakeWorld();
		const host = new FakeMachine([workspaceSession(WORKSPACE_TWO)]);
		host.unreachable = "ssh: connect to host example port 22: Host is down";
		world.adapters.set(machineOfHost("example"), host);
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));
		world.workspaceMachines_ = [THIS_MACHINE, machineOfHost("example")];
		world.accounted_ = accounting([], []);
		const sweeper = new SessionSweeper(world);

		await sweeper.sweepAll();

		expect(sweeper.pending).toEqual(["ssh:example"]);
		expect(host.killed).toEqual([]);
		expect(world.forgotten).toEqual([]);

		host.unreachable = undefined;
		sweeper.machineCameBack(machineOfHost("example"));
		await sweeper.sweep(machineOfHost("example"));

		expect(host.killed).toEqual([`ws-${WORKSPACE_TWO.slice(0, 20)}`]);
		expect(sweeper.pending).toEqual([]);
	});

	it("ignores a machine coming back that nothing is waiting on", async () => {
		const world = new FakeWorld();
		const host = new FakeMachine([]);
		world.adapters.set(machineOfHost("example"), host);
		const sweeper = new SessionSweeper(world);

		sweeper.machineCameBack(machineOfHost("example"));
		await Promise.resolve();

		expect(host.listings).toBe(0);
	});

	it("asks a machine with no tmux nothing, and calls it clean", async () => {
		const world = new FakeWorld();
		const host = new FakeMachine([]);
		host.adapterAvailable = false;
		world.adapters.set(machineOfHost("example"), host);
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));
		world.remembered_ = [machineOfHost("example")];

		await new SessionSweeper(world).sweepAll();

		expect(host.listings).toBe(0);
		expect(world.forgotten).toEqual(["ssh:example"]);
	});

	it("asks every machine even when one of them fails", async () => {
		const world = new FakeWorld();
		const good = new FakeMachine([workspaceSession(WORKSPACE_TWO)]);
		world.adapters.set(machineOfHost("good"), good);
		world.adapters.set(THIS_MACHINE, new FakeMachine([SCRATCH]));
		// `ssh:bad` has no adapter at all, which is a machine that cannot be
		// reached.
		world.workspaceMachines_ = [
			THIS_MACHINE,
			machineOfHost("bad"),
			machineOfHost("good"),
		];
		const sweeper = new SessionSweeper(world);

		await sweeper.sweepAll();

		expect(good.killed).toEqual([`ws-${WORKSPACE_TWO.slice(0, 20)}`]);
		expect(sweeper.pending).toEqual(["ssh:bad"]);
	});
});

/**
 * A GUI Agent's host keeps its files in a directory of its own, which the
 * Agent's stop or ending removes. An Agent that went while DevHub was not
 * there to see it — its row never written, or its state file lost — leaves
 * one behind, and the sweep that reaps its session takes that too.
 */
describe("sweeping the GUI Agents' host files", () => {
	it("removes the directory of an Agent nothing accounts for, and keeps the rest", async () => {
		const world = new FakeWorld();
		world.adapters.set(
			THIS_MACHINE,
			new FakeMachine([
				agentSession(anAgentId(AGENT_TWO), aWorkspaceId(WORKSPACE_ONE)),
			]),
		);
		world.hostFiles.set(
			THIS_MACHINE,
			new FakeHostFiles([AGENT_ONE, AGENT_TWO]),
		);
		world.accounted_ = accounting([WORKSPACE_ONE], [AGENT_ONE]);

		await new SessionSweeper(world).sweep(THIS_MACHINE);

		expect(world.adapters.get(THIS_MACHINE)!.killed).toEqual([
			`ag-${AGENT_TWO}`,
		]);
		expect(world.hostFiles.get(THIS_MACHINE)!.removed).toEqual([AGENT_TWO]);
		expect(world.hostFiles.get(THIS_MACHINE)!.directories).toEqual([AGENT_ONE]);
	});

	it("leaves the host files of another Mac's Agent, though both Macs file theirs in one place", async () => {
		hushed("info");
		const world = new FakeWorld();
		world.adapters.set(THIS_MACHINE, new FakeMachine([]));
		const old = anAgentId("cccccccc-cccc-4ccc-8ccc-cccccccccccc");
		const files = new FakeHostFiles([AGENT_ONE, AGENT_TWO, old]);
		files.owners.set(AGENT_ONE, undefined);
		files.owners.set(AGENT_TWO, OTHER_OWNER);
		files.owners.set(old, undefined);
		world.hostFiles.set(THIS_MACHINE, files);
		world.accounted_ = accounting([WORKSPACE_ONE], [AGENT_ONE]);
		const sweeper = new SessionSweeper(world);
		await sweeper.sweep(THIS_MACHINE);
		expect(files.removed).toEqual([]);
		// Its own from before directories said whose they are says so now.
		expect(files.adopted).toEqual([AGENT_ONE]);
		world.accounted_ = accounting([WORKSPACE_ONE], []);
		await sweeper.sweep(THIS_MACHINE);
		expect(files.removed).toEqual([AGENT_ONE]);
		vi.restoreAllMocks();
	});

	it("does not forget a machine it just removed host files from", async () => {
		const world = new FakeWorld();
		world.workspaceMachines_ = [THIS_MACHINE];
		world.remembered_ = [machineOfHost("build.example.com")];
		world.adapters.set(machineOfHost("build.example.com"), new FakeMachine([]));
		world.hostFiles.set(
			machineOfHost("build.example.com"),
			new FakeHostFiles([AGENT_TWO]),
		);

		await new SessionSweeper(world).sweep(machineOfHost("build.example.com"));

		expect(
			world.hostFiles.get(machineOfHost("build.example.com"))!.removed,
		).toEqual([AGENT_TWO]);
		expect(world.forgotten).toEqual([]);
	});

	it("keeps the directory of an Agent whose launch began while the files were being listed", async () => {
		// A GUI Agent's launch makes its host directory before its session,
		// and is accounted for by its launch from before that. A sweep that
		// read what is accounted for before listing the directories took a
		// launch that began in between for an Agent nobody has, removed the
		// directory under the host starting in it, and the host ended at
		// once: the Agent never started, and its ending read "there is no
		// host state at …". The startup sweep and an SSH host coming back
		// both run while Agents can be launched.
		const world = new FakeWorld();
		world.adapters.set(THIS_MACHINE, new FakeMachine([]));
		world.accounted_ = accounting([WORKSPACE_ONE], []);
		const files = new FakeHostFiles([]);
		files.list = async () => {
			// The launch begins, and makes its directory, while the listing runs.
			world.accounted_ = accounting([WORKSPACE_ONE], [AGENT_ONE]);
			files.directories = [AGENT_ONE];
			return [{ agentId: AGENT_ONE, owner: undefined }];
		};
		world.hostFiles.set(THIS_MACHINE, files);

		await new SessionSweeper(world).sweep(THIS_MACHINE);

		expect(files.removed).toEqual([]);
		expect(files.directories).toEqual([AGENT_ONE]);
	});

	it("postpones a machine whose host files cannot be read, like one that does not answer", async () => {
		const world = new FakeWorld();
		world.adapters.set(THIS_MACHINE, new FakeMachine([]));
		world.hostFilesFor = () => Promise.reject(new Error("permission denied"));

		const outcome = await new SessionSweeper(world).sweep(THIS_MACHINE);

		expect(outcome).toEqual({ kind: "postponed", reason: "permission denied" });
		expect(world.postponements).toEqual([["local", "permission denied"]]);
	});

	it("ends a sweep DevHub stopped on its way out as stopped, not as a machine that failed", async () => {
		const world = new FakeWorld();
		world.adapters.set(THIS_MACHINE, new FakeMachine([]));
		let fail: (error: Error) => void = () => undefined;
		world.hostFilesFor = () =>
			new Promise((_resolve, reject) => {
				fail = reject;
			});
		const said = hushed("info");
		const sweeper = new SessionSweeper(world);
		const sweeping = sweeper.sweep(THIS_MACHINE);
		await nextMoment();

		// The quit stops the sweep; what it was waiting on then fails under it.
		sweeper.stop();
		fail(portFailure("cancelled"));

		expect(await sweeping).toEqual({
			kind: "postponed",
			reason: "DevHub is going",
		});
		expect(world.postponements).toEqual([]);
		expect(sweeper.pending).toEqual([]);
		expect(String(said.mock.calls.at(-1)?.[0])).toContain(
			"stopped as DevHub goes (it ended on: リクエストはキャンセルされました。",
		);
	});

	it("still says a sweep that failed for another reason after it was stopped", async () => {
		const world = new FakeWorld();
		world.adapters.set(THIS_MACHINE, new FakeMachine([]));
		let fail: (error: Error) => void = () => undefined;
		world.hostFilesFor = () =>
			new Promise((_resolve, reject) => {
				fail = reject;
			});
		const said = hushed("error");
		const sweeper = new SessionSweeper(world);
		const sweeping = sweeper.sweep(THIS_MACHINE);
		await nextMoment();

		// Stopped, but what failed is not the stop: the pages are still served
		// and the runtimes still there, so it is the machine's failure.
		sweeper.stop();
		fail(new Error("permission denied"));

		expect((await sweeping).kind).toBe("postponed");
		expect(sweeper.pending).toEqual(["local"]);
		expect(String(said.mock.calls.at(-1)?.[0])).toContain(
			"local could not be swept (permission denied)",
		);
	});

	it("says a postponed machine until a sweep of it finishes", async () => {
		const world = new FakeWorld();
		world.adapters.set(THIS_MACHINE, new FakeMachine([]));
		const files = world.hostFilesFor.bind(world);
		world.hostFilesFor = () => Promise.reject(new Error("permission denied"));
		const sweeper = new SessionSweeper(world);
		await sweeper.sweep(THIS_MACHINE);
		world.hostFilesFor = files;
		await sweeper.sweep(THIS_MACHINE);
		expect(world.postponements).toEqual([
			["local", "permission denied"],
			["local", undefined],
		]);
	});
});
