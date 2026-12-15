/**
 * Main's side of the extension hosts (`docs/editor-extensions.md`, "Hosts
 * and the one RPC"): it starts them, makes the port mesh between them and
 * the Editor pages, and supervises them. It carries none of their messages:
 * every port it makes is handed to the two participants it joins, and the
 * one it keeps per host is the host's control port (`host/hello`,
 * `host/log`, `host/status`).
 *
 * - **The UI host** is DevHub's one: a utility process on this Mac
 *   (`electron.ts`), started with the first Workspace's hosts and kept until
 *   DevHub quits.
 * - **A Workspace's hosts** are started when the Workspace opens
 *   (`sync`), on its places: one process with `--machine
 *   --toolchain` when the toolchain is the machine (no container), else a
 *   machine host on the machine and a toolchain host on the toolchain. Each
 *   is the place's `nodeProgram()` running the host program there
 *   (`delivery.ts`), through the place's `spawnStream` with its ends of the
 *   mesh as one link (`HOST_LINK_PORTS`), on every place alike.
 * - **The mesh**, per Workspace: page ↔ UI host, page ↔ each host, UI host ↔
 *   each host, and main ↔ each host for control. No port joins the machine
 *   host and the toolchain host, nor two Workspaces.
 *
 * **Lifecycle**.
 * - A Workspace's hosts live while it is open (`sync`). Its Editor page
 *   attaches to them when it is first shown (`attachPage`): each host's
 *   end for the page is kept, unstarted, until then. A page that goes
 *   (`detachPage`) leaves them running; a page that starts again
 *   (`:restart` reloads it) asks again, which ends them and starts new
 *   ones, since a link's ports are fixed when it starts. Neither is a
 *   restart under the rule.
 * - **Activity.** A Workspace not active (`sync`'s `active`: the one on
 *   screen) for `INACTIVE_STOP_MS` is suspended: its hosts stop their
 *   language servers (`host/suspend`) and the broker its parts
 *   (`broker/suspend`). Active again, both come back (`host/resume`,
 *   `broker/resume`); a part that does not is told to `failed`. The hosts
 *   themselves stay up.
 * - A host whose link was refused (an `ssh` or `docker exec` that dropped,
 *   a Node that could not be had) is `disconnected` and started again on
 *   `resumed()` (the Mac woke up) or the page's next request (`reconnect`).
 * - A host that dies on its own is restarted under `RestartBudget` (5 in 3
 *   minutes), then is `down` with its last stderr in the message. The UI
 *   host likewise; and because a link's ports are fixed when it starts, a
 *   UI host started again starts every Workspace's hosts again too (not
 *   charged to them).
 */

import type { FileValues } from "../../model/settingLayers.js";
import {
	channelOfPort,
	HOST_LINK_PORTS,
	roleFlag,
	RpcPeer,
	type ExtensionHostEndWire,
	type ExtensionHostStateWire,
	type HostConfiguration,
	type HostLog,
	type HostRole,
	type HostStatus,
	type JsonValue,
	type LspServerConfigWire,
	type RpcMethods,
	type UiHostConnect,
} from "../../ipc/extensionHost.js";
import type {
	BrokerConfig,
	ExtensionInfoWire,
	HostPlaceWire,
	MainServiceParams,
	PartInit,
	RegisteredCommandWire,
} from "../../ipc/extensionBroker.js";
import type { TaskCommandContextWire } from "../../ipc/extensionManifest.js";
import { failureText } from "../../model/wire.js";
import type { NodeProgram, ToolchainRuntime } from "../runtime/runtime.js";
import { CancellationToken } from "../terminal/ports.js";
import type { LinkPort } from "../terminal/streamLink.js";
import {
	partServersWire,
	uiServersWire,
	type SettingsPackages,
} from "./servers.js";
import {
	inAnyFolder,
	PROGRAM_SETTINGS,
	programTarget,
	programValues,
	settingPath,
	withoutSetting,
	type SettingsTree,
} from "../../model/workspaceSettings.js";
import {
	settingsProblemText,
	type SettingsProblem,
} from "../../model/settingsProblems.js";
import { RestartBudget } from "../../extensionHost/restarts.js";

/** One end of a mesh port: Electron's `MessagePortMain`, or a test's. */
export type MeshPort = LinkPort;

export interface MeshChannel {
	readonly port1: MeshPort;
	readonly port2: MeshPort;
}

/** The UI host's process, as main uses it (`electron.ts`). */
export interface UiHostProcess {
	/** Hand it a port (transferred), and who is at the other end. */
	connect(message: UiHostConnect, port: MeshPort): void;
	/** Once, when it is gone. */
	onExit(listener: (code: number) => void): void;
	kill(): void;
}

/** Where a Workspace's hosts run. */
export interface WorkspacePlaces {
	/** Its facts, as a part's `ctx.workspace.info` has them (the folder the machine's). */
	readonly info: NonNullable<PartInit["workspace"]>;
	/** The Workspace's machine (`runtimeFor`). */
	readonly machine: ToolchainRuntime;
	/** Its toolchain (`toolchainFor`): the machine itself when no container is attached. */
	readonly toolchain: ToolchainRuntime;
}

/**
 * What the broker asks main about extensions (
 * `main/extensions/running.ts`): main answers on the UI host's control
 * port, and carries none of the parts' messages.
 */
export interface HostsExtensions {
	/** What may run, sent to the broker at each UI host start and change. */
	config(): BrokerConfig;
	/** The extension's directory on `place`, delivered there if need be. */
	deliver(repository: string, place: ToolchainRuntime): Promise<string>;
	/**
	 * Start a `ui` part in the UI part runner (`uiRunner.ts`) with
	 * `port`, its end of its port to the broker; settles once the runner has
	 * it (main then connects the other end to the UI host as that part).
	 */
	runUi(repository: string, port: MeshPort): Promise<void>;
	/** A member main answers the broker (`ext/service`; `extensions/services.ts`). */
	service(params: MainServiceParams): Promise<JsonValue>;
	/** A toolchain's paths named in the other place (`ext/paths`); `null` for one not under a mount. */
	paths(
		workspace: string,
		paths: readonly string[],
		to: "machine" | "place",
	): Promise<(string | null)[]>;
	/** The UI host went: every `ui` part's Worker ends with its port. */
	uiHostGone(reason: string): void;
}

