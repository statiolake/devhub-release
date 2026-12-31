/**
 * Main's side of the extension hosts (`docs/extensions.md`, "Hosts and the one
 * RPC" and "Hosts always up; the heavy things follow activity"): it starts
 * them, makes the port mesh between them and the Editor pages, and supervises
 * them.
 *
 * No port joins the machine host and the toolchain host, nor two Workspaces.
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
import type { PartServerSource } from "./servers.js";
import type { HelperProcess } from "../process/supervised.js";
import type { RegisteredCommand } from "../../model/registeredCommand.js";
import type { EventPort, PortPair } from "../../ipc/eventPort.js";
import { WORKSPACE_SIDES } from "../../model/workspaceFile.js";
import { limitLength } from "../../model/amounts.js";
import type { WorkspaceId } from "../../model/ids.js";
import { hostScriptDigest } from "./delivery.js";
import { type ProgramEnded, programEnded } from "../../model/endedWords.js";
import { inTurn, type Turns } from "../../model/inTurn.js";
import { PART_START_MS } from "../../ipc/extensionCommands.js";
import type {
	CommandContext,
	PartRole,
} from "../../../../../packages/extension-api/devhub.js";
import {
	NO_VALUES,
	type SettingGiven,
	type LayerValues,
} from "../../model/settingLayers.js";
import { readPaneLine } from "../extensions/paneLine.js";
import {
	describePeer,
	channelOfPort,
	HOST_LINK_PORTS,
	partOf,
	roleFlag,
	RpcPeer,
	type ExtensionHostEndWire,
	type ExtensionHostStateWire,
	type HostConfiguration,
	type HostLog,
	type HostStatus,
	type ProgramRefused,
	type RpcMethods,
	type UiHostConnect,
	rolesText,
	UI_HOST_LABEL,
} from "../../ipc/extensionHost.js";
import {
	extensionOf,
	type BrokerConfig,
	type ExtensionInfoWire,
	type HostPlaceWire,
	type MainServiceParams,
	type PartInit,
} from "../../ipc/extensionBroker.js";
import { failureText } from "../../model/failure.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { machinePrefix, machineWhere } from "../../model/machineName.js";
import { CancellationToken } from "../terminal/ports.js";
import { keep, warner } from "./hostLog.js";
import {
	HostServers,
	type HostServersPorts,
	type PlacedHost,
	problemSource,
	type ServedHost,
} from "./hostServers.js";
import { HostSettings, type HostSettingsPorts } from "./hostSettings.js";
import type { SettingsTree } from "../../model/workspaceSettings.js";
import { TRUST_CHECK } from "./workspaceSettings.js";
import {
	EXTENSION_RESTARTS,
	lastSaid,
	RestartBudget,
} from "../../model/restartBudget.js";
import { Refusal } from "../../model/refusal.js";
import {
	partPlace,
	type PartPlace,
} from "../../model/extensions/capabilities.js";
import { runsFolderCode } from "../../model/extensions/manifest.js";
import { grantedPlaces } from "../trust/programPlaces.js";
import { failureReason } from "../failureReason.js";
import type { ExtensionWorkspaces } from "../shell/extensionWorkspaces.js";
import type { ExtensionServices } from "../extensions/services.js";
import type { UiRunner } from "../extensions/uiRunner.js";
import type { Mutable } from "../../model/mutable.js";

const UI_HOST_GONE = "the UI host that asked has gone";

/** The UI host's process, as main uses it (`electron.ts`). */
export interface UiHostProcess
	extends Pick<HelperProcess<unknown, unknown>, "onExit" | "kill"> {
	connect(message: UiHostConnect, port: EventPort): void;
	lastStderr(): string;
}

export interface WorkspacePlaces {
	/** Its facts, as a part's `ctx.workspace.info` has them (the folder the machine's). */
	readonly info: NonNullable<PartInit["workspace"]>;
	readonly machine: ToolchainRuntime;
	/** Its toolchain (`toolchainFor`): the machine itself when no container is attached. */
	readonly toolchain: ToolchainRuntime;
}

/**
 * What the broker asks main about extensions, answered on the UI host's control
 * port (`main/extensions/running.ts`).
 */
export interface HostsExtensions extends PartServerSource {
	/**
	 * Start a `ui` part in the UI part runner (`uiRunner.ts`) with
	 * `port`, its end of its port to the broker; settles once the runner has
	 * it (main then connects the other end to the UI host as that part).
	 */
	runUi(repository: ExtensionKey, port: EventPort): Promise<void>;
	readonly service: ExtensionServices["call"];
	readonly files: ExtensionServices["files"];
	readonly uiHostGone: UiRunner["endAll"];
}

export interface ExtensionHostsPorts
	extends HostServersPorts,
		HostSettingsPorts {
	readonly extensions: HostsExtensions;
	channel(): PortPair;
	launchUiHost(): UiHostProcess;
	readonly places: ExtensionWorkspaces["places"];
	readonly agents: ExtensionWorkspaces["agentsReading"];
	hostProgram(place: ToolchainRuntime): Promise<string>;
	/**
	 * The sha256 (hex) of this DevHub's `host.js`, which a host's own must equal
	 * for it to run.
	 */
	hostDigest(): Promise<string>;
	runSettings?(): LayerValues;
	partsChanged?(): void;
	setRunSetting?(...setting: SettingGiven): void;
	now(): number;
	/**
	 * A failure the person must see that no page is there to show: a part
	 * that did not come back, a host `down` while its Workspace's Editor page
	 * is not open, the UI host `down`.
	 */
	failed(workspaceId: WorkspaceId | undefined, message: string): void;
	readonly inactiveStopMs?: number;
	readonly helloMs?: number;
	readonly stopMs?: number;
}

/**
 * How long a host may take from its start to its hello. What comes before it
 * (the place's Node, the host program delivered) has limits of its own, so this is one
 * connection to the machine, a far one included (`ConnectTimeout`, `runtime/sshOptions.ts`),
 * and Node loading one file: long enough for a machine that is busy, and
 * past it the program is stuck.
 */
const HELLO_MS = 60_000;

/**
 * How long a host ended for its silence has to be gone, its stderr read,
 * before that is said without it.
 */
const STOP_MS = 5_000;

/** Its commands are listed once its part has started. */
const COMMAND_LIST_MS = 60_000;

export const INACTIVE_STOP_MS = 5 * 60_000;

