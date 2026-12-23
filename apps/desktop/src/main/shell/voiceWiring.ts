/**
 * Where dictation into a GUI Agent's composer is put together: the bundled
 * recogniser, if this build has one, the model voice input downloads once it
 * is turned on (`voice/voiceSetup.ts`), macOS's microphone permission, and
 * what the pages ask of them (`voice/voiceIpc.ts`).
 */

import { homedir } from "node:os";
import { electron } from "../electron.js";
import { pageIpc } from "../pageIpc.js";
import { devhubProduct } from "../product.js";
import { registerVoiceIpc } from "../voice/voiceIpc.js";
import { voiceModelDirectory, voiceModelPins } from "../voice/voiceModels.js";
import { VoiceSetup } from "../voice/voiceSetup.js";
import {
	locateWhisper,
	overrideModel,
	whisperCandidates,
} from "../voice/whisper.js";
import { APP_ROOT } from "./appRoot.js";
import type { RunningSettings } from "./runningSettings.js";
import { settingsWindow } from "./settingsWindow.js";
import { shellWindow, shellDocument } from "./shellWindow.js";
import { abbreviateHome } from "../../model/location.js";

/** What voice input is made of. */
export interface VoiceParts {
	readonly userDataPath: string;
	/** `[voice]`, read as it is when asked and written when it is turned on or off. */
	readonly settings: Pick<RunningSettings, "config" | "change">;
}

export function wireVoice(parts: VoiceParts): VoiceSetup {
	const { userDataPath, settings } = parts;
	const programs = locateWhisper(whisperCandidates(APP_ROOT, process.env));
	const modelDirectory = voiceModelDirectory(userDataPath);
	const voice = new VoiceSetup({
		pins: voiceModelPins(devhubProduct().whisperModels),
		directory: modelDirectory,
		displayDirectory: abbreviateHome(modelDirectory, homedir()),
		recogniser: programs !== undefined,
		override: (pin) => overrideModel(programs, pin.file),
		settings: {
			read: () => settings.config.voice,
			write: (voice) =>
				settings.change((config) => ({
					...config,
					voice: { ...config.voice, ...voice },
				})),
		},
		ask: async (consent) => {
			const { modals } = shellWindow();
			// Of the press of the microphone: nothing was waited for since.
			const act = modals.act();
			return (
				(await modals.choose({ kind: "voice-consent", consent }, act)) === 0
			);
		},
		// Chromium's network stack: the Mac's proxy settings and certificates.
		fetch: (url, init) =>
			electron.net.fetch(url, {
				headers: init.headers,
				signal: init.signal,
			}),
	});
	registerVoiceIpc({
		pageIpc: pageIpc(),
		page: shellDocument,
		settingsPage: () => settingsWindow.contents(),
		programs,
		setup: voice,
		microphone: {
			status: () =>
				electron.systemPreferences.getMediaAccessStatus("microphone"),
			ask: () => electron.systemPreferences.askForMediaAccess("microphone"),
		},
	});
	return voice;
}
