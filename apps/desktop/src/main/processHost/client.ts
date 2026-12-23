/**
 * Main's side of the process host (`entry.ts`): a `ChildRunner` whose
 * children are started in a utility process instead of on main's thread.
 *
 * `spawn` is synchronous, and on Linux it forks: measured from main, with
 * its few hundred megabytes mapped, one spawn held main's thread for about
 * 8 ms (2 ms from a small Node process), and main starts tmux, git and the
 * Agents' host scripts several times a second — the largest single item in
 * main's profile (docs/decisions/processes.md, record 1). Here a
 * run costs main one message each way.
 *
 * Nothing about a run's meaning moves: `runBounded` keeps the deadline, the
 * cancellation and which failure wins, and ends a run with `kill`.
 *
 * It is also a `StreamRunner` (`terminal/streamRun.ts`): the long-lived
 * streams `openByteStream` starts — a remote Agent's journal over `ssh -T`
 * — are its children too. A stream handed a sink (a port to the process that
 * reads it), a source (one that writes its stdin) or a link (numbered ports
 * framed over both) has those ports transferred with it and never sends main
 * a byte of them; one without a sink or a link sends its chunks here.
 *
 * **When the host is gone.** A host that exits fails the runs it held, the
 * way a child that died would (a `spawn-error`, so `runBounded` reports a
 * failed command, and a stream's `ended` a failed stream, which its reader
 * attaches again), and the next run starts a new one. A host that keeps
 * dying is given up on (`process/supervised.ts`): runs and streams go back
 * to starting here, in main, until `restart`, and the person is told so
 * (`PROCESS_HOST_GIVEN_UP`). The host holds nothing between runs, so starting
 * it again is safe at any time: what was started here ends here, and the next
 * run is the new host's.
 */

import {
	helperEntry,
	SupervisedProcess,
	utilityProcess,
	type HelperLauncher,
	type HelperProcess,
} from "../process/supervised.js";
import {
	RUN_STREAM_HERE,
	type StreamEnds,
	type StreamExit,
	type StreamRun,
	type StreamRunner,
} from "../terminal/streamRun.js";
import {
	RUN_HERE,
	type ChildOutcome,
	type ChildRequest,
	type ChildRun,
	type ChildRunner,
	type OnOutput,
	type CommandSpec,
} from "../terminal/childRun.js";
import { OWN_SSH } from "../terminal/ownSsh.js";
import { streamTransferOf, type FromHost, type ToHost } from "./protocol.js";

/** The process host as its client talks to it. */
export type HostProcess = HelperProcess<ToHost, FromHost>;

export type ProcessHostLauncher = HelperLauncher<ToHost, FromHost>;

export const PROCESS_HOST_ENTRY = helperEntry("processHost");

/** The process host as an Electron utility process. */
export const electronHostLauncher: ProcessHostLauncher = utilityProcess(
	PROCESS_HOST_ENTRY,
	"DevHub Process Host",
);

/**
 * What the person is told once it is given up on: a fact until it is started
 * again, which `restart` is the button for.
 */
export const PROCESS_HOST_GIVEN_UP = {
	key: "process-host-given-up",
	summary: "DevHub のコマンド起動プロセスが停止しました。",
	detail:
		"続けて何度か終了したため、再起動していません。コマンドは DevHub 本体から起動するので、ターミナル、Git、エージェントはそのまま使えますが、キー入力への反応が遅くなることがあります。プロセスを再起動すると元に戻ります。",
	restart: "プロセスを再起動",
} as const;

/**
 * An environment as a plain object. Main's own `process.env` is what a
 * machine's commands default to (`SshRuntime`'s), and in Electron's browser
 * process it is a host object a utility process's `postMessage` refuses to
 * clone ("[object Object] could not be cloned"): every command for an SSH
 * host failed that way until this copy.
 */
function plainEnv(
	env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	const plain: Record<string, string> = {};
	for (const [name, value] of Object.entries(env))
		if (value !== undefined) plain[name] = value;
	return plain;
}

interface Pending {
	readonly settle: (outcome: ChildOutcome) => void;
	readonly onOutput: OnOutput | undefined;
}

interface Streaming {
	readonly settle: (exit: StreamExit) => void;
	readonly chunk: ((chunk: Uint8Array) => void) | undefined;
}

export interface ProcessHostRunner extends ChildRunner, StreamRunner {
	/** `SupervisedProcess.onGaveUp`: runs and streams start in main from now on. */
	onGaveUp(listener: () => void): () => void;
	/** `SupervisedProcess.restart`: the next run or stream is a new host's. */
	restart(): void;
	/**
	 * Settled once every run and stream the host was told to kill has been:
	 * waited for before `dispose`, which ends the host whatever it has still
	 * to read. A child it was not told of in time would outlive DevHub.
	 */
	killed(): Promise<void>;
	dispose(): void;
}

