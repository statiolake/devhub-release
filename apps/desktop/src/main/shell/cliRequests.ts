/**
 * What the `devhub` command asks of DevHub beside opening something
 * (`cliOpens.ts`) and `--tell` (`cli/tell/`): an Agent in the Workspace it is
 * run in, a program in that Workspace's toolchain, this Mac's clipboard, the
 * version, and one reading of DevHub's own cost.
 */

import { NEW_AGENT_LABEL } from "../../model/agentProfile.js";
import { TERMINAL } from "../../model/configTables/terminal.js";
import {
	noSuchProfileWords,
	settingsProfile,
} from "../../model/configuredProfiles.js";
import type { MachineId } from "../../model/machineId.js";
import type { Socket } from "node:net";

import type { Config } from "../../model/config.js";
import type { AppModel } from "../../model/appModel.js";
import type { LateServices } from "./lateServices.js";
import type { AskedAgents } from "./askedAgent.js";
import type { CliTell } from "./tell/cliTell.js";
import { openedTerminalNote } from "../cli/tell/caller.js";
import {
	notThePersonsRefusal,
	type PersonGives,
	provesPerson,
} from "../../model/personGives.js";
import type { DevhubCommands } from "./devhubCommands.js";
import type { RepositoryStatusWatcher } from "./repositoryStatus.js";
import type { Notices } from "./notices.js";
import { Refusal } from "../../model/refusal.js";
import { devhubProduct } from "../product.js";
import { shellWindow } from "./shellWindow.js";
import { CancellationToken } from "../terminal/ports.js";
import { OperationDeadline } from "../terminal/command.js";
import { metricsReport } from "../diagnostics/metrics.js";
import { activityCounters } from "../diagnostics/counters.js";
import {
	liveRuntimes,
	runtimeById,
	toolchainFor,
} from "../runtime/registry.js";
import { reconcileRounds } from "../diagnostics/rounds.js";
import { canonicalise } from "../cli/canonical.js";
import { OPEN_THE_FOLDER, workspaceRootFor } from "../cli/resolve.js";
import { rootsOn, openWorkspaceAt } from "./openNamed.js";
import { agentProfileId } from "../../model/ids.js";
import type { ControlRequest } from "../cli/protocol.js";
import type {
	ToolchainConnection,
	AskingCommand,
	ControlHandlers,
} from "../cli/controlServer.js";
import { STARTS_AN_AGENT } from "../cli/tell/verbs/agentStart.js";
import type { Panes } from "./panes.js";
import { toolchainTargetFor, runToolchain } from "../cli/toolchainRun.js";
import { electron } from "../electron.js";
import { clipboardText, putClipboardText } from "./clipboardText.js";
import { settingsPath } from "../../model/menuPath.js";
import { isThisMachine } from "../../model/machineId.js";

/**
 * How long `--metrics` waits for tmux to list its clients: a reading must come
 * back even when tmux is the thing that is wedged. A list that did not come
 * fails the reading, for without it the reading would say "no clients".
 */
const METRICS_CLIENT_TIMEOUT_MS = 2_000;

/** `devhub --agent <profile> -- <args>`, held to the person. */
const GIVES_ARGUMENTS: PersonGives = {
	what: "始めるエージェントの CLI に引数を渡す",
	where: `その引数を持つプロファイルを設定に作り、ウインドウの「${NEW_AGENT_LABEL}」`,
	anyone:
		"引数のない devhub --agent <profile> は、ここからでもそのまま使えます。",
};

export interface CliRequestsPorts {
	readonly config: () => Config;
	readonly model: () => AppModel;
	readonly services: LateServices;
	readonly askedAgents: () => Pick<AskedAgents, "ask">;
	readonly cliTell: () => Pick<CliTell, "caller" | "run">;
	readonly panes: () => Pick<Panes, "free">;
	readonly commands: DevhubCommands;
	readonly repositoryStatus: () => RepositoryStatusWatcher;
	readonly notices: Notices;
	readonly bringToFront: () => void;
}

function agentNewLine(profile: string): string {
	return `devhub --tell agent new --workspace <w> --profile ${profile} --unmanaged`;
}

