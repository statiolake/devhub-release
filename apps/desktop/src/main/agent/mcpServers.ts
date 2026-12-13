/**
 * The MCP servers a GUI Agent's CLI would connect when it starts in a
 * folder, read from the project's own files: what `folderTrust.ts` asks
 * about, one server at a time.
 *
 * Each CLI looks in its own places, checked on the CLI itself where it could
 * be run (`docs/agent-gui.md`, "Folder trust"):
 *
 * - **Claude** reads `.mcp.json` in the folder **and in every folder above
 *   it**, up to `/`, past the repository's top (checked on Claude Code
 *   2.1.332: a `.mcp.json` two levels above a repository's top is connected
 *   from a subfolder of it).
 * - **Codex** reads `.codex/config.toml` in each folder from the repository's
 *   top down to the folder, once the repository is trusted (checked on Codex
 *   0.172.0, `codex mcp list`); outside a repository, the folder's own.
 * - **opencode** reads `opencode.json(c)` and `.opencode/opencode.json(c)`
 *   from the folder up to the repository's top (its documented project
 *   lookup); outside a repository, the folder's own.
 * - **Cursor** reads the folder's `.cursor/mcp.json`.
 *
 * A file that is there but cannot be read as its CLI's documented shape
 * throws `FolderTrustRefused`: the start fails, on the Agent's pane, rather
 * than a person being asked about servers nobody could show them.
 */

import { posix } from "node:path";
import { parseTomlValue } from "../../model/tomlDocument.js";
import type { Runtime } from "../runtime/runtime.js";
import type { GuiAgentKind } from "../../model/domain.js";

/** The kinds of Agent that can be GUI Agents. */
export type GuiCli = GuiAgentKind;

/** More than any of these files is: a bigger one is refused, not cut short. */
export const CONFIG_MAX_BYTES = 1024 * 1024;

/** The server's own failure to be read, with its file named. */
export class McpConfigUnreadable extends Error {}

/** One server as a project file configures it. */
export interface McpServerConfig {
	readonly name: string;
	/** The file that names it: absolute. */
	readonly file: string;
	readonly transport: "stdio" | "http";
	readonly command?: string;
	readonly args: readonly string[];
	readonly env: readonly (readonly [string, string])[];
	readonly cwd?: string;
	readonly url?: string;
	readonly headers: readonly (readonly [string, string])[];
}

/** The folders from `top` down to `folder`, or `folder` alone when it is not under `top`. */
function topDown(folder: string, top: string | undefined): string[] {
	if (top === undefined || !isUnder(folder, top)) return [folder];
	const out = [top];
	const rest = folder.slice(top === "/" ? 1 : top.length + 1);
	let at = top;
	for (const part of rest.split("/").filter((each) => each !== "")) {
		at = posix.join(at, part);
		out.push(at);
	}
	return out;
}

/** `path` is `parent` or beneath it, by whole path segments. */
export function isUnder(path: string, parent: string): boolean {
	if (parent === "/") return path.startsWith("/");
	return path === parent || path.startsWith(`${parent}/`);
}

/** `folder` and every folder above it, nearest first, `/` last. */
export function selfAndAncestors(folder: string): string[] {
	const out: string[] = [];
	let at = posix.normalize(folder);
	for (;;) {
		out.push(at);
		const up = posix.dirname(at);
		if (up === at) return out;
		at = up;
	}
}

/** The files `cli` reads its project MCP servers from, for a start in `folder`. */
export function mcpFilesFor(
	cli: GuiCli,
	folder: string,
	toplevel: string | undefined,
): readonly string[] {
	switch (cli) {
		case "claude":
			return selfAndAncestors(folder).map((dir) =>
				posix.join(dir, ".mcp.json"),
			);
		case "cursor":
			return [posix.join(folder, ".cursor/mcp.json")];
		case "acp":
			// An agent declared by its command alone: DevHub knows no project
			// file it reads servers from (`docs/agent-gui.md`, "Any ACP agent").
			return [];
		case "codex":
			return topDown(folder, toplevel).map((dir) =>
				posix.join(dir, ".codex/config.toml"),
			);
		case "opencode":
			return topDown(folder, toplevel)
				.reverse()
				.flatMap((dir) =>
					[
						"opencode.json",
						"opencode.jsonc",
						".opencode/opencode.json",
						".opencode/opencode.jsonc",
					].map((name) => posix.join(dir, name)),
				);
	}
}

