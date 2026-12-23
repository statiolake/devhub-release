/**
 * Dictation into a GUI Agent's composer, as the Agents page reaches it.
 *
 * The page records; main transcribes. The page owns the microphone because
 * `getUserMedia` is a renderer API and the recording has to stop the moment
 * the person lets go of it, which only the page sees. Main owns the
 * recogniser because it is a native program in the bundle
 * (`scripts/build_whisper.py`) and only main may start one.
 *
 * What crosses is a stream: the page sends the microphone as it records —
 * 16 kHz mono signed 16-bit PCM, the format Whisper reads, as raw
 * little-endian bytes, a few times a second — and main sends back what it has
 * heard so far (`VoiceUpdate`). Main keeps the recogniser loaded
 * (`main/voice/whisperServer.ts`), cuts the recording into utterances at
 * pauses, and transcribes the utterance being spoken about once a second
 * (`main/voice/dictationStream.ts`): each utterance that has ended is
 * *committed* and never changes again, and the one still being spoken is
 * *tentative* and is rewritten as more is heard. When the recording ends,
 * the last utterance is transcribed one last time and committed.
 *
 * Every request answers with a result rather than rejecting, as the terminal
 * API does: a recogniser that is not in this build, or a microphone the
 * person refused, is an expected answer the composer words itself, not a
 * failure for the page's root.
 */

import {
	type Bridge,
	call,
	family,
	nothing,
	push,
	send,
	state,
} from "./calls.js";
import { bytes, flag, oneOf, such, takes, whole } from "./takes.js";
import {
	type VoiceLanguage,
	VOICE_LANGUAGES,
	type VoiceModelId,
	VOICE_MODEL_IDS,
} from "../model/voiceInput.js";

/** The sample rate Whisper is trained on, and the only one main accepts. */
export const VOICE_SAMPLE_RATE = 16_000;

/**
 * The longest recording main transcribes. Dictation is a message, not a
 * meeting; the composer stops a recording itself at this length, and main
 * refuses a longer one rather than tying the GPU up for minutes.
 */
export const VOICE_MAX_SECONDS = 300;

/**
 * Where one model is on this Mac.
 *
 * `absent` → (the person agrees) `downloading` → `verifying` → `ready`; a
 * download that fails is `failed`, with the sentence that says why, and is
 * retried from there (resuming what had arrived). Deleting a model is
 * `absent` again.
 */
export type VoiceModelState =
	| { readonly kind: "absent" }
	| {
			readonly kind: "downloading";
			readonly received: number;
			/** Bytes in all, when the server said. */
			readonly total: number | undefined;
	  }
	| { readonly kind: "verifying" }
	| { readonly kind: "ready" }
	| { readonly kind: "failed"; readonly reason: string };

/** One model, as the confirmation and Settings describe it. */
export interface VoiceModelWire {
	readonly id: VoiceModelId;
	/** `Whisper small`. */
	readonly label: string;
	/** `ggml-small.bin`. */
	readonly file: string;
	/** The download's size as upstream states it: `466 MiB`. */
	readonly size: string;
	/** The host it is downloaded from: `huggingface.co`. */
	readonly host: string;
	readonly state: VoiceModelState;
}

/**
 * Voice input on this Mac: whether it is on, which model it uses, and where
 * each model is. Settings draws it; the composer is told the short form
 * (`VoiceStatus`).
 */
export interface VoiceSetupWire {
	/** Whether this build has the recogniser's programs at all. */
	readonly recogniser: boolean;
	/** `[voice] enabled`. */
	readonly enabled: boolean;
	/** `[voice] model`. */
	readonly model: VoiceModelId;
	readonly models: readonly VoiceModelWire[];
	/** Where models are kept, as it is shown: `~/Library/…/devhub/whisper`. */
	readonly directory: string;
	/**
	 * A model DevHub was pointed at for development (`DEVHUB_WHISPER_DIR`,
	 * or `dist/whisper` in a source run, with a model in it), used instead of
	 * a download. Its path, when there is one.
	 */
	readonly override?: string;
}

/**
 * What a press of the microphone does while dictation cannot run yet:
 * `enable` and `download` ask first (the confirmation), `retry` downloads
 * again what failed, and `downloading` and `verifying` wait.
 */
export type VoiceSetupStep =
	| { readonly kind: "enable" }
	| { readonly kind: "download" }
	| {
			readonly kind: "downloading";
			readonly received: number;
			readonly total: number | undefined;
	  }
	| { readonly kind: "verifying" }
	| { readonly kind: "retry" };

