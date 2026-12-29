/**
 * The language servers each extension host is given, and whether it may run
 * a program of one (`docs/language-servers.md`, "The settings tree"): the settings'
 * and the parts' servers put together, judged before they are sent so a
 * refused one is said, and judged again at each spawn (`host/program`),
 * which is what keeps one from running. In a folder that is not trusted no
 * server of the Workspace runs, whatever its program (`untrusted`): what it
 * does with the folder's own code is its to say. The UI host's have no folder.
 */

import { rolesText } from "../../ipc/extensionHost.js";
import { settingsProblemText } from "../../model/settingsProblems.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { HostedServer } from "../../model/hostedServer.js";
import { joined } from "../../model/japaneseSpacing.js";
import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import type {
	HostConfiguration,
	HostLog,
	LspServerFailure,
	ProgramRefused,
	RpcMethods,
} from "../../ipc/extensionHost.js";
import type { BrokerConfig } from "../../ipc/extensionBroker.js";
import { failureText } from "../../model/failure.js";
import { machinePrefix } from "../../model/machineName.js";
import type { SettingsProblem } from "../../model/settingsProblems.js";
import {
	inAnyFolder,
	programTarget,
	programCoveredText,
	programSettingsOf,
	settingPath,
	withoutSetting,
} from "../../model/workspaceSettings.js";
import type { NodeProgram, ToolchainRuntime } from "../runtime/runtime.js";
import { keep, warner } from "./hostLog.js";
import { TrustEpoch, whyNotRun } from "./trustGate.js";
import type {
	AskedRoot,
	WhyUntrusted,
	WaitingForTrust,
	ProgramSide,
} from "./workspaceSettings.js";
import {
	partServersWire,
	uiServersWire,
	type PartServerSource,
	type SettingsPackages,
} from "./servers.js";

export interface HostServersPorts {
	/** What may run, and where each extension is on a place. */
	readonly extensions: PartServerSource;
	/**
	 * The language servers a Workspace's host runs, by its roles, read when
	 * it starts (`host/configuration`): a toolchain host the settings'
	 * `[editor.language_servers]`. The parts' declared servers are joined
	 * after them (`partServersWire`, through `extensions`).
	 */
	languageServers(
		workspace: WorkspaceId,
		roles: readonly PartRole[],
		place: ToolchainRuntime,
		/** Called when a package that was still being installed has been installed, or failed. */
		installed?: () => void,
	): Promise<readonly HostedServer[]>;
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
	 * Why each program a Workspace's server would run may not
	 * (`WorkspaceSettings.programsCovered`), or `undefined` when it may:
	 * `targets` are paths as the place that runs it names them, the
	 * machine's or its container's (`where`); `workspace` undefined: the UI
	 * host's, on this Mac, with no folder. One that throws counts every
	 * one as not allowed.
	 */
	programsCovered(
		workspace: WorkspaceId | undefined,
		targets: readonly string[],
		where: ProgramSide,
		delivered?: readonly boolean[],
	): Promise<readonly (string | undefined)[]>;
	/**
	 * Why nothing that can run a Workspace's folder's code may start for it
	 * (`WorkspaceSettings.whyUntrusted`), or `undefined` when its folder is
	 * trusted, and that of the other folder a server would start for
	 * (`asked`).
	 */
	whyUntrusted(
		workspace: WorkspaceId,
		asked?: AskedRoot,
	): Promise<WhyUntrusted | undefined>;
	/** These would have started, and wait for that (`WorkspaceSettings.waitsForTrust`). */
	waitsForTrust(workspace: WorkspaceId, waiting: WaitingForTrust): void;
	/**
	 * What of a Workspace's servers was left out for that (`source`: which
	 * host's), said for the Workspace with its settings' problems; none
	 * takes it down (`WorkspaceSettings.serverProblems`).
	 */
	serverProblems(
		workspace: WorkspaceId,
		source: string,
		problems: readonly SettingsProblem[],
	): void;
	/** DevHub's version: a server's `${devhub.version}` (`SERVER_OPTION_VARIABLES`). */
	readonly devhubVersion: string;
	/** A line for main's log. */
	log(line: string): void;
}

