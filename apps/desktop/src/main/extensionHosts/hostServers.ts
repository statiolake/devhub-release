/**
 * The language servers each extension host is given, and whether it may run a
 * program of one (`docs/language-servers.md`, "The settings tree"): the
 * settings' and the parts' servers put together, judged before they are sent so
 * a refused one is said, and judged again at each spawn, which is what keeps
 * one from running.
 */

import type { WorkspaceSide } from "../../model/workspaceFile.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { HostedServer } from "../../model/hostedServer.js";
import { joined } from "../../model/japaneseSpacing.js";
import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import {
	type ServersGiven,
	rolesText,
	type HostLog,
	type LspServerFailure,
	type ProgramRefused,
	type ProgramAsked,
} from "../../ipc/extensionHost.js";
import type { BrokerConfig } from "../../ipc/extensionBroker.js";
import { failureText } from "../../model/failure.js";
import { machinePrefix } from "../../model/machineName.js";
import {
	settingsProblemText,
	type SettingsProblem,
} from "../../model/settingsProblems.js";
import {
	inAnyFolder,
	programTarget,
	programCoveredText,
	programSettingsOf,
	settingPath,
	withoutSetting,
	type ProgramSetting,
} from "../../model/workspaceSettings.js";
import type { NodeProgram, ToolchainRuntime } from "../runtime/runtime.js";
import { keep, warner } from "./hostLog.js";
import { TrustEpoch, whyNotRun } from "./trustGate.js";
import type { WorkspaceSettings } from "./workspaceSettings.js";
import {
	partServersWire,
	uiServersWire,
	type PartServerSource,
	type SettingsPackages,
} from "./servers.js";
import { isAbsolutePath } from "../../model/pathNames.js";

export interface HostServersPorts {
	readonly extensions: PartServerSource;
	languageServers(
		workspaceId: WorkspaceId,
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
	uiNode(): Promise<NodeProgram>;
	/** What resolves a part's server's `package`; none: such a server is not run. */
	readonly packages?: SettingsPackages;
	readonly programsCovered: WorkspaceSettings["programsCovered"];
	readonly whyUntrusted: WorkspaceSettings["whyUntrusted"];
	readonly waitsForTrust: WorkspaceSettings["waitsForTrust"];
	readonly serverProblems: WorkspaceSettings["serverProblems"];
	readonly devhubVersion: string;
	log(line: string): void;
}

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
	failing: boolean;
	readonly roles: readonly PartRole[];
	readonly log: HostLog[];
}

export interface PlacedHost extends ServedHost {
	readonly place: ToolchainRuntime;
	/** The Workspace's folder on its machine. */
	readonly folder: string;
}

type Frame =
	| { readonly folder: string; readonly where: WorkspaceSide }
	| { readonly folder: undefined; readonly unmounted: string };

interface Named extends Required<ServersGiven> {
	readonly servers: HostedServer[];
}

/** Whose problems a host's are said as (`serverProblems`): one source for what is said, and taken down, together. */
export function problemSource(
	{ roles }: Pick<ServedHost, "roles">,
	/** Its servers as they are judged before they are sent; those that do not run; the refusal of one's spawn. */
	what:
		| { readonly kind: "judged" }
		| { readonly kind: "running" }
		| { readonly kind: "spawn"; readonly server: string },
): string {
	const host = `${rolesText(roles)} host`;
	switch (what.kind) {
		case "judged":
			return host;
		case "running":
			return `${host} running`;
		case "spawn":
			return `${host} spawn:${what.server}`;
	}
}

function keptProblems(say: (line: string) => void) {
	const problems: string[] = [];
	const problem = (line: string): void => {
		say(line);
		problems.push(line);
	};
	return { problems, problem };
}

function declaredAt(name: string): string {
	return `[editor.language_servers.${name}]`;
}

function declaredIn(server: Pick<HostedServer, "name" | "source">): string {
	return server.source.kind === "settings"
		? declaredAt(server.name)
		: `${server.source.repository} のマニフェスト`;
}

/** A setting that names a program, and which of the servers asked about it is of. */
type AskedProgram = ProgramSetting & { readonly server: number };

export class HostServers {
	readonly #ports: HostServersPorts;
	readonly #trust = new TrustEpoch();

	constructor(ports: HostServersPorts) {
		this.#ports = ports;
	}

	get trust(): number {
		return this.#trust.now;
	}

	trustChanged(): number {
		return this.#trust.changed();
	}

