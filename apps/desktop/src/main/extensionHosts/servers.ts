/**
 * The language servers a host is told it runs (`host/configuration`): a
 * toolchain host the settings' `[editor.language_servers]`, each with
 * its `source`; and the servers parts declare (`partServersWire`), joined
 * by main's `#configuration` in `hosts.ts`.
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
import { WORKSPACE_SIDES } from "../../model/workspaceFile.js";
import { orLate } from "../orLate.js";
import { type Reason } from "../../model/refusal.js";
import { isRecord } from "../../model/record.js";
import type { HostedServer } from "../../model/hostedServer.js";
import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type { Config } from "../../model/config.js";
import type { LanguageServerPackages } from "../languageServers/packages.js";
import { extensionCommandId } from "../../model/keybindings.js";
import type { BrokerConfig } from "../../ipc/extensionBroker.js";
import {
	DEVHUB_VERSION,
	EXTENSION_DIRECTORY,
	EXTENSION_VERSION,
	NODE_PROGRAM,
	placeWord,
	type ServerDeclaration,
	WORKSPACE_FOLDER,
} from "../../model/extensions/manifest.js";
import { type NodeProgram, type ToolchainRuntime } from "../runtime/runtime.js";
import { machineName, machinePrefix } from "../../model/machineName.js";
import { joined } from "../../model/japaneseSpacing.js";
import { failureReason } from "../failureReason.js";
import { isWithin } from "../../model/pathWithin.js";
import { timeOfDay } from "../../model/clockTime.js";
import type { LspServerInfo } from "../../ipc/extensionHost.js";

/** What installs a server's `package`. */
export type SettingsPackages = Pick<
	LanguageServerPackages,
	"installed" | "tryAgain" | "lookAgain" | "onDidChange"
>;

/**
 * How long a host's answer waits for a package being installed
 * before it is told the server is `installing`: an install already made
 * is answered at once, a first download or `go install` is not waited for.
 */
export const INSTALL_WAIT_MS = 2_000;

const noNode = (why: Reason) => `${NODE_PROGRAM} がありません: ${why.shown}`;

/**
 * The settings' servers, for a host of `roles` on `place`: a server naming
 * a `package` resolved by `packages` (installed here and delivered to the
 * place, or `unavailable` with why), concurrently, in the settings' order.
 * A package still being installed after `waitMs` is `installing`, and
 * `installed` is called when its install ends, either way, for the host
 * to be sent its servers again. That next answer is the outcome of the one
 * install every host shares (`packages`), not a second one.
 */
export async function languageServersWire(
	editor: Pick<Config["editor"], "language_servers">,
	roles: readonly PartRole[],
	place: ToolchainRuntime,
	packages: Pick<SettingsPackages, "installed">,
	installed: () => void = () => undefined,
	waitMs = INSTALL_WAIT_MS,
	now: () => number = Date.now,
): Promise<HostedServer[]> {
	if (!roles.includes("toolchain")) return [];
	return Promise.all(
		Object.entries(editor.language_servers).map(([name, server]) => {
			const base: HostedServer = {
				name,
				source: { kind: "settings" },
				command: [...server.command],
				languages: [...server.languages],
				rootMarkers: [...server.root_markers],
				rootRequired: server.root_required,
				disable: [...server.disable],
				// What it is told is the settings tree's:
				// a settings server has no defaults of its own.
				settings: {},
				initOptions: {},
				...(server.init_options_section === undefined
					? {}
					: { initOptionsSection: server.init_options_section }),
			};
			if (server.package === undefined) return Promise.resolve(base);
			const since = now();
			const wire = packages.installed(
				base,
				{ ...server, package: server.package },
				place,
			);
			return orLate(wire, waitMs, undefined).then((done) => {
				if (done !== undefined) return done;
				void wire.then(installed);
				return {
					...base,
					installing: `${joined("DevHub が", machinePrefix(place.names), "パッケージ")} ${server.package}${server.version === undefined ? "" : ` ${server.version}`} をインストールしています（${timeOfDay(since, "seconds")} から）。終わると言語サーバーが起動します`,
				};
			});
		}),
	);
}

/** What `partServersWire` needs of the extensions (`HostsExtensions`'s). */
export interface PartServerSource {
	config(): BrokerConfig;
	deliver(repository: ExtensionKey, place: ToolchainRuntime): Promise<string>;
}

