/**
 * The recogniser run once per recording: whisper.cpp's `whisper-cli`, for a
 * recogniser directory without the server (`whisperServer.ts`).
 *
 * A program per recording rather than one kept running: the model is mmapped,
 * so after the first recording loading it is the page cache and a fraction of a
 * second, and a recogniser that faults (a Metal driver, memory on a long
 * recording) fails that one recording instead of the next hundred.
 *
 * Recordings are transcribed one at a time: the GPU is one GPU, two composers
 * dictating at once is two people at one Mac, and the second waiting a second
 * is better than both waiting for a GPU they share badly.
 */

import { INSTALL_AGAIN } from "../runtime/appPrograms.js";
import { clamp } from "../../model/clamp.js";
import { endTo } from "../../model/cutText.js";
import { oneAtATime } from "../../model/inTurn.js";
import { SETTINGS_HEADINGS } from "../../model/settingsSections.js";
import { settingsPath } from "../../model/menuPath.js";
import {
	endedAs,
	type ProgramEnded,
	succeeded,
} from "../../model/endedWords.js";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, join } from "node:path";

import { programSaid } from "../../model/programSaid.js";
import { VOICE_SAMPLE_BYTES, VOICE_SAMPLE_RATE } from "../../ipc/voice.js";
import {
	ACCURATE_VOICE_MODEL,
	DEFAULT_VOICE_MODEL,
	type VoiceLanguage,
} from "../../model/voiceInput.js";
import { joinSpoken } from "../../model/spokenText.js";
import type { TranscribeOptions, Transcriber } from "./dictationStream.js";
import { Refusal } from "../../model/refusal.js";
import { failureText, plainReason } from "../../model/failure.js";
import { SPEECH_PROGRAMS, speechDirectories } from "../shell/appRoot.js";
import { ProgramFailure, runToEnd } from "../terminal/programRun.js";
import { inTemporaryFolder } from "../temporaryFolder.js";
import { limitLength } from "../../model/amounts.js";

/**
 * Most specific first: what the environment names (for trying another build),
 * the packaged app's (the app root is `Resources/app`), and in a source run
 * what `scripts/build_whisper.py` writes by default (the app root is
 * `apps/desktop`).
 */
export function whisperCandidates(
	appRoot: string,
	env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
	const named = env.DEVHUB_WHISPER_DIR;
	return [...(named ? [named] : []), ...speechDirectories(appRoot)];
}

export interface WhisperPrograms {
	readonly directory: string;
	readonly binary: string;
	readonly server?: string;
}

export interface WhisperInstall extends Omit<WhisperPrograms, "directory"> {
	readonly model: string;
}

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
 * `scripts/build_whisper.py --model` puts it. The packaged app carries none
 * (`scripts/package-nightly.py` leaves it out).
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
	view.setUint32(28, sampleRate * VOICE_SAMPLE_BYTES, true); // byte rate
	view.setUint16(32, VOICE_SAMPLE_BYTES, true); // block align
	view.setUint16(34, VOICE_SAMPLE_BYTES * 8, true); // bits per sample
	ascii(36, "data");
	view.setUint32(40, pcm.byteLength, true);
	const file = new Uint8Array(44 + pcm.byteLength);
	file.set(new Uint8Array(header), 0);
	file.set(pcm, 44);
	return file;
}

export function pcmSeconds(pcm: Uint8Array): number {
	return pcm.byteLength / VOICE_SAMPLE_BYTES / VOICE_SAMPLE_RATE;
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
		String(clamp(options.threads, 1, 8)),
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

export function isNonSpeech(segment: string): boolean {
	const trimmed = segment.trim();
	return (
		trimmed === "" ||
		NON_SPEECH.test(trimmed) ||
		HALLUCINATIONS.some((pattern) => pattern.test(trimmed))
	);
}

/**
 * Whisper writes a segment per line, cut wherever it paused, which is not where
 * the speaker's sentences end, so the lines are joined — with a space between
 * Latin text, and with nothing where either side is Japanese, which has no
 * spaces to put back.
 */
export function cleanTranscript(raw: string): string {
	return raw
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => !isNonSpeech(line))
		.reduce(joinSpoken, "");
}

function tail(text: string): string {
	return endTo(programSaid(text), 400);
}

const VOICE_SETTINGS = settingsPath("General", SETTINGS_HEADINGS.voice);

const SMALLER_MODEL = `${VOICE_SETTINGS} のモデルが ${ACCURATE_VOICE_MODEL} なら、${DEFAULT_VOICE_MODEL} に変えてください。`;

export function recogniserNotStarted(
	binary: string,
	error: NodeJS.ErrnoException,
): Refusal {
	return new Refusal(
		`${binary} could not be started: ${failureText(error)}`,
		`音声認識のプログラムを起動できませんでした（${plainReason(error.code ?? failureText(error))}）。もう一度試しても同じなら、${INSTALL_AGAIN}`,
		{ cause: error },
	);
}

export function recogniserTooSlow(
	deadlineMs: number,
	cause?: unknown,
): Refusal {
	return new Refusal(
		`The recogniser took longer than ${limitLength(deadlineMs, "en")} and was stopped.`,
		`音声の認識が ${limitLength(deadlineMs)}以内に終わらなかったため、止めました。短く区切って話してください。${SMALLER_MODEL}`,
		{ cause },
	);
}

export function recogniserNotReady(startupMs: number, said: string): Refusal {
	return new Refusal(
		`The recogniser did not start within ${limitLength(startupMs, "en")}${after(said)}`,
		`音声認識の準備が ${limitLength(startupMs)}以内に終わりませんでした。もう一度試してください。${SMALLER_MODEL}`,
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
				`音声認識モデルを読み込めませんでした。${VOICE_SETTINGS} でモデルを削除してからダウンロードし直してください。${SMALLER_MODEL}`,
			)
		: new Error(message);
}

function after(said: string): string {
	return said.trim() === "" ? "." : `: ${tail(said)}`;
}

/** How long loading the model may take, the first time. */
const MODEL_LOAD_MS = 50_000;

/**
 * A recording of `seconds` seconds is given this long by a recogniser that
 * has its model before it is given up on: far more than the fraction of real
 * time Whisper takes on Apple Silicon.
 */
export function transcriptionDeadlineMs(seconds: number): number {
	return 10_000 + seconds * 2_000;
}

export class Whisper implements Transcriber {
	readonly live = false;
	private readonly inTurn = oneAtATime();

	constructor(private readonly install: WhisperInstall) {}

	transcribe(
		pcm: Uint8Array,
		{ language }: Pick<TranscribeOptions, "language">,
	): Promise<string> {
		return this.inTurn(() => this.run(pcm, language));
	}

	private run(pcm: Uint8Array, language: VoiceLanguage): Promise<string> {
		return inTemporaryFolder("voice", async (directory) => {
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
				MODEL_LOAD_MS + transcriptionDeadlineMs(pcmSeconds(pcm)),
			);
			return cleanTranscript(await readFile(`${outputBase}.txt`, "utf8"));
		});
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
		if (!succeeded(ended))
			throw recogniserStopped(ended, ended.stderr.toString("utf8"));
	}
}
