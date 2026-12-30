/**
 * The recogniser kept loaded: whisper.cpp's `whisper-server`
 * (`docs/agent-gui.md`, "Voice input": how it runs). A program per
 * transcription pays for a process, the model into GPU memory and Metal's
 * pipelines every time, a second or more on its own, which is the whole budget
 * of a tentative pass.
 *
 * The random path keeps every route from a web page or a program that tries
 * ports, `/load` (which would make it read a file named in the request)
 * included. It is not a boundary between the users of one Mac: whisper.cpp's
 * server takes its port and path on its command line and nowhere else (no
 * socket file, no open descriptor).
 *
 * It is stopped after `idleMs` with nothing asked, so the GPU memory is given
 * back.
 */

import { cutTo } from "../../model/cutText.js";
import { clamp } from "../../model/clamp.js";
import { freePort, LOOPBACK } from "../loopback.js";
import { stderrEnd } from "../../model/programSaid.js";
import { oneAtATime } from "../../model/inTurn.js";
import { pcmSeconds, type WhisperInstall } from "./whisper.js";
import { sleep, SYSTEM_CLOCK, type Clock } from "../../model/clock.js";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { availableParallelism } from "node:os";

import { failureText } from "../../model/failure.js";
import { endGroup, spawnWithOwner } from "../terminal/endsWithOwner.js";
import { childEnvironment } from "../shell/loginEnvironment.js";

import type { TranscribeOptions, Transcriber } from "./dictationStream.js";
import {
	cleanTranscript,
	recogniserNotReady,
	recogniserNotStarted,
	recogniserStopped,
	recogniserTooSlow,
	transcriptionDeadlineMs,
	wavFile,
} from "./whisper.js";

export interface WhisperServerDeps {
	readonly spawn: (binary: string, args: readonly string[]) => ChildProcess;
	readonly end: (child: ChildProcess) => void;
	readonly fetch: typeof fetch;
	readonly freePort: () => Promise<number>;
	readonly secret: () => string;
	readonly clock: Pick<Clock, "after">;
}

export const NODE_DEPS: WhisperServerDeps = {
	// It answers nobody but this DevHub, so it ends with it, however DevHub
	// does: one left behind keeps the model in memory for ever.
	spawn: (binary, args) => {
		const child = spawnWithOwner(
			{ file: binary, args, env: childEnvironment(), what: "group" },
			"ignore",
		);
		child.stdout.resume();
		return child;
	},
	// It has nothing to put away, and one that is wedged ends for no less.
	end: endGroup,
	fetch: (...args) => fetch(...args),
	freePort,
	secret: () => randomBytes(16).toString("hex"),
	clock: SYSTEM_CLOCK,
};

/**
 * Fewer than `whisperArgs` takes: Metal does the encoder and most of the
 * decoder, and the rest of the CPU is everything else's on the Mac.
 */
export function serverThreads(cores: number): number {
	return clamp(Math.floor(cores / 2), 2, 4);
}

/**
 * The server's command line. `-fa` is flash attention, faster on Metal and
 * whisper.cpp's default at `WHISPER_CPP_VERSION` (`scripts/build_whisper.py`); it is said so that a default changing
 * upstream does not quietly make dictation slower.
 */
export function serverArgs(options: {
	readonly model: string;
	readonly port: number;
	readonly path: string;
	readonly threads: number;
}): readonly string[] {
	return [
		"-m",
		options.model,
		"--host",
		LOOPBACK,
		"--port",
		String(options.port),
		"--request-path",
		options.path,
		"-t",
		String(serverThreads(options.threads)),
		"-fa",
		"-nt",
	];
}

/**
 * Both kinds decode at temperature 0 with no timestamps. A tentative pass
 * (`partial`) has no temperature fallback: it is thrown away a second later,
 * and a fallback (decoding again, hotter, when the first try looks unsure) is
 * several passes for one answer. The committed pass keeps it — 0.2 a step, best
 * of two, whisper.cpp server's defaults, named so they do not move under it —
 * because that is the text that stays.
 */
export function inferenceFields(
	options: TranscribeOptions,
): readonly (readonly [string, string])[] {
	return [
		["response_format", "text"],
		["no_timestamps", "true"],
		["temperature", "0"],
		["temperature_inc", options.partial === true ? "0" : "0.2"],
		["best_of", options.partial === true ? "1" : "2"],
		["language", options.language],
		...(options.prompt === undefined
			? []
			: [["prompt", options.prompt] as const]),
	];
}

