/**
 * Opening an Agent on a machine Tailscale SSH holds for a sign-in, against
 * an ssh that is not one (`fakeSsh.fixture.ts`, `DEVHUB_FAKE_TAILSCALE`).
 *
 * The launch says at once that its machine waits for the person (`held`), so
 * nobody is kept waiting for it, and the Agent's pane says the sign-in with
 * its link. The launch goes on underneath and runs once when the sign-in
 * goes through. One that does not finish is the launch's failure, with its
 * reason; launched again, the Agent starts. Closed while it waits, it leaves
 * nothing.
 */

import { FAKE_TMUX } from "../runtime/sshRuntime.testKit.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModel } from "../../model/appModel.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { makeSocketDir } from "../../model/scratch.testKit.js";
import { NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import {
	memoryRecords,
	AGENTS_OFF,
} from "../agent/conversation/limitResume.testKit.js";
import type { Runtime } from "../runtime/runtime.js";
import { FAKE_SSH, FAKE_SSH_VERSION } from "../runtime/fakeSsh.fixture.js";
import { SshRuntime } from "../runtime/ssh.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, PortFailure } from "../terminal/ports.js";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import type { PtyServer } from "../pty/ptyServer.js";
import { engineOn } from "../agentEngine/inMain.testKit.js";
import { wireAgents } from "./agentWiring.js";
import { bothRead } from "../../model/refusal.js";
import { fakeOf } from "../../model/fake.testKit.js";

const HOST = "tailnet-box";
const WORKSPACE = workspaceId("00000000-0000-4000-8000-0000000000f1");
const AGENT = agentId("00000000-0000-4000-8000-0000000000f2");

let bin: string;
let scratch: string;
let tailscale: string;
let control: string;
const runtimes: SshRuntime[] = [];

beforeAll(async () => {
	bin = await mkdtemp(join(tmpdir(), "devhub-signin-start-ssh-"));
	await writeFile(join(bin, "ssh"), FAKE_SSH, { mode: 0o700 });
	return () => rm(bin, { recursive: true, force: true });
});

beforeEach(async () => {
	scratch = await mkdtemp(join(tmpdir(), "devhub-signin-start-"));
	tailscale = join(scratch, "ts");
	await mkdir(tailscale);
	control = join(makeSocketDir("tsst"), "c");
});

afterEach(async () => {
	for (const runtime of runtimes.splice(0)) await runtime.dispose();
	await rm(scratch, { recursive: true, force: true });
});

async function until(
	what: string,
	condition: () => boolean | Promise<boolean>,
): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error(`never: ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/**
 * The wiring of one Workspace on a held machine. Its Agent's session is
 * made with a command on that machine, so the start waits where every
 * command there waits: on the sign-in, until it is given up (`cancel`).
 */
function wired() {
	const machine = new SshRuntime({
		host: HOST,
		controlDirectory: control,
		sshPath: join(bin, "ssh"),
		sshVersion: FAKE_SSH_VERSION,
		localEnvironment: {
			...process.env,
			SHELL: "/bin/sh",
			DEVHUB_FAKE_TAILSCALE: tailscale,
			DEVHUB_FAKE_SSH_LOG: join(scratch, "ssh.log"),
		},
		tmux: FAKE_TMUX,
	});
	runtimes.push(machine);
	const model = new AppModel(
		new Workspace(
			WORKSPACE,
			workspaceLocation({ kind: "local", path: "/srv/api" }),
		),
	);
	const sessionsMade: string[] = [];
	/** Why each session that waited was not made. */
	const givenUp: unknown[] = [];
	const server: PtyServer = new FakePtyServer();
	server.spawn = async (_spec, cancel = new CancellationToken()) => {
		const made = await machine
			.exec({
				argv: ["/bin/echo", "made"],
				deadline: OperationDeadline.in(500),
				cancel,
				limits: {
					stdoutBytes: 4096,
					stderrBytes: 4096,
					overflow: { kind: "truncate" },
				},
			})
			.catch((failure: unknown) => {
				givenUp.push(failure);
				throw failure;
			});
		sessionsMade.push(made.stdout.toString("utf8").trim());
	};
	const machineRuntime = () =>
		fakeOf<Runtime>("Runtime", {
			id: machine.id,
			home: () => Promise.resolve("/home/testuser"),
			makeDirectory: () => Promise.resolve(),
			claudeShell: () => Promise.resolve({}),
			names: { host: HOST },
			ptyPlan: undefined,
			deepestExisting: undefined,
			linkAt: () => Promise.resolve(undefined),
		});
	const wiring = wireAgents({
		ptys: () => Promise.resolve(server),
		model: () => model,
		machineOf: () => machine.id,
		machineRuntime,
		report: (message) => {
			throw new Error(`nothing ends in these tests: ${message}`);
		},
		observed: () => undefined,
		clientVersion: "0.0.0-test",
		profileTag: "0123456789ab",
		settings: AGENTS_OFF,
		heldMessages: memoryRecords(),
		goalJudge: NO_GOAL_JUDGE,
		engine: engineOn(machineRuntime),
		folderTrust: {
			check: () =>
				Promise.resolve({
					servers: [],
					leftOut: [],
					programsOff: [],
					keepOut: [],
					projectRoot: "/srv/api",
				}),
		},
		signInOf: () => machine.tailscaleSignIn(),
	});
	const { adapter } = wiring;
	const profile = AgentProfile.create(
		agentProfileId("mine"),
		"Mine",
		"custom",
		"/usr/local/bin/my-agent",
		[],
		new Map(),
	);
	const said: string[] = [];
	/** The Agent launched as main launches it: the model has it already. */
	const launch = async (
		place = Promise.resolve(
			fakeOf<Workspace>("Workspace", { id: WORKSPACE, root: "/srv/api" }),
		),
	) => {
		const result = await adapter.launch(WORKSPACE, AGENT, profile, place, {
			step: (step) => {
				said.push(step);
				model.agentLaunchAt(AGENT, step);
			},
			held: () => said.push("held"),
		});
		if (result.kind === "started") model.agentLaunched(AGENT, result.profile);
		if (result.kind === "failed") model.agentLaunchFailed(AGENT, result);
		return result;
	};
	model.addAgent(WORKSPACE, AGENT, profile);
	/** What the pane of the Agent says after a round of its machine. */
	const pane = async () => {
		const round = await adapter.reconcile(machine.id);
		return round.observations.find((each) => each.agentId === AGENT)?.failure;
	};
	return {
		machine,
		adapter,
		model,
		launch,
		said,
		pane,
		sessionsMade,
		givenUp,
	};
}

describe("an Agent opened on a machine waiting for its Tailscale sign-in", () => {
	it("says the sign-in on its pane, and starts once when it goes through", async () => {
		const { machine, model, launch, said, pane, sessionsMade } = wired();

		const launched = launch();
		await until("whoever asked is let go", () => said.includes("held"));
		expect(machine.tailscaleSignIn()?.kind).toBe("waiting");
		expect(model.agent(AGENT)?.launch?.kind).toBe("under_way");

		const failure = await pane();
		expect(failure).toMatchObject({
			code: "machine_sign_in",
			signIn: {
				state: "waiting",
				host: HOST,
				url: "https://login.tailscale.com/a/fake1",
			},
		});
		expect(failure?.reason?.message).toContain(
			`Sign in to Tailscale for ${HOST}`,
		);
		expect(failure?.reason?.shown).toContain(
			`お知らせから ${HOST} の Tailscale にサインインしてください。`,
		);
		expect(sessionsMade).toEqual([]);

		await writeFile(join(tailscale, "approved"), "");
		expect(await launched).toMatchObject({ kind: "started" });
		expect(sessionsMade).toEqual(["made"]);
		expect(model.agent(AGENT)?.launch).toBeUndefined();
		expect(machine.tailscaleSignIn()).toBeUndefined();
	});

	it("fails with the reason of a sign-in that did not finish, and starts when it is launched again", async () => {
		const { machine, model, launch, said, sessionsMade } = wired();

		const launched = launch();
		await until("the sign-in waits", () => said.includes("held"));
		machine.cancelTailscaleSignIn();
		expect(await launched).toMatchObject({
			kind: "failed",
			code: "machine_sign_in",
		});
		expect(model.agent(AGENT)?.launch).toEqual({ kind: "failed" });
		expect(sessionsMade).toEqual([]);

		await writeFile(join(tailscale, "approved"), "");
		await machine.retryTailscaleSignIn();
		expect(await launch()).toMatchObject({ kind: "started" });
		expect(sessionsMade).toEqual(["made"]);
	});

	it("waits for its Workspace to open, starts nothing when it does not, and is closed at once meanwhile", async () => {
		const { adapter, launch, sessionsMade } = wired();
		expect(
			await launch(
				Promise.reject(
					new PortFailure("root_inaccessible", {
						reason: bothRead("no such folder"),
					}),
				),
			),
		).toMatchObject({
			kind: "failed",
			code: "workspace_unavailable",
			reason: bothRead("no such folder"),
		});
		const never = launch(new Promise(() => undefined));
		await adapter.close(AGENT);
		expect(await never).toEqual({ kind: "closed" });
		expect(sessionsMade).toEqual([]);
	});

	it("is closed at once while it waits, and starts nothing when the sign-in goes through", async () => {
		const { machine, adapter, launch, said, sessionsMade, givenUp } = wired();

		const launched = launch();
		await until("the sign-in waits", () => said.includes("held"));
		expect(await adapter.close(AGENT)).toEqual({ kind: "closed" });
		expect(await launched).toEqual({ kind: "closed" });
		await until("its session is given up", () => givenUp.length === 1);

		await writeFile(join(tailscale, "approved"), "");
		await until(
			"the sign-in is over",
			() => machine.tailscaleSignIn() === undefined,
		);
		expect(sessionsMade).toEqual([]);
	});
});
