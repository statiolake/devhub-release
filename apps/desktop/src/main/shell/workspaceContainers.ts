/**
 * A Workspace's container as the person and an extension choose it: attached
 * from the running ones, brought up from the folder's `devcontainer.json`,
 * remembered when DevHub started it and stopped with the Workspace when its
 * definition says so (`docs/container-workspaces.md`).
 *
 * What the machine's `docker` is asked, and the one path that makes an
 * attachment, are `containers.ts`'s and `runtime/devcontainer.ts`'s. Here are
 * the questions to the person, the writing of the attachment
 * (`set_workspace_container`), and what is said of a failure or of a build
 * under way.
 */

import { commandTitle } from "../../model/commands.js";
import { machineIdOf } from "../../model/machineId.js";
import {
	abbreviateHome,
	type WorkspaceLocation,
} from "../../model/location.js";
import {
	workspaceId as parseWorkspaceId,
	type WorkspaceId,
} from "../../model/ids.js";
import {
	containerAttachment,
	sameContainerRef,
	type ContainerAttachment,
} from "../../model/container.js";
import type { ContainerRef } from "../../../../../packages/extension-api/devhub.js";
import type { Workspace } from "../../model/workspace.js";
import type { UserIntent } from "../../model/intents.js";
import {
	containerRefShown,
	type ContainerStarted,
	type DockerOnMachine,
} from "../runtime/container.js";
import type { InspectedContainer } from "../runtime/dockerJson.js";
import type { Runtime } from "../runtime/runtime.js";
import {
	applyShutdownAction,
	DEV_CONTAINER_PLACES,
	devContainerConfigsIn,
	type DefinitionReach,
	type HostReach,
	reopenInContainer,
} from "../runtime/devcontainer.js";
import type { FactWire, ReachWire } from "../../ipc/facts.js";
import { reachLines } from "../../model/reachLines.js";
import { containerBuildLogPath } from "../runtime/buildLog.js";
import { PortFailure, portFailure } from "../terminal/ports.js";
import type { ChordEffects } from "./keyboard.js";
import {
	choiceDetail,
	containerTerminalWindow,
	listAttachable,
	refFor,
	verifiedAttachment,
} from "./containers.js";
import type { FolderTrust } from "../trust/folderTrust.js";
import { errorWireAt, reasonOf, withReason } from "../../model/failure.js";
import type { Questions } from "../questions/questions.js";
import { dockerFor, runtimeFor, toolchainFor } from "../runtime/registry.js";
import { joined } from "../../model/japaneseSpacing.js";
import { machineCalled } from "../../model/machineName.js";
import { noticeOf, type Notices } from "./notices.js";
import type { AppModel } from "../../model/appModel.js";
import { bothRead, Refusal } from "../../model/refusal.js";

export interface ContainersPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** An intent DevHub itself raises: one that fails is said there. */
	readonly dispatchOwn: (intent: UserIntent) => void;
	readonly notices: Notices;
	readonly questions: Pick<Questions, "act" | "pick">;
	/** The person's trust in a folder, once it has been read. */
	readonly folderTrust: () => Pick<FolderTrust, "trustOf" | "askFolder">;
	/** This profile's user-data directory, where a build's log is written. */
	readonly userDataPath: string;
}

/**
 * What each `HostReach` is called, in the order they are told: what is run
 * and what the container is given first, then what DevHub cannot read, then the
 * rest.
 */
const REACH_WORDS: Readonly<
	Record<HostReach["what"], Pick<FactWire, "label" | "note">>
> = {
	command: { label: "先に実行するコマンド" },
	mount: { label: "コンテナに入れるもの" },
	privilege: { label: "コンテナに与える権限" },
	argument: { label: "Docker にそのまま渡す引数" },
	compose: {
		label: "Compose ファイル",
		note: "中のフォルダと権限の指定は DevHub では読み取れません",
	},
	feature: {
		label: "features",
		note: "それぞれが足す権限などは DevHub では読み取れません",
	},
	context: { label: "イメージの元にするフォルダとファイル" },
	port: { label: "公開するポート" },
	variable: { label: "読み取る環境変数" },
};