export interface PageEnds {
	deliver(end: ExtensionHostEndWire, port: EventPort): void;
	state(state: ExtensionHostStateWire): void;
}

export interface HostReading extends ExtensionHostStateWire {
	/** `undefined` for the UI host. */
	readonly workspaceId: WorkspaceId | undefined;
	readonly log: readonly HostLog[];
}

interface Run {
	readonly cancel: CancellationToken;
	control: RpcPeer | undefined;
	/** The page's end of this run, kept unstarted until a page attaches. */
	pageEnd: { end: ExtensionHostEndWire; port: EventPort } | undefined;
	/** DevHub ended it: its ending is nobody's news. */
	stopping: boolean;
}

interface Supervised
	extends ServedHost,
		Mutable<Pick<ExtensionHostStateWire, "state" | "message">> {
	readonly budget: RestartBudget;
}

interface LinkHost extends Supervised, PlacedHost {
	readonly placeWire: HostPlaceWire;
	run: Run | undefined;
}

interface UiHost extends Supervised {
	process: UiHostProcess | undefined;
	control: RpcPeer | undefined;
}

interface WorkspaceRecord {
	readonly id: WorkspaceId;
	page: PageEnds | undefined;
	/** A page has had this run's ends: the next one needs new hosts. */
	pageHad: boolean;
	/** On screen (`sync`). */
	active: boolean;
	suspended: boolean;
	inactive: ReturnType<typeof setTimeout> | undefined;
	/** Its hosts once its places are known. */
	hosts: LinkHost[] | undefined;
	places: WorkspacePlaces | undefined;
	/** Why its places could not be had, until they can. */
	placing: string | undefined;
	generation: number;
	ended: boolean;
}

interface Wanted {
	readonly open: readonly WorkspaceId[];
	readonly active: ReadonlySet<WorkspaceId>;
}

function keepsServers(failure: unknown): string {
	return `its servers could not be built again, so it keeps those it has: ${failureText(failure)}`;
}

const openControl = (
	host: { readonly control?: RpcPeer | undefined } | undefined,
): RpcPeer | undefined =>
	host?.control?.closed === false ? host.control : undefined;

export class ExtensionHosts {
	readonly #ports: ExtensionHostsPorts;
	readonly #servers: HostServers;
	readonly #settings: HostSettings;
	readonly #workspaces = new Map<WorkspaceId, WorkspaceRecord>();
	/** Who waits for a host to come up (`#comesUp`): each looks again at every change. */
	#waiting: (() => void)[] = [];
	#ui: UiHost | undefined;
	#disposed = false;
	/** Each open Workspace's Agents as they were last (`agents.onDidChange`). */
	#agents: ReadonlyMap<WorkspaceId, string> = new Map();
	readonly #pageHosts = new Map<
		WorkspaceId,
		{ ends: PageEnds; generation: number }
	>();

