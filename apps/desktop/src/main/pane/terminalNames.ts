/**
 * What each terminal is called, from before its shell runs: the machine's
 * shell and the folder it starts in, by the one rule (`model/pageLabel.ts`)
 * that names it once it is read.
 */

import type { PtyId } from "../../model/ptyId.js";
import { posix } from "node:path";
import { type PageFacts, pageLabel } from "../../model/pageLabel.js";
import type { PtyInfo } from "../pty/ptyServer.js";
import { givenTitle, type NewTerminal } from "./ports.js";
import type { MachineId } from "../../model/machineId.js";

/**
 * What is in front for the moment before it is the shell: tmux's own fork,
 * and the `sh` that runs each launch (`terminal/launchScripts.ts`). No name
 * of a terminal's.
 */
const LAUNCHER = /^(?:tmux.*|sh)$/u;

export class TerminalNames {
	/** The shell a machine's first terminal starts with, by its path; undefined: not known. */
	readonly #shellOf: (machine: MachineId) => string | undefined;
	/** The shell the terminals of each machine were started with, as last read. */
	readonly #shells = new Map<MachineId, string>();
	/** The terminals whose shell was not seen in front yet, and which shell it is. */
	readonly #starting = new Map<PtyId, string>();

	constructor(shellOf: (machine: MachineId) => string | undefined) {
		this.#shellOf = shellOf;
	}

	#shell(machine: MachineId): string | undefined {
		const read = this.#shells.get(machine);
		if (read !== undefined) return read;
		const path = this.#shellOf(machine) ?? "";
		return path === "" ? undefined : posix.basename(path);
	}

	/** A machine's PTYs were read. */
	read(machine: MachineId, ptys: readonly PtyInfo[]): void {
		const shell = ptys.findLast((pty) => pty.shell !== undefined)?.shell;
		if (shell !== undefined) this.#shells.set(machine, shell);
	}

	/**
	 * What `terminal`, not started yet, will be called in `cwd`. Undefined:
	 * not known (a machine whose shell nothing said yet; a container's shell
	 * is called by what the machine runs to be in it).
	 */
	called(
		machine: MachineId,
		terminal: NewTerminal,
		cwd: string,
	): string | undefined {
		const title = givenTitle(terminal);
		const shell = this.#shell(machine);
		if (title === "" && (terminal.container === true || shell === undefined))
			return undefined;
		return pageLabel({ title, command: shell ?? "", cwd });
	}

	/** The person's shell is started in terminal `id`. */
	started(machine: MachineId, id: PtyId): void {
		const shell = this.#shell(machine);
		if (shell !== undefined) this.#starting.set(id, shell);
	}

	/** What terminal `id` is called, as it says itself now. */
	label(id: PtyId, facts: PageFacts): string {
		const shell = this.#starting.get(id);
		if (shell === undefined) return pageLabel(facts);
		if (LAUNCHER.test(facts.command))
			return pageLabel({ ...facts, command: shell });
		this.#starting.delete(id);
		return pageLabel(facts);
	}

	/** Terminal `id` ended. */
	ended(id: PtyId): void {
		this.#starting.delete(id);
	}
}