/** What a build runs and reaches on its machine. */
function reachSaid(
	reach: DefinitionReach,
	{ machine }: DockerOnMachine,
): ReachWire {
	const where = machineCalled(machine.names, "");
	if (reach.kind === "unread")
		return {
			says: `定義を JSON として読めないため、${joined(where, "で")}何を実行し、どのフォルダや権限を使うかはわかりません。`,
			facts: [],
		};
	const facts = (Object.keys(REACH_WORDS) as HostReach["what"][]).flatMap(
		(what) => {
			const values = reach.reaches
				.filter((one) => one.what === what)
				.map((one) => one.value);
			return values.length === 0 ? [] : [{ ...REACH_WORDS[what], values }];
		},
	);
	return {
		says: `コンテナの外（${where}）で使うもの: このフォルダとそのリポジトリ${facts.length === 0 ? "だけ" : "のほか、次のとおり"}。`,
		facts,
		besides: "ベースイメージが自分で足す指定は、ここには出ません。",
		...(facts.length === 0 ? { quiet: true } : {}),
	};
}

/** The first of `values`, and how many more there are. */
function someOf(values: readonly string[], most = 10): string[] {
	return values.length <= most
		? [...values]
		: [...values.slice(0, most), `ほか ${String(values.length - most)} 件`];
}

/** The Workspaces' containers. */
export class Containers {
	readonly #ports: ContainersPorts;

	constructor(ports: ContainersPorts) {
		this.#ports = ports;
	}

	/** The commands carried out here (`chords.ts`): rows of the keys' table. */
	readonly commandActs = {
		"attach-container": ({ workspaceId }) =>
			this.chooseWorkspaceContainer(workspaceId),
		"reopen-in-container": ({ workspaceId }) =>
			this.reopenWorkspaceInContainer(workspaceId),
	} satisfies Partial<ChordEffects>;