export interface ExtensionHostsPorts {
	readonly extensions: HostsExtensions;
	/** A new pair of ports: Electron's `MessageChannelMain`. */
	channel(): MeshChannel;
	launchUiHost(): UiHostProcess;
	places(workspace: string): Promise<WorkspacePlaces>;
	/** The host program's path on `place`, delivered there if need be. */
	hostProgram(place: ToolchainRuntime): Promise<string>;
	/**
	 * The sha256 (hex) of this DevHub's `host.js`: a host that says another
	 * (`HostIdentity.digest`) is another build, and is stopped, not run.
	 */
	hostDigest(): Promise<string>;
	/**
	 * The language servers a Workspace's host runs, by its roles, read when
	 * it starts (`host/configuration`): a toolchain host the settings'
	 * `[editor.language_servers]`. The parts' declared servers are joined
	 * after them (`partServersWire`, through `extensions`).
	 */
	languageServers(
		workspace: string,
		roles: readonly HostRole[],
		place: ToolchainRuntime,
		/** Called when a package that was still being installed has been installed, or failed. */
		installed?: () => void,
	): Promise<readonly LspServerConfigWire[]>;
	/**
	 * Why `settings.toml` is refused now, naming what DevHub runs on
	 * instead, or `undefined` when it is not: a host's servers are said to
	 * be those of the defaults or the last accepted settings.
	 */
	settingsRefusal?(): string | undefined;
	/** This Mac's Node (`localRuntime().nodeProgram()`): a `ui` part's server's `${node}`. */
	uiNode(): Promise<NodeProgram>;
	/** What resolves a part's server's `package`; none: such a server is not run. */
	readonly packages?: SettingsPackages;
	/**
	 * A Workspace's settings tree (`SETTINGS_LAYERS`), read when each of its hosts starts (a machine
	 * host runs the `machine` parts' servers), with what of it could not be
	 * read, which goes into each host's log; `{}` when not given.
	 */
	workspaceSettings?(workspace: string): Promise<{
		readonly settings: SettingsTree;
		readonly problems: readonly SettingsProblem[];
	}>;
	/**
	 * Why each program a Workspace's server would run may not
	 * (`WorkspaceSettings.programsCovered`), or `undefined` when it may:
	 * `targets` are paths as the place that runs it names them, the
	 * machine's or its container's (`where`); `workspace` undefined: the UI
	 * host's, on this Mac, with no folder. One that throws counts every
	 * one as not allowed.
	 */
	programsCovered(
		workspace: string | undefined,
		targets: readonly string[],
		where: "machine" | "toolchain",
		delivered?: readonly boolean[],
	): Promise<readonly (string | undefined)[]>;
	/**
	 * What of a Workspace's servers was left out for that (`source`: which
	 * host's), said for the Workspace with its settings' problems; none
	 * takes it down (`WorkspaceSettings.serverProblems`).
	 */
	serverProblems(
		workspace: string,
		source: string,
		problems: readonly SettingsProblem[],
	): void;
	/**
	 * The settings tree of what has no Workspace (`SETTINGS_LAYERS` up to the
	 * person's), read when the UI host starts, for its servers, which serve
	 * every Workspace; `{}` when not given.
	 */
	personSettings?(): Promise<{
		readonly settings: SettingsTree;
		readonly problems: readonly SettingsProblem[];
	}>;
	/**
	 * The settings' run-time layer (`:setglobal`, `:setlanguage`): told the
	 * broker with its configuration, so a part's settings are its effective
	 * values. Absent: none.
	 */
	runSettings?(): FileValues;
	/**
	 * A part's `settings.set` of its own setting (`broker/setSetting`): the
	 * run-time value (`null`: dropped), global or that language's, as
	 * `:setglobal` and `:setlanguage` set it; throws why not.
	 */
	setRunSetting?(
		key: string,
		value: boolean | number | string | null,
		language: string | null,
	): void;
	/** DevHub's version: a server's `${devhub.version}` (`SERVER_OPTION_VARIABLES`). */
	readonly devhubVersion: string;
	now(): number;
	/** A line for main's log. */
	log(line: string): void;
	/**
	 * A failure the person must see that no page is there to show: a part
	 * that did not come back, a host `down` while its Workspace's Editor page
	 * is not open.
	 */
	failed(workspace: string | undefined, message: string): void;
	/**
	 * The settings of a Workspace (or, `undefined`, of the UI host) could not
	 * be read, said while it holds: `message`, or `undefined` once a read
	 * succeeds again. One standing notice per Workspace, never folded into
	 * another's.
	 */
	settingsUnread(
		workspace: string | undefined,
		message: string | undefined,
	): void;
	/** `INACTIVE_STOP_MS` unless a test says otherwise. */
	readonly inactiveStopMs?: number;
}

/**
 * How long a Workspace is inactive before its parts and language servers
 * stop.
 */
export const INACTIVE_STOP_MS = 5 * 60_000;

/** What main tells a Workspace's Editor page. */
export interface PageEnds {
	/** One of the page's ends of the mesh (`ExtensionHostEndWire`). */
	deliver(end: ExtensionHostEndWire, port: MeshPort): void;
	/** One of its hosts' state, each time it changes. */
	state(state: ExtensionHostStateWire): void;
}

/** One host's log, as main keeps it: its last `LOG_LINES` lines. */
export const LOG_LINES = 500;

/** The last lines of a host's stderr put in a message. */
const STDERR_LINES = 5;

export interface HostReading {
	/** `undefined` for the UI host. */
	readonly workspace: string | undefined;
	readonly roles: readonly HostRole[];
	readonly state: ExtensionHostStateWire["state"];
	readonly message: string | undefined;
	readonly log: readonly HostLog[];
}

/** One run of a host: from its start to its end. */
interface Run {
	readonly cancel: CancellationToken;
	control: RpcPeer | undefined;
	/** The page's end of this run, kept unstarted until a page attaches. */
	pageEnd: { end: ExtensionHostEndWire; port: MeshPort } | undefined;
	/** DevHub ended it: its ending is nobody's news. */
	stopping: boolean;
}

interface Supervised {
	/**
	 * The servers last given to its host (`host/configuration`,
	 * `host/servers`), by name: what a program it asks about
	 * (`host/program`) is judged against.
	 */
	sent: ReadonlyMap<string, LspServerConfigWire>;
	/**
	 * The servers a refusal at their spawn is said for
	 * (`<roles> host spawn:<server>`), each with the Workspace it is said
	 * for: taken down when the server is no longer given.
	 */
	readonly spawnRefused: Map<string, string>;
	readonly roles: readonly HostRole[];
	state: ExtensionHostStateWire["state"];
	message: string | undefined;
	readonly log: HostLog[];
	readonly budget: RestartBudget;
}

interface LinkHost extends Supervised {
	readonly place: ToolchainRuntime;
	/** The Workspace's folder on its machine. */
	readonly folder: string;
	/** Where it runs, told to the broker with its port. */
	readonly placeWire: HostPlaceWire;
	run: Run | undefined;
}

interface UiHost extends Supervised {
	process: UiHostProcess | undefined;
	control: RpcPeer | undefined;
}

interface WorkspaceRecord {
	readonly id: string;
	/** Its Editor page, while one is attached. */
	page: PageEnds | undefined;
	/** A page has had this run's ends: the next one needs new hosts. */
	pageHad: boolean;
	/** On screen (`sync`). */
	active: boolean;
	/** Its parts and servers stopped for inactivity. */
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

export class ExtensionHosts {
	readonly #ports: ExtensionHostsPorts;
	readonly #workspaces = new Map<string, WorkspaceRecord>();
	#ui: UiHost | undefined;
	#disposed = false;
	/** Each Workspace's page host, by the Workspace: its port to the UI host for its extension tabs. */
	readonly #sides = new Map<string, { ends: PageEnds; generation: number }>();

	constructor(ports: ExtensionHostsPorts) {
		this.#ports = ports;
	}

