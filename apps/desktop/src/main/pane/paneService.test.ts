import { describe, expect, it } from "vitest";
import { PaneOwners, type OwnersFile } from "./owners.js";
import {
	ASK_TIMEOUT_MS,
	PaneService,
	keyStrokes,
	terminalFolder,
	type PaneCaller,
	type PaneQuestion,
} from "./paneService.js";
import type { NewTerminal, TerminalLayout, TerminalPane } from "./ports.js";
import type { PtyServer } from "../pty/ptyServer.js";

const W = "w1";

/** A short name for each pane, as the acts write it down (`%1`). */
const NAMES = new Map<string, string>();

function pane(
	id: string,
	name: string,
	rect: { left: number; top: number; width: number; height: number },
	more: Partial<TerminalPane> = {},
): TerminalPane {
	NAMES.set(id, name);
	return {
		id,
		tab: 1,
		tabActive: true,
		active: false,
		zoomed: false,
		...rect,
		command: "zsh",
		argv: undefined,
		title: "",
		cwd: "/w",
		dead: false,
		exitStatus: undefined,
		exitSignal: undefined,
		...more,
	};
}

/**
 * Both ports, faked: the layout's panes in memory, and the PTY server
 * that runs them; every act written down, by the layout's name for the pane.
 */
class FakePanes implements TerminalLayout {
	panes: TerminalPane[] | undefined = [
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
	list() {
		return Promise.resolve(this.panes);
	}
	private add(terminal: NewTerminal, tab: number): string {
		const name = `%${String(this.next)}`;
		this.next += 1;
		const id = `rnew0000${String(this.next).slice(-1)}`;
		this.panes = [
			...(this.panes ?? []),
			pane(
				id,
				name,
				{ left: 0, top: 41, width: 160, height: 10 },
				{ tab, command: terminal.command[0] ?? "zsh" },
			),
		];
		return id;
	}
	split(
		_w: string,
		of: string,
		direction: string,
		options: { terminal: NewTerminal },
	) {
		this.acts.push(
			`split ${this.named(of)} ${direction} ${JSON.stringify(options.terminal)}`,
		);
		return Promise.resolve(this.add(options.terminal, 1));
	}
	newTab(_w: string, options: { terminal: NewTerminal }) {
		this.acts.push(`tab ${JSON.stringify(options.terminal)}`);
		return Promise.resolve(this.add(options.terminal, 2));
	}
	selectTab(_w: string, tab: number | string) {
		this.acts.push(`select-tab ${String(tab)}`);
		return Promise.resolve();
	}
	moveTab(_w: string, to: number) {
		this.acts.push(`move-tab ${String(to)}`);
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
	resize(_w: string, p: string, size: unknown) {
		this.acts.push(`resize ${this.named(p)} ${JSON.stringify(size)}`);
		return Promise.resolve();
	}
	equalize() {
		this.acts.push("equalize");
		return Promise.resolve();
	}
	zoom(_w: string, p: string) {
		this.acts.push(`zoom ${this.named(p)}`);
		return Promise.resolve();
	}
	screen = "$ ";
	private named(id: string): string {
		const pane = this.panes?.find((one) => one.id === id);
		if (pane === undefined) throw new Error(`no PTY ${id}`);
		return NAMES.get(id) ?? id;
	}
	closed(_w: string, p: string) {
		this.panes = this.panes?.filter((one) => one.id !== p);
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
		anomaly: (message) => {
			anomalies.push(message);
		},
		showPage: (workspaceId, page, focus) => {
			shown.push(`${workspaceId} ${page} ${String(focus)}`);
		},
		hidePages: () => true,
		ask: (question) => {
			questions.push(question);
			return {
				answer: answer?.(question) ?? new Promise<number>(() => undefined),
				close: () => {
					closed += 1;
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
		expect(questions[0]!.question).toContain("devhub --tell pane answer q1");
		expect(panes.acts).toEqual(["keys %1 <CR>"]);
		// Once is once: the next Return asks again.
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions).toHaveLength(2);
	});

	it("names the Agent as the Sidebar does, not by its id", async () => {
		const { service, questions } = setup(() => Promise.resolve(0));
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions[0]!.title).toContain("Agent fix-login");
		expect(questions[0]!.question).toContain("Agent fix-login");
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
		).rejects.toThrow(/did not allow/);
		expect(questions[0]!.title).toContain(
			"an Agent DevHub does not know (a-gone)",
		);
		await service.runWords("pane", ["list"], stray);
		expect(anomalies).toHaveLength(1);
		expect(anomalies[0]).toMatch(/a-gone.*does not have.*treated as an Agent/);
		// A known Agent is nothing to say.
		await service.runWords("pane", ["list"], agent);
		expect(anomalies).toHaveLength(1);
	});

	it("refuses Return when the person denies it, and nothing is pressed", async () => {
		const { panes, service } = setup(() => Promise.resolve(2));
		await expect(
			service.runWords("term", ["keys", "left", "<CR>"], agent),
		).rejects.toThrow(/did not allow/);
		expect(panes.acts).toEqual([]);
	});

	it("refuses when nobody answers in time, and takes the question down", async () => {
		const { panes, service, clock, closed } = setup();
		const pressed = service.runWords("term", ["keys", "left", "<C-c>"], agent);
		await settle();
		clock.timeOut();
		await expect(pressed).rejects.toThrow(/did not allow/);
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
		).rejects.toThrow(/did not allow/);
	});

