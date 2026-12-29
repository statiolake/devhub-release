import { aWorkspaceId, aPageId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
	commandName,
	programRunning,
	PaneActivityTracker,
} from "./paneActivity.js";
import type { TerminalPty } from "../pty/ptyServer.js";
import { isMarked } from "./tmuxSessions.js";
import { terminalSessionName } from "../pty/tmux/legacySessions.js";
import { TerminalPanes } from "../../model/terminalActivity.js";
import { terminalObservations } from "../shell/terminalActivityLoop.js";

const WS = aWorkspaceId("550e8400-e29b-41d4-a716-446655440000");
const ROOT = "/Users/me/projects/widget";

describe("which program runs in a terminal", () => {
	it("strips a login shell's dash and a path", () => {
		expect(commandName("-zsh")).toBe("zsh");
		expect(commandName("/bin/bash")).toBe("bash");
	});

	it("the program a close would end is anything in front but a shell at its prompt", () => {
		const running = (command: string, argv?: string) =>
			programRunning(
				{ command, shell: "ownsh" },
				argv === undefined ? undefined : { argv },
			).running;
		// A shell at its prompt, whichever and wherever it was started from.
		for (const shell of ["zsh", "bash", "-bash", "ash", "ownsh", ""])
			expect(running(shell)).toBeUndefined();
		for (const line of [
			"-zsh",
			"/bin/bash -i -l",
			"bash --rcfile /tmp/rc -o vi",
			"zsh --login",
		])
			expect(running("bash", line)).toBeUndefined();
		// A shell that runs something is what it runs.
		expect(running("bash", "/bin/bash ./deploy.sh now")).toBe("deploy.sh");
		expect(running("bash", "bash -o errexit /w/go.sh")).toBe("go.sh");
		expect(running("sh", "sh -c sleep 9; true")).toBe("sh");
		expect(running("bash", "bash -lc make")).toBe("bash");
		// A pipeline whose first program has ended: tmux names the shell.
		expect(running("zsh", "tee out.log")).toBe("tee");
		expect(running("vim", "vim a.ts")).toBe("vim");
		expect(running("claude")).toBe("claude");
	});
});

interface Sample {
	readonly command?: string;
	readonly dead?: boolean;
	/** The command line of a job stopped behind it. */
	readonly stopped?: string;
	/** Unix seconds. */
	readonly activity?: number;
	readonly screen?: string;
}

/** A terminal's PTY as the listing gives it. */
function sample(overrides: Sample = {}): TerminalPty {
	const command = overrides.command ?? "zsh";
	const exited =
		overrides.dead === true ? { exited: { code: 0, signal: null } } : {};
	const jobs =
		overrides.stopped === undefined
			? undefined
			: { argv: command, stopped: overrides.stopped };
	return {
		id: aPageId("rterm0001"),
		kind: "terminal",
		workspaceId: WS,
		pid: 4242,
		cols: 80,
		rows: 24,
		activity: String(overrides.activity ?? 1_000),
		command,
		written: overrides.screen ?? "0:0:0",
		cwd: "/",
		tty: "/dev/pts/4",
		title: "",
		...exited,
		front: programRunning({ command, ...exited }, jobs),
	};
}

