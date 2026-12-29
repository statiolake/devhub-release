import type { WorkspaceId } from "../../model/ids.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import {
	type MachineId,
	THIS_MACHINE,
	machineOfHost,
} from "../../model/machineId.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type { Workspace } from "../../model/workspace.js";
import { describe, expect, it } from "vitest";
import { askingAgent, routeAgentOpen, routeOpen } from "./route.js";

function workspace(
	workspaceId: WorkspaceId,
	root: string,
	machine: MachineId,
	agents: readonly string[] = [],
): Workspace {
	return fakeOf<Workspace>("Workspace", {
		id: workspaceId,
		root,
		machine,
		agents: agents.map((id) => ({ id })),
	});
}

describe("where an open lands", () => {
	it("goes to the Workspace whose root contains the path", () => {
		const open = routeOpen("/work/alpha/src/main.ts", THIS_MACHINE, [
			workspace(aWorkspaceId("alpha"), "/work/alpha", THIS_MACHINE),
			workspace(aWorkspaceId("beta"), "/work/beta", THIS_MACHINE),
		]);

		expect(open).toEqual({
			kind: "workspace",
			reason: "containing",
			workspace: workspace(aWorkspaceId("alpha"), "/work/alpha", THIS_MACHINE),
		});
	});

	it("goes to the deepest Workspace when they are nested", () => {
		const open = routeOpen("/work/alpha/inner/f.ts", THIS_MACHINE, [
			workspace(aWorkspaceId("outer"), "/work/alpha", THIS_MACHINE),
			workspace(aWorkspaceId("inner"), "/work/alpha/inner", THIS_MACHINE),
		]);

		expect(open).toEqual({
			kind: "workspace",
			reason: "containing",
			workspace: workspace(
				aWorkspaceId("inner"),
				"/work/alpha/inner",
				THIS_MACHINE,
			),
		});
	});

	it("keeps a pane in yesterday's Scratch on yesterday's folder after midnight", () => {
		// Scratch is a Workspace, so a pane opened in it names it by id. At
		// midnight that Workspace becomes an ordinary row and keeps its id, so
		// an open from the pane still goes back to it rather than to the new
		// day's folder, which is only where opens with no origin go.
		const open = [
			workspace(aWorkspaceId("yesterday"), "/data/junk/20260922", THIS_MACHINE),
			workspace(aWorkspaceId("today"), "/data/junk/20260923", THIS_MACHINE),
		];
		expect(
			routeOpen(
				"/elsewhere/f.ts",
				THIS_MACHINE,
				open,
				"local\tyesterday\tnone",
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: open[0] });
		expect(routeOpen("/elsewhere/f.ts", THIS_MACHINE, open)).toEqual({
			kind: "scratch",
			reason: "no-containing-workspace",
		});
	});

	it("goes to Scratch when no open Workspace contains the path", () => {
		const open = routeOpen("/elsewhere/notes.md", THIS_MACHINE, [
			workspace(aWorkspaceId("alpha"), "/work/alpha", THIS_MACHINE),
		]);

		expect(open).toEqual({
			kind: "scratch",
			reason: "no-containing-workspace",
		});
	});

	it("goes to Scratch when there is nothing open at all", () => {
		expect(routeOpen("/work/alpha/f.ts", THIS_MACHINE, [])).toEqual({
			kind: "scratch",
			reason: "no-containing-workspace",
		});
	});
});

/**
 * The failure the `machine` field exists to prevent, from both ends.
 *
 * It is not hypothetical and it is not loud: two computers with a `/srv/app`
 * on each is the ordinary shape of a checkout mirrored onto a build host, and
 * a rule that could not tell them apart routed by whichever one the model
 * happened to list first.
 */