	constructor(ports: ExtensionHostsPorts) {
		this.#ports = ports;
		this.#servers = new HostServers(ports);
		ports.packages?.onDidChange(() => void this.#tellAll());
		this.#settings = new HostSettings(ports, {
			read: (workspaceId, settings) => this.#tellBroker(workspaceId, settings),
			isOpen: (workspaceId) => this.#workspaces.has(workspaceId),
		});
	}

	/** A Workspace host's servers now; told again once a package they wait for is there. */
	#serversOf(
		record: WorkspaceRecord,
		host: LinkHost,
	): ReturnType<HostServers["of"]> {
		return this.#servers.of(record.id, host, () => {
			void this.#tellServers(record, host);
		});
	}

	/**
	 * On each change of the model: a Workspace opened has its hosts started, one
	 * closed has them ended, and one whose Agents changed is said to the broker.
	 */
	sync(open: readonly WorkspaceId[], active: ReadonlySet<WorkspaceId>): void {
		this.#wanted = { open, active };
		if (this.#started) this.#follow(this.#wanted);
	}

	/** The hosts of what is open run from now on: a step of the start. */
	start(): void {
		this.#started = true;
		this.#follow(this.#wanted);
	}
	#started = false;
	#wanted: Wanted = { open: [], active: new Set() };

	#follow({ open, active }: Wanted): void {
		if (this.#disposed) return;
		const opened = new Set(open);
		for (const record of [...this.#workspaces.values()]) {
			if (!opened.has(record.id)) {
				this.#end(record);
				this.#settings.forget(record.id);
			}
		}
		for (const workspaceId of open) {
			const record =
				this.#workspaces.get(workspaceId) ?? this.#open(workspaceId, undefined);
			this.#activity(record, active.has(workspaceId));
		}
		const before = this.#agents;
		this.#agents = new Map(open.map((id) => [id, this.#ports.agents(id)]));
		for (const [workspaceId, agents] of this.#agents)
			if (before.has(workspaceId) && before.get(workspaceId) !== agents)
				this.#ui?.control?.notify("broker/agentsChanged", { workspaceId });
	}

	/**
	 * The hosts' ends kept for the page are handed to it. A page after another
	 * one has new hosts, since a link's ports are fixed when it starts.
	 */
	attachPage(workspaceId: WorkspaceId, page: PageEnds): void {
		if (this.#disposed) return;
		let record = this.#workspaces.get(workspaceId);
		if (record?.pageHad === true) {
			const { active, suspended } = record;
			this.#end(record);
			record = this.#open(workspaceId, page);
			record.suspended = suspended;
			this.#activity(record, active);
		} else if (record === undefined) {
			record = this.#open(workspaceId, page);
		} else {
			record.page = page;
			record.pageHad = true;
			if (this.#ui?.process !== undefined) this.#connectPageToUi(record);
			else if (this.#ui !== undefined) page.state(stateOf(this.#ui));
			if (record.placing !== undefined) {
				page.state(placingState(record.placing));
			}
			for (const host of record.hosts ?? []) {
				page.state(stateOf(host));
				const kept = host.run?.pageEnd;
				if (kept === undefined || host.run === undefined) continue;
				host.run.pageEnd = undefined;
				page.deliver(kept.end, kept.port);
			}
		}
	}

	#open(workspaceId: WorkspaceId, page: PageEnds | undefined): WorkspaceRecord {
		const record: WorkspaceRecord = {
			id: workspaceId,
			page,
			pageHad: page !== undefined,
			active: false,
			suspended: false,
			inactive: undefined,
			hosts: undefined,
			places: undefined,
			placing: undefined,
			generation: 0,
			ended: false,
		};
		this.#workspaces.set(workspaceId, record);
		const ui = this.#ensureUi();
		if (page !== undefined) {
			if (ui.process !== undefined) this.#connectPageToUi(record);
			else page.state(stateOf(ui));
		}
		void this.#place(record);
		return record;
	}

	#end(record: WorkspaceRecord): void {
		if (this.#workspaces.get(record.id) === record) {
			this.#workspaces.delete(record.id);
		}
		record.ended = true;
		if (record.inactive !== undefined) clearTimeout(record.inactive);
		record.inactive = undefined;
		for (const host of record.hosts ?? []) this.#stop(host);
		this.#moved();
	}

	// --- activity ---------------------------------------------

	#activity(record: WorkspaceRecord, active: boolean): void {
		record.active = active;
		if (active) {
			if (record.inactive !== undefined) clearTimeout(record.inactive);
			record.inactive = undefined;
			if (record.suspended) this.#resume(record);
			return;
		}
		if (record.suspended || record.inactive !== undefined) return;
		record.inactive = setTimeout(() => {
			record.inactive = undefined;
			if (!record.ended && !record.active) this.#suspend(record);
		}, this.#ports.inactiveStopMs ?? INACTIVE_STOP_MS);
	}

	#suspend(record: WorkspaceRecord): void {
		record.suspended = true;
		this.#ports.log(
			`${record.id} has been inactive: its parts and language servers stop`,
		);
		for (const host of record.hosts ?? []) {
			host.run?.control?.notify("host/suspend", null);
		}
		this.#ui?.control?.notify("broker/suspend", { workspaceId: record.id });
	}

	#resume(record: WorkspaceRecord): void {
		record.suspended = false;
		this.#ports.log(
			`${record.id} is active: its parts and language servers start again`,
		);
		for (const host of record.hosts ?? []) {
			host.run?.control?.notify("host/resume", null);
		}
		const control = this.#ui?.control;
		if (control === undefined) return;
		const failed = (message: string): void => {
			this.#ports.log(message);
			this.#ports.failed(record.id, message);
		};
		control.request("broker/resume", { workspaceId: record.id }).then(
			({ failures }) => {
				for (const failure of failures) failed(failure);
			},
			(failure: unknown) =>
				failed(
					`the parts of ${record.id} could not be started again: ${failureText(failure)}`,
				),
		);
	}

	/**
	 * A new end replaces the one it had. Someone is at that page, so a UI host
	 * that is down is started once more; its restarts stay counted.
	 */
	attachPageHost(workspaceId: WorkspaceId, ends: PageEnds): void {
		if (this.#disposed) return;
		const pageHost = {
			ends,
			generation: this.#pageHosts.get(workspaceId)?.generation ?? 0,
		};
		this.#pageHosts.set(workspaceId, pageHost);
		if (this.#ui?.state === "down") {
			this.#startUiAgain(this.#ui);
			return;
		}
		const ui = this.#ensureUi();
		if (ui.process !== undefined) this.#connectPageHostToUi(workspaceId);
		else ends.state(stateOf(ui));
	}

	detachPageHost(workspaceId: WorkspaceId, ends: PageEnds): void {
		if (this.#pageHosts.get(workspaceId)?.ends === ends)
			this.#pageHosts.delete(workspaceId);
	}

	/**
	 * The page went, if `page` is still the one its Workspace's hosts are for:
	 * they run on.
	 */
	detachPage(workspaceId: WorkspaceId, page: PageEnds): void {
		const record = this.#workspaces.get(workspaceId);
		if (record?.page === page) record.page = undefined;
	}

	reconnect(workspaceId: WorkspaceId): void {
		const record = this.#workspaces.get(workspaceId);
		if (record === undefined) return;
		if (record.hosts === undefined) {
			if (record.placing !== undefined) {
				record.placing = undefined;
				void this.#place(record);
			}
			return;
		}
		for (const host of record.hosts) {
			if (host.state === "disconnected") this.#start(record, host);
		}
	}

	/** This Mac woke up, or a machine connected. */
	reconnectDropped(): void {
		for (const workspaceId of this.#workspaces.keys())
			this.reconnect(workspaceId);
	}

	readings(): readonly HostReading[] {
		const readings: HostReading[] = [];
		if (this.#ui !== undefined) readings.push(readingOf(undefined, this.#ui));
		for (const record of this.#workspaces.values()) {
			for (const host of record.hosts ?? []) {
				readings.push(readingOf(record.id, host));
			}
		}
		return readings;
	}

	async uiStatus(): Promise<HostStatus> {
		return this.#uiControl().request("host/status", null);
	}

	workspaceStatus(workspaceId: WorkspaceId): Promise<HostStatus[]> {
		const hosts = this.#workspaces.get(workspaceId)?.hosts ?? [];
		return Promise.all(
			hosts.map((host) => {
				const control = host.run?.control;
				return control === undefined
					? Promise.reject(
							new Error(`${hostName(workspaceId, host)} is not running`),
						)
					: control.request("host/status", null);
			}),
		);
	}

	dispose(): void {
		this.#disposed = true;
		for (const record of [...this.#workspaces.values()]) this.#end(record);
		this.#pageHosts.clear();
		const ui = this.#ui;
		if (ui !== undefined) {
			ui.control?.close();
			ui.process?.kill();
			ui.process = undefined;
		}
	}

	// --- the UI host --------------------------------------------------------

	#ensureUi(): UiHost {
		if (this.#ui === undefined) {
			this.#ui = {
				roles: ["ui"],
				state: "starting",
				message: undefined,
				log: [],
				budget: new RestartBudget(EXTENSION_RESTARTS),
				sent: new Map(),
				spawnRefused: new Map(),
				failing: false,
				process: undefined,
				control: undefined,
			};
			this.#startUi(this.#ui);
		}
		return this.#ui;
	}

	#startUi(ui: UiHost): void {
		ui.state = "starting";
		ui.message = undefined;
		let process: UiHostProcess;
		try {
			process = this.#ports.launchUiHost();
		} catch (failure: unknown) {
			this.#uiDown(
				ui,
				`the UI host could not be started: ${failureText(failure)}`,
			);
			return;
		}
		ui.process = process;
		/** Gone, and not started again: its exit is not one to restart. */
		const giveUp = (message: string): void => {
			process.kill();
			this.#uiGone(ui, message);
			this.#uiDown(ui, message);
		};
		const control = this.#ports.channel();
		ui.control = this.#controlPeer(
			ui,
			control.port1,
			UI_HOST_LABEL,
			async () => {
				return {
					folder: null,
					...this.#servers.given(ui, await this.#servers.ofUi(ui)),
					workspaceSettings: await this.#settings.treeFor(ui, undefined),
					mounts: null,
				};
			},
			(asked) => this.#servers.judgeOnUi(ui, asked),
			() => {
				if (ui.process !== process) return;
				ui.state = "running";
				this.#tellPages(stateOf(ui));
			},
			(message) => {
				if (ui.process !== process) return;
				giveUp(message);
			},
			(message) => {
				if (ui.process !== process) return;
				giveUp(`${message}${lastSaid(process.lastStderr())}`);
			},
		);
		process.connect({ type: "connect", peer: { kind: "main" } }, control.port2);
		ui.control.handle("host/folder", async ({ workspaceId: workspace }) => {
			const record = this.#workspaces.get(workspace);
			const places = record?.places ?? (await this.#ports.places(workspace));
			return { folder: places.info.folder };
		});
		this.#serveBroker(ui.control);
		this.#configure(ui.control);
		for (const record of this.#workspaces.values()) {
			if (record.suspended) {
				ui.control.notify("broker/suspend", { workspaceId: record.id });
			}
		}
		process.onExit((code) => {
			if (ui.process !== process || this.#disposed) return;
			const { again, rest } = ui.budget.died(
				this.#ports.now(),
				process.lastStderr(),
			);
			const message = `${programEnded(UI_HOST_LABEL, { code, signal: null })}${rest}`;
			this.#uiGone(ui, message);
			if (!again) {
				this.#uiDown(ui, message);
				return;
			}
			this.#ports.log(message);
			this.#startUiAgain(ui);
		});
		this.#tellPages(stateOf(ui));
	}

	/**
	 * A UI host after one that ended. A link's ports are fixed when it starts, so
	 * every Workspace's hosts start again with it, which is not charged to their
	 * restart rule.
	 */
	#startUiAgain(ui: UiHost): void {
		this.#startUi(ui);
		for (const workspaceId of this.#pageHosts.keys()) {
			this.#connectPageHostToUi(workspaceId);
		}
		for (const record of this.#workspaces.values()) {
			this.#connectPageToUi(record);
			for (const host of record.hosts ?? []) {
				if (host.run !== undefined || host.state === "disconnected") {
					this.#start(record, host);
				}
			}
		}
	}

	async info(repository: ExtensionKey): Promise<ExtensionInfoWire | undefined> {
		const control = this.#ui?.control;
		if (control === undefined) return undefined;
		try {
			return await control.request("ext/info", { name: repository });
		} catch {
			return undefined;
		}
	}

	async retry(repository: ExtensionKey): Promise<void> {
		await this.#uiControl(`, so ${repository} cannot be started again`).request(
			"broker/retry",
			{ repository },
		);
	}

	async offerFile(
		workspaceId: WorkspaceId,
		file: string,
		line: number | undefined,
	): Promise<boolean> {
		const control = this.#ui?.control;
		if (control === undefined) return false;
		const { taken } = await control.request("link/file", {
			workspaceId,
			file,
			...(line === undefined ? {} : { line }),
		});
		return taken;
	}

	/**
	 * A palette entry of an extension, for `workspace`: its part is started if
	 * need be, and the part's failure is the rejection.
	 */
	async runCommand(
		workspaceId: WorkspaceId,
		repository: ExtensionKey,
		id: string,
		context?: CommandContext,
		args: readonly string[] = [],
	): Promise<void> {
		const control = this.#uiControl();
		await control.request(
			"command/run",
			{
				workspaceId,
				repository,
				id,
				...(args.length === 0 ? {} : { args }),
				...(context === undefined ? {} : { context }),
			},
			PART_START_MS,
		);
	}

	/** None before the first host was ever started. */
	async listCommands(
		workspaceId: WorkspaceId,
		repository: ExtensionKey,
	): Promise<readonly RegisteredCommand[]> {
		if (this.#ui === undefined) return [];
		const { commands } = await this.#uiControl().request(
			"command/list",
			{ workspaceId, repository },
			COMMAND_LIST_MS,
		);
		return commands;
	}

	/**
	 * A Workspace's settings changed: its hosts' servers are told, and the
	 * broker. `restart` (trust took a value away): each host is first sent its
	 * servers built again under the trust now, so none is started again on a
	 * command since refused.
	 */
	workspaceSettingsChanged(
		workspaceId: WorkspaceId,
		settings: SettingsTree,
		restart = false,
	): void {
		const record = this.#workspaces.get(workspaceId);
		for (const host of record?.hosts ?? []) {
			const control = host.run?.control;
			if (control === undefined) continue;
			// Told in the order they came: a change behind a restart waits
			// for the restart's servers to be built and sent.
			this.#next(control, async () => {
				if (restart)
					try {
						await this.#serversAgain(
							control,
							host,
							this.#serversOf(record!, host),
						);
					} catch (failure: unknown) {
						this.#notBuilt(
							host,
							`its servers could not be built again before the restart, so it restarts on those it has; each asks again at its spawn: ${failureText(failure)}`,
						);
					}
				if (!control.closed)
					control.notify("host/workspaceSettings", {
						settings,
						...(restart ? { restart: true } : {}),
					});
			});
		}
		this.#tellBroker(workspaceId, settings);
	}

	personSettingsChanged(settings: SettingsTree): void {
		this.#ui?.control?.notify("host/workspaceSettings", { settings });
		this.#tellBroker(undefined, settings);
	}

	/**
	 * The broker hears each tree read (`workspace`'s; none: the person's),
	 * what its parts' settings are (`extensionSettingsFrom`).
	 */
	#tellBroker(
		workspaceId: WorkspaceId | undefined,
		settings: SettingsTree,
	): void {
		const control = openControl(this.#ui);
		if (control === undefined) return;
		if (workspaceId === undefined)
			control.notify("broker/personSettings", { settings });
		else control.notify("broker/workspaceSettings", { workspaceId, settings });
	}

	themeChanged(): void {
		this.#ui?.control?.notify("broker/themeChanged", null);
	}

	/**
	 * The settings or the extensions changed (an edit accepted or refused, an
	 * install): a server added to `[editor.language_servers]` is there at once,
	 * not at the host's next start.
	 */
	reconfigure(): void {
		const control = this.#ui?.control;
		if (control !== undefined) {
			this.#configure(control);
			this.#tellUiServers(control);
		}
		void this.serversAgain();
	}

	async serversAgain(): Promise<void> {
		this.#ports.packages?.tryAgain();
		await this.#tellAll();
	}

	async #tellAll(): Promise<void> {
		await Promise.all(
			[...this.#workspaces.values()].flatMap((record) =>
				(record.hosts ?? []).map((host) => this.#tellServers(record, host)),
			),
		);
	}

	/**
	 * A Workspace host's servers built again and sent. One not yet configured
	 * asks for them when it is.
	 */
	async #tellServers(record: WorkspaceRecord, host: LinkHost): Promise<void> {
		const control = openControl(host.run);
		if (control === undefined) return;
		await this.#next(control, async () => {
			try {
				await this.#serversAgain(control, host, this.#serversOf(record, host));
			} catch (failure: unknown) {
				this.#notBuilt(host, keepsServers(failure));
			}
		});
	}

	/**
	 * Send a host its servers once they are built again (`building`, begun
	 * just now). False when they were not sent: the host is gone, or the trust
	 * they were built under has changed since, whose own pass sends them
	 * (`trustChanged`). Built before some that were sent already, they are
	 * not sent over those: the host stands on newer ones.
	 */
	async #serversAgain(
		control: RpcPeer,
		host: Supervised,
		building: ReturnType<HostServers["of"]>,
	): Promise<boolean> {
		const { trust } = this.#servers;
		const build = ++this.#builds;
		const named = await building;
		if (control.closed || trust !== this.#servers.trust) return false;
		if ((this.#serversSent.get(control) ?? 0) > build) return true;
		this.#serversSent.set(control, build);
		control.notify("host/servers", this.#servers.given(host, named));
		return true;
	}

	/** Why a host still runs the servers it had, on the log and in its own. */
	#notBuilt(host: Supervised, line: string): void {
		this.#ports.log(line);
		keep(host.log, { level: "error", text: line });
	}

	#next(control: RpcPeer, tell: () => Promise<void>): Promise<void> {
		return inTurn(this.#settingsTold, control, tell);
	}

	#tellUiServers(control: RpcPeer): void {
		const ui = this.#ui;
		if (ui === undefined) return;
		this.#serversAgain(control, ui, this.#servers.ofUi(ui)).catch(
			(failure: unknown) => {
				this.#notBuilt(ui, keepsServers(failure));
			},
		);
	}

	#configure(control: RpcPeer): void {
		let config: BrokerConfig;
		try {
			config = this.#ports.extensions.config();
		} catch (failure: unknown) {
			// A lock that cannot be read: no extension runs, and why is said.
			this.#ports.log(`no extension can run: ${failureText(failure)}`);
			config = { extensions: [] };
		}
		control.notify("broker/configure", config);
		control.notify("broker/runSettings", {
			run: this.#ports.runSettings?.() ?? NO_VALUES,
		});
	}

	runSettingsChanged(run: LayerValues): void {
		const control = openControl(this.#ui);
		if (control === undefined) return;
		control.notify("broker/runSettings", { run });
	}

	#serveBroker(control: RpcPeer): void {
		const { extensions } = this.#ports;
		// A tree the broker was not told yet (a part starting first): read as
		// a host's is, its failure the same last-good and notice.
		control.handle("broker/settingsTree", ({ workspaceId: workspace }) => {
			const ui = this.#ui;
			if (ui?.control !== control) throw new Error(UI_HOST_GONE);
			return this.#settings.treeFor(ui, workspace ?? undefined);
		});
		control.on("broker/partsChanged", () => this.#ports.partsChanged?.());
		control.handle("broker/setSetting", ({ setting }) => {
			const set = this.#ports.setRunSetting;
			if (set === undefined)
				throw new Error("settings are not set for this run here");
			set(...setting);
			return null;
		});
		control.handle("part/runUi", async ({ repository }) => {
			const ui = this.#ui;
			if (ui?.control !== control || ui.process === undefined) {
				throw new Error(UI_HOST_GONE);
			}
			const process = ui.process;
			const channel = this.#ports.channel();
			try {
				await extensions.runUi(repository, channel.port2);
			} catch (failure: unknown) {
				channel.port1.close();
				channel.port2.close();
				throw failure;
			}
			// The runner has its end: the broker's is that part's identity.
			process.connect(
				{ type: "connect", peer: { kind: "uiPart", repository } },
				channel.port1,
			);
			return null;
		});
		// A page's Workspace, for `pages.open`: its facts, the folder the
		// machine's, whether or not its Editor page is open.
		control.handle("ext/workspace", async ({ workspaceId: workspace }) => {
			const known = this.#workspaces.get(workspace)?.places;
			return (known ?? (await this.#ports.places(workspace))).info;
		});
		control.handle("ext/paneLine", ({ words }) => readPaneLine(words));
		control.handle("ext/service", (params) =>
			extensions.service(params, this.#placeOf(params)),
		);
		control.handle(
			"ext/files",
			async ({ workspaceId: workspace, role, files, to }) => ({
				files: await extensions.files(workspace, role, files, to),
			}),
		);
		control.handle("ext/host", async ({ workspaceId: workspace, role }) => {
			this.reconnect(workspace);
			return { down: await this.#comesUp(workspace, role) };
		});
		control.handle(
			"ext/deliver",
			async ({ repository, workspaceId: workspace, role }) => {
				const record = this.#workspaces.get(workspace);
				const places = record?.places;
				const host = record && hostServing(record, role);
				if (places === undefined || host === undefined) {
					throw new Error(
						`the ${role} host of ${workspace} is not running, so ${repository} cannot be delivered there`,
					);
				}
				const folder = places.info.folder;
				const root = host.place.paths.toToolchain(folder);
				if (root === undefined) {
					throw new Error(
						`${folder} is not mounted in the toolchain${machineWhere(host.place.names)}, so a toolchain part has no folder there`,
					);
				}
				const extension = extensionOf(extensions.config(), repository);
				const part = extension?.manifest.parts[role];
				if (extension === undefined || part === undefined)
					throw new Error(`${repository} has no ${role} part that may run`);
				const { title } = extension.manifest;
				const placesOf = async (paths: readonly string[]) => {
					try {
						return await grantedPlaces(host.place, root, paths);
					} catch (failure: unknown) {
						this.#ports.log(
							`where ${paths.join(", ")} are${machineWhere(host.place.names)} cannot be told, so ${partOf(role, repository)} counts as given the Workspace's folder: ${failureText(failure)}`,
						);
						return undefined;
					}
				};
				const judged = async (): Promise<
					| { readonly kind: "mayStart"; readonly byTrust: boolean }
					| { readonly kind: "untrusted"; readonly why: string }
				> => {
					const byTrust = await runsFolderCode(part, root, placesOf);
					const why = byTrust
						? (await this.#ports.whyUntrusted(workspace))?.reason.shown
						: undefined;
					if (why === undefined) return { kind: "mayStart", byTrust };
					this.#ports.waitsForTrust(workspace, { extensions: [title] });
					return { kind: "untrusted", why: `拡張機能 ${title} は、${why}` };
				};
				const before = await judged();
				if (before.kind === "untrusted") return before;
				const directory = await extensions.deliver(repository, host.place);
				// A delivery to a host takes as long as its link: asked again, where
				// its paths are too.
				const after = await judged();
				if (after.kind === "untrusted") return after;
				return {
					kind: "delivered",
					directory,
					root,
					byTrust: after.byTrust,
					workspace: { ...places.info, folder: root },
				};
			},
		);
	}

	/** Where the part that asks for a member runs, by the host main started for it. */
	#placeOf({
		role,
		workspaceId: workspace,
	}: Pick<MainServiceParams, "role" | "workspaceId">): PartPlace | undefined {
		if (role === "ui") return { kind: "local" };
		if (workspace === null) return undefined;
		const record = this.#workspaces.get(workspace);
		const host = record && hostServing(record, role);
		return (
			host && partPlace(role, host.placeWire.machine, host.placeWire.container)
		);
	}

	/** The process that ran is not the UI host any more: its port is closed, and what ran there is told why. */
	#uiGone(ui: UiHost, message: string): void {
		ui.process = undefined;
		ui.control?.close();
		ui.control = undefined;
		this.#ports.extensions.uiHostGone(message);
	}

	/** The UI host's control port, for what only a running one can do. */
	#uiControl(so = "") {
		const control = this.#ui?.control;
		if (control === undefined)
			throw new Error(`the UI host is not running${so}`);
		return control;
	}

	#uiDown(ui: UiHost, message: string): void {
		ui.state = "down";
		ui.message = message;
		this.#ports.log(message);
		this.#tellPages(stateOf(ui));
		// Every Workspace's, so no one page is where it is shown.
		this.#ports.failed(undefined, message);
	}

	#connectPageToUi(record: WorkspaceRecord): void {
		this.#joinUi({ kind: "page", workspaceId: record.id }, record, record.page);
	}

	#connectPageHostToUi(workspaceId: WorkspaceId): void {
		const pageHost = this.#pageHosts.get(workspaceId);
		if (pageHost === undefined) return;
		this.#joinUi({ kind: "pageHost", workspaceId }, pageHost, pageHost.ends);
	}

	#joinUi(
		peer: UiHostConnect["peer"],
		page: { generation: number },
		ends: PageEnds | undefined,
	): void {
		const process = this.#ui?.process;
		if (process === undefined) return;
		const channel = this.#ports.channel();
		process.connect({ type: "connect", peer }, channel.port1);
		ends?.deliver(
			{ generation: ++page.generation, peer: { kind: "ui" } },
			channel.port2,
		);
	}

	#tellPages(state: ExtensionHostStateWire): void {
		for (const record of this.#workspaces.values()) record.page?.state(state);
		for (const { ends } of this.#pageHosts.values()) ends.state(state);
	}

	// --- a Workspace's hosts -------------------------------------------------

	async #place(record: WorkspaceRecord): Promise<void> {
		let places: WorkspacePlaces;
		try {
			places = await this.#ports.places(record.id);
		} catch (failure: unknown) {
			if (record.ended) return;
			record.placing = failureReason(
				failure,
				`where the parts of ${record.id} run was not told`,
			);
			record.page?.state(placingState(record.placing));
			this.#moved();
			return;
		}
		if (record.ended || record.hosts !== undefined) return;
		record.placing = undefined;
		record.places = places;
		const host = (
			roles: readonly PartRole[],
			place: ToolchainRuntime,
		): LinkHost => ({
			roles,
			place,
			folder: places.info.folder,
			sent: new Map(),
			spawnRefused: new Map(),
			failing: false,
			placeWire: {
				machine: places.info.machine,
				container: place.id !== places.machine.id,
			},
			state: "starting",
			message: undefined,
			log: [],
			budget: new RestartBudget(EXTENSION_RESTARTS),
			run: undefined,
		});
		record.hosts =
			places.toolchain.id === places.machine.id
				? [host(WORKSPACE_SIDES, places.machine)]
				: [
						host(["machine"], places.machine),
						host(["toolchain"], places.toolchain),
					];
		for (const linkHost of record.hosts) this.#start(record, linkHost);
	}

	#stop(host: LinkHost): void {
		const run = host.run;
		host.run = undefined;
		if (run === undefined) return;
		run.stopping = true;
		run.pageEnd?.port.close();
		run.pageEnd = undefined;
		run.control?.close();
		run.cancel.cancel();
	}

	/** Settles once `workspace`'s host of `role` is up, or with why it is not coming. */
	async #comesUp(
		workspaceId: WorkspaceId,
		role: PartRole,
	): Promise<string | null> {
		for (;;) {
			const record = this.#workspaces.get(workspaceId);
			if (record === undefined)
				return "ワークスペースが閉じているため、拡張機能のホストがありません。";
			const host = hostServing(record, role);
			if (host === undefined) {
				if (record.placing !== undefined) return record.placing;
			} else if (host.state === "running") return null;
			else if (host.state !== "starting")
				return (
					host.message ?? `${hostName(workspaceId, host)} is ${host.state}`
				);
			await new Promise<void>((resolve) => this.#waiting.push(resolve));
		}
	}

	/** A host's state moved, or its Workspace ended. */
	#moved(): void {
		for (const look of this.#waiting.splice(0)) look();
	}

	#setState(
		record: WorkspaceRecord,
		host: LinkHost,
		state: ExtensionHostStateWire["state"],
		message: string | undefined,
	): void {
		host.state = state;
		host.message = message;
		this.#moved();
		if (record.ended) return;
		if (record.page !== undefined) record.page.state(stateOf(host));
		else if (state === "down" && message !== undefined) {
			this.#ports.failed(record.id, message);
		}
	}

	/** It is not there any more, or never came: `message` says why, on the log and where the person looks. */
	#lost(
		record: WorkspaceRecord,
		host: LinkHost,
		state: "disconnected" | "down",
		message: string,
	): void {
		this.#ports.log(message);
		this.#setState(record, host, state, message);
	}

	#start(record: WorkspaceRecord, host: LinkHost): void {
		this.#stop(host);
		this.#servers.failing(record.id, host, []);
		const run: Run = {
			cancel: new CancellationToken(),
			control: undefined,
			pageEnd: undefined,
			stopping: false,
		};
		host.run = run;
		this.#setState(record, host, "starting", undefined);
		void this.#launch(record, host, run);
	}

	async #launch(
		record: WorkspaceRecord,
		host: LinkHost,
		run: Run,
	): Promise<void> {
		const name = `${record.id} の ${rolesText(host.roles)} ホスト`;
		const { place } = host;
		let argv: string[];
		let env: Record<string, string>;
		try {
			const node = await place.nodeProgram();
			if (node.kind === "unavailable")
				throw new Refusal(node.reason.message, node.reason.shown);
			const program = await this.#ports.hostProgram(place);
			// The place's environment, as a person's shell there has it, with
			// the Node's own on top: a stream's `env` is the whole of it.
			env = { ...(await place.environment()), ...node.environment };
			argv = [
				node.path,
				program,
				...host.roles.map(roleFlag),
				`--workspace=${record.id}`,
			];
		} catch (failure: unknown) {
			if (host.run !== run) return;
			host.run = undefined;
			const message = `${machinePrefix(place.names, "で")}${name}を起動できませんでした: ${failureReason(failure, `${hostName(record.id, host)} did not start`)}`;
			this.#lost(record, host, "disconnected", message);
			return;
		}
		if (host.run !== run || run.stopping) return;

		/** That it said no hello in time, once it did not: it is being ended for it. */
		let silent: string | undefined;
		let notGone: (failure: Refusal) => void = () => undefined;
		const lingers = new Promise<never>((_, reject) => (notGone = reject));
		const control = this.#ports.channel();
		const page = this.#ports.channel();
		const ui = this.#ports.channel();
		run.control = this.#controlPeer(
			host,
			control.port1,
			name,
			() => this.#configuration(record, host),
			(asked) => this.#servers.judgeOn(record.id, host, asked),
			() => {
				if (host.run !== run) return;
				// Started again while its Workspace is inactive: it stays so.
				if (record.suspended) run.control?.notify("host/suspend", null);
				this.#setState(record, host, "running", undefined);
			},
			(message) => {
				if (host.run !== run) return;
				// Stopped (its end is then not one to restart), and down.
				this.#stop(host);
				this.#lost(record, host, "down", message);
			},
			(message) => {
				if (host.run !== run) return;
				silent = `${machinePrefix(place.names)}${message}`;
				run.cancel.cancel();
				setTimeout(
					() =>
						notGone(new Refusal("it has not ended", "まだ終了していません")),
					this.#ports.stopMs ?? STOP_MS,
				);
			},
		);
		run.control.on("host/serversWanted", ({ servers }) => {
			if (host.run !== run) return;
			this.#ports.packages?.lookAgain(host.place, servers);
			this.#servers.wanted(record.id, host, servers);
		});
		run.control.on("host/serverFailures", ({ failures }) => {
			if (host.run === run) this.#servers.failing(record.id, host, failures);
		});
		const pageEnd: ExtensionHostEndWire = {
			generation: ++record.generation,
			peer: { kind: "host", roles: host.roles },
		};
		// No page yet: its end waits, unstarted, so what the host says first
		// is queued for it (a port's queue, as Electron's is until `start`).
		if (record.page !== undefined) record.page.deliver(pageEnd, page.port1);
		else run.pageEnd = { end: pageEnd, port: page.port1 };
		const uiProcess = this.#ui?.process;
		if (uiProcess === undefined) {
			// No UI host to join (it is down): the host's port to it is over
			// from the start, which the host hears as its end.
			ui.port1.close();
		} else {
			uiProcess.connect(
				{
					type: "connect",
					peer: { kind: "host", workspaceId: record.id, roles: host.roles },
					place: host.placeWire,
				},
				ui.port1,
			);
		}
		const stream = place.spawnStream({
			argv,
			env,
			cancel: run.cancel,
			link: new Map([
				[HOST_LINK_PORTS.main, control.port2],
				[HOST_LINK_PORTS.page, page.port2],
				[HOST_LINK_PORTS.ui, ui.port2],
			]),
		});
		void (async () => {
			for await (const chunk of stream.stdout) void chunk;
		})();
		let ending:
			| ({ readonly kind: "exited"; readonly stderr: string } & ProgramEnded)
			| { readonly kind: "lost"; readonly failure: unknown };
		try {
			const end = await Promise.race([stream.ended, lingers]);
			ending = {
				kind: "exited",
				code: end.code,
				signal: end.signal,
				stderr: end.stderr.toString("utf8"),
			};
		} catch (failure: unknown) {
			ending = { kind: "lost", failure };
		}
		run.control?.close();
		// Ended by DevHub: however its stream ended, nothing was lost.
		if (host.run !== run || run.stopping || record.ended) return;
		host.run = undefined;
		this.#servers.failing(record.id, host, []);
		if (ending.kind === "lost") {
			const why = failureReason(
				ending.failure,
				`${hostName(record.id, host)} was lost`,
			);
			const message =
				silent === undefined
					? `${machinePrefix(place.names)}${name}との接続が切れました: ${why}`
					: `${silent}: ${why}`;
			this.#lost(record, host, "disconnected", message);
			return;
		}
		if (silent !== undefined) {
			const message = `${silent}${lastSaid(ending.stderr)}`;
			this.#lost(record, host, "disconnected", message);
			return;
		}
		const { again, rest } = host.budget.died(this.#ports.now(), ending.stderr);
		const message = `${machinePrefix(place.names)}${programEnded(name, ending)}${rest}`;
		this.#ports.log(message);
		if (again) this.#start(record, host);
		else this.#setState(record, host, "down", message);
	}

	async #configuration(
		record: WorkspaceRecord,
		host: LinkHost,
	): Promise<HostConfiguration> {
		// A Workspace opened is told a package failed only once it has been
		// looked for anew; an attempt under way is its too.
		if (host.roles.includes("toolchain")) this.#ports.packages?.tryAgain();
		const servers = this.#servers.given(
			host,
			await this.#serversOf(record, host),
		);
		const workspaceSettings = await this.#settings.treeFor(host, record.id);
		return {
			folder: host.folder,
			...servers,
			workspaceSettings,
			mounts: host.place.paths.mounts ?? null,
		};
	}

	/** How often servers were built for a host, and the latest of them each was sent (`#serversAgain`). */
	#builds = 0;
	readonly #serversSent = new WeakMap<RpcPeer, number>();

	readonly #settingsTold: Turns<RpcPeer> = new Map();

	/**
	 * Which folders are trusted changed (`docs/language-servers.md`, "The
	 * settings tree"). A host whose servers could not be built again is still
	 * told to ask again of each it runs; one not yet configured asks for its
	 * servers when it is, under the trust then. A pass a newer change overtakes
	 * stops: the newer one tells everything.
	 */
	async trustChanged(): Promise<void> {
		const trust = this.#servers.trustChanged();
		const ui = this.#ui;
		const uiControl = openControl(ui);
		uiControl?.notify("broker/trustChanged", null);
		if (ui !== undefined && uiControl !== undefined)
			try {
				if (await this.#serversAgain(uiControl, ui, this.#servers.ofUi(ui)))
					uiControl.notify("host/recheck", null);
			} catch (failure: unknown) {
				this.#notBuilt(
					ui,
					`the UI host's servers could not be judged again after the trust changed: ${failureText(failure)}`,
				);
			}
		for (const record of [...this.#workspaces.values()])
			for (const host of record.hosts ?? []) {
				if (trust !== this.#servers.trust) return;
				const control = openControl(host.run);
				if (control === undefined) continue;
				try {
					if (
						await this.#serversAgain(
							control,
							host,
							this.#serversOf(record, host),
						)
					)
						control.notify("host/recheck", null);
				} catch (failure: unknown) {
					const message = `信頼が変わった後に言語サーバーを判断し直せなかったため、それぞれ起動するときに確かめます: ${failureReason(failure, "the language servers were not judged again")}`;
					keep(host.log, { level: "error", text: message });
					this.#ports.serverProblems(
						record.id,
						problemSource(host, { kind: "judged" }),
						[{ file: TRUST_CHECK, kind: "program", message }],
					);
					if (!control.closed) control.notify("host/recheck", null);
				}
			}
	}

	#controlPeer(
		host: Supervised,
		port: EventPort,
		name: string,
		configuration: () => HostConfiguration | Promise<HostConfiguration>,
		program: (
			asked: RpcMethods["host/program"]["params"],
		) => Promise<ProgramRefused | null>,
		hello: () => void,
		otherBuild: (message: string) => void,
		silent: (message: string) => void,
	): RpcPeer {
		const control = new RpcPeer(channelOfPort(port), {
			name,
			anomaly: warner(host.log, this.#ports.log),
		});
		const helloMs = this.#ports.helloMs ?? HELLO_MS;
		const deadline = setTimeout(() => {
			const message = `${name}が起動から ${limitLength(helloMs)}たっても応答しないため、停止しました`;
			keep(host.log, { level: "error", text: message });
			// Not heard any more: a hello that comes now is too late.
			control.close();
			silent(message);
		}, helloMs);
		control.onClose(() => clearTimeout(deadline));
		// Another build's host is told nothing, and goes down rather than being
		// started again.
		let ours: Promise<boolean> | undefined;
		control.on("host/hello", (identity) => {
			// Said once: a second hello does not undo what the first decided.
			if (ours !== undefined) {
				keep(host.log, { level: "warn", text: "said hello again; not heard" });
				return;
			}
			clearTimeout(deadline);
			keep(host.log, {
				level: "info",
				text: `hello from pid ${String(identity.pid)} on Node ${identity.node}`,
			});
			ours = this.#ports.hostDigest().then(
				(want) => {
					const got = (identity.digest as string | undefined) ?? "";
					if (got === want) {
						hello();
						return true;
					}
					const message = `${name}はこの DevHub のものと違う host.js で動いているため（sha256 ${got === "" ? "不明" : `${hostScriptDigest(got)}…`}、この DevHub のものは ${hostScriptDigest(want)}…）、停止し、起動し直しません。このマシンなら DevHub を開き直してください（動いている間に host.js が変わりました）。ホストやコンテナなら、そのデータフォルダから extension-host/${hostScriptDigest(want)} を消すと、次の起動で配り直します`;
					keep(host.log, { level: "error", text: message });
					otherBuild(message);
					return false;
				},
				(failure: unknown) => {
					const message = `${name}がこの DevHub の host.js で動いているか確かめられなかったため、停止しました: ${failureReason(failure, `the build of ${name} was not told`)}`;
					keep(host.log, { level: "error", text: message });
					otherBuild(message);
					return false;
				},
			);
		});
		const itsBuildIsOurs = async (): Promise<void> => {
			if (ours === undefined || !(await ours))
				throw new Error(
					"this host has not said it is this DevHub's build, so it is told nothing",
				);
		};
		control.on("host/log", (line) => keep(host.log, line));
		control.handle("host/configuration", async () => {
			await itsBuildIsOurs();
			return configuration();
		});
		control.handle("host/program", async (asked) => {
			await itsBuildIsOurs();
			return { refused: await program(asked) };
		});
		return control;
	}
}

function hostServing(
	{ hosts }: WorkspaceRecord,
	role: PartRole,
): LinkHost | undefined {
	return hosts?.find(({ roles }) => roles.includes(role));
}

function placingState(message: string): ExtensionHostStateWire {
	return { roles: WORKSPACE_SIDES, state: "disconnected", message };
}

function stateOf(host: Supervised): ExtensionHostStateWire {
	return {
		roles: host.roles,
		state: host.state,
		...(host.message === undefined ? {} : { message: host.message }),
	};
}

function readingOf(
	workspaceId: WorkspaceId | undefined,
	host: Supervised,
): HostReading {
	return {
		workspaceId,
		roles: host.roles,
		state: host.state,
		message: host.message,
		log: [...host.log],
	};
}

function hostName(workspaceId: WorkspaceId, { roles }: Supervised): string {
	return describePeer({ kind: "host", workspaceId, roles });
}
