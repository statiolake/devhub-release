/**
 * A terminal, as a kind of page (`ports.ts`, `PageKindPort`): its
 * page is a PTY of the Workspace's machine (`pty/ptyServer.ts`), of the
 * pane's own id, owned by its pane — made for it at the size it gives,
 * ended when it closes. Nothing of the backend's is here.
 *
 * A terminal may end at once while its own shell is what runs in front
 * (an idle shell) or its program has ended; while anything else runs in
 * front, ending it would end that program, which the person has not been
 * told about: the close is refused with what runs (`refusal`), and
 * `--force` ends it anyway.
 */

import { givenTitle } from "./ports.js";
import { paneOfPage } from "../../model/pageKinds.js";
import type { WorkspaceId } from "../../model/ids.js";
import { isTerminalOf } from "../pty/ptyServer.js";
import type { PtyInfo, PtyServer, PtySpec } from "../pty/ptyServer.js";
import type {
	EndLoss,
	MakeRequest,
	NewTerminal,
	PaneContext,
	PaneProgram,
	PageKindPort,
	PageEntry,
} from "./ports.js";
import type { TerminalNames } from "./terminalNames.js";
import type { TerminalPlaces } from "./terminalPlaces.js";
import type { MachineId } from "../../model/machineId.js";
import type { Containers } from "../shell/workspaceContainers.js";
import type { PaneServicePorts } from "./paneService.js";

/** What the terminal kind needs of the app. */
export interface TerminalPagesHost {
	/** The PTY server of the Workspace's machine. */
	readonly ptys: PaneServicePorts["ptys"];
	/** The Workspace's machine, by its id. */
	machine(workspaceId: WorkspaceId): MachineId;
	/** The Workspace's folder on its machine: where a terminal starts. */
	root(workspaceId: WorkspaceId): string;
	/**
	 * Hear the PTYs of the Workspace's machine end (`exited`): asked once a
	 * PTY is there to hear, which is after a spawn or a reading that found one.
	 */
	watch(workspaceId: WorkspaceId): void;
	/** What each terminal is called. */
	readonly names: TerminalNames;
	/** Where each terminal was, for a new shell in its place (`again`). */
	readonly places: Pick<TerminalPlaces, "of" | "seen">;
	/**
	 * The login shell in the Workspace's container, at `folder` there (the
	 * container's own path; absent: the Workspace's folder as the container
	 * mounts it): what to run on the machine to be in it. Rejects, in
	 * words, where the Workspace has no container.
	 */
	readonly containerShell: Containers["containerShell"];
}

/**
 * The one creation rule (`PaneContext`): the login shell of a new terminal
 * whose things live in `context`, a pane's or, empty, the Workspace.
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

/** A terminal's context: its own. A container's shell has no folder the machine can read. */
function contextOf(page: PageEntry<"terminal">): PaneContext {
	const program = page.program;
	if (program === undefined) return {};
	return program.container === true
		? { container: true }
		: program.cwd === ""
			? {}
			: { cwd: program.cwd };
}

/** What runs in a PTY, as a pane says it. */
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

/** What closing a terminal ends: the program that runs in it, if one does. */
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
	 * Where `page` is now: `places` hears of each folder it goes to, and a
	 * reading is of when it was read.
	 */
	const placeOf = (page: PageEntry<"terminal">): PaneContext =>
		host.places.of(paneOfPage(page.id)) ?? contextOf(page);
	const make = async (
		workspaceId: WorkspaceId,
		request: Omit<MakeRequest, "place">,
	) => {
		const asked = request.terminal ?? shellIn({});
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
			id: request.pane,
			owner: { kind: "terminal" },
			workspaceId,
			root: terminal.cwd ?? host.root(workspaceId),
			...(shell === undefined ? {} : { context: shell.terminal }),
			...(file === undefined
				? terminal.env === undefined
					? {}
					: { env: { ...terminal.env } }
				: { command: { file, args, env: { ...terminal.env } } }),
			size: {
				cols: Math.max(2, request.size.cols),
				rows: Math.max(2, request.size.rows),
			},
			keepAfterExit: terminal.keep,
			title: givenTitle(terminal),
		};
		if (file === undefined)
			host.names.started(host.machine(workspaceId), request.pane);
		await (await host.ptys(workspaceId)).spawn(spec);
		host.places.seen(
			request.pane,
			shell === undefined ? { cwd: spec.root } : { container: true },
		);
		host.watch(workspaceId);
		return request.pane;
	};
	return {
		of: "terminal",
		// Its view waits for the PTY (`TreeLayout.made`, at the attach).
		paneIsPage: true,
		async pages(workspaceId) {
			// What each one runs in front is part of what its pane says it runs.
			const all = await (await host.ptys(workspaceId)).list(undefined, true);
			host.names.read(host.machine(workspaceId), all);
			const ptys = all.filter((pty) => isTerminalOf(pty, workspaceId));
			if (ptys.length > 0) host.watch(workspaceId);
			const pages = ptys.map(
				(pty): PageEntry<"terminal"> => ({
					id: pty.id,
					label: host.names.label(pty.id, pty),
					program: ptyProgram(pty),
					...(pty.adopted === undefined ? {} : { adopted: pty.adopted }),
				}),
			);
			for (const page of pages)
				host.places.seen(paneOfPage(page.id), contextOf(page));
			return pages;
		},
		called(workspaceId, what) {
			const terminal: NewTerminal =
				(what.kind === "new" ? what.terminal : undefined) ?? shellIn({});
			return host.names.called(
				host.machine(workspaceId),
				terminal,
				terminal.cwd ?? host.root(workspaceId),
			);
		},
		make,
		async again(workspaceId, pane, size) {
			const place = host.places.of(pane) ?? {};
			const there = { pane, size, terminal: shellIn(place) };
			try {
				await make(workspaceId, there);
			} catch (failure: unknown) {
				// The folder it was in may be gone: the Workspace's is not.
				if (place.cwd === undefined) throw failure;
				await make(workspaceId, { pane, size, terminal: shellIn({}) });
			}
		},
		context: (_workspaceId, page) => placeOf(page),
		// Its program ended with it: a new one starts where it was.
		closed: (_workspaceId, page) => ({ of: "terminal", ...contextOf(page) }),
		// A new terminal in its context: the same folder, the same container.
		same: (_workspaceId, page) => ({
			kind: "new",
			of: "terminal",
			terminal: shellIn(placeOf(page)),
		}),
		refusal(_workspaceId, page) {
			return page.program === undefined
				? undefined
				: programStops(page.program);
		},
		async end(workspaceId, page) {
			await (await host.ptys(workspaceId)).kill(paneOfPage(page));
		},
	};
}

/**
 * A Workspace closed: every terminal PTY of its own ended, and nothing
 * else of the machine's (another Workspace's panes, an Agent's CLI). Its
 * tree goes with the Workspace in the model.
 */
export async function endWorkspaceTerminals(
	server: PtyServer,
	workspaceId: WorkspaceId,
): Promise<void> {
	for (const pty of await server.list())
		if (isTerminalOf(pty, workspaceId)) await server.kill(pty.id);
}