/** Every server `cli` would connect from the project's files, file by file. */
export async function discoverMcpServers(
	runtime: Runtime,
	cli: GuiCli,
	folder: string,
	toplevel: string | undefined,
): Promise<readonly McpServerConfig[]> {
	const servers: McpServerConfig[] = [];
	for (const file of mcpFilesFor(cli, folder, toplevel)) {
		if ((await runtime.stat(file)) !== "file") continue;
		const text = await runtime.readTextFile(file, CONFIG_MAX_BYTES);
		servers.push(...serversIn(cli, file, text));
	}
	return servers;
}

/** The servers one file names, by its CLI's documented shape. */
export function serversIn(
	cli: GuiCli,
	file: string,
	text: string,
): readonly McpServerConfig[] {
	switch (cli) {
		case "claude":
		case "cursor":
			return mcpServersJson(file, text);
		case "codex":
			return codexServers(file, text);
		case "opencode":
			return opencodeServers(file, text);
		case "acp":
			return [];
	}
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(
	file: string,
	name: string,
	what: string,
	value: unknown,
): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || !value.every((each) => typeof each === "string"))
		throw new McpConfigUnreadable(
			`${file}: the server ${name}'s ${what} is not a list of strings`,
		);
	return value as string[];
}

function stringMap(
	file: string,
	name: string,
	what: string,
	value: unknown,
): [string, string][] {
	if (value === undefined) return [];
	if (!isObject(value))
		throw new McpConfigUnreadable(
			`${file}: the server ${name}'s ${what} is not a table of strings`,
		);
	return Object.entries(value).map(([key, each]) => {
		if (typeof each !== "string")
			throw new McpConfigUnreadable(
				`${file}: the server ${name}'s ${what} ${key} is not a string`,
			);
		return [key, each];
	});
}

function parseJson(file: string, text: string): unknown {
	try {
		return JSON.parse(text);
	} catch (error: unknown) {
		throw new McpConfigUnreadable(
			`${file} is not valid JSON (${error instanceof Error ? error.message : String(error)})`,
		);
	}
}

/** Claude's `.mcp.json` and Cursor's `.cursor/mcp.json`: `mcpServers`. */
function mcpServersJson(file: string, text: string): McpServerConfig[] {
	const servers = (parseJson(file, text) as { mcpServers?: unknown } | null)
		?.mcpServers;
	if (!isObject(servers))
		throw new McpConfigUnreadable(`${file} has no "mcpServers" object`);
	return Object.entries(servers).map(([name, server]): McpServerConfig => {
		if (!isObject(server))
			throw new McpConfigUnreadable(
				`${file}: the server ${name} is not an object`,
			);
		if (typeof server["url"] === "string") {
			return {
				name,
				file,
				transport: "http",
				url: server["url"],
				args: [],
				env: [],
				headers: stringMap(file, name, "headers", server["headers"]),
			};
		}
		if (typeof server["command"] === "string") {
			return {
				name,
				file,
				transport: "stdio",
				command: server["command"],
				args: strings(file, name, "args", server["args"]),
				env: stringMap(file, name, "env", server["env"]),
				...(typeof server["cwd"] === "string" ? { cwd: server["cwd"] } : {}),
				headers: [],
			};
		}
		throw new McpConfigUnreadable(
			`${file}: the server ${name} has neither a "command" nor a "url"`,
		);
	});
}

