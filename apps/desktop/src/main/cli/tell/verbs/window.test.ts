/**
 * `devhub --tell command list|run|focus|notify`: the window acted on from a
 * command line, which opens no picker in it.
 */

import { describe, expect, it } from "vitest";
import { COMMANDS } from "../../../../model/commands.js";
import {
	coordinator,
	setup,
	viaSocket,
	orchestrated,
} from "../service.testKit.js";

describe("command list, run, focus and notify", () => {
	it("lists and runs command-line commands, refusing unknown ones", async () => {
		const { service, ports } = setup();
		expect(
			(await service.run({ verb: "command-list" }, undefined)).message,
		).toContain("next_agent  Navigate: Next agent");
		await service.run(
			{ verb: "run", command: "refresh_repositories" },
			undefined,
		);
		expect(ports.calls).toEqual(["run refresh_repositories"]);
		// One that moves the window's selection is not a command line's to run.
		await expect(
			service.run({ verb: "run", command: "next_agent" }, undefined),
		).rejects.toThrow(/DevHub のウインドウの表示やキーボードの位置を変える/u);
		expect(ports.calls).toEqual(["run refresh_repositories"]);
		await expect(
			service.run({ verb: "run", command: "format_disk" }, undefined),
		).rejects.toThrow(/コマンド "format_disk" はありません/);
	});

	it("focuses an agent or a workspace, and notifies", async () => {
		const { service, ports } = setup();
		await service.run({ verb: "focus", target: "Coordinator" }, undefined);
		await service.run({ verb: "focus", target: "scratch" }, undefined);
		await service.run({ verb: "notify", text: "done" }, undefined);
		expect(ports.calls).toEqual([
			"focus-agent bbbb2222-0000",
			"focus-workspace scratch-id",
			"notify done",
		]);
	});
});

describe("no --tell call opens a picker", () => {
	it("refuses a command-line command that would put a picker or a question up, naming the command to use", async () => {
		const { service, ports } = setup();
		const commands = ports.commands.bind(ports);
		ports.commands = () => [
			...commands(),
			...COMMANDS.filter((command) =>
				[
					"add_agent",
					"open_issue_picker",
					"rename_selection",
					"close_workspace",
					"import_from_browser",
					"register_secret",
					"migrate_secrets",
				].includes(command.id),
			).map((command) => ({
				id: command.id,
				label: command.title,
				category: command.category,
				available: true,
			})),
		];
		await expect(
			viaSocket(service, ["run", "add_agent"], coordinator),
		).rejects.toThrow(
			/DevHub のウインドウで選択や質問を出すもので、コマンドラインからはしません。agent new/u,
		);
		await expect(
			viaSocket(service, ["run", "open_issue_picker"], coordinator),
		).rejects.toThrow(/issue assign <url> … を使ってください/u);
		await expect(
			viaSocket(service, ["run", "rename_selection"], coordinator),
		).rejects.toThrow(
			/エージェントなら agent rename <a> <name>、画面のタブなら pane tab rename <name>/u,
		);
		await expect(
			viaSocket(service, ["run", "close_workspace"], coordinator),
		).rejects.toThrow(/DevHub のウインドウで選択や質問を出すもので/u);
		// The person's own browser's cookies and passwords: never an Agent's to bring in.
		await expect(
			viaSocket(service, ["run", "import_from_browser"], coordinator),
		).rejects.toThrow(
			/Cookie とパスワードの取り込みは、マスター本人が DevHub でプロファイルとサイトを選び/u,
		);
		// DevHub's secret store: the person's, from the window or a terminal.
		await expect(
			viaSocket(service, ["run", "register_secret"], coordinator),
		).rejects.toThrow(
			/シークレットの保存先を変えるもので、マスター本人が DevHub のウインドウで実行します。.*secrets set <参照>/u,
		);
		await expect(
			viaSocket(service, ["run", "migrate_secrets"], coordinator),
		).rejects.toThrow(/マスター本人が.*secrets migrate を実行/u);
		expect(ports.calls.filter((call) => call.startsWith("run "))).toEqual([]);
		// One that neither asks nor moves anything still runs.
		await viaSocket(service, ["run", "refresh_repositories"], coordinator);
		expect(ports.calls).toContain("run refresh_repositories");
	});

	it("knows every command-line command that asks in the window", () => {
		// The commands whose chord opens a sheet or a confirmation: a new one
		// of those has to be added to the refusals, or `run` would open it.
		const asking = [
			"add_workspace",
			"add_agent",
			"open_issue_picker",
			"open_tab_picker",
			"send_agent_action",
			"rename_selection",
			"close_selection",
			"close_workspace",
			"restart_agent",
			"open_recently_closed",
			"attach_container",
			"detach_container",
			"reopen_in_container",
			"open_container_terminal",
			"preview_color_theme",
			"show_chord_help",
			"open_command_line",
			"import_from_browser",
		];
		const ids = COMMANDS.map((command) => command.id as string);
		for (const id of asking) expect(ids).toContain(id);
	});
});

describe("focus of what is neither an agent nor a workspace", () => {
	it("says why it is no agent and why it is no workspace", async () => {
		const { service } = setup();
		const refused = service.run({ verb: "focus", target: "nobody" }, undefined);
		await expect(refused).rejects.toThrow(
			/エージェントはいません.*\n.*workspace list/u,
		);
	});
});

describe("focus orchestrator", () => {
	it("focuses the Orchestrator screen only on 'focus orchestrator'", async () => {
		const { service, ports } = orchestrated();
		await viaSocket(service, ["board"], undefined);
		await viaSocket(service, ["orchestrator", "status"], undefined);
		expect(ports.focusedOrchestrator).toBe(false);
		await viaSocket(service, ["focus", "orchestrator"], undefined);
		expect(ports.focusedOrchestrator).toBe(true);
	});
});
