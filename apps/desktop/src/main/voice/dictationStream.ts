/**
 * One dictation as it is spoken, streamed around a recogniser that is not a
 * streaming one (`docs/agent-gui.md`, "Voice input": how it runs).
 *
 * Cutting at pauses rather than every N seconds keeps words whole: a word cut
 * in two is two wrong words. On a slow Mac that leaves fewer, not queued,
 * tentative passes; none runs while a finished utterance waits for its own.
 *
 * The threshold follows the noise so that a quiet room lets a quiet voice count
 * and a noisy one does not count its fan. The browser has already suppressed
 * noise; a model-based VAD would be another model to ship.
 */

import { clamp } from "../../model/clamp.js";
import { bytesOf } from "../../model/bytes.js";
import {
	VOICE_SAMPLE_BYTES,
	VOICE_SAMPLE_RATE,
	type VoiceUpdate,
} from "../../ipc/voice.js";
import type { VoiceLanguage } from "../../model/voiceInput.js";
import { joinSpoken } from "../../model/spokenText.js";

export interface TranscribeOptions {
	readonly language: VoiceLanguage;
	readonly prompt?: string;
	/**
	 * A tentative pass over an utterance still being spoken: the cheapest
	 * decode will do, since the committed pass follows.
	 */
	readonly partial?: boolean;
}

/** From 16 kHz mono 16-bit PCM. */
export interface Transcriber {
	/**
	 * Cheap enough to run over and over while the person speaks. One that is not
	 * (the per-recording CLI) runs once, at the end, over everything from the
	 * first utterance to the last.
	 */
	readonly live: boolean;
	transcribe(pcm: Uint8Array, options: TranscribeOptions): Promise<string>;
}

export interface VadTuning {
	/** Seconds above the start threshold. */
	readonly startSeconds: number;
	/** Seconds below the end threshold. */
	readonly endSeconds: number;
	/**
	 * On either side of the speech, so a soft first or last syllable is not
	 * clipped.
	 */
	readonly paddingSeconds: number;
	/** Seconds, padding included: a shorter one (a cough, a click) is dropped. */
	readonly minUtteranceSeconds: number;
	/** Seconds: a longer one is cut, so no transcription grows past what is quick. */
	readonly maxUtteranceSeconds: number;
	/** RMS of 1.0 full scale: above it is always speech. */
	readonly startLevel: number;
	/** Below it is always silence. */
	readonly endLevel: number;
	readonly minLevel: number;
	readonly floorSeconds: number;
}

export interface StreamTuning extends VadTuning {
	readonly partialEverySeconds: number;
}

export const DEFAULT_TUNING: StreamTuning = {
	startSeconds: 0.2,
	endSeconds: 0.4,
	paddingSeconds: 0.3,
	minUtteranceSeconds: 0.8,
	maxUtteranceSeconds: 10,
	startLevel: 0.03,
	endLevel: 0.02,
	minLevel: 0.01,
	floorSeconds: 3,
	partialEverySeconds: 1,
};

/** 20 ms, in samples. */
export const FRAME_SAMPLES = Math.round(VOICE_SAMPLE_RATE * 0.02);

export function frameLevels(samples: Int16Array): Float32Array {
	const frames = Math.floor(samples.length / FRAME_SAMPLES);
	const out = new Float32Array(frames);
	for (let f = 0; f < frames; f++) {
		let sum = 0;
		for (let i = f * FRAME_SAMPLES; i < (f + 1) * FRAME_SAMPLES; i++) {
			const v = samples[i]! / 32768;
			sum += v * v;
		}
		out[f] = Math.sqrt(sum / FRAME_SAMPLES);
	}
	return out;
}

/**
 * The end threshold is in the same proportion to the start's as `endLevel` is
 * to `startLevel`.
 */
export function thresholds(
	floor: number,
	tuning: Pick<VadTuning, "startLevel" | "endLevel" | "minLevel">,
): { readonly start: number; readonly end: number } {
	const start = clamp(floor * 3, tuning.minLevel, tuning.startLevel);
	return { start, end: (start * tuning.endLevel) / tuning.startLevel };
}

/** A stretch of the recording, in frames: `[start, end)`. */
export interface Utterance {
	readonly start: number;
	readonly end: number;
	/** Cut because it ran too long, not at a pause. */
	readonly forced: boolean;
}

function frames(seconds: number): number {
	return Math.max(1, Math.round((seconds * VOICE_SAMPLE_RATE) / FRAME_SAMPLES));
}

