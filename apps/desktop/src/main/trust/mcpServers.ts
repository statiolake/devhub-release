/**
 * The MCP servers a GUI Agent's CLI would connect when it starts in a folder,
 * read from the project's own files (`docs/agent-gui.md`, "Folder trust").
 *
 * The CLI reads the file itself, so what is asked about has to be all it says
 * of a server: a field DevHub does not know is carried with it (`also`) and
 * shown as it stands. A file that cannot be read as its CLI's documented shape
 * fails the start, rather than a person being asked about servers nobody could
 * show them.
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
	ProjectMcpServer,
} from "../../model/mcpIdentity.js";

export const OPENCODE_CONFIGS = [
	"opencode.json",
	"opencode.jsonc",
	".opencode/opencode.json",
	".opencode/opencode.jsonc",
] as const;

export class McpConfigUnreadable extends Refusal {}

/** `why` goes on from the file's name, `shown` too. */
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

type ServerInFile = Pick<ProjectMcpServer, "name" | "file">;

interface WrittenServer extends ServerInFile {
	readonly server: Record<string, unknown>;
}

interface ConfiguredServer extends ServerInFile {
	/** Field by field, as it stands. */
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

export type McpServerConfig = McpProgramConfig | McpAddressConfig;

/** How long, and how little. */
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

/** Not among `read`, and it may matter. */
function alsoOf(
	server: Record<string, unknown>,
	read: readonly string[],
): readonly (readonly [string, unknown])[] {
	return Object.entries(server).filter(
		([field]) => !read.includes(field) && !NOTHING_MORE.has(field),
	);
}

/** Exactly one of them: which runs is each CLI's to choose. */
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

function cwdOf(written: WrittenServer): Pick<McpProgramConfig, "cwd"> {
	const cwd = written.server["cwd"];
	if (cwd === undefined) return {};
	if (typeof cwd !== "string")
		throw serverUnreadable(written, `'s cwd is not a string`);
	return { cwd };
}

/** As `ProjectFile.place`. */
export const MCP_FILES = {
	claude: [".mcp.json"],
	codex: [".codex/config.toml"],
	cursor: [".cursor/mcp.json"],
	opencode: OPENCODE_CONFIGS,
} as const satisfies Partial<Record<GuiAgentKind, readonly string[]>>;

const SERVER_FILES: ReadonlySet<string> = new Set(
	Object.values(MCP_FILES).flat(),
);

/** Of the files of a look (`projectFiles.ts`). */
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

function mcpServersJson(file: string, text: string): McpServerConfig[] {
	const servers = (parseJson(file, text) as { mcpServers?: unknown } | null)
		?.mcpServers;
	if (!isRecord(servers))
		throw unreadableServers(file, ` has no "mcpServers" object`);
	return Object.entries(servers).map(([name, server]): McpServerConfig => {
		if (!isRecord(server)) throw notAnObject({ file, name });
		const written = { file, name, server };
		if (transportOf(written) === "http") return httpServer(written);
		return commandServer(written);
	});
}

/** A disabled one is left out. */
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
				const bearer = server["bearer_token_env_var"];
				const named = typeof bearer === "string";
				if (named) headers.push(["Authorization", `$${bearer}`]);
				return [
					httpServer(written, headers, [
						"http_headers",
						"env_http_headers",
						...(named ? ["bearer_token_env_var"] : []),
					]),
				];
			}
			return [commandServer(written)];
		},
	);
}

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

/** A disabled one is left out. */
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
				return [httpServer(written)];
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

/** `headers`: what it is sent, which the file says in its fields `read`. */
function httpServer(
	written: WrittenServer,
	headers = stringMap(written, "headers"),
	read: readonly string[] = ["headers"],
): McpServerConfig {
	const { file, name, server } = written;
	return {
		name,
		file,
		transport: "http",
		url: server["url"] as string,
		headers,
		also: alsoOf(server, ["url", ...read]),
	};
}

/** As `.mcp.json` and Codex both write one. */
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