/** Whether dictation can work in this DevHub, and why not when it cannot. */
export type VoiceStatus =
	| { readonly available: true }
	| {
			readonly available: false;
			readonly reason: string;
			/** What a press does about it; nothing for a build with no recogniser. */
			readonly step?: VoiceSetupStep;
	  };

/**
 * What the confirmation states before anything is downloaded: which model,
 * how big, from where, and where it goes.
 */
export interface VoiceConsentWire {
	readonly model: VoiceModelId;
	readonly label: string;
	readonly file: string;
	readonly size: string;
	readonly host: string;
	readonly directory: string;
}

/**
 * What turning voice input on comes to: it is on, or, where that downloads a
 * model the person has not agreed to, what they are asked first.
 */
export type VoiceTurnedOn = true | { readonly asks: VoiceConsentWire };

/**
 * What main has heard so far in one dictation. `committed` only ever grows —
 * each update's starts with the last one's — so the page can put in just what
 * is new; `tentative` is the words since the last pause, which the next update
 * may rewrite.
 */
export interface VoiceUpdate {
	readonly committed: string;
	readonly tentative: string;
}

/** Dictation, as the window's document has it: `window.devhub.voice`. */
/** A piece of the recording: 16-bit samples, two bytes each. */
const pcm16 = such(bytes, (pcm) => pcm.byteLength % 2 === 0, "16-bit audio");

export const VOICE_CALLS = family(
	"voice",
	{
		/** Whether dictation can run now (it changes as it is turned on, and with a download's progress). */
		onStatus: state<VoiceStatus>(),
		/**
		 * What a press does while dictation cannot run yet (`VoiceStatus.step`):
		 * main asks first where a model would be downloaded, then turns voice
		 * input on and starts the download. `false` when the person said
		 * Cancel; refused with why it cannot be turned on.
		 */
		setUp: call<() => boolean>({ heard: nothing }),
		/**
		 * Ask macOS for the microphone, which shows its prompt the first time and
		 * answers from the person's earlier choice after that: whether DevHub may
		 * record.
		 */
		requestMicrophone: call<() => boolean>({ heard: nothing }),
		/**
		 * Start loading the recogniser, if it is not loaded: the microphone is
		 * about to be used. Answers once the recogniser can take audio (at once
		 * when it already can, or when there is only the CLI, which is run at
		 * `end`); refused with why it cannot.
		 */
		warm: call<() => void>({ heard: nothing }),
		/** Start a dictation in `language`; its session number. */
		begin: call<(language: VoiceLanguage) => number>({
			heard: takes(["language", oneOf(...VOICE_LANGUAGES)]),
		}),
		/** More of the recording (see the module comment for its format). */
		audio: send<(session: number, pcm: Uint8Array) => void>({
			heard: takes(["session", whole], ["pcm", pcm16]),
		}),
		/** End the recording: everything it said, committed (the last update's `committed` and more). */
		end: call<(session: number) => string>({
			heard: takes(["session", whole]),
		}),
		/** Throw the dictation away. */
		cancel: send<(session: number) => void>({
			heard: takes(["session", whole]),
		}),
		/** What main has heard so far of a dictation, as it hears it. */
		onUpdate: push<{
			readonly session: number;
			readonly update: VoiceUpdate;
		}>(),
	},
	"window",
);
export type VoiceApi = Bridge<typeof VOICE_CALLS>;

/**
 * Settings' half: voice input turned on and off, and its models managed:
 * `window.devhubSettings.voice`. What it is to confirm main says (`enable`);
 * the sheet is the window's own.
 */
export const VOICE_SETUP_CALLS = family(
	"voiceSetup",
	{
		/** Voice input as it is set up: whether it is on, and where each model is. */
		onSetup: state<VoiceSetupWire>(),
		/** Turn voice input on with `model`, downloading it if it is not here: once the person has `agreed` to that. */
		enable: call<(model: VoiceModelId, agreed: boolean) => VoiceTurnedOn>({
			heard: takes(["model", oneOf(...VOICE_MODEL_IDS)], ["agreed", flag]),
		}),
		/** Turn it off, and delete every downloaded model when asked. */
		disable: call<(deleteModels: boolean) => void>({
			heard: takes(["deleteModels", flag]),
		}),
		/** Delete a downloaded model. */
		deleteModel: call<(model: VoiceModelId) => void>({
			heard: takes(["model", oneOf(...VOICE_MODEL_IDS)]),
		}),
		retry: call<() => void>({ heard: nothing }),
		cancelDownload: call<() => void>({ heard: nothing }),
	},
	"settings",
);
export type VoiceSetupApi = Bridge<typeof VOICE_SETUP_CALLS>;
