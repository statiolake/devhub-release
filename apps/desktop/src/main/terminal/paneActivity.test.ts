import { describe, expect, it } from "vitest";
import {
	commandName,
	isShellCommand,
	PaneActivityTracker,
} from "./paneActivity.js";
import type { PtyInfo } from "../pty/ptyServer.js";
import { isMarked } from "./tmux.js";
import { terminalSessionName } from "../pty/tmux/legacySessions.js";
import { TerminalPanes } from "../../model/terminalActivity.js";
import { terminalObservations } from "../shell/terminalActivityLoop.js";

const WS = "550e8400-e29b-41d4-a716-446655440000";
const ROOT = "/Users/me/projects/widget";

describe("which foreground process is a shell", () => {
	it("strips a login shell's dash and a path", () => {
		expect(commandName("-zsh")).toBe("zsh");
		expect(commandName("/bin/bash")).toBe("bash");
	});

	it("knows the configured shell, the common ones, and nothing else", () => {
		expect(isShellCommand("zsh", "zsh")).toBe(true);
		expect(isShellCommand("bash", "zsh")).toBe(true);
		expect(isShellCommand("myshell", "myshell")).toBe(true);
		expect(isShellCommand("", "zsh")).toBe(true);
		expect(isShellCommand("vim", "zsh")).toBe(false);
		expect(isShellCommand("claude", "zsh")).toBe(false);
	});
});

interface Sample {
	readonly command?: string;
	readonly dead?: boolean;
	/** Unix seconds. */
	readonly activity?: number;
	readonly screen?: string;
}

/** A terminal's PTY as the listing gives it. */
function sample(overrides: Sample = {}): PtyInfo {
	return {
		id: "rterm0001",
		kind: "terminal",
		workspaceId: WS,
		pid: 4242,
		cols: 80,
		rows: 24,
		activity: String(overrides.activity ?? 1_000),
		command: overrides.command ?? "zsh",
		written: overrides.screen ?? "0:0:0",
		cwd: "/",
		tty: "/dev/pts/4",
		title: "",
		...(overrides.dead === true ? { exited: { status: 0 } } : {}),
	};
}

describe("the output clock", () => {
	const IDLE = 5;
	const at = (seconds: number) => seconds * 1000;

	it("is working while a command prints, quiet after N seconds, working again on output", () => {
		const tracker = new PaneActivityTracker();
		expect(
			tracker.observe([sample()], at(1_000), IDLE, "zsh")[0]?.running,
		).toBe(false);
		// A command starts: the foreground process changed, which is output.
		const run = (seconds: number, screen: string, activity = seconds) =>
			tracker.observe(
				[sample({ command: "make", screen, activity: activity })],
				at(seconds),
				IDLE,
				"zsh",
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
			tracker.observe([sample({ screen: "3:0:2" })], at(1_009), IDLE, "zsh")[0]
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
				"zsh",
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
				"zsh",
			)[0]?.running,
		).toBe(false);
	});

	it("never goes quiet with N = 0", () => {
		const tracker = new PaneActivityTracker();
		tracker.observe([sample({ command: "sleep" })], at(1_000), 0, "zsh");
		expect(
			tracker.observe([sample({ command: "sleep" })], at(9_000), 0, "zsh")[0]
				?.running,
		).toBe(true);
	});

	it("is not working in a dead pane", () => {
		const tracker = new PaneActivityTracker();
		expect(
			tracker.observe(
				[sample({ command: "make", dead: true, activity: 1_000 })],
				at(1_000),
				IDLE,
				"zsh",
			)[0]?.running,
		).toBe(false);
	});
});

describe("from tmux to the row", () => {
	it("goes running → quiet → unread → output → running, and is read when viewed", () => {
		const tracker = new PaneActivityTracker();
		const panes = new TerminalPanes();
		const round = (seconds: number, overrides: Sample, visible = false) => {
			const verdicts = tracker.observe(
				[sample(overrides)],
				seconds * 1000,
				5,
				"zsh",
			);
			const [observation] = terminalObservations(verdicts, [WS]);
			panes.observe(
				observation?.panes ?? [],
				new Set(visible ? ["rterm0001"] : []),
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
				[{ workspaceId: "other", id: "rother001", running: true }],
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
			workspaceId: WS,
			agentId: "none",
			root: ROOT,
		};
		expect(isMarked(marking, "/Users/me")).toBe(true);
		expect(isMarked({ ...marking, name: "tm-nope" }, "/Users/me")).toBe(false);
		expect(isMarked({ ...marking, agentId: AGENT }, "/Users/me")).toBe(false);
		expect(isMarked({ ...marking, workspaceId: "w" }, "/Users/me")).toBe(false);
	});
});