/** Codex's `.codex/config.toml`: `[mcp_servers.<name>]`; a disabled one is left out. */
function codexServers(file: string, text: string): McpServerConfig[] {
	let parsed: Record<string, unknown>;
	try {
		parsed = parseTomlValue(text);
	} catch (error: unknown) {
		throw new McpConfigUnreadable(
			`${file} is not valid TOML (${error instanceof Error ? error.message : String(error)})`,
		);
	}
	const servers = parsed["mcp_servers"];
	if (servers === undefined) return [];
	if (!isObject(servers))
		throw new McpConfigUnreadable(`${file}: mcp_servers is not a table`);
	return Object.entries(servers).flatMap(
		([name, server]): McpServerConfig[] => {
			if (!isObject(server))
				throw new McpConfigUnreadable(
					`${file}: the server ${name} is not a table`,
				);
			if (server["enabled"] === false) return [];
			if (typeof server["url"] === "string") {
				const headers = stringMap(
					file,
					name,
					"http_headers",
					server["http_headers"],
				);
				// Headers taken from the environment: the variable's name is what
				// the file says, and it is as much part of what connects as a value.
				for (const [header, variable] of stringMap(
					file,
					name,
					"env_http_headers",
					server["env_http_headers"],
				))
					headers.push([header, `$${variable}`]);
				if (typeof server["bearer_token_env_var"] === "string")
					headers.push(["Authorization", `$${server["bearer_token_env_var"]}`]);
				return [
					{
						name,
						file,
						transport: "http",
						url: server["url"],
						args: [],
						env: [],
						headers,
					},
				];
			}
			if (typeof server["command"] === "string") {
				return [
					{
						name,
						file,
						transport: "stdio",
						command: server["command"],
						args: strings(file, name, "args", server["args"]),
						env: stringMap(file, name, "env", server["env"]),
						...(typeof server["cwd"] === "string"
							? { cwd: server["cwd"] }
							: {}),
						headers: [],
					},
				];
			}
			throw new McpConfigUnreadable(
				`${file}: the server ${name} has neither a command nor a url`,
			);
		},
	);
}

/** opencode's `opencode.json(c)`: `mcp.<name>`, local or remote; a disabled one is left out. */
function opencodeServers(file: string, text: string): McpServerConfig[] {
	const parsed = parseJson(
		file,
		file.endsWith(".jsonc") ? withoutJsonComments(text) : text,
	);
	if (!isObject(parsed))
		throw new McpConfigUnreadable(`${file} is not a JSON object`);
	const servers = parsed["mcp"];
	if (servers === undefined) return [];
	if (!isObject(servers))
		throw new McpConfigUnreadable(`${file}: "mcp" is not an object`);
	return Object.entries(servers).flatMap(
		([name, server]): McpServerConfig[] => {
			if (!isObject(server))
				throw new McpConfigUnreadable(
					`${file}: the server ${name} is not an object`,
				);
			if (server["enabled"] === false) return [];
			if (server["type"] === "remote" && typeof server["url"] === "string") {
				return [
					{
						name,
						file,
						transport: "http",
						url: server["url"],
						args: [],
						env: [],
						headers: stringMap(file, name, "headers", server["headers"]),
					},
				];
			}
			if (server["type"] === "local") {
				const [command, ...args] = strings(
					file,
					name,
					"command",
					server["command"],
				);
				if (command === undefined)
					throw new McpConfigUnreadable(
						`${file}: the server ${name} has an empty command`,
					);
				return [
					{
						name,
						file,
						transport: "stdio",
						command,
						args,
						env: stringMap(file, name, "environment", server["environment"]),
						headers: [],
					},
				];
			}
			throw new McpConfigUnreadable(
				`${file}: the server ${name} is neither "local" with a command nor "remote" with a url`,
			);
		},
	);
}

/**
 * JSONC as JSON: comments taken out and trailing commas dropped, strings
 * left exactly as they are.
 */
export function withoutJsonComments(text: string): string {
	let out = "";
	let at = 0;
	while (at < text.length) {
		const char = text[at]!;
		if (char === '"') {
			let end = at + 1;
			while (end < text.length && text[end] !== '"') {
				end += text[end] === "\\" ? 2 : 1;
			}
			out += text.slice(at, end + 1);
			at = end + 1;
		} else if (char === "/" && text[at + 1] === "/") {
			while (at < text.length && text[at] !== "\n") at += 1;
		} else if (char === "/" && text[at + 1] === "*") {
			const end = text.indexOf("*/", at + 2);
			at = end === -1 ? text.length : end + 2;
		} else {
			out += char;
			at += 1;
		}
	}
	return out.replace(/,(\s*[}\]])/gu, "$1");
}