export function processHostRunner(
	launch: ProcessHostLauncher = electronHostLauncher,
	log?: (line: string) => void,
	now?: () => number,
): ProcessHostRunner {
	const pending = new Map<number, Pending>();
	const streams = new Map<number, Streaming>();
	let nextId = 1;
	/** What the host was told to kill and has not said it did. */
	const killing = new Set<number>();
	let noneKilling: (() => void)[] = [];
	const killDone = (id: number) => {
		killing.delete(id);
		if (killing.size > 0) return;
		const waiting = noneKilling;
		noneKilling = [];
		for (const resolve of waiting) resolve();
	};
	const kill = (
		type: "kill" | "stream-kill",
		id: number,
		target: HostProcess,
	) => {
		if (host.running !== target) return;
		killing.add(id);
		target.postMessage({ type, id });
	};

	const failAll = (why: string) => {
		const error = { message: why, code: undefined };
		const held = [...pending.values()];
		pending.clear();
		for (const run of held) run.settle({ kind: "spawn-error", error });
		const flowing = [...streams.values()];
		streams.clear();
		for (const stream of flowing) stream.settle({ kind: "spawn-error", error });
		// Nothing is left to say it of these.
		for (const id of [...killing]) killDone(id);
	};

	const ownSsh = OWN_SSH.teller();
	const received = (message: FromHost) => {
		if (message.type === "own-ssh") {
			ownSsh.heard(message);
			return;
		}
		if (message.type === "killed") {
			killDone(message.id);
			return;
		}
		if (message.type === "stream-data") {
			streams.get(message.id)?.chunk?.(message.chunk);
			return;
		}
		if (message.type === "stream-ended") {
			const stream = streams.get(message.id);
			streams.delete(message.id);
			stream?.settle(message.exit);
			return;
		}
		const run = pending.get(message.id);
		if (run === undefined) return;
		switch (message.type) {
			case "output":
				run.onOutput?.(message.chunk, message.stream);
				return;
			case "ended":
				pending.delete(message.id);
				run.settle(message.outcome);
				return;
			case "threw":
				pending.delete(message.id);
				run.settle({
					kind: "spawn-error",
					error: { message: message.message, code: undefined },
				});
				return;
		}
	};

	/** Started by the next run or stream: a host with nothing to run is not missed. */
	const host = new SupervisedProcess<ToHost, FromHost>({
		name: "process host",
		launch,
		follows: {
			again: "the next command starts it again",
			givenUp: "commands and streams start in main from now on",
		},
		received,
		ended: (end) => {
			ownSsh.gone();
			failAll(
				end.how === "disposed"
					? "DevHub is quitting"
					: end.how === "restarted"
						? "the process host was restarted"
						: `the process host ended (exit code ${String(end.code)})`,
			);
		},
		log,
		now,
	});

	return {
		run(request: ChildRequest, onOutput): ChildRun {
			if (!host.available) return RUN_HERE.run(request, onOutput);
			const id = nextId++;
			let settle: (outcome: ChildOutcome) => void = () => undefined;
			const outcome = new Promise<ChildOutcome>((resolve) => {
				settle = resolve;
			});
			pending.set(id, { settle, onOutput });
			const target = host.ensure();
			target.postMessage({
				type: "run",
				id,
				request: { ...request, env: plainEnv(request.env) },
			});
			return {
				outcome,
				kill: () => {
					if (pending.delete(id)) kill("kill", id, target);
				},
			};
		},
		open(spawn: CommandSpec, ends: StreamEnds): StreamRun {
			if (!host.available) return RUN_STREAM_HERE.open(spawn, ends);
			const reading = ends.sink === undefined && ends.link === undefined;
			const id = nextId++;
			let settle: (exit: StreamExit) => void = () => undefined;
			const exit = new Promise<StreamExit>((resolve) => {
				settle = resolve;
			});
			// Chunks for a reader here, kept until it asks: the host sends them
			// as they come, with no say from the reader in how fast.
			const queued: Uint8Array[] = [];
			let over = false;
			let wake: (() => void) | undefined;
			const ping = () => {
				const woken = wake;
				wake = undefined;
				woken?.();
			};
			streams.set(id, {
				settle: (ending) => {
					over = true;
					ping();
					settle(ending);
				},
				chunk: reading
					? (chunk) => {
							queued.push(chunk);
							ping();
						}
					: undefined,
			});
			const target = host.ensure();
			const { ports, transfer } = streamTransferOf(ends);
			try {
				target.postMessage(
					{
						type: "stream",
						id,
						spawn: { ...spawn, env: plainEnv(spawn.env) },
						ports,
					},
					transfer.length === 0 ? undefined : transfer,
				);
			} catch (failure: unknown) {
				// Never sent (a port that cannot be transferred): nothing to wait for.
				streams.delete(id);
				throw failure;
			}
			async function* read(): AsyncGenerator<Uint8Array> {
				if (!reading) return;
				for (;;) {
					const chunk = queued.shift();
					if (chunk !== undefined) {
						yield chunk;
						continue;
					}
					if (over) return;
					await new Promise<void>((resolve) => {
						wake = resolve;
					});
				}
			}
			return {
				stdout: read(),
				exit,
				kill: () => {
					if (streams.has(id)) kill("stream-kill", id, target);
				},
			};
		},
		onGaveUp: (listener) => host.onGaveUp(listener),
		restart: () => {
			host.restart();
		},
		killed: () =>
			killing.size === 0
				? Promise.resolve()
				: new Promise((resolve) => {
						noneKilling.push(resolve);
					}),
		dispose: () => {
			host.dispose();
		},
	};
}