	/**
	 * The open Workspaces and the active ones, on each change of the model:
	 * a Workspace opened has its hosts started, one closed has them ended,
	 * and each follows its activity.
	 */
	sync(open: readonly string[], active: ReadonlySet<string>): void {
		if (this.#disposed) return;
		const opened = new Set(open);
		for (const record of [...this.#workspaces.values()]) {
			if (!opened.has(record.id)) {
				this.#end(record);
				this.#lastTrees.delete(record.id);
				// Closed: what was said of its settings goes with it.
				if (this.#unread.delete(record.id))
					this.#ports.settingsUnread(record.id, undefined);
			}
		}
		for (const workspace of open) {
			const record =
				this.#workspaces.get(workspace) ?? this.#open(workspace, undefined);
			this.#activity(record, active.has(workspace));
		}
	}

	/**
	 * A Workspace's Editor page (re)started and wants its hosts: their ends
	 * kept for it are handed to `page`. A page after another one (a reload,
	 * `:restart`) has new hosts, since a link's ports are fixed when it
	 * starts.
	 */
	attachPage(workspace: string, page: PageEnds): void {
		if (this.#disposed) return;
		let record = this.#workspaces.get(workspace);
		if (record?.pageHad === true) {
			const { active, suspended } = record;
			this.#end(record);
			record = this.#open(workspace, page);
			record.suspended = suspended;
			this.#activity(record, active);
		} else if (record === undefined) {
			record = this.#open(workspace, page);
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

	#open(workspace: string, page: PageEnds | undefined): WorkspaceRecord {
		const record: WorkspaceRecord = {
			id: workspace,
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
		this.#workspaces.set(workspace, record);
		const ui = this.#ensureUi();
		if (page !== undefined) {
			if (ui.process !== undefined) this.#connectPageToUi(record);
			else page.state(stateOf(ui));
		}
		void this.#place(record);
		return record;
	}

	/** The Workspace closed (or its hosts are made again): they end. */
	#end(record: WorkspaceRecord): void {
		if (this.#workspaces.get(record.id) === record) {
			this.#workspaces.delete(record.id);
		}
		record.ended = true;
		if (record.inactive !== undefined) clearTimeout(record.inactive);
		record.inactive = undefined;
		for (const host of record.hosts ?? []) this.#stop(host);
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
		this.#ui?.control?.notify("broker/suspend", { workspace: record.id });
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
		control.request("broker/resume", { workspace: record.id }).then(
			({ failures }) => {
				for (const failure of failures) failed(failure);
			},
			(failure: unknown) =>
				failed(
					`the parts of ${record.id} could not be started again: ${text(failure)}`,
				),
		);
	}

	/**
	 * A Workspace's page host (`side.html`) wants its port to the UI host,
	 * for its extension tabs: a new one replaces the one it had.
	 */
	attachSide(workspace: string, ends: PageEnds): void {
		if (this.#disposed) return;
		const side = {
			ends,
			generation: this.#sides.get(workspace)?.generation ?? 0,
		};
		this.#sides.set(workspace, side);
		const ui = this.#ensureUi();
		if (ui.process !== undefined) this.#connectPageHostToUi(workspace);
		else ends.state(stateOf(ui));
	}

	/** The page host went; with `ends`, only if they are still its. */
	detachSide(workspace: string, ends?: PageEnds): void {
		const side = this.#sides.get(workspace);
		if (side === undefined || (ends !== undefined && side.ends !== ends))
			return;
		this.#sides.delete(workspace);
	}

	/**
	 * The page went: its Workspace's hosts run on (they are the Workspace's),
	 * and the next page has new ones. With `page`, only if that is still the
	 * page they are for.
	 */
	detachPage(workspace: string, page?: PageEnds): void {
		const record = this.#workspaces.get(workspace);
		if (record === undefined) return;
		if (page !== undefined && record.page !== page) return;
		record.page = undefined;
	}

	/**
	 * The page's next request after a drop: each of its hosts that is
	 * `disconnected` starts again.
	 */
	reconnect(workspace: string): void {
		const record = this.#workspaces.get(workspace);
		if (record === undefined) return;
		if (record.hosts === undefined) {
			if (record.placing !== undefined) void this.#place(record);
			return;
		}
		for (const host of record.hosts) {
			if (host.state === "disconnected") this.#start(record, host);
		}
	}

	/** This Mac woke up (`Runtime.resumed()`): every drop is asked again. */
	resumed(): void {
		for (const workspace of this.#workspaces.keys()) this.reconnect(workspace);
	}

	/** Each host there is, as main last heard of it. */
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

	/** The UI host's `host/status`: it and each of its peers asked now. */
	uiStatus(): Promise<HostStatus> {
		const control = this.#ui?.control;
		if (control === undefined) {
			return Promise.reject(new Error("the UI host is not running"));
		}
		return control.request("host/status", null);
	}

	/** Each of a Workspace's hosts' `host/status`. */
	workspaceStatus(workspace: string): Promise<HostStatus[]> {
		const hosts = this.#workspaces.get(workspace)?.hosts ?? [];
		return Promise.all(
			hosts.map((host) => {
				const control = host.run?.control;
				return control === undefined
					? Promise.reject(
							new Error(
								`the ${host.roles.join("+")} host of ${workspace} is not running`,
							),
						)
					: control.request("host/status", null);
			}),
		);
	}

	/** DevHub is quitting: every host ends, the UI host last. */
	dispose(): void {
		this.#disposed = true;
		for (const record of [...this.#workspaces.values()]) this.#end(record);
		this.#sides.clear();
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
				budget: new RestartBudget(),
				sent: new Map(),
				spawnRefused: new Map(),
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
			this.#uiDown(ui, `the UI host could not be started: ${text(failure)}`);
			return;
		}
		ui.process = process;
		const control = this.#ports.channel();
		ui.control = this.#controlPeer(
			ui,
			control.port1,
			"the UI host",
			async () => {
				const named = await this.#uiServers();
				return {
					folder: null,
					servers: this.#given(ui, named.servers),
					...problemsOf(named),
					workspaceSettings: await this.#treeFor(
						ui,
						undefined,
						"the UI host",
						this.#ports.personSettings,
					),
					mounts: null,
				};
			},
			(asked) =>
				this.#judgeProgram(
					ui,
					undefined,
					undefined,
					asked,
					(targets, delivered) =>
						this.#covered(undefined, targets, "machine", delivered),
				),
			() => {
				if (ui.process !== process) return;
				ui.state = "running";
				this.#tellPages(stateOf(ui));
			},
			(message) => {
				if (ui.process !== process) return;
				// Gone, and not started again: its exit is not one to restart.
				ui.process = undefined;
				ui.control?.close();
				ui.control = undefined;
				process.kill();
				this.#ports.extensions.uiHostGone(message);
				this.#uiDown(ui, message);
				this.#ports.failed(undefined, message);
			},
		);
		process.connect({ type: "connect", peer: { kind: "main" } }, control.port2);
		ui.control.handle("host/folder", async ({ workspace }) => {
			const record = this.#workspaces.get(workspace);
			const places = record?.places ?? (await this.#ports.places(workspace));
			return { folder: places.info.folder };
		});
		this.#serveBroker(ui.control);
		this.#configure(ui.control);
		for (const record of this.#workspaces.values()) {
			if (record.suspended) {
				ui.control.notify("broker/suspend", { workspace: record.id });
			}
		}
		process.onExit((code) => {
			if (ui.process !== process) return;
			ui.process = undefined;
			ui.control?.close();
			ui.control = undefined;
			if (this.#disposed) return;
			const message = `the UI host exited with code ${String(code)}`;
			this.#ports.log(message);
			this.#ports.extensions.uiHostGone(message);
			if (!ui.budget.take(this.#ports.now())) {
				this.#uiDown(
					ui,
					`${message}, and has been restarted as often as the rule allows`,
				);
				return;
			}
			this.#startUi(ui);
			// Its ports to every page and every host went with it, and a
			// link's ports are fixed when it starts: all of it is made again.
			for (const workspace of this.#sides.keys()) {
				this.#connectPageHostToUi(workspace);
			}
			for (const record of this.#workspaces.values()) {
				this.#connectPageToUi(record);
				for (const host of record.hosts ?? []) {
					if (host.run !== undefined || host.state === "disconnected") {
						this.#start(record, host);
					}
				}
			}
		});
		this.#tellPages(stateOf(ui));
	}

	/**
	 * An extension's parts and their states, as the broker has them, for
	 * Settings ▸ Extensions; `undefined` with no UI host, or when the broker
	 * does not run it.
	 */
	async info(repository: string): Promise<ExtensionInfoWire | undefined> {
		const control = this.#ui?.control;
		if (control === undefined) return undefined;
		try {
			return await control.request("ext/info", { name: repository });
		} catch {
			return undefined;
		}
	}

	/** Settings ▸ Extensions' Retry: the broker lets go of its parts that are down. */
	async retry(repository: string): Promise<void> {
		const control = this.#ui?.control;
		if (control === undefined) {
			throw new Error(
				`the UI host is not running, so ${repository} cannot be started again`,
			);
		}
		await control.request("broker/retry", { repository });
	}

	/**
	 * A file link followed beside an Agent of `workspace`: offered to the
	 * extension that holds `links.handleFile`. `true` when it took it.
	 */
	async offerFile(
		workspace: string,
		file: string,
		line: number | undefined,
	): Promise<boolean> {
		const control = this.#ui?.control;
		if (control === undefined) return false;
		const { taken } = await control.request("link/file", {
			workspace,
			file,
			...(line === undefined ? {} : { line }),
		});
		return taken;
	}

	/**
	 * A palette entry of an extension: the broker runs its
	 * command `id` for `workspace`, starting its part if need be; the part's
	 * failure is the rejection.
	 */
	async runCommand(
		workspace: string,
		extension: string,
		id: string,
		context?: TaskCommandContextWire,
		args: readonly string[] = [],
	): Promise<void> {
		const control = this.#ui?.control;
		if (control === undefined) {
			throw new Error("the UI host is not running");
		}
		// The part may start, and its approval wait on the person.
		await control.request(
			"command/run",
			{
				workspace,
				extension,
				id,
				...(args.length === 0 ? {} : { args }),
				...(context === undefined ? {} : { context }),
			},
			10 * 60_000,
		);
	}

	/** The commands `extension`'s part registers for `workspace`, with their titles (`command/list`). */
	async listCommands(
		workspace: string,
		extension: string,
	): Promise<readonly RegisteredCommandWire[]> {
		const control = this.#ui?.control;
		if (control === undefined) {
			throw new Error("the UI host is not running");
		}
		const { commands } = await control.request(
			"command/list",
			{ workspace, extension },
			60_000,
		);
		return commands;
	}

	/**
	 * A Workspace's settings changed: its hosts' servers are
	 * told, and the broker tells `workspace.settings.onDidChange`. One that
	 * starts them again (`restart`: trust took a value away) first sends
	 * each host its servers built again under the trust now, so none is
	 * started again on a command since refused.
	 */
	workspaceSettingsChanged(
		workspace: string,
		settings: SettingsTree,
		restart = false,
	): void {
		const record = this.#workspaces.get(workspace);
		for (const host of record?.hosts ?? []) {
			const control = host.run?.control;
			if (control === undefined) continue;
			// Told in the order they came: a change behind a restart waits
			// for the restart's servers to be built and sent.
			const next = (this.#settingsTold.get(control) ?? Promise.resolve()).then(
				async () => {
					if (restart)
						try {
							const named = await this.#servers(record!, host);
							const servers = this.#given(host, named.servers);
							if (!control.closed)
								control.notify("host/servers", {
									servers,
									...problemsOf(named),
								});
						} catch (failure: unknown) {
							const line = `its servers could not be built again before the restart, so it restarts on those it has; each asks again at its spawn: ${text(failure)}`;
							this.#ports.log(line);
							keep(host.log, { level: "error", text: line });
						}
					if (!control.closed)
						control.notify("host/workspaceSettings", {
							settings,
							...(restart ? { restart: true } : {}),
						});
				},
			);
			this.#settingsTold.set(control, next);
		}
		this.#ui?.control?.notify("broker/workspaceSettings", {
			workspace,
			settings,
		});
	}

	/**
	 * The tree of what has no Workspace changed (`editor-settings.toml`): the
	 * UI host's servers are told.
	 */
	personSettingsChanged(settings: SettingsTree): void {
		this.#ui?.control?.notify("host/workspaceSettings", { settings });
		this.#ui?.control?.notify("broker/personSettings", { settings });
	}

	/**
	 * The broker hears each tree read (`workspace`'s; none: the person's),
	 * what its parts' settings are (`extensionSettingsFrom`).
	 */
	#tellBroker(workspace: string | undefined, settings: SettingsTree): void {
		const control = this.#ui?.control;
		if (control === undefined || control.closed) return;
		if (workspace === undefined)
			control.notify("broker/personSettings", { settings });
		else control.notify("broker/workspaceSettings", { workspace, settings });
	}

	/** The theme changed: the broker tells `ui.onDidChangeTheme`. */
	themeChanged(): void {
		this.#ui?.control?.notify("broker/themeChanged", null);
	}

	/**
	 * The settings or the extensions changed (an edit accepted or refused,
	 * an install): the broker is told, and every host its servers again
	 * (`host/servers`), so a server added to `[editor.language_servers]`
	 * is there at once, not at the host's next start.
	 */
	reconfigure(): void {
		const control = this.#ui?.control;
		if (control !== undefined) {
			this.#configure(control);
			this.#tellUiServers(control);
		}
		for (const record of [...this.#workspaces.values()])
			for (const host of record.hosts ?? []) this.#tellServers(record, host);
	}

	/**
	 * A Workspace host's servers built again and sent (`host/servers`):
	 * the host keeps each one that is the same and starts what changed.
	 * One not yet configured asks for them when it is.
	 */
	#tellServers(record: WorkspaceRecord, host: LinkHost): void {
		const control = host.run?.control;
		if (control === undefined || control.closed) return;
		const next = (this.#settingsTold.get(control) ?? Promise.resolve()).then(
			async () => {
				try {
					const named = await this.#servers(record, host);
					if (control.closed) return;
					control.notify("host/servers", {
						servers: this.#given(host, named.servers),
						...problemsOf(named),
					});
				} catch (failure: unknown) {
					const line = `its servers could not be built again after the settings changed, so it keeps those it has: ${text(failure)}`;
					this.#ports.log(line);
					keep(host.log, { level: "error", text: line });
				}
			},
		);
		this.#settingsTold.set(control, next);
	}

	/**
	 * The servers `ui` parts declare, as the UI host runs them: read
	 * at its start, and sent again (`host/servers`) at each change of the
	 * extensions and after an approval.
	 */
	async #uiServers(): Promise<Named> {
		let config: BrokerConfig;
		try {
			config = this.#ports.extensions.config();
		} catch (failure: unknown) {
			const line = `no ui part's server can run: ${text(failure)}`;
			this.#ports.log(line);
			return { servers: [], problems: [line] };
		}
		const problems: string[] = [];
		const say = (line: string): void => {
			this.#ports.log(line);
			if (this.#ui !== undefined)
				keep(this.#ui.log, { level: "warn", text: line });
		};
		const servers = await uiServersWire(
			config.extensions,
			() => this.#ports.uiNode(),
			this.#ports.devhubVersion,
			say,
			(line) => {
				say(line);
				problems.push(line);
			},
		);
		// Their defaults that name a program (`PROGRAM_SETTINGS`): with no
		// folder, one in "the Workspace's folder" is left out, and one by
		// an absolute path is judged as the person's own (no folder).
		const asked: { server: number; key: string; value: string }[] = [];
		servers.forEach((server, at) => {
			for (const key of PROGRAM_SETTINGS)
				for (const value of programValues(server.settings, key))
					asked.push({ server: at, key, value });
		});
		const absolute = asked.filter(({ value }) => !inAnyFolder(value));
		const covered = await this.#covered(
			undefined,
			absolute.map(({ key, value }) => programTarget(key, value, "/")),
			"machine",
		);
		const out = [...servers];
		for (const one of asked) {
			const at = absolute.indexOf(one);
			const why =
				at === -1
					? "a ui part's server serves every Workspace, so it names no folder's program"
					: covered[at];
			if (why === undefined) continue;
			const server = out[one.server]!;
			out[one.server] = {
				...server,
				settings: withoutSetting(server.settings, one.key),
			};
			say(
				`the server ${server.name}'s default ${JSON.stringify(one.key)} names ${JSON.stringify(one.value)}, and ${why}; it is left out`,
			);
		}
		return { servers: out, problems };
	}

	#tellUiServers(control: RpcPeer): void {
		const ui = this.#ui;
		if (ui === undefined) return;
		void this.#uiServers().then((named) => {
			if (!control.closed)
				control.notify("host/servers", {
					servers: this.#given(ui, named.servers),
					...problemsOf(named),
				});
		});
	}

	/**
	 * `servers`, kept as what `host` was last given (`sent`); a refusal at
	 * the spawn of a server no longer among them is taken down.
	 */
	#given(
		host: Supervised,
		servers: LspServerConfigWire[],
	): LspServerConfigWire[] {
		host.sent = new Map(servers.map((server) => [server.name, server]));
		for (const [server, workspace] of host.spawnRefused) {
			if (host.sent.has(server)) continue;
			this.#spawnRefused(host, workspace, server, undefined);
		}
		return servers;
	}

	/**
	 * Says, or takes down (`problem` undefined), the refusal of `server`'s
	 * spawn for `workspace`.
	 */
	#spawnRefused(
		host: Supervised,
		workspace: string,
		server: string,
		problem: SettingsProblem | undefined,
	): void {
		if (problem === undefined) {
			if (!host.spawnRefused.delete(server)) return;
		} else host.spawnRefused.set(server, workspace);
		this.#ports.serverProblems(
			workspace,
			`${host.roles.join("+")} host spawn:${server}`,
			problem === undefined ? [] : [problem],
		);
	}