/** A host as its servers see it. */
export interface ServedHost {
	/**
	 * The servers last given to its host (`host/configuration`,
	 * `host/servers`), by name: what a program it asks about
	 * (`host/program`) is judged against.
	 */
	sent: ReadonlyMap<string, HostedServer>;
	/**
	 * The servers a refusal at their spawn is said for
	 * (`<roles> host spawn:<server>`), each with the Workspace it is said
	 * for: taken down when the server is no longer given.
	 */
	readonly spawnRefused: Map<string, WorkspaceId>;
	/** Servers of its that do not run are said for its Workspace (`HostServers.failing`). */
	failing: boolean;
	readonly roles: readonly PartRole[];
	readonly log: HostLog[];
}

/** A Workspace's host: one with a place, and the folder there. */
export interface PlacedHost extends ServedHost {
	readonly place: ToolchainRuntime;
	/** The Workspace's folder on its machine. */
	readonly folder: string;
}

type ProgramAsked = RpcMethods["host/program"]["params"];

/** A host's servers as it is told them (`host/configuration`, `host/servers`). */
type ServersGiven = Pick<HostConfiguration, "servers" | "problems">;

/** Where a Workspace host's programs are judged (`#frame`). */
type Frame =
	| { readonly folder: string; readonly where: ProgramSide }
	| { readonly folder: undefined; readonly unmounted: string };

/** A host's servers, and what keeps others from it (`HostConfiguration.problems`). */
interface Named {
	readonly servers: HostedServer[];
	readonly problems: readonly string[];
}

/** Whose problems a host's are said as (`serverProblems`): one source for what is said, and taken down, together. */
export function problemSource(
	{ roles }: Pick<ServedHost, "roles">,
	/** Its servers as they are judged before they are sent; those that do not run; the refusal of one's spawn. */
	what: "judged" | "running" | { readonly spawn: string },
): string {
	const host = `${rolesText(roles)} host`;
	if (what === "judged") return host;
	return what === "running" ? `${host} running` : `${host} spawn:${what.spawn}`;
}

/** Where the person declared server `name`. */
function declaredAt(name: string): string {
	return `[editor.language_servers.${name}]`;
}

/** Where a server is declared: the person's settings, or its extension's manifest. */
function declaredIn(server: Pick<HostedServer, "name" | "source">): string {
	return server.source.kind === "settings"
		? declaredAt(server.name)
		: `${server.source.extension} のマニフェスト`;
}

export class HostServers {
	readonly #ports: HostServersPorts;
	readonly #trust = new TrustEpoch();

	constructor(ports: HostServersPorts) {
		this.#ports = ports;
	}

	/** The trust now, as a number that changes with it. */
	get trust(): number {
		return this.#trust.now;
	}

	/** Which folders are trusted changed; the trust from now on. */
	trustChanged(): number {
		return this.#trust.changed();
	}

	/**
	 * The servers `ui` parts declare, as the UI host runs them: read
	 * at its start, and sent again (`host/servers`) at each change of the
	 * extensions and after an approval.
	 */
	async ofUi(ui: ServedHost): Promise<Named> {
		let config: BrokerConfig;
		try {
			config = this.#ports.extensions.config();
		} catch (failure: unknown) {
			const line = `no ui part's server can run: ${failureText(failure)}`;
			this.#ports.log(line);
			return { servers: [], problems: [line] };
		}
		const problems: string[] = [];
		const say = warner(ui.log, this.#ports.log);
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
			for (const one of programSettingsOf(server.settings))
				asked.push({ server: at, ...one });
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
					? "ui パートのサーバーはすべてのワークスペースに共通なので、フォルダの中のプログラムを指せません"
					: covered[at];
			if (why === undefined) continue;
			const server = out[one.server]!;
			out[one.server] = {
				...server,
				settings: withoutSetting(server.settings, one.key),
			};
			say(
				`サーバー ${server.name} の既定値 ${JSON.stringify(one.key)} は ${JSON.stringify(one.value)} を指していますが、${why}。使いません`,
			);
		}
		return { servers: out, problems };
	}

