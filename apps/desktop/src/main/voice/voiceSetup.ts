/**
 * Voice input, turned on and off: the setting, the model, and the download
 * between them.
 *
 * Off by default (`[voice] enabled = false`), and the model it reads is not
 * in the app. Turning it on — the switch in Settings, or the first press of
 * the microphone (or ⌘⇧M) — first says what would be downloaded: which
 * model, how big, from which host, where it is kept, and that it runs on the
 * Mac afterwards with no audio leaving it. Only on ダウンロード is the setting
 * written and the download started; キャンセル leaves voice input off and
 * downloads nothing. A model that is already here (downloaded before, or the
 * development override) is not asked about: nothing is downloaded.
 *
 * Each model is `absent`, `downloading`, `verifying`, `ready` or `failed`
 * (`ipc/voice.ts`, `VoiceModelState`). A failed download keeps what arrived
 * and is retried from there; a cancelled one is deleted. Turning voice input
 * off stops a download and, when the person says so, deletes the models.
 *
 * `enable` is the one way on, and says whether the person is asked first:
 * Settings draws that on its own sheet, and the microphone's press (`setUp`)
 * asks it through `ask` (the modal layer of the main window).
 */

import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import { Listeners } from "../../model/listeners.js";
import { join } from "node:path";

import type { VoiceConsentWire, VoiceTurnedOn } from "../../ipc/voice.js";
import {
	NO_RECOGNISER,
	voiceStatusOf,
	type VoiceModel,
	type VoiceModelId,
	type VoiceStanding,
	type VoiceModelState,
	type VoiceStatus,
	isComing,
	downloadPercent,
} from "../../model/voiceInput.js";
import {
	downloadModel as realDownload,
	isAbort,
	removeModel as realRemove,
	type DownloadOptions,
} from "./modelDownload.js";
import { hostOf, modelIsReady, type VoiceModelPin } from "./voiceModels.js";
import { errorWire, failureLine, failureText } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";

/** A model as the person is told of it: what of its pin says what it is and where it is from. */
const factsOf = (pin: VoiceModelPin): Omit<VoiceModel, "state"> => ({
	id: pin.id,
	label: pin.label,
	file: pin.file,
	size: pin.size,
	host: hostOf(pin),
});

/** `[voice]` as main reads and writes it. */
export type VoiceSettings = Pick<VoiceStanding, "enabled" | "model">;

export interface VoiceSetupDeps
	extends Pick<DownloadOptions, "directory" | "fetch"> {
	readonly pins: readonly VoiceModelPin[];
	/** The same, as it is shown (`~` for the home directory). */
	readonly displayDirectory: string;
	/** Whether the recogniser's programs are in this build. */
	readonly recogniser: boolean;
	/** A model file the development override has for `pin`, if any. */
	readonly override: (pin: VoiceModelPin) => string | undefined;
	readonly settings: {
		read(): VoiceSettings;
		/** Write these keys of it. */
		write(next: Partial<VoiceSettings>): Promise<void>;
	};
	/** The confirmation, for `setUp`: `true` on ダウンロード. */
	readonly ask: (consent: VoiceConsentWire) => Promise<boolean>;
	/** For tests. */
	readonly download?: (options: DownloadOptions) => Promise<string>;
	readonly remove?: (directory: string, pin: VoiceModelPin) => Promise<void>;
	readonly isReady?: (directory: string, pin: VoiceModelPin) => boolean;
}

/** What `setUp` and Settings' calls answer when there is nothing to do it with. */
const NO_SUCH_MODEL = "その音声認識モデルはこの DevHub では選べません。";

export class VoiceSetup {
	readonly #deps: VoiceSetupDeps;
	readonly #states = new Map<VoiceModelId, VoiceModelState>();
	readonly #listeners = new Listeners<() => void>();
	#running:
		| {
				readonly model: VoiceModelId;
				readonly controller: AbortController;
				readonly done: Promise<void>;
				/** It is being stopped, and is over once this has settled. */
				stopping?: Promise<void>;
		  }
		| undefined;
	/** The last percent said, so progress is said a hundred times, not a thousand. */
	#lastPercent = -1;

