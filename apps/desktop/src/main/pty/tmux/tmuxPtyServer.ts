/**
 * The PTY server's commands on tmux, driven through the machine's runtime
 * (`terminal/tmux.ts`). With the runtime, the only code that knows a PTY is a
 * tmux window (`boundary.test.ts` holds the line).
 */

import type { GridSize } from "../../../model/geometry.js";
import { jsonIn } from "../../../model/jsonValue.js";
import type { PtyId } from "../../../model/ids.js";
import { isRecord } from "../../../model/record.js";
import type { MachineId } from "../../../model/machineId.js";
import { posix } from "node:path";
import { pagesOfKind } from "../../../model/workspacePages.js";
import {
	pagesFromRecord,
	pagesToRecord,
	workspacePagesRecord,
} from "../../../model/workspacePagesRecord.js";
import { CancellationToken } from "../../terminal/ports.js";
import type { PtyWindow } from "../../terminal/ptyWindows.js";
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
} from "../ptyServer.js";
import { sendsFor } from "./input.js";
import { paneSnapshot } from "./restore.js";
import { withFront } from "../../terminal/paneActivity.js";
import type { TextRange, PaneSignal } from "../../../model/paneCommands.js";
import type { TerminalSurfacesOptions } from "../../terminal/surfaces.js";

export function tmuxPtyServers(
	runtimeFor: TerminalSurfacesOptions["runtimeFor"],
): (machine: MachineId) => Promise<PtyServer> {
	return async (machine) => new TmuxPtyServer(await runtimeFor(machine));
}

function ptyInfoOf({
	pane: _pane,
	devhub: _devhub,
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
		await this.runtime.ptySpawn(spec, cancel);
	}

	async respawn(
		spec: PtySpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.runtime.ptyRespawn(spec, cancel);
	}

	async list(
		cancel = new CancellationToken(),
		front = false,
	): Promise<readonly PtyInfo[]> {
		return (await this.runtime.ptyList(cancel, front)).map((window) => {
			const pty = ptyInfoOf(window);
			return front ? withFront(pty, window.jobs) : pty;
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

/** `adoptedOf` reads it. */
export const adoptedText = ({ tab, pages, ...place }: AdoptedTab): string =>
	JSON.stringify({
		...place,
		...pagesToRecord({
			pages: Object.fromEntries(pages.map((one) => [one.id, one])),
			layout: { tabs: [tab], activeId: tab.id },
		}),
	});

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
	const { group, order, active } = value;
	if (
		typeof group !== "string" ||
		typeof order !== "number" ||
		typeof active !== "boolean"
	)
		return {};
	let read;
	try {
		read = pagesFromRecord(workspacePagesRecord("the tab it was in", value));
	} catch {
		return {};
	}
	const tab = read.layout?.tabs[0];
	return tab === undefined
		? {}
		: {
				adopted: {
					group,
					order,
					active,
					tab,
					pages: pagesOfKind(read, "terminal"),
				},
			};
}
