/**
 * A PTY server in memory, for tests above the port (`ptyServer.ts`): what
 * was spawned, typed, signalled and killed, and a screen per PTY a test sets.
 */

import type {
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
} from "./ptyServer.js";

interface FakePty {
	readonly spec: PtySpec;
	readonly pid: number;
	size: PtySize;
	activity: string;
	screen: PtyText;
	/** What runs in front now, when it is not what it started as. */
	front?: string;
}

export class FakePtyServer implements PtyServer {
	available = true;
	readonly ptys = new Map<string, FakePty>();
	readonly typed: { readonly id: string; readonly input: PtyInput }[] = [];
	readonly signalled: { readonly id: string; readonly signal: PtySignal }[] =
		[];
	readonly killed: string[] = [];
	readonly respawned: string[] = [];
	/** `firstPid`: the pid the first PTY spawned runs as, the next one more. */
	constructor(private nextPid = 1000) {}

	async spawn(spec: PtySpec): Promise<void> {
		if (this.ptys.has(spec.id)) throw new Error(`${spec.id} runs already`);
		this.ptys.set(spec.id, {
			spec,
			pid: this.nextPid++,
			size: spec.size ?? { cols: 80, rows: 24 },
			activity: "0",
			screen: { screen: "", title: "" },
		});
	}

	async respawn(spec: PtySpec): Promise<void> {
		this.one(spec.id);
		this.respawned.push(spec.id);
	}

	async list(screensOf: readonly string[] = []): Promise<PtyListing> {
		const ptys: PtyInfo[] = [...this.ptys.values()].map((one) => ({
			id: one.spec.id,
			kind: one.spec.owner.kind,
			workspaceId: one.spec.workspaceId,
			pid: one.pid,
			cols: one.size.cols,
			rows: one.size.rows,
			activity: one.activity,
			command: one.front ?? one.spec.command?.file ?? "sh",
			written: one.activity,
			cwd: one.spec.root,
			tty: `/dev/pts/${String(one.pid)}`,
			title: one.screen.title,
			// A terminal started as the login shell, which is `sh` here.
			...(one.spec.owner.kind === "terminal" && one.spec.command === undefined
				? { shell: "sh" }
				: {}),
			...(one.spec.context === undefined ? {} : { context: one.spec.context }),
		}));
		const screens = new Map<string, PtyText>();
		for (const id of screensOf) {
			const one = this.ptys.get(id);
			if (one !== undefined) screens.set(id, one.screen);
		}
		return { ptys, screens };
	}

	/** No server of its own: its PTYs alone. */
	async processes(): Promise<PtyProcesses> {
		return { server: undefined, clients: [], ptys: (await this.list()).ptys };
	}

	async resize(id: string, size: PtySize): Promise<void> {
		this.one(id).size = size;
	}

	async input(id: string, input: PtyInput): Promise<void> {
		this.one(id);
		this.typed.push({ id, input });
	}

	async signal(id: string, signal: PtySignal): Promise<void> {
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
				command: one.spec.command?.file ?? "sh",
				cwd: one.spec.root,
			},
			alternate: false,
			history: 0,
		};
	}

	readonly read: {
		readonly id: string;
		readonly range: "screen" | "all" | { readonly lines: number };
		readonly styled: boolean;
	}[] = [];

	async text(
		id: string,
		range: "screen" | "all" | { readonly lines: number },
		styled = false,
	): Promise<PtyText> {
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
	front(id: string, command: string | undefined): void {
		const one = this.one(id);
		if (command === undefined) delete one.front;
		else one.front = command;
	}

	/** As when its program ends by itself. */
	end(id: string): void {
		this.ptys.delete(id);
	}

	private one(id: string): FakePty {
		const one = this.ptys.get(id);
		if (one === undefined) throw new Error(`no PTY ${id}`);
		return one;
	}
}
