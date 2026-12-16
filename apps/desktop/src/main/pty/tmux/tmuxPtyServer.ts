/**
 * The PTY server's commands (`../ptyServer.ts`) on tmux: each PTY is one
 * window of the machine's `devhub-pty` session, driven through the
 * machine's runtime (`terminal/tmux.ts`, "The PTY session"), whose
 * exact-record rules — the window's id and owner read in the same permit as
 * the write, the server's marker — every operation here keeps.
 *
 * With the runtime, the only code that knows a PTY is a tmux window
 * (`boundary.test.ts` holds the line).
 */

import { posix } from "node:path";
import { readLayout } from "../../../model/layoutTree.js";
import { CancellationToken } from "../../terminal/ports.js";
import type { PtyWindow, TmuxTerminalRuntime } from "../../terminal/tmux.js";
import type {
	AdoptedTab,
	PtyInfo,
	PtyInput,
	PtyListing,
	PtyProcesses,
	PtyServer,
	PtySignal,
	PtySize,
	PtySnapshot,
	PtySpec,
	PtyText,
} from "../ptyServer.js";
import type { RuntimeId } from "../../runtime/runtime.js";
import { sendsFor } from "./input.js";
import { factsOf, PANE_STATE, restoreSequence } from "./restore.js";
import { FIELD_SEPARATOR } from "../../terminal/command.js";

/** How much history a snapshot carries above the screen. */
export const SNAPSHOT_HISTORY = 2000;

/** Each machine's PTY server, over that machine's runtime. */
export function tmuxPtyServers(
	runtimeFor: (machine: RuntimeId) => Promise<TmuxTerminalRuntime>,
): (machine: RuntimeId) => Promise<PtyServer> {
	return async (machine) => new TmuxPtyServer(await runtimeFor(machine));
}

/** A PTY window as the port says a PTY. */
function ptyInfoOf(window: PtyWindow): PtyInfo {
	return {
		id: window.id,
		kind: window.kind,
		workspaceId: window.workspaceId,
		pid: window.pid,
		cols: window.cols,
		rows: window.rows,
		activity: window.activity,
		command: window.command,
		written: window.written,
		cwd: window.cwd,
		tty: window.tty,
		...(window.argv === undefined ? {} : { argv: window.argv }),
		title: window.title,
		...(window.exited === undefined ? {} : { exited: window.exited }),
		...(window.shell === undefined
			? {}
			: { shell: posix.basename(window.shell) }),
		...adoptedOf(window.from),
		...(window.context === undefined ? {} : { context: window.context }),
	};
}

export class TmuxPtyServer implements PtyServer {
	constructor(private readonly runtime: TmuxTerminalRuntime) {}

	get available(): boolean {
		return this.runtime.adapterAvailable;
	}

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
		screensOf: readonly string[] = [],
		cancel = new CancellationToken(),
		argv = false,
	): Promise<PtyListing> {
		const listing = await this.runtime.ptyList(screensOf, cancel, argv);
		return { ptys: listing.windows.map(ptyInfoOf), screens: listing.screens };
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
		await this.runtime.ptySend(
			id,
			(window) => sendsFor(input, window.mouse, "argv"),
			cancel,
		);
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
		const { fields, lines } = await this.runtime.ptySnapshot(
			id,
			SNAPSHOT_HISTORY,
			cancel,
		);
		const cols = Number(fields[PANE_STATE.width]) || 0;
		const rows = Number(fields[PANE_STATE.height]) || 0;
		const alternate = fields[PANE_STATE.alternate] === "1";
		return {
			cols,
			rows,
			vt: new TextEncoder().encode(restoreSequence(lines, fields)),
			facts: factsOf(fields, FIELD_SEPARATOR),
			alternate,
			history: Math.max(0, lines.length - rows),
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

function windowSpec(spec: PtySpec) {
	return {
		id: spec.id,
		kind: spec.owner.kind,
		workspaceId: spec.workspaceId,
		root: spec.root,
		...(spec.command === undefined ? {} : { command: spec.command }),
		...(spec.size === undefined ? {} : { size: spec.size }),
		keepAfterExit: spec.keepAfterExit,
		...(spec.title === undefined ? {} : { title: spec.title }),
		...(spec.context === undefined ? {} : { context: spec.context }),
	};
}

/**
 * The tab a terminal pane was in before it moved (`ptyAdoptTerminals`), as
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
	const { group, order, active, focused, zoomed } = tab;
	if (
		typeof group !== "string" ||
		typeof order !== "number" ||
		typeof active !== "boolean" ||
		typeof focused !== "string" ||
		(zoomed !== undefined && typeof zoomed !== "string")
	)
		return {};
	const read = readLayout({
		tabs: [{ root: tab["root"], focused }],
		active: 0,
	});
	const root = read?.tabs[0]?.root;
	if (root === undefined) return {};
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