	/**
	 * A Workspace host's servers: the settings' and its parts', none to be
	 * started while its folder is not trusted (`untrusted`), with no program
	 * in an untrusted folder else (`#gated`). The settings tree is not
	 * read for them, so building them again (`trustChanged`) tells nothing.
	 */
	async of(
		workspace: WorkspaceId,
		host: PlacedHost,
		installed: () => void,
	): Promise<Named> {
		const problems: string[] = [];
		// The settings' servers are the toolchain's: a refused settings file
		// is said where they would be.
		const refusal = host.roles.includes("toolchain")
			? this.#ports.settingsRefusal?.()
			: undefined;
		if (refusal !== undefined) problems.push(refusal);
		const settings = await this.#ports.languageServers(
			workspace,
			host.roles,
			host.place,
			// A package installed after the host was answered: its servers again.
			installed,
		);
		const say = warner(host.log, this.#ports.log);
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
			servers: await this.#gated(workspace, host, [...settings, ...parts]),
			problems,
		};
	}

	/**
	 * Where a Workspace host's programs are judged: its folder as its place
	 * names it (a container's by its mounts), and which place that is. A
	 * folder not mounted there (`unmounted`) has no paths there to tell in
	 * it from out of it, so every program there counts as in the folder.
	 */
	#frame(host: PlacedHost): Frame {
		const folder = host.place.paths.toToolchain(host.folder);
		if (folder === undefined)
			return {
				folder,
				unmounted: joined(
					`ワークスペースのフォルダ ${host.folder} が`,
					machinePrefix(host.place.names, "に"),
					"マウントされていないため、そこのプログラムはフォルダの中にあるものとして扱います",
				),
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
		workspace: WorkspaceId,
		host: PlacedHost,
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
	 * host's place (`#frame`). While the Workspace's own folder is not
	 * trusted, every server is `untrusted` and none is judged further: that
	 * is said once, for the folder (`WorkspaceSettings.untrusted`).
	 */
	async #gated(
		workspace: WorkspaceId,
		host: PlacedHost,
		servers: readonly HostedServer[],
	): Promise<HostedServer[]> {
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
			for (const { key, value } of programSettingsOf(server.settings)) {
				asked.push({ server: at, key, value });
				targets.push(
					frame.folder === undefined
						? value
						: programTarget(key, value, frame.folder),
				);
			}
		});
		const source = problemSource(host, "judged");
		// One the person declared whose package could not be had.
		const problems: SettingsProblem[] = servers.flatMap((server) =>
			server.source.kind === "settings" && server.unavailable !== undefined
				? [
						{
							file: declaredAt(server.name),
							kind: "package",
							server: server.name,
							message: server.unavailable,
						},
					]
				: [],
		);
		const untrusted = (await this.#ports.whyUntrusted(workspace))?.reason.shown;
		if (untrusted !== undefined || targets.length === 0) {
			this.#ports.serverProblems(workspace, source, problems);
			return untrusted === undefined
				? [...servers]
				: servers.map((server) => ({ ...server, untrusted }));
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
		asked.forEach((one, at) => {
			const why = covered[at];
			if (why === undefined) return;
			const server = out[one.server]!;
			const file = declaredIn(server);
			if ("word" in one) {
				const word = servers[one.server]?.command[one.word] ?? "";
				const message = `言語サーバー ${server.name} は ${JSON.stringify(word)} を実行しますが、${why}。そのため起動しません`;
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
					message: `言語サーバー ${server.name} の既定値 ${programCoveredText(one.key, one.value, why)}`,
				});
			}
		});
		for (const problem of problems)
			keep(host.log, {
				level: "warn",
				text: settingsProblemText(problem),
			});
		this.#ports.serverProblems(workspace, source, problems);
		return out;
	}

	/** A document of `servers` was opened at `host` (`host/serversWanted`): those that wait for its folder's trust are said. */
	wanted(
		workspace: WorkspaceId,
		host: ServedHost,
		servers: readonly string[],
	): void {
		const waiting = servers.filter(
			(server) => host.sent.get(server)?.untrusted !== undefined,
		);
		if (waiting.length > 0)
			this.#ports.waitsForTrust(workspace, { servers: waiting });
	}

	/**
	 * `named` as `host` is told it, and kept as what it was last given
	 * (`sent`); a refusal at the spawn of a server no longer among them is
	 * taken down.
	 */
	given(host: ServedHost, named: Named): ServersGiven {
		host.sent = new Map(named.servers.map((server) => [server.name, server]));
		for (const [server, workspace] of host.spawnRefused) {
			if (host.sent.has(server)) continue;
			this.#spawnRefused(host, workspace, server, undefined);
		}
		return {
			servers: named.servers,
			...(named.problems.length === 0 ? {} : { problems: named.problems }),
		};
	}

	/**
	 * What `host` said of its servers that do not run (`host/serverFailures`;
	 * none once it is gone), said for `workspace` when the person declared the
	 * server: an extension's own is in the Editor's status bar alone.
	 */
	failing(
		workspace: WorkspaceId,
		host: ServedHost,
		failures: readonly LspServerFailure[],
	): void {
		const problems = failures.flatMap(({ server, message, reason }) =>
			host.sent.get(server)?.source.kind === "settings"
				? [
						{
							file: declaredAt(server),
							kind: "server" as const,
							server,
							message,
							reason,
						},
					]
				: [],
		);
		if (problems.length === 0 && !host.failing) return;
		host.failing = problems.length > 0;
		this.#ports.serverProblems(
			workspace,
			problemSource(host, "running"),
			problems,
		);
	}

	/**
	 * Says, or takes down (`problem` undefined), the refusal of `server`'s
	 * spawn for `workspace`.
	 */
	#spawnRefused(
		host: ServedHost,
		workspace: WorkspaceId,
		server: string,
		problem: SettingsProblem | undefined,
	): void {
		if (problem === undefined) {
			if (!host.spawnRefused.delete(server)) return;
		} else host.spawnRefused.set(server, workspace);
		this.#ports.serverProblems(
			workspace,
			problemSource(host, { spawn: server }),
			problem === undefined ? [] : [problem],
		);
	}

	/** Why each of `targets` may not run (`programsCovered`, `whyNotRun`). */
	#covered(
		workspace: WorkspaceId | undefined,
		targets: readonly string[],
		where: ProgramSide,
		delivered: readonly boolean[] = [],
	): Promise<readonly (string | undefined)[]> {
		return whyNotRun(targets, () =>
			this.#ports.programsCovered(
				workspace,
				targets,
				where,
				...(delivered.some(Boolean) ? [delivered] : []),
			),
		);
	}

	/**
	 * Whether the UI host may spawn a server's program (`#judgeProgram`): it
	 * serves every Workspace, so it has no folder.
	 */
	judgeOnUi(
		ui: ServedHost,
		asked: ProgramAsked,
	): Promise<ProgramRefused | null> {
		return this.#judgeProgram(
			ui,
			undefined,
			undefined,
			asked,
			(targets, delivered) =>
				this.#covered(undefined, targets, "machine", delivered),
		);
	}

	/** Whether a Workspace's host may (`#judgeProgram`), in its place's frame. */
	judgeOn(
		workspace: WorkspaceId,
		host: PlacedHost,
		asked: ProgramAsked,
	): Promise<ProgramRefused | null> {
		const frame = this.#frame(host);
		return this.#judgeProgram(
			host,
			workspace,
			frame,
			asked,
			(targets, delivered) =>
				this.#inFrame(workspace, host, frame, targets, delivered),
		);
	}

	/**
	 * Whether a host may spawn a server's program (`host/program`), asked
	 * just before each spawn: what it runs is what is judged here, so a
	 * program that appeared, or a folder whose trust was taken back, since
	 * its servers were sent is refused all the same. Judged in the frame of
	 * the place that runs it (`frame`; none: the UI host's, which has no
	 * folder):
	 *
	 * - its program, `argv[0]`, an absolute path (a name the host found on
	 *   `PATH`);
	 * - each other word that is an absolute path, and each that is a word
	 *   of the command it was sent that named `${root}` (`rooted`), by its
	 *   text wherever it stands (a part's `resolveLaunch` may put words
	 *   before it);
	 * - each program its settings name (`PROGRAM_SETTINGS`), as the host
	 *   gives them to the server;
	 *
	 * DevHub's own words (the leading `delivered` ones where they were
	 * sent: a package's program, or `${node}`; and `extensionWords`, files
	 * of the delivered extension, by their text) are judged only for being
	 * in the Workspace's folder; a word that named `${root}` never is. Before
	 * any of them the trust of the folders whose code it would run is asked
	 * (`whyUntrusted`): the Workspace's, and the one it is started for
	 * (`root`), another's when a file of another repository is open. One not
	 * trusted, it waits for that (`untrusted`, `waitsForTrust`), whatever it
	 * was sent as: nothing is wrong with the server. A judgement during which
	 * trust changed is made again. Why it is refused is said for the Workspace
	 * (`<roles> host spawn:<server>`), unless the server was sent
	 * `unavailable` (said where that was decided) or is no longer given once
	 * judged, and taken down once allowed or no longer given; the answer is
	 * why not, or `null`.
	 */
	async #judgeProgram(
		host: ServedHost,
		workspace: WorkspaceId | undefined,
		frame: Frame | undefined,
		asked: ProgramAsked,
		covered: (
			targets: readonly string[],
			delivered: readonly boolean[],
		) => Promise<readonly (string | undefined)[]>,
	): Promise<ProgramRefused | null> {
		const { server, root } = asked;
		const judged = await this.#trust.settled(async () => {
			const waits =
				workspace === undefined
					? undefined
					: await this.#ports.whyUntrusted(
							workspace,
							frame?.folder === undefined || root === frame.folder
								? undefined
								: { root, where: frame.where },
						);
			return {
				waits,
				refused:
					waits?.reason.message ??
					(await this.#judgedOnce(host, frame?.folder, asked, covered)),
			};
		});
		const { waits, refused } =
			"value" in judged
				? judged.value
				: { waits: undefined, refused: judged.unsettled };
		const wire = host.sent.get(server);
		const file = wire === undefined ? "拡張機能ホスト" : declaredIn(wire);
		const notRun = `言語サーバー ${server} は実行しません: ${refused}`;
		if (refused !== null)
			keep(host.log, {
				level: "warn",
				text: notRun,
			});
		// A server sent `unavailable` is said where that was decided
		// (`#gated`, or the server's build), not again here; one no longer
		// given (servers sent again while it was judged) is not said at all.
		if (workspace !== undefined)
			this.#spawnRefused(
				host,
				workspace,
				server,
				refused === null ||
					wire === undefined ||
					waits !== undefined ||
					refused === wire.unavailable
					? undefined
					: {
							file,
							kind: "program",
							message: notRun,
						},
			);
		if (waits !== undefined && workspace !== undefined) {
			const { reason, other } = waits;
			this.#ports.waitsForTrust(workspace, {
				servers: [server],
				...(other === undefined ? {} : { other }),
			});
			return {
				kind: "untrusted",
				reason: reason.shown,
				folder: other?.folder ?? null,
			};
		}
		return refused === null ? null : { kind: "refused", reason: refused };
	}

	/** `#judgeProgram`'s one judgement, under the trust as it is now. */
	async #judgedOnce(
		host: ServedHost,
		folder: string | undefined,
		{ server, argv, programs }: ProgramAsked,
		covered: (
			targets: readonly string[],
			delivered: readonly boolean[],
		) => Promise<readonly (string | undefined)[]>,
	): Promise<string | null> {
		const wire = host.sent.get(server);
		if (wire === undefined)
			return `DevHub はこのホストに ${server} という言語サーバーを渡していません`;
		if (wire.unavailable !== undefined) return wire.unavailable;
		const program = argv[0] ?? "";
		if (!program.startsWith("/"))
			return `プログラム ${JSON.stringify(program)} が絶対パスではありません`;
		const asked: { what: string; path: string; delivered: boolean }[] = [];
		const refused: string[] = [];
		const rooted = new Set((wire.rooted ?? []).map((at) => wire.command[at]));
		const own = new Set(wire.extensionWords ?? []);
		argv.forEach((word, at) => {
			const what = at === 0 ? "プログラム" : "引数";
			// A word that named `${root}` is the folder's, whatever else it is.
			if (at > 0 && rooted.has(word)) {
				if (folder === undefined)
					refused.push(
						`${JSON.stringify(word)} はフォルダを指していますが、このホストにはフォルダがありません`,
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
					`${key} が指す ${JSON.stringify(value)} はワークスペースのフォルダの中ですが、このホストにはワークスペースのフォルダがありません`,
				);
				continue;
			}
			asked.push({
				what: `${key} が指すプログラム`,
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
}