describe("the output clock", () => {
	const IDLE = 5;
	const at = (seconds: number) => seconds * 1000;

	it("is working while a command prints, quiet after N seconds, working again on output", () => {
		const tracker = new PaneActivityTracker();
		expect(tracker.observe([sample()], at(1_000), IDLE)[0]?.running).toBe(
			false,
		);
		// A command starts: the foreground process changed, which is output.
		const run = (seconds: number, screen: string, activity = seconds) =>
			tracker.observe(
				[sample({ command: "make", screen, activity: activity })],
				at(seconds),
				IDLE,
			)[0]?.running;
		expect(run(1_001, "0:0:0")).toBe(true);
		expect(run(1_002, "1:0:1")).toBe(true);
		// Nothing for four seconds: still working.
		expect(run(1_006, "1:0:1", 1_002)).toBe(true);
		// Five: quiet, which is finished.
		expect(run(1_007, "1:0:1", 1_002)).toBe(false);
		// It prints again.
		expect(run(1_008, "2:0:1")).toBe(true);
		// It exits: the shell is back.
		expect(
			tracker.observe([sample({ screen: "3:0:2" })], at(1_009), IDLE)[0]
				?.running,
		).toBe(false);
	});

	it("counts a redraw that leaves the cursor where it was, by the window's activity", () => {
		const tracker = new PaneActivityTracker();
		const htop = (seconds: number) =>
			tracker.observe(
				[sample({ command: "htop", screen: "0:0:0", activity: seconds })],
				at(seconds),
				IDLE,
			)[0]?.running;
		htop(1_000);
		for (let second = 1_001; second < 1_020; second += 1) {
			expect(htop(second)).toBe(true);
		}
	});

	it("dates a pane it has never seen by its window, not by now", () => {
		// A `less` open since long before DevHub started is quiet at once, so
		// it never goes working → quiet and raises an unread nobody earned.
		const tracker = new PaneActivityTracker();
		expect(
			tracker.observe(
				[sample({ command: "less", activity: 100 })],
				at(1_000),
				IDLE,
			)[0]?.running,
		).toBe(false);
	});

	it("names the program a close would end, however quiet, and none at a prompt or in a dead pane", () => {
		const named = (overrides: Sample) => {
			const [verdict] = new PaneActivityTracker().observe(
				[sample({ activity: 100, ...overrides })],
				at(1_000),
				IDLE,
			);
			return terminalObservations(verdict === undefined ? [] : [verdict], [
				WS,
			])[0]?.panes[0]?.program;
		};
		expect(named({ command: "less" })).toBe("less");
		expect(named({ command: "-bash" })).toBeUndefined();
		expect(named({ command: "make", dead: true })).toBeUndefined();
	});

	it("a job Ctrl-Z stopped is a program that does no work; a shell stopped at its prompt is none", () => {
		const seen = (stopped: string) =>
			new PaneActivityTracker().observe(
				[sample({ stopped, activity: 1_000 })],
				at(1_000),
				IDLE,
			)[0];
		expect(seen("vim a.ts")).toMatchObject({ program: "vim", running: false });
		expect(seen("bash -i")?.program).toBeUndefined();
	});

	it("never goes quiet with N = 0", () => {
		const tracker = new PaneActivityTracker();
		tracker.observe([sample({ command: "sleep" })], at(1_000), 0);
		expect(
			tracker.observe([sample({ command: "sleep" })], at(9_000), 0)[0]?.running,
		).toBe(true);
	});

	it("is not working in a dead pane", () => {
		const tracker = new PaneActivityTracker();
		expect(
			tracker.observe(
				[sample({ command: "make", dead: true, activity: 1_000 })],
				at(1_000),
				IDLE,
			)[0]?.running,
		).toBe(false);
	});
});

describe("from tmux to the row", () => {
	it("goes running → quiet → unread → output → running, and is read when viewed", () => {
		const tracker = new PaneActivityTracker();
		const panes = new TerminalPanes();
		const round = (seconds: number, overrides: Sample, visible = false) => {
			const verdicts = tracker.observe([sample(overrides)], seconds * 1000, 5);
			const [observation] = terminalObservations(verdicts, [WS]);
			panes.observe(
				observation?.panes ?? [],
				new Set(visible ? [aPageId("rterm0001")] : []),
			);
			return panes.activity;
		};
		round(1_000, {});
		expect(
			round(1_001, { command: "npm", screen: "1", activity: 1_001 }),
		).toEqual({ status: "working", unread: undefined });
		// Quiet for five seconds while nobody looks: finished, unread.
		expect(
			round(1_006, { command: "npm", screen: "1", activity: 1_001 }),
		).toEqual({ status: "idle", unread: "idle" });
		// Output again: working (unread still owed).
		expect(
			round(1_007, { command: "npm", screen: "2", activity: 1_007 }),
		).toEqual({ status: "working", unread: "idle" });
		// Quiet again, and this time the person is looking at it: read.
		expect(
			round(1_012, { command: "npm", screen: "2", activity: 1_007 }, true),
		).toEqual({ status: "idle", unread: undefined });
	});

	it("leaves an empty reading for a Workspace with no terminal, and drops strangers", () => {
		expect(
			terminalObservations(
				[
					{
						workspaceId: aWorkspaceId("other"),
						id: aPageId("rother001"),
						running: true,
					},
				],
				[WS],
			),
		).toEqual([{ workspaceId: WS, panes: [] }]);
	});
});

describe("a legacy Agent terminal's session", () => {
	const TERMINAL = "11111111-1111-4111-8111-111111111111";
	const AGENT = "550e8400-e29b-41d4-a716-4466554400a0";

	it("is marked only with its whole tuple and a name that is its id", () => {
		const marking = {
			name: terminalSessionName(TERMINAL),
			context: "terminal",
			workspaceMark: WS,
			agentMark: "none",
			root: ROOT,
		};
		expect(isMarked(marking, "/Users/me")).toBe(true);
		expect(isMarked({ ...marking, name: "tm-nope" }, "/Users/me")).toBe(false);
		expect(isMarked({ ...marking, agentMark: AGENT }, "/Users/me")).toBe(false);
		expect(isMarked({ ...marking, workspaceMark: "w" }, "/Users/me")).toBe(
			false,
		);
	});
});
