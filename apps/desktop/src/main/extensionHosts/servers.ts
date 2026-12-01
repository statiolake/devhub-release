/**
 * The language servers a host is told it runs (`host/configuration`): a
 * toolchain host the settings' `[editor.language_servers]` (X5), each with
 * its `source`; and the servers parts declare (`partServersWire`), joined
 * by main's `#configuration` in `hosts.ts`.
 */

import type { HostRole, LspServerConfigWire } from "../../ipc/extensionHost.js";
import type { Config } from "../../model/config.js";
import type { BrokerConfig } from "../../ipc/extensionBroker.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";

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
			names.add(server.id);
			out.push({
				name: server.id,
				source: { kind: "part", extension: extension.repository },
				command: server.command.map((word) =>
					word
						.replaceAll("${extension}", directory)
						.replaceAll("${root}", root),
				),
				languages: [...server.languages],
				rootMarkers: [],
				settings: {},
				initOptions: {},
			});
		}
	}
	return out;
}
