/**
 * What a terminal surface asks of main about the words on its screen (a file
 * they name, an Issue they refer to, a link followed), wherever it is drawn:
 * a pane of a Workspace's layout, an Agent's own terminal
 * (`shell/terminal/`). Its client's own wire is `terminal.ts`'s.
 */

import type { IssueContext } from "../model/issueReferences.js";
import { call, family, push } from "./calls.js";
import { fileRange } from "./conversation.js";
import { flag, kinds, optional, type Taken, takes, text } from "./takes.js";
import { terminalSurface } from "./terminal.js";

/** A link of a terminal's output: a file its text names, or a web page. */
const link = kinds("kind", {
	file: { path: text, range: optional(fileRange) },
	url: { url: text },
});
export type TerminalLinkWire = Taken<typeof link>;

export const TERMINAL_SURFACE_CALLS = family("terminalSurface", {
	/**
	 * `terminal_scroll_mode`: the surface of this key enters its scrollback
	 * mode (`shell/terminal/control/scrollMode.ts`).
	 */
	onTerminalScrollMode: push<string>(),
	/**
	 * Whether `path`, a word of the surface's output that could name a file
	 * (`shell/terminal/control/links.ts`), names one: against the
	 * terminal's own directory, on its machine.
	 */
	terminalFileThere: call<(surfaceKey: string, path: string) => boolean>({
		heard: takes(["surfaceKey", terminalSurface], ["path", text]),
	}),
	/**
	 * What an Issue reference in the surface's output is resolved against
	 * (`model/issueReferences.ts`): its Workspace's GitHub repository, and
	 * the clones DevHub knows, as the repository status last read them.
	 */
	terminalIssueContext: call<(surfaceKey: string) => IssueContext>({
		heard: takes(["surfaceKey", terminalSurface]),
	}),
	/**
	 * A link in the surface's output followed. A file opens by the ordinary
	 * rule; `over`, the glance (Alt added to the click that opens): an
	 * Editor window for a file, a browser view for a web page, over the
	 * surface's own pane, which shows the terminal again when it closes.
	 */
	openTerminalLink: call<
		(surfaceKey: string, link: TerminalLinkWire, over: boolean) => void
	>({
		heard: takes(
			["surfaceKey", terminalSurface],
			["link", link],
			["over", flag],
		),
	}),
});
