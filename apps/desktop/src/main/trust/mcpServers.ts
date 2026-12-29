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
 * - **Codex** reads `.codex/config.toml` in each folder from the folder up to
 *   the repository's top, once the repository is trusted (checked on Codex
 *   0.172.0, `codex mcp list`); outside a repository, the folder's own.
 * - **opencode** reads `opencode.json(c)` and `.opencode/opencode.json(c)`
 *   from the folder up to the top of the work tree the `git` it runs itself
 *   finds, and **up to `/` where that finds none** (checked on opencode
 *   1.19.6: outside one, with no `git` on its PATH, or at a `.git` that is
 *   none).
 * - **Cursor** reads the folder's `.cursor/mcp.json`, and by its documentation
 *   those of parent directories, without saying how far up: every one is
 *   looked at.
 *
 * The CLI reads the file itself, so what is asked about has to be all it
 * says of a server: an entry with both a command and an address is refused
 * (which of them runs is each CLI's to choose), and a field DevHub does not
 * know is carried with the server (`also`) and shown as it stands.
 *
 * A file that is there but cannot be read as its CLI's documented shape
 * throws `McpConfigUnreadable`: the start fails, on the Agent's pane, rather
 * than a person being asked about servers nobody could show them.
 */

import type { GuiAgentKind } from "../../model/agentProfile.js";
import { isRecord, isStringList } from "../../model/record.js";
import { failureText } from "../../model/failure.js";
import { parseTomlValue } from "../../model/tomlSource.js";
import type { ProjectLook } from "./projectFiles.js";
import { plainJson } from "../../model/jsonc.js";
import { Refusal } from "../../model/refusal.js";
import { shownText } from "../../model/secretShapes.js";
import type {
	McpAddressIdentity,
	McpIdentity,
	McpProgramIdentity,
} from "../../model/mcpIdentity.js";

/** Where opencode reads a folder's own configuration from. */
export const OPENCODE_CONFIGS = [
	"opencode.json",
	"opencode.jsonc",
	".opencode/opencode.json",
	".opencode/opencode.jsonc",
] as const;

/** The server's own failure to be read, with its file named. */
export class McpConfigUnreadable extends Refusal {}

/** `file` is not what its CLI reads servers from: `why` goes on from its name, `shown` too. */
export function unreadableServers(
	file: string,
	why: string,
	shown = " の MCP サーバーの書き方が正しくありません",
): McpConfigUnreadable {
	return new McpConfigUnreadable(
		`${file}${why}. DevHub cannot show the person what would run, so nothing is started. Put the file right and start again.`,
		`${file}${shown}。何が動くかを確かめられないので、始めません。このファイルを直してから、もう一度始めてください`,
	);
}

/** One server of `file` is not written as its CLI reads one. */
function serverUnreadable(
	{ file, name }: ServerInFile,
	why: string,
): McpConfigUnreadable {
	return unreadableServers(
		file,
		`: the server ${name}${why}`,
		` の MCP サーバー ${name} の書き方が正しくありません`,
	);
}

/** One server a file names. */
interface ServerInFile {
	readonly name: string;
	/** The file that names it: absolute. */
	readonly file: string;
}

/** The same, with its table there as it stands. */
interface WrittenServer extends ServerInFile {
	readonly server: Record<string, unknown>;
}

interface ConfiguredServer extends ServerInFile {
	/** What else the file says of it, field by field, as it stands. */
	readonly also: readonly (readonly [string, unknown])[];
}

export interface McpProgramConfig extends ConfiguredServer {
	readonly transport: McpProgramIdentity["transport"];
	readonly command: string;
	readonly args: readonly string[];
	readonly env: readonly (readonly [string, string])[];
	readonly cwd?: string;
}

export interface McpAddressConfig extends ConfiguredServer {
	readonly transport: McpAddressIdentity["transport"];
	readonly url: string;
	readonly headers: readonly (readonly [string, string])[];
}

/** One server as a project file configures it: what its identity (`McpIdentity`) is made from, kind by kind. */
export type McpServerConfig = McpProgramConfig | McpAddressConfig;

/** Fields that change nothing of what runs or connects: how long, and how little. */
const NOTHING_MORE: ReadonlySet<string> = new Set([
	"type",
	"description",
	"enabled",
	"disabled",
	"required",
	"timeout",
	"startup_timeout_sec",
	"startup_timeout_ms",
	"tool_timeout_sec",
	"enabled_tools",
	"disabled_tools",
	"supports_parallel_tool_calls",
]);

/** The fields of `server` that `read` does not name and that may matter. */
function alsoOf(
	server: Record<string, unknown>,
	read: readonly string[],
): readonly (readonly [string, unknown])[] {
	return Object.entries(server).filter(
		([field]) => !read.includes(field) && !NOTHING_MORE.has(field),
	);
}

/** Whether `server` runs a command or connects to an address: exactly one. */
function transportOf(written: WrittenServer): McpIdentity["transport"] {
	const { file, name, server } = written;
	const command = "command" in server;
	const url = "url" in server;
	if (command && url)
		throw new McpConfigUnreadable(
			`${file}: the server ${name} has both a "command" and a "url"; which one is used differs by CLI, so what runs could be other than what DevHub shows. Take one of them out of the file and start again.`,
			`${file} の MCP サーバー ${name} には、起動するコマンド (command) と接続先 (url) の両方が書かれています。どちらが使われるかは CLI によって違い、DevHub が見せたものと違うものが動きうるので、始めません。プログラムを起動するサーバーなら url を、接続するサーバーなら command を、このファイルから消してから、もう一度始めてください`,
		);
	if (command && typeof server["command"] === "string") return "stdio";
	if (url && typeof server["url"] === "string") return "http";
	throw serverUnreadable(written, ` has neither a "command" nor a "url"`);
}

/** The folder a server runs in, when the file says one. */
function cwdOf(written: WrittenServer): Pick<McpProgramConfig, "cwd"> {
	const cwd = written.server["cwd"];
	if (cwd === undefined) return {};
	if (typeof cwd !== "string")
		throw serverUnreadable(written, `'s cwd is not a string`);
	return { cwd };
}

/** The files each CLI reads its project MCP servers from (`ProjectFile.place`). */
export const MCP_FILES = {
	claude: [".mcp.json"],
	codex: [".codex/config.toml"],
	cursor: [".cursor/mcp.json"],
	opencode: OPENCODE_CONFIGS,
} as const satisfies Partial<Record<GuiAgentKind, readonly string[]>>;

const SERVER_FILES: ReadonlySet<string> = new Set(
	Object.values(MCP_FILES).flat(),
);

/** Every server `cli` would connect from the files of a look (`projectFiles.ts`). */
export function discoverMcpServers(
	cli: GuiAgentKind,
	{ files }: ProjectLook,
): readonly McpServerConfig[] {
	return files.flatMap(({ place, file, text }) =>
		text !== undefined && SERVER_FILES.has(place)
			? serversIn(cli, file, text)
			: [],
	);
}

/** The servers one file names, by its CLI's documented shape. */
export function serversIn(
	cli: GuiAgentKind,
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

function strings(written: WrittenServer, what: string): string[] {
	const value = written.server[what];
	if (value === undefined) return [];
	if (!isStringList(value))
		throw serverUnreadable(written, `'s ${what} is not a list of strings`);
	return value as string[];
}

function stringMap(written: WrittenServer, what: string): [string, string][] {
	const value = written.server[what];
	if (value === undefined) return [];
	if (!isRecord(value))
		throw serverUnreadable(written, `'s ${what} is not a table of strings`);
	return Object.entries(value).map(([key, each]) => {
		if (typeof each !== "string")
			throw serverUnreadable(written, `'s ${what} ${key} is not a string`);
		return [key, each];
	});
}

function parseJson(file: string, text: string): unknown {
	try {
		return JSON.parse(text);
	} catch (error: unknown) {
		throw unreadableServers(
			file,
			` is not valid JSON (${shownText(failureText(error))})`,
			" は JSON として正しくありません",
		);
	}
}

const notAnObject = (named: ServerInFile) =>
	serverUnreadable(named, ` is not an object`);

/** Claude's `.mcp.json` and Cursor's `.cursor/mcp.json`: `mcpServers`. */
function mcpServersJson(file: string, text: string): McpServerConfig[] {
	const servers = (parseJson(file, text) as { mcpServers?: unknown } | null)
		?.mcpServers;
	if (!isRecord(servers))
		throw unreadableServers(file, ` has no "mcpServers" object`);
	return Object.entries(servers).map(([name, server]): McpServerConfig => {
		if (!isRecord(server)) throw notAnObject({ file, name });
		const written = { file, name, server };
		if (transportOf(written) === "http")
			return {
				name,
				file,
				transport: "http",
				url: server["url"] as string,
				headers: stringMap(written, "headers"),
				also: alsoOf(server, ["url", "headers"]),
			};
		return commandServer(written);
	});
}

/** Codex's `.codex/config.toml`: `[mcp_servers.<name>]`; a disabled one is left out. */
function codexServers(file: string, text: string): McpServerConfig[] {
	let parsed: Record<string, unknown>;
	try {
		parsed = parseTomlValue(text);
	} catch (error: unknown) {
		throw unreadableServers(
			file,
			` is not valid TOML (${shownText(failureText(error))})`,
			" は TOML として正しくありません",
		);
	}
	const servers = parsed["mcp_servers"];
	if (servers === undefined) return [];
	if (!isRecord(servers))
		throw unreadableServers(file, `: mcp_servers is not a table`);
	return Object.entries(servers).flatMap(
		([name, server]): McpServerConfig[] => {
			if (!isRecord(server))
				throw serverUnreadable({ file, name }, ` is not a table`);
			if (server["enabled"] === false) return [];
			const written = { file, name, server };
			if (transportOf(written) === "http") {
				const headers = stringMap(written, "http_headers");
				// Headers taken from the environment: the variable's name is what
				// the file says, and it is as much part of what connects as a value.
				for (const [header, variable] of stringMap(written, "env_http_headers"))
					headers.push([header, `$${variable}`]);
				if (typeof server["bearer_token_env_var"] === "string")
					headers.push(["Authorization", `$${server["bearer_token_env_var"]}`]);
				return [
					{
						name,
						file,
						transport: "http",
						url: server["url"] as string,
						headers,
						also: alsoOf(server, [
							"url",
							"http_headers",
							"env_http_headers",
							...(typeof server["bearer_token_env_var"] === "string"
								? ["bearer_token_env_var"]
								: []),
						]),
					},
				];
			}
			return [commandServer(written)];
		},
	);
}

/** What an `opencode.json(c)` says, an object. */
export function opencodeConfigIn(
	file: string,
	text: string,
): Record<string, unknown> {
	const parsed = parseJson(
		file,
		file.endsWith(".jsonc") ? plainJson(text) : text,
	);
	if (!isRecord(parsed)) throw unreadableServers(file, ` is not a JSON object`);
	return parsed;
}

/** opencode's `opencode.json(c)`: `mcp.<name>`, local or remote; a disabled one is left out. */
function opencodeServers(file: string, text: string): McpServerConfig[] {
	const parsed = opencodeConfigIn(file, text);
	const servers = parsed["mcp"];
	if (servers === undefined) return [];
	if (!isRecord(servers))
		throw unreadableServers(file, `: "mcp" is not an object`);
	return Object.entries(servers).flatMap(
		([name, server]): McpServerConfig[] => {
			if (!isRecord(server)) throw notAnObject({ file, name });
			if (server["enabled"] === false) return [];
			const written = { file, name, server };
			const shape = transportOf({
				...written,
				server: {
					...server,
					// A list there, which `strings` reads.
					...(Array.isArray(server["command"]) ? { command: "" } : {}),
				},
			});
			for (const words of [server["url"], server["command"]])
				if (JSON.stringify(words ?? "").includes("{file:"))
					throw new McpConfigUnreadable(
						`${file}: the server ${name} reads what it runs or connects to from another file ({file:…}), which DevHub cannot show. Write it in this file and start again.`,
						`${file} の MCP サーバー ${name} は、起動するものか接続先を別のファイルから読みます ({file:…})。その中身を DevHub は見せられないので、始めません。このファイルに直接書いてから、もう一度始めてください`,
					);
			if (server["type"] === "remote" && shape === "http") {
				return [
					{
						name,
						file,
						transport: "http",
						url: server["url"] as string,
						headers: stringMap(written, "headers"),
						also: alsoOf(server, ["url", "headers"]),
					},
				];
			}
			if (server["type"] === "local" && shape === "stdio") {
				const [command, ...args] = strings(written, "command");
				if (command === undefined)
					throw serverUnreadable(written, ` has an empty command`);
				return [
					{
						name,
						file,
						transport: "stdio",
						command,
						args,
						env: stringMap(written, "environment"),
						...cwdOf(written),
						also: alsoOf(server, ["command", "environment", "cwd"]),
					},
				];
			}
			throw serverUnreadable(
				written,
				` is neither "local" with a command nor "remote" with a url`,
			);
		},
	);
}

/** A server `file` starts by `command` and `args`, as `.mcp.json` and Codex both write one. */
function commandServer(written: WrittenServer): McpServerConfig {
	const { file, name, server } = written;
	return {
		name,
		file,
		transport: "stdio",
		command: server["command"] as string,
		args: strings(written, "args"),
		env: stringMap(written, "env"),
		...cwdOf(written),
		also: alsoOf(server, ["command", "args", "env", "cwd"]),
	};
}