	/**
	 * Why each of `targets` may not run, as `programsCovered` says: one
	 * that throws, or answers for other than each, counts every one as in
	 * an untrusted folder.
	 */
	async #covered(
		workspace: string | undefined,
		targets: readonly string[],
		where: "machine" | "toolchain",
		delivered: readonly boolean[] = [],
	): Promise<readonly (string | undefined)[]> {
		if (targets.length === 0) return [];
		try {
			const covered = await this.#ports.programsCovered(
				workspace,
				targets,
				where,
				...(delivered.some(Boolean) ? [delivered] : []),
			);
			if (covered.length !== targets.length)
				throw new Error(
					`${String(covered.length)} answers came for ${String(targets.length)} programs`,
				);
			return covered;
		} catch (failure: unknown) {
			const why = `where it is could not be told, so it counts as in an untrusted folder: ${text(failure)}`;
			return targets.map(() => why);
		}
	}

	/**
	 * Whether a host may spawn a server's program (`host/program`), asked
	 * just before each spawn: what it runs is what is judged here, so a
	 * program that appeared, or a folder whose trust was taken back, since
	 * its servers were sent is refused all the same. Judged in the frame of
	 * the place that runs it (`folder` as that place names it; none: the
	 * UI host's, which has no folder):
	 *
	 * - its program, `argv[0]`, an absolute path (a name the host found on
	 *   `PATH`);
	 * - each other word that is an absolute path, and each that is a word
	 *   of the command it was sent that named `${root}` (`rooted`), by its
	 *   text wherever it stands (a part's `resolveLaunch` may put words
	 *   before it);
	 * - each program its settings name (`PROGRAM_SETTINGS`), as the host
	 *   gives them to the server.
	 *
	 * DevHub's own words (the leading `delivered` ones where they were
	 * sent: a package's program, or `${node}`; and `extensionWords`, files
	 * of the delivered extension, by their text) are judged only for being
	 * in the Workspace's folder; a word that named `${root}` never is. A
	 * judgement during which trust changed is made again. Why not is said
	 * for the Workspace (`<roles> host spawn:<server>`), unless the server
	 * was sent `unavailable` (said where that was decided) or is no longer
	 * given once judged, and taken down once allowed or no longer given;
	 * the answer is why not, or `null`.
	 */
	async #judgeProgram(
		host: Supervised & { readonly roles: readonly HostRole[] },
		workspace: string | undefined,
		folder: string | undefined,
		asked: RpcMethods["host/program"]["params"],
		covered: (
			targets: readonly string[],
			delivered: readonly boolean[],
		) => Promise<readonly (string | undefined)[]>,
	): Promise<string | null> {
		const { server } = asked;
		let refused: string | null = null;
		for (let tries = 1; ; tries += 1) {
			const generation = this.#trustGeneration;
			refused = await this.#judgedOnce(host, folder, asked, covered);
			if (generation === this.#trustGeneration) break;
			if (tries === 3) {
				refused = `which folders are trusted changed each time it was judged (${String(tries)} times), so it is not run`;
				break;
			}
		}
		const wire = host.sent.get(server);
		const file =
			wire === undefined
				? "the extension host"
				: wire.source.kind === "settings"
					? `[editor.language_servers.${server}]`
					: `${wire.source.extension}'s manifest`;
		if (refused !== null)
			keep(host.log, {
				level: "warn",
				text: `the server ${server} is not run: ${refused}`,
			});
		// A server sent `unavailable` is said where that was decided
		// (`#gated`, or the server's build), not again here; one no longer
		// given (servers sent again while it was judged) is not said at all.
		if (workspace !== undefined)
			this.#spawnRefused(
				host,
				workspace,
				server,
				refused === null || wire === undefined || refused === wire.unavailable
					? undefined
					: {
							file,
							kind: "program",
							message: `the server ${server} is not run: ${refused}`,
						},
			);
		return refused;
	}

	/** `#judgeProgram`'s one judgement, under the trust as it is now. */
	async #judgedOnce(
		host: Supervised,
		folder: string | undefined,
		{ server, argv, programs }: RpcMethods["host/program"]["params"],
		covered: (
			targets: readonly string[],
			delivered: readonly boolean[],
		) => Promise<readonly (string | undefined)[]>,
	): Promise<string | null> {
		const wire = host.sent.get(server);
		if (wire === undefined)
			return `DevHub did not give this host a server named ${server}`;
		if (wire.unavailable !== undefined) return wire.unavailable;
		const program = argv[0] ?? "";
		if (!program.startsWith("/"))
			return `its program ${JSON.stringify(program)} is not an absolute path`;
		const asked: { what: string; path: string; delivered: boolean }[] = [];
		const refused: string[] = [];
		const rooted = new Set((wire.rooted ?? []).map((at) => wire.command[at]));
		const own = new Set(wire.extensionWords ?? []);
		argv.forEach((word, at) => {
			const what = at === 0 ? "its program" : "its argument";
			// A word that named `${root}` is the folder's, whatever else it is.
			if (at > 0 && rooted.has(word)) {
				if (folder === undefined)
					refused.push(
						`${JSON.stringify(word)} names a folder, and this host has none`,
					);
				else
					asked.push({
						what,
						path: settingPath(word, folder),
						delivered: false,
					});
				return;
			}
			if (!word.startsWith("/")) return;
			// DevHub's own: the leading words it resolved, where it sent
			// them, and a file of the delivered extension, by its text.
			const delivered =
				(at < (wire.delivered ?? 0) && word === wire.command[at]) ||
				own.has(word);
			asked.push({ what, path: word, delivered });
		});
		for (const { key, value } of programs) {
			if (folder === undefined && inAnyFolder(value)) {
				refused.push(
					`${key} names ${JSON.stringify(value)}, a Workspace's folder, and this host has none`,
				);
				continue;
			}
			asked.push({
				what: `the program its ${key} names`,
				path: programTarget(key, value, folder ?? "/"),
				delivered: false,
			});
		}
		const answers =
			asked.length === 0
				? []
				: await covered(
						asked.map(({ path }) => path),
						asked.map(({ delivered }) => delivered),
					);
		asked.forEach(({ what, path }, at) => {
			const why = answers[at];
			if (why !== undefined)
				refused.push(`${what} ${JSON.stringify(path)}: ${why}`);
		});
		return refused.length === 0 ? null : refused.join("; ");
	}

	#configure(control: RpcPeer): void {
		let config: BrokerConfig;
		try {
			config = this.#ports.extensions.config();
		} catch (failure: unknown) {
			// A lock that cannot be read: no extension runs, and why is said.
			this.#ports.log(`no extension can run: ${text(failure)}`);
			config = { extensions: [] };
		}
		control.notify("broker/configure", config);
		control.notify("broker/runSettings", {
			run: this.#ports.runSettings?.() ?? { global: {}, languages: {} },
		});
	}

	/** The settings' run-time layer changed: the broker's parts follow. */
	runSettingsChanged(run: FileValues): void {
		const control = this.#ui?.control;
		if (control === undefined || control.closed) return;
		control.notify("broker/runSettings", { run });
	}

	/** What the broker asks main: deliveries, `ui` parts, settings trees. */
	#serveBroker(control: RpcPeer): void {
		const { extensions } = this.#ports;
		// A tree the broker was not told yet (a part starting first): read as
		// a host's is, its failure the same last-good and notice.
		control.handle("broker/settingsTree", ({ workspace }) => {
			const ui = this.#ui;
			if (ui?.control !== control)
				throw new Error("the UI host that asked has gone");
			const read =
				workspace === null
					? this.#ports.personSettings
					: this.#ports.workspaceSettings &&
						(() => this.#ports.workspaceSettings!(workspace));
			return this.#treeFor(
				ui,
				workspace ?? undefined,
				workspace ?? "the UI host",
				read,
			);
		});
		control.handle("broker/setSetting", ({ key, value, language }) => {
			const set = this.#ports.setRunSetting;
			if (set === undefined)
				throw new Error("settings are not set for this run here");
			set(key, value, language);
			return null;
		});
		control.handle("part/runUi", async ({ repository }) => {
			const ui = this.#ui;
			if (ui?.control !== control || ui.process === undefined) {
				throw new Error("the UI host that asked has gone");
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
				{ type: "connect", peer: { kind: "uiPart", extension: repository } },
				channel.port1,
			);
			return null;
		});
		// A page's Workspace, for `pages.open`: its facts, the folder the
		// machine's, whether or not its Editor page is open.
		control.handle("ext/workspace", async ({ workspace }) => {
			const known = this.#workspaces.get(workspace)?.places;
			return (known ?? (await this.#ports.places(workspace))).info;
		});
		control.handle("ext/service", (params) => extensions.service(params));
		control.handle("ext/paths", async ({ workspace, paths, to }) => ({
			paths: await extensions.paths(workspace, paths, to),
		}));
		control.handle("ext/deliver", async ({ repository, workspace, role }) => {
			const record = this.#workspaces.get(workspace);
			const places = record?.places;
			const host = record?.hosts?.find((candidate) =>
				candidate.roles.includes(role as HostRole),
			);
			if (places === undefined || host === undefined) {
				throw new Error(
					`the ${role} host of ${workspace} is not running, so ${repository} cannot be delivered there`,
				);
			}
			const directory = await extensions.deliver(repository, host.place);
			const folder = places.info.folder;
			const root =
				host.place.id === places.machine.id
					? folder
					: host.place.paths.toToolchain(folder);
			if (root === undefined) {
				throw new Error(
					`${folder} is not mounted in the toolchain${host.place.where}, so a toolchain part has no folder there`,
				);
			}
			return {
				directory,
				root,
				workspace: { ...places.info, folder: root },
			};
		});
	}

	#uiDown(ui: UiHost, message: string): void {
		ui.state = "down";
		ui.message = message;
		this.#ports.log(message);
		this.#tellPages(stateOf(ui));
	}

	#connectPageToUi(record: WorkspaceRecord): void {
		const ui = this.#ui;
		if (ui?.process === undefined) return;
		const channel = this.#ports.channel();
		ui.process.connect(
			{ type: "connect", peer: { kind: "page", workspace: record.id } },
			channel.port1,
		);
		record.page?.deliver(
			{ generation: ++record.generation, peer: { kind: "ui" } },
			channel.port2,
		);
	}

	#connectPageHostToUi(workspace: string): void {
		const ui = this.#ui;
		const side = this.#sides.get(workspace);
		if (ui?.process === undefined || side === undefined) return;
		const channel = this.#ports.channel();
		ui.process.connect(
			{ type: "connect", peer: { kind: "pageHost", workspace } },
			channel.port1,
		);
		side.ends.deliver(
			{ generation: ++side.generation, peer: { kind: "ui" } },
			channel.port2,
		);
	}

	#tellPages(state: ExtensionHostStateWire): void {
		for (const record of this.#workspaces.values()) record.page?.state(state);
		for (const side of this.#sides.values()) side.ends.state(state);
	}

	// --- a Workspace's hosts -------------------------------------------------

	async #place(record: WorkspaceRecord): Promise<void> {
		let places: WorkspacePlaces;
		try {
			places = await this.#ports.places(record.id);
		} catch (failure: unknown) {
			if (record.ended) return;
			record.placing = text(failure);
			record.page?.state(placingState(record.placing));
			return;
		}
		if (record.ended || record.hosts !== undefined) return;
		record.placing = undefined;
		record.places = places;
		const host = (
			roles: readonly HostRole[],
			place: ToolchainRuntime,
		): LinkHost => ({
			roles,
			place,
			folder: places.info.folder,
			sent: new Map(),
			spawnRefused: new Map(),
			placeWire: {
				machine: places.info.machine,
				container: place.id !== places.machine.id,
			},
			state: "starting",
			message: undefined,
			log: [],
			budget: new RestartBudget(),
			run: undefined,
		});
		record.hosts =
			places.toolchain.id === places.machine.id
				? [host(["machine", "toolchain"], places.machine)]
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

	#setState(
		record: WorkspaceRecord,
		host: LinkHost,
		state: ExtensionHostStateWire["state"],
		message: string | undefined,
	): void {
		host.state = state;
		host.message = message;
		if (record.ended) return;
		if (record.page !== undefined) record.page.state(stateOf(host));
		else if (state === "down" && message !== undefined) {
			this.#ports.failed(record.id, message);
		}
	}

	#start(record: WorkspaceRecord, host: LinkHost): void {
		this.#stop(host);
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
		const name = `the ${host.roles.join("+")} host of ${record.id}`;
		const { place } = host;
		let argv: string[];
		let env: Record<string, string>;
		try {
			const node = await place.nodeProgram();
			if (node.kind === "unavailable") throw new Error(node.reason);
			const program = await this.#ports.hostProgram(place);
			// The place's environment, as a person's shell there has it, with
			// the Node's own on top: a stream's `env` is the whole of it here
			// and is laid over the login environment on a host.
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
			const message = `${name} could not be started${place.where}: ${text(failure)}`;
			this.#ports.log(message);
			this.#setState(record, host, "disconnected", message);
			return;
		}
		if (host.run !== run || run.stopping) return;

		const control = this.#ports.channel();
		const page = this.#ports.channel();
		const ui = this.#ports.channel();
		run.control = this.#controlPeer(
			host,
			control.port1,
			name,
			() => this.#configuration(record, host),
			(asked) => {
				const frame = this.#frame(host);
				return this.#judgeProgram(
					host,
					record.id,
					frame.folder,
					asked,
					(targets, delivered) =>
						this.#inFrame(record.id, host, frame, targets, delivered),
				);
			},
			() => {
				if (host.run !== run) return;
				// Started again while its Workspace is inactive: it stays so.
				if (record.suspended) run.control?.notify("host/suspend", null);
				this.#setState(record, host, "running", undefined);
			},
			(message) => {
				if (host.run !== run) return;
				// Stopped (its end is then not one to restart), and down.
				this.#ports.log(message);
				this.#stop(host);
				this.#setState(record, host, "down", message);
			},
		);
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
					peer: { kind: "host", workspace: record.id, roles: host.roles },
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
		// A link's stdout yields nothing; it is read because the contract
		// says a stream's caller reads it.
		void (async () => {
			for await (const chunk of stream.stdout) void chunk;
		})();
		let ending: {
			end?: { code: number | null; signal: string | null; stderr: string };
			refused?: string;
		};
		try {
			const end = await stream.ended;
			ending = {
				end: {
					code: end.code,
					signal: end.signal,
					stderr: end.stderr.toString("utf8"),
				},
			};
		} catch (failure: unknown) {
			ending = { refused: text(failure) };
		}
		run.control?.close();
		if (host.run !== run || run.stopping || record.ended) return;
		host.run = undefined;
		if (ending.refused !== undefined) {
			const message = `${name}${place.where} was disconnected: ${ending.refused}`;
			this.#ports.log(message);
			this.#setState(record, host, "disconnected", message);
			return;
		}
		const end = ending.end;
		const how =
			end?.signal != null
				? `was killed by ${end.signal}`
				: `exited with code ${String(end?.code)}`;
		const last = lastLines(end?.stderr ?? "");
		const message = `${name}${place.where} ${how}${last === "" ? "" : `: ${last}`}`;
		this.#ports.log(message);
		if (!host.budget.take(this.#ports.now())) {
			this.#setState(
				record,
				host,
				"down",
				`${message} (it has been restarted as often as the rule allows: 5 times in 3 minutes)`,
			);
			return;
		}
		this.#start(record, host);
	}

	/**
	 * What a Workspace's host is told it runs (`host/configuration`): a
	 * toolchain host the servers, with its place's mounts; a machine host
	 * none (a `machine` part's servers do not exist: they are toolchain's).
	 */
	async #configuration(
		record: WorkspaceRecord,
		host: LinkHost,
	): Promise<HostConfiguration> {
		const named = await this.#servers(record, host);
		const servers = this.#given(host, named.servers);
		const workspaceSettings = await this.#treeFor(
			host,
			record.id,
			record.id,
			this.#ports.workspaceSettings &&
				(() => this.#ports.workspaceSettings!(record.id)),
		);
		return {
			folder: host.folder,
			servers,
			...problemsOf(named),
			workspaceSettings,
			mounts:
				host.place.paths.mounts === undefined
					? null
					: host.place.paths.mounts.map(({ type, source, destination }) => ({
							type,
							source,
							destination,
						})),
		};
	}

	/**
	 * A Workspace host's servers: the settings' and its parts', with no
	 * program in an untrusted folder (`#gated`). The settings tree is not
	 * read for them, so building them again (`trustChanged`) tells nothing.
	 */
	async #servers(record: WorkspaceRecord, host: LinkHost): Promise<Named> {
		const problems: string[] = [];
		// The settings' servers are the toolchain's: a refused settings file
		// is said where they would be.
		const refusal = host.roles.includes("toolchain")
			? this.#ports.settingsRefusal?.()
			: undefined;
		if (refusal !== undefined) problems.push(refusal);
		const settings = await this.#ports.languageServers(
			record.id,
			host.roles,
			host.place,
			// A package installed after the host was answered: its servers again.
			() => {
				this.#tellServers(record, host);
			},
		);
		const say = (line: string): void => {
			this.#ports.log(line);
			keep(host.log, { level: "warn", text: line });
		};
		const parts = await partServersWire(
			this.#ports.extensions,
			host.roles,
			host.place,
			host.folder,
			new Set(settings.map((one) => one.name)),
			this.#ports.devhubVersion,
			say,
			this.#ports.packages,
			(line) => {
				say(line);
				problems.push(line);
			},
		);
		return {
			servers: await this.#gated(record.id, host, [...settings, ...parts]),
			problems,
		};
	}

	/**
	 * Where a Workspace host's programs are judged: its folder as its place
	 * names it (a container's by its mounts), and which place that is. A
	 * folder not mounted there (`unmounted`) has no paths there to tell in
	 * it from out of it, so every program there counts as in the folder.
	 */
	#frame(host: LinkHost): Frame {
		const folder = host.place.paths.toToolchain(host.folder);
		if (folder === undefined)
			return {
				folder,
				unmounted: `the Workspace's folder, ${host.folder}, is not mounted${host.place.where}, so a program there counts as in it`,
			};
		return {
			folder,
			where: host.place.paths.mounts === undefined ? "machine" : "toolchain",
		};
	}

	/**
	 * `targets` judged in `frame`: as its place names them, or, the folder
	 * not mounted there, each as the folder itself, by its trust on its
	 * machine.
	 */
	async #inFrame(
		workspace: string,
		host: LinkHost,
		frame: Frame,
		targets: readonly string[],
		delivered: readonly boolean[] = [],
	): Promise<readonly (string | undefined)[]> {
		if (frame.folder !== undefined)
			return this.#covered(workspace, targets, frame.where, delivered);
		if (targets.length === 0) return [];
		const [why] = await this.#covered(workspace, [host.folder], "machine");
		return targets.map((): string | undefined =>
			why === undefined ? undefined : `${frame.unmounted}: ${why}`,
		);
	}

	/**
	 * `servers` with no program in an untrusted folder or repository
	 * (`programsCovered`), as their wires say them, before they are sent
	 * (`host/program` judges each again at its spawn, which is what keeps
	 * one from running): a settings server's program relative to the
	 * Workspace's folder, run as the absolute path it is judged as, and
	 * each word of a part's command that names `${root}` (`rooted`), make
	 * the server `unavailable`, with why; such a default
	 * (`PROGRAM_SETTINGS` in a part's `servers[].settings`) is left out.
	 * Each is said for the Workspace. All are judged in the frame of the
	 * host's place (`#frame`).
	 */
	async #gated(
		workspace: string,
		host: LinkHost,
		servers: readonly LspServerConfigWire[],
	): Promise<LspServerConfigWire[]> {
		type Asked =
			| { readonly server: number; readonly word: number }
			| {
					readonly server: number;
					readonly key: string;
					readonly value: string;
			  };
		const asked: Asked[] = [];
		const targets: string[] = [];
		const frame = this.#frame(host);
		servers.forEach((server, at) => {
			const judged = (word: string, index: number): boolean =>
				server.source.kind === "settings"
					? index === 0 && word.includes("/") && !word.startsWith("/")
					: (server.rooted ?? []).includes(index);
			server.command.forEach((word, index) => {
				if (!judged(word, index)) return;
				asked.push({ server: at, word: index });
				targets.push(
					frame.folder === undefined ? word : settingPath(word, frame.folder),
				);
			});
			for (const key of PROGRAM_SETTINGS)
				for (const value of programValues(server.settings, key)) {
					asked.push({ server: at, key, value });
					targets.push(
						frame.folder === undefined
							? value
							: programTarget(key, value, frame.folder),
					);
				}
		});
		const source = `${host.roles.join("+")} host`;
		if (targets.length === 0) {
			this.#ports.serverProblems(workspace, source, []);
			return [...servers];
		}
		const covered = await this.#inFrame(workspace, host, frame, targets);
		// What is run is what was judged: a relative program becomes the
		// path it was judged as, in the place's own frame.
		const out = servers.map((server, at) => {
			const first = asked.findIndex(
				(one) => one.server === at && "word" in one && one.word === 0,
			);
			return first === -1 || server.source.kind !== "settings"
				? { ...server }
				: {
						...server,
						command: [targets[first]!, ...server.command.slice(1)],
					};
		});
		const problems: SettingsProblem[] = [];
		asked.forEach((one, at) => {
			const why = covered[at];
			if (why === undefined) return;
			const server = out[one.server]!;
			const file =
				server.source.kind === "settings"
					? `[editor.language_servers.${server.name}]`
					: `${server.source.extension}'s manifest`;
			if ("word" in one) {
				const word = servers[one.server]?.command[one.word] ?? "";
				const message = `the server ${server.name} runs ${JSON.stringify(word)}, and ${why}, so it is not started`;
				out[one.server] = {
					...server,
					unavailable: server.unavailable ?? message,
				};
				problems.push({ file, kind: "program", message });
			} else {
				out[one.server] = {
					...server,
					settings: withoutSetting(server.settings, one.key),
				};
				problems.push({
					file,
					kind: "program",
					message: `the server ${server.name}'s default ${JSON.stringify(one.key)} names ${JSON.stringify(one.value)}, and ${why}, so a program a repository holds would run; it is left out`,
				});
			}
		});
		for (const problem of problems)
			keep(host.log, {
				level: "warn",
				text: `${problem.file}: ${problem.message}`,
			});
		this.#ports.serverProblems(workspace, source, problems);
		return out;
	}

	/** Each host's last settings change told (`workspaceSettingsChanged`), by its control port. */
	readonly #settingsTold = new WeakMap<RpcPeer, Promise<void>>();

	/** Told one more at each trust change (`trustChanged`): an older pass stops. */
	#trustGeneration = 0;

	/**
	 * Which folders are trusted changed. Each host's servers are built
	 * again and sent (`host/servers`), so one whose program is now allowed,
	 * or not, is started again on what it is now (`client.reconfigure`);
	 * then each is told to ask again for each server it runs
	 * (`host/recheck`, `host/program`), and stops one now refused. A host
	 * that fails is said for its Workspace, and the others are still told.
	 * A host not yet configured asks for its servers when it is, under the
	 * trust then. A pass a newer change overtakes stops; the newer one
	 * tells everything.
	 */
	async trustChanged(): Promise<void> {
		const generation = ++this.#trustGeneration;
		const ui = this.#ui;
		const uiControl = ui?.control;
		if (ui !== undefined && uiControl !== undefined && !uiControl.closed)
			try {
				const named = await this.#uiServers();
				const servers = this.#given(ui, named.servers);
				if (generation !== this.#trustGeneration) return;
				if (!uiControl.closed) {
					uiControl.notify("host/servers", { servers, ...problemsOf(named) });
					uiControl.notify("host/recheck", null);
				}
			} catch (failure: unknown) {
				const line = `the UI host's servers could not be judged again after the trust changed: ${text(failure)}`;
				this.#ports.log(line);
				keep(ui.log, { level: "error", text: line });
			}
		for (const record of [...this.#workspaces.values()])
			for (const host of record.hosts ?? []) {
				if (generation !== this.#trustGeneration) return;
				const control = host.run?.control;
				if (control === undefined || control.closed) continue;
				try {
					const named = await this.#servers(record, host);
					const servers = this.#given(host, named.servers);
					if (generation !== this.#trustGeneration) return;
					if (control.closed) continue;
					control.notify("host/servers", { servers, ...problemsOf(named) });
					control.notify("host/recheck", null);
				} catch (failure: unknown) {
					const message = `its servers could not be judged again after the trust changed, so each asks again as it runs: ${text(failure)}`;
					keep(host.log, { level: "error", text: message });
					this.#ports.serverProblems(
						record.id,
						`${host.roles.join("+")} host`,
						[{ file: "the trust", kind: "program", message }],
					);
					if (!control.closed) control.notify("host/recheck", null);
				}
			}
	}

	/**
	 * A host's settings tree from `read` (none: `{}`), what of it could not
	 * be taken in the host's log (main's log has it already). A read that
	 * fails (`read` says what it could not take rather than failing, so
	 * this is its Workspace gone, or a fault) is said in both logs and to
	 * the person (`failed`), and what `read` last gave for `workspace`
	 * stands (`{}` if nothing did), so the servers still start.
	 */
	async #treeFor(
		host: { readonly log: HostLog[] },
		workspace: string | undefined,
		whose: string,
		read:
			| (() => Promise<{
					readonly settings: SettingsTree;
					readonly problems: readonly SettingsProblem[];
			  }>)
			| undefined,
	): Promise<SettingsTree> {
		if (read === undefined) return {};
		const lastKey = workspace ?? "";
		try {
			const { settings, problems } = await read();
			for (const problem of problems)
				keep(host.log, {
					level: "warn",
					text: `the settings: ${settingsProblemText(problem)}`,
				});
			this.#lastTrees.set(lastKey, settings);
			if (this.#unread.delete(lastKey))
				this.#ports.settingsUnread(workspace, undefined);
			this.#tellBroker(workspace, settings);
			return settings;
		} catch (failure: unknown) {
			const last = this.#lastTrees.get(lastKey);
			const line = `the settings of ${whose} could not be read, so its servers start with ${last === undefined ? "none" : "what they last were"}: ${text(failure)}`;
			this.#ports.log(line);
			keep(host.log, { level: "warn", text: line });
			// A Workspace closed meanwhile has nobody to tell.
			if (workspace === undefined || this.#workspaces.has(workspace)) {
				this.#unread.add(lastKey);
				this.#ports.settingsUnread(workspace, line);
			}
			return last ?? {};
		}
	}

	/** What `#treeFor` last read, by Workspace (`""`: the UI host's). */
	readonly #lastTrees = new Map<string, SettingsTree>();
	/** Whose settings `settingsUnread` says now could not be read, by the same key. */
	readonly #unread = new Set<string>();

	/** Main's end of a host's control port: its hello, its log, its configuration. */
	#controlPeer(
		host: Supervised,
		port: MeshPort,
		name: string,
		configuration: () => HostConfiguration | Promise<HostConfiguration>,
		program: (
			asked: RpcMethods["host/program"]["params"],
		) => Promise<string | null>,
		hello: () => void,
		otherBuild: (message: string) => void,
	): RpcPeer {
		const control = new RpcPeer(channelOfPort(port), {
			name,
			anomaly: (line) => {
				this.#ports.log(line);
				keep(host.log, { level: "warn", text: line });
			},
		});
		// Its build is what it speaks: a host of another `host.js` (one
		// rebuilt under a running DevHub, a file changed on its place) is
		// told nothing, and goes down rather than being started again.
		let ours: Promise<boolean> | undefined;
		control.on("host/hello", (identity) => {
			// Said once: a second hello does not undo what the first decided.
			if (ours !== undefined) {
				keep(host.log, { level: "warn", text: "said hello again; not heard" });
				return;
			}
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
					const message = `${name} runs a host.js other than this DevHub's (sha256 ${got === "" ? "none said" : `${got.slice(0, 16)}…`}, this DevHub's ${want.slice(0, 16)}…), so it is stopped and not started again: on this Mac, reopen DevHub (its host.js changed while it ran); on a host or in a container, remove extension-host/${want.slice(0, 16)} from its data folder so the next start delivers it again`;
					keep(host.log, { level: "error", text: message });
					otherBuild(message);
					return false;
				},
				(failure: unknown) => {
					const message = `${name} could not be held to this DevHub's host.js, so it is stopped: ${text(failure)}`;
					keep(host.log, { level: "error", text: message });
					otherBuild(message);
					return false;
				},
			);
		});
		control.on("host/log", (line) => keep(host.log, line));
		control.handle("host/configuration", async () => {
			if (ours === undefined || !(await ours))
				throw new Error(
					"this host has not said it is this DevHub's build, so it is told nothing",
				);
			return configuration();
		});
		control.handle("host/program", async (asked) => {
			if (ours === undefined || !(await ours))
				throw new Error(
					"this host has not said it is this DevHub's build, so it is told nothing",
				);
			return { refused: await program(asked) };
		});
		return control;
	}
}

