/**
 * Opening an Agent on a machine Tailscale SSH holds for a sign-in, against
 * an ssh that is not one (`fakeSsh.fixture.ts`, `DEVHUB_FAKE_TAILSCALE`).
 *
 * The person's press is answered at once: the launch returns while the
 * machine waits, so the Agent is in the model and its pane is on screen,
 * saying the sign-in — its link, and Retry. The start goes on underneath and
 * runs once when the sign-in goes through; a Retry while it waits starts
 * nothing a second time. A sign-in that does not finish is said on the pane,
 * with its reason, and Retry starts the Agent again.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModel } from "../../model/appModel.js";
import {
	AgentProfile,
	agentId,
	agentProfileId,
	displayPath,
	Workspace,
	workspaceId,
	workspaceLocation,
} from "../../model/domain.js";
import { makeSocketDir } from "../../model/testScratch.js";
import {
	memoryRecords,
	AGENTS_OFF,
} from "../agent/conversation/limitResumeTestKit.js";
import type { Runtime, RuntimeId } from "../runtime/runtime.js";
import { FAKE_SSH, FAKE_SSH_VERSION } from "../runtime/fakeSsh.fixture.js";
import { SshRuntime } from "../runtime/ssh.js";
import type { ToolDelivery } from "../runtime/toolDelivery.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import type { TmuxTerminalRuntime } from "../terminal/tmux.js";
import { agents } from "./adapters.js";
import { wireAgents } from "./agentWiring.js";

const HOST = "tailnet-box";
const WORKSPACE = workspaceId("00000000-0000-4000-8000-0000000000f1");
const AGENT = agentId("00000000-0000-4000-8000-0000000000f2");

const FAKE_TMUX: ToolDelivery = {
	tool: "tmux",
	version: "3.7c",
	directory: ".devhub-server/tmux",
	tarball: () => Promise.reject(new Error("no tmux is installed in this test")),
};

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
 * command there waits: on the sign-in.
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
			displayPath("/srv/api"),
		),
	);
	const sessionsMade: string[] = [];
	const changed: RuntimeId[] = [];
	const launchAgent = async () => {
		const made = await machine.exec({
			argv: ["/bin/echo", "made"],
			deadline: OperationDeadline.in(500),
			cancel: new CancellationToken(),
			limits: {
				stdoutBytes: 4096,
				stderrBytes: 4096,
				overflow: { kind: "truncate" },
			},
		});
		sessionsMade.push(made.stdout.toString("utf8").trim());
	};
	const wiring = wireAgents({
		runtimeFor: () =>
			Promise.resolve({ launchAgent } as unknown as TmuxTerminalRuntime),
		model: () => model,
		machineOf: () => machine.id,
		machineRuntime: () =>
			({
				id: machine.id,
				home: () => Promise.resolve("/home/testuser"),
				makeDirectory: () => Promise.resolve(),
				claudeShell: () => Promise.resolve({}),
				where: ` on ${HOST}`,
			}) as unknown as Runtime,
		report: (message) => {
			throw new Error(`nothing ends in these tests: ${message}`);
		},
		clientVersion: "0.0.0-test",
		profileTag: "0123456789ab",
		settings: AGENTS_OFF,
		limitResumes: memoryRecords(),
		heldMessages: memoryRecords(),
		injections: memoryRecords(),
		folderTrust: {
			check: () =>
				Promise.resolve({ servers: [], leftOut: [], projectRoot: "/srv/api" }),
		},
		signInOf: () => machine.tailscaleSignIn(),
		startChanged: (_agentId, on) => changed.push(on),
	});
	const adapter = agents();
	if (!adapter) throw new Error("the Agent adapter was not registered");
	const profile = AgentProfile.create(
		agentProfileId("codex"),
		"Codex",
		"codex",
		"/usr/local/bin/codex",
		[],
		new Map(),
		"tui",
	);
	/** The person opens the Agent: the launch, then the model taking it. */
	const open = async () => {
		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			profile,
			"tui",
			"/srv/api",
			"Codex 1",
		);
		if (result.kind === "started")
			model.addAgent(WORKSPACE, AGENT, profile, "tui");
		return result;
	};
	/** What the pane of the Agent says after a round of its machine. */
	const pane = async () => {
		const round = await adapter.reconcile(machine.id);
		return round.observations.find((each) => each.agentId === AGENT)?.failure;
	};
	return { machine, adapter, wiring, open, pane, sessionsMade, changed };
}

describe("an Agent opened on a machine waiting for its Tailscale sign-in", () => {
	it("is on screen at once with the sign-in and Retry, and starts once when it goes through", async () => {
		const { machine, wiring, open, pane, sessionsMade, changed } = wired();

		// Answered while the machine waits: no press goes unanswered.
		expect(await open()).toEqual({ kind: "started" });
		expect(machine.tailscaleSignIn()?.kind).toBe("waiting");
		expect(wiring.startOf(AGENT)).toEqual({
			kind: "starting",
			machine: machine.id,
		});

		// Its pane says the sign-in, with the link and the Retry it offers.
		const failure = await pane();
		expect(failure).toMatchObject({
			code: "machine_sign_in",
			notStarted: true,
			signIn: {
				state: "waiting",
				host: HOST,
				url: "https://login.tailscale.com/a/fake1",
			},
		});
		expect(failure?.detail).toContain(`Sign in to Tailscale for ${HOST}`);

		// Retry while the sign-in still waits: the same pane, nothing started
		// a second time.
		wiring.retryStart(AGENT);
		expect((await pane())?.code).toBe("machine_sign_in");
		expect(sessionsMade).toEqual([]);

		await writeFile(join(tailscale, "approved"), "");
		await until("the Agent has started", () => sessionsMade.length > 0);
		await until("the start is over", () => wiring.startOf(AGENT) === undefined);
		expect(sessionsMade).toEqual(["made"]);
		expect(changed).toContain(machine.id);
		expect(machine.tailscaleSignIn()).toBeUndefined();
	});

	it("says a sign-in that did not finish on the pane, and Retry starts it again", async () => {
		const { machine, wiring, open, pane, sessionsMade } = wired();

		expect(await open()).toEqual({ kind: "started" });
		await until(
			"the sign-in waits",
			() => machine.tailscaleSignIn()?.kind === "waiting",
		);
		machine.cancelTailscaleSignIn();
		await until(
			"the start failed",
			() => wiring.startOf(AGENT)?.kind === "failed",
		);

		const failure = await pane();
		expect(failure).toMatchObject({
			code: "machine_sign_in",
			notStarted: true,
			signIn: { state: "failed", host: HOST },
		});
		expect(failure?.detail).toContain("did not finish");
		expect(sessionsMade).toEqual([]);

		// Retry: signs in again, and starts the Agent once it goes through.
		await writeFile(join(tailscale, "approved"), "");
		await machine.retryTailscaleSignIn();
		wiring.retryStart(AGENT);
		await until("the Agent has started", () => sessionsMade.length > 0);
		expect(sessionsMade).toEqual(["made"]);
		await until("the start is over", () => wiring.startOf(AGENT) === undefined);
	});
});
