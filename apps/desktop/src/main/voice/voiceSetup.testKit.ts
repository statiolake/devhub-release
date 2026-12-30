import type { VoiceModelPin } from "./voiceModels.js";
import {
	VoiceSetup,
	type VoiceSettings,
	type VoiceSetupDeps,
} from "./voiceSetup.js";

export const SMALL: VoiceModelPin = {
	id: "small",
	label: "Whisper small",
	file: "ggml-small.bin",
	url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
	sha1: "a".repeat(40),
	size: "466 MiB",
	minBytes: 1,
};

/**
 * Over settings of its own, `voice` at first; what `deps` does not say
 * downloads and asks nothing.
 */
export function voiceSetupOf(
	voice: VoiceSettings,
	deps: Partial<Omit<VoiceSetupDeps, "settings">>,
) {
	let settings = voice;
	const writes: VoiceSettings[] = [];
	const setup = new VoiceSetup({
		pins: [SMALL],
		directory: "/data/devhub/whisper",
		displayDirectory: "~/data/devhub/whisper",
		recogniser: true,
		override: () => undefined,
		ask: () => Promise.resolve(false),
		fetch: () => Promise.reject(new Error("no network in a test")),
		download: () => new Promise<string>(() => undefined),
		...deps,
		settings: {
			read: () => settings,
			write: (next) => {
				settings = { ...settings, ...next };
				writes.push(settings);
				return Promise.resolve();
			},
		},
	});
	return {
		setup,
		writes,
		edit: (next: VoiceSettings) => {
			settings = next;
			setup.settingsChanged();
		},
	};
}
