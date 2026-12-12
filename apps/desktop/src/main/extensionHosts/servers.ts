/**
 * The language servers a host is told it runs (`host/configuration`): a
 * toolchain host the settings' `[editor.language_servers]`, each with
 * its `source`; and the servers parts declare (`partServersWire`), joined
 * by main's `#configuration` in `hosts.ts`.
 */

import type { HostRole, LspServerConfigWire } from "../../ipc/extensionHost.js";
import type { Config, LanguageServerConfig } from "../../model/config.js";
import type { BrokerConfig } from "../../ipc/extensionBroker.js";
import type {
	ManifestJson,
	ServerDeclaration,
} from "../../ipc/extensionManifest.js";
import type { NodeProgram, ToolchainRuntime } from "../runtime/runtime.js";

/** What resolves a settings server's `package` (`main/languageServers/packages.ts`). */
export interface SettingsPackages {
	serverWire(
		name: string,
		server: LanguageServerConfig & { readonly package: string },
		place: ToolchainRuntime,
		source?: LspServerConfigWire["source"],
	): Promise<LspServerConfigWire>;
}

/**
 * The settings' servers, for a host of `roles` on `place`: a server naming
 * a `package` resolved by `packages` (installed here and delivered to the
 * place, or `unavailable` with why), concurrently, in the settings' order.
 */
export async function languageServersWire(
	editor: Config["editor"],
	roles: readonly HostRole[],
	place: ToolchainRuntime,
	packages: SettingsPackages,
): Promise<LspServerConfigWire[]> {
	if (!roles.includes("toolchain")) return [];
	return Promise.all(
		Object.entries(editor.languageServers).map(([name, server]) =>
			server.package === undefined
				? Promise.resolve<LspServerConfigWire>({
						name,
						source: { kind: "settings" },
						command: [...server.command],
						languages: [...server.languages],
						rootMarkers: [...server.rootMarkers],
						rootRequired: server.rootRequired,
						disable: [...server.disable],
						// What it is told is the settings tree's:
						// a settings server has no defaults of its own.
						settings: {},
						initOptions: {},
						...(server.initOptionsSection === undefined
							? {}
							: { initOptionsSection: server.initOptionsSection }),
					})
				: packages.serverWire(
						name,
						{ ...server, package: server.package },
						place,
					),
		),
	);
}

/** What `partServersWire` needs of the extensions (`HostsExtensions`'s). */
export interface PartServerSource {
	config(): BrokerConfig;
	deliver(repository: string, place: ToolchainRuntime): Promise<string>;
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
 * A name already taken (a settings server's, or another part's) is not
 * run, and said; so is a server whose extension could not be delivered.
 * A server naming a mason-registry `package` is resolved by
 * `packages` as a settings server is, its arguments' `${extension}` and
 * `${root}` resolved likewise; one that could not be had is `unavailable`.
 */
export async function partServersWire(
	source: PartServerSource,
	roles: readonly HostRole[],
	place: ToolchainRuntime,
	folder: string,
	taken: ReadonlySet<string>,
	devhubVersion: string,
	log: (line: string) => void,
	packages?: SettingsPackages,
): Promise<LspServerConfigWire[]> {
	const names = new Set(taken);
	// The folder as the place names it: none when it is not mounted there.
	const root = place.paths.toToolchain(folder);
	const out: LspServerConfigWire[] = [];
	for (const extension of source.config().extensions) {
		const declared = (["machine", "toolchain"] as const).flatMap((role) => {
			const part = extension.manifest.parts[role];
			if (part === undefined || !roles.includes(role)) return [];
			if (extension.approved[role] === undefined) return [];
			return part.servers;
		});
		if (declared.length === 0) continue;
		let directory: string;
		try {
			directory = await source.deliver(extension.repository, place);
		} catch (failure: unknown) {
			log(
				`the servers of ${extension.repository} (${declared.map((one) => one.id).join(", ")}) are not run${place.where}: it could not be delivered: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
			continue;
		}
		for (const server of declared) {
			if (names.has(server.id)) {
				log(
					`the server ${server.id} of ${extension.repository} is not run: another server is named ${server.id}`,
				);
				continue;
			}
			if (
				root === undefined &&
				server.command.some((word) => word.includes("${root}"))
			) {
				log(
					`the server ${server.id} of ${extension.repository} is not run${place.where}: its \${root} names the Workspace's folder, ${folder}, which is not mounted there`,
				);
				continue;
			}
			const resolve = (word: string): string =>
				word
					.replaceAll("${extension}", directory)
					.replaceAll("${root}", root ?? "");
			const variables: OptionVariables = {
				devhubVersion,
				extensionVersion: extension.manifest.version,
			};
			if (server.package !== undefined) {
				if (packages === undefined) {
					log(
						`the server ${server.id} of ${extension.repository} is not run${place.where}: it names the package ${server.package}, and no package can be installed here`,
					);
					continue;
				}
				names.add(server.id);
				const wire = await packages.serverWire(
					server.id,
					{
						command: server.command.map(resolve),
						package: server.package,
						...(server.version === undefined
							? {}
							: { version: server.version }),
						languages: server.languages,
						rootMarkers: [],
						rootRequired: false,
						disable: [],
						personOnly: server.personOnly,
						...(server.initOptionsSection === undefined
							? {}
							: { initOptionsSection: server.initOptionsSection }),
					},
					place,
					{ kind: "part", extension: extension.repository },
				);
				// The manifest's options are JSON (a `null` a TOML table cannot
				// hold), so they go on the wire, not through the settings' shape.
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
					settings: filledTable(server.settings, variables),
					initOptions: filledTable(server.initializationOptions, variables),
					...gate(extension.manifest.name, server),
				});
				continue;
			}
			const node = await nodeFor(server.command, () => place.nodeProgram());
			if (node.kind === "unavailable") {
				log(
					`the server ${server.id} of ${extension.repository} is not run${place.where}: its \${node} is not there: ${node.reason}`,
				);
				continue;
			}
			names.add(server.id);
			out.push({
				...serverWire(extension.repository, server, node, resolve, variables),
				...gate(extension.manifest.name, server),
			});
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
 * names nothing: one that uses it is not run, and said; so is a name
 * already taken.
 */
export async function uiServersWire(
	extensions: BrokerConfig["extensions"],
	node: () => Promise<NodeProgram>,
	devhubVersion: string,
	log: (line: string) => void,
): Promise<LspServerConfigWire[]> {
	const names = new Set<string>();
	const out: LspServerConfigWire[] = [];
	for (const extension of extensions) {
		const part = extension.manifest.parts.ui;
		if (part === undefined || part.servers.length === 0) continue;
		if (extension.approved.ui === undefined) continue;
		for (const server of part.servers) {
			if (server.package !== undefined) {
				log(
					`the server ${server.id} of ${extension.repository} is not run: a ui part's server cannot name a package (decision 23: a machine or toolchain part's can)`,
				);
				continue;
			}
			if (server.command.some((word) => word.includes("${root}"))) {
				log(
					`the server ${server.id} of ${extension.repository} is not run: a ui part's server serves every Workspace, so \${root} names nothing`,
				);
				continue;
			}
			if (names.has(server.id)) {
				log(
					`the server ${server.id} of ${extension.repository} is not run: another server is named ${server.id}`,
				);
				continue;
			}
			const program = await nodeFor(server.command, node);
			if (program.kind === "unavailable") {
				log(
					`the server ${server.id} of ${extension.repository} is not run: its \${node} is not there: ${program.reason}`,
				);
				continue;
			}
			names.add(server.id);
			out.push({
				...serverWire(
					extension.repository,
					server,
					program,
					(word) => word.replaceAll("${extension}", extension.directory),
					{ devhubVersion, extensionVersion: extension.manifest.version },
				),
				...gate(extension.manifest.name, server),
			});
		}
	}
	return out;
}

/**
 * Which words of a part's declared command name `${root}`: the Workspace's
 * folder, whose programs main judges at the spawn (`rooted`).
 */
function rootedWords(command: readonly string[]): number[] {
	return command.flatMap((word, at) => (word.includes("${root}") ? [at] : []));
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
				(word === "${extension}" || word.startsWith("${extension}/")) &&
				!word.includes("${root}") &&
				!word.split("/").includes(".."),
		)
		.map(resolve);
}

