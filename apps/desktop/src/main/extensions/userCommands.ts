/**
 * The person's own commands (`docs/keybindings.md` "Your own commands"):
 * `<config>/commands.ts`, run as an extension's `ui` part is, in the UI
 * part runner's sandboxed Worker (`uiRunner.ts`), with the extension API
 * alone (`packages/extension-api/devhub.d.ts`) and a fixed set of its
 * capabilities (`USER_CAPABILITIES`): no `host.*`, no secrets.
 *
 * - **Only the person's config directory**, never a Workspace's folder: a
 *   repository cannot add a command, so a folder that is not trusted adds
 *   nothing either.
 * - **The file** exports `activate(ctx)` (an extension part's module) and
 *   registers each command with `ctx.commands.register(id, run)`; a key
 *   binds one as `user:<id>`, with `args`. Its types are stripped by
 *   Node's own `stripTypeScriptTypes` (type-only imports go with them; a
 *   value import is the Worker's error).
 * - **Into the broker** as one more extension under `USER_COMMANDS_REPOSITORY`,
 *   which no GitHub repository can be named, activated at startup.
 * - **Anomalies are said**: a file that does not strip, and every failure
 *   of the part (the broker's), as notices.
 * - **Held, as `settings.toml` is**: the text read is the one DevHub runs
 *   on (`read`, a `HeldFile`), not the disk's. A change of the file made
 *   outside DevHub waits for the person's answer, with its diff
 *   (`docs/decisions/settings-reload.md`); accepted, it is taken at once
 *   (`RunningExtensions` is told again).
 */

import { PRIVATE_FILE, PRIVATE_FOLDER } from "../../model/atomicFile.js";
import { sha256Hex } from "../../model/sha256.js";
import { RELOAD_LABEL } from "../../model/pendingChange.js";
import type { Capability } from "../../../../../packages/extension-api/devhub.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import { EXTENSION_API_VERSION } from "../../model/extensions/apiMembers.js";
import type { ExtensionManifest } from "../../model/extensions/manifest.js";
import { failureText } from "../../model/failure.js";
import {
	USER_COMMANDS_FILE,
	USER_COMMANDS_REPOSITORY,
} from "../../model/keybindings.js";

/**
 * What the person's commands may do. They are the person's own words, held
 * from every other hand, so a program is started as a key binding of theirs
 * starts one. Never this Mac's files and network by themselves (`host.*`),
 * its secrets, its clipboard's contents, or a word sent to an Agent.
 */
export const USER_CAPABILITIES: readonly Capability[] = [
	"ui.read",
	"ui.notify",
	"ui.ask",
	"editor.read",
	"editor.write",
	"terminal",
	"layout",
	"workspaces",
	"clipboard.write",
	"browser.open",
	"settings.read",
];

export interface UserCommandsOptions {
	/** The person's config directory (`profile.ts` `configDirectory`). */
	readonly configDirectory: string;
	/** Where the stripped part is written (`<userData>/user-commands`). */
	readonly directory: string;
	/** The file's text DevHub runs on (`HeldFile.text`); `undefined`: no file. */
	readonly read: () => string | undefined;
	/** What is wrong with the file now, or `undefined` once it reads. */
	readonly said: (why: string | undefined) => void;
}

/** The person's commands as the broker runs them: `undefined` with no file. */
export class UserCommands {
	readonly #options: UserCommandsOptions;

	constructor(options: UserCommandsOptions) {
		this.#options = options;
	}

	/** The file this reads. */
	get file(): string {
		return join(this.#options.configDirectory, USER_COMMANDS_FILE);
	}

	/** The part, from the file's text DevHub runs on; `undefined` with no file or one that does not read (said). */
	extension(): BrokerExtension | undefined {
		const file = this.file;
		let code: string;
		try {
			const source = this.#options.read();
			if (source === undefined) {
				this.#options.said(undefined);
				return undefined;
			}
			code = stripTypeScriptTypes(source, { mode: "strip" });
		} catch (error) {
			this.#options.said(
				`${file} を読めません: ${failureText(error)}。直して保存し、通知の「${RELOAD_LABEL}」を押すと使えます。`,
			);
			return undefined;
		}
		const directory = this.#options.directory;
		mkdirSync(directory, { recursive: true, mode: PRIVATE_FOLDER });
		const main = join(directory, "ui.js");
		if (!existsSync(main) || readFileSync(main, "utf8") !== code)
			writeFileSync(main, code, { mode: PRIVATE_FILE });
		this.#options.said(undefined);
		return {
			repository: USER_COMMANDS_REPOSITORY,
			manifest: USER_MANIFEST,
			// A new tag for new code: the broker starts the part again.
			tag: sha256Hex(code, 16),
			approved: { ui: USER_CAPABILITIES },
			grants: [],
			directory,
			secrets: {},
		};
	}
}

const USER_MANIFEST: ExtensionManifest = {
	name: "user",
	title: USER_COMMANDS_FILE,
	version: "0.0.0",
	apiVersion: EXTENSION_API_VERSION,
	activation: ["startup"],
	command: { part: "ui", palette: [], task: [], fileTree: [] },
	parts: {
		ui: { main: "ui.js", capabilities: USER_CAPABILITIES, servers: [] },
	},
	secrets: [],
	settings: {},
};