/**
 * The servers parts declare (the manifest `servers`), for a host of
 * `roles` on `place`: each runnable extension's `machine` or `toolchain`
 * part of those roles, approved for that role (declaring a
 * server is part of what the approval shows; the `languages` capability is
 * a part's API to its own servers, not their running). Its `command` has
 * `${extension}` (the extension delivered on the place) and `${root}` (the
 * Workspace's folder as the place sees it) resolved.
 *
 * A server that cannot be run here is never left out: it is
 * `unavailable` with why (its extension not delivered, its `${root}` or
 * `${node}` not there, a package with nothing to install it), so the host
 * shows it failed for each document of its languages. A name already
 * taken (a settings server's, or another part's) cannot be a second
 * server of that name: it is `problem`, which the host shows as long as it
 * holds. A server naming a mason-registry `package` is resolved by
 * `packages` as a settings server is, its arguments' `${extension}` and
 * `${root}` resolved likewise; one that could not be had is `unavailable`.
 */
export async function partServersWire(
	source: PartServerSource,
	roles: readonly PartRole[],
	place: ToolchainRuntime,
	folder: string,
	taken: ReadonlySet<string>,
	devhubVersion: string,
	log: (line: string) => void,
	packages?: Pick<SettingsPackages, "installed">,
	problem: (line: string) => void = log,
): Promise<HostedServer[]> {
	const names = new Set(taken);
	// The folder as the place names it: none when it is not mounted there.
	const root = place.paths.toToolchain(folder);
	const out: HostedServer[] = [];
	for (const extension of source.config().extensions) {
		const declared = WORKSPACE_SIDES.flatMap((role) => {
			const part = extension.manifest.parts[role];
			if (part === undefined || !roles.includes(role)) return [];
			if (extension.approved[role] === undefined) return [];
			return part.servers;
		});
		if (declared.length === 0) continue;
		let directory: string | undefined;
		let undelivered: string | undefined;
		try {
			directory = await source.deliver(extension.repository, place);
		} catch (failure: unknown) {
			undelivered = `${joined(machinePrefix(place.names, "で"), "拡張機能")} ${extension.repository} を配置できませんでした: ${failureReason(failure, `${extension.repository} was not delivered`)}`;
		}
		for (const server of declared) {
			if (names.has(server.id)) {
				problem(notRun(extension, server, SAME_NAME));
				continue;
			}
			const refuse = (why: string): void => {
				names.add(server.id);
				out.push(refusedServer(extension, server, why, log));
			};
			if (directory === undefined) {
				refuse(undelivered!);
				continue;
			}
			if (
				root === undefined &&
				server.command.some((word) => word.includes(WORKSPACE_FOLDER))
			) {
				refuse(
					joined(
						`${WORKSPACE_FOLDER} はワークスペースのフォルダ ${folder} を指していますが、`,
						machinePrefix(place.names, "に"),
						"マウントされていません",
					),
				);
				continue;
			}
			const resolve = (word: string): string =>
				placeWord(word, { extension: directory!, root: root ?? "" });
			const ready = resolvedServer(extension, server, resolve, devhubVersion);
			if (server.package !== undefined) {
				if (packages === undefined) {
					refuse(
						`パッケージ ${server.package} を指定していますが、${machineName(place.names) === "" ? "ここ" : `${machineName(place.names)} `}にはパッケージをインストールできません`,
					);
					continue;
				}
				names.add(server.id);
				const wire = await packages.installed(
					ready,
					{ ...server, package: server.package },
					place,
				);
				// Its arguments follow the words the package put first.
				const first = wire.command.length - server.command.length;
				const rooted = rootedWords(server.command).filter((at) => at > 0);
				const own = extensionWords(server.command.slice(1), resolve);
				out.push({
					...wire,
					...(rooted.length === 0 || wire.unavailable !== undefined
						? {}
						: { rooted: rooted.map((at) => first + at) }),
					...(own.length === 0 || wire.unavailable !== undefined
						? {}
						: { extensionWords: own }),
				});
				continue;
			}
			const node = await nodeFor(server.command, () => place.nodeProgram());
			if (node.kind === "unavailable") {
				refuse(joined(machinePrefix(place.names, "に"), noNode(node.reason)));
				continue;
			}
			names.add(server.id);
			out.push(runBy(node, ready, server, resolve));
		}
	}
	return out;
}

