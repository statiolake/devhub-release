/**
 * Two parts of DevHub see an Agent being closed: its Stop, and the reconcile
 * round that finds its session gone while the Stop is still on its way out.
 *
 * The fakes hold each step where the race needs it: the session's kill, and the
 * conversation's first read of its host (which keeps its stop waiting, as a
 * live conversation still busy with its host does).
 */

import { settle } from "../agent/conversation/conversation.testKit.js";
import { anAgentId, aWorkspaceId, aPtyId } from "../../model/ids.testKit.js";
import { aMachine, anExecResult } from "../runtime/runtime.testKit.js";
import { describe, expect, it } from "vitest";
import { codex, addRunningAgent } from "../../model/agents.testKit.js";
import { AppModel } from "../../model/appModel.js";
import { sessionId, type AgentId } from "../../model/ids.js";
import {
	ENDING_SCRIPT,
	OVER_SCRIPT,
	SENT_LOG_SCRIPT,
	STREAM_EXIT,
	WRITE_EXIT,
} from "../agent/conversation/hostScript.js";
import type {
	ByteStream,
	ExecRequest,
	ExecResult,
} from "../runtime/runtime.js";
import { portFailure } from "../terminal/ports.js";
import { signInFailure } from "../runtime/sshFailures.js";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import type { PtyInfo } from "../pty/ptyServer.js";
import { ENGINE_GIVEN_UP, type EngineClient } from "../agentEngine/client.js";
import { engineOn } from "../agentEngine/inMain.testKit.js";
import { wantedTerminal } from "../agent/conversation/hostOver.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { wireAgentsWith } from "./agentWiring.testKit.js";
import { localWorkspace } from "../../model/workspaces.testKit.js";

const WORKSPACE = aWorkspaceId("00000000-0000-4000-8000-0000000000e1");
const AGENT = anAgentId("00000000-0000-4000-8000-0000000000e2");
const HOME = "/home/testuser";
const ptyOf = (agentId: AgentId) => aPtyId(`pty-${agentId}`);

function answered(stdout: string): ExecResult {
	return anExecResult({
		stdout: Buffer.from(stdout, "utf8"),
		stderr: "",
	});
}

/**
 * Where the host's files are when the wiring starts: there, or gone (removed by
 * a DevHub that quit before its Stop was written down, cleaned off the host, or
 * never at the path this DevHub computes, for a profile tag or a home that
 * moved).
 */
interface WiredOptions {
	readonly files?: "there" | "gone";
	readonly engine?: EngineClient;
	/** An id it ran under before, whose session is still there and cannot be ended. */
	readonly stuck?: AgentId;
}

