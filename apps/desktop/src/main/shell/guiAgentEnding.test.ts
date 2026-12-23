/**
 * Closing a GUI Agent ends it once, and says nothing about it; and nothing but
 * DevHub's own close ends one.
 *
 * Two parts of DevHub see an Agent being closed: its Stop, and the reconcile
 * round that finds its session gone while the Stop is still on its way out.
 * Both end it through the one ending, so the files are removed once and the
 * round reads nothing of what is no longer there.
 *
 * An Agent whose session is gone without a close (the machine restarted, the
 * tmux server was killed) stays, asleep (`conversation.ts`, "Asleep").
 *
 * The fakes hold each step where the race needs it: the session's kill, and
 * the conversation's first read of its host (which keeps its stop waiting,
 * as live a conversation still busy with its host does).
 */

import { describe, expect, it } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { AppModel } from "../../model/appModel.js";
import { AgentProfile } from "../../model/agentProfile.js";
import {
	agentId,
	agentProfileId,
	workspaceId,
	sessionId,
} from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import {
	ENDING_SCRIPT,
	OVER_SCRIPT,
	SENT_LOG_SCRIPT,
	STREAM_EXIT,
	WRITE_EXIT,
} from "../agent/conversation/hostScript.js";
import { NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import {
	memoryRecords,
	AGENTS_OFF,
} from "../agent/conversation/limitResume.testKit.js";
import type {
	ByteStream,
	ExecRequest,
	ExecResult,
	Runtime,
} from "../runtime/runtime.js";
import { portFailure } from "../terminal/ports.js";
import { signInFailure } from "../runtime/sshFailures.js";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import type { PtyInfo } from "../pty/ptyServer.js";
import { ENGINE_GIVEN_UP, type EngineClient } from "../agentEngine/client.js";
import { engineOn } from "../agentEngine/inMain.testKit.js";
import { wantedTerminal } from "../agent/conversation/hostOver.js";
import { wireAgents } from "./agentWiring.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const WORKSPACE = workspaceId("00000000-0000-4000-8000-0000000000e1");
const AGENT = agentId("00000000-0000-4000-8000-0000000000e2");
const HOME = "/home/testuser";

function held(): {
	readonly promise: Promise<void>;
	readonly release: () => void;
} {
	let release = () => {};
	const promise = new Promise<void>((done) => (release = done));
	return { promise, release };
}

function answered(stdout: string): ExecResult {
	return {
		code: 0,
		signal: null,
		stdout: Buffer.from(stdout, "utf8"),
		stderr: Buffer.alloc(0),
	};
}

/**
 * Where the host's files are when the wiring starts: there, or gone — removed
 * by a DevHub that quit before its Stop was written down, cleaned off the
 * host, or never at the path this DevHub computes (a profile tag or a home
 * that moved).
 */
interface WiredOptions {
	readonly files?: "there" | "gone";
	/** Where its conversation runs. */
	readonly engine?: EngineClient;
	/** An id it ran under before, whose session is still there and cannot be ended. */
	readonly stuck?: string;
}

function wired(options: WiredOptions = {}) {
	const model = new AppModel(
		new Workspace(
			WORKSPACE,
			workspaceLocation({ kind: "local", path: "/srv/api" }),
		),
	);
	const profile = AgentProfile.create(
		agentProfileId("codex"),
		"Codex",
		"codex",
		"codex",
		[],
		new Map(),
	);
	addRunningAgent(model, WORKSPACE, AGENT, profile);

	let alive = true;
	/** Each kill of the session returns once this is released. */
	const kill = held();
	/** The conversation's first read of its host answers once this is released. */
	const firstRead = held();
	let removed = options.files === "gone";
	/** The journal, which holds only what DevHub writes of the host's end. */
	let journal = "";
	/** Streams that are following now, ended when the files go. */
	const streams = new Set<(code: number) => void>();
	const removals: string[] = [];
	const reports: string[] = [];

	const listed = (): PtyInfo[] =>
		[
			...(alive ? [AGENT] : []),
			...(options.stuck === undefined ? [] : [options.stuck]),
		].map((id) => ({
			id,
			kind: "agent-host",
			workspaceId: WORKSPACE,
			pid: 4242,
			tty: "/dev/pts/4",
			cols: 80,
			rows: 24,
			activity: "1",
			command: "node",
			written: "0:0:0",
			cwd: "/",
			title: "",
		}));
	/** What every command on the machine fails with now, the round's own listing too. */
	let machineFailure: Error | undefined;
	/** The machine's PTY server: the Agent's host, until it is killed. */
	const server = new FakePtyServer();
	server.list = () =>
		machineFailure !== undefined
			? Promise.reject(machineFailure)
			: Promise.resolve(listed());
	server.kill = async (id) => {
		if (id === options.stuck) throw new Error("the server is gone");
		alive = false;
		await kill.promise;
	};

	const machine = fakeOf<Runtime>("Runtime", {
		names: {},
		home: () => Promise.resolve(HOME),
		exec: async (request: ExecRequest): Promise<ExecResult> => {
			if (machineFailure !== undefined) throw machineFailure;
			const script = request.argv[2];
			if (script === SENT_LOG_SCRIPT) {
				await firstRead.promise;
				if (removed) {
					return {
						code: WRITE_EXIT.stateMissing,
						signal: null,
						stdout: Buffer.alloc(0),
						stderr: Buffer.from(
							`there is no host state at ${String(request.argv[4])}\n`,
						),
					};
				}
				return answered("");
			}
			// The host files gone are what `ENDING_SCRIPT` says "missing" for;
			// a killed session leaves no `exit`, which it says "vanished" for.
			if (script === ENDING_SCRIPT) {
				await firstRead.promise;
				return answered(
					removed ? "missing\n" : alive ? "running\n" : "vanished\n",
				);
			}
			if (script === OVER_SCRIPT) {
				if (journal !== "") return answered("known\n");
				journal = Buffer.from(request.stdin!).toString("utf8");
				return answered("");
			}
			if (script?.includes("wc -c <") === true)
				return answered(`${String(journal.length)}\n`);
			if (script?.includes("tail -c") === true)
				return answered(journal.slice(Number(request.argv[5]) - 1));
			return answered("");
		},
		spawnStream: (): ByteStream => {
			const refused = machineFailure;
			if (refused !== undefined) {
				const ended = Promise.reject(refused);
				ended.catch(() => undefined);
				return {
					stdout: (async function* (): AsyncGenerator<Buffer> {
						yield* [];
						throw refused;
					})(),
					ended,
					kill: () => {},
				};
			}
			if (removed || !alive) {
				return {
					stdout: (async function* () {})(),
					ended: Promise.resolve({
						code: removed ? STREAM_EXIT.stateMissing : STREAM_EXIT.hostOver,
						signal: null,
						stderr: Buffer.from(
							removed
								? "devhub-agent-stream: there is no host state at the directory\n"
								: "",
						),
					}),
					kill: () => {},
				};
			}
			let end: (code: number | null) => void = () => {};
			const ended = new Promise<number | null>((done) => (end = done));
			const stop = (code: number) => end(code);
			streams.add(stop);
			return {
				// Open until the stream ends, as a live `tail -f`'s is.
				stdout: (async function* (): AsyncGenerator<Buffer> {
					await ended;
					yield* [];
				})(),
				ended: ended.then((code) => {
					streams.delete(stop);
					return {
						code,
						signal: code === null ? "SIGTERM" : null,
						stderr: Buffer.from(
							code === STREAM_EXIT.stateMissing
								? "devhub-agent-stream: the journal of the directory cannot be read\n"
								: "",
						),
					};
				}),
				kill: () => end(null),
			};
		},
		removeTree: (path: string) => {
			removed = true;
			removals.push(path);
			return Promise.resolve();
		},
		ptyPlan: undefined,
		deepestExisting: undefined,
		linkAt: () => Promise.resolve(undefined),
	});

	const wiring = wireAgents({
		ptys: () => Promise.resolve(server),
		model: () => model,
		machineOf: () => THIS_MACHINE,
		machineRuntime: () => machine,
		report: (said) => {
			reports.push(said.summary);
		},
		observed: () => undefined,
		clientVersion: "0.0.0-test",
		profileTag: "0123456789ab",
		settings: AGENTS_OFF,
		heldMessages: memoryRecords(),
		goalJudge: NO_GOAL_JUDGE,
		earlierRuns: () => (options.stuck === undefined ? [] : [options.stuck]),
		engine: options.engine ?? engineOn(() => machine),
		folderTrust: {
			check: () =>
				Promise.resolve({
					servers: [],
					leftOut: [],
					programsOff: [],
					keepOut: [],
					projectRoot: "/",
				}),
		},
	});
	const { adapter } = wiring;
	return {
		adapter,
		wiring,
		kill,
		firstRead,
		removals,
		reports,
		vanish: () => {
			alive = false;
			for (const stop of [...streams]) stop(STREAM_EXIT.hostOver);
		},
		/** Every command on the machine fails with `failure` from now, its streams lost: or answers again. */
		failMachine: (failure: Error | undefined) => {
			machineFailure = failure;
			if (failure !== undefined) for (const stop of [...streams]) stop(255);
		},
		/** Somebody on the host removes the files under the running Agent. */
		clean: () => {
			removed = true;
			for (const stop of [...streams]) stop(STREAM_EXIT.stateMissing);
		},
		/** The next round, with everything it set going done. */
		round: async () => {
			await adapter.reconcile(THIS_MACHINE);
			await settle();
			return adapter.reconcile(THIS_MACHINE);
		},
	};
}

/**
 * Lets every step that can run, run. The engine is in this process, each
 * message to or from it a later turn of the loop (`agentEngine/inMain.ts`), so
 * it is turns that are waited: of a stretch of time a busy machine gives any
 * number.
 */
const settle = async (): Promise<void> => {
	for (let turn = 0; turn < 100; turn += 1)
		await new Promise((resolve) => setImmediate(resolve));
};

describe("closing a GUI Agent", () => {
	it("says nothing when a round finds its session gone while the Stop is under way", async () => {
		const { adapter, kill, firstRead, removals, reports } = wired();
		// The round that opens the conversation, which starts following.
		await adapter.reconcile(THIS_MACHINE);

		// The person closes it: the Stop kills the session…
		const stopped = adapter.close(AGENT);
		await settle();
		// …and a round sees it gone, and takes the conversation to end it,
		// before the Stop has come back from the kill.
		const round = adapter.reconcile(THIS_MACHINE);
		await settle();
		kill.release();
		await settle();
		firstRead.release();

		expect(await stopped).toEqual({ kind: "closed" });
		expect((await round).exited).toEqual([AGENT]);
		expect(reports).toEqual([]);
		expect(removals).toHaveLength(1);
	});

	it("says nothing when it is stopped twice at once", async () => {
		const { adapter, kill, firstRead, removals, reports } = wired();
		await adapter.reconcile(THIS_MACHINE);

		// Stop pressed again before the first one came back: the second finds
		// no session, and takes the conversation to end it.
		const first = adapter.close(AGENT);
		await settle();
		const second = adapter.close(AGENT);
		await settle();
		kill.release();
		await settle();
		firstRead.release();

		expect(await first).toEqual({ kind: "closed" });
		expect(await second).toEqual({ kind: "closed" });
		expect(reports).toEqual([]);
		expect(removals).toHaveLength(1);
	});

	it("ends one whose session was gone before it was closed", async () => {
		const { adapter, kill, firstRead, removals, reports, vanish, round } =
			wired();
		kill.release();
		firstRead.release();
		await round();
		vanish();
		await round();
		expect(await adapter.close(AGENT)).toEqual({ kind: "closed" });
		expect((await adapter.reconcile(THIS_MACHINE)).exited).toEqual([AGENT]);
		expect(reports).toEqual([]);
		expect(removals).toHaveLength(1);
	});
});

describe("a GUI Agent whose session is gone, and nobody closed it", () => {
	it("stays, asleep, its files kept and nothing said, round after round", async () => {
		const { firstRead, removals, reports, vanish, round } = wired();
		firstRead.release();
		await round();
		vanish();
		for (let rounds = 0; rounds < 3; rounds += 1) {
			const { exited, observations } = await round();
			expect(exited).toEqual([]);
			expect(observations).toMatchObject([
				{ agentId: AGENT, status: "idle", asleep: true, failure: undefined },
			]);
		}
		expect(reports).toEqual([]);
		expect(removals).toEqual([]);
	});

	it("stays the same for a DevHub that starts to find it so", async () => {
		const { firstRead, removals, reports, vanish, round } = wired();
		firstRead.release();
		vanish();
		const { exited, observations } = await round();
		expect(exited).toEqual([]);
		expect(observations).toMatchObject([{ status: "idle", asleep: true }]);
		expect(reports).toEqual([]);
		expect(removals).toEqual([]);
	});

	it("is not asleep but lost while its machine does not answer, which is not known to be gone", async () => {
		const {
			adapter,
			firstRead,
			removals,
			reports,
			failMachine,
			vanish,
			round,
		} = wired();
		firstRead.release();
		await round();
		failMachine(portFailure("timed_out"));
		vanish();
		await settle();
		for (let rounds = 0; rounds < 3; rounds += 1) {
			await expect(adapter.reconcile(THIS_MACHINE)).rejects.toThrow(
				/時間内に応答しませんでした/u,
			);
			await settle();
		}
		failMachine(undefined);
		const { exited, observations } = await round();
		expect(exited).toEqual([]);
		expect(observations).toMatchObject([
			{ status: "idle", asleep: true, failure: undefined },
		]);
		expect(reports).toEqual([]);
		expect(removals).toEqual([]);
	});
});

/**
 * An Agent DevHub has ended stays ended: its host files are gone because
 * DevHub removed them, and a round that still finds its row — a Workspace
 * close that has stopped its Agents and is still closing its terminals or
 * removing its worktree, or a close that failed at a later step — is not
 * news. It used to end the Agent a second time, outside the first ending's
 * window, read the ending of the files the first one had removed, and say
 * "there is no host state at …" app-wide.
 */
describe("an Agent DevHub has ended", () => {
	it("says nothing when a round finds the row of an Agent a Workspace close stopped", async () => {
		const { adapter, kill, firstRead, removals, reports } = wired();
		kill.release();
		firstRead.release();
		await adapter.reconcile(THIS_MACHINE);

		// The close's Agents step: done, and the row is still there until the
		// whole close is.
		await adapter.closeWorkspaceAgents(WORKSPACE);
		expect((await adapter.reconcile(THIS_MACHINE)).exited).toEqual([AGENT]);

		expect(reports).toEqual([]);
		expect(removals).toHaveLength(1);
	});

	it("says nothing when a round comes between a Stop's return and its row going", async () => {
		const { adapter, kill, firstRead, removals, reports } = wired();
		kill.release();
		firstRead.release();
		await adapter.reconcile(THIS_MACHINE);

		expect(await adapter.close(AGENT)).toEqual({ kind: "closed" });
		await adapter.reconcile(THIS_MACHINE);
		// And a Stop retried after it is the same ending, not another.
		expect(await adapter.close(AGENT)).toEqual({ kind: "closed" });

		expect(reports).toEqual([]);
		expect(removals).toHaveLength(1);
	});

	it("opens no conversation again once it has ended", async () => {
		const { adapter, wiring, kill, firstRead } = wired();
		kill.release();
		firstRead.release();
		await adapter.reconcile(THIS_MACHINE);
		await adapter.close(AGENT);

		// A page that attaches while the row is still there is told it ended,
		// rather than given a new conversation on files that are gone.
		await expect(wiring.conversations.of(AGENT)).rejects.toThrow(
			/は閉じられたため、表示する会話はありません/u,
		);
		expect(wiring.conversations.registry.get(AGENT)).toBeUndefined();
	});
});

describe("a GUI Agent's /resume", () => {
	it("goes on with no session that still runs under an earlier id of the Agent and could not be ended", async () => {
		const LEFT = "00000000-0000-4000-8000-0000000000e9";
		const { adapter, wiring, firstRead } = wired({ stuck: LEFT });
		firstRead.release();
		await adapter.reconcile(THIS_MACHINE);

		await expect(
			wiring.conversations.resume(AGENT, sessionId("s-left")),
		).rejects.toThrow(
			new RegExp(
				`earlier id ${LEFT}.*could not be ended: the server is gone`,
				"u",
			),
		);
	});
});

/**
 * Host files that are not there, and DevHub did not just remove: a DevHub that
 * quit between its Stop removing them and the Stop being written down (the row
 * comes back with the next DevHub), a host that cleaned them, or a path that
 * moved under the Agent (a profile tag, or a home, that changed).
 */
describe("an Agent whose host files are gone", () => {
	const STATE_GONE =
		/^エージェントの CLI の記録がなくなっているため、.*そのセッションを新しいエージェントで再開してください。$/u;

	it("stays, saying so on its pane, when its session is gone too", async () => {
		const { firstRead, removals, reports, vanish, round } = wired({
			files: "gone",
		});
		firstRead.release();
		vanish();
		const { exited, observations } = await round();
		expect(exited).toEqual([]);
		expect(observations[0]?.failure?.code).toBe("conversation_host_lost");
		expect(observations[0]?.failure?.reason?.shown).toMatch(STATE_GONE);
		expect(reports).toEqual([]);
		expect(removals).toEqual([]);
	});

	it("says so once, on its own pane, when they are not there to attach to", async () => {
		const { adapter, firstRead, reports } = wired({ files: "gone" });
		firstRead.release();
		await adapter.reconcile(THIS_MACHINE);
		await settle();

		// Every round after says the same, rather than trying again and
		// clearing it for a moment each time.
		for (let round = 0; round < 3; round += 1) {
			const [observation] = (await adapter.reconcile(THIS_MACHINE))
				.observations;
			expect(observation?.failure?.code).toBe("conversation_host_lost");
			// What is left to do with it, to the person; which files, to
			// whoever asked and the log.
			expect(observation?.failure?.reason?.shown).toMatch(STATE_GONE);
			expect(observation?.failure?.reason?.message).toContain(
				`このエージェントのホストの状態 ${HOME}/.devhub/agents-0123456789ab/${AGENT} が見つかりません。`,
			);
			await settle();
		}
		expect(reports).toEqual([]);
	});

	it("says so once, on its own pane, when the host cleans them while it runs", async () => {
		const { adapter, firstRead, reports, clean } = wired();
		firstRead.release();
		await adapter.reconcile(THIS_MACHINE);
		await settle();
		expect(
			(await adapter.reconcile(THIS_MACHINE)).observations[0]?.failure,
		).toBeUndefined();

		clean();
		await settle();
		const [observation] = (await adapter.reconcile(THIS_MACHINE)).observations;
		expect(observation?.failure?.code).toBe("conversation_host_lost");
		expect(observation?.failure?.reason?.shown).toMatch(STATE_GONE);
		expect(reports).toEqual([]);
	});
});

describe("a GUI Agent whose machine the round cannot list", () => {
	it("says the machine's sign-in on its pane, though the round fails for the whole machine", async () => {
		const { adapter, wiring, firstRead, failMachine } = wired();
		firstRead.release();
		await adapter.reconcile(THIS_MACHINE);
		await settle();
		const conversation = wiring.conversations.registry.get(AGENT);
		expect(conversation).toBeDefined();

		failMachine(signInFailure("tailnet-box", "the person cancelled it"));
		await settle();
		for (let round = 0; round < 2; round += 1) {
			await expect(adapter.reconcile(THIS_MACHINE)).rejects.toThrow(
				/Tailscale のサインインが完了しませんでした/u,
			);
			await settle();
		}
		const failure = conversation?.facts().observation.failure;
		expect(failure?.code).toBe("conversation_host_lost");
		expect(failure?.reason?.message).toContain("the person cancelled it");
		expect(failure?.reason?.shown).toBe(
			"エージェントのマシンにサインインできていないため、CLI に届きません。サインインし直してください。マシンに再びサインインすれば、DevHub は止まったところから続けます。",
		);
	});
});

/**
 * The person's case: a Codex GUI Agent that ended with "Error: stdin is not
 * a terminal". The host never gives its CLI a terminal, so a CLI that asked
 * for one was started on its interactive path: DevHub's bug, said as one.
 */
describe("a GUI Agent's CLI that wanted a terminal", () => {
	it("is told from an Agent's own ending", () => {
		expect(
			wantedTerminal({
				kind: "exited",
				code: 1,
				stderrTail: "Error: stdin is not a terminal\n",
			}),
		).toBe(true);
		expect(
			wantedTerminal({
				kind: "exited",
				code: 1,
				stderrTail: "the input device is not a TTY",
			}),
		).toBe(true);
		expect(
			wantedTerminal({ kind: "exited", code: 1, stderrTail: "rate limited" }),
		).toBe(false);
		expect(
			wantedTerminal({
				kind: "exited",
				code: 0,
				stderrTail: "stdin is not a terminal",
			}),
		).toBe(false);
	});
});

describe("a conversation engine that keeps dying", () => {
	it("is said once, as it is given up on", () => {
		const exits: ((code: number) => void)[] = [];
		const engine = engineOn(
			() => {
				throw new Error("no conversation is open");
			},
			() => ({
				postMessage: () => undefined,
				onMessage: () => undefined,
				onExit: (listener) => {
					exits.push(listener);
				},
				kill: () => undefined,
			}),
		);
		const { reports } = wired({ engine });
		for (let death = 0; death < 3; death += 1) {
			expect(reports).toEqual([]);
			engine.attachPage({});
			exits.at(-1)!(1);
		}
		expect(reports).toEqual([ENGINE_GIVEN_UP.summary]);
	});
});