/**
 * The servers `ui` parts declare, for the UI host on this Mac: each
 * runnable extension's `ui` part, approved for `ui` (the
 * approval shows the server as `host.exec` with its command). Its
 * `command` has `${extension}` (the extension's directory here) and
 * `${node}` (DevHub's Electron as Node, its environment the server's)
 * resolved. Such a server serves every Workspace at once, so `${root}`
 * names nothing: one that uses it is `unavailable` with why, as is one
 * naming a package or whose `${node}` is not there; a name already taken
 * is `problem` (as `partServersWire`).
 */
export async function uiServersWire(
	extensions: BrokerConfig["extensions"],
	node: () => Promise<NodeProgram>,
	devhubVersion: string,
	log: (line: string) => void,
	problem: (line: string) => void = log,
): Promise<HostedServer[]> {
	const names = new Set<string>();
	const out: HostedServer[] = [];
	for (const extension of extensions) {
		const part = extension.manifest.parts.ui;
		if (part === undefined || part.servers.length === 0) continue;
		if (extension.approved.ui === undefined) continue;
		for (const server of part.servers) {
			if (names.has(server.id)) {
				problem(notRun(extension, server, SAME_NAME));
				continue;
			}
			const refuse = (why: string): void => {
				names.add(server.id);
				out.push(refusedServer(extension, server, why, log));
			};
			if (server.package !== undefined) {
				refuse(
					"ui パートの言語サーバーはパッケージを指定できません (指定できるのは machine か toolchain のパート)",
				);
				continue;
			}
			if (server.command.some((word) => word.includes(WORKSPACE_FOLDER))) {
				refuse(
					`ui パートの言語サーバーはすべてのワークスペースに使われるため、${WORKSPACE_FOLDER} は何も指しません`,
				);
				continue;
			}
			const program = await nodeFor(server.command, node);
			if (program.kind === "unavailable") {
				refuse(noNode(program.reason));
				continue;
			}
			names.add(server.id);
			const resolve = (word: string): string =>
				word.replaceAll(EXTENSION_DIRECTORY, extension.directory);
			out.push(
				runBy(
					program,
					resolvedServer(extension, server, resolve, devhubVersion),
					server,
					resolve,
				),
			);
		}
	}
	return out;
}

/**
 * Which words of a part's declared command name `${root}`: the Workspace's
 * folder, whose programs main judges at the spawn (`rooted`).
 */
function rootedWords(command: readonly string[]): number[] {
	return command.flatMap((word, at) =>
		word.includes(WORKSPACE_FOLDER) ? [at] : [],
	);
}

/**
 * The words of a part's declared command that name a file of its
 * delivered extension (`${extension}` or `${extension}/…`, and no
 * `${root}`, and none climbing out with `..`), as `resolve` makes them:
 * DevHub's own (`extensionWords`).
 */
function extensionWords(
	command: readonly string[],
	resolve: (word: string) => string,
): string[] {
	return command
		.filter(
			(word) =>
				isWithin(word, EXTENSION_DIRECTORY) &&
				!word.includes(WORKSPACE_FOLDER) &&
				!word.split("/").includes(".."),
		)
		.map(resolve);
}

const SAME_NAME = "同じ名前の言語サーバーがほかにあります";

/** That a declared server is not run, and why. */
function notRun(
	extension: { readonly repository: ExtensionKey },
	server: { readonly id: string },
	why: string,
): string {
	return `${extension.repository} の言語サーバー ${server.id} は実行しません: ${why}`;
}

/**
 * A part's server as its manifest declares it, with its languages and gate:
 * what is said of one that cannot run. A part has no say in where a server's
 * root is, nor in what of it is turned off: those are the settings' alone.
 */
function declaredServer(
	{ repository, manifest }: ExtensionServed,
	server: ServerDeclaration,
): HostedServer {
	return {
		name: server.id,
		source: { kind: "part", repository },
		command: [...server.command],
		languages: [...server.languages],
		rootMarkers: [],
		rootRequired: false,
		disable: [],
		settings: {},
		initOptions: {},
		...(server.initOptionsSection === undefined
			? {}
			: { initOptionsSection: server.initOptionsSection }),
		...gate(manifest.name, repository, server),
	};
}

