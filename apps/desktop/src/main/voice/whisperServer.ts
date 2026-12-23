/**
 * The recogniser kept loaded: whisper.cpp's `whisper-server`, as
 * `devhub-whisper-server` (`scripts/build_whisper.py`).
 *
 * Streaming dictation transcribes the utterance being spoken about once a
 * second, and each utterance once more when it ends (`dictationStream.ts`).
 * A program per transcription — what `whisper.ts` does with the CLI — pays
 * for a process, the model into GPU memory and Metal's pipelines every time,
 * a second or more on its own, which is the whole budget. So the server is
 * started once and asked over HTTP.
 *
 * It listens on 127.0.0.1 only, on a port chosen free just before it starts,
 * and every route it has sits under a random path (`--request-path`), so the
 * path is the key: a web page or a program that tries ports does not find the
 * routes, `/load` (which would make it read a file named in the request)
 * included. It is not a boundary between the users of one Mac: whisper.cpp's
 * server takes its port and path on its command line and nowhere else (no
 * socket file, no open descriptor). It is built without libcurl, so it can
 * still fetch nothing.
 *
 * It is started lazily — when the microphone is about to be used (`warm`) or
 * a transcription is asked for — and stopped after `idleMs` with nothing
 * asked, so the GPU memory is given back when dictation is not in use. A
 * server that exits or stops answering is started again by the next request.
 * Requests are one at a time: one GPU.
 */

import { sleep, SYSTEM_CLOCK, type Clock } from "../../model/clock.js";
import type { ChildProcess } from "node:child_process";
import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { availableParallelism } from "node:os";

import { failureText } from "../../model/failure.js";
import { cleanSpawnArgs } from "../terminal/cleanSpawn.js";
import { childEnvironment } from "../shell/loginEnvironment.js";

import { VOICE_SAMPLE_RATE } from "../../ipc/voice.js";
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
	readonly fetch: typeof fetch;
	readonly freePort: () => Promise<number>;
	readonly secret: () => string;
	readonly clock: Pick<Clock, "after">;
}

export function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.unref();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}

export const NODE_DEPS: WhisperServerDeps = {
	// A server that lives as long as DevHub: started with nothing of main's
	// open but its stdio (`cleanSpawn.ts`).
	spawn: (binary, args) => {
		const program = cleanSpawnArgs(binary, args, undefined, childEnvironment());
		return nodeSpawn(program.file, [...program.args], {
			env: childEnvironment(),
			stdio: ["ignore", "ignore", "pipe"],
		});
	},
	fetch: (...args) => fetch(...args),
	freePort,
	secret: () => randomBytes(16).toString("hex"),
	clock: SYSTEM_CLOCK,
};

/**
 * CPU threads for the server: half the cores, between 2 and 4. Metal does the encoder and most of the decoder; the CPU
 * part is small, and past the performance cores more threads are slower and
 * take the CPU from everything else on the Mac.
 */
export function serverThreads(cores: number): number {
	return Math.max(2, Math.min(4, Math.floor(cores / 2)));
}

/**
 * The server's command line. `-fa` is flash attention, faster on Metal and
 * whisper.cpp v1.9.4's default; it is said so that a default changing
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
		"127.0.0.1",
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
 * The form fields of one transcription, beside the audio.
 *
 * Both kinds decode at temperature 0 with no timestamps. A tentative pass
 * (`partial`) is greedy with one candidate and no temperature fallback: it is
 * thrown away a second later, and a fallback (decoding again, hotter, when
 * the first try looks unsure) is several passes for one answer. The
 * committed pass keeps the fallback — 0.2 a step, best of two, whisper.cpp
 * server's defaults, named so they do not move under it — because that is
 * the text that stays.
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
	private queue: Promise<unknown> = Promise.resolve();
	/** Calls the idle stop off. */
	private idle: (() => void) | undefined;
	private readonly onExit = () => this.stop();

	constructor(
		private readonly install: {
			readonly server: string;
			readonly model: string;
		},
		private readonly deps: WhisperServerDeps = NODE_DEPS,
		private readonly options: {
			readonly idleMs: number;
			readonly startupMs: number;
		} = { idleMs: 10 * 60_000, startupMs: 90_000 },
	) {}

	/** Start the server if it is not running; resolves when it answers. */
	warm(): Promise<void> {
		this.touch();
		return this.ensure().ready;
	}

	/** Whether a server process is running now. */
	get started(): boolean {
		return this.running !== undefined;
	}

	transcribe(pcm: Uint8Array, options: TranscribeOptions): Promise<string> {
		const run = this.queue.then(() => this.request(pcm, options));
		this.queue = run.catch(() => undefined);
		return run;
	}

	stop(): void {
		const running = this.running;
		this.running = undefined;
		this.idle?.();
		this.idle = undefined;
		process.off("exit", this.onExit);
		if (running !== undefined && !running.exited)
			running.child?.kill("SIGTERM");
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
		process.on("exit", this.onExit);
		return running;
	}

	private async start(running: Running): Promise<void> {
		const path = `/${this.deps.secret()}`;
		let stderr = "";
		const port = await this.deps.freePort();
		// Stopped while a port was found: start nothing that nobody will stop.
		if (this.running !== running)
			throw new Error("The recogniser was stopped.");
		running.base = `http://127.0.0.1:${port}${path}`;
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
			stderr = (stderr + chunk).slice(-4000);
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
		const seconds = pcm.byteLength / 2 / VOICE_SAMPLE_RATE;
		const deadline = transcriptionDeadlineMs(seconds) - 50_000;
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
			throw new Error(`The recogniser failed: ${body.trim().slice(0, 400)}`);
		this.touch();
		return cleanTranscript(body);
	}
}
