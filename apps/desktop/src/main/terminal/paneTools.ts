/**
 * The tools DevHub puts in front of every DevHub terminal's PATH, on every
 * machine: the clipboard tools (`clipboardShims.ts`), in one directory per
 * machine (`PaneTools.ensure`), kept first on a zsh
 * terminal's PATH by a `ZDOTDIR` hook (`paneToolsZshenv`).
 */

import type { TmuxTerminalRuntimeOptions } from "./tmux.js";
import { GENERATED } from "../../model/shellQuote.js";
import { writeText } from "../runtime/wholeText.js";
import { join } from "node:path";
import type { Runtime } from "../runtime/runtime.js";
import { clipboardShimScript, CLIPBOARD_TOOLS } from "./clipboardShims.js";
import { failureText } from "../../model/failure.js";
import { machineWhere } from "../../model/machineName.js";

/**
 * The directory, beside the tools, that a pane's zsh is pointed at
 * (`ZDOTDIR`), and the variables that say where the tools are and what to
 * restore.
 */
const PANE_TOOLS_ZSH_DIRECTORY = "zsh";
const PANE_TOOLS_VARIABLE = "DEVHUB_PANE_TOOLS";
const USER_ZDOTDIR_VARIABLE = "DEVHUB_USER_ZDOTDIR";

/**
 * What keeps the pane tools first on a zsh pane's PATH.
 *
 * The PATH a pane starts with has the tools' directory in front, and then
 * the person's startup files run: one that puts Homebrew's directory first
 * (`export PATH=/opt/homebrew/bin:$PATH`, `brew shellenv`, macOS's
 * `path_helper`) puts its own tools ahead of DevHub's, and a host's `xclip`
 * would reach a display nobody sees. Asking the person to edit their
 * dotfiles for it would be DevHub's clipboard depending on their
 * dotfiles, so zsh — macOS's shell — is pointed at this file
 * first (`ZDOTDIR`). It gives `ZDOTDIR` back at once (the person's, or none),
 * so zsh reads every one of the person's own files where it always would,
 * and adds one `precmd` hook that, before each prompt, puts the script's
 * directory back in front of the PATH if anything moved it. Nothing else of
 * the shell is touched; a nested zsh started from the pane is an ordinary one.
 */
function paneToolsZshenv(): string {
	const shim = PANE_TOOLS_VARIABLE;
	const user = USER_ZDOTDIR_VARIABLE;
	return [
		`${GENERATED} Gives ZDOTDIR back, then keeps`,
		"# DevHub's clipboard tools first on this zsh's PATH.",
		`if (( \${+${user}} )); then`,
		`\tZDOTDIR=$${user}`,
		"else",
		"\tunset ZDOTDIR",
		"fi",
		`unset ${user}`,
		"_devhub_pane_tools_first() {",
		`\t[[ -n \${${shim}-} && \${path[1]-} != $${shim} ]] || return 0`,
		`\tpath=($${shim} \${path:#$${shim}})`,
		"}",
		"autoload -Uz add-zsh-hook && add-zsh-hook precmd _devhub_pane_tools_first",
		"if [[ -r ${ZDOTDIR:-$HOME}/.zshenv ]]; then",
		"\tbuiltin source ${ZDOTDIR:-$HOME}/.zshenv",
		"fi",
		// A `zsh -c` (a profile's command) has no prompt to put it back
		// before: once, after the person's `.zshenv`.
		"_devhub_pane_tools_first",
		"",
	].join("\n");
}

/** One machine's pane tools: written once, and what a pane is told of them. */
export class PaneTools {
	private written: Promise<boolean> | undefined;
	private ready = false;

	constructor(
		private readonly o: {
			readonly host: Runtime;
			/** Where they go; undefined on a machine without a usable tmux. */
			readonly tools: TmuxTerminalRuntimeOptions["paneTools"];
			/** `TmuxTerminalRuntimeOptions.paneBinDirectory`. */
			readonly binDirectory: string | undefined;
			/** `TmuxTerminalRuntimeOptions.controlSocketPath`. */
			readonly controlSocketPath: string | undefined;
			/** The machine's own `ZDOTDIR`. */
			readonly userZdotdir: string | undefined;
		},
	) {}

	/**
	 * Once the pane tools are written: where they are, and zsh pointed at
	 * the file that keeps them first on the PATH (`paneToolsZshenv`), with
	 * the `ZDOTDIR` it is to give back.
	 */
	environment(): Record<string, string> {
		const shim = this.o.tools;
		if (!this.ready || shim === undefined) return {};
		const { userZdotdir } = this.o;
		return {
			[PANE_TOOLS_VARIABLE]: shim.directory,
			ZDOTDIR: join(shim.directory, PANE_TOOLS_ZSH_DIRECTORY),
			...(userZdotdir === undefined
				? {}
				: { [USER_ZDOTDIR_VARIABLE]: userZdotdir }),
		};
	}

