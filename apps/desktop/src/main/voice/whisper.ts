/**
 * The bundled speech recogniser: whisper.cpp's `whisper-cli`, as
 * `devhub-whisper` (`scripts/build_whisper.py`), reading the model voice
 * input downloaded when it was turned on (`voiceSetup.ts`).
 *
 * This is the fallback. Dictation streams through `devhub-whisper-server`
 * (`whisperServer.ts`), which keeps the model loaded; a recogniser directory
 * built before the server was has only the CLI, and with it dictation still
 * works, transcribed once when the recording ends.
 *
 * One program per recording. The recording is written to a WAV file in a
 * directory of its own, the program is told to write its transcript as text
 * beside it, and the directory is removed whatever happens. A program per
 * recording rather than one kept running: the model is mmapped, so after the
 * first recording loading it is the page cache and a fraction of a second,
 * and a recogniser that faults (a Metal driver, memory on a long recording)
 * fails that one recording instead of the next hundred. It is also what makes
 * "no network" a property of the build and not of a server's configuration:
 * the program has no socket to open (`-DWHISPER_CURL=OFF`) and nothing here
 * listens on one.
 *
 * Recordings are transcribed one at a time. The GPU is one GPU, two composers
 * dictating at once is two people at one Mac, and the second waiting a second
 * is better than both waiting for a GPU they share badly.
 */

import { endedAs, type ProgramEnded } from "../../model/endedWords.js";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { basename, join } from "node:path";

import { programSaid } from "../../model/programSaid.js";
import { VOICE_MAX_SECONDS, VOICE_SAMPLE_RATE } from "../../ipc/voice.js";
import type { VoiceLanguage } from "../../model/voiceInput.js";
import { needsSpace } from "../../model/spokenText.js";
import type { Transcriber } from "./dictationStream.js";
import { Refusal } from "../../model/refusal.js";
import { failureText, plainReason } from "../../model/failure.js";
import { SPEECH_PROGRAMS } from "../shell/appRoot.js";
import { ProgramFailure, runToEnd } from "../terminal/programRun.js";

/**
 * Where the recogniser's programs may be, most specific first: what the
 * environment names (`DEVHUB_WHISPER_DIR`, for trying another build), the
 * packaged app's `Contents/Resources/whisper` (the app root is
 * `Resources/app`), and in a source run the `dist/whisper` that
 * `scripts/build_whisper.py` writes by default (the app root is
 * `apps/desktop`).
 */
export function whisperCandidates(
	appRoot: string,
	env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
	const named = env.DEVHUB_WHISPER_DIR;
	return [
		...(named ? [named] : []),
		join(appRoot, "..", "whisper"),
		join(appRoot, "..", "..", "dist", "whisper"),
	];
}

/** The recogniser's programs: what the app carries. The model is not one. */
export interface WhisperPrograms {
	/** The directory they were found in. */
	readonly directory: string;
	readonly binary: string;
	/** `devhub-whisper-server`, when the directory has it. */
	readonly server?: string;
}

/** The programs and the model one dictation runs with. */
export interface WhisperInstall {
	readonly binary: string;
	readonly model: string;
	readonly server?: string;
}

/** The first candidate that holds the program. */
export function locateWhisper(
	candidates: readonly string[],
	exists: (path: string) => boolean = existsSync,
): WhisperPrograms | undefined {
	for (const directory of candidates) {
		const binary = join(directory, SPEECH_PROGRAMS.program);
		if (!exists(binary)) continue;
		const server = join(directory, SPEECH_PROGRAMS.server);
		return exists(server)
			? { directory, binary, server }
			: { directory, binary };
	}
	return undefined;
}

/**
 * The development override for a model: `file` beside the programs, as
 * `scripts/build_whisper.py --model` puts it in `dist/whisper` (or in the
 * directory `DEVHUB_WHISPER_DIR` names). The packaged app carries no model
 * (`scripts/package-nightly.py` leaves it out), so there this finds nothing
 * and the model is the one downloaded.
 */
export function overrideModel(
	programs: WhisperPrograms | undefined,
	file: string,
	exists: (path: string) => boolean = existsSync,
): string | undefined {
	if (programs === undefined || basename(file) !== file) return undefined;
	const path = join(programs.directory, file);
	return exists(path) ? path : undefined;
}

/**
 * A RIFF/WAVE file around 16-bit mono PCM: the one container `whisper-cli`
 * reads without ffmpeg. The 44-byte canonical header, little-endian.
 */
