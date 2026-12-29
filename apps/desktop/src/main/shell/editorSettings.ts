/**
 * The settings an Editor page resolves with, DevHub's own and the enabled
 * extensions' alike, in their layers (`EditorSettingsWire`): what the files
 * say, each Workspace's its own, and what is set for this run. A setting is
 * set for the run, or written to its file (`--persist`), here.
 *
 * The files are read and written by `RunningSettings` (`settings.toml`) and
 * `WorkspaceSettings` (the extensions').
 */

import { sameJson } from "../../model/jsonValue.js";
import type { WorkspaceId } from "../../model/ids.js";
import { editorSetting } from "../../model/editorSettings.js";
import {
	languageKey,
	layered,
	settingRefusal,
	type LayerValues,
	type SettingDeclaration,
	type SettingValue,
	type SettingGiven,
} from "../../model/settingLayers.js";
import type { EditorSettingsWire } from "../../ipc/editor.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import {
	extensionSettingDeclarations,
	extensionSettingValues,
} from "../../model/extensions/extensionSettings.js";
import type { SettingsTree } from "../../model/workspaceSettings.js";
import { Refusal } from "../../model/refusal.js";
import type { WorkspaceSettings } from "../extensionHosts/workspaceSettings.js";
import type { RunningSettings } from "./runningSettings.js";
import type { ExtensionHosts } from "../extensionHosts/hosts.js";

export interface EditorSettingsPorts {
	/** `settings.toml`, as DevHub runs on it. */
	readonly settings: Pick<RunningSettings, "config" | "change">;
	readonly extensions: Pick<
		EnabledExtensions,
		"enabled" | "settingDeclarations"
	>;
	/** The extensions' settings files. */
	readonly files: () => Pick<WorkspaceSettings, "setPerson">;
	/** Every Editor page is told its settings again. */
	readonly tellPages: () => void;
	/** The extension hosts are told what is set for this run. */
	readonly tellHosts: ExtensionHosts["runSettingsChanged"];
}