/** It with its words and its options resolved. */
function resolvedServer(
	extension: ExtensionServed,
	server: ServerDeclaration,
	resolve: (word: string) => string,
	devhubVersion: string,
): HostedServer {
	const variables: OptionVariables = {
		devhubVersion,
		extensionVersion: extension.manifest.version,
	};
	return {
		...declaredServer(extension, server),
		command: server.command.map(resolve),
		settings: filledTable(server.settings, variables),
		initOptions: filledTable(server.initializationOptions, variables),
	};
}

/** The Node a command's `${node}` names, asked only when it names one. */
async function nodeFor(
	command: readonly string[],
	node: () => Promise<NodeProgram>,
): Promise<NodeProgram | { readonly kind: "none" }> {
	if (!command.some((word) => word.includes(NODE_PROGRAM)))
		return { kind: "none" };
	return node();
}

/**
 * A part's server's gate (`enabledBy`) by its full key, the extension's
 * name before the setting's (`extensionSettingDeclarations`), and its
 * status command (`statusCommand`) as a binding names it
 * (`ext:<owner/repo>:<id>`), or the page its word opens over the status
 * bar (`statusPage`), as its repository.
 */
function gate(
	extension: string,
	repository: ExtensionKey,
	server: ServerDeclaration,
): Pick<LspServerInfo, "enabledBy" | "statusCommand" | "statusPage"> {
	return {
		...(server.enabledBy === undefined
			? {}
			: { enabledBy: `${extension}.${server.enabledBy}` }),
		...(server.statusCommand === undefined
			? {}
			: {
					statusCommand: extensionCommandId(repository, server.statusCommand),
				}),
		...(server.statusPage === true ? { statusPage: repository } : {}),
	};
}

/** An extension whose part declares a server. */
type ExtensionServed = Pick<
	BrokerConfig["extensions"][number],
	"repository" | "manifest"
>;

/** What a server's options name (`SERVER_OPTION_VARIABLES`). */
interface OptionVariables {
	readonly devhubVersion: string;
	readonly extensionVersion: string;
}

/** A manifest server's options with their variables filled. */
function filled(value: JsonValue, variables: OptionVariables): JsonValue {
	if (typeof value === "string")
		return value
			.replaceAll(DEVHUB_VERSION, variables.devhubVersion)
			.replaceAll(EXTENSION_VERSION, variables.extensionVersion);
	if (Array.isArray(value)) return value.map((one) => filled(one, variables));
	if (isRecord(value))
		return Object.fromEntries(
			Object.entries(value).map(([key, one]) => [key, filled(one, variables)]),
		);
	return value;
}

function filledTable(
	table: { readonly [key: string]: JsonValue },
	variables: OptionVariables,
): { readonly [key: string]: JsonValue } {
	return filled(table, variables) as { readonly [key: string]: JsonValue };
}

/** `ready` as it is run without a package: its `${node}` too, and whose its words are. */
function runBy(
	node: NodeProgram | { readonly kind: "none" },
	ready: HostedServer,
	server: ServerDeclaration,
	resolve: (word: string) => string,
): HostedServer {
	const resolved = node.kind === "resolved" ? node : undefined;
	const rooted = rootedWords(server.command);
	const own = extensionWords(server.command, resolve);
	return {
		...ready,
		...(resolved === undefined
			? {}
			: {
					command: ready.command.map((word) =>
						word.replaceAll(NODE_PROGRAM, resolved.path),
					),
				}),
		// DevHub's own Node, delivered by it: judged at the spawn only for
		// being in the Workspace's folder.
		...(resolved !== undefined && server.command[0] === NODE_PROGRAM
			? { delivered: 1 }
			: {}),
		...(rooted.length === 0 ? {} : { rooted }),
		...(own.length === 0 ? {} : { extensionWords: own }),
		...(resolved === undefined || Object.keys(resolved.environment).length === 0
			? {}
			: { env: { ...resolved.environment } }),
	};
}

/** `server` as one that cannot be run here, with why; said in the log. */
function refusedServer(
	extension: Parameters<typeof declaredServer>[0],
	server: Parameters<typeof declaredServer>[1],
	why: string,
	log: (line: string) => void,
): HostedServer {
	log(notRun(extension, server, why));
	return { ...declaredServer(extension, server), unavailable: why };
}
