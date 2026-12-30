/**
 * The tools DevHub puts in front of every DevHub terminal's PATH: the clipboard
 * tools (`clipboardShims.ts`), in one directory per machine.
 */

import type { TmuxTerminalRuntimeOptions } from "./tmux.js";
import { GENERATED } from "../../model/shellQuote.js";
import { writeText } from "../runtime/wholeText.js";
import { join } from "node:path";
import type { Runtime } from "../runtime/runtime.js";
import { clipboardShimScript, CLIPBOARD_TOOLS } from "./clipboardShims.js";
import { failureText } from "../../model/failure.js";
import { machineWhere } from "../../model/machineName.js";

/** Beside the tools: what a pane's zsh is pointed at (`ZDOTDIR`). */
const PANE_TOOLS_ZSH_DIRECTORY = "zsh";
const PANE_TOOLS_VARIABLE = "DEVHUB_PANE_TOOLS";
const USER_ZDOTDIR_VARIABLE = "DEVHUB_USER_ZDOTDIR";

/**
 * What keeps the pane tools first on a zsh pane's PATH.
 *
 * The person's startup files run after the pane has its PATH: one that puts
 * Homebrew's directory first (`export PATH=/opt/homebrew/bin:$PATH`,
 * `brew shellenv`, macOS's `path_helper`) puts its own tools ahead of DevHub's,
 * and a host's `xclip` would reach a display nobody sees. So zsh, macOS's
 * shell, is pointed at this file first. It gives `ZDOTDIR` back at once (the
 * person's, or none), so zsh reads every one of the person's own files where it
 * always would, and adds one `precmd` hook that puts the tools' directory back
 * in front if anything moved it. Nothing else of the shell is touched; a nested
 * zsh started from the pane is an ordinary one.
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
		// A `zsh -c` (a profile's command) has no prompt to put it back before.
		"_devhub_pane_tools_first",
		"",
	].join("\n");
}

export class PaneTools {
	private written: Promise<boolean> | undefined;
	private ready = false;

	constructor(
		private readonly o: {
			readonly host: Runtime;
			/** Undefined on a machine without a usable tmux. */
			readonly tools: TmuxTerminalRuntimeOptions["paneTools"];
			readonly binDirectory: string | undefined;
			readonly controlSocketPath: string | undefined;
			/** The machine's own. */
			readonly userZdotdir: string | undefined;
		},
	) {}

	/** Empty until the pane tools are written. */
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
	 * The PATH a pane DevHub creates gets: the pane tools in front, and on a host
	 * DevHub's own `devhub` after them (`docs/remote-ssh.md`, "The PATH a pane
	 * gets").
	 *
	 * No `devhub` on the machine DevHub runs on: there it is whatever the person
	 * installed on their own PATH, and putting a second one ahead of it would
	 * overrule their choice. On a host nothing on the PATH can reach DevHub.
	 *
	 * `undefined`, the PATH left as it is, also when the machine says no PATH of
	 * its own.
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
	 * Write the pane tools on this machine, if they are not written yet; whether
	 * they are there. The `tmux` and `nvim` an older DevHub put in this directory
	 * are removed: a shell started before still has the directory on its PATH,
	 * and those are to be the person's own there. A directory DevHub cannot write
	 * is tried again for the next session.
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
	 * A machine without the `devhub` command has none, and its panes keep
	 * whatever clipboard tools the machine has.
	 */
	private async writeClipboardShims(directory: string): Promise<void> {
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
				return;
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
	}
}