interface Running {
	child: ChildProcess | undefined;
	base: string;
	ready: Promise<void>;
	exited: boolean;
}

export class WhisperServer implements Transcriber {
	readonly live = true;
	private running: Running | undefined;
	private readonly inTurn = oneAtATime();
	/** Calls the idle stop off. */
	private idle: (() => void) | undefined;

	constructor(
		private readonly install: Required<
			Pick<WhisperInstall, "server" | "model">
		>,
		private readonly deps: WhisperServerDeps = NODE_DEPS,
		private readonly options: {
			readonly idleMs: number;
			readonly startupMs: number;
		} = { idleMs: 10 * 60_000, startupMs: 90_000 },
	) {}

	/** Resolves when it answers. */
	warm(): Promise<void> {
		this.touch();
		return this.ensure().ready;
	}

	get started(): boolean {
		return this.running !== undefined;
	}

	transcribe(pcm: Uint8Array, options: TranscribeOptions): Promise<string> {
		return this.inTurn(() => this.request(pcm, options));
	}

	stop(): void {
		const running = this.running;
		this.running = undefined;
		this.idle?.();
		this.idle = undefined;
		if (running?.child !== undefined && !running.exited)
			this.deps.end(running.child);
	}

	private touch(): void {
		this.idle?.();
		this.idle = this.deps.clock.after(this.options.idleMs, () => {
			this.idle = undefined;
			this.stop();
		});
	}

	private ensure(): Running {
		if (this.running !== undefined && !this.running.exited) return this.running;
		const running: Running = {
			child: undefined,
			base: "",
			ready: Promise.resolve(),
			exited: false,
		};
		running.ready = this.start(running);
		// Nobody may be waiting yet (a warm-up); the failure is reported to the
		// request that does wait.
		running.ready.catch(() => undefined);
		this.running = running;
		return running;
	}

	private async start(running: Running): Promise<void> {
		const path = `/${this.deps.secret()}`;
		let stderr = "";
		const port = await this.deps.freePort();
		// Stopped while a port was found: start nothing that nobody will stop.
		if (this.running !== running)
			throw new Error("The recogniser was stopped.");
		running.base = `http://${LOOPBACK}:${port}${path}`;
		const child = this.deps.spawn(
			this.install.server,
			serverArgs({
				model: this.install.model,
				port,
				path,
				threads: availableParallelism(),
			}),
		);
		running.child = child;
		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (chunk: string) => {
			stderr = stderrEnd(stderr, chunk);
		});
		let gone = undefined as (() => Error) | undefined;
		child.on("error", (error) => {
			running.exited = true;
			gone = () => recogniserNotStarted(this.install.server, error);
		});
		child.on("exit", (code, signal) => {
			running.exited = true;
			if (this.running === running) this.running = undefined;
			gone = () => recogniserStopped({ code, signal }, stderr);
		});
		const deadline = Date.now() + this.options.startupMs;
		while (Date.now() < deadline && gone === undefined) {
			try {
				const response = await this.deps.fetch(`${running.base}/health`);
				if (response.ok) return;
			} catch {
				// Not listening yet.
			}
			await sleep(this.deps.clock, 100);
		}
		if (this.running === running) this.stop();
		throw gone?.() ?? recogniserNotReady(this.options.startupMs, stderr);
	}

	private async request(
		pcm: Uint8Array,
		options: TranscribeOptions,
	): Promise<string> {
		this.touch();
		const running = this.ensure();
		await running.ready;
		const form = new FormData();
		form.set(
			"file",
			new Blob([wavFile(pcm) as Uint8Array<ArrayBuffer>], {
				type: "audio/wav",
			}),
			"audio.wav",
		);
		for (const [name, value] of inferenceFields(options)) form.set(name, value);
		const seconds = pcmSeconds(pcm);
		const deadline = transcriptionDeadlineMs(seconds);
		let response: Response;
		try {
			response = await this.deps.fetch(`${running.base}/inference`, {
				method: "POST",
				body: form,
				signal: AbortSignal.timeout(deadline),
			});
		} catch (error: unknown) {
			// A server that does not answer is a server that is wedged.
			if (this.running === running) this.stop();
			if (error instanceof Error && error.name === "TimeoutError")
				throw recogniserTooSlow(deadline, error);
			throw new Error(`The recogniser did not answer: ${failureText(error)}`);
		}
		const body = await response.text();
		if (!response.ok || body.trimStart().startsWith('{"error"'))
			throw new Error(`The recogniser failed: ${cutTo(body.trim(), 400)}`);
		this.touch();
		return cleanTranscript(body);
	}
}
