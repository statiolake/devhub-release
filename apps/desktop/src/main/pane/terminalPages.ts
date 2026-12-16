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

import { pageLabel } from "../../model/pageLabel.js";
import type { PtyInfo, PtyServer, PtySpec } from "../pty/ptyServer.js";
import type {
	MakeRequest,
	NewTerminal,
	PaneContext,
	PaneProgram,
	PageKindPort,
	PageEntry,
} from "./ports.js";

/** What the terminal kind needs of the app. */
export interface TerminalPagesHost {
	/** The PTY server of the Workspace's machine. */
	ptys(workspaceId: string): Promise<PtyServer>;
	/** The Workspace's folder on its machine: where a terminal starts. */
	root(workspaceId: string): string;
	/**
	 * Hear the PTYs of the Workspace's machine end (`exited`): asked once a
	 * PTY is there to hear, which is after a spawn or a reading that found one.
	 */
	watch(workspaceId: string): void;
	/**
	 * The login shell in the Workspace's container, at `folder` there (the
	 * container's own path; absent: the Workspace's folder as the container
	 * mounts it): what to run on the machine to be in it. Rejects, in
	 * words, where the Workspace has no container.
	 */
	containerShell(
		workspaceId: string,
		folder: string | undefined,
	): Promise<{
		readonly argv: readonly string[];
		readonly env: Readonly<Record<string, string>>;
		readonly title: string;
	}>;
}

/**
 * The one creation rule (`PaneContext`): the login shell of a new terminal
 * opened from a pane whose things live in `context`.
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
function contextOf(page: PageEntry): PaneContext {
	const program = page.program;
	if (program === undefined) return {};
	return program.container === true
		? { container: true }
		: program.cwd === ""
			? {}
			: { cwd: program.cwd };
}

/** What runs in a PTY, as a pane says it. */
export function programOf(pty: PtyInfo): PaneProgram {
	return {
		command: pty.command,
		argv: pty.argv,
		title: pty.title,
		cwd: pty.cwd,
		tty: pty.tty,
		dead: pty.exited !== undefined,
		exitStatus: pty.exited?.status,
		exitSignal: pty.exited?.signal,
		shellInFront: pty.shell !== undefined && pty.command === pty.shell,
		...(pty.context === "container" ? { container: true as const } : {}),
	};
}

export function terminalPages(host: TerminalPagesHost): PageKindPort {
	return {
		of: "terminal",
		// Its view waits for the PTY (`TreeLayout.made`, at the attach).
		paneIsPage: true,
		async pages(workspaceId) {
			// What each one runs in front is part of what its pane says it runs.
			const listing = await (
				await host.ptys(workspaceId)
			).list([], undefined, true);
			const ptys = listing.ptys.filter(
				(pty) => pty.kind === "terminal" && pty.workspaceId === workspaceId,
			);
			if (ptys.length > 0) host.watch(workspaceId);
			return ptys.map(
				(pty): PageEntry => ({
					id: pty.id,
					label: pageLabel(pty),
					program: programOf(pty),
					...(pty.adopted === undefined ? {} : { adopted: pty.adopted }),
				}),
			);
		},
		async make(workspaceId, request: MakeRequest) {
			const asked = request.terminal ?? { command: [], keep: false };
			// In the container: its shell, run from the machine; the folder
			// is the container's, so the PTY's own is the Workspace's.
			const inContainer =
				asked.container === true && asked.command.length === 0;
			const shell = inContainer
				? await host.containerShell(workspaceId, asked.cwd)
				: undefined;
			const terminal: NewTerminal =
				shell === undefined
					? asked
					: {
							command: shell.argv,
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
				...(shell === undefined ? {} : { context: "container" as const }),
				...(file === undefined
					? {}
					: { command: { file, args, env: { ...terminal.env } } }),
				size: {
					cols: Math.max(2, request.size.cols),
					rows: Math.max(2, request.size.rows),
				},
				keepAfterExit: terminal.keep,
				...(terminal.title === undefined ? {} : { title: terminal.title }),
			};
			await (await host.ptys(workspaceId)).spawn(spec);
			host.watch(workspaceId);
			return request.pane;
		},
		context: (_workspaceId, page) => contextOf(page),
		// A new terminal in its context: the same folder, the same container.
		same: (_workspaceId, page) => ({
			kind: "new",
			of: "terminal",
			terminal: shellIn(contextOf(page)),
		}),
		refusal(_workspaceId, page) {
			const program = page.program;
			if (program === undefined || program.dead || program.shellInFront)
				return undefined;
			return {
				said: `${program.argv ?? program.command} is running in it`,
				shown: `実行中の ${program.command}`,
			};
		},
		async end(workspaceId, page) {
			await (await host.ptys(workspaceId)).kill(page);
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
	workspaceId: string,
): Promise<void> {
	const listing = await server.list();
	for (const pty of listing.ptys)
		if (pty.kind === "terminal" && pty.workspaceId === workspaceId)
			await server.kill(pty.id);
}