	it("is answered from the CLI by the person, and the window's question goes", async () => {
		const { panes, service, questions, closed } = setup();
		const pressed = service.runWords("term", ["keys", "left", "<CR>"], agent);
		await settle();
		expect(questions).toHaveLength(1);
		const asks = await service.runWords("pane", ["asks"], person);
		expect(asks.data).toMatchObject({
			asks: [{ id: "q1", who: "Agent fix-login", pane: "rperson01" }],
		});
		// Not by the Agent itself, nor by a program DevHub did not start.
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], agent),
		).rejects.toThrow(/only the person/);
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], outside),
		).rejects.toThrow(/only the person/);
		await service.runWords("pane", ["answer", "q1", "pane"], person);
		await pressed;
		expect(panes.acts).toEqual(["keys %1 <CR>"]);
		expect(closed()).toBe(1);
		// "This pane": the Agent may act there from now on, without asking.
		await service.runWords("term", ["signal", "left", "INT"], agent);
		expect(questions).toHaveLength(1);
		expect(panes.acts).toContain("signal %1 INT");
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
		await expect(second).rejects.toThrow(/did not allow/);
		expect(questions).toHaveLength(2);
	});

	it("asks before a signal, a close, a move, a resize and a zoom", async () => {
		const { service, questions, panes } = setup(() => Promise.resolve(2));
		for (const words of [
			["signal", "left", "INT"],
			["close", "left"],
			["move", "left", "new-tab"],
			["resize", "left", "--width", "+4"],
			["zoom", "left"],
			["equalize"],
		]) {
			const name = words[0] === "signal" ? "term" : "pane";
			await expect(
				service.runWords(name, words, agent),
				words.join(" "),
			).rejects.toThrow(/did not allow/);
		}
		expect(questions).toHaveLength(6);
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
		).rejects.toThrow(/did not allow/);
		expect(questions[0]!.title).toContain("claude-desktop");
	});
});