	/**
	 * The PATH a pane DevHub creates gets: the pane tools (the clipboard
	 * tools) in front on every machine (`ensure`), kept first by
	 * zsh's hook (`paneToolsZshenv`), and on a host DevHub's own `devhub`
	 * after them.
	 *
	 * No `devhub` on the machine DevHub runs on: here `devhub` is whatever the
	 * person installed on their own PATH, and putting a second one ahead of it
	 * would be DevHub overruling a choice they made. On a host nothing on the
	 * PATH can reach DevHub at all, so this is the difference between having
	 * the command and not having it.
	 *
	 * `undefined` too when the machine has no PATH of its own: a pane that can
	 * run `devhub` and not `ls` is worse than a pane with no `devhub`, and it
	 * would be DevHub that broke it.
	 *
	 * **Where this is applied matters** (`docs/remote-ssh.md`, "The PATH a pane
	 * gets"): a new pane's PATH comes from **the client that created the
	 * session**, and it beats both the server's environment and the session's
	 * own `-e`. Measured against tmux 3.7c, the version DevHub ships:
	 * a server started with `/serverpath`, a session created with
	 * `-e PATH=/epath` by a client holding `/clientpath`, gives
	 * `show-environment -t` of `/epath` and a pane of `/clientpath`.
	 *
	 * So it is stated on the client, which DevHub runs and therefore controls —
	 * every tmux client DevHub starts, the exec'd ones and the attaching PTY
	 * alike, through the one `TmuxClient.environment`. One rule for both machines: on
	 * this one there is nothing to put in front, so nothing is.
	 */
	path(base: string | undefined): string | undefined {
		const directories = [
			this.ready ? this.o.tools?.directory : undefined,
			this.o.binDirectory,
		].filter((directory) => directory !== undefined);
		if (directories.length === 0) return undefined;
		if (base === undefined || base.length === 0) return undefined;
		return `${directories.join(":")}:${base}`;
	}

	/**
	 * Write the pane tools on this machine, if they are not written yet: the
	 * clipboard tools and zsh's `.zshenv`; whether they are there. From then
	 * on the directory is in front of every pane's PATH (`path`). The
	 * `tmux` and `nvim` an older DevHub put in this directory, with the
	 * latter's two files, are removed: a shell started before still has the
	 * directory on its PATH, and `tmux` and `nvim` there are to be the
	 * person's own (a terminal is not in tmux, `launchScriptText`). A directory DevHub cannot
	 * write is logged and tried again for the next session.
	 */
	async ensure(): Promise<boolean> {
		const shim = this.o.tools;
		if (shim === undefined) return false;

		this.written ??= (async () => {
			try {
				await this.o.host.makeDirectory(
					join(shim.directory, PANE_TOOLS_ZSH_DIRECTORY),
				);
				await writeText(
					this.o.host,
					join(shim.directory, PANE_TOOLS_ZSH_DIRECTORY, ".zshenv"),
					paneToolsZshenv(),
					0o644,
				);
				await this.writeClipboardShims(shim.directory);
				for (const stale of ["tmux", "nvim", "nvim-shim.json", "nvim-keys.lua"])
					await this.o.host.removeTree(join(shim.directory, stale));
				this.ready = true;
				return true;
			} catch (failure: unknown) {
				console.error(
					`[devhub] DevHub's pane tools could not be written${machineWhere(this.o.host.names)}: ${failureText(failure)}`,
				);
				this.written = undefined;
				return false;
			}
		})();
		return this.written;
	}

	/**
	 * The clipboard tools among the pane tools (`clipboardShims.ts`):
	 * on a host, its `devhub` (`binDirectory`); here, this Mac's `devhub`
	 * binary on the app's control socket. Whether they were written: a
	 * machine without the `devhub` command has none, and its panes keep
	 * whatever tools the machine has.
	 */
	private async writeClipboardShims(directory: string): Promise<boolean> {
		let target: Parameters<typeof clipboardShimScript>[2];
		if (this.o.binDirectory !== undefined) {
			target = {
				kind: "remote",
				devhub: join(this.o.binDirectory, "devhub"),
			};
		} else {
			const devhub =
				this.o.controlSocketPath === undefined
					? undefined
					: await this.o.host.devhubProgram();
			if (
				devhub === undefined ||
				devhub.kind === "unavailable" ||
				this.o.controlSocketPath === undefined
			) {
				for (const tool of CLIPBOARD_TOOLS)
					await this.o.host.removeTree(join(directory, tool));
				return false;
			}
			target = {
				kind: "local",
				devhub: devhub.path,
				controlSocket: this.o.controlSocketPath,
			};
		}
		for (const tool of CLIPBOARD_TOOLS) {
			await writeText(
				this.o.host,
				join(directory, tool),
				clipboardShimScript(tool, directory, target),
				0o755,
			);
		}
		return true;
	}
}