/** The Node a command's `${node}` names, asked only when it names one. */
async function nodeFor(
	command: readonly string[],
	node: () => Promise<NodeProgram>,
): Promise<NodeProgram | { readonly kind: "none" }> {
	if (!command.some((word) => word.includes("${node}")))
		return { kind: "none" };
	return node();
}

/**
 * A part's server's gate (`enabledBy`) by its full key, the extension's
 * name before the setting's (`extensionSettingDeclarations`).
 */
function gate(
	extension: string,
	server: ServerDeclaration,
): { readonly enabledBy?: string } {
	return server.enabledBy === undefined
		? {}
		: { enabledBy: `${extension}.${server.enabledBy}` };
}

/** What a server's options name (`SERVER_OPTION_VARIABLES`). */
interface OptionVariables {
	readonly devhubVersion: string;
	readonly extensionVersion: string;
}

/** A manifest server's options with their variables filled. */
function filled(value: ManifestJson, variables: OptionVariables): ManifestJson {
	if (typeof value === "string")
		return value
			.replaceAll("${devhub.version}", variables.devhubVersion)
			.replaceAll("${extension.version}", variables.extensionVersion);
	if (Array.isArray(value)) return value.map((one) => filled(one, variables));
	if (typeof value === "object" && value !== null)
		return Object.fromEntries(
			Object.entries(value).map(([key, one]) => [key, filled(one, variables)]),
		);
	return value;
}

function filledTable(
	table: { readonly [key: string]: ManifestJson },
	variables: OptionVariables,
): { readonly [key: string]: ManifestJson } {
	return filled(table, variables) as { readonly [key: string]: ManifestJson };
}

function serverWire(
	repository: string,
	server: ServerDeclaration,
	node: NodeProgram | { readonly kind: "none" },
	resolve: (word: string) => string,
	variables: OptionVariables,
): LspServerConfigWire {
	const resolved = node.kind === "resolved" ? node : undefined;
	const rooted = rootedWords(server.command);
	const own = extensionWords(server.command, resolve);
	return {
		name: server.id,
		source: { kind: "part", extension: repository },
		command: server.command.map((word) =>
			resolve(
				resolved === undefined
					? word
					: word.replaceAll("${node}", resolved.path),
			),
		),
		languages: [...server.languages],
		rootMarkers: [],
		rootRequired: false,
		disable: [],
		settings: filledTable(server.settings, variables),
		initOptions: filledTable(server.initializationOptions, variables),
		...(server.initOptionsSection === undefined
			? {}
			: { initOptionsSection: server.initOptionsSection }),
		// DevHub's own Node, delivered by it: judged at the spawn only for
		// being in the Workspace's folder.
		...(resolved !== undefined && server.command[0] === "${node}"
			? { delivered: 1 }
			: {}),
		...(rooted.length === 0 ? {} : { rooted }),
		...(own.length === 0 ? {} : { extensionWords: own }),
		...(resolved === undefined || Object.keys(resolved.environment).length === 0
			? {}
			: { env: { ...resolved.environment } }),
	};
}
