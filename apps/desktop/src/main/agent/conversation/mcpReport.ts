/**
 * An Agent's MCP servers as its CLI last listed them, and the last of the
 * person's requests about them the CLI refused: what the MCP panel draws
 * (`Transcript.mcp`). They are the conversation's, and stand while its CLI is
 * started again.
 */

import type { McpServer, McpState } from "../../../model/conversation.js";

export class McpReport<Listed> {
	/** What the CLI last listed; undefined until it has. */
	private servers: readonly Listed[] | undefined;
	/** The last request the CLI refused, and whether it was the list. */
	private refusal:
		| { readonly list: boolean; readonly words: string }
		| undefined;

	constructor(private readonly drawn: (server: Listed) => McpServer) {}

	/** The panel's state, with what is under way (`working`) and did not load (`pluginErrors`) now. */
	state(
		working: (servers: readonly McpServer[]) => McpState["working"],
		pluginErrors: McpState["pluginErrors"],
	): McpState {
		const servers = this.servers?.map(this.drawn);
		return {
			servers,
			pluginErrors,
			working: working(servers ?? []),
			failure: this.refusal?.words,
		};
	}

	/** The list asked for came: the servers as they stand now. */
	listed(servers: readonly Listed[]): void {
		this.servers = servers;
		this.listCame();
	}

	/** The CLI told of its servers without being asked, by what it listed before. */
	told(servers: (before: readonly Listed[]) => readonly Listed[]): void {
		this.servers = servers(this.servers ?? []);
	}

	/**
	 * A request was written: what the one before it ended in has been read,
	 * and its own outcome replaces it. Of a list asked for again, only why the
	 * last list did not come.
	 */
	asked(what: "list" | "change"): void {
		if (what === "list") this.listCame();
		else this.refusal = undefined;
	}

	refused(what: "list" | "change", words: string): void {
		this.refusal = { list: what === "list", words };
	}

	private listCame(): void {
		if (this.refusal?.list === true) this.refusal = undefined;
	}
}
