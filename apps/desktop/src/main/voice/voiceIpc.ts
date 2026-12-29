/**
 * Main's half of dictation (`ipc/voice.ts`): the microphone permission and the
 * recogniser, answered to the window's document and to no other page.
 *
 * A dictation is a session: `begin` opens one, the page streams its audio
 * into it (`audio`, one way), main sends back what it has heard so far
 * (`update`, one way, to the page that began it), and `end` answers the whole
 * of it (`dictationStream.ts`). `cancel`, or the page going away, drops it.
 * The recogniser is `devhub-whisper-server` kept loaded (`whisperServer.ts`),
 * warmed when the page says the microphone is about to be used; a directory
 * with only the CLI is transcribed once, at `end`.
 *
 * Voice input is off until the person turns it on, and the model is not in
 * the app (`voiceSetup.ts`): until it is on and its model is here, `onStatus`
 * says why not and what a press does (`VoiceStatus.step`), `setUp` is that
 * press, and `warm` and `begin` refuse with the same sentence — nothing is
 * started. The page is told as it changes (a download's progress), and
 * Settings is answered its own family (`VOICE_SETUP_CALLS`).
 *
 * The recogniser's programs are looked for once, at registration. A build
 * without them — `--without-whisper`, or a source run that never ran
 * `scripts/build_whisper.py` — says so there, and the composer shows its
 * microphone as unavailable with that sentence rather than offering a button
 * that fails when pressed.
 *
 * The microphone is macOS's to grant. `askForMediaAccess` shows the system
 * prompt the first time (its words are `NSMicrophoneUsageDescription`, set by
 * `scripts/darwin_bundle.py`) and answers from the person's choice after
 * that; a refusal is theirs to undo in System Settings, so that is what the
 * answer says. Chromium must then let `getUserMedia` through as well, which
 * VS Code's session handlers would refuse: see `microphonePermission.ts`.
 */

import { onDocumentGone } from "../pageDocument.js";
import { pcmSeconds } from "./whisper.js";
import type { Pushed } from "../../ipc/calls.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import type { WebContents } from "electron";

import {
	VOICE_CALLS,
	VOICE_SETUP_CALLS,
	VOICE_MAX_SECONDS,
} from "../../ipc/voice.js";
import { NO_RECOGNISER } from "../../model/voiceInput.js";
import { DictationStream, type Transcriber } from "./dictationStream.js";
import type { VoiceSetup } from "./voiceSetup.js";
import {
	Whisper,
	type WhisperInstall,
	type WhisperPrograms,
} from "./whisper.js";
import { WhisperServer } from "./whisperServer.js";
import { changed } from "../pageStates.js";
import { Refusal } from "../../model/refusal.js";

export interface MicrophoneAccess {
	status(): string;
	ask(): Promise<boolean>;
}

export const MICROPHONE_SETTINGS_URL =
	"x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";

type WarmTranscriber = Transcriber & { warm?(): Promise<void>; stop?(): void };

/** What the IPC asks of voice input's setup (`VoiceSetup`). */
export type VoiceGate = Pick<
	VoiceSetup,
	| "status"
	| "wire"
	| "modelPath"
	| "subscribe"
	| "setUp"
	| "enable"
	| "disable"
	| "deleteModel"
	| "retry"
	| "cancelDownload"
>;

/** The recogniser for an install: the server when it has one, else the CLI. */
export function transcriberFor(install: WhisperInstall): WarmTranscriber {
	return install.server === undefined
		? new Whisper(install)
		: new WhisperServer({ server: install.server, model: install.model });
}

/** Tell `page` something, while it is there. */
function tell<T>(
	page: WebContents | undefined,
	push: Pushed<T>,
	payload: NoInfer<T>,
): void {
	if (page !== undefined && !page.isDestroyed())
		page.send(push.channel, payload);
}