	async ofUi(ui: ServedHost): Promise<Named> {
		let config: BrokerConfig;
		try {
			config = this.#ports.extensions.config();
		} catch (failure: unknown) {
			const line = `no ui part's server can run: ${failureText(failure)}`;
			this.#ports.log(line);
			return { servers: [], problems: [line] };
		}
		const say = warner(ui.log, this.#ports.log);
		const { problems, problem } = keptProblems(say);
		const servers = await uiServersWire(
			config.extensions,
			() => this.#ports.uiNode(),
			this.#ports.devhubVersion,
			say,
			problem,
		);
		// Their defaults that name a program (`PROGRAM_SETTINGS`): with no
		// folder, one in "the Workspace's folder" is left out, and one by
		// an absolute path is judged as the person's own (no folder).
		const asked: AskedProgram[] = [];
		servers.forEach((server, at) => {
			for (const one of programSettingsOf(server.settings))
				asked.push({ server: at, ...one });
		});
		const absolute = asked.filter(({ value }) => !inAnyFolder(value));
		const covered = await this.#covered(
			undefined,
			absolute.map((one) => programTarget(one, "/")),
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
	 * A Workspace host's servers: the settings' and its parts'. The settings tree
	 * is not read for them, so building them again (`trustChanged`) tells
	 * nothing.
	 */
	async of(
		workspaceId: WorkspaceId,
		host: PlacedHost,
		installed: () => void,
	): Promise<Named> {
		const say = warner(host.log, this.#ports.log);
		const { problems, problem } = keptProblems(say);
		// The settings' servers are the toolchain's: a refused settings file
		// is said where they would be.
		const refusal = host.roles.includes("toolchain")
			? this.#ports.settingsRefusal?.()
			: undefined;
		if (refusal !== undefined) problems.push(refusal);
		const settings = await this.#ports.languageServers(
			workspaceId,
			host.roles,
			host.place,
			// A package installed after the host was answered: its servers again.
			installed,
		);
		const parts = await partServersWire(
			this.#ports.extensions,
			host.roles,
			host.place,
			host.folder,
			new Set(settings.map((one) => one.name)),
			this.#ports.devhubVersion,
			say,
			this.#ports.packages,
			problem,
		);
		return {
			servers: await this.#gated(workspaceId, host, [...settings, ...parts]),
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
		workspaceId: WorkspaceId,
		host: PlacedHost,
		frame: Frame,
		targets: readonly string[],
		delivered: readonly boolean[] = [],
	): Promise<readonly (string | undefined)[]> {
		if (frame.folder !== undefined)
			return this.#covered(workspaceId, targets, frame.where, delivered);
		if (targets.length === 0) return [];
		const [why] = await this.#covered(workspaceId, [host.folder], "machine");
		return targets.map((): string | undefined =>
			why === undefined ? undefined : `${frame.unmounted}: ${why}`,
		);
	}

	/**
	 * `servers` as they are sent: one whose program may not run is `unavailable`,
	 * and a part's default that names such a program is left out, each said for
	 * the Workspace.
	 *
	 * While the Workspace's own folder is not trusted every server is `untrusted`
	 * and none is judged further: that is said once, for the folder
	 * (`WorkspaceSettings.untrusted`).
	 */
	async #gated(
		workspaceId: WorkspaceId,
		host: PlacedHost,
		servers: readonly HostedServer[],
	): Promise<HostedServer[]> {
		type Asked =
			| { readonly server: number; readonly word: number }
			| AskedProgram;
		const asked: Asked[] = [];
		const targets: string[] = [];
		const frame = this.#frame(host);
		servers.forEach((server, at) => {
			const judged = (word: string, index: number): boolean =>
				server.source.kind === "settings"
					? index === 0 && word.includes("/") && !isAbsolutePath(word)
					: (server.rooted ?? []).includes(index);
			server.command.forEach((word, index) => {
				if (!judged(word, index)) return;
				asked.push({ server: at, word: index });
				targets.push(
					frame.folder === undefined ? word : settingPath(word, frame.folder),
				);
			});
			for (const one of programSettingsOf(server.settings)) {
				asked.push({ server: at, ...one });
				targets.push(
					frame.folder === undefined
						? one.value
						: programTarget(one, frame.folder),
				);
			}
		});
		const source = problemSource(host, { kind: "judged" });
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
		const untrusted = (await this.#ports.whyUntrusted(workspaceId))?.reason
			.shown;
		if (untrusted !== undefined || targets.length === 0) {
			this.#ports.serverProblems(workspaceId, source, problems);
			return untrusted === undefined
				? [...servers]
				: servers.map((server) => ({ ...server, untrusted }));
		}
		const covered = await this.#inFrame(workspaceId, host, frame, targets);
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
					message: `言語サーバー ${server.name} の既定値 ${programCoveredText(one, why)}`,
				});
			}
		});
		for (const problem of problems)
			keep(host.log, {
				level: "warn",
				text: settingsProblemText(problem),
			});
		this.#ports.serverProblems(workspaceId, source, problems);
		return out;
	}

	/**
	 * A document of `servers` was opened at `host`: those that wait for its
	 * folder's trust are said.
	 */
	wanted(
		workspaceId: WorkspaceId,
		host: ServedHost,
		servers: readonly string[],
	): void {
		const waiting = servers.filter(
			(server) => host.sent.get(server)?.untrusted !== undefined,
		);
		if (waiting.length > 0)
			this.#ports.waitsForTrust(workspaceId, { servers: waiting });
	}

	/**
	 * `named` as `host` is told it, and kept as what it was last given
	 * (`sent`); a refusal at the spawn of a server no longer among them is
	 * taken down.
	 */
	given(host: ServedHost, named: Named): ServersGiven {
		host.sent = new Map(named.servers.map((server) => [server.name, server]));
		for (const [server, workspaceId] of host.spawnRefused) {
			if (host.sent.has(server)) continue;
			this.#spawnRefused(host, workspaceId, server, undefined);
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
		workspaceId: WorkspaceId,
		host: ServedHost,
		failures: readonly LspServerFailure[],
	): void {
		const problems = failures.flatMap((failure) =>
			host.sent.get(failure.server)?.source.kind === "settings"
				? [
						{
							file: declaredAt(failure.server),
							kind: "server" as const,
							...failure,
						},
					]
				: [],
		);
		if (problems.length === 0 && !host.failing) return;
		host.failing = problems.length > 0;
		this.#ports.serverProblems(
			workspaceId,
			problemSource(host, { kind: "running" }),
			problems,
		);
	}

	#spawnRefused(
		host: ServedHost,
		workspaceId: WorkspaceId,
		server: string,
		problem: SettingsProblem | undefined,
	): void {
		if (problem === undefined) {
			if (!host.spawnRefused.delete(server)) return;
		} else host.spawnRefused.set(server, workspaceId);
		this.#ports.serverProblems(
			workspaceId,
			problemSource(host, { kind: "spawn", server }),
			problem === undefined ? [] : [problem],
		);
	}

	#covered(
		workspaceId: WorkspaceId | undefined,
		targets: readonly string[],
		where: WorkspaceSide,
		delivered: readonly boolean[] = [],
	): Promise<readonly (string | undefined)[]> {
		return whyNotRun(targets, () =>
			this.#ports.programsCovered(
				workspaceId,
				targets,
				where,
				...(delivered.some(Boolean) ? [delivered] : []),
			),
		);
	}

	/** It serves every Workspace, so its programs are judged with no folder. */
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

	judgeOn(
		workspaceId: WorkspaceId,
		host: PlacedHost,
		asked: ProgramAsked,
	): Promise<ProgramRefused | null> {
		const frame = this.#frame(host);
		return this.#judgeProgram(
			host,
			workspaceId,
			frame,
			asked,
			(targets, delivered) =>
				this.#inFrame(workspaceId, host, frame, targets, delivered),
		);
	}

	/**
	 * Whether a host may spawn a server's program (`host/program`), asked just
	 * before each spawn: what it runs is what is judged here, so a program that
	 * appeared, or a folder whose trust was taken back, since its servers were
	 * sent is refused all the same. Which of its words and settings are judged,
	 * and how, is `docs/language-servers.md`'s, "The settings tree". `frame`: the
	 * place that runs it; none is the UI host's, which has no folder. The answer
	 * is why not, or `null`.
	 *
	 * Before any of them the trust of the folders whose code it would run is
	 * asked (`whyUntrusted`): not trusted, it waits for that, whatever it was
	 * sent as, and nothing is wrong with the server.
	 *
	 * A refusal is said for the Workspace, unless the server was sent
	 * `unavailable` (said where that was decided) or is no longer given once
	 * judged, and taken down once allowed or no longer given.
	 */
	async #judgeProgram(
		host: ServedHost,
		workspaceId: WorkspaceId | undefined,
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
				workspaceId === undefined
					? undefined
					: await this.#ports.whyUntrusted(
							workspaceId,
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
			judged.kind === "ok"
				? judged.value
				: { waits: undefined, refused: judged.refusal };
		const wire = host.sent.get(server);
		const file = wire === undefined ? "拡張機能ホスト" : declaredIn(wire);
		const notRun = `言語サーバー ${server} は実行しません: ${refused}`;
		if (refused !== null)
			keep(host.log, {
				level: "warn",
				text: notRun,
			});
		if (workspaceId !== undefined)
			this.#spawnRefused(
				host,
				workspaceId,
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
		if (waits !== undefined && workspaceId !== undefined) {
			const { reason, other } = waits;
			this.#ports.waitsForTrust(workspaceId, {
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
		if (!isAbsolutePath(program))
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
			// Any word that may be a path, one no program can be given included.
			if (!word.startsWith("/")) return;
			// DevHub's own: the leading words it resolved, where it sent
			// them, and a file of the delivered extension, by its text.
			const delivered =
				(at < (wire.delivered ?? 0) && word === wire.command[at]) ||
				own.has(word);
			asked.push({ what, path: word, delivered });
		});
		for (const one of programs) {
			const { key, value } = one;
			if (folder === undefined && inAnyFolder(value)) {
				refused.push(
					`${key} が指す ${JSON.stringify(value)} はワークスペースのフォルダの中ですが、このホストにはワークスペースのフォルダがありません`,
				);
				continue;
			}
			asked.push({
				what: `${key} が指すプログラム`,
				path: programTarget(one, folder),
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