export class EditorSettings {
	readonly #ports: EditorSettingsPorts;
	/**
	 * The settings set for this run (`:setglobal`, `:setlanguage`, an
	 * extension's `settings.set`), DevHub's and the extensions' alike, by
	 * key: global, and per language. The layer over the files'.
	 */
	readonly #run = {
		global: new Map<string, SettingValue>(),
		languages: new Map<string, Map<string, SettingValue>>(),
	};
	/** How many times `#run` has changed: which of its states a page has. */
	#runRevision = 0;
	/**
	 * The settings trees as last read (`WorkspaceSettings.onDidRead`), by
	 * Workspace id, `null` the person's: the file layer of the extensions'
	 * settings, a Workspace's page reading its own.
	 */
	readonly #trees = new Map<WorkspaceId | null, SettingsTree>();

	/** Which of its own files a Workspace's tree was read without, and why, in words (`EditorSettingsWire.untrusted`). */
	readonly #untrusted = new Map<WorkspaceId, string>();

	constructor(ports: EditorSettingsPorts) {
		this.#ports = ports;
	}

	/** A setting by key: DevHub's own, or an enabled extension's. */
	#declaration(key: string): SettingDeclaration | undefined {
		return (
			editorSetting(key) ??
			this.#ports.extensions
				.settingDeclarations()
				.find((one) => one.key === key)
		);
	}

	/** The run-time layer as the pages and the broker are told it. */
	runValues(): LayerValues {
		return {
			global: Object.fromEntries(this.#run.global),
			languages: Object.fromEntries(
				[...this.#run.languages].map(([language, values]) => [
					language,
					Object.fromEntries(values),
				]),
			),
		};
	}

	/** The settings' layers the Editor pages resolve with (`OptionStore.setLayers`). */
	wire(): EditorSettingsWire {
		const manifests = this.#ports.extensions.enabled.map(
			(extension) => extension.manifest,
		);
		const { editor } = this.#ports.settings.config;
		const person = extensionSettingValues(
			manifests,
			this.#trees.get(null) ?? {},
		);
		const workspaces: Record<WorkspaceId, LayerValues> = {};
		for (const [workspace, tree] of this.#trees)
			if (workspace !== null)
				workspaces[workspace] = extensionSettingValues(manifests, tree);
		return {
			declarations: extensionSettingDeclarations(manifests),
			file: layered(editor, person),
			workspaces,
			run: this.runValues(),
			runRevision: this.#runRevision,
			untrusted: Object.fromEntries(this.#untrusted),
		};
	}

	/** The run-time layer changed: every page, and the broker (its parts' settings), follow. */
	#publishRun(): void {
		this.#runRevision += 1;
		this.#ports.tellPages();
		this.#ports.tellHosts(this.runValues());
	}

	/** The value may be `key`'s at the global scope or (`language`) that language's; else a `Refusal` says why not. */
	#check(...[key, value, language]: SettingGiven): void {
		const why = settingRefusal(
			key,
			this.#declaration(key),
			value ?? undefined,
			language === null ? "global" : "language",
			language ?? undefined,
		);
		if (why !== undefined) throw new Refusal(why);
	}

	/**
	 * A run-time value of a setting (`null`: dropped), global or
	 * (`language`) that language's: told to every page and to the broker.
	 * Answers the revision of the layer that has it
	 * (`EditorSettingsWire.runRevision`).
	 */
	setForRun(...[key, value, language]: SettingGiven): number {
		this.#check(key, value, language);
		this.#putForRun(key, value, language);
		this.#publishRun();
		return this.#runRevision;
	}

	/** The values set for this run, global or `language`'s. */
	#runOf(language: string | null): Map<string, SettingValue> {
		return language === null
			? this.#run.global
			: (this.#run.languages.get(language) ?? new Map<string, SettingValue>());
	}

	#putForRun(...[key, value, language]: SettingGiven): void {
		const values = this.#runOf(language);
		if (value === null) values.delete(key);
		else values.set(key, value);
		if (language === null) return;
		if (values.size === 0) this.#run.languages.delete(language);
		else this.#run.languages.set(language, values);
	}

	/**
	 * `--persist`: the setting written to its file, comments and the
	 * rest of the file kept: DevHub's to
	 * `settings.toml` (`RunningSettings.change`), an extension's to the
	 * person's `editor-settings.toml` (`WorkspaceSettings.setPerson`); its
	 * plain key, or (`language`) that language's section. Its run-time value
	 * there is dropped so the file's is in effect, but not one set while the
	 * file was written; `null` removes the key.
	 */
	async persist(...[key, value, language]: SettingGiven): Promise<void> {
		this.#check(key, value, language);
		const set = this.#runOf(language).get(key);
		if (editorSetting(key) !== undefined) {
			const write = (from: Readonly<Record<string, SettingValue>>) => {
				const next = { ...from };
				if (value === null) delete next[key];
				else next[key] = value;
				return next;
			};
			await this.#ports.settings.change((config) => ({
				...config,
				editor: {
					...config.editor,
					global:
						language === null
							? write(config.editor.global)
							: config.editor.global,
					// A language left with none keeps its section, as in Settings: what
					// else the file has in it is not this write's.
					languages:
						language === null
							? config.editor.languages
							: {
									...config.editor.languages,
									[language]: write(config.editor.languages[language] ?? {}),
								},
				},
			}));
		} else {
			await this.#ports
				.files()
				.setPerson(
					language === null ? key : languageKey(language, key),
					value ?? undefined,
				);
		}
		if (this.#runOf(language).get(key) === set)
			this.#putForRun(key, null, language);
		this.#publishRun();
	}

	/**
	 * A settings tree as just read, Workspace `workspaceId`'s or (`null`) the
	 * person's: the pages follow one that says something else, a first read too.
	 */
	read(workspaceId: WorkspaceId | null, settings: SettingsTree): void {
		const before = this.#trees.get(workspaceId);
		this.#trees.set(workspaceId, settings);
		if (!sameJson(before, settings)) this.#ports.tellPages();
	}

	/** `workspaceId`'s own files are not read, `why` in words; `undefined`: they are, or there are none. */
	untrusted(workspaceId: WorkspaceId, why: string | undefined): void {
		if (why === undefined) this.#untrusted.delete(workspaceId);
		else this.#untrusted.set(workspaceId, why);
		this.#ports.tellPages();
	}

	/** Only these Workspaces are open: what is known of the others goes, the person's tree stays. */
	keepOnly(workspaces: readonly WorkspaceId[]): void {
		for (const workspace of [...this.#trees.keys()])
			if (workspace !== null && !workspaces.includes(workspace))
				this.#trees.delete(workspace);
		for (const workspace of [...this.#untrusted.keys()])
			if (!workspaces.includes(workspace)) this.#untrusted.delete(workspace);
	}
}