	/**
	 * `DevHub: Attach Container…`: the running containers on the Workspace's
	 * machine in the quick pick, those that mount its folder choosable and
	 * the others listed with the reason, and the chosen one attached
	 * (`main/shell/containers.ts`). A failure to list or attach is said, never
	 * an empty pick.
	 */
	async chooseWorkspaceContainer(workspaceId: string): Promise<void> {
		const act = this.#ports.questions.act();
		const workspace = this.#containerWorkspace(workspaceId);
		if (workspace === undefined) return;
		const { location } = workspace;
		try {
			const docker = await dockerFor(location);
			const home = await runtimeFor(location).home();
			const choices = await listAttachable(docker, {
				folder: location.path,
				home,
				current: workspace.container,
			});
			if (choices.length === 0) {
				throw portFailure("unavailable", {
					reason: bothRead(
						`${docker.machineShown("に")}実行中のコンテナがありません。コンテナを起動してから、もう一度実行してください。`,
					),
				});
			}
			const chosen = await this.#ports.questions.pick({
				act,
				title: "コンテナに接続",
				question: `${abbreviateHome(location.path, home)} のツールチェーンにするコンテナは？`,
				rows: choices.map((choice) => ({
					word: choice.id,
					label: choice.name,
					detail: choiceDetail(choice),
					...(choice.unavailable === undefined
						? {}
						: { unavailable: choice.unavailable }),
				})),
			});
			const choice = choices.find((one) => one.id === chosen);
			if (choice === undefined) return;
			const ref = await refFor(docker, choice, location.path);
			await this.#setContainer(workspace.id, {
				docker,
				location,
				home,
				ref,
			});
		} catch (error: unknown) {
			this.publishContainerFailure(error);
		}
	}

	/**
	 * `DevHub: Reopen in Container`: the folder's dev container from its
	 * `devcontainer.json` (`main/runtime/devcontainer.ts`), chosen in the
	 * quick pick when the folder has several. Found by its labels and started,
	 * or built by `devcontainer up` after the person said yes, with a standing
	 * condition naming the build log while it builds, in a trusted folder only
	 * (`#trustToBuild`); then attached through
	 * the one path every attachment takes (`verifiedAttachment`).
	 */
	async reopenWorkspaceInContainer(workspaceId: string): Promise<void> {
		const act = this.#ports.questions.act();
		const workspace = this.#containerWorkspace(workspaceId);
		if (workspace === undefined) return;
		const { location } = workspace;
		const condition = `devcontainer-build:${workspace.id}`;
		try {
			const machine = runtimeFor(location);
			const docker = await dockerFor(location);
			const home = await machine.home();
			const folder = abbreviateHome(location.path, home);
			const configs = await devContainerConfigsIn(machine, location.path);
			if (configs.length === 0) {
				throw portFailure("unavailable", {
					reason: bothRead(
						`${folder} には devcontainer.json（${DEV_CONTAINER_PLACES}）がありません。代わりに「コンテナをアタッチ…」で実行中のコンテナを選んでください。`,
					),
				});
			}
			const configFile =
				configs.length === 1
					? configs[0]
					: await this.#ports.questions.pick({
							act,
							title: commandTitle("reopen_in_container"),
							question: `${folder} のどの定義を使いますか？`,
							rows: configs.map((config) => ({
								word: config,
								label: abbreviateHome(config, home),
								detail: "",
							})),
						});
			if (configFile === undefined) return;
			const outcome = await reopenInContainer({
				machine,
				docker,
				folder: location.path,
				configFile,
				logPath: containerBuildLogPath(this.#ports.userDataPath, {
					machine: machine.id,
					folder: location.path,
					configFile,
				}),
				current: workspace.container,
				confirmBuild: async (build) => {
					const reach = reachSaid(build.onMachine, docker);
					await this.#trustToBuild(
						machine,
						location.path,
						abbreviateHome(configFile, home),
						reach,
					);
					const answer = await this.#ports.questions.pick({
						act,
						title: commandTitle("reopen_in_container"),
						// Nothing is lost by building: Return builds. The first line
						// is the dialog's heading.
						question: build.changed
							? `${abbreviateHome(configFile, home)} かビルドに使うファイルが、確認したあとに変わりました。いまの内容でビルドしますか？\nまだ何もビルドしていません。`
							: `${abbreviateHome(configFile, home)} の Dev Container が${machineCalled(docker.machine.names, "に")}ありません。ビルドしますか？\nプルとビルドに数分かかることがあります。`,
						facts: {
							reach,
							more: [
								{ label: "コマンド", values: [build.command] },
								{ label: "ログ", values: [build.logPath] },
								...(build.unread.length === 0
									? []
									: [
											{
												label: "中身を確かめられないファイル",
												note: "大きすぎるか読めないため、ビルドまでに変わっても、サイズが同じなら気づけません",
												values: someOf(
													build.unread.map((path) =>
														abbreviateHome(path, home),
													),
												),
											},
										]),
							],
						},
						rows: [
							{
								word: "build",
								label: "Dev Container をビルド",
								english: "Build Dev Container",
							},
							{
								word: "cancel",
								label: "キャンセル",
								english: "Cancel",
								refuses: true,
							},
						],
					});
					return answer === "build";
				},
				onBuild: (building) => {
					if (building)
						this.#containerBuilds.set(
							condition,
							`${machineCalled(docker.machine.names, "で")} ${folder} の Dev Container をビルドしています…`,
						);
					else this.#containerBuilds.delete(condition);
					this.#sayContainerBuilds();
				},
			});
			if (outcome.kind === "declined") return;
			await this.#setContainer(workspace.id, {
				docker,
				location,
				home,
				ref: outcome.ref,
				startedId: outcome.startedId,
			});
		} catch (error: unknown) {
			this.publishContainerFailure(error);
		} finally {
			// However it ended, nothing builds for it any more.
			if (this.#containerBuilds.delete(condition)) this.#sayContainerBuilds();
		}
	}

	/**
	 * A container is built only where the person trusts the folder: its
	 * definition says what is run on `machine` and what of it the container
	 * reaches. Asked about by the trust sheet, which says those (`reach`), and
	 * a failure that says so when it is not trusted then.
	 */
	async #trustToBuild(
		machine: Runtime,
		folder: string,
		definition: string,
		reach: ReachWire,
	): Promise<void> {
		const trust = this.#ports.folderTrust();
		const asked = await trust.trustOf(machine, machine.id, folder);
		if (asked.trusted) return;
		await trust.askFolder(
			asked,
			folder,
			{ name: commandTitle("reopen_in_container"), waits: "build" },
			{ purpose: `${definition} から Dev Container をビルドする`, reach },
		);
		if ((await trust.trustOf(machine, machine.id, folder)).trusted) return;
		throw portFailure("unavailable", {
			reason: {
				message: `${definition} is in ${folder}, which is not trusted, and a dev container is built in a trusted folder only, so nothing was built. Reopen in Container again and trust the folder, or trust it in Settings ▸ Trust.\n${reachLines(reach).join("\n")}`,
				shown: `フォルダ ${folder} を信頼していないため、${definition} の Dev Container をビルドしませんでした。中身を確かめて問題がなければ、「コンテナで開き直す」をもう一度実行してフォルダを信頼してください。\n${reachLines(reach).join("\n")}`,
			},
		});
	}

	/**
	 * The Dev Container builds under way, by their condition's key: what
	 * each says. Its notice is bound to it (`NoticeBoard.conditions`).
	 */
	readonly #containerBuilds = new Map<string, string>();

	/** The builds under way, as the notices bound to them. */
	#sayContainerBuilds(): void {
		this.#ports.notices.board.conditions(
			"devcontainer-build",
			[...this.#containerBuilds].map(([key, summary]) => ({
				key,
				summary,
				level: "info",
			})),
		);
	}

	/**
	 * A container DevHub started while opening a Workspace's toolchain (the
	 * `docker start`): each Workspace on that machine and folder still
	 * attached by that ref remembers the id, so its close may apply the
	 * definition's `shutdownAction`.
	 */
	rememberContainerStarted(started: ContainerStarted): void {
		for (const workspace of this.#ports.model().workspaces) {
			const attached = workspace.container;
			if (
				attached === undefined ||
				workspace.machine !== started.machine ||
				workspace.location.path !== started.folder ||
				!sameContainerRef(attached.ref, started.ref) ||
				attached.startedId === started.containerId
			)
				continue;
			this.#ports.dispatchOwn({
				type: "set_workspace_container",
				workspaceId: workspace.id,
				container: containerAttachment({
					ref: attached.ref,
					user: attached.user,
					startedId: started.containerId,
				}),
			});
		}
	}

	/**
	 * At the end of a Workspace's close: its container's `shutdownAction`,
	 * when DevHub started it and no other open Workspace uses it
	 * (`main/runtime/devcontainer.ts`). Not a close step: a `docker stop` that
	 * fails does not fail the close, and is said. Awaited before the close
	 * completes, because the completion may release the machine (an SSH
	 * host's connection) the stop runs on.
	 */
	async shutDownContainer(
		workspaceId: WorkspaceId,
		location: WorkspaceLocation,
		attachment: ContainerAttachment,
	): Promise<void> {
		if (attachment.startedId === undefined) return;
		const machine = machineIdOf(location);
		const others = this.#ports
			.model()
			.workspaces.flatMap((workspace) =>
				workspace.id !== workspaceId &&
				workspace.container !== undefined &&
				workspace.machine === machine
					? [{ folder: workspace.location.path, ref: workspace.container.ref }]
					: [],
			);
		try {
			const said = await applyShutdownAction(await dockerFor(location), {
				folder: location.path,
				attachment,
				others,
			});
			if (said !== undefined) console.log(`[devhub] ${said}`);
		} catch (error: unknown) {
			this.publishContainerFailure(error);
		}
	}

	/**
	 * What runs on the machine to be in the Workspace's container's shell
	 * (`TerminalPagesHost.containerShell`): `docker exec -it` into the
	 * attached container (`main/shell/containers.ts`), at `folder` there, or
	 * the Workspace's folder as the container mounts it.
	 */
	async containerShell(
		workspaceId: string,
		folder: string | undefined,
	): Promise<{
		readonly argv: readonly string[];
		readonly env: Readonly<Record<string, string>>;
		readonly title: string;
	}> {
		const workspace = this.#containerWorkspace(workspaceId);
		if (workspace?.container === undefined) {
			throw new Refusal(
				"このワークスペースにはコンテナがありません（DevHub: Attach Container…）",
			);
		}
		const { location } = workspace;
		const docker = await dockerFor(location);
		const window = containerTerminalWindow({
			docker,
			environment: await docker.machine.environment(),
			toolchain: await toolchainFor(workspace),
			folder: location.path,
			...(folder === undefined ? {} : { inContainer: folder }),
			home: await runtimeFor(location).home(),
		});
		return { argv: window.argv, env: window.env, title: window.name };
	}

	/**
	 * `workspace.attachContainer(ref)` for an extension: the same
	 * attachment the quick pick makes, found and checked the same way. The
	 * quick pick's choice is the person's; here `agreed` asks them, told which
	 * container it is and what will run in it, unless the Workspace has that
	 * one already. False: they did not agree, and nothing is attached.
	 */
	async attachContainerRef(
		workspaceId: string,
		ref: ContainerRef,
		agreed: (question: string) => Promise<boolean>,
	): Promise<boolean> {
		const workspace = this.#containerWorkspace(workspaceId);
		if (workspace === undefined) return true;
		const { location, container: now } = workspace;
		try {
			const docker = await dockerFor(location);
			const home = await runtimeFor(location).home();
			return await this.#setContainer(
				workspace.id,
				{ docker, location, home, ref },
				async ({ name, image }) =>
					(now !== undefined && sameContainerRef(now.ref, ref)) ||
					(await agreed(
						[
							`${abbreviateHome(location.path, home)} に${docker.machineShown("の")}コンテナ ${name} を接続しますか？`,
							"言語サーバーとツールチェーンのターミナルが、このコンテナの中で動くようになります。",
							`イメージ ${image}`,
							...(now === undefined
								? []
								: [`いまの接続先: ${containerRefShown(now.ref)}`]),
						].join("\n"),
					)),
			);
		} catch (error: unknown) {
			this.publishContainerFailure(error);
			throw error;
		}
	}

	async #setContainer(
		workspaceId: WorkspaceId,
		input: {
			readonly docker: DockerOnMachine;
			readonly location: WorkspaceLocation;
			readonly home: string | undefined;
			readonly ref: ContainerRef;
			/** The id DevHub started, kept while it is the container found. */
			readonly startedId?: string | undefined;
		},
		/** The last word before it is attached, the container found. */
		agreed: (container: InspectedContainer) => Promise<boolean> = async () =>
			true,
	): Promise<boolean> {
		const { attachment, container } = await verifiedAttachment(input.docker, {
			folder: input.location.path,
			home: input.home,
			ref: input.ref,
			startedId: input.startedId,
		});
		if (!(await agreed(container))) return false;
		this.#ports.dispatchOwn({
			type: "set_workspace_container",
			workspaceId,
			container: attachment,
		});
		return true;
	}

	/** The Workspace a container may be attached to: not Scratch, not the Orchestrator's. */
	#containerWorkspace(workspaceId: string): Workspace | undefined {
		const id = parseWorkspaceId(workspaceId);
		const model = this.#ports.model();
		if (id === model.scratchWorkspaceId || id === model.orchestratorWorkspaceId)
			return undefined;
		return model.workspace(id);
	}

	publishContainerFailure(error: unknown): void {
		this.#ports.notices.report(
			noticeOf(
				withReason(
					errorWireAt("container_unavailable"),
					error instanceof PortFailure && error.reason !== undefined
						? error.reason
						: reasonOf(error),
				),
			),
		);
	}
}