	constructor(deps: VoiceSetupDeps) {
		this.#deps = deps;
		const ready = deps.isReady ?? modelIsReady;
		for (const pin of deps.pins) {
			this.#states.set(
				pin.id,
				ready(deps.directory, pin) ? { kind: "ready" } : { kind: "absent" },
			);
		}
	}

	/** Be told whenever anything `wire` says changes. */
	subscribe(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	#changed(): void {
		this.#listeners.tell();
	}

	#pin(model: VoiceModelId): VoiceModelPin | undefined {
		return this.#deps.pins.find((pin) => pin.id === model);
	}

	#set(model: VoiceModelId, state: VoiceModelState): void {
		this.#states.set(model, state);
		this.#changed();
	}

	wire(): VoiceStanding {
		const settings = this.#deps.settings.read();
		const chosen = this.#pin(settings.model);
		const override =
			chosen === undefined ? undefined : this.#deps.override(chosen);
		return {
			recogniser: this.#deps.recogniser,
			enabled: settings.enabled,
			model: settings.model,
			directory: this.#deps.displayDirectory,
			models: this.#deps.pins.map((pin) => ({
				...factsOf(pin),
				state: this.#states.get(pin.id) ?? { kind: "absent" },
			})),
			...(override === undefined ? {} : { override }),
		};
	}

	status(): VoiceStatus {
		return voiceStatusOf(this.wire());
	}

	/**
	 * The model dictation reads now: the chosen one, when voice input is on
	 * and it is here. `undefined` is "refuse": `status` says why.
	 */
	modelPath(): string | undefined {
		if (!this.status().available) return undefined;
		const pin = this.#pin(this.#deps.settings.read().model);
		return pin === undefined ? undefined : this.#fileOf(pin);
	}

	/** The file `pin`'s model is read from: the override's, or its own once it is here and checked. */
	#fileOf(pin: VoiceModelPin): string | undefined {
		return (
			this.#deps.override(pin) ??
			(this.#states.get(pin.id)?.kind === "ready"
				? join(this.#deps.directory, pin.file)
				: undefined)
		);
	}

	/** Whether `model` needs downloading before it can be used. */
	#needsDownload(pin: VoiceModelPin): boolean {
		return this.#fileOf(pin) === undefined;
	}

	/** The settings, and the model they name; refused when there is none of that name. */
	#chosen() {
		const settings = this.#deps.settings.read();
		const pin = this.#pin(settings.model);
		if (pin === undefined) throw new Refusal(NO_SUCH_MODEL);
		return { settings, pin };
	}

	/**
	 * A press of the microphone while dictation cannot run: turn voice input
	 * on (asking first when that downloads), or retry a failed download.
	 * `true` once it is on or downloading, `false` on キャンセル.
	 */
	async setUp(): Promise<boolean> {
		if (!this.#deps.recogniser) throw new Refusal(NO_RECOGNISER);
		const { settings, pin } = this.#chosen();
		const state = this.#states.get(pin.id);
		if (isComing(state)) return true;
		if (settings.enabled && state?.kind === "failed") {
			this.retry();
			return true;
		}
		const turned = await this.enable(pin.id, false);
		if (turned !== true) {
			if (!(await this.#deps.ask(turned.asks))) return false;
			await this.enable(pin.id, true);
		}
		return true;
	}

	/**
	 * Turn voice input on with `model`: the setting is written, and the model
	 * downloaded if it is not here. Nothing is downloaded, or written, that the
	 * person has not `agreed` to: what they are to be asked is the answer.
	 */
	async enable(model: VoiceModelId, agreed: boolean): Promise<VoiceTurnedOn> {
		const pin = this.#pin(model);
		if (pin === undefined) throw new Refusal(NO_SUCH_MODEL);
		if (!this.#deps.recogniser) throw new Refusal(NO_RECOGNISER);
		if (!agreed && this.#needsDownload(pin))
			return { asks: this.#consent(pin) };
		const before = this.#deps.settings.read();
		try {
			await this.#deps.settings.write({ enabled: true, model });
		} catch (error: unknown) {
			throw settingsRefused(error);
		}
		// Another model's download is not wanted any more, and one of this
		// model being stopped goes with what it had brought: the next begins
		// once it is over. One under way is the one asked for.
		if (
			this.#running !== undefined &&
			(this.#running.model !== model || this.#running.stopping !== undefined)
		)
			await this.#stop();
		if (this.#startIfDue(pin)) return true;
		if (before.enabled !== true || before.model !== model) this.#changed();
		return true;
	}

	#consent(pin: VoiceModelPin): VoiceConsentWire {
		return {
			...factsOf(pin),
			directory: this.#deps.displayDirectory,
		};
	}

	/** Turn voice input off: any download stops, and the models go when asked. */
	async disable(deleteModels: boolean): Promise<void> {
		const settings = this.#deps.settings.read();
		await this.#stop();
		try {
			if (settings.enabled) await this.#deps.settings.write({ enabled: false });
		} catch (error: unknown) {
			throw settingsRefused(error);
		}
		if (deleteModels) {
			for (const pin of this.#deps.pins) {
				await this.#delete(pin);
			}
		}
		this.#changed();
	}

	/** Delete one model (Settings asks first). */
	async deleteModel(model: VoiceModelId): Promise<void> {
		const pin = this.#pin(model);
		if (pin === undefined) throw new Refusal(NO_SUCH_MODEL);
		if (this.#running?.model === model) await this.#stop();
		await this.#delete(pin);
	}

	async #delete(pin: VoiceModelPin): Promise<void> {
		try {
			await (this.#deps.remove ?? realRemove)(this.#deps.directory, pin);
		} catch (error: unknown) {
			throw new Refusal(
				`${pin.file} is not deleted: ${failureText(error)}`,
				`${pin.file} を削除できませんでした。`,
				{ cause: error },
			);
		}
		this.#set(pin.id, { kind: "absent" });
	}

	/** Download again what failed, from where it stopped. */
	retry(): void {
		const { settings, pin } = this.#chosen();
		if (!settings.enabled)
			throw new Refusal("音声入力がオフです。先にオンにしてください。");
		this.#startIfDue(pin);
	}

	/** Stop the download and leave voice input off: the person changed their mind. */
	cancelDownload(): Promise<void> {
		return this.disable(false);
	}

	/**
	 * The settings changed (a save, or the file edited by hand). Turned off,
	 * or onto another model, the download running stops: nothing is
	 * downloaded that the settings no longer ask for.
	 */
	settingsChanged(): void {
		const settings = this.#deps.settings.read();
		const running = this.#running;
		if (
			running !== undefined &&
			(!settings.enabled || running.model !== settings.model)
		) {
			void this.#stop();
		}
		this.#changed();
	}

	/** Wait for the download running now, if any. For tests and for quitting. */
	async settled(): Promise<void> {
		await this.#running?.done;
	}

	/** Stop the download, and delete what had arrived: once, whoever else asks. */
	#stop(): Promise<void> {
		const running = this.#running;
		if (running === undefined) return Promise.resolve();
		running.stopping ??= (async () => {
			running.controller.abort();
			await running.done;
			const pin = this.#pin(running.model);
			if (pin !== undefined)
				await (this.#deps.remove ?? realRemove)(
					this.#deps.directory,
					pin,
				).catch(() => undefined);
			this.#running = undefined;
			this.#set(running.model, { kind: "absent" });
		})();
		return running.stopping;
	}

	/** Download `pin` if it is needed and nothing is being downloaded; whether it began. */
	#startIfDue(pin: VoiceModelPin): boolean {
		if (this.#running !== undefined || !this.#needsDownload(pin)) return false;
		this.#start(pin);
		return true;
	}

	#start(pin: VoiceModelPin): void {
		const controller = new AbortController();
		this.#lastPercent = -1;
		this.#set(pin.id, { kind: "downloading", received: 0, total: undefined });
		const download = this.#deps.download ?? realDownload;
		// One being stopped is over when what it brought is gone (`#stop`).
		const over = (): void => {
			const running = this.#running;
			if (running?.controller === controller && running.stopping === undefined)
				this.#running = undefined;
		};
		const done = download({
			pin,
			directory: this.#deps.directory,
			fetch: this.#deps.fetch,
			signal: controller.signal,
			onProgress: ({ received, total }) => {
				const percent =
					downloadPercent(received, total) ?? Math.floor(received / 4_000_000);
				if (percent === this.#lastPercent) return;
				this.#lastPercent = percent;
				this.#set(pin.id, { kind: "downloading", received, total });
			},
			onVerifying: () => {
				this.#set(pin.id, { kind: "verifying" });
			},
		}).then(
			() => {
				over();
				this.#set(pin.id, { kind: "ready" });
			},
			(error: unknown) => {
				over();
				if (controller.signal.aborted || isAbort(error)) {
					this.#set(pin.id, { kind: "absent" });
					return;
				}
				this.#set(pin.id, {
					kind: "failed",
					reason: failureLine(errorWire(error)),
				});
			},
		);
		this.#running = { model: pin.id, controller, done };
	}
}

function settingsRefused(error: unknown): Refusal {
	return new Refusal(
		`${SETTINGS_FILE_NAME} was not written: ${failureText(error)}`,
		`${SETTINGS_FILE_NAME} に書けませんでした: ${failureLine(errorWire(error))}`,
		{ cause: error },
	);
}
