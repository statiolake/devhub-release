import {
	LockedRefusal,
	single,
	split,
	type WorkspaceLayout,
} from "../../model/layoutTree.js";
import { describe, expect, it } from "vitest";
import { errorWire } from "../../model/wire.js";
import { PaneOwners, type OwnersFile } from "./owners.js";
import {
	ASK_TIMEOUT_MS,
	PaneService,
	keyStrokes,
	terminalFolder,
	type PaneCaller,
	type PaneQuestion,
} from "./paneService.js";
import {
	EndRefused,
	type EndLoss,
	type Variant,
	type Pane,
	type FreshWhat,
	type PaneLayout,
	type PaneProgram,
	type PaneContext,
	type PaneWhat,
} from "./ports.js";
import type { PtyServer } from "../pty/ptyServer.js";
import { type TerminalAccess } from "../../model/terminalModes.js";

const W = "w1";

/** A short name for each pane, as the acts write it down (`%1`). */
const NAMES = new Map<string, string>();

function pane(
	id: string,
	name: string,
	rect: { left: number; top: number; width: number; height: number },
	more: Partial<Omit<Pane, "program">> = {},
	program: Partial<PaneProgram> = {},
): Pane {
	NAMES.set(id, name);
	const command = program.command ?? "zsh";
	return {
		id,
		of: "terminal",
		page: id,
		label: `${command} · w`,
		rendering: { kind: "live" },
		tab: 1,
		tabActive: true,
		active: false,
		zoomed: false,
		...rect,
		...more,
		program: {
			command,
			argv: undefined,
			title: "",
			cwd: "/w",
			tty: `/dev/pts/${id}`,
			dead: false,
			exitStatus: undefined,
			exitSignal: undefined,
			shellInFront: command === "zsh",
			...program,
		},
	};
}

/** A new Agent of each profile, as the Agent kind's port offers them. */
const PROFILES: readonly Variant[] = ["Claude", "Codex"].map((label) => ({
	of: "agent",
	id: label.toLowerCase(),
	label: `新しいエージェント: ${label}`,
	english: `New Agent: ${label}`,
	what: {
		kind: "new",
		of: "agent",
		agent: { profile: label.toLowerCase() },
	},
}));

/**
 * Both ports, faked: the layout's panes in memory, and the PTY server
 * that runs them; every act written down, by the layout's name for the pane.
 */
class FakePanes implements PaneLayout {
	panes: Pane[] | undefined = [
		pane(
			"rperson01",
			"%1",
			{ left: 0, top: 0, width: 80, height: 40 },
			{ active: true },
		),
		pane("rperson02", "%2", { left: 81, top: 0, width: 79, height: 40 }),
	];
	acts: string[] = [];
	private next = 10;
	/** How many times the pages were read: a round trip each. */
	listed = 0;
	list() {
		this.listed += 1;
		return Promise.resolve(this.panes);
	}
	known() {
		return this.panes;
	}
	/** The panes as read just before a new page is made; absent: as known. */
	read: Pane[] | undefined;
	private fresh(options: { what: PaneWhat; fresh?: FreshWhat }): PaneWhat {
		return options.fresh?.(this.read ?? this.panes ?? []) ?? options.what;
	}
	/** The kinds a pane can be made of, and the things it can show again. */
	kinds: readonly Pane["of"][] = ["terminal"];
	things: { of: Pane["of"]; page: string; label: string }[] = [];
	makeable() {
		return this.kinds;
	}
	/** The variants of the kinds that have several; the rest, their plain new one. */
	several: Partial<Record<Pane["of"], readonly Variant[]>> = {};
	variants(): readonly Variant[] {
		return this.kinds.flatMap(
			(of): readonly Variant[] =>
				this.several[of] ?? [{ of, what: { kind: "new", of } }],
		);
	}
	/** What can be gone on with, or why it could not be read. */
	before: readonly Variant[] | Error | Promise<readonly Variant[]> = [];
	resumable(): Promise<readonly Variant[]> {
		if (this.before instanceof Promise) return this.before;
		return this.before instanceof Error
			? Promise.reject(this.before)
			: Promise.resolve(this.before);
	}
	showable() {
		return Promise.resolve(this.things);
	}
	/** What each kind says another like a pane is; a kind with none shows the same page. */
	sames: Partial<Record<Pane["of"], (pane: Pane, tab: boolean) => PaneWhat>> = {
		terminal: (pane) => ({
			kind: "new",
			of: "terminal",
			terminal: {
				command: [],
				keep: false,
				...(pane.program === undefined ? {} : { cwd: pane.program.cwd }),
			},
		}),
	};
	same(_workspaceId: string, pane: Pane, tab: boolean): PaneWhat {
		return (
			this.sames[pane.of]?.(pane, tab) ?? {
				kind: "existing",
				of: pane.of,
				page: pane.page,
			}
		);
	}
	/** Where each kind's pane lives; a terminal's is its own folder, or the container. */
	contexts: Partial<Record<Pane["of"], PaneContext>> = {};
	context(_workspaceId: string, pane: Pane): PaneContext {
		const said = this.contexts[pane.of];
		if (said !== undefined) return said;
		if (pane.program === undefined) return {};
		return pane.program.container === true
			? { container: true }
			: { cwd: pane.program.cwd };
	}
	/** The tree as the layout says it; none unless a test gives one. */
	tree: WorkspaceLayout | undefined;
	current() {
		return this.tree;
	}
	private add(what: PaneWhat, tab: number): string {
		const name = `%${String(this.next)}`;
		this.next += 1;
		const id = `rnew0000${String(this.next).slice(-1)}`;
		const rect = { left: 0, top: 41, width: 160, height: 10 };
		const made =
			what.of === "terminal"
				? pane(
						id,
						name,
						rect,
						{ tab },
						{
							command:
								what.kind === "new"
									? (what.terminal?.command[0] ?? "zsh")
									: "zsh",
						},
					)
				: (() => {
						const { program: _none, ...rest } = pane(id, name, rect, { tab });
						return {
							...rest,
							of: what.of,
							page: what.kind === "existing" ? what.page : id,
							label: what.of,
						};
					})();
		this.panes = [...(this.panes ?? []), made];
		return id;
	}
	private said(what: PaneWhat): string {
		if (what.kind === "existing") return `${what.of}:${what.page}`;
		return what.of === "terminal"
			? JSON.stringify(what.terminal)
			: `new ${what.of}${what.agent === undefined ? "" : ` ${JSON.stringify(what.agent)}`}`;
	}
	split(
		_w: string,
		of: string,
		direction: string,
		options: { what: PaneWhat; fresh?: FreshWhat },
	) {
		const what = this.fresh(options);
		this.acts.push(`split ${this.named(of)} ${direction} ${this.said(what)}`);
		return Promise.resolve(this.add(what, 1));
	}
	newTab(_w: string, options: { what: PaneWhat; fresh?: FreshWhat }) {
		const what = this.fresh(options);
		this.acts.push(`tab ${this.said(what)}`);
		return Promise.resolve(this.add(what, 2));
	}
	selectTab(_w: string, tab: number | string) {
		this.acts.push(`select-tab ${String(tab)}`);
		return Promise.resolve();
	}
	moveTab(_w: string, to: number | string) {
		this.acts.push(`move-tab ${String(to)}`);
		return Promise.resolve();
	}
	joinTab(_w: string, tab: number, side: string, of: string | undefined) {
		this.acts.push(`join-tab ${String(tab)} ${side} ${of ?? "-"}`);
		return Promise.resolve();
	}
	renameTab(_w: string, name: string) {
		this.acts.push(`rename-tab ${name}`);
		return Promise.resolve();
	}
	focus(_w: string, p: string) {
		this.acts.push(`focus ${this.named(p)}`);
		return Promise.resolve();
	}
	go(_w: string, d: string) {
		this.acts.push(`go ${d}`);
		return Promise.resolve();
	}
	move(_w: string, p: string, to: unknown) {
		this.acts.push(`move ${this.named(p)} ${JSON.stringify(to)}`);
		return Promise.resolve();
	}
	swap(_w: string, p: string, other: string) {
		this.acts.push(`swap ${this.named(p)} ${this.named(other)}`);
		return Promise.resolve();
	}
	rotate(_w: string, p: string, reverse: boolean) {
		this.acts.push(`rotate ${this.named(p)}${reverse ? " back" : ""}`);
		return Promise.resolve();
	}
	resize(_w: string, p: string, size: unknown) {
		this.acts.push(`resize ${this.named(p)} ${JSON.stringify(size)}`);
		return Promise.resolve();
	}
	equalize() {
		this.acts.push("equalize");
		return Promise.resolve();
	}
	broadcasting = false;
	broadcast(_w: string, tab: number | undefined, to: "on" | "off" | "toggle") {
		this.broadcasting = to === "toggle" ? !this.broadcasting : to === "on";
		this.acts.push(
			`broadcast ${tab === undefined ? "screen" : String(tab)} ${to}`,
		);
		return Promise.resolve(this.broadcasting);
	}
	zoom(_w: string, p: string) {
		this.acts.push(`zoom ${this.named(p)}`);
		return Promise.resolve();
	}
	fixed = false;
	fix(_w: string, p: string, to: "on" | "off" | "toggle") {
		this.fixed = to === "toggle" ? !this.fixed : to === "on";
		this.acts.push(`fix ${this.named(p)} ${to}`);
		return Promise.resolve(this.fixed);
	}
	screen = "$ ";
	private named(id: string): string {
		const pane = this.panes?.find((one) => one.id === id);
		if (pane === undefined) throw new Error(`no PTY ${id}`);
		return NAMES.get(id) ?? id;
	}
	/** Each pane's refusal to end, as its kind would say it. */
	refusals = new Map<string, EndLoss>();
	retarget(_w: string, p: string, page: string) {
		this.acts.push(`switch ${this.named(p)} ${page}`);
		return Promise.resolve();
	}
	detach(_w: string, p: string) {
		this.acts.push(`detach ${this.named(p)}`);
		return Promise.resolve();
	}
	push(): Promise<string> {
		return Promise.reject(new Error("FakePanes: push is not faked"));
	}
	holder(): Promise<string | undefined> {
		return Promise.resolve(undefined);
	}
	/** Each close's `top`, in order. */
	tops: boolean[] = [];
	close(_w: string, ids: readonly string[], force: boolean, top = false) {
		this.tops.push(top);
		const refused = force
			? []
			: ids.flatMap((id) => {
					const reason = this.refusals.get(id);
					return reason === undefined
						? []
						: [{ pane: id, label: this.named(id), reason }];
				});
		if (refused.length > 0) return Promise.reject(new EndRefused(refused));
		for (const id of ids)
			this.acts.push(`close ${this.named(id)}${force ? " --force" : ""}`);
		this.panes = this.panes?.filter((one) => !ids.includes(one.id));
		return Promise.resolve();
	}
	/** The PTY server: only what `pane` and `term` reach. */
	readonly pty = {
		available: true,
		input: (id, input) => {
			const p = this.named(id);
			if (input.kind === "keys")
				this.acts.push(
					`keys ${p} ${input.keys.map((key) => key.spelled).join(" ")}`,
				);
			else if (input.kind === "text" || input.kind === "paste")
				this.acts.push(
					`${input.kind === "text" ? "type" : "paste"} ${p} ${JSON.stringify(input.text)}`,
				);
			else throw new Error(`pane/term sent ${input.kind}`);
			return Promise.resolve();
		},
		kill: (id) => {
			const p = this.named(id);
			this.acts.push(`close ${p}`);
			this.panes = this.panes?.filter((one) => one.id !== id);
			return Promise.resolve();
		},
		text: (id) => {
			this.acts.push(`capture ${this.named(id)}`);
			return Promise.resolve({ screen: this.screen, title: "" });
		},
		signal: (id, signal) => {
			this.acts.push(`signal ${this.named(id)} ${signal}`);
			return Promise.resolve();
		},
	} satisfies Pick<
		PtyServer,
		"available" | "input" | "kill" | "text" | "signal"
	>;
}