export class CliRequests
	implements
		Pick<
			ControlHandlers,
			| "addAgent"
			| "version"
			| "metrics"
			| "clipboardWrite"
			| "clipboardRead"
			| "toolchain"
		>
{
	readonly #ports: CliRequestsPorts;

	constructor(ports: CliRequestsPorts) {
		this.#ports = ports;
	}

	clipboardWrite(text: string): Promise<void> {
		return putClipboardText(text);
	}

	async clipboardRead(machine: MachineId): Promise<string> {
		if (
			!isThisMachine(machine) &&
			!this.#ports.config().terminal.remote_clipboard_read
		) {
			const row = TERMINAL.keys.remote_clipboard_read.row.label;
			throw new Refusal(
				"ホストから DevHub のあるマシンのクリップボードを読むのはオフです ([terminal] remote_clipboard_read = false)",
				`${row}はオフです。使うには、${settingsPath("Terminal", row)} をオンにしてください。`,
			);
		}
		return clipboardText();
	}

	/**
	 * Read from the running app rather than from the launcher, because a version
	 * read anywhere else is the version of something else.
	 */
	version(): Promise<string> {
		const { commit } = devhubProduct();
		return Promise.resolve(
			[
				`DevHub ${electron.app.getVersion()}`,
				commit ??
					"コミットなし: この DevHub はソースのチェックアウトからビルドしました",
			].join("\n"),
		);
	}

	/** Taken here: this object has both halves the reading joins (`diagnostics/metrics.ts`). */
	async metrics(): Promise<string> {
		const document = shellWindow().window.webContents;
		const views = [
			{
				pid: document.getOSProcessId(),
				id: document.id,
				surfaceKey: "chrome:shell",
				onScreen: true,
			},
		];
		const cpu = process.cpuUsage();
		// A terminal DevHub cannot reach has no clients to report, which is a
		// different sentence from "none are attached" only to a reader who has
		// one. Anything else the runtime says goes up: a socket that will not
		// answer is a fact about DevHub, and `--metrics` is where facts about
		// DevHub are read.
		const localTmux = await this.#ports.services.terminals.local();
		const terminalClients = localTmux.adapterAvailable
			? await localTmux.server.listClients(
					new CancellationToken(),
					OperationDeadline.in(METRICS_CLIENT_TIMEOUT_MS),
				)
			: [];
		return JSON.stringify(
			metricsReport({
				takenAt: Date.now(),
				uptimeMs: Math.round(process.uptime() * 1000),
				titleBar: shellWindow().titleBar,
				mainProcessCpu: {
					userMs: Math.round(cpu.user / 1000),
					systemMs: Math.round(cpu.system / 1000),
				},
				processMetrics: electron.app.getAppMetrics(),
				views,
				counters: activityCounters.read(),
				terminalClients,
				runtimes: liveRuntimes().map((runtime) => runtime.reading()),
				terminalLauncher: this.#ports.commands.statuses(),
				pendingSweeps: this.#ports.services.sweeper.pending,
				repositoryRounds: this.#ports.repositoryStatus().rounds(),
				notices: this.#ports.notices.journal.reading(),
				roundsLastMinute: (id) => reconcileRounds.lastMinute(id),
			}),
			null,
			2,
		);
	}

	/**
	 * `devhub --agent <profile> -- <args>`, in the Workspace that contains the
	 * *current directory*, by the same ancestor walk a file uses; who may start
	 * what is `docs/devhub-cli.md`'s ("Starting an Agent has one rule"). `args`
	 * may be what lets the vendor's CLI do more, so they are taken only from who
	 * is known to be the person (`model/personGives.ts`).
	 */
	async addAgent(
		request: Extract<ControlRequest, { kind: "add-agent" }>,
		machine: MachineId,
		asker: AskingCommand,
		connection: Socket | undefined,
	): Promise<string> {
		const { profileId, args, cwd } = request;
		const caller = await this.#ports.cliTell().caller({
			origin: request.origin,
			machine,
			asker,
			connection,
		});
		const byAgent = caller.agentId !== undefined;
		if (args.length > 0 && byAgent)
			throw new Refusal(
				`エージェントは、始めるエージェントの CLI に引数を渡せません。何も始めていません。引数なしで始めてください: ${agentNewLine(profileId)} (モデルは --model <m> で選べます)。ほかの引数が要るなら、マスターに頼んでください。${openedTerminalNote(caller)}`,
			);
		if (args.length > 0 && !provesPerson(caller.proof))
			throw new Refusal(notThePersonsRefusal(GIVES_ARGUMENTS, caller.proof));
		// Here rather than in the resolver: a name that is not in the config is a
		// typo on a command line, and the person needs to be told which names there
		// are.
		const config = this.#ports.config();
		if (settingsProfile(config, profileId) === undefined)
			throw new Refusal(noSuchProfileWords(profileId, config.agent_profiles));
		const here = await canonicalise(runtimeById(machine), cwd);
		const root = workspaceRootFor(
			here.path,
			rootsOn(this.#ports.model(), machine),
		);
		if (root === undefined) {
			throw new Refusal(
				`${here.path} は開いている DevHub のワークスペースの中にありません。エージェントにはワークスペースが要るので、${OPEN_THE_FOLDER}`,
			);
		}
		const workspace = openWorkspaceAt(this.#ports.model(), { machine, root });
		if (byAgent) {
			try {
				const answer = await this.#ports.cliTell().run(
					{
						verb: "agent-new",
						workspace: workspace.id,
						profile: profileId,
						managed: false,
					},
					caller,
				);
				return answer.message;
			} catch (failure: unknown) {
				if (!(failure instanceof Refusal)) throw failure;
				throw new Refusal(
					`${failure.message}\nエージェントが実行した devhub --agent は、${agentNewLine("<profile>")} と同じ開始です。ほかの指定が要るなら、それに足して始めてください。`,
				);
			}
		}
		await this.#ports.panes().free(workspace.id, STARTS_AN_AGENT, asker);
		const agent = await this.#ports.askedAgents().ask(
			{
				workspaceId: workspace.id,
				profileId: agentProfileId(profileId),
				extraArgs: args,
			},
			undefined,
			undefined,
			asker.held,
		);
		this.#ports.bringToFront();
		await agent.started;
		return `${this.#ports.model().agentCalled(agent.id)} が ${root} のワークスペースで動いています。`;
	}

	async toolchain(
		request: Extract<ControlRequest, { kind: "toolchain" }>,
		connection: ToolchainConnection,
		machine: MachineId,
	): Promise<number> {
		const here = await canonicalise(runtimeById(machine), request.cwd);
		const target = await toolchainTargetFor(
			here.path,
			rootsOn(this.#ports.model(), machine),
			(root) =>
				toolchainFor(openWorkspaceAt(this.#ports.model(), { machine, root })),
		);
		return runToolchain(request, target, connection, () => {
			const { port1, port2 } = new electron.MessageChannelMain();
			return { port1, port2 };
		});
	}
}
