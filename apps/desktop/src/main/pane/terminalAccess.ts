/**
 * What each Workspace's Agents may do with its terminals
 * (`model/terminalModes.ts`): the one fact `PaneService`'s gate reads and
 * the status bar says. A Workspace's own choice, made by the person, lasts
 * for this run; until it makes one it is `[terminal] agent_access`.
 */

import { type TerminalAccess } from "../../model/terminalModes.js";
import { DEFAULT_TERMINAL_ACCESS } from "../../model/terminalModes.js";

export class TerminalAccessStore {
	readonly #chosen = new Map<string, TerminalAccess>();

	constructor(
		private readonly ports: {
			/** `[terminal] agent_access`, as the settings say it now. */
			configured(): TerminalAccess;
			/** A Workspace's access changed: said where it is drawn. */
			changed(workspaceId: string): void;
		},
	) {}

	access(workspaceId: string): TerminalAccess {
		return this.#chosen.get(workspaceId) ?? this.ports.configured();
	}

	/**
	 * The command line's switch: Off, or on again at `[terminal]
	 * agent_access` (Text only when that is Off too) — as the browser's
	 * `setAgentsOn`.
	 */
	toggle(workspaceId: string): void {
		const configured = this.ports.configured();
		this.set(
			workspaceId,
			this.access(workspaceId) !== "off"
				? "off"
				: configured === "off"
					? DEFAULT_TERMINAL_ACCESS
					: configured,
		);
	}

	/** The person's choice for a Workspace, for this run. */
	set(workspaceId: string, access: TerminalAccess): void {
		const before = this.access(workspaceId);
		this.#chosen.set(workspaceId, access);
		if (before !== access) this.ports.changed(workspaceId);
	}
}