/** A clock the test moves: the question's timeout fires when the test says. */
class Clock {
	t = 1_000;
	private timeouts: (() => void)[] = [];
	now = () => this.t;
	sleep = (ms: number) => {
		if (ms === ASK_TIMEOUT_MS)
			return new Promise<void>((resolve) => {
				this.timeouts.push(resolve);
			});
		this.t += ms;
		return Promise.resolve();
	};
	timeOut() {
		for (const fire of this.timeouts.splice(0)) fire();
	}
}

function setup(answer?: (question: PaneQuestion) => Promise<number>) {
	const panes = new FakePanes();
	const clock = new Clock();
	const questions: PaneQuestion[] = [];
	let closed = 0;
	let saved: OwnersFile | undefined;
	const shown: string[] = [];
	const anomalies: string[] = [];
	let access: TerminalAccess = "text";
	const service = new PaneService({
		layout: panes,
		ptys: () => Promise.resolve(panes.pty as unknown as PtyServer),
		owners: new PaneOwners({
			read: () => saved,
			write: (file) => {
				saved = file;
			},
		}),
		workspaces: () => [
			{ id: W, name: "alpha", root: "/w", machine: "local", scratch: false },
			{
				id: "w2",
				name: "beta",
				root: "/b",
				machine: "ssh:box",
				scratch: false,
			},
		],
		viewedWorkspace: () => W,
		agentName: (id) =>
			({ a1: "fix-login", a2: "write-docs" })[id] as string | undefined,
		touched: () => undefined,
		terminalAccess: () => access,
		anomaly: (message) => {
			anomalies.push(message);
		},
		showPage: async (workspaceId, page, focus) => {
			shown.push(`${workspaceId} ${page} ${String(focus)}`);
		},
		ask: (question) => {
			// The question as it stands: the rows that arrive later are its too.
			const standing = { ...question, rows: [...question.rows] };
			questions.push(standing);
			return {
				// The person answers what they see, the later rows drawn.
				answer:
					answer === undefined
						? new Promise<number>(() => undefined)
						: settle().then(() => answer(standing)),
				close: () => {
					closed += 1;
				},
				more: (rows) => {
					standing.rows.push(...rows);
				},
			};
		},
		clock,
	});
	return {
		panes,
		clock,
		questions,
		service,
		shown,
		anomalies,
		closed: () => closed,
		saved: () => saved,
		setAccess: (to: TerminalAccess) => {
			access = to;
		},
	};
}

const agent: PaneCaller = {
	actor: { kind: "agent", agentId: "a1" },
	workspaceId: W,
	machine: "local",
	cwd: "/w/sub",
};
const person: PaneCaller = { actor: { kind: "person" }, workspaceId: W };
const outside: PaneCaller = {
	actor: { kind: "external", label: "claude-desktop" },
};