export function registerVoiceIpc(options: {
	readonly pageIpc: PageAnswers;
	/**
	 * The page that dictates: the window's document (a GUI Agent's composer,
	 * the Orchestrator's).
	 */
	readonly page: () => WebContents | undefined;
	/** The Settings window's page, when it is open: it manages voice input. */
	readonly settingsPage: () => WebContents | undefined;
	readonly programs: WhisperPrograms | undefined;
	readonly setup: VoiceGate;
	readonly microphone: MicrophoneAccess;
	/** For tests: the recogniser to use instead of the programs', once a model is here. */
	readonly transcriber?: WarmTranscriber;
}): void {
	const { setup } = options;
	/** The recogniser for the model in use, made when it is first wanted. */
	let current:
		| { readonly model: string; readonly transcriber: WarmTranscriber }
		| undefined;
	const transcriber = (): WarmTranscriber | undefined => {
		const model = setup.modelPath();
		if (model === undefined || options.programs === undefined) {
			if (model !== undefined && options.transcriber !== undefined)
				return options.transcriber;
			return undefined;
		}
		if (current?.model !== model) {
			current?.transcriber.stop?.();
			current = {
				model,
				transcriber:
					options.transcriber ??
					transcriberFor({
						binary: options.programs.binary,
						model,
						...(options.programs.server === undefined
							? {}
							: { server: options.programs.server }),
					}),
			};
		}
		return current.transcriber;
	};
	const refusal = (): Refusal => {
		const status = setup.status();
		return new Refusal(status.available ? NO_RECOGNISER : status.reason);
	};
	const sessions = new Map<number, DictationStream>();
	/** The pages whose document's end drops them: the window's alone begins one. */
	const watched = new WeakSet<WebContents>();
	let nextSession = 1;
	const drop = (id: number): void => {
		sessions.get(id)?.cancel();
		sessions.delete(id);
	};

	// Told as it changes: the pages' microphones, and Settings' section.
	setup.subscribe(() => {
		// A model turned off or switched gives its GPU memory back now.
		if (current !== undefined && current.model !== setup.modelPath()) {
			current.transcriber.stop?.();
			current = undefined;
		}
		changed(VOICE_CALLS.onStatus);
		changed(VOICE_SETUP_CALLS.onSetup);
	});

	answerCalls(
		options.pageIpc,
		VOICE_CALLS,
		{
			onStatus: () => setup.status(),
			setUp: () => setup.setUp(),
			requestMicrophone: async () =>
				options.microphone.status() === "granted" ||
				(await options.microphone.ask()),
			// Answered when the recogniser can take audio, so the page can say it is
			// still starting; a failure to start is the answer too.
			warm: async () => {
				const recogniser = transcriber();
				if (recogniser === undefined) throw refusal();
				await recogniser.warm?.();
			},
			begin: (language) => {
				const recogniser = transcriber();
				if (recogniser === undefined) throw refusal();
				const id = nextSession++;
				void recogniser.warm?.().catch(() => undefined);
				const page = options.page();
				const stream = new DictationStream(recogniser, language, (update) => {
					if (sessions.has(id))
						tell(page, VOICE_CALLS.onUpdate, { session: id, update });
				});
				sessions.set(id, stream);
				if (page !== undefined && !watched.has(page)) {
					watched.add(page);
					onDocumentGone(page, () => {
						for (const each of [...sessions.keys()]) drop(each);
					});
				}
				return id;
			},
			audio: (id, pcm) => {
				const stream = sessions.get(id);
				if (stream === undefined) return;
				// Nothing past the limit is kept; the page stops itself there too.
				const seconds = pcmSeconds(pcm);
				if (stream.seconds + seconds > VOICE_MAX_SECONDS) return;
				stream.push(pcm);
			},
			cancel: (id) => {
				drop(id);
			},
			end: async (id) => {
				const stream = sessions.get(id);
				if (stream === undefined)
					throw new Refusal("その音声入力は終わっています。");
				try {
					return await stream.finish();
				} finally {
					sessions.delete(id);
				}
			},
		},
		options.page,
	);
	answerCalls(
		options.pageIpc,
		VOICE_SETUP_CALLS,
		{
			onSetup: () => setup.wire(),
			enable: (model, agreed) => setup.enable(model, agreed),
			disable: (deleteModels) => setup.disable(deleteModels),
			deleteModel: (model) => setup.deleteModel(model),
			retry: () => setup.retry(),
			cancelDownload: () => setup.cancelDownload(),
		},
		options.settingsPage,
	);
}