export function wavFile(
	pcm: Uint8Array,
	sampleRate: number = VOICE_SAMPLE_RATE,
): Uint8Array {
	const header = new ArrayBuffer(44);
	const view = new DataView(header);
	const ascii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++)
			view.setUint8(offset + i, text.charCodeAt(i));
	};
	ascii(0, "RIFF");
	view.setUint32(4, 36 + pcm.byteLength, true);
	ascii(8, "WAVE");
	ascii(12, "fmt ");
	view.setUint32(16, 16, true); // fmt chunk size
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true); // byte rate
	view.setUint16(32, 2, true); // block align
	view.setUint16(34, 16, true); // bits per sample
	ascii(36, "data");
	view.setUint32(40, pcm.byteLength, true);
	const file = new Uint8Array(44 + pcm.byteLength);
	file.set(new Uint8Array(header), 0);
	file.set(pcm, 44);
	return file;
}

/**
 * Why a recording is not one main transcribes, or `undefined` when it is.
 * The page is trusted to record; it is not trusted to have recorded sanely.
 */
export function recordingRefusal(pcm: unknown): string | undefined {
	if (!(pcm instanceof Uint8Array))
		return "The recording did not arrive as audio.";
	if (pcm.byteLength % 2 !== 0) return "The recording is not 16-bit audio.";
	if (pcm.byteLength === 0) return "Nothing was recorded.";
	if (pcm.byteLength > VOICE_MAX_SECONDS * VOICE_SAMPLE_RATE * 2)
		return `A recording is at most ${VOICE_MAX_SECONDS / 60} minutes long.`;
	return undefined;
}

/**
 * The command line for one recording.
 *
 * `-nt` because a message has no use for timestamps; `-np` so that stdout and
 * stderr carry nothing but what went wrong; `-otxt -of` for the transcript as
 * a file, which unlike stdout cannot be mixed with a log line. The threads are
 * for the parts Metal does not take — capped, because past the performance
 * cores more threads are slower, not faster.
 */
export function whisperArgs(options: {
	readonly model: string;
	readonly wav: string;
	readonly outputBase: string;
	readonly language: VoiceLanguage;
	readonly threads: number;
}): readonly string[] {
	return [
		"-m",
		options.model,
		"-f",
		options.wav,
		"-l",
		options.language,
		"-t",
		String(Math.max(1, Math.min(8, options.threads))),
		"-nt",
		"-np",
		"-otxt",
		"-of",
		options.outputBase,
	];
}

/**
 * Whisper's markers for what is not speech — `[BLANK_AUDIO]`, `[音楽]`,
 * `(keyboard clicking)`, `【拍手】`, `*sigh*` — written on a segment of their
 * own. A marker is a whole segment: brackets inside a sentence are words.
 */
const NON_SPEECH =
	/^\s*(\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】|\*[^*]*\*|[♪〜~]+)\s*$/u;

/**
 * What Whisper says over silence, noise or a breath because so much of what
 * it learnt from was subtitled video, which ends that way — as a segment of
 * its own: 「ご視聴ありがとうございました」 and its kin. Only a whole
 * segment is dropped: the same words inside a sentence are words.
 */
const HALLUCINATIONS: readonly RegExp[] = [
	/^(最後まで)?ご(視聴|清聴)(いただき|頂き)?(、)?(本当に|誠に)?ありがとうございま(した|す)[。！!」"]*$/u,
	/^(ぜひ)?チャンネル登録(を)?(よろしく)?(お願い(いた)?します|お願いしま〜す)[。！!]*$/u,
	/^(thank you|thanks) (so much )?for watching[.!]*$/iu,
];

/** Whether one segment of a transcript is not words the person said. */
export function isNonSpeech(segment: string): boolean {
	const trimmed = segment.trim();
	return (
		trimmed === "" ||
		NON_SPEECH.test(trimmed) ||
		HALLUCINATIONS.some((pattern) => pattern.test(trimmed))
	);
}

/**
 * The words a transcript file holds, as one paragraph.
 *
 * Whisper writes a segment per line, cut wherever it paused, which is not
 * where the speaker's sentences end; the composer wants the words, so the
 * lines are joined — with a space between Latin text, and with nothing where
 * either side is Japanese, which has no spaces to put back.
 */
export function cleanTranscript(raw: string): string {
	const segments = raw
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => !isNonSpeech(line));
	let text = "";
	for (const segment of segments) {
		if (text === "") text = segment;
		else
			text += needsSpace(text.at(-1)!, segment[0]!) ? ` ${segment}` : segment;
	}
	return text;
}

/** The program's last words, for a failure: its stderr's tail, shortened. */
function tail(text: string): string {
	const trimmed = programSaid(text);
	return trimmed.length > 400 ? `…${trimmed.slice(-400)}` : trimmed;
}