/** Let queued promise callbacks run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("an Agent in the person's pane (#25)", () => {
	it("types text that is only text without asking", async () => {
		const { panes, service, questions } = setup();
		await service.runWords("term", ["type", "left", "make", "test"], agent);
		expect(panes.acts).toEqual(['type %1 "make test"']);
		expect(questions).toEqual([]);
	});

	it("presses keys that only edit or move without asking", async () => {
		const { panes, service, questions } = setup();
		await service.runWords(
			"term",
			["keys", "left", "<BS>", "<Left>", "x", "<Esc>"],
			agent,
		);
		expect(panes.acts).toEqual(["keys %1 <BS> <Left> x <Esc>"]);
		expect(questions).toEqual([]);
	});

	it("asks before Return, and does it when the person allows it once", async () => {
		const { panes, service, questions } = setup(() => Promise.resolve(0));
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions).toHaveLength(1);
		expect(questions[0]!.question).toContain("<CR>");
		// Nothing for another reader: the CLI's way in is `pane asks`.
		expect(`${questions[0]!.title}\n${questions[0]!.question}`).not.toMatch(
			/devhub|q1|rperson01/u,
		);
		expect((await service.runWords("pane", ["asks"], person)).message).toBe(
			"待っている質問はありません。",
		);
		// The window heads the question with its first line, one line that
		// gives way at its end: what is asked leads it, before where.
		const [heading] = questions[0]!.question.split("\n");
		expect(heading).toContain("<CR>");
		expect(heading).not.toContain("のペーン");
		expect(panes.acts).toEqual(["keys %1 <CR>"]);
		// Once is once: the next Return asks again.
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions).toHaveLength(2);
	});

	it("names the pane by what its tab calls it, in Japanese, and never by its id", async () => {
		const { service, questions } = setup(() => Promise.resolve(0));
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		const lines = questions[0]!.question.split("\n");
		expect(lines.join("\n")).toContain("「zsh · w」");
		expect(lines.join("\n")).toContain("あなたのもの");
		expect(`${questions[0]!.title}${lines.join("\n")}`).not.toMatch(
			/rperson01|the person/u,
		);
		// What goes in a new pane is asked of the pane by the same name.
		const asked = setup(() => Promise.resolve(0));
		await asked.service.runWords("pane", ["split", "down", "--choose"], person);
		const [heading] = asked.questions[0]!.question.split("\n");
		expect(heading).toContain("「zsh · w」の下");
		expect(heading).not.toContain("rperson01");
	});

	it("names the Agent as the Sidebar does, not by its id", async () => {
		const { service, questions } = setup(() => Promise.resolve(0));
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions[0]!.title).toContain("エージェント fix-login");
		expect(questions[0]!.question).toContain("エージェント fix-login");
		expect(`${questions[0]!.title}${questions[0]!.question}`).not.toContain(
			"a1",
		);
	});

	it("keeps an Agent DevHub does not have guarded, and says so once", async () => {
		const { service, questions, anomalies } = setup(() => Promise.resolve(2));
		const stray: PaneCaller = {
			...agent,
			actor: { kind: "agent", agentId: "a-gone" },
		};
		await expect(
			service.runWords("term", ["keys", "left", "<CR>"], stray),
		).rejects.toThrow(/マスターは許しませんでした/);
		expect(questions[0]!.title).toContain(
			"DevHub が知らないエージェント (a-gone)",
		);
		await service.runWords("pane", ["list"], stray);
		expect(anomalies).toHaveLength(1);
		expect(anomalies[0]).toMatch(
			/DevHub にないエージェント a-gone.*エージェントとして扱う/,
		);
		// A known Agent is nothing to say.
		await service.runWords("pane", ["list"], agent);
		expect(anomalies).toHaveLength(1);
	});

	it("refuses Return when the person denies it, and nothing is pressed", async () => {
		const { panes, service } = setup(() => Promise.resolve(2));
		await expect(
			service.runWords("term", ["keys", "left", "<CR>"], agent),
		).rejects.toThrow(/マスターは許しませんでした/);
		expect(panes.acts).toEqual([]);
	});

	it("refuses when nobody answers in time, and takes the question down", async () => {
		const { panes, service, clock, closed } = setup();
		const pressed = service.runWords("term", ["keys", "left", "<C-c>"], agent);
		await settle();
		clock.timeOut();
		await expect(pressed).rejects.toThrow(/マスターは許しませんでした/);
		expect(panes.acts).toEqual([]);
		expect(closed()).toBe(1);
		expect(service.pendingAsks()).toEqual([]);
	});

	it("refuses when the question is closed without an answer", async () => {
		const { service } = setup(() => Promise.resolve(-1));
		await expect(
			service.runWords("term", ["type", "left", "-"], {
				...agent,
				stdin: "rm -rf build\n",
			}),
		).resolves.toBeDefined();
		// Typed text loses the pipe's newline: no Return, nothing asked.
		await expect(
			service.runWords("term", ["paste", "left", "-"], {
				...agent,
				stdin: "a\nb",
			}),
		).rejects.toThrow(/マスターは許しませんでした/);
	});

	it("is answered from the CLI by the person, and the window's question goes", async () => {
		const { panes, service, questions, closed } = setup();
		const pressed = service.runWords("term", ["keys", "left", "<CR>"], agent);
		await settle();
		expect(questions).toHaveLength(1);
		const asks = await service.runWords("pane", ["asks"], person);
		expect(asks.data).toMatchObject({
			asks: [{ id: "q1", who: "エージェント fix-login", pane: "rperson01" }],
		});
		// Not by the Agent itself, nor by a program DevHub did not start.
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], agent),
		).rejects.toThrow(/マスターだけです/);
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], outside),
		).rejects.toThrow(/マスターだけです/);
		await service.runWords("pane", ["answer", "q1", "pane"], person);
		await pressed;
		expect(panes.acts).toEqual(["keys %1 <CR>"]);
		expect(closed()).toBe(1);
		// "This pane": the Agent may act there from now on, without asking.
		await service.runWords("term", ["signal", "left", "INT"], agent);
		expect(questions).toHaveLength(1);
		expect(panes.acts).toContain("signal %1 INT");
	});

	it("is not answered from the CLI when the question says so (a secret's fill)", async () => {
		const { service, questions } = setup();
		const asked = service.question({
			who: "エージェント fix-login",
			workspaceId: "w1",
			about: "ブラウザ",
			what: "fill a login",
			title: "ログイン情報の入力",
			question: "入力しますか",
			rows: [
				{ word: "1", label: "入力する", english: "Fill" },
				{ word: "deny", label: "入力しない", english: "Don't Fill" },
			],
			cliRefusal: "ウィンドウのボタンで答えてください。",
		});
		await settle();
		expect(questions).toHaveLength(1);
		const asks = await service.runWords("pane", ["asks"], person);
		expect(asks.message).toContain("ウィンドウのボタンで答えてください。");
		expect(asks.message).not.toContain("pane answer q1");
		await expect(
			service.runWords("pane", ["answer", "q1", "1"], person),
		).rejects.toThrow("ウィンドウのボタンで答えてください。");
		expect(service.pendingAsks()).toHaveLength(1);
		void asked;
	});

	it("asks one question at a time: the second waits for the first", async () => {
		let answerFirst!: (row: number) => void;
		const answers = [
			new Promise<number>((resolve) => {
				answerFirst = resolve;
			}),
			Promise.resolve(2),
		];
		const { service, questions } = setup(() => answers.shift()!);
		const first = service.runWords("term", ["keys", "left", "<CR>"], agent);
		const second = service.runWords("term", ["keys", "right", "<CR>"], {
			...agent,
			actor: { kind: "agent", agentId: "a2" },
		});
		await settle();
		expect(questions).toHaveLength(1);
		answerFirst(0);
		await first;
		await expect(second).rejects.toThrow(/マスターは許しませんでした/);
		expect(questions).toHaveLength(2);
	});

	it("reads the tree for a request that arranges panes, and the pages for one that reads or writes a page", async () => {
		const { service, panes } = setup();
		// A key that moves the keyboard, zooms, or turns a tab is answered
		// without a round trip to the pages' backends.
		for (const words of [
			["go", "right"],
			["focus", "next"],
			["zoom", "focused"],
			["tab", "next"],
			["equalize"],
		])
			await service.runWords("pane", words, person);
		expect(panes.acts).toHaveLength(5);
		expect(panes.listed).toBe(0);
		// What runs in a pane is read before it is typed into.
		await service.runWords("term", ["type", "focused", "ls"], person);
		expect(panes.listed).toBe(1);
	});

	it("starts a new terminal in the folder its pane of origin is in when it is made, not where the tree last knew it", async () => {
		const { service, panes } = setup();
		// The shell has changed folder since the last reading.
		panes.read = panes.panes!.map((one) =>
			one.active
				? { ...one, program: { ...one.program!, cwd: "/w/now" } }
				: one,
		);
		await service.runWords("pane", ["split", "right", "--same"], person);
		await service.runWords("pane", ["split", "down"], person);
		await service.runWords("pane", ["tab", "new", "--same"], person);
		// `--cwd` is what was asked for, whatever is read.
		await service.runWords("pane", ["split", "up", "--cwd", "/tmp"], person);
		expect(panes.acts.map((act) => /"cwd":"([^"]*)"/u.exec(act)?.[1])).toEqual([
			"/w/now",
			"/w/now",
			"/w/now",
			"/tmp",
		]);
	});

	it("asks before a signal, a close, a move, a resize and a zoom", async () => {
		const { service, questions, panes } = setup(() => Promise.resolve(2));
		for (const words of [
			["signal", "left", "INT"],
			["close", "left"],
			["move", "left", "new-tab"],
			["swap", "left", "--with", "right"],
			["rotate", "left"],
			["resize", "left", "--width", "+4"],
			["zoom", "left"],
			["equalize"],
			["fix", "toggle", "left"],
		]) {
			const name = words[0] === "signal" ? "term" : "pane";
			await expect(
				service.runWords(name, words, agent),
				words.join(" "),
			).rejects.toThrow(/マスターは許しませんでした/);
		}
		expect(questions).toHaveLength(9);
		expect(panes.acts).toEqual([]);
	});

	it("guards a program DevHub did not start the same way", async () => {
		const { service, questions } = setup(() => Promise.resolve(2));
		await expect(
			service.runWords(
				"term",
				["keys", "left", "<CR>", "--workspace", "alpha"],
				outside,
			),
		).rejects.toThrow(/マスターは許しませんでした/);
		expect(questions[0]!.title).toContain("claude-desktop");
	});
});

describe("an Agent's own panes", () => {
	it("are its to arrange and close, and the person's still the person's", async () => {
		const { service, panes, questions, saved } = setup(() =>
			Promise.resolve(2),
		);
		const made = await service.runWords("pane", ["split", "down"], agent);
		const id = (made.data as { pane: string }).pane;
		expect(saved()?.panes[id]).toEqual({ workspaceId: W, owner: "agent:a1" });
		await service.runWords("term", ["keys", id, "<BS>", "x"], agent);
		await service.runWords("term", ["type", id, "make", "test"], agent);
		await service.runWords("term", ["signal", id, "INT"], agent);
		await service.runWords("pane", ["resize", id, "--width", "+4"], agent);
		await service.runWords("pane", ["close", id], agent);
		expect(questions).toEqual([]);
		expect(panes.acts.at(-1)).toMatch(/^close %/);
		// Another Agent asks there as in the person's.
		const other = await service.runWords("pane", ["tab", "new"], agent);
		await expect(
			service.runWords(
				"term",
				["keys", (other.data as { pane: string }).pane, "<CR>"],
				{
					...agent,
					actor: { kind: "agent", agentId: "a2" },
				},
			),
		).rejects.toThrow(/マスターは許しませんでした/);
	});

	it("are listed as the caller's, and the person's as theirs", async () => {
		const { service } = setup();
		await service.runWords("pane", ["split", "down"], agent);
		const listed = await service.runWords("pane", ["list"], agent);
		const rows = (
			listed.data as {
				panes: { where: string; owner: string; yours: boolean }[];
			}
		).panes;
		expect(rows.map((row) => [row.where, row.owner, row.yours])).toEqual([
			["top-left", "person", false],
			["top-right", "person", false],
			["bottom", "agent:a1", true],
		]);
		expect(listed.message).not.toMatch(/tmux|%[0-9]/u);
	});

	it("can be the person's to share: pane share, the person's alone", async () => {
		const { service, questions } = setup();
		await expect(
			service.runWords("pane", ["share", "left", "--with", "a1"], agent),
		).rejects.toThrow(/マスターだけです/);
		await expect(
			service.runWords("pane", ["share", "left", "--with", "zz"], person),
		).rejects.toThrow(/エージェント zz はいません/);
		await service.runWords("pane", ["share", "left", "--with", "a1"], person);
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions).toEqual([]);
	});
});

describe("the person", () => {
	it("does anything without being asked", async () => {
		const { service, questions, panes } = setup();
		await service.runWords("term", ["keys", "left", "<CR>"], person);
		await service.runWords("pane", ["close", "right"], person);
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual(["keys %1 <CR>", "close %2"]);
	});

	it("names panes from the focused one: next, prev, first, last and back", async () => {
		const { service, panes } = setup();
		panes.panes = panes.panes!.map((one) =>
			one.id === "rperson02" ? { ...one, previous: true as const } : one,
		);
		for (const which of ["next", "prev", "first", "last", "back"])
			await service.runWords("pane", ["focus", which], person);
		expect(panes.acts).toEqual([
			"focus %2",
			"focus %2",
			"focus %1",
			"focus %2",
			"focus %2",
		]);
		panes.panes = panes.panes.map(({ previous: _p, ...one }) => one);
		await expect(
			service.runWords("pane", ["focus", "back"], person),
		).rejects.toThrow(/このタブでほかにキーボードを持ったペーンがありません/);
	});

	it("swaps two panes and rotates a split; a swap with no partner says to name one", async () => {
		const { service, panes } = setup();
		await service.runWords("pane", ["swap", "left", "--with", "right"], person);
		await service.runWords("pane", ["rotate", "--reverse"], person);
		expect(panes.acts).toEqual(["swap %1 %2", "rotate %1 back"]);
		await expect(
			service.runWords("pane", ["swap", "left"], person),
		).rejects.toThrow(/入れ替える相手を --with で指定してください/);
	});

	it("is told what was asked for, not that a change was made: that is on screen", async () => {
		const { service } = setup();
		const said = async (name: "pane" | "term", words: string[]) =>
			(await service.runWords(name, words, person)).output;
		// A change: the person sees it; only a caller who cannot is told.
		expect(await said("pane", ["tab", "next"])).toBe(false);
		expect(await said("pane", ["focus", "right"])).toBe(false);
		expect(await said("pane", ["show", "terminal"])).toBe(false);
		expect(await said("pane", ["resize", "left", "--width", "50%"])).toBe(
			false,
		);
		expect(await said("term", ["keys", "left", "<CR>"])).toBe(false);
		// What was asked for is the answer.
		expect(await said("pane", ["list"])).toBe(true);
		expect(await said("pane", ["asks"])).toBe(true);
		expect(await said("pane", ["--help"])).toBe(true);
		expect(await said("term", ["capture", "left"])).toBe(true);
	});

	it("acts on the Workspace in view when the line names none", async () => {
		const { service, shown } = setup();
		await service.runWords("pane", ["show", "terminal", "--focus"], {
			actor: { kind: "person" },
		});
		expect(shown).toEqual([`${W} terminal true`]);
	});
});

describe("what is refused, saying why", () => {
	it("a kind that makes nothing new on demand, pointing at --choose", async () => {
		const { service, panes } = setup();
		for (const kind of ["page", "group", "board"])
			await expect(
				service.runWords("pane", ["split", "right", "--kind", kind], person),
			).rejects.toThrow(/は頼んで作るものではありません。--choose なら/);
		expect(panes.acts).toEqual([]);
		// One that does is made.
		panes.kinds = ["terminal", "agent"];
		await service.runWords(
			"pane",
			["split", "right", "--kind", "agent"],
			person,
		);
		expect(panes.acts).toEqual(["split %1 right new agent"]);
	});

	it("lists no panes in an empty Workspace, an answer and not a failure", async () => {
		const { service, panes } = setup();
		panes.panes = undefined;
		const answer = await service.runWords("pane", ["list"], agent);
		expect(answer.message).toMatch(
			/ペーンなし \(pane tab new でターミナルを始められます\)/u,
		);
		expect((answer.data as { panes: unknown[] }).panes).toEqual([]);
	});

	it("refuses to act on a pane in a Workspace with none, naming what starts one", async () => {
		const { service, panes } = setup();
		panes.panes = undefined;
		await expect(
			service.runWords("pane", ["split", "right"], agent),
		).rejects.toThrow(
			/には何も並んでいません。pane tab new でターミナルを始めてください/,
		);
	});

	it("a new pane is a terminal, in the folder of the pane it is made from", async () => {
		const { service, panes } = setup();
		panes.panes = panes.panes!.map((one) =>
			one.id === "rperson01"
				? { ...one, program: { ...one.program!, cwd: "/w/api" } }
				: one,
		);
		await service.runWords("pane", ["split", "right"], person);
		await service.runWords("pane", ["tab", "new"], person);
		// The asking command's own folder wins; --cwd over both.
		await service.runWords("pane", ["split", "down"], {
			...person,
			cwd: "/w/docs",
		});
		await service.runWords("pane", ["split", "up", "--cwd", "/tmp"], person);
		expect(panes.acts.map((act) => /"cwd":"([^"]*)"/u.exec(act)?.[1])).toEqual([
			"/w/api",
			"/w/api",
			"/w/docs",
			"/tmp",
		]);
	});

	it("--choose asks what goes there, in the picker: a new one of each kind that makes one, then the Workspace's things a pane may show again", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		panes.kinds = ["terminal", "agent"];
		panes.things = [{ of: "browser", page: "tab7", label: "docs" }];
		await service.runWords("pane", ["split", "left", "--choose"], person);
		expect(questions[0]).toMatchObject({
			rows: [
				{ label: "新しいターミナル", english: "New Terminal" },
				{ label: "新しいエージェント", english: "New Agent" },
				{ label: "ブラウザ: docs", english: "Browser: docs" },
			],
		});
		expect(panes.acts).toEqual(["split %1 left browser:tab7"]);
	});

	it("--choose offers what can be gone on with after the new rows: an Agent's earlier session, resumed in the new pane", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(1));
		panes.kinds = ["terminal"];
		const session = {
			place: { kind: "local" as const, path: "/w/api" },
			profileId: "claude",
			cli: "Claude",
			session: "s-1",
		};
		panes.before = [
			{
				of: "agent",
				id: "resume:claude:s-1",
				label: "エージェントを再開: Fix it",
				english: "Resume Agent: Fix it",
				detail: "Claude · main",
				session,
				what: {
					kind: "new",
					of: "agent",
					agent: { profile: "claude", resume: "s-1" },
				},
			},
		];
		await service.runWords("pane", ["tab", "new", "--choose"], person);
		expect(questions[0]?.rows).toEqual([
			{ label: "新しいターミナル", english: "New Terminal" },
			{
				label: "エージェントを再開: Fix it",
				english: "Resume Agent: Fix it",
				detail: "Claude · main",
				session,
			},
		]);
		expect(panes.acts).toEqual([
			expect.stringContaining('new agent {"profile":"claude","resume":"s-1"}'),
		]);
	});

	it("--choose is put up before the earlier sessions are read: their rows arrive under the ones at hand", async () => {
		const { service, panes, questions } = setup();
		panes.kinds = ["terminal"];
		let read!: (before: readonly Variant[]) => void;
		panes.before = new Promise<readonly Variant[]>((resolve) => {
			read = resolve;
		});
		const opening = service.runWords(
			"pane",
			["tab", "new", "--choose"],
			person,
		);
		await settle();
		expect(questions[0]?.rows).toEqual([
			{ label: "新しいターミナル", english: "New Terminal" },
		]);
		// The sessions' column is declared with the question, before they come.
		expect(questions[0]?.sessionPreview).toBe(true);
		read([
			{
				of: "agent",
				id: "resume:claude:s-1",
				label: "エージェントを再開: Fix it",
				english: "Resume Agent: Fix it",
				what: {
					kind: "new",
					of: "agent",
					agent: { profile: "claude", resume: "s-1" },
				},
			},
		]);
		await settle();
		expect(questions[0]?.rows.map((one) => one.label)).toEqual([
			"新しいターミナル",
			"エージェントを再開: Fix it",
		]);
		// And its word answers it, as a row that was there from the start.
		await service.runWords(
			"pane",
			["answer", "q1", "new:agent:resume:claude:s-1"],
			person,
		);
		await opening;
		expect(panes.acts).toEqual([
			expect.stringContaining('new agent {"profile":"claude","resume":"s-1"}'),
		]);
	});

	it("--choose says that the earlier sessions could not be read, in a row that cannot be chosen", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(0));
		panes.kinds = ["terminal"];
		panes.before = new Error("the machine did not answer");
		await service.runWords("pane", ["tab", "new", "--choose"], person);
		expect(questions[0]?.rows).toEqual([
			{ label: "新しいターミナル", english: "New Terminal" },
			{
				label: "以前のセッション",
				english: "Earlier Sessions",
				unavailable: "読み取れませんでした: the machine did not answer",
			},
		]);
	});

	it("--choose is answered from the CLI with one of its words, and nothing else", async () => {
		const { service, panes, closed } = setup();
		const opening = service.runWords(
			"pane",
			["tab", "new", "--choose"],
			person,
		);
		await settle();
		const asks = await service.runWords("pane", ["asks"], person);
		expect(asks.message).toContain("pane answer q1 new:terminal");
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], person),
		).rejects.toThrow(
			/once は q1 の答えではありません。答えは new:terminal です/,
		);
		await service.runWords("pane", ["answer", "q1", "new:terminal"], person);
		await opening;
		expect(panes.acts).toEqual([expect.stringMatching(/^tab /)]);
		expect(closed()).toBe(1);
	});

	it("a new Agent is a row per profile in the one picker, made at once when chosen; no second question", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		panes.kinds = ["terminal", "agent"];
		panes.several = { agent: PROFILES };
		await service.runWords("pane", ["split", "left", "--choose"], person);
		expect(questions.map((one) => one.rows)).toEqual([
			[
				{ label: "新しいターミナル", english: "New Terminal" },
				{ label: "新しいエージェント: Claude", english: "New Agent: Claude" },
				{ label: "新しいエージェント: Codex", english: "New Agent: Codex" },
			],
		]);
		expect(panes.acts).toEqual(['split %1 left new agent {"profile":"codex"}']);
		// --kind agent asks nothing: what it starts from is on the line
		// (--profile), as the row carries it.
		await service.runWords(
			"pane",
			["split", "right", "--kind", "agent"],
			person,
		);
		expect(questions).toHaveLength(1);
		expect(panes.acts[1]).toBe("split %1 right new agent");
	});

	it("a new Agent's start given on the line, as agent new's flags, asks nothing", async () => {
		const { service, panes, questions } = setup();
		panes.kinds = ["terminal", "agent"];
		panes.several = { agent: PROFILES };
		await service.runWords(
			"pane",
			["tab", "new", "--kind", "agent", "--profile", "claude", "--name", "fix"],
			person,
		);
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual([
			'tab new agent {"profile":"claude","name":"fix"}',
		]);
	});

	it("--same opens another like the focused pane, as its kind says: a terminal in the same folder, a shared page shown again", async () => {
		const { service, panes, questions } = setup();
		await service.runWords("pane", ["split", "right", "--same"], person);
		await service.runWords("pane", ["tab", "new", "--same"], person);
		// A kind with nothing of its own to make shows the same page.
		panes.panes = panes.panes!.map((one) =>
			one.id === "rperson01"
				? (() => {
						const { program: _none, ...rest } = one;
						return {
							...rest,
							of: "page" as const,
							page: "review",
							label: "Review",
						};
					})()
				: one,
		);
		await service.runWords("pane", ["split", "down", "--same"], person);
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual([
			'split %1 right {"command":[],"keep":false,"cwd":"/w"}',
			'tab {"command":[],"keep":false,"cwd":"/w"}',
			"split %1 down page:review",
		]);
	});

	it("a new terminal starts in the context of the pane it is opened from: its folder, its container, an Editor window's file's", async () => {
		const { service, panes } = setup();
		// From a terminal on the machine: its folder.
		await service.runWords("pane", ["split", "down"], person);
		// From a window on a container file: the container, at the file's folder.
		panes.contexts = { terminal: { container: true, cwd: "/workspace/src" } };
		await service.runWords("pane", ["split", "down"], person);
		await service.runWords("pane", ["tab", "new"], person);
		// --cwd names a folder of the machine's: the machine's shell there.
		await service.runWords("pane", ["split", "down", "--cwd", "/tmp"], person);
		// A pane with no pane of its own: the Workspace's default.
		panes.contexts = { terminal: {} };
		await service.runWords("pane", ["split", "down"], person);
		expect(panes.acts).toEqual([
			'split %1 down {"command":[],"keep":false,"cwd":"/w"}',
			'split %1 down {"command":[],"keep":false,"cwd":"/workspace/src","container":true}',
			'tab {"command":[],"keep":false,"cwd":"/workspace/src","container":true}',
			'split %1 down {"command":[],"keep":false,"cwd":"/tmp"}',
			'split %1 down {"command":[],"keep":false}',
		]);
	});

	it("--same, --choose and --kind are one choice: two of them are refused", async () => {
		const { service, panes } = setup();
		await expect(
			service.runWords(
				"pane",
				["split", "right", "--same", "--choose"],
				person,
			),
		).rejects.toThrow(/--same/);
		await expect(
			service.runWords(
				"pane",
				["tab", "new", "--same", "--kind", "terminal"],
				person,
			),
		).rejects.toThrow(/--same/);
		expect(panes.acts).toEqual([]);
	});

	it("focus --choose asks which pane, every tab's, and gives it the keyboard; answered from the CLI too", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(1));
		await service.runWords("pane", ["focus", "--choose"], person);
		expect(questions[0]!.rows).toHaveLength(2);
		expect(questions[0]!.rows[0]!.label).toMatch(/^タブ 1: /);
		expect(questions[0]!.rows[0]!.english).toMatch(/^Tab 1: /);
		expect(panes.acts).toEqual(["focus %2"]);
		const closed = setup(() => Promise.resolve(-1));
		await expect(
			closed.service.runWords("pane", ["focus", "--choose"], person),
		).resolves.toMatchObject({ declined: true, output: false });
		expect(closed.panes.acts).toEqual([]);
	});

	it("move --choose asks which tab the pane goes to, the other tabs and a new one", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(0));
		panes.panes = [
			...panes.panes!,
			pane(
				"rperson03",
				"%3",
				{ left: 0, top: 0, width: 160, height: 40 },
				{ tab: 2 },
			),
		];
		await service.runWords("pane", ["move", "focused", "--choose"], person);
		expect(questions[0]!.rows).toEqual([
			{ label: expect.stringMatching(/^タブ 2: /), english: "Tab 2" },
			{ label: "新しいタブ", english: "New Tab" },
		]);
		expect(panes.acts).toEqual(['move %1 {"tab":2}']);
		// The last row: a tab of its own.
		const alone = setup(() => Promise.resolve(0));
		await alone.service.runWords(
			"pane",
			["move", "focused", "--choose"],
			person,
		);
		expect(alone.questions[0]!.rows).toEqual([
			{ label: "新しいタブ", english: "New Tab" },
		]);
		expect(alone.panes.acts).toEqual(['move %1 "new-tab"']);
	});

	it("tab move takes a position or next and prev", async () => {
		const { service, panes } = setup();
		await service.runWords("pane", ["tab", "move", "next"], person);
		await service.runWords("pane", ["tab", "move", "prev"], person);
		await service.runWords("pane", ["tab", "move", "2"], person);
		expect(panes.acts).toEqual([
			"move-tab next",
			"move-tab prev",
			"move-tab 2",
		]);
		await expect(
			service.runWords("pane", ["tab", "move", "sideways"], person),
		).rejects.toThrow();
	});

	// Every line that puts a question of the person's own to them: the
	// sheet dismissed (Escape, a click outside) is their answer, never a
	// failure of the command. A new asking line belongs in this list.
	it.each([
		[["split", "right", "--choose"]],
		[["split", "down", "--choose"]],
		[["tab", "new", "--choose"]],
		[["focus", "--choose"]],
		[["move", "focused", "--choose"]],
	])(
		"%j dismissed does nothing, and is declined, not failed",
		async (words) => {
			const { service, panes, questions } = setup(() => Promise.resolve(-1));
			const answer = await service.runWords("pane", words, person);
			expect(questions).toHaveLength(1);
			expect(answer).toMatchObject({ declined: true, output: false });
			expect(panes.acts).toEqual([]);
		},
	);

	it("a question nobody could answer is still a failure", async () => {
		const { service, clock } = setup();
		const asked = service.runWords("pane", ["focus", "--choose"], person);
		const failed = expect(asked).rejects.toThrow(/ペーンが選ばれませんでした/);
		await settle();
		clock.timeOut();
		await failed;
	});

	it("names the tab on screen", async () => {
		const { service, panes } = setup();
		await service.runWords("pane", ["tab", "rename", "build", "logs"], person);
		expect(panes.acts).toEqual(["rename-tab build logs"]);
	});

	it("tab new with no terminal (none yet, or its panes lost) starts the first", async () => {
		const { service, panes } = setup();
		panes.panes = undefined;
		await service.runWords("pane", ["tab", "new"], person);
		expect(panes.acts).toEqual([expect.stringMatching(/^tab /)]);
	});

	it("self, from an Agent's own pane, which is not the terminal's", async () => {
		const { service } = setup();
		await expect(
			service.runWords("term", ["capture", "self"], {
				...agent,
				selfTty: "/dev/pts/ragent077",
			}),
		).rejects.toThrow(
			/エージェント自身のペーンはこのワークスペースのペーンではありません/,
		);
		const read = await service.runWords("term", ["capture", "self"], {
			...person,
			selfTty: "/dev/pts/rperson02",
		});
		expect(read.data).toMatchObject({ pane: "rperson02" });
	});

	it("self is the pane whose terminal the asking devhub has, on the Workspace's machine only", async () => {
		const { service } = setup();
		await expect(
			service.runWords("term", ["capture", "self"], {
				...person,
				machine: "ssh:elsewhere",
				selfTty: "/dev/pts/rperson02",
			}),
		).rejects.toThrow(
			/この devhub はこのワークスペースのペーンで動いていません。/,
		);
		await expect(
			service.runWords("term", ["capture", "self"], person),
		).rejects.toThrow(
			/この devhub はこのワークスペースのペーンで動いていません。/,
		);
	});

	it("a pane two panes fit, listing them", async () => {
		const { service, panes } = setup();
		panes.panes = [
			pane("ra0000001", "%1", { left: 0, top: 0, width: 50, height: 40 }),
			pane("ra0000002", "%2", { left: 51, top: 0, width: 50, height: 40 }),
			pane("ra0000003", "%3", { left: 102, top: 0, width: 50, height: 40 }),
			pane("ra0000004", "%4", { left: 0, top: 41, width: 152, height: 10 }),
		];
		await expect(
			service.runWords("term", ["capture", "right"], person),
		).rejects.toThrow(
			/そこの right にペーンはありません: .*ra0000003 top-right/,
		);
	});

	it("an outside caller with no --workspace", async () => {
		const { service } = setup();
		await expect(service.runWords("pane", ["list"], outside)).rejects.toThrow(
			/--workspace/,
		);
	});

	it("typing into a pane whose program has ended", async () => {
		const { service, panes } = setup();
		panes.panes = [
			pane(
				"rdead0001",
				"%1",
				{ left: 0, top: 0, width: 80, height: 40 },
				{},
				{
					dead: true,
					exitStatus: 2,
				},
			),
		];
		await expect(
			service.runWords("term", ["type", "whole", "x"], person),
		).rejects.toThrow(/のプログラムは終わっていて \(終了 2\)/);
	});

	it("term on a pane that is no program in a terminal", async () => {
		const { service, panes } = setup();
		panes.kinds = ["terminal", "browser"];
		const opened = await service.runWords(
			"pane",
			["split", "right", "--kind", "browser"],
			person,
		);
		const id = (opened.data as { pane: string }).pane;
		await expect(
			service.runWords("term", ["type", id, "x"], person),
		).rejects.toThrow(
			/は ブラウザ \(browser\) で、ターミナルのプログラムではありません/,
		);
	});

	it("a Cmd key, which a terminal has not", () => {
		expect(() => keyStrokes(["<D-c>"])).toThrow(/Cmd キーはありません/);
	});
});

describe("where a new terminal starts", () => {
	const alpha = {
		id: W,
		name: "alpha",
		root: "/w",
		machine: "local",
		scratch: false,
	};
	it("is --cwd, read against the asking command's folder when relative", () => {
		expect(terminalFolder("/srv", agent, alpha)).toBe("/srv");
		expect(terminalFolder("../x", agent, alpha)).toBe("/w/x");
		expect(terminalFolder(undefined, agent, alpha)).toBe("/w/sub");
	});
	it("is not a folder of another machine", () => {
		const beta = { ...alpha, machine: "ssh:box" };
		expect(terminalFolder(undefined, agent, beta)).toBeUndefined();
		expect(() => terminalFolder("x", agent, beta)).toThrow(
			/絶対パスで渡してください/u,
		);
	});
	it("is what split, tab new and run are given", async () => {
		const { service, panes } = setup();
		await service.runWords("pane", ["split", "right", "--cwd", "lib"], agent);
		expect(panes.acts[0]).toContain('"cwd":"/w/sub/lib"');
	});
});

describe("running something in a terminal needs the person's word, an Agent's own pane included (#272)", () => {
	const ownPane = async (service: PaneService) =>
		(
			(await service.runWords("pane", ["split", "down"], agent)).data as {
				pane: string;
			}
		).pane;

	it("term run asks before the tab is made, and makes nothing on no", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		await expect(
			service.runWords("term", ["run", "--", "rm", "-rf", "build"], agent),
		).rejects.toThrow(/マスターは許しませんでした.*rm -rf build/u);
		expect(panes.acts).toEqual([]);
		expect(questions).toHaveLength(1);
		const [heading, where] = questions[0]!.question.split("\n");
		expect(heading).toBe(
			"エージェント fix-login: コマンドを実行する: rm -rf build",
		);
		expect(where).toBe("alpha の新しいタブ (/w/sub)");
		expect(questions[0]!.rows.map((row) => row.label)).toEqual([
			"許可 (今回だけ)",
			"許可 (このペーンはこの相手に任せる)",
			"拒否",
		]);
	});

	it("term run --detach is asked for too; nobody answering is no", async () => {
		const { service, panes, clock } = setup();
		const ran = service.runWords(
			"term",
			["run", "--detach", "--", "npm", "run", "dev"],
			agent,
		);
		await settle();
		clock.timeOut();
		await expect(ran).rejects.toThrow(/マスターは許しませんでした/u);
		expect(panes.acts).toEqual([]);
	});

	it("term run goes on once allowed, and the answer is the person's alone (pane answer)", async () => {
		const { service, panes } = setup();
		const ran = service.runWords(
			"term",
			["run", "--detach", "--", "make", "check"],
			agent,
		);
		await settle();
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], agent),
		).rejects.toThrow(/マスターだけです/u);
		await service.runWords("pane", ["answer", "q1", "once"], person);
		await ran;
		expect(panes.acts).toEqual([
			'tab {"command":["make","check"],"cwd":"/w/sub","keep":true}',
		]);
	});

	it("a split or a new tab with a command asks as term run does; one with only a shell does not", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		for (const words of [
			["split", "right", "--", "npm", "test"],
			["tab", "new", "--", "npm", "test"],
		])
			await expect(
				service.runWords("pane", words, agent),
				words.join(" "),
			).rejects.toThrow(/マスターは許しませんでした/u);
		expect(questions).toHaveLength(2);
		expect(panes.acts).toEqual([]);
		await service.runWords("pane", ["split", "right"], agent);
		await service.runWords("pane", ["tab", "new"], agent);
		expect(questions).toHaveLength(2);
		expect(panes.acts).toHaveLength(2);
	});

	it("the person's own command is not asked about", async () => {
		const { service, panes, questions } = setup();
		await service.runWords(
			"pane",
			["split", "right", "--", "npm", "test"],
			person,
		);
		expect(questions).toEqual([]);
		expect(panes.acts).toHaveLength(1);
	});

	it("Return, a control key or a pasted newline in its own pane asks; nothing is sent on no", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		const id = await ownPane(service);
		const before = panes.acts.length;
		await expect(
			service.runWords("term", ["keys", id, "<CR>"], agent),
		).rejects.toThrow(/マスターは許しませんでした/u);
		await expect(
			service.runWords("term", ["keys", id, "<C-c>"], agent),
		).rejects.toThrow(/マスターは許しませんでした/u);
		await expect(
			service.runWords("term", ["paste", id, "-"], {
				...agent,
				stdin: "rm -rf build\n",
			}),
		).rejects.toThrow(/マスターは許しませんでした/u);
		expect(questions).toHaveLength(3);
		expect(questions[0]!.question.split("\n")[1]).toContain(
			"エージェント fix-loginのもの",
		);
		expect(panes.acts).toHaveLength(before);
	});

	it('"this pane" lets the Agent run things in the pane it allowed, and only there', async () => {
		const { service, panes, questions, saved } = setup(() =>
			Promise.resolve(1),
		);
		const made = await service.runWords(
			"pane",
			["split", "down", "--", "npm", "test"],
			agent,
		);
		const id = (made.data as { pane: string }).pane;
		expect(questions).toHaveLength(1);
		expect(saved()?.panes[id]).toEqual({
			workspaceId: W,
			owner: "agent:a1",
			granted: ["agent:a1"],
		});
		await service.runWords("term", ["keys", id, "<CR>"], agent);
		expect(questions).toHaveLength(1);
		expect(panes.acts.at(-1)).toMatch(/^keys %[0-9]+ <CR>$/u);
		// Another of its panes is asked about again.
		const other = await ownPane(service);
		await service.runWords("term", ["keys", other, "<CR>"], agent);
		expect(questions).toHaveLength(2);
	});

	it("a pane the person shared lets the Agent press Return there without asking", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		await service.runWords("pane", ["share", "left", "--with", "a1"], person);
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual(["keys %1 <CR>"]);
	});
});

describe("the Workspace's terminal access decides what anyone but the person writes to its terminals", () => {
	const ownPane = async (service: PaneService) =>
		(
			(await service.runWords("pane", ["split", "down"], agent)).data as {
				pane: string;
			}
		).pane;

	it("Text only is the #272 gate: text goes, running asks", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		const id = await ownPane(service);
		await service.runWords("term", ["type", id, "npm", "test"], agent);
		expect(questions).toEqual([]);
		await expect(
			service.runWords("term", ["keys", id, "<CR>"], agent),
		).rejects.toThrow(/マスターは許しませんでした/u);
		expect(questions).toHaveLength(1);
		expect(panes.acts.at(-1)).toMatch(/^type /u);
	});

	it("Off refuses every write at once, text and harmless keys included, and asks nobody", async () => {
		const { service, panes, questions, setAccess } = setup(() =>
			Promise.resolve(0),
		);
		const id = await ownPane(service);
		const before = panes.acts.length;
		setAccess("off");
		for (const words of [
			["type", id, "ls"],
			["keys", id, "<Left>"],
			["keys", id, "<CR>"],
			["run", "--detach", "--", "make"],
		])
			await expect(
				service.runWords("term", words, agent),
				words.join(" "),
			).rejects.toThrow(/ターミナルへのアクセス Off/u);
		await expect(
			service.runWords("pane", ["split", "down", "--", "make"], agent),
		).rejects.toThrow(/ターミナルへのアクセス Off/u);
		expect(questions).toEqual([]);
		expect(panes.acts).toHaveLength(before);
	});

	it("Off beats a pane the person left to the Agent", async () => {
		const { service, setAccess } = setup(() => Promise.resolve(1));
		const made = await service.runWords(
			"pane",
			["split", "down", "--", "npm", "test"],
			agent,
		);
		const id = (made.data as { pane: string }).pane;
		setAccess("off");
		await expect(
			service.runWords("term", ["keys", id, "<CR>"], agent),
		).rejects.toThrow(/ターミナルへのアクセス Off/u);
	});

	it("an allow answered after the switch to Off runs nothing", async () => {
		const { service, panes, setAccess } = setup();
		const id = await ownPane(service);
		const before = panes.acts.length;
		const pressed = service.runWords("term", ["keys", id, "<CR>"], agent);
		await settle();
		setAccess("off");
		await service.runWords("pane", ["answer", "q1", "once"], person);
		await expect(pressed).rejects.toThrow(/ターミナルへのアクセス Off/u);
		expect(panes.acts).toHaveLength(before);
	});

	it("Full access runs without asking, a new terminal's command included", async () => {
		const { service, panes, questions, setAccess } = setup();
		setAccess("full");
		const id = await ownPane(service);
		await service.runWords("term", ["keys", id, "<CR>"], agent);
		await service.runWords(
			"term",
			["run", "--detach", "--", "make", "check"],
			agent,
		);
		expect(questions).toEqual([]);
		expect(panes.acts.some((act) => act.startsWith("keys "))).toBe(true);
	});

	it("the person is never held to it", async () => {
		const { service, questions, setAccess } = setup();
		setAccess("off");
		const id = (
			(await service.runWords("pane", ["split", "down"], person)).data as {
				pane: string;
			}
		).pane;
		await service.runWords("term", ["keys", id, "<CR>"], person);
		expect(questions).toEqual([]);
	});

	it("pane list says it, for the Agent to read before it tries", async () => {
		const { service, setAccess } = setup();
		setAccess("off");
		const listed = await service.runWords("pane", ["list"], agent);
		expect(listed.message.split("\n")[0]).toContain(
			"エージェントのターミナルへのアクセス: Off",
		);
		expect((listed.data as { terminalAccess: string }).terminalAccess).toBe(
			"off",
		);
	});
});

describe("term wait and term run", () => {
	it("wait for text, and fail after the timeout saying so", async () => {
		const { service, panes } = setup();
		panes.screen = "listening on 3000";
		const found = await service.runWords(
			"term",
			["wait", "left", "--text", "listening on [0-9]+"],
			agent,
		);
		expect(found.data).toMatchObject({ match: "listening on 3000" });
		panes.screen = "starting";
		await expect(
			service.runWords(
				"term",
				["wait", "left", "--text", "ready", "--timeout", "2"],
				agent,
			),
		).rejects.toThrow(
			/2 秒待ちましたが、rperson01 はまだ \/ready\/ を表示していません/,
		);
	});

	it("run answers the exit status once the pane's program ends, and closes it", async () => {
		const { service, panes } = setup(() => Promise.resolve(0));
		const original = panes.list.bind(panes);
		let reads = 0;
		panes.list = () => {
			reads += 1;
			if (reads > 3 && panes.panes !== undefined)
				panes.panes = panes.panes.map((one) =>
					one.program?.command === "make"
						? { ...one, program: { ...one.program, dead: true, exitStatus: 4 } }
						: one,
				);
			return original();
		};
		panes.screen = "error: x\n";
		const ran = await service.runWords(
			"term",
			["run", "--", "make", "check"],
			agent,
		);
		expect(ran.data).toMatchObject({
			exitStatus: 4,
			output: "error: x",
			pane: null,
		});
		expect(ran.message).toBe("error: x\n[終了 4]");
		expect(panes.acts[0]).toBe(
			'tab {"command":["make","check"],"cwd":"/w/sub","keep":true}',
		);
		expect(panes.acts.at(-1)).toMatch(/^close %/);
	});
});

describe("a pane the person asks for in a locked tab", () => {
	// The person's panes, as a locked tab's two.
	const locked = (): WorkspaceLayout => {
		const two = split(
			single({ id: "rperson01", of: "terminal" }),
			"rperson01",
			"right",
			{ id: "rperson02", of: "terminal" },
			{ focus: false },
		);
		return { ...two, tabs: [{ ...two.tabs[0]!, locked: true }] };
	};
	const own = { ...person, own: true };

	it("with their own hand is refused as a locked tab's refusal, before anything is asked or made", async () => {
		const { service, panes, questions } = setup();
		panes.tree = locked();
		for (const words of [
			["split", "right"],
			["split", "down", "--choose"],
		]) {
			const refused = service.runWords("pane", words, own);
			await expect(refused).rejects.toBeInstanceOf(LockedRefusal);
			await expect(refused).rejects.toThrow(/^このタブは固定され.+。$/u);
		}
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual([]);
	});

	it("on another's behalf goes to the layout, which makes it in an ordinary tab", async () => {
		const { service, panes } = setup();
		panes.tree = locked();
		await service.runWords("pane", ["split", "right"], person);
		expect(panes.acts).toHaveLength(1);
		expect(panes.acts[0]).toMatch(/^split %1 right /u);
	});

	it("their own new tab is made as anywhere", async () => {
		const { service, panes } = setup();
		panes.tree = locked();
		await service.runWords("pane", ["tab", "new"], own);
		expect(panes.acts).toHaveLength(1);
		expect(panes.acts[0]).toMatch(/^tab /u);
	});
});

/** A terminal's loss, as its kind says it (`terminalPages.ts`). */
function running(program: string): EndLoss {
	return { said: `${program} is running in it`, shown: `実行中の ${program}` };
}

