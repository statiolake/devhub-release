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

import type { GridSize } from "../../../model/geometry.js";
import { jsonIn } from "../../../model/jsonValue.js";
import type { PtyId } from "../../../model/ptyId.js";
import { isRecord } from "../../../model/record.js";
import type { MachineId } from "../../../model/machineId.js";
import { posix } from "node:path";
import { readLayout } from "../../../model/layoutRead.js";
import { CancellationToken } from "../../terminal/ports.js";
import type { PtyWindow, PtyWindowSpec } from "../../terminal/ptyWindows.js";
import type { TmuxTerminalRuntime } from "../../terminal/tmux.js";
import {
	type AdoptedTab,
	type PtyInfo,
	type PtyInput,
	type PtyProcesses,
	type PtyServer,
	type PtySnapshot,
	type PtySpec,
	type PtyText,
	isTerminal,
} from "../ptyServer.js";
import { sendsFor } from "./input.js";
import { paneSnapshot } from "./restore.js";
import { programRunning } from "../../terminal/paneActivity.js";
import type { TextRange, PaneSignal } from "../../../model/paneCommands.js";
import type { TerminalSurfacesOptions } from "../../terminal/surfaces.js";

/** Each machine's PTY server, over that machine's runtime. */
export function tmuxPtyServers(
	runtimeFor: TerminalSurfacesOptions["runtimeFor"],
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
			if (!front || !isTerminal(pty)) return pty;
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
		id: PtyId,
		size: GridSize,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.runtime.ptyResize(id, size.cols, size.rows, cancel);
	}

	async input(
		id: PtyId,
		input: PtyInput,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.runtime.ptySend(id, sendsFor(input, "argv"), cancel);
	}

	async signal(
		id: PtyId,
		signal: PaneSignal,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.runtime.ptySignal(id, signal, cancel);
	}

	async kill(id: PtyId, cancel = new CancellationToken()): Promise<void> {
		await this.runtime.ptyKill(id, cancel);
	}

	async snapshot(
		id: PtyId,
		cancel = new CancellationToken(),
	): Promise<PtySnapshot> {
		const { fields, lines } = await this.runtime.ptySnapshot(id, cancel);
		return paneSnapshot(lines, fields);
	}

	async text(
		id: PtyId,
		range: TextRange,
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
	const value = jsonIn(from);
	if (!isRecord(value)) return {};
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
