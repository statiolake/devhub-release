/**
 * The person's own commands (`docs/keybindings.md` "Your own commands"):
 * `<config>/commands.ts`, run as an extension's `ui` part is, in the UI
 * part runner's sandboxed Worker (`uiRunner.ts`), with the extension API
 * alone (`packages/extension-api/devhub.d.ts`) and a fixed set of its
 * capabilities (`USER_CAPABILITIES`): no `host.*`, no secrets, nothing of
 * another Workspace.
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
 *   of the part (the broker's), as notices; a change of the file is taken
 *   at once (`RunningExtensions` is told again).
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import {
	EXTENSION_API_VERSION,
	type Capability,
	type ExtensionManifest,
} from "../../ipc/extensionManifest.js";
import { USER_COMMANDS_REPOSITORY } from "../../model/keybindings.js";

/** The file of the person's commands, in their config directory. */
export const USER_COMMANDS_FILE = "commands.ts";

/**
 * What the person's commands may do: read and edit the Workspace's
 * buffers, ask and tell the person, write the clipboard, open a URL, run
 * in the Workspace's terminal, lay out its panes (`pane …`). Never this Mac's files, programs or network
 * (`host.*`), its secrets, its clipboard's contents, other Workspaces or
 * the Agents.
 */
export const USER_CAPABILITIES: readonly Capability[] = [
	"ui.read",
	"ui.notify",
	"ui.ask",
	"editor.read",
	"editor.write",
	"terminal",
	"layout",
	"clipboard.write",
	"browser.open",
	"settings.read",
];

export interface UserCommandsOptions {
	/** The person's config directory (`profile.ts` `configDirectory`). */
	readonly configDirectory: string;
	/** Where the stripped part is written (`<userData>/user-commands`). */
	readonly directory: string;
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

	/** The part, read from the file as it is now; `undefined` with no file or one that does not read (said). */
	extension(): BrokerExtension | undefined {
		const file = this.file;
		if (!existsSync(file)) {
			this.#options.said(undefined);
			return undefined;
		}
		let code: string;
		let source: string;
		try {
			source = readFileSync(file, "utf8");
			code = stripTypeScriptTypes(source, { mode: "strip" });
		} catch (error) {
			this.#options.said(`${file} を読めません: ${(error as Error).message}`);
			return undefined;
		}
		const directory = this.#options.directory;
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		const main = join(directory, "ui.js");
		if (!existsSync(main) || readFileSync(main, "utf8") !== code)
			writeFileSync(main, code, { mode: 0o600 });
		this.#options.said(undefined);
		return {
			repository: USER_COMMANDS_REPOSITORY,
			manifest: USER_MANIFEST,
			// A new tag for new code: the broker starts the part again.
			tag: createHash("sha256").update(code).digest("hex").slice(0, 16),
			approved: { ui: USER_CAPABILITIES },
			grants: [],
			directory,
			secrets: {},
		};
	}
}

const USER_MANIFEST: ExtensionManifest = {
	name: "user",
	title: "commands.ts",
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
