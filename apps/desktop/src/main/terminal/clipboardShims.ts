/**
 * The clipboard tools on a DevHub pane's PATH, under the names programs look
 * for (lazygit, a git editor's plugin, a script, `tmux copy-pipe 'xclip -i'`,
 * Neovim's own provider detection). `docs/clipboard.md` says which one runs
 * where.
 */

import { THIS_MACHINE } from "../../model/machineId.js";
import { devhubLine } from "../cli/devhubLine.js";
import { shellQuote, GENERATED } from "../../model/shellQuote.js";

/** In the order Neovim's provider looks for them. */
export const CLIPBOARD_TOOLS = [
	"pbcopy",
	"pbpaste",
	"xclip",
	"xsel",
	"wl-copy",
	"wl-paste",
] as const;

export type ClipboardTool = (typeof CLIPBOARD_TOOLS)[number];

export type ClipboardShimTarget =
	| {
			/** The host's `devhub` shim, which names the socket and the machine. */
			readonly kind: "remote";
			readonly devhub: string;
	  }
	| {
			readonly kind: "local";
			readonly devhub: string;
			readonly controlSocket: string;
	  };

const X_DISPLAY = ' && [ -n "${DISPLAY-}" ]';
const WAYLAND = ' && [ -n "${WAYLAND_DISPLAY-}" ]';

/**
 * An X tool needs a display and a Wayland one a compositor to reach a clipboard
 * at all. Without it, one further down the PATH is no clipboard, and DevHub's
 * runs.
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