describe("a close its kind refuses", () => {
	it("on another's behalf (the CLI, an Agent): an error naming each reason and the force form, nothing closed; --force closes", async () => {
		const { service, panes } = setup();
		panes.refusals.set("rperson02", running("vim"));
		await expect(
			service.runWords("pane", ["close", "rperson02"], person),
		).rejects.toThrow(
			/rperson02 \(%2\): vim is running in it\. --force closes it anyway/,
		);
		expect(panes.acts).toEqual([]);
		await service.runWords("pane", ["close", "rperson02", "--force"], person);
		expect(panes.acts).toEqual(["close %2 --force"]);
	});

	it("closes a set from one pane: its tab, the other tabs; all or none, naming every refuser", async () => {
		const { service, panes } = setup();
		panes.panes = [
			...panes.panes!,
			pane(
				"rperson03",
				"%3",
				{ left: 0, top: 0, width: 160, height: 40 },
				{ tab: 2, tabActive: false, active: true },
			),
		];
		panes.refusals.set("rperson02", running("vim"));
		panes.refusals.set("rperson03", running("make"));
		await expect(
			service.runWords(
				"pane",
				["close", "rperson01", "--scope", "tab"],
				person,
			),
		).rejects.toThrow(/nothing was closed: rperson02/);
		expect(panes.acts).toEqual([]);
		await service.runWords(
			"pane",
			["close", "rperson01", "--scope", "tab", "--force"],
			person,
		);
		expect(panes.acts).toEqual(["close %1 --force", "close %2 --force"]);
		// `others` is no scope: a bulk close is the person's own command.
		await expect(
			service.runWords(
				"pane",
				["close", "rperson01", "--scope", "others"],
				person,
			),
		).rejects.toThrow(/others/u);
	});

	it("by the person's own hand in the window (a key, the `:` line, a press on a close button): the one question, saying what is lost, never a failure", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(0));
		panes.refusals.set("rperson02", running("vim"));
		const own = { ...person, own: true };
		await service.runWords("pane", ["close", "rperson02"], own);
		expect(questions[0]!.question).toBe(
			"閉じると、次のものが失われます\n「%2」: 実行中の vim",
		);
		expect(questions[0]!.rows).toEqual([
			{ label: "閉じる", english: "Close" },
			{ label: "閉じない", english: "Don't Close" },
		]);
		expect(panes.acts).toEqual(["close %2 --force"]);
		// Kept (its row, or the sheet dismissed): nothing closed, and that
		// is the person's answer, not a failure.
		for (const row of [1, -1]) {
			const again = setup(() => Promise.resolve(row));
			again.panes.refusals.set("rperson01", running("make"));
			await expect(
				again.service.runWords("pane", ["close", "rperson01"], own),
			).resolves.toMatchObject({ declined: true, output: false });
			expect(again.panes.acts).toEqual([]);
		}
	});

	it("a refusal that reaches the window is the person's sentence: no id, no CLI form", async () => {
		const { service, panes } = setup();
		panes.refusals.set("rperson02", running("vim"));
		const refused: unknown = await service
			.runWords("pane", ["close", "rperson02"], person)
			.then(
				() => undefined,
				(failure: unknown) => failure,
			);
		const wire = errorWire(refused);
		expect(wire.code).toBe("request_refused");
		expect(wire.detail).toBe(
			"閉じると失われるものがあるため、閉じませんでした。\n「%2」: 実行中の vim",
		);
	});
});

