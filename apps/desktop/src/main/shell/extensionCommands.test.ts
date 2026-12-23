/**
 * An extension's command run from where it is named (`extensionCommands.ts`):
 * the Workspace it goes to, and what is refused before the broker is asked.
 * What the broker does with one is `extensionHosts/hosts.test.ts`'s.
 */

import { taskId } from "../../model/orchestrationIds.js";
import { describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import { scratchModel, wireOf } from "../../model/workspaces.testKit.js";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import type { ExtensionCommand } from "../../model/keybindings.js";
import { ExtensionCommands } from "./extensionCommands.js";
import type { ExtensionCommandsPorts } from "./extensionCommands.js";
import type { ChordHost } from "./keyboard.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

const W = "550e8400-e29b-41d4-a716-446655440001";
const REVIEW = "alice/review-relay";
/** Scratch alone, and the Orchestrator's row selected: no Workspace in view. */
const NOTHING_IN_VIEW: AppSnapshotWire = {
	...wireOf(scratchModel()),
	selection: { context: { kind: "orchestrator" } },
};

function world() {
	const said: BoardNotice[] = [];
	const runCommand = vi.fn(async () => undefined);
	const pageShown = vi.fn(async () => undefined);
	const enabled = [
		{
			repository: REVIEW,
			manifest: {
				command: {
					fileTree: [{ id: "diff", title: "差分" }],
					task: [{ id: "open", title: "開く" }],
				},
			},
		},
	] as unknown as readonly BrokerExtension[];
	let keysDown = 0;
	const keys: Pick<ChordHost, "snapshot"> = {
		snapshot: () => NOTHING_IN_VIEW,
	};
	const commands = new ExtensionCommands({
		extensions: { enabled },
		hosts: () => ({ runCommand }),
		pagesShown: { pageShown },
		notices: noticesInto(said),
		model: () => ({ selectedWorkspaceId: () => undefined }),
		snapshot: () => NOTHING_IN_VIEW,
		keys: () => keys as ChordHost,
		tasks: () => ({ task: () => undefined }),
		orchestrator: () =>
			fakeOf<ReturnType<ExtensionCommandsPorts["orchestrator"]>>(
				"OrchestratorService",
				{},
			),
		act: () => {
			let now = keysDown;
			return {
				theirs: () => now === keysDown,
				answered: () => {
					now = keysDown;
				},
			};
		},
	});
	return {
		commands,
		runCommand,
		pageShown,
		said,
		press: () => {
			keysDown += 1;
		},
	};
}

describe("what an extension asks", () => {
	it("is of the person's act while the command they ran is running and they pressed nothing since", async () => {
		let end = (): void => undefined;
		const { commands, runCommand, press } = world();
		runCommand.mockImplementation(
			() =>
				new Promise((resolve) => {
					end = () => {
						resolve(undefined);
					};
				}),
		);
		// By a timer of its own: nobody ran anything.
		expect(commands.actOf(REVIEW).theirs()).toBe(false);

		press();
		const ran = commands.runCommandFromEditor(W, `ext:${REVIEW}:diff`, []);
		expect(commands.actOf(REVIEW).theirs()).toBe(true);
		expect(commands.actOf("someone/else").theirs()).toBe(false);
		// They typed the answer: the next question is of that.
		press();
		commands.actOf(REVIEW).answered();
		expect(commands.actOf(REVIEW).theirs()).toBe(true);
		// They went on to something else while it runs.
		press();
		expect(commands.actOf(REVIEW).theirs()).toBe(false);

		end();
		await ran;
		press();
		commands.actOf(REVIEW).answered();
		expect(commands.actOf(REVIEW).theirs()).toBe(false);
	});
});

describe("a command a key bound in an Editor names", () => {
	it("goes to the broker for that Editor's Workspace, with its words", async () => {
		const { commands, runCommand } = world();
		await commands.runCommandFromEditor(W, `ext:${REVIEW}:diff`, ["HEAD"]);
		expect(runCommand).toHaveBeenCalledExactlyOnceWith(
			W,
			REVIEW,
			"diff",
			undefined,
			["HEAD"],
		);
	});

	it("is refused with no Workspace in view, and one DevHub has none of", async () => {
		const { commands, runCommand } = world();
		await expect(
			commands.runCommandFromEditor(undefined, `ext:${REVIEW}:diff`, []),
		).rejects.toThrow("表示中のワークスペースがありません");
		await expect(
			commands.runCommandFromEditor(W, "no_such_command", []),
		).rejects.toThrow("DevHub のコマンドではありません");
		expect(runCommand).not.toHaveBeenCalled();
	});

	it("shows an extension's page in the Editor's own Workspace", async () => {
		const { commands, pageShown } = world();
		await commands.runCommandFromEditor(W, `show_page:${REVIEW}`, []);
		expect(pageShown).toHaveBeenCalledExactlyOnceWith(W, REVIEW);
	});
});

describe("a command a key names", () => {
	it("says why nothing runs when no Workspace is in view", () => {
		const { commands, runCommand, said } = world();
		commands.runBoundExtensionCommand(
			{ repository: REVIEW, id: "diff" } as ExtensionCommand,
			[],
		);
		expect(runCommand).not.toHaveBeenCalled();
		expect(said).toHaveLength(1);
	});
});

describe("an entry of a file tree", () => {
	const context = {
		fileTree: { root: "/home/user/app", paths: ["/home/user/app/a.ts"] },
	};

	it("is run with the paths it was chosen on", async () => {
		const { commands, runCommand } = world();
		await commands.runFileTreeCommand(W, REVIEW, "diff", context);
		expect(runCommand).toHaveBeenCalledExactlyOnceWith(
			W,
			REVIEW,
			"diff",
			context,
		);
	});

	it("is never run when no enabled extension has it", async () => {
		const { commands, runCommand } = world();
		await expect(
			commands.runFileTreeCommand(W, REVIEW, "gone", context),
		).rejects.toThrow("gone");
		expect(runCommand).not.toHaveBeenCalled();
	});
});

describe("an entry of a task", () => {
	it("is refused for a task that is gone", async () => {
		const { commands } = world();
		await expect(
			commands.runTaskCommand(taskId(7), REVIEW, "open"),
		).rejects.toThrow("#7");
	});
});