describe("two machines with the same root", () => {
	const both = [
		workspace(aWorkspaceId("here"), "/srv/app", THIS_MACHINE),
		workspace(aWorkspaceId("there"), "/srv/app", machineOfHost("build-host")),
	];

	it("routes a local path to the local Workspace", () => {
		expect(routeOpen("/srv/app/src/main.ts", THIS_MACHINE, both)).toEqual({
			kind: "workspace",
			reason: "containing",
			workspace: workspace(aWorkspaceId("here"), "/srv/app", THIS_MACHINE),
		});
	});

	it("routes a path on the host to the Workspace on that host", () => {
		expect(
			routeOpen("/srv/app/src/main.ts", machineOfHost("build-host"), both),
		).toEqual({
			kind: "workspace",
			reason: "containing",
			workspace: workspace(
				aWorkspaceId("there"),
				"/srv/app",
				machineOfHost("build-host"),
			),
		});
	});

	/**
	 * The listing order is the whole of what the old rule answered from, so a
	 * reversed list is the case that used to come out the other way round.
	 */
	it("gives the same answer whatever order the Workspaces are listed in", () => {
		const reversed = [...both].reverse();

		expect(routeOpen("/srv/app/f.ts", THIS_MACHINE, reversed)).toEqual(
			routeOpen("/srv/app/f.ts", THIS_MACHINE, both),
		);
		expect(
			routeOpen("/srv/app/f.ts", machineOfHost("build-host"), reversed),
		).toEqual(routeOpen("/srv/app/f.ts", machineOfHost("build-host"), both));
	});

	it("sends a path on a third machine to Scratch rather than to either of them", () => {
		expect(
			routeOpen("/srv/app/f.ts", machineOfHost("other-host"), both),
		).toEqual({
			kind: "scratch",
			reason: "no-containing-workspace",
		});
	});
});

/**
 * The case the whole feature is for: a file that no open Workspace contains,
 * typed into a Workspace's own terminal.
 *
 * Before the origin it went to Scratch, every time, because the path was the
 * only thing the request carried. Where it should go is not a preference about
 * focus — it is the window that made the terminal.
 */
describe("an open that says which workbench it came from", () => {
	const alpha = workspace(
		aWorkspaceId("alpha-id"),
		"/work/alpha",
		THIS_MACHINE,
	);
	const beta = workspace(aWorkspaceId("beta-id"), "/work/beta", THIS_MACHINE);
	const open = [alpha, beta];
	const fromAlpha = "local\talpha-id\tnone";

	it("lands in that window even when no Workspace contains the path", () => {
		expect(routeOpen("/etc/hosts", THIS_MACHINE, open, fromAlpha)).toEqual({
			kind: "workspace",
			reason: "origin",
			workspace: alpha,
		});
	});

	/**
	 * The origin wins over the containing Workspace, not the other way round.
	 * `devhub ../beta/x.ts` from alpha's terminal opens in alpha, the way
	 * `code ../beta/x.ts` from VS Code's terminal does.
	 */
	it("lands in that window even when another Workspace contains the path", () => {
		expect(routeOpen("/work/beta/x.ts", THIS_MACHINE, open, fromAlpha)).toEqual(
			{
				kind: "workspace",
				reason: "origin",
				workspace: alpha,
			},
		);
	});

	it("lands in Scratch when the terminal is Scratch's own: a Workspace, named by its id", () => {
		const scratch = workspace(
			aWorkspaceId("today-id"),
			"/daily/today",
			THIS_MACHINE,
		);
		expect(
			routeOpen(
				"/work/alpha/f.ts",
				THIS_MACHINE,
				[...open, scratch],
				"local\ttoday-id\tnone",
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: scratch });
	});

	/**
	 * A tmux session outlives the window it was made for, by design, so a pane
	 * naming a Workspace that was closed an hour ago is ordinary rather than
	 * exceptional. It must fall through to the rule, not fail: the person asked
	 * to open a file and there is still a right answer to that.
	 */
	it("falls through to the containing Workspace when the origin's window is gone", () => {
		expect(
			routeOpen(
				"/work/beta/x.ts",
				THIS_MACHINE,
				open,
				"local\tclosed-id\tnone",
			),
		).toEqual({ kind: "workspace", reason: "containing", workspace: beta });
	});

	it("falls through to Scratch when the origin is gone and nothing contains the path", () => {
		expect(
			routeOpen("/etc/hosts", THIS_MACHINE, open, "local\tclosed-id\tnone"),
		).toEqual({
			kind: "scratch",
			reason: "no-containing-workspace",
		});
	});

	/**
	 * Half a match is not a match. An id that belongs to a Workspace on another
	 * machine is not this pane's window, whatever the id says.
	 */
	it("ignores an origin whose machine disagrees with the Workspace's", () => {
		expect(
			routeOpen(
				"/work/beta/x.ts",
				THIS_MACHINE,
				open,
				"ssh:build-host\talpha-id\tnone",
			),
		).toEqual({ kind: "workspace", reason: "containing", workspace: beta });
	});

	/**
	 * DevHub wrote the variable, so anything that is not the shape DevHub
	 * writes came from somewhere else and says nothing about DevHub.
	 */
	it("ignores an origin that is not the shape DevHub writes", () => {
		for (const malformed of [
			"",
			"local",
			"local\talpha-id",
			"local\talpha-id\tnone\textra",
			"\t\t",
		]) {
			expect(routeOpen("/etc/hosts", THIS_MACHINE, open, malformed)).toEqual({
				kind: "scratch",
				reason: "no-containing-workspace",
			});
		}
	});

	/** A Workspace on a host, reached from a pane on that host. */
	it("lands in a remote Workspace's window for a pane on that host", () => {
		const remote = workspace(
			aWorkspaceId("remote-id"),
			"/srv/app",
			machineOfHost("build-host"),
		);

		expect(
			routeOpen(
				"/etc/hosts",
				machineOfHost("build-host"),
				[alpha, remote],
				"ssh:build-host\tremote-id\tnone",
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: remote });
	});
});

