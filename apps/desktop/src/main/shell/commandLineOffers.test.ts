/**
 * What the command line offers and what it runs are one table
 * (`docs/keybindings.md` "The command line"), DevHub's side: with a
 * terminal, a browser or an Agent in view, each command offered (not drawn
 * disabled) does something there. The Editor's names are
 * `editor/page/lineOffers.test.ts`'s.
 */

import { anAgentId } from "../../model/ids.testKit.js";
import { browserWith } from "../../model/browserChrome.testKit.js";
import { expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { whoRuns } from "../../model/commandLine.js";
import {
	commandLineEntries,
	commandLineTable,
	exCommand,
} from "../../model/commandLineEntries.js";
import { AgentProfile } from "../../model/agentProfile.js";
import {
	agentId,
	agentProfileId,
	workspaceId as idOf,
} from "../../model/ids.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { PANE_EX } from "../../model/paneCommands.js";
import { scratchModel, wireOf } from "../../model/workspaces.testKit.js";
import { resolveChord } from "./chords.js";
import { CommandLine, type CommandLinePorts } from "./commandLine.js";
import type { ChordHost } from "./keyboard.js";
import { quietNotices } from "./notices.testKit.js";

const AGENT = anAgentId("550e8400-e29b-41d4-a716-4466554400b1");

/** What is in view, of one Workspace with an Agent, the keys in its panes: a page, or the Agent. */
const view = (
	of: "panes" | "agent",
	more: Partial<AppSnapshotWire> = {},
): AppSnapshotWire => {
	const model = scratchModel();
	const workspaceId = model.snapshot().scratchWorkspaceId;
	addRunningAgent(
		model,
		idOf(workspaceId),
		agentId(AGENT),
		AgentProfile.create(agentProfileId("codex"), "Codex", "codex", "codex"),
	);
	return {
		...wireOf(model),
		selection: {
			context:
				of === "agent"
					? { kind: "agent", agentId: AGENT }
					: { kind: "workspace", workspaceId },
		},
		keysInPanes: true,
		...more,
	};
};

const PLACES = {
	"a terminal": view("panes"),
	"a browser": view("panes", {
		browser: browserWith({ canGoBack: true, canGoForward: true }, 2),
	}),
	"an Agent pane": view("agent"),
};

it.each(Object.entries(PLACES))(
	"%s in view, a line runs every command it offers",
	async (_place, snapshot) => {
		const entries = commandLineEntries({
			bindings: [],
			available: (id) => resolveChord(id, snapshot) !== undefined,
		});
		// With no Editor: its commands that are every pane's.
		const table = commandLineTable(
			entries,
			Object.keys(PANE_EX).map((name) =>
				exCommand({ name, title: name, english: name }, false),
			),
		);
		const ran = vi.fn(() => true);
		const keys = new Proxy({ snapshot: () => snapshot } as ChordHost, {
			get: (own, name) => Reflect.get(own, name) ?? ran,
		});
		const line = new CommandLine(
			fakeOf<CommandLinePorts>("CommandLinePorts", {
				notices: quietNotices(),
				keys: () => keys,
				panes: {
					run: ran,
					service: () => ({ run: () => Promise.resolve() }),
				},
			}),
		);
		const now = {
			entries,
			workspaceId: undefined,
			taskId: undefined,
			agentId: undefined,
		};
		const offered = table.all().filter((one) => one.disabled !== true);
		expect(offered.length).toBeGreaterThan(40);
		for (const { name } of offered) {
			// A family of commands: what follows it names one.
			if (name === "pane" || name === "term") continue;
			const who = whoRuns(table, name, false);
			expect(who, name).toMatchObject({ kind: "devhub" });
			const run = who.kind === "devhub" ? (who.line ?? name) : name;
			ran.mockClear();
			expect(await line.run(now, run), name).toBeUndefined();
			expect(ran, name).toHaveBeenCalled();
		}
	},
);
