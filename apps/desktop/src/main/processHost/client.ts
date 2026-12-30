/**
 * Main's side of the process host (`entry.ts`): the children of `runBounded`
 * and `openByteStream`, started in a utility process because `spawn` held
 * main's thread (`docs/decisions/processes.md`, record 1).
 *
 * A host that exits fails the runs it held with a `spawn-error`, the way a
 * child that died would, so a stream's reader attaches again. It holds nothing
 * between runs, so starting it again is safe at any time.
 */

import { KeptChunks } from "../terminal/keptChunks.js";
import { endedAs } from "../../model/endedWords.js";
import {
	GIVEN_UP_WORDS,
	GOES_ON_SLOWER,
	givenUpSummary,
} from "../../model/restartBudget.js";
import { HELPERS } from "../process/helpers.js";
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
	readByCaller,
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
import { definedEnvironment } from "../terminal/command.js";

export type HostProcess = HelperProcess<ToHost, FromHost>;

export type ProcessHostLauncher = HelperLauncher<ToHost, FromHost>;

export const PROCESS_HOST_ENTRY = helperEntry("processHost");

export const electronHostLauncher: ProcessHostLauncher = utilityProcess(
	PROCESS_HOST_ENTRY,
	HELPERS.processHost.serviceName,
);

/** A fact until it is started again, which `restart` is the button for. */
export const PROCESS_HOST_GIVEN_UP = {
	key: "process-host-given-up",
	summary: givenUpSummary(HELPERS.processHost.label),
	detail: `${GIVEN_UP_WORDS}コマンドは DevHub 本体から起動するので、ターミナル、Git、エージェントは${GOES_ON_SLOWER}プロセスを再起動すると元に戻ります。`,
	restart: "プロセスを再起動",
} as const;

interface Pending {
	readonly settle: (outcome: ChildOutcome) => void;
	readonly onOutput: OnOutput | undefined;
}

interface Streaming {
	readonly settle: (exit: StreamExit) => void;
	readonly chunk: ((chunk: Uint8Array) => void) | undefined;
}

export interface ProcessHostRunner extends ChildRunner, StreamRunner {
	onGaveUp(listener: () => void): () => void;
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

	/** A host with nothing to run is not missed. */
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
						: `the process host ended (${endedAs({ code: end.code })})`,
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
				// A copy: main's own `process.env`, which a machine's commands
				// default to, is a host object `postMessage` cannot clone.
				request: { ...request, env: definedEnvironment(request.env) },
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
			const reading = readByCaller(ends);
			const id = nextId++;
			let settle: (exit: StreamExit) => void = () => undefined;
			const exit = new Promise<StreamExit>((resolve) => {
				settle = resolve;
			});
			const chunks = new KeptChunks<Uint8Array>();
			if (!reading) chunks.end();
			streams.set(id, {
				settle: (ending) => {
					chunks.end();
					settle(ending);
				},
				chunk: reading
					? (chunk) => {
							chunks.add(chunk);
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
						spawn: { ...spawn, env: definedEnvironment(spawn.env) },
						ports,
					},
					transfer.length === 0 ? undefined : transfer,
				);
			} catch (failure: unknown) {
				// The port could not be transferred, so it was never sent: nothing to wait
				// for.
				streams.delete(id);
				throw failure;
			}
			return {
				stdout: chunks.read(),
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
