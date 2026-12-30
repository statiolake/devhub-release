/**
 * A terminal, as a kind of page: a PTY of the Workspace's machine, which ends
 * with its pane.
 */

import { mintId, type WorkspaceId } from "../../model/ids.js";
import type { PageOf } from "../../model/page.js";
import { newPage } from "../../model/workspacePages.js";
import {
	isTerminalOf,
	type PtyInfo,
	type PtyServer,
	type PtySpec,
} from "../pty/ptyServer.js";
import {
	givenTitle,
	type EndLoss,
	type NewTerminal,
	type PageEntry,
	type PageKindPort,
	type PaneContext,
	type PaneProgram,
} from "./ports.js";
import type { TerminalNames } from "./terminalNames.js";
import type { TerminalPlaces } from "./terminalPlaces.js";
import type { GridSize } from "../../model/geometry.js";
import type { MachineId } from "../../model/machineId.js";
import type { Containers } from "../shell/workspaceContainers.js";
import type { PaneServicePorts } from "./paneService.js";

export interface TerminalPagesHost {
	readonly ptys: PaneServicePorts["ptys"];
	machine(workspaceId: WorkspaceId): MachineId;
	/** On its machine: where a terminal starts. */
	root(workspaceId: WorkspaceId): string;
	/**
	 * Hear the PTYs of the Workspace's machine end (`exited`): asked once a PTY
	 * is there to hear, after a spawn or a reading that found one.
	 */
	watch(workspaceId: WorkspaceId): void;
	readonly names: TerminalNames;
	/** For a new shell in its place (`again`). */
	readonly places: Pick<TerminalPlaces, "of" | "seen">;
	readonly containerShell: Containers["containerShell"];
}

/**
 * The login shell of a new terminal whose things live in `context`, a pane's
 * or, empty, the Workspace.
 */
export function shellIn(context: PaneContext): NewTerminal {
	return {
		command: [],
		keep: false,
		...(context.cwd === undefined || context.cwd === ""
			? {}
			: { cwd: context.cwd }),
		...(context.container === true ? { container: true as const } : {}),
	};
}

/**
 * As far as it is known. A container's shell has no folder the machine can
 * read.
 */
export function contextOf({
	program,
}: {
	readonly program?: Pick<PaneProgram, "container" | "cwd"> | undefined;
}): PaneContext {
	if (program === undefined) return {};
	return program.container === true
		? { container: true }
		: program.cwd === ""
			? {}
			: { cwd: program.cwd };
}

/** As a pane says it. */
export function ptyProgram(pty: PtyInfo): PaneProgram {
	return {
		command: pty.command,
		argv: pty.front?.argv,
		title: pty.title,
		cwd: pty.cwd,
		tty: pty.tty,
		running: pty.front?.running,
		...(pty.exited === undefined ? {} : { ended: pty.exited }),
		...(pty.front?.stopped === undefined ? {} : { stopped: pty.front.stopped }),
		...(pty.context === "container" ? { container: true as const } : {}),
	};
}

/**
 * The program that runs in front, if one does: neither an idle shell nor a
 * program that has ended.
 */
export function programStops(
	program: Pick<PaneProgram, "running" | "stopped" | "argv">,
): EndLoss | undefined {
	if (program.running === undefined) return undefined;
	if (program.stopped !== undefined)
		return {
			said: `${program.stopped} is stopped in it (Ctrl-Z; fg goes on with it)`,
			shown: `停止中（Ctrl-Z）の ${program.running}`,
		};
	return {
		said: `${program.argv ?? program.running} is running in it`,
		shown: `実行中の ${program.running}`,
	};
}

