/**
 * The clipboard tools on a DevHub pane's PATH: `pbcopy`, `pbpaste`, `xclip`,
 * `xsel`, `wl-copy` and `wl-paste`, each a small script among the pane
 * tools (`paneTools.ts`), in the directory in front of every pane's PATH, that runs `devhub clipboard --as <tool>` (`cli/
 * clipboard.go`): this machine's clipboard, over DevHub's control socket — the
 * one forwarded onto a host, on a host (`docs/clipboard.md`).
 *
 * # Why these names
 *
 * They are what programs look for. lazygit, a git editor's plugin, a script,
 * `tmux copy-pipe 'xclip -i'`, Neovim's own provider detection (`pbcopy` on
 * a Mac, `xclip`/`xsel`/`wl-copy` with a display): each runs one of them and
 * nothing else. On an SSH host there is no `pbcopy`, and an `xclip` there
 * would reach the host's X server — not the Mac the window is on.
 *
 * # Which one runs
 *
 * - **On a host, always DevHub's.** The host's own clipboard tools, where it
 *   has any, are the host's display's, which nobody looking at DevHub sees.
 * - **On this machine, the real tool when there is one.** A `pbcopy` further down
 *   the PATH (macOS's own, `/usr/bin/pbcopy`) is run as it is: it is this
 *   Mac's clipboard already, with nothing in between. Only a tool this machine
 *   does not have — `xclip`, `wl-copy` — is DevHub's, and an X or Wayland
 *   one with no display to reach (`DISPLAY_NEEDED`). The script looks when
 *   it runs, so a tool installed later is found, and a DevHub script of
 *   another profile further down is not taken for a real tool
 *   (`DEVHUB_CLIPBOARD_SHIM`).
 */

import { THIS_MACHINE } from "../../model/machineId.js";
import { devhubLine } from "../cli/devhubLine.js";
import { shellQuote, GENERATED } from "../../model/shellQuote.js";

/** The tools written, in the order Neovim's provider looks for them. */
export const CLIPBOARD_TOOLS = [
	"pbcopy",
	"pbpaste",
	"xclip",
	"xsel",
	"wl-copy",
	"wl-paste",
] as const;

export type ClipboardTool = (typeof CLIPBOARD_TOOLS)[number];

/** How a script reaches DevHub on its machine. */
export type ClipboardShimTarget =
	| {
			/** A host: its `devhub` shim, which names the socket and the machine. */
			readonly kind: "remote";
			readonly devhub: string;
	  }
	| {
			/** This Mac: the `devhub` binary and the app's control socket. */
			readonly kind: "local";
			readonly devhub: string;
			readonly controlSocket: string;
	  };

const X_DISPLAY = ' && [ -n "${DISPLAY-}" ]';
const WAYLAND = ' && [ -n "${WAYLAND_DISPLAY-}" ]';

/**
 * What a real tool needs to reach a clipboard at all: an X tool a display,
 * a Wayland one a compositor. Without it, one further down the PATH is no
 * clipboard (a Linux machine's `xclip` with no `$DISPLAY`), and DevHub's runs.
 */
const DISPLAY_NEEDED: Readonly<Record<ClipboardTool, string>> = {
	pbcopy: "",
	pbpaste: "",
	xclip: X_DISPLAY,
	xsel: X_DISPLAY,
	"wl-copy": WAYLAND,
	"wl-paste": WAYLAND,
};

/** Set while a script runs a real tool, so that tool's own lookup stops. */
export const CLIPBOARD_SHIM_VARIABLE = "DEVHUB_CLIPBOARD_SHIM";

/** The script for `tool` in `directory`. */
export function clipboardShimScript(
	tool: ClipboardTool,
	directory: string,
	target: ClipboardShimTarget,
): string {
	const run = `clipboard --as ${tool} -- "$@"`;
	const lines = [
		"#!/bin/sh",
		`${GENERATED} ${tool} on a DevHub pane: this machine's`,
		"# clipboard (docs/clipboard.md).",
	];
	if (target.kind === "remote") {
		lines.push(`exec ${shellQuote(target.devhub)} ${run}`, "");
		return lines.join("\n");
	}
	lines.push(
		`dir=${shellQuote(directory)}`,
		"# This Mac's own tool, when it has one, as it is.",
		`if [ -z "\${${CLIPBOARD_SHIM_VARIABLE}-}" ]${DISPLAY_NEEDED[tool]}; then`,
		"\told=$IFS",
		"\tIFS=:",
		"\tfor d in $PATH; do",
		`\t\tif [ -n "$d" ] && [ "$d" != "$dir" ] && [ -x "$d/${tool}" ] && [ ! -d "$d/${tool}" ]; then`,
		"\t\t\tIFS=$old",
		`\t\t\t${CLIPBOARD_SHIM_VARIABLE}=1 exec "$d/${tool}" "$@"`,
		"\t\tfi",
		"\tdone",
		"\tIFS=$old",
		"fi",
		devhubLine(
			{ controlSocket: target.controlSocket, machine: THIS_MACHINE },
			target.devhub,
			run,
		),
		"",
	);
	return lines.join("\n");
}
