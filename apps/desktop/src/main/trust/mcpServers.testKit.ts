/** A whole one of what `main/trust/mcpServers.ts` declares, for the tests that make them. */

import type { McpServerConfig } from "./mcpServers.js";

/** A whole `McpServerConfig`: a test names what its case is about. */
export const aMcpServerConfig = (
	over: Partial<McpServerConfig> = {},
): McpServerConfig => ({
	name: "s",
	file: "/w/.mcp.json",
	transport: "stdio",
	args: [],
	env: [],
	headers: [],
	also: [],
	...over,
});