export function terminalPages(
	host: TerminalPagesHost,
): PageKindPort<"terminal"> {
	/**
	 * `places` hears of each folder it goes to, and a reading is of when it was
	 * read.
	 */
	const placeOf = (entry: PageEntry<"terminal">): PaneContext =>
		host.places.of(entry.page.content.ptyId) ?? contextOf(entry);
	/** Its own, else the Workspace's. */
	const folderOf = (workspaceId: WorkspaceId, terminal: NewTerminal) =>
		terminal.cwd ?? host.root(workspaceId);
	const make = async (
		workspaceId: WorkspaceId,
		{ content: { ptyId } }: PageOf<"terminal">,
		asked: NewTerminal,
		size: GridSize,
	): Promise<void> => {
		// In the container: its shell, run from the machine; the folder
		// is the container's, so the PTY's own is the Workspace's.
		const inContainer = asked.container === true && asked.command.length === 0;
		const shell = inContainer
			? await host.containerShell(workspaceId, asked.cwd)
			: undefined;
		const terminal: NewTerminal =
			shell === undefined
				? asked
				: {
						command: shell.command,
						env: shell.env,
						keep: asked.keep,
						title: asked.title ?? shell.title,
					};
		const [file, ...args] = terminal.command;
		const spec: PtySpec = {
			id: ptyId,
			owner: { kind: "terminal" },
			workspaceId,
			root: folderOf(workspaceId, terminal),
			...(shell === undefined ? {} : { context: shell.terminal }),
			...(file === undefined
				? terminal.env === undefined
					? {}
					: { env: { ...terminal.env } }
				: { command: { file, args, env: { ...terminal.env } } }),
			size: {
				cols: Math.max(2, size.cols),
				rows: Math.max(2, size.rows),
			},
			keepAfterExit: terminal.keep,
			title: givenTitle(terminal),
		};
		if (file === undefined)
			host.names.started(host.machine(workspaceId), ptyId);
		await (await host.ptys(workspaceId)).spawn(spec);
		host.places.seen(
			ptyId,
			shell === undefined ? { cwd: spec.root } : { container: true },
		);
		host.watch(workspaceId);
	};
	return {
		kind: "terminal",
		// Its view waits for the PTY (`TreeLayout.made`, at the attach).
		making: {
			kind: "laid-first",
			page: () => newPage({ kind: "terminal", ptyId: mintId() }),
			called: (workspaceId, { terminal }) =>
				host.names.called(
					host.machine(workspaceId),
					terminal,
					folderOf(workspaceId, terminal),
				),
			make: (workspaceId, page, { start, size }) =>
				make(workspaceId, page, start.terminal, size),
		},
		variants: () =>
			Promise.resolve([{ start: { kind: "terminal", terminal: shellIn({}) } }]),
		async pages(workspaceId, known) {
			// What each one runs in front is part of what its pane says it runs.
			const all = await (await host.ptys(workspaceId)).list(undefined, true);
			host.names.read(host.machine(workspaceId), all);
			const ptys = all.filter((pty) => isTerminalOf(pty, workspaceId));
			if (ptys.length > 0) host.watch(workspaceId);
			const pages = ptys.map(
				(pty): PageEntry<"terminal"> => ({
					page:
						known.find((one) => one.content.ptyId === pty.id) ??
						pty.adopted?.pages.find((one) => one.content.ptyId === pty.id) ??
						newPage({ kind: "terminal", ptyId: pty.id }),
					label: host.names.label(pty.id, pty),
					program: ptyProgram(pty),
					...(pty.adopted === undefined ? {} : { adopted: pty.adopted }),
				}),
			);
			for (const entry of pages)
				host.places.seen(entry.page.content.ptyId, contextOf(entry));
			return pages;
		},
		async again(workspaceId, page, size) {
			const place = host.places.of(page.content.ptyId) ?? {};
			try {
				await make(workspaceId, page, shellIn(place), size);
			} catch (failure: unknown) {
				// The folder it was in may be gone: the Workspace's is not.
				if (place.cwd === undefined) throw failure;
				await make(workspaceId, page, shellIn({}), size);
			}
		},
		context: (_workspaceId, page) => placeOf(page),
		// Its program ended with it: a new one starts where it was.
		closed: (_workspaceId, page) => ({ kind: "terminal", ...contextOf(page) }),
		// A new terminal in its context: the same folder, the same container.
		same: (_workspaceId, page) => ({
			kind: "new",
			start: { kind: "terminal", terminal: shellIn(placeOf(page)) },
		}),
		refusal(_workspaceId, page) {
			return page.program === undefined
				? undefined
				: programStops(page.program);
		},
		async end(workspaceId, page) {
			await (await host.ptys(workspaceId)).kill(page.content.ptyId);
		},
	};
}

/**
 * A Workspace closed: every terminal PTY of its own ended, and nothing else of
 * the machine's (another Workspace's panes, an Agent's CLI).
 */
export async function endWorkspaceTerminals(
	server: PtyServer,
	workspaceId: WorkspaceId,
): Promise<void> {
	for (const pty of await server.list())
		if (isTerminalOf(pty, workspaceId)) await server.kill(pty.id);
}
