/** A whole one of what `main/trust/mcpServers.ts` declares, for the tests that make them. */

import type {
	McpAddressConfig,
	McpProgramConfig,
	McpServerConfig,
} from "./mcpServers.js";

/** What a test says of a server: a program's, unless it says `http`. */
export type SaidOfServer =
	| Partial<McpProgramConfig>
	| (Partial<McpAddressConfig> & Pick<McpAddressConfig, "transport">);

/** A whole `McpServerConfig`: a test names what its case is about. */
export const aMcpServerConfig = (over: SaidOfServer = {}): McpServerConfig => {
	const server = { name: "s", file: "/w/.mcp.json", also: [] };
	return over.transport === "http"
		? { ...server, url: "https://example.com/mcp", headers: [], ...over }
		: {
				...server,
				transport: "stdio",
				command: "srv",
				args: [],
				env: [],
				...over,
			};
};
