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
 *   (`sync`, decision 16), on its places: one process with `--machine
 *   --toolchain` when the toolchain is the machine (no container), else a
 *   machine host on the machine and a toolchain host on the toolchain. Each
 *   is the place's `nodeProgram()` running the host program there
 *   (`delivery.ts`), through the place's `spawnStream` with its ends of the
 *   mesh as one link (`HOST_LINK_PORTS`), on every place alike.
 * - **The mesh**, per Workspace: page ↔ UI host, page ↔ each host, UI host ↔
 *   each host, and main ↔ each host for control. No port joins the machine
 *   host and the toolchain host, nor two Workspaces.
 *
 * **Lifecycle** (decision 16).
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
	type UiHostConnect,
} from "../../ipc/extensionHost.js";
import type {
	BrokerConfig,
	HostPlaceWire,
	MainServiceParams,
	PartInit,
} from "../../ipc/extensionBroker.js";
import type { Capability, PartRole } from "../../ipc/extensionManifest.js";
import { failureText } from "../../model/wire.js";
import type { NodeProgram, ToolchainRuntime } from "../runtime/runtime.js";
import { CancellationToken } from "../terminal/ports.js";
import type { LinkPort } from "../terminal/streamLink.js";
import {
	partServersWire,
	uiServersWire,
	type SettingsPackages,
} from "./servers.js";
import type { SettingsTree } from "../../model/workspaceSettings.js";
import {
	fileKindsWire,
	type FileKindWire,
	type HostFilesWire,
} from "../../ipc/extensionFiles.js";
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
 * What the broker asks main about extensions (XT3,
 * `main/extensions/running.ts`): main answers on the UI host's control
 * port, and carries none of the parts' messages.
 */
export interface HostsExtensions {
	/** What may run, sent to the broker at each UI host start and change. */
	config(): BrokerConfig;
	/** The approval for the installed version, the person asked if need be. */
	approve(
		repository: string,
	): Promise<Readonly<Partial<Record<PartRole, readonly Capability[]>>>>;
	/** The extension's directory on `place`, delivered there if need be. */
	deliver(repository: string, place: ToolchainRuntime): Promise<string>;
	/**
	 * Start a `ui` part in the UI part runner (XT4, `uiRunner.ts`) with
	 * `port`, its end of its port to the broker; settles once the runner has
	 * it (main then connects the other end to the UI host as that part).
	 */
	runUi(repository: string, port: MeshPort): Promise<void>;
	/** A member main answers the broker (`ext/service`; `extensions/services.ts`). */
	service(params: MainServiceParams): Promise<JsonValue>;
	/** A toolchain's paths named in the other place (`ext/paths`, XT15); `null` for one not under a mount. */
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
	 * The language servers a Workspace's host runs, by its roles, read when
	 * it starts (`host/configuration`): a toolchain host the settings'
	 * `[editor.language_servers]`. The parts' declared servers are joined
	 * after them (`partServersWire`, through `extensions`).
	 */
	languageServers(
		workspace: string,
		roles: readonly HostRole[],
		place: ToolchainRuntime,
	): Promise<readonly LspServerConfigWire[]>;
	/** This Mac's Node (`localRuntime().nodeProgram()`): a `ui` part's server's `${node}` (LS14). */
	uiNode(): Promise<NodeProgram>;
	/** What resolves a part's server's `package` (decision 23); none: such a server is not run. */
	readonly packages?: SettingsPackages;
	/**
	 * A Workspace's settings tree (decisions 23 and 24: `editor-settings.toml`
	 * under its own files), read when each of its hosts starts (a machine
	 * host runs the `machine` parts' servers), with what of it could not be
	 * read, which goes into each host's log; `{}` when not given.
	 */
	workspaceSettings?(workspace: string): Promise<{
		readonly settings: SettingsTree;
		readonly problems: readonly string[];
	}>;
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
	/** `INACTIVE_STOP_MS` unless a test says otherwise. */
	readonly inactiveStopMs?: number;
	/**
	 * A Workspace's file kinds as its machine host reports them
	 * (`host/files`), each time they move; `undefined` when the Workspace
	 * closed. A host that disconnects says nothing: its last report stands.
	 */
	files?(workspace: string, state: HostFilesWire | undefined): void;
}

