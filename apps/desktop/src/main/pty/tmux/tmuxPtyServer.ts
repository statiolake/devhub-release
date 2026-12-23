/**
 * The PTY server's commands (`../ptyServer.ts`) on tmux: each PTY is one
 * window of the machine's `devhub-pty` session, driven through the
 * machine's runtime (`terminal/tmux.ts`), whose
 * exact-record rules — the window's id and owner read in the same permit as
 * the write, the server's marker — every operation here keeps.
 *
 * With the runtime, the only code that knows a PTY is a tmux window
 * (`boundary.test.ts` holds the line).
 */

import type { MachineId } from "../../../model/machineId.js";
import { posix } from "node:path";
import { readLayout } from "../../../model/layoutRead.js";
import { CancellationToken } from "../../terminal/ports.js";
import type { PtyWindow, PtyWindowSpec } from "../../terminal/ptyWindows.js";
import type { TmuxTerminalRuntime } from "../../terminal/tmux.js";
import type {
	AdoptedTab,
	PtyInfo,
	PtyInput,
	PtyProcesses,
	PtyServer,
	PtySignal,
	PtySize,
	PtySnapshot,
	PtySpec,
	PtyText,
} from "../ptyServer.js";
import { sendsFor } from "./input.js";
import { paneFacts, PANE_STATE, restoreSequence } from "./restore.js";
import { FIELD_SEPARATOR } from "../../terminal/command.js";
import { programRunning } from "../../terminal/paneActivity.js";

/** Each machine's PTY server, over that machine's runtime. */
export function tmuxPtyServers(
	runtimeFor: (machine: MachineId) => Promise<TmuxTerminalRuntime>,
): (machine: MachineId) => Promise<PtyServer> {
	return async (machine) => new TmuxPtyServer(await runtimeFor(machine));
}

/** A PTY window as the port says a PTY. */
function ptyInfoOf({
	pane: _pane,
	owner: _owner,
	jobs: _jobs,
	from,
	shell,
	...info
}: PtyWindow): PtyInfo {
	return {
		...info,
		...(shell === undefined ? {} : { shell: posix.basename(shell) }),
		...adoptedOf(from),
	};
}

export class TmuxPtyServer implements PtyServer {
	constructor(private readonly runtime: TmuxTerminalRuntime) {}

	async spawn(spec: PtySpec, cancel = new CancellationToken()): Promise<void> {
		await this.runtime.ptySpawn(windowSpec(spec), cancel);
	}

	async respawn(
		spec: PtySpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.runtime.ptyRespawn(windowSpec(spec), cancel);
	}

	async list(
		cancel = new CancellationToken(),
		front = false,
	): Promise<readonly PtyInfo[]> {
		return (await this.runtime.ptyList(cancel, front)).map((window) => {
			const pty = ptyInfoOf(window);
			if (!front || pty.kind !== "terminal") return pty;
			const { jobs } = window;
			return {
				...pty,
				front: {
					...(jobs === undefined ? {} : { argv: jobs.argv }),
					...programRunning(pty, jobs),
				},
			};
		});
	}

	async processes(cancel = new CancellationToken()): Promise<PtyProcesses> {
		const read = await this.runtime.ptyProcesses(cancel);
		return {
			server: read.serverPid,
			clients: read.clients,
			ptys: read.windows.map(ptyInfoOf),
		};
	}

	async resize(
		id: string,
		size: PtySize,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.runtime.ptyResize(id, size.cols, size.rows, cancel);
	}

	async input(
		id: string,
		input: PtyInput,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.runtime.ptySend(id, sendsFor(input, "argv"), cancel);
	}

	async signal(
		id: string,
		signal: PtySignal,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.runtime.ptySignal(id, signal, cancel);
	}

	async kill(id: string, cancel = new CancellationToken()): Promise<void> {
		await this.runtime.ptyKill(id, cancel);
	}

	async snapshot(
		id: string,
		cancel = new CancellationToken(),
	): Promise<PtySnapshot> {
		const { fields, lines } = await this.runtime.ptySnapshot(id, cancel);
		const cols = Number(fields[PANE_STATE.width]) || 0;
		const rows = Number(fields[PANE_STATE.height]) || 0;
		const alternate = fields[PANE_STATE.alternate] === "1";
		return {
			cols,
			rows,
			vt: new TextEncoder().encode(restoreSequence(lines, fields)),
			facts: paneFacts(fields, FIELD_SEPARATOR),
			alternate,
			history: Math.max(0, lines.length - rows),
			historyLimit: Number(fields[PANE_STATE.historyLimit]) || 0,
		};
	}

	async text(
		id: string,
		range: "screen" | "all" | { readonly lines: number },
		styled = false,
		cancel = new CancellationToken(),
	): Promise<PtyText> {
		return this.runtime.ptyText(id, range, styled, cancel);
	}
}

function windowSpec({ owner, ...spec }: PtySpec): PtyWindowSpec {
	return { ...spec, kind: owner.kind };
}

/**
 * The tab a terminal pane was in before it moved (`olderSessions.ts`), as
 * it was written; nothing when there is none or it does not read, and the
 * pane then comes back as a tab of its own.
 */
export function adoptedOf(from: string | undefined): {
	readonly adopted?: AdoptedTab;
} {
	if (from === undefined) return {};
	let value: unknown;
	try {
		value = JSON.parse(from);
	} catch {
		return {};
	}
	if (typeof value !== "object" || value === null) return {};
	const tab = value as Record<string, unknown>;
	const { group, order, active } = tab;
	if (
		typeof group !== "string" ||
		typeof order !== "number" ||
		typeof active !== "boolean"
	)
		return {};
	const read = readLayout({
		tabs: [
			{ root: tab["root"], focused: tab["focused"], zoomed: tab["zoomed"] },
		],
		active: 0,
	});
	const laid = read?.tabs[0];
	if (laid === undefined) return {};
	const { root, focused, zoomed } = laid;
	return {
		adopted: {
			group,
			order,
			active,
			focused,
			...(zoomed === undefined ? {} : { zoomed }),
			root,
		},
	};
}