/**
 * The pane an Agent runs in names the Agent, and that is the whole of what
 * makes `EDITOR='devhub --wait'` inside a Claude Code pane bearable: the file
 * appears next to the thing that asked for it rather than over the top of it.
 */
describe("an open that came from an Agent's own pane", () => {
	const agent = "agent-id";
	const alpha = workspace(
		aWorkspaceId("alpha-id"),
		"/work/alpha",
		THIS_MACHINE,
		[agent],
	);
	const beta = workspace(aWorkspaceId("beta-id"), "/work/beta", THIS_MACHINE);
	const open = [alpha, beta];
	const fromAgent = `local\talpha-id\t${agent}`;

	it("goes beside that Agent, in its Workspace's editor", () => {
		expect(
			routeOpen("/work/alpha/f.ts", THIS_MACHINE, open, fromAgent),
		).toEqual({
			kind: "workspace",
			reason: "origin-agent",
			workspace: alpha,
			agentId: agent,
		});
	});

	/** The window rule is unchanged by it: the Agent's window still wins. */
	it("goes beside that Agent even when another Workspace contains the path", () => {
		expect(routeOpen("/work/beta/x.ts", THIS_MACHINE, open, fromAgent)).toEqual(
			{
				kind: "workspace",
				reason: "origin-agent",
				workspace: alpha,
				agentId: agent,
			},
		);
	});

	/**
	 * An Agent that has exited leaves its pane behind for a moment. The window
	 * it named is still right, so the open still lands there — there is just no
	 * Agent left to be beside.
	 */
	it("is an ordinary origin when the Agent it names is no longer running", () => {
		expect(
			routeOpen("/etc/hosts", THIS_MACHINE, open, "local\talpha-id\tgone-id"),
		).toEqual({ kind: "workspace", reason: "origin", workspace: alpha });
	});

	/** An Agent id belongs to one Workspace; another Workspace's is not it. */
	it("is an ordinary origin when the Agent runs in a different Workspace", () => {
		expect(
			routeOpen(
				"/etc/hosts",
				THIS_MACHINE,
				[alpha, beta],
				`local\tbeta-id\t${agent}`,
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: beta });
	});

	it("is an ordinary origin for a Workspace's own terminal", () => {
		expect(
			routeOpen("/etc/hosts", THIS_MACHINE, open, "local\talpha-id\tnone"),
		).toEqual({ kind: "workspace", reason: "origin", workspace: alpha });
	});
});