/**
 * How long a Workspace is inactive before its parts and language servers
 * stop (decision 16).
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
	/** Each Workspace's right area, by the Workspace: its port to the UI host for its extension tabs (XT6). */
	readonly #sides = new Map<string, { ends: PageEnds; generation: number }>();

	constructor(ports: ExtensionHostsPorts) {
		this.#ports = ports;
	}

	/**
	 * The open Workspaces and the active ones, on each change of the model:
	 * a Workspace opened has its hosts started, one closed has them ended,
	 * and each follows its activity (decision 16).
	 */
	sync(open: readonly string[], active: ReadonlySet<string>): void {
		if (this.#disposed) return;
		const opened = new Set(open);
		for (const record of [...this.#workspaces.values()]) {
			if (!opened.has(record.id)) this.#end(record);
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
		this.#ports.files?.(record.id, undefined);
	}

	// --- activity (decision 16) ---------------------------------------------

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
	 * A Workspace's right area (`side.html`) wants its port to the UI host,
	 * for its extension tabs (XT6): a new one replaces the one it had.
	 */
	attachSide(workspace: string, ends: PageEnds): void {
		if (this.#disposed) return;
		const side = {
			ends,
			generation: this.#sides.get(workspace)?.generation ?? 0,
		};
		this.#sides.set(workspace, side);
		const ui = this.#ensureUi();
		if (ui.process !== undefined) this.#connectSideToUi(workspace);
		else ends.state(stateOf(ui));
	}

	/** The right area went; with `ends`, only if they are still its. */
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
			async () => ({
				folder: null,
				servers: await this.#uiServers(),
				mounts: null,
			}),
			() => {
				if (ui.process !== process) return;
				ui.state = "running";
				this.#tellPages(stateOf(ui));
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
				this.#connectSideToUi(workspace);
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
	 * A file link followed beside an Agent of `workspace`: offered to the
	 * extension that holds `links.handleFile` (XT12). `true` when it took it.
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
	 * A palette entry of an extension (decision 15): the broker runs its
	 * command `id` for `workspace`, starting its part if need be; the part's
	 * failure is the rejection.
	 */
	async runCommand(
		workspace: string,
		extension: string,
		id: string,
	): Promise<void> {
		const control = this.#ui?.control;
		if (control === undefined) {
			throw new Error("the UI host is not running");
		}
		// The part may start, and its approval wait on the person.
		await control.request(
			"command/run",
			{ workspace, extension, id },
			10 * 60_000,
		);
	}

	/**
	 * A Workspace's settings changed (decision 23): its hosts' servers are
	 * told, and the broker tells `workspace.settings.onDidChange`.
	 */
	workspaceSettingsChanged(workspace: string, settings: SettingsTree): void {
		for (const host of this.#workspaces.get(workspace)?.hosts ?? [])
			host.run?.control?.notify("host/workspaceSettings", { settings });
		this.#ui?.control?.notify("broker/workspaceSettings", {
			workspace,
			settings,
		});
	}

	/** The theme changed: the broker tells `ui.onDidChangeTheme`. */
	themeChanged(): void {
		this.#ui?.control?.notify("broker/themeChanged", null);
	}

	/** The extensions changed (settings, an install): the broker is told, and the UI host its servers. */
	reconfigure(): void {
		const control = this.#ui?.control;
		if (control !== undefined) {
			this.#configure(control);
			this.#tellUiServers(control);
		}
		// The machine hosts' file kinds (`host/configuration` is read once).
		const kinds = this.#fileKinds();
		for (const record of this.#workspaces.values()) {
			for (const host of record.hosts ?? []) {
				const machine = host.run?.control;
				if (!host.roles.includes("machine") || machine === undefined) continue;
				if (!machine.closed) machine.notify("host/files/configure", { kinds });
			}
		}
	}

	/** The file kinds the enabled extensions declare (`files`), for a machine host. */
	#fileKinds(): FileKindWire[] {
		try {
			return fileKindsWire(this.#ports.extensions.config().extensions);
		} catch (failure: unknown) {
			// A lock that cannot be read: said by `#configure`; no kind is kept.
			this.#ports.log(`no file kind can be kept: ${text(failure)}`);
			return [];
		}
	}

	/**
	 * The servers `ui` parts declare (LS14), as the UI host runs them: read
	 * at its start, and sent again (`host/servers`) at each change of the
	 * extensions and after an approval.
	 */
	async #uiServers(): Promise<LspServerConfigWire[]> {
		let config: BrokerConfig;
		try {
			config = this.#ports.extensions.config();
		} catch (failure: unknown) {
			this.#ports.log(`no ui part's server can run: ${text(failure)}`);
			return [];
		}
		return uiServersWire(
			config.extensions,
			() => this.#ports.uiNode(),
			this.#ports.devhubVersion,
			(line) => {
				this.#ports.log(line);
				if (this.#ui !== undefined)
					keep(this.#ui.log, { level: "warn", text: line });
			},
		);
	}

	#tellUiServers(control: RpcPeer): void {
		void this.#uiServers().then((servers) => {
			if (!control.closed) control.notify("host/servers", { servers });
		});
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
	}

	/** What the broker asks main: approvals, deliveries, `ui` parts. */
	#serveBroker(control: RpcPeer): void {
		const { extensions } = this.#ports;
		control.handle("ext/approve", async ({ repository }) => {
			const approved = await extensions.approve(repository);
			// A `ui` part's servers run once it is approved (LS14).
			this.#tellUiServers(control);
			return { approved };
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
		// A page's Workspace, for `pages.open` (XT6): its facts, the folder the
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

	#connectSideToUi(workspace: string): void {
		const ui = this.#ui;
		const side = this.#sides.get(workspace);
		if (ui?.process === undefined || side === undefined) return;
		const channel = this.#ports.channel();
		ui.process.connect(
			{ type: "connect", peer: { kind: "side", workspace } },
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
			() => {
				if (host.run !== run) return;
				// Started again while its Workspace is inactive: it stays so.
				if (record.suspended) run.control?.notify("host/suspend", null);
				this.#setState(record, host, "running", undefined);
			},
		);
		if (host.roles.includes("machine")) {
			run.control.on("host/files", (state) => {
				if (host.run !== run || record.ended) return;
				this.#ports.files?.(record.id, state);
			});
		}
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
		const settings = await this.#ports.languageServers(
			record.id,
			host.roles,
			host.place,
		);
		const parts = await partServersWire(
			this.#ports.extensions,
			host.roles,
			host.place,
			host.folder,
			new Set(settings.map((one) => one.name)),
			this.#ports.devhubVersion,
			(line) => {
				this.#ports.log(line);
				keep(host.log, { level: "warn", text: line });
			},
			this.#ports.packages,
		);
		let workspaceSettings: SettingsTree = {};
		if (this.#ports.workspaceSettings)
			workspaceSettings = await this.#ports.workspaceSettings(record.id).then(
				({ settings: tree, problems }) => {
					// Main's log has them already (`WorkspaceSettings`).
					for (const problem of problems)
						keep(host.log, {
							level: "warn",
							text: `the settings: ${problem}`,
						});
					return tree;
				},
				(failure: unknown) => {
					const line = `the settings of ${record.id} could not be read, so its servers start without them: ${text(failure)}`;
					this.#ports.log(line);
					keep(host.log, { level: "warn", text: line });
					return {};
				},
			);
		return {
			folder: host.folder,
			servers: [...settings, ...parts],
			workspaceSettings,
			files: host.roles.includes("machine") ? this.#fileKinds() : [],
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

	/** Main's end of a host's control port: its hello, its log, its configuration. */
	#controlPeer(
		host: Supervised,
		port: MeshPort,
		name: string,
		configuration: () => HostConfiguration | Promise<HostConfiguration>,
		hello: () => void,
	): RpcPeer {
		const control = new RpcPeer(channelOfPort(port), {
			name,
			anomaly: (line) => {
				this.#ports.log(line);
				keep(host.log, { level: "warn", text: line });
			},
		});
		control.on("host/hello", (identity) => {
			keep(host.log, {
				level: "info",
				text: `hello from pid ${String(identity.pid)} on Node ${identity.node}`,
			});
			hello();
		});
		control.on("host/log", (line) => keep(host.log, line));
		control.handle("host/configuration", configuration);
		return control;
	}
}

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