/** Fed frame by frame. */
export class Segmenter {
	private readonly levels: number[] = [];
	private readonly startFrames: number;
	private readonly endFrames: number;
	private readonly paddingFrames: number;
	private readonly minFrames: number;
	private readonly maxFrames: number;
	private readonly floorFrames: number;
	/** Consecutive frames above the start threshold, while not in speech. */
	private loud = 0;
	/** Consecutive frames below the end threshold, while in speech. */
	private quiet = 0;
	private speechFrom: number | undefined;
	private lastVoice = 0;
	/** Where the last utterance ended: the next one's padding stops there. */
	private lastEnd = 0;

	constructor(private readonly tuning: VadTuning = DEFAULT_TUNING) {
		this.startFrames = frames(tuning.startSeconds);
		this.endFrames = frames(tuning.endSeconds);
		this.paddingFrames = Math.round(
			(tuning.paddingSeconds * VOICE_SAMPLE_RATE) / FRAME_SAMPLES,
		);
		this.minFrames = frames(tuning.minUtteranceSeconds);
		this.maxFrames = Math.max(
			this.minFrames,
			frames(tuning.maxUtteranceSeconds),
		);
		this.floorFrames = frames(tuning.floorSeconds);
	}

	get length(): number {
		return this.levels.length;
	}

	/** Padding included; undefined between utterances. */
	get open(): number | undefined {
		return this.speechFrom;
	}

	/** The noise floor: the 20th-percentile level of the last `floorSeconds`. */
	floor(): number {
		const recent = this.levels.slice(-this.floorFrames).sort((a, b) => a - b);
		return recent.length === 0 ? 0 : recent[Math.floor(recent.length * 0.2)]!;
	}

	feed(level: number): Utterance | undefined {
		const { start, end } = thresholds(this.floor(), this.tuning);
		const f = this.levels.length;
		this.levels.push(level);
		if (this.speechFrom === undefined) {
			this.loud = level >= start ? this.loud + 1 : 0;
			if (this.loud >= this.startFrames) {
				this.speechFrom = Math.max(
					this.lastEnd,
					f + 1 - this.loud - this.paddingFrames,
				);
				this.lastVoice = f;
				this.quiet = 0;
			}
			return undefined;
		}
		if (level >= end) {
			this.lastVoice = f;
			this.quiet = 0;
		} else this.quiet++;
		if (this.quiet >= this.endFrames)
			return this.close(
				Math.min(this.lastVoice + 1 + this.paddingFrames, f + 1),
			);
		if (f + 1 - this.speechFrom >= this.maxFrames) return this.split(f + 1);
		return undefined;
	}

	/**
	 * The recording has ended: the utterance being spoken, if any, ends with
	 * it. It is kept however short — it was speech long enough to start one,
	 * and the person may have stopped right after a short word.
	 */
	flush(): Utterance | undefined {
		if (this.speechFrom === undefined) return undefined;
		const utterance = {
			start: this.speechFrom,
			end: this.levels.length,
			forced: false,
		};
		this.speechFrom = undefined;
		this.lastEnd = utterance.end;
		return utterance;
	}

	private close(endFrame: number): Utterance | undefined {
		const start = this.speechFrom!;
		this.speechFrom = undefined;
		this.loud = 0;
		this.lastEnd = endFrame;
		return endFrame - start >= this.minFrames
			? { start, end: endFrame, forced: false }
			: undefined;
	}

	/** The rest is the next utterance, still in speech. */
	private split(endFrame: number): Utterance {
		const start = this.speechFrom!;
		let cut = start + Math.floor((endFrame - start) / 2);
		for (let f = cut; f < endFrame; f++)
			if (this.levels[f]! < this.levels[cut]!) cut = f;
		this.speechFrom = cut;
		this.lastEnd = cut;
		return { start, end: cut, forced: true };
	}
}

/** In samples. */
interface Span {
	readonly start: number;
	readonly end: number;
}

export class DictationStream {
	private samples = new Int16Array(VOICE_SAMPLE_RATE * 10);
	private length = 0;
	private readonly segmenter: Segmenter;
	private readonly pending: Span[] = [];
	/**
	 * From the first utterance's start, in samples, to the last's end: for a
	 * recogniser that runs only at the end.
	 */
	private first: number | undefined;
	private last = 0;
	/** How far the recording had got at the last tentative pass. */
	private lastPartialAt = 0;
	private committed = "";
	private tentative = "";
	private busy: Promise<void> | undefined;
	private closed = false;
	private cancelled = false;
	private failure: unknown;