const SMALLER_MODEL =
	"設定の「音声入力」のモデルが large-v3-turbo なら、small に変えてください。";

/** The recogniser, a program of the app's own, did not start. */
export function recogniserNotStarted(
	binary: string,
	error: NodeJS.ErrnoException,
): Refusal {
	return new Refusal(
		`${binary} could not be started: ${failureText(error)}`,
		`音声認識のプログラムを起動できませんでした（${plainReason(error.code ?? failureText(error))}）。もう一度試しても同じなら、DevHub を入れ直してください。`,
		{ cause: error },
	);
}

/** The recogniser did not answer in the time a recording is given. */
export function recogniserTooSlow(
	deadlineMs: number,
	cause?: unknown,
): Refusal {
	const seconds = String(Math.round(deadlineMs / 1000));
	return new Refusal(
		`The recogniser took longer than ${seconds} seconds and was stopped.`,
		`音声の認識が ${seconds} 秒以内に終わらなかったため、止めました。短く区切って話してください。${SMALLER_MODEL}`,
		{ cause },
	);
}

/** The recogniser was not ready to take audio in the time it is given. */
export function recogniserNotReady(startupMs: number, said: string): Refusal {
	const seconds = String(startupMs / 1000);
	return new Refusal(
		`The recogniser did not start within ${seconds} seconds${after(said)}`,
		`音声認識の準備が ${seconds} 秒以内に終わりませんでした。もう一度試してください。${SMALLER_MODEL}`,
	);
}

/**
 * The recogniser ended by itself, having `said` its last lines. Where those
 * are that the model was not read (whisper.cpp's own words for a file that is
 * cut short or damaged, and for memory it could not have), the model is the
 * person's to download again; any other end is the recogniser's fault.
 */
export function recogniserStopped(ended: ProgramEnded, said: string): Error {
	const message = `The recogniser stopped (${endedAs(ended)})${after(said)}`;
	return /failed to load model|failed to initialize whisper context|invalid model/iu.test(
		said,
	)
		? new Refusal(
				message,
				`音声認識モデルを読み込めませんでした。設定の「音声入力」でモデルを削除してからダウンロードし直してください。${SMALLER_MODEL}`,
			)
		: new Error(message);
}

/** The recogniser's own words at the end of a sentence, when it said any. */
function after(said: string): string {
	return said.trim() === "" ? "." : `: ${tail(said)}`;
}

/**
 * A recording of `seconds` seconds is given this long before it is given up
 * on: a minute for loading the model the first time, and then far more than
 * the fraction of real time Whisper takes on Apple Silicon.
 */
export function transcriptionDeadlineMs(seconds: number): number {
	return 60_000 + seconds * 2_000;
}

export class Whisper implements Transcriber {
	readonly live = false;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private readonly install: WhisperInstall) {}

	/** The words in `pcm` (see `ipc/voice.ts`), after any recording before it. */
	transcribe(
		pcm: Uint8Array,
		{ language }: { readonly language: VoiceLanguage },
	): Promise<string> {
		const run = this.queue.then(() => this.run(pcm, language));
		this.queue = run.catch(() => undefined);
		return run;
	}

	private async run(pcm: Uint8Array, language: VoiceLanguage): Promise<string> {
		const directory = await mkdtemp(join(tmpdir(), "devhub-voice-"));
		try {
			const wav = join(directory, "recording.wav");
			const outputBase = join(directory, "transcript");
			await writeFile(wav, wavFile(pcm));
			await this.recognise(
				whisperArgs({
					model: this.install.model,
					wav,
					outputBase,
					language,
					threads: availableParallelism(),
				}),
				transcriptionDeadlineMs(pcm.byteLength / 2 / VOICE_SAMPLE_RATE),
			);
			return cleanTranscript(await readFile(`${outputBase}.txt`, "utf8"));
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}

	private async recognise(
		args: readonly string[],
		deadlineMs: number,
	): Promise<void> {
		const ended = await runToEnd({
			file: this.install.binary,
			args,
			timeoutMs: deadlineMs,
		}).catch((failure: unknown) => {
			if (!(failure instanceof ProgramFailure)) throw failure;
			throw failure.end === "timed-out"
				? recogniserTooSlow(deadlineMs)
				: recogniserNotStarted(
						this.install.binary,
						failure.cause instanceof Error ? failure.cause : failure,
					);
		});
		if (ended.code !== 0)
			throw recogniserStopped(ended, ended.stderr.toString("utf8"));
	}
}