describe("where a file link in a GUI Agent's conversation opens", () => {
	const agent = {
		workspaceId: aWorkspaceId("alpha"),
		agentId: anAgentId("agent-1"),
	};
	const alpha = workspace(aWorkspaceId("alpha"), "/work/alpha", THIS_MACHINE, [
		"agent-1",
	]);
	const beta = workspace(aWorkspaceId("beta"), "/work/beta", THIS_MACHINE);

	it("opens beside the Agent when its own Workspace contains the file", () => {
		expect(
			routeAgentOpen(
				"/work/alpha/src/a.ts",
				THIS_MACHINE,
				[alpha, beta],
				agent,
			),
		).toEqual({
			kind: "workspace",
			reason: "origin-agent",
			workspace: alpha,
			agentId: "agent-1",
		});
	});

	it("opens in the Workspace that contains the file, not the Agent's", () => {
		expect(
			routeAgentOpen("/work/beta/b.ts", THIS_MACHINE, [alpha, beta], agent),
		).toEqual({ kind: "workspace", reason: "containing", workspace: beta });
	});

	it("opens beside the Agent, never in Scratch, when no Workspace contains it", () => {
		expect(
			routeAgentOpen("/elsewhere/c.ts", THIS_MACHINE, [alpha, beta], agent),
		).toEqual({
			kind: "workspace",
			reason: "origin-agent",
			workspace: alpha,
			agentId: "agent-1",
		});
	});

	it("does not take a Workspace on another machine for the containing one", () => {
		const remote = workspace(
			aWorkspaceId("remote"),
			"/srv/app",
			machineOfHost("box"),
			["agent-2"],
		);
		const local = workspace(
			aWorkspaceId("local-app"),
			"/srv/app",
			THIS_MACHINE,
		);
		expect(
			routeAgentOpen("/srv/app/x.ts", machineOfHost("box"), [local, remote], {
				workspaceId: aWorkspaceId("remote"),
				agentId: anAgentId("agent-2"),
			}),
		).toEqual({
			kind: "workspace",
			reason: "origin-agent",
			workspace: remote,
			agentId: "agent-2",
		});
	});

	it("refuses when the Agent's Workspace is not open", () => {
		expect(() =>
			routeAgentOpen("/elsewhere/c.ts", THIS_MACHINE, [beta], agent),
		).toThrow(/not open/u);
	});
});

describe("an open and the Workspace on screen", () => {
	const alpha = workspace(aWorkspaceId("alpha"), "/work/alpha", THIS_MACHINE, [
		"a1",
	]);
	const beta = workspace(aWorkspaceId("beta"), "/work/beta", THIS_MACHINE);
	const open = [alpha, beta];

	it("from a pane in another Workspace lands in the Workspace on screen", () => {
		expect(
			routeOpen(
				"/work/alpha/f.ts",
				THIS_MACHINE,
				open,
				"local\talpha\ta1",
				aWorkspaceId("beta"),
			),
		).toEqual({ kind: "workspace", reason: "active", workspace: beta });
	});

	it("from a pane of the Workspace on screen keeps the rule for its own pane", () => {
		expect(
			routeOpen(
				"/work/beta/f.ts",
				THIS_MACHINE,
				open,
				"local\talpha\ta1",
				aWorkspaceId("alpha"),
			),
		).toEqual({
			kind: "workspace",
			reason: "origin-agent",
			workspace: alpha,
			agentId: "a1",
		});
	});

	it("from a pane whose Workspace is closed still lands in the Workspace on screen", () => {
		expect(
			routeOpen(
				"/elsewhere/f.ts",
				THIS_MACHINE,
				open,
				"local\tclosed-id\tnone",
				aWorkspaceId("beta"),
			),
		).toEqual({ kind: "workspace", reason: "active", workspace: beta });
	});

	it("never crosses machines: a path on another computer is not the active one's", () => {
		const remote = workspace(
			aWorkspaceId("remote"),
			"/srv/app",
			machineOfHost("build-host"),
		);
		expect(
			routeOpen(
				"/work/alpha/f.ts",
				THIS_MACHINE,
				[alpha, remote],
				"local\talpha\tnone",
				aWorkspaceId("remote"),
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: alpha });
	});

	it("from outside DevHub (no origin) ignores the Workspace on screen and goes to the containing one", () => {
		expect(
			routeOpen(
				"/work/alpha/f.ts",
				THIS_MACHINE,
				open,
				undefined,
				aWorkspaceId("beta"),
			),
		).toEqual({ kind: "workspace", reason: "containing", workspace: alpha });
		expect(
			routeOpen(
				"/elsewhere/f.ts",
				THIS_MACHINE,
				open,
				undefined,
				aWorkspaceId("beta"),
			),
		).toEqual({ kind: "scratch", reason: "no-containing-workspace" });
	});
});

describe("askingAgent", () => {
	it("names the Agent whose pane an open came from: its act, which takes no keyboard", () => {
		expect(askingAgent("local\tw1\tagent-1")).toBe("agent-1");
		expect(askingAgent("local\tw1\tnone")).toBeUndefined();
		expect(askingAgent(undefined)).toBeUndefined();
		expect(askingAgent("garbled")).toBeUndefined();
	});
});
