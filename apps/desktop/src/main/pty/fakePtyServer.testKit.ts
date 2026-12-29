/**
 * A PTY server in memory, for tests above the port (`ptyServer.ts`): what
 * was spawned, typed, signalled and killed, and a screen per PTY a test sets.
 * Held to tmux's by `ptyServer.suite.ts`.
 */

import type { GridSize } from "../../model/geometry.js";
import type {
	PtyInfo,
	PtyInput,
	PtyProcesses,
	PtyServer,
	PtySnapshot,
	PtySpec,
	PtyText,
} from "./ptyServer.js";
import { posix } from "node:path";
import { portFailure, type CancellationToken } from "../terminal/ports.js";
import type { TerminalJobs } from "../terminal/machineProcesses.js";
import { programRunning } from "../terminal/paneActivity.js";
import type { PaneSignal, TextRange } from "../../model/paneCommands.js";

interface FakePty {
	/** What it runs: its last respawn's. */
	spec: PtySpec;
	pid: number;
	size: GridSize;
	activity: string;
	screen: PtyText;
	/** What runs in front now, when it is not what it started as. */
	front?: string;
	/** Its command line, and a job stopped behind it. */
	jobs?: TerminalJobs;
}

/** What it was started as, by name: its command, or the login shell (`sh` here). */
function programOf({ command }: PtySpec): string {
	return command === undefined ? "sh" : posix.basename(command.file);
}

export class FakePtyServer implements PtyServer {
	readonly ptys = new Map<string, FakePty>();
	readonly typed: { readonly id: string; readonly input: PtyInput }[] = [];
	readonly signalled: { readonly id: string; readonly signal: PaneSignal }[] =
		[];
	readonly killed: string[] = [];
	readonly respawned: string[] = [];
	/** `firstPid`: the pid the first PTY spawned runs as, the next one more. */
	constructor(private nextPid = 1000) {}

	async spawn(spec: PtySpec): Promise<void> {
		if (this.ptys.has(spec.id))
			throw portFailure("conflict", { technical: `${spec.id} runs already` });
		this.ptys.set(spec.id, {
			spec,
			pid: this.nextPid++,
			size: spec.size ?? { cols: 80, rows: 24 },
			activity: "0",
			screen: { screen: "", title: "" },
		});
	}

	async respawn(spec: PtySpec): Promise<void> {
		if (spec.command === undefined) throw portFailure("failed");
		const one = this.one(spec.id);
		if (one.spec.workspaceId !== spec.workspaceId)
			throw portFailure("conflict");
		one.spec = spec;
		one.pid = this.nextPid++;
		this.respawned.push(spec.id);
	}

	async list(
		_cancel?: CancellationToken,
		front = false,
	): Promise<readonly PtyInfo[]> {
		const listed = [...this.ptys.values()].map(
			(one): PtyInfo => ({
				id: one.spec.id,
				kind: one.spec.owner.kind,
				workspaceId: one.spec.workspaceId,
				pid: one.pid,
				cols: one.size.cols,
				rows: one.size.rows,
				activity: one.activity,
				command: one.front ?? programOf(one.spec),
				written: one.activity,
				cwd: one.spec.root,
				tty: `/dev/pts/${String(one.pid)}`,
				title: one.screen.title,
				// A terminal started as the login shell, which is `sh` here.
				...(one.spec.owner.kind === "terminal" && one.spec.command === undefined
					? { shell: "sh" }
					: {}),
				...(one.spec.context === undefined
					? {}
					: { context: "container" as const }),
			}),
		);
		return listed.map((pty) => {
			if (!front || pty.kind !== "terminal") return pty;
			const jobs = this.one(pty.id).jobs;
			return {
				...pty,
				front: {
					...(jobs === undefined ? {} : { argv: jobs.argv }),
					...programRunning(pty, jobs),
				},
			};
		});
	}

	/** No server of its own: its PTYs alone. */
	async processes(): Promise<PtyProcesses> {
		return { server: undefined, clients: [], ptys: await this.list() };
	}

	async resize(id: string, size: GridSize): Promise<void> {
		this.one(id).size = size;
	}

	async input(id: string, input: PtyInput): Promise<void> {
		this.one(id);
		this.typed.push({ id, input });
	}

	async signal(id: string, signal: PaneSignal): Promise<void> {
		this.one(id);
		this.signalled.push({ id, signal });
	}

	async kill(id: string): Promise<void> {
		if (!this.ptys.delete(id)) return;
		this.killed.push(id);
	}

	async snapshot(id: string): Promise<PtySnapshot> {
		const one = this.one(id);
		return {
			cols: one.size.cols,
			rows: one.size.rows,
			vt: new TextEncoder().encode(one.screen.screen),
			facts: {
				title: one.screen.title,
				command: one.front ?? programOf(one.spec),
				cwd: one.spec.root,
			},
			alternate: false,
			history: 0,
			historyLimit: 2000,
		};
	}

	readonly read: {
		readonly id: string;
		readonly range: TextRange;
		readonly styled: boolean;
	}[] = [];

	async text(id: string, range: TextRange, styled = false): Promise<PtyText> {
		this.read.push({ id, range, styled });
		return this.one(id).screen;
	}

	/** As its program would: a new screen, and activity now. */
	show(id: string, screen: string, title = ""): void {
		const one = this.one(id);
		one.screen = { screen, title };
		one.activity = String(Number(one.activity) + 1);
	}

	/** As when a program starts in front of its shell (`undefined`: it ended). */
	front(id: string, command: string | undefined, jobs?: TerminalJobs): void {
		const one = this.one(id);
		if (jobs === undefined) delete one.jobs;
		else one.jobs = jobs;
		if (command === undefined) delete one.front;
		else one.front = command;
	}

	/** As when its program ends by itself. */
	end(id: string): void {
		this.ptys.delete(id);
	}

	private one(id: string): FakePty {
		const one = this.ptys.get(id);
		if (one === undefined)
			throw portFailure("conflict", { technical: `No PTY ${id} is running` });
		return one;
	}
}