describe("pane close --top", () => {
	it("asks the layout to end only what the pane shows; a plain close closes the pane", async () => {
		const { panes, service } = setup();
		await service.runWords("pane", ["close", "rperson02", "--top"], person);
		await service.runWords("pane", ["close", "rperson01"], person);
		expect(panes.tops).toEqual([true, false]);
	});
});

describe("pane broadcast", () => {
	it("turns the tab on screen's on and off for the person, and says which it is now", async () => {
		const { service, panes, questions } = setup();
		const on = await service.runWords("pane", ["broadcast", "toggle"], person);
		expect(on.message).toMatch(
			/^画面のタブ のブロードキャストをオンにしました/u,
		);
		const off = await service.runWords(
			"pane",
			["broadcast", "off", "--tab", "1"],
			person,
		);
		expect(off.message).toBe("タブ 1 のブロードキャストをオフにしました。");
		expect(panes.acts).toEqual(["broadcast screen toggle", "broadcast 1 off"]);
		expect(questions).toEqual([]);
	});

	it("asks the person before an Agent turns it on over their terminals", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		await expect(
			service.runWords("pane", ["broadcast", "on"], agent),
		).rejects.toThrow(/マスターは許しませんでした/u);
		expect(questions).toHaveLength(1);
		expect(panes.acts).toEqual([]);
	});

	it("is listed: each receiving pane, and its tab's line", async () => {
		const { service, panes } = setup();
		panes.panes = panes.panes!.map((one) => ({ ...one, broadcast: true }));
		const listed = await service.runWords("pane", ["list"], person);
		expect(
			(listed.data as { panes: { broadcast: boolean }[] }).panes.map(
				(row) => row.broadcast,
			),
		).toEqual([true, true]);
		expect(listed.message).toContain("t1 (表示中) (ブロードキャスト: ");
	});
});