/** Where a Workspace host's programs are judged (`#frame`). */
type Frame =
	| { readonly folder: string; readonly where: "machine" | "toolchain" }
	| { readonly folder: undefined; readonly unmounted: string };

/** A Workspace whose places could not be had, as its page shows it. */
function placingState(message: string): ExtensionHostStateWire {
	return { roles: ["machine", "toolchain"], state: "disconnected", message };
}

function stateOf(host: Supervised): ExtensionHostStateWire {
	return {
		roles: host.roles,
		state: host.state,
		...(host.message === undefined ? {} : { message: host.message }),
	};
}

function readingOf(
	workspace: string | undefined,
	host: Supervised,
): HostReading {
	return {
		workspace,
		roles: host.roles,
		state: host.state,
		message: host.message,
		log: [...host.log],
	};
}

function keep(log: HostLog[], line: HostLog): void {
	log.push(line);
	if (log.length > LOG_LINES) log.splice(0, log.length - LOG_LINES);
}

function lastLines(stderr: string): string {
	return stderr.trimEnd().split("\n").slice(-STDERR_LINES).join("\n").trim();
}

/** A failure as words: a named one's summary and detail (`failureText`). */
function text(failure: unknown): string {
	return failureText(failure);
}

/** A host's servers, and what keeps others from it (`HostConfiguration.problems`). */
interface Named {
	readonly servers: LspServerConfigWire[];
	readonly problems: readonly string[];
}

/** `problems` on the wire, when there are any. */
function problemsOf(named: Named): { readonly problems?: readonly string[] } {
	return named.problems.length === 0 ? {} : { problems: named.problems };
}