function wired(options: WiredOptions = {}) {
	const model = new AppModel(localWorkspace("/srv/api", WORKSPACE));
	const profile = codex;
	addRunningAgent(model, WORKSPACE, AGENT, profile);

	let alive = true;
	/** Each kill of the session returns once this is released. */
	const kill = Promise.withResolvers<void>();
	/** The conversation's first read of its host answers once this is released. */
	const firstRead = Promise.withResolvers<void>();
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
		].map((agentId) => ({
			id: ptyOf(agentId),
			owner: { kind: "agent-host", agentId },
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
	const server = new FakePtyServer();
	server.list = () =>
		machineFailure !== undefined
			? Promise.reject(machineFailure)
			: Promise.resolve(listed());
	server.kill = async (id) => {
		if (options.stuck !== undefined && id === ptyOf(options.stuck))
			throw new Error("the server is gone");
		alive = false;
		await kill.promise;
	};

	const machine = aMachine({
		names: {},
		home: () => Promise.resolve(HOME),
		exec: async (request: ExecRequest): Promise<ExecResult> => {
			if (machineFailure !== undefined) throw machineFailure;
			const script = request.argv[2];
			if (script === SENT_LOG_SCRIPT) {
				await firstRead.promise;
				if (removed) {
					return anExecResult({
						code: WRITE_EXIT.stateMissing,
						stdout: "",
						stderr: Buffer.from(
							`there is no host state at ${String(request.argv[4])}\n`,
						),
					});
				}
				return answered("");
			}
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
			const { promise: ended, resolve: end } = Promise.withResolvers<
				number | null
			>();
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
	});

	const wiring = wireAgentsWith({
		ptys: () => Promise.resolve(server),
		model: () => model,
		machineRuntime: () => machine,
		report: (said) => {
			reports.push(said.summary);
		},
		earlierRuns: () => (options.stuck === undefined ? [] : [options.stuck]),
		engine: options.engine ?? engineOn(() => machine),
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

describe("closing a GUI Agent", () => {
	it("says nothing when a round finds its session gone while the Stop is under way", async () => {
		const { adapter, kill, firstRead, removals, reports } = wired();
		// The round that opens the conversation, which starts following.
		await adapter.reconcile(THIS_MACHINE);

		// The Stop kills the session…
		const stopped = adapter.close(AGENT);
		await settle();
		// …and a round sees it gone before the Stop has come back from the kill.
		const round = adapter.reconcile(THIS_MACHINE);
		await settle();
		kill.resolve();
		await settle();
		firstRead.resolve();

		expect(await stopped).toEqual({ kind: "closed" });
		expect((await round).exited).toEqual([AGENT]);
		expect(reports).toEqual([]);
		expect(removals).toHaveLength(1);
	});

	it("says nothing when it is stopped twice at once", async () => {
		const { adapter, kill, firstRead, removals, reports } = wired();
		await adapter.reconcile(THIS_MACHINE);

		// Before the first one came back: the second finds no session.
		const first = adapter.close(AGENT);
		await settle();
		const second = adapter.close(AGENT);
		await settle();
		kill.resolve();
		await settle();
		firstRead.resolve();

		expect(await first).toEqual({ kind: "closed" });
		expect(await second).toEqual({ kind: "closed" });
		expect(reports).toEqual([]);
		expect(removals).toHaveLength(1);
	});

	it("ends one whose session was gone before it was closed", async () => {
		const { adapter, kill, firstRead, removals, reports, vanish, round } =
			wired();
		kill.resolve();
		firstRead.resolve();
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
		firstRead.resolve();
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
		firstRead.resolve();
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
		firstRead.resolve();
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
 * Its row is still there: a Workspace close that has stopped its Agents is
 * still closing its terminals or removing its worktree, or a close failed at a
 * later step.
 */
describe("an Agent DevHub has ended", () => {
	it("says nothing when a round finds the row of an Agent a Workspace close stopped", async () => {
		const { adapter, kill, firstRead, removals, reports } = wired();
		kill.resolve();
		firstRead.resolve();
		await adapter.reconcile(THIS_MACHINE);

		await adapter.closeWorkspaceAgents(WORKSPACE);
		expect((await adapter.reconcile(THIS_MACHINE)).exited).toEqual([AGENT]);

		expect(reports).toEqual([]);
		expect(removals).toHaveLength(1);
	});

	it("says nothing when a round comes between a Stop's return and its row going", async () => {
		const { adapter, kill, firstRead, removals, reports } = wired();
		kill.resolve();
		firstRead.resolve();
		await adapter.reconcile(THIS_MACHINE);

		expect(await adapter.close(AGENT)).toEqual({ kind: "closed" });
		await adapter.reconcile(THIS_MACHINE);
		// A Stop retried after it.
		expect(await adapter.close(AGENT)).toEqual({ kind: "closed" });

		expect(reports).toEqual([]);
		expect(removals).toHaveLength(1);
	});

	it("opens no conversation again once it has ended", async () => {
		const { adapter, wiring, kill, firstRead } = wired();
		kill.resolve();
		firstRead.resolve();
		await adapter.reconcile(THIS_MACHINE);
		await adapter.close(AGENT);

		// A page that attaches while the row is still there.
		await expect(wiring.conversations.of(AGENT)).rejects.toThrow(
			/は閉じられたため、表示する会話はありません/u,
		);
		expect(wiring.conversations.registry.get(AGENT)).toBeUndefined();
	});
});

describe("a GUI Agent's /resume", () => {
	it("goes on with no session that still runs under an earlier id of the Agent and could not be ended", async () => {
		const LEFT = anAgentId("00000000-0000-4000-8000-0000000000e9");
		const { adapter, wiring, firstRead } = wired({ stuck: LEFT });
		firstRead.resolve();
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

describe("an Agent whose host files are gone", () => {
	const STATE_GONE =
		/^エージェントの CLI の記録がなくなっているため、.*そのセッションを新しいエージェントで再開してください。$/u;

	it("stays, saying so on its pane, when its session is gone too", async () => {
		const { firstRead, removals, reports, vanish, round } = wired({
			files: "gone",
		});
		firstRead.resolve();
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
		firstRead.resolve();
		await adapter.reconcile(THIS_MACHINE);
		await settle();

		for (let round = 0; round < 3; round += 1) {
			const [observation] = (await adapter.reconcile(THIS_MACHINE))
				.observations;
			expect(observation?.failure?.code).toBe("conversation_host_lost");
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
		firstRead.resolve();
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
		firstRead.resolve();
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
 * Codex's words were "Error: stdin is not a terminal". The host never gives its
 * CLI a terminal, so one that asked for it was started on its interactive path.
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