describe("an Agent's own panes", () => {
	it("are its to drive, and the person's still the person's", async () => {
		const { service, panes, questions, saved } = setup(() =>
			Promise.resolve(2),
		);
		const made = await service.runWords(
			"pane",
			["split", "down", "--", "npm", "test"],
			agent,
		);
		const id = (made.data as { pane: string }).pane;
		expect(saved()?.panes[id]).toEqual({ workspaceId: W, owner: "agent:a1" });
		await service.runWords("term", ["keys", id, "<C-c>", "<CR>"], agent);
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
		).rejects.toThrow(/did not allow/);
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
		).rejects.toThrow(/only the person/);
		await expect(
			service.runWords("pane", ["share", "left", "--with", "zz"], person),
		).rejects.toThrow(/no Agent zz/);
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

	it("acts on the Workspace in view when the line names none", async () => {
		const { service, shown } = setup();
		await service.runWords("pane", ["show", "terminal", "--focus"], {
			actor: { kind: "person" },
		});
		expect(shown).toEqual([`${W} terminal true`]);
	});
});

describe("what is refused, saying why", () => {
	it("a resident that cannot be a pane yet", async () => {
		const { service, panes } = setup();
		for (const flag of ["--editor", "--browser", "--agent", "--page"])
			await expect(
				service.runWords("pane", ["split", "right", flag, "x"], person),
			).rejects.toThrow(
				/only a terminal can be a pane yet.*docs\/decisions\/layout\.md/,
			);
		expect(panes.acts).toEqual([]);
	});

	it("a Workspace with no terminal, naming what starts it", async () => {
		const { service, panes } = setup();
		panes.panes = undefined;
		await expect(service.runWords("pane", ["list"], agent)).rejects.toThrow(
			/no terminal yet: 'pane show terminal' starts it/,
		);
	});

	it("self, from an Agent's own pane, which is not the terminal's", async () => {
		const { service } = setup();
		await expect(
			service.runWords("term", ["capture", "self"], {
				...agent,
				selfPane: "ragent077",
			}),
		).rejects.toThrow(/an Agent's own pane is not a pane of the terminal/);
		const read = await service.runWords("term", ["capture", "self"], {
			...person,
			selfPane: "rperson02",
		});
		expect(read.data).toMatchObject({ pane: "rperson02" });
	});

	it("a place two panes fit, listing them", async () => {
		const { service, panes } = setup();
		panes.panes = [
			pane("ra0000001", "%1", { left: 0, top: 0, width: 50, height: 40 }),
			pane("ra0000002", "%2", { left: 51, top: 0, width: 50, height: 40 }),
			pane("ra0000003", "%3", { left: 102, top: 0, width: 50, height: 40 }),
			pane("ra0000004", "%4", { left: 0, top: 41, width: 152, height: 10 }),
		];
		await expect(
			service.runWords("term", ["capture", "right"], person),
		).rejects.toThrow(/no pane is right there: .*ra0000003 top-right/);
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
				{
					dead: true,
					exitStatus: 2,
				},
			),
		];
		await expect(
			service.runWords("term", ["type", "whole", "x"], person),
		).rejects.toThrow(/program has ended \(exit 2\)/);
	});

	it("a Cmd key, which a terminal has not", () => {
		expect(() => keyStrokes(["<D-c>"])).toThrow(/no Cmd key/);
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
		expect(() => terminalFolder("x", agent, beta)).toThrow(/absolute/);
	});
	it("is what split, tab new and run are given", async () => {
		const { service, panes } = setup();
		await service.runWords("pane", ["split", "right", "--cwd", "lib"], agent);
		expect(panes.acts[0]).toContain('"cwd":"/w/sub/lib"');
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
		).rejects.toThrow(/waited 2 s and rperson01 still does not show \/ready\//);
	});

	it("run answers the exit status once the pane's program ends, and closes it", async () => {
		const { service, panes } = setup();
		const original = panes.list.bind(panes);
		let reads = 0;
		panes.list = () => {
			reads += 1;
			if (reads > 3 && panes.panes !== undefined)
				panes.panes = panes.panes.map((one) =>
					one.command === "make" ? { ...one, dead: true, exitStatus: 4 } : one,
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
		expect(ran.message).toBe("error: x\n[exit 4]");
		expect(panes.acts[0]).toBe(
			'tab {"command":["make","check"],"cwd":"/w/sub","keep":true}',
		);
		expect(panes.acts.at(-1)).toMatch(/^close %/);
	});
});
