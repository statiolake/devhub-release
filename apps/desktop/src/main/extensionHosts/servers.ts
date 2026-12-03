/**
 * The language servers a host is told it runs (`host/configuration`): a
 * toolchain host the settings' `[editor.language_servers]` (X5), each with
 * its `source`; and the servers parts declare (`partServersWire`), joined
 * by main's `#configuration` in `hosts.ts`.
 */

import type { HostRole, LspServerConfigWire } from "../../ipc/extensionHost.js";
import type { Config } from "../../model/config.js";
import type { BrokerConfig } from "../../ipc/extensionBroker.js";
import type { ServerDeclaration } from "../../ipc/extensionManifest.js";
import type { NodeProgram, ToolchainRuntime } from "../runtime/runtime.js";

export function languageServersWire(
	editor: Config["editor"],
	roles: readonly HostRole[],
): LspServerConfigWire[] {
	if (!roles.includes("toolchain")) return [];
	return Object.entries(editor.languageServers).map(([name, server]) => ({
		name,
		source: { kind: "settings" },
		command: [...server.command],
		languages: [...server.languages],
		rootMarkers: [...server.rootMarkers],
		// A setting's value is TOML without dates: JSON as it is.
		settings: server.settings,
		initOptions: server.initOptions,
	}));
}

/** What `partServersWire` needs of the extensions (`HostsExtensions`'s). */
export interface PartServerSource {
	config(): BrokerConfig;
	deliver(repository: string, place: ToolchainRuntime): Promise<string>;
}

/**
 * The servers parts declare (XT3's manifest `servers`), for a host of
 * `roles` on `place`: each runnable extension's `machine` or `toolchain`
 * part of those roles, bundled or approved for that role (declaring a
 * server is part of what the approval shows; the `languages` capability is
 * a part's API to its own servers, not their running). Its `command` has
 * `${extension}` (the extension delivered on the place) and `${root}` (the
 * Workspace's folder as the place sees it) resolved.
 *
 * A name already taken (a settings server's, or another part's) is not
 * run, and said; so is a server whose extension could not be delivered.
 */
export async function partServersWire(
	source: PartServerSource,
	roles: readonly HostRole[],
	place: ToolchainRuntime,
	folder: string,
	taken: ReadonlySet<string>,
	log: (line: string) => void,
): Promise<LspServerConfigWire[]> {
	const names = new Set(taken);
	const root = place.paths.toToolchain(folder) ?? folder;
	const out: LspServerConfigWire[] = [];
	for (const extension of source.config().extensions) {
		const declared = (["machine", "toolchain"] as const).flatMap((role) => {
			const part = extension.manifest.parts[role];
			if (part === undefined || !roles.includes(role)) return [];
			if (!extension.bundled && extension.approved?.[role] === undefined)
				return [];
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
			const node = await nodeFor(server.command, () => place.nodeProgram());
			if (node.kind === "unavailable") {
				log(
					`the server ${server.id} of ${extension.repository} is not run${place.where}: its \${node} is not there: ${node.reason}`,
				);
				continue;
			}
			names.add(server.id);
			out.push(
				serverWire(extension.repository, server, node, (word) =>
					word
						.replaceAll("${extension}", directory)
						.replaceAll("${root}", root),
				),
			);
		}
	}
	return out;
}

/**
 * The servers `ui` parts declare (LS14), for the UI host on this Mac: each
 * runnable extension's `ui` part, bundled or approved for `ui` (the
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
	log: (line: string) => void,
): Promise<LspServerConfigWire[]> {
	const names = new Set<string>();
	const out: LspServerConfigWire[] = [];
	for (const extension of extensions) {
		const part = extension.manifest.parts.ui;
		if (part === undefined || part.servers.length === 0) continue;
		if (!extension.bundled && extension.approved?.ui === undefined) continue;
		for (const server of part.servers) {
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
			out.push(
				serverWire(extension.repository, server, program, (word) =>
					word.replaceAll("${extension}", extension.directory),
				),
			);
		}
	}
	return out;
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

function serverWire(
	repository: string,
	server: ServerDeclaration,
	node: NodeProgram | { readonly kind: "none" },
	resolve: (word: string) => string,
): LspServerConfigWire {
	const resolved = node.kind === "resolved" ? node : undefined;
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
		settings: {},
		initOptions: {},
		...(resolved === undefined || Object.keys(resolved.environment).length === 0
			? {}
			: { env: { ...resolved.environment } }),
	};
}