	constructor(
		private readonly transcriber: Transcriber,
		private readonly language: VoiceLanguage,
		private readonly onUpdate: (update: VoiceUpdate) => void,
		private readonly tuning: StreamTuning = DEFAULT_TUNING,
	) {
		this.segmenter = new Segmenter(tuning);
	}

	get seconds(): number {
		return this.length / VOICE_SAMPLE_RATE;
	}

	push(pcm: Uint8Array): void {
		if (this.closed) return;
		const count = Math.floor(pcm.byteLength / VOICE_SAMPLE_BYTES);
		if (this.length + count > this.samples.length) {
			const grown = new Int16Array(
				Math.max(this.samples.length * 2, this.length + count),
			);
			grown.set(this.samples.subarray(0, this.length));
			this.samples = grown;
		}
		const view = new DataView(
			pcm.buffer,
			pcm.byteOffset,
			count * VOICE_SAMPLE_BYTES,
		);
		for (let i = 0; i < count; i++)
			this.samples[this.length + i] = view.getInt16(
				i * VOICE_SAMPLE_BYTES,
				true,
			);
		this.length += count;
		const done = this.segmenter.length;
		const levels = frameLevels(
			this.samples.subarray(done * FRAME_SAMPLES, this.length),
		);
		for (const level of levels) {
			const utterance = this.segmenter.feed(level);
			if (utterance !== undefined) this.found(utterance);
		}
		this.pump();
	}

	async finish(): Promise<string> {
		this.closed = true;
		while (this.busy !== undefined) await this.busy;
		if (this.failure !== undefined) throw this.failure;
		const rest = this.segmenter.flush();
		if (rest !== undefined) this.found(rest, this.length);
		if (this.transcriber.live) {
			for (let span = this.pending.shift(); span; span = this.pending.shift())
				await this.final(span);
		} else if (this.first !== undefined) {
			await this.final({ start: this.first, end: this.last });
		}
		return this.committed;
	}

	cancel(): void {
		this.closed = true;
		this.cancelled = true;
	}

	private found(
		utterance: Utterance,
		end = utterance.end * FRAME_SAMPLES,
	): void {
		const span = { start: utterance.start * FRAME_SAMPLES, end };
		this.first ??= span.start;
		this.last = span.end;
		if (this.transcriber.live) this.pending.push(span);
	}

	private options(partial: boolean): TranscribeOptions {
		return {
			language: this.language,
			prompt: this.committed === "" ? undefined : this.committed.slice(-200),
			partial,
		};
	}

	private final(span: Span): Promise<void> {
		const audio = this.samples.slice(span.start, span.end);
		return this.transcriber
			.transcribe(bytesOf(audio), this.options(false))
			.then((words) => {
				// Applied even after the recording ended: `finish` transcribes
				// only what comes after it.
				this.committed = joinSpoken(this.committed, words);
				this.tentative = "";
				// Said at once: what comes after it may fail, and these are the
				// person's words all the same.
				if (!this.cancelled) this.report();
			});
	}

	private pump(): void {
		if (this.busy !== undefined || this.closed || !this.transcriber.live)
			return;
		const job = this.next();
		if (job === undefined) return;
		this.busy = job
			.catch((error: unknown) => {
				// A partial that failed fails the dictation: the final pass would
				// fail the same way, and the person should hear about it once.
				this.failure ??= error;
			})
			.finally(() => {
				this.busy = undefined;
				this.pump();
			});
	}

	private next(): Promise<void> | undefined {
		if (this.failure !== undefined) return undefined;
		const span = this.pending.shift();
		if (span !== undefined) return this.final(span);
		const open = this.segmenter.open;
		if (open === undefined) return undefined;
		const from = Math.max(open * FRAME_SAMPLES, this.lastPartialAt);
		if (
			this.length - from <
			this.tuning.partialEverySeconds * VOICE_SAMPLE_RATE
		)
			return undefined;
		const at = this.length;
		this.lastPartialAt = at;
		const audio = this.samples.slice(open * FRAME_SAMPLES, at);
		return this.transcriber
			.transcribe(bytesOf(audio), this.options(true))
			.then((words) => {
				if (this.closed) return;
				this.tentative = words;
				this.report();
			});
	}

	private report(): void {
		this.onUpdate({ committed: this.committed, tentative: this.tentative });
	}
}
