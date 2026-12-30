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
			workspace(
				aWorkspaceId("f0000000-0000-4000-8000-0000000000a1"),
				"/work/alpha",
				THIS_MACHINE,
			),
			workspace(
				aWorkspaceId("f0000000-0000-4000-8000-0000000000b1"),
				"/work/beta",
				THIS_MACHINE,
			),
		]);

		expect(open).toEqual({
			kind: "workspace",
			reason: "containing",
			workspace: workspace(
				aWorkspaceId("f0000000-0000-4000-8000-0000000000a1"),
				"/work/alpha",
				THIS_MACHINE,
			),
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
		// At midnight yesterday's Scratch becomes an ordinary Workspace and keeps its
		// id.
		const open = [
			workspace(
				aWorkspaceId("f0000000-0000-4000-8000-0000000000d0"),
				"/data/junk/20260922",
				THIS_MACHINE,
			),
			workspace(aWorkspaceId("today"), "/data/junk/20260923", THIS_MACHINE),
		];
		expect(
			routeOpen(
				"/elsewhere/f.ts",
				THIS_MACHINE,
				open,
				"local\tf0000000-0000-4000-8000-0000000000d0\tnone",
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: open[0] });
		expect(routeOpen("/elsewhere/f.ts", THIS_MACHINE, open)).toEqual({
			kind: "scratch",
			reason: "no-containing-workspace",
		});
	});

	it("goes to Scratch when no open Workspace contains the path", () => {
		const open = routeOpen("/elsewhere/notes.md", THIS_MACHINE, [
			workspace(
				aWorkspaceId("f0000000-0000-4000-8000-0000000000a1"),
				"/work/alpha",
				THIS_MACHINE,
			),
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

describe("two machines with the same root", () => {
	const both = [
		workspace(
			aWorkspaceId("f0000000-0000-4000-8000-00000000004e"),
			"/srv/app",
			THIS_MACHINE,
		),
		workspace(
			aWorkspaceId("f0000000-0000-4000-8000-00000000007e"),
			"/srv/app",
			machineOfHost("build-host"),
		),
	];

	it("routes a local path to the local Workspace", () => {
		expect(routeOpen("/srv/app/src/main.ts", THIS_MACHINE, both)).toEqual({
			kind: "workspace",
			reason: "containing",
			workspace: workspace(
				aWorkspaceId("f0000000-0000-4000-8000-00000000004e"),
				"/srv/app",
				THIS_MACHINE,
			),
		});
	});

	it("routes a path on the host to the Workspace on that host", () => {
		expect(
			routeOpen("/srv/app/src/main.ts", machineOfHost("build-host"), both),
		).toEqual({
			kind: "workspace",
			reason: "containing",
			workspace: workspace(
				aWorkspaceId("f0000000-0000-4000-8000-00000000007e"),
				"/srv/app",
				machineOfHost("build-host"),
			),
		});
	});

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

describe("an open that says which workbench it came from", () => {
	const alpha = workspace(
		aWorkspaceId("f0000000-0000-4000-8000-0000000000a1"),
		"/work/alpha",
		THIS_MACHINE,
	);
	const beta = workspace(
		aWorkspaceId("f0000000-0000-4000-8000-0000000000b1"),
		"/work/beta",
		THIS_MACHINE,
	);
	const open = [alpha, beta];
	const fromAlpha = "local\tf0000000-0000-4000-8000-0000000000a1\tnone";

	it("lands in that window even when no Workspace contains the path", () => {
		expect(routeOpen("/etc/hosts", THIS_MACHINE, open, fromAlpha)).toEqual({
			kind: "workspace",
			reason: "origin",
			workspace: alpha,
		});
	});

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
			aWorkspaceId("f0000000-0000-4000-8000-0000000000d1"),
			"/daily/today",
			THIS_MACHINE,
		);
		expect(
			routeOpen(
				"/work/alpha/f.ts",
				THIS_MACHINE,
				[...open, scratch],
				"local\tf0000000-0000-4000-8000-0000000000d1\tnone",
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: scratch });
	});

	it("falls through to the containing Workspace when the origin's window is gone", () => {
		expect(
			routeOpen(
				"/work/beta/x.ts",
				THIS_MACHINE,
				open,
				"local\tf0000000-0000-4000-8000-0000000000c1\tnone",
			),
		).toEqual({ kind: "workspace", reason: "containing", workspace: beta });
	});

	it("falls through to Scratch when the origin is gone and nothing contains the path", () => {
		expect(
			routeOpen(
				"/etc/hosts",
				THIS_MACHINE,
				open,
				"local\tf0000000-0000-4000-8000-0000000000c1\tnone",
			),
		).toEqual({
			kind: "scratch",
			reason: "no-containing-workspace",
		});
	});

	it("ignores an origin whose machine disagrees with the Workspace's", () => {
		expect(
			routeOpen(
				"/work/beta/x.ts",
				THIS_MACHINE,
				open,
				"ssh:build-host\tf0000000-0000-4000-8000-0000000000a1\tnone",
			),
		).toEqual({ kind: "workspace", reason: "containing", workspace: beta });
	});

	it("ignores an origin that is not the shape DevHub writes", () => {
		for (const malformed of [
			"",
			"local",
			"local\tf0000000-0000-4000-8000-0000000000a1",
			"local\tf0000000-0000-4000-8000-0000000000a1\tnone\textra",
			"\t\t",
		]) {
			expect(routeOpen("/etc/hosts", THIS_MACHINE, open, malformed)).toEqual({
				kind: "scratch",
				reason: "no-containing-workspace",
			});
		}
	});

	it("lands in a remote Workspace's window for a pane on that host", () => {
		const remote = workspace(
			aWorkspaceId("f0000000-0000-4000-8000-0000000000e1"),
			"/srv/app",
			machineOfHost("build-host"),
		);

		expect(
			routeOpen(
				"/etc/hosts",
				machineOfHost("build-host"),
				[alpha, remote],
				"ssh:build-host\tf0000000-0000-4000-8000-0000000000e1\tnone",
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: remote });
	});
});

describe("an open that came from an Agent's own pane", () => {
	const agent = "30000000-0000-4000-8000-0000000000a1";
	const alpha = workspace(
		aWorkspaceId("f0000000-0000-4000-8000-0000000000a1"),
		"/work/alpha",
		THIS_MACHINE,
		[agent],
	);
	const beta = workspace(
		aWorkspaceId("f0000000-0000-4000-8000-0000000000b1"),
		"/work/beta",
		THIS_MACHINE,
	);
	const open = [alpha, beta];
	const fromAgent = `local\tf0000000-0000-4000-8000-0000000000a1\t${agent}`;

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

	/** An Agent that has exited leaves its pane behind for a moment. */
	it("is an ordinary origin when the Agent it names is no longer running", () => {
		expect(
			routeOpen(
				"/etc/hosts",
				THIS_MACHINE,
				open,
				"local\tf0000000-0000-4000-8000-0000000000a1\tf0000000-0000-4000-8000-000000000090",
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: alpha });
	});

	it("is an ordinary origin when the Agent runs in a different Workspace", () => {
		expect(
			routeOpen(
				"/etc/hosts",
				THIS_MACHINE,
				[alpha, beta],
				`local\tf0000000-0000-4000-8000-0000000000b1\t${agent}`,
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: beta });
	});

	it("is an ordinary origin for a Workspace's own terminal", () => {
		expect(
			routeOpen(
				"/etc/hosts",
				THIS_MACHINE,
				open,
				"local\tf0000000-0000-4000-8000-0000000000a1\tnone",
			),
		).toEqual({ kind: "workspace", reason: "origin", workspace: alpha });
	});
});

describe("where a file link in a GUI Agent's conversation opens", () => {
	const agent = {
		workspaceId: aWorkspaceId("f0000000-0000-4000-8000-0000000000a1"),
		agentId: anAgentId("30000000-0000-4000-8000-000000000001"),
	};
	const alpha = workspace(
		aWorkspaceId("f0000000-0000-4000-8000-0000000000a1"),
		"/work/alpha",
		THIS_MACHINE,
		["30000000-0000-4000-8000-000000000001"],
	);
	const beta = workspace(
		aWorkspaceId("f0000000-0000-4000-8000-0000000000b1"),
		"/work/beta",
		THIS_MACHINE,
	);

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
			agentId: "30000000-0000-4000-8000-000000000001",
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
			agentId: "30000000-0000-4000-8000-000000000001",
		});
	});

	it("does not take a Workspace on another machine for the containing one", () => {
		const remote = workspace(
			aWorkspaceId("f0000000-0000-4000-8000-0000000000e1"),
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
				workspaceId: aWorkspaceId("f0000000-0000-4000-8000-0000000000e1"),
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
	const alpha = workspace(
		aWorkspaceId("f0000000-0000-4000-8000-0000000000a1"),
		"/work/alpha",
		THIS_MACHINE,
		["30000000-0000-4000-8000-0000000000a1"],
	);
	const beta = workspace(
		aWorkspaceId("f0000000-0000-4000-8000-0000000000b1"),
		"/work/beta",
		THIS_MACHINE,
	);
	const open = [alpha, beta];

	it("from a pane in another Workspace lands in the Workspace on screen", () => {
		expect(
			routeOpen(
				"/work/alpha/f.ts",
				THIS_MACHINE,
				open,
				"local\tf0000000-0000-4000-8000-0000000000a1\t30000000-0000-4000-8000-0000000000a1",
				aWorkspaceId("f0000000-0000-4000-8000-0000000000b1"),
			),
		).toEqual({ kind: "workspace", reason: "active", workspace: beta });
	});

	it("from a pane of the Workspace on screen keeps the rule for its own pane", () => {
		expect(
			routeOpen(
				"/work/beta/f.ts",
				THIS_MACHINE,
				open,
				"local\tf0000000-0000-4000-8000-0000000000a1\t30000000-0000-4000-8000-0000000000a1",
				aWorkspaceId("f0000000-0000-4000-8000-0000000000a1"),
			),
		).toEqual({
			kind: "workspace",
			reason: "origin-agent",
			workspace: alpha,
			agentId: "30000000-0000-4000-8000-0000000000a1",
		});
	});

	it("from a pane whose Workspace is closed still lands in the Workspace on screen", () => {
		expect(
			routeOpen(
				"/elsewhere/f.ts",
				THIS_MACHINE,
				open,
				"local\tf0000000-0000-4000-8000-0000000000c1\tnone",
				aWorkspaceId("f0000000-0000-4000-8000-0000000000b1"),
			),
		).toEqual({ kind: "workspace", reason: "active", workspace: beta });
	});

	it("never crosses machines: a path on another computer is not the active one's", () => {
		const remote = workspace(
			aWorkspaceId("f0000000-0000-4000-8000-0000000000e1"),
			"/srv/app",
			machineOfHost("build-host"),
		);
		expect(
			routeOpen(
				"/work/alpha/f.ts",
				THIS_MACHINE,
				[alpha, remote],
				"local\tf0000000-0000-4000-8000-0000000000a1\tnone",
				aWorkspaceId("f0000000-0000-4000-8000-0000000000e1"),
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
				aWorkspaceId("f0000000-0000-4000-8000-0000000000b1"),
			),
		).toEqual({ kind: "workspace", reason: "containing", workspace: alpha });
		expect(
			routeOpen(
				"/elsewhere/f.ts",
				THIS_MACHINE,
				open,
				undefined,
				aWorkspaceId("f0000000-0000-4000-8000-0000000000b1"),
			),
		).toEqual({ kind: "scratch", reason: "no-containing-workspace" });
	});
});

describe("askingAgent", () => {
	it("names the Agent whose pane an open came from: its act, which takes no keyboard", () => {
		expect(
			askingAgent(
				"local\tf0000000-0000-4000-8000-000000000001\t30000000-0000-4000-8000-000000000001",
			),
		).toBe("30000000-0000-4000-8000-000000000001");
		expect(
			askingAgent("local\tf0000000-0000-4000-8000-000000000001\tnone"),
		).toBeUndefined();
		expect(askingAgent(undefined)).toBeUndefined();
		expect(askingAgent("garbled")).toBeUndefined();
	});
});
