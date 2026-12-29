/** The MCP servers of a Codex thread. */

import { describe, expect, it } from "vitest";
import { MAIN, ready, type Harness } from "./adapter.testKit.js";

describe("the MCP servers", () => {
	/** One `McpServerStatus` as `mcpServerStatus/list` names it, with the fields the panel does not read. */
	function server(fields: Record<string, unknown>): Record<string, unknown> {
		return {
			runtimeStatus: null,
			pluginId: null,
			httpOrigin: null,
			serverInfo: null,
			serverCapabilities: null,
			tools: {},
			toolsError: null,
			resources: [],
			resourceTemplates: [],
			authStatus: "unsupported",
			...fields,
		};
	}

	/** The last request written: its id, method and params. */
	function lastCall(harness: Harness): {
		readonly id: number;
		readonly method: string;
		readonly params?: unknown;
	} {
		return harness.lastWrite() as ReturnType<typeof lastCall>;
	}

	it("asks for them with the documented mcpServerStatus/list, for the thread, following every page", () => {
		const harness = ready();
		harness.command({ kind: "mcp", request: { action: "refresh" } });
		const first = lastCall(harness);
		expect(first.method).toBe("mcpServerStatus/list");
		expect(first.params).toEqual({
			detail: "toolsAndAuthOnly",
			threadId: MAIN,
		});
		harness.receive({
			id: first.id,
			result: {
				data: [server({ name: "docs", runtimeStatus: "connected" })],
				nextCursor: "page-2",
			},
		});
		expect(harness.transcript.mcp.servers).toBeUndefined();
		const second = lastCall(harness);
		expect(second.params).toEqual({
			detail: "toolsAndAuthOnly",
			threadId: MAIN,
			cursor: "page-2",
		});
		harness.receive({
			id: second.id,
			result: {
				data: [
					server({
						name: "linear",
						runtimeStatus: "authenticationRequired",
						authStatus: "notLoggedIn",
						pluginId: "linear@openai-curated",
					}),
					server({
						name: "broken",
						runtimeStatus: "failed",
						toolsError: "connection refused",
					}),
					server({ name: "later", authStatus: "notLoggedIn" }),
					server({ name: "off", runtimeStatus: "disabled" }),
				],
				nextCursor: null,
			},
		});
		expect(harness.transcript.mcp.servers).toEqual([
			{
				name: "docs",
				status: "connected",
				said: "connected",
				error: undefined,
				source: undefined,
				actions: ["reconnect"],
			},
			{
				name: "linear",
				status: "needs-sign-in",
				said: "authenticationRequired",
				error: undefined,
				source: "プラグイン linear@openai-curated",
				actions: ["sign-in", "reconnect"],
			},
			{
				name: "broken",
				status: "failed",
				said: "failed",
				error: "connection refused",
				source: undefined,
				actions: ["reconnect"],
			},
			{
				name: "later",
				status: "needs-sign-in",
				said: "notLoggedIn",
				error: undefined,
				source: undefined,
				actions: ["sign-in", "reconnect"],
			},
			{
				name: "off",
				status: "disabled",
				said: "disabled",
				error: undefined,
				source: undefined,
				actions: [],
			},
		]);
		// Nothing about them in the conversation itself.
		expect(harness.transcript.entries).toEqual([]);
	});

	function listing(servers: readonly Record<string, unknown>[]): Harness {
		const harness = ready();
		harness.command({ kind: "mcp", request: { action: "refresh" } });
		harness.receive({
			id: lastCall(harness).id,
			result: { data: servers.map(server), nextCursor: null },
		});
		return harness;
	}

	it("reconnects with the documented config/mcpServer/reload, every server working until it is answered, and asks again after", () => {
		const harness = listing([
			{ name: "docs", runtimeStatus: "connected" },
			{ name: "broken", runtimeStatus: "failed" },
		]);
		harness.command({
			kind: "mcp",
			request: { action: "reconnect", server: "broken" },
		});
		const reload = lastCall(harness);
		expect(reload).toEqual({
			id: reload.id,
			method: "config/mcpServer/reload",
		});
		expect(harness.transcript.mcp.working).toEqual([
			{ server: "docs", action: "reconnect" },
			{ server: "broken", action: "reconnect" },
		]);
		harness.receive({ id: reload.id, result: {} });
		expect(harness.transcript.mcp.working).toEqual([]);
		expect(lastCall(harness).method).toBe("mcpServerStatus/list");
	});

	it("has one list on its way at a time, and asks once more after it when it was asked meanwhile", () => {
		const harness = ready();
		const refresh = () =>
			harness.command({ kind: "mcp", request: { action: "refresh" } });
		refresh();
		const first = lastCall(harness);
		refresh();
		refresh();
		expect(lastCall(harness)).toEqual(first);
		harness.receive({
			id: first.id,
			result: {
				data: [server({ name: "docs", runtimeStatus: "starting" })],
				nextCursor: "page-2",
			},
		});
		const second = lastCall(harness);
		expect(second.params).toMatchObject({ cursor: "page-2" });
		harness.receive({
			id: second.id,
			result: { data: [server({ name: "linear" })], nextCursor: null },
		});
		const names = () =>
			harness.transcript.mcp.servers?.map((each) => each.name);
		expect(names()).toEqual(["docs", "linear"]);
		const again = lastCall(harness);
		expect(again.id).not.toBe(second.id);
		expect(again.params).not.toHaveProperty("cursor");
		harness.receive({
			id: again.id,
			result: {
				data: [server({ name: "docs", runtimeStatus: "connected" })],
				nextCursor: null,
			},
		});
		expect(names()).toEqual(["docs"]);
		expect(lastCall(harness)).toEqual(again);
	});

	it("reads a journal in which two lists were on their way at once", () => {
		const harness = ready();
		const list = (id: number) =>
			JSON.stringify({
				id,
				method: "mcpServerStatus/list",
				params: { detail: "toolsAndAuthOnly" },
			});
		harness.adapter.sent(list(901));
		harness.adapter.sent(list(902));
		harness.receive({
			id: 901,
			result: { data: [server({ name: "docs" })], nextCursor: null },
		});
		harness.receive({
			id: 902,
			result: { data: [server({ name: "linear" })], nextCursor: null },
		});
		expect(harness.transcript.mcp.servers?.map((each) => each.name)).toEqual([
			"linear",
		]);
	});

	it("says why the list did not come until it is asked for again", () => {
		const harness = ready();
		const refresh = () =>
			harness.command({ kind: "mcp", request: { action: "refresh" } });
		refresh();
		harness.receive({
			id: lastCall(harness).id,
			error: { code: -32603, message: "boom" },
		});
		expect(harness.transcript.mcp.failure).toBe(
			"MCP サーバーの一覧に失敗しました: boom",
		);
		refresh();
		expect(harness.transcript.mcp.failure).toBeUndefined();
		expect(lastCall(harness).method).toBe("mcpServerStatus/list");
	});

	it("offers no enabling or disabling, which Codex keeps in its config", () => {
		const harness = listing([{ name: "off", runtimeStatus: "disabled" }]);
		expect(harness.transcript.mcp.servers).toMatchObject([
			{ name: "off", actions: [] },
		]);
	});

	it("says a refused request in the panel until the person makes the next one", () => {
		const harness = listing([{ name: "broken", runtimeStatus: "failed" }]);
		harness.command({
			kind: "mcp",
			request: { action: "reconnect", server: "broken" },
		});
		harness.receive({
			id: lastCall(harness).id,
			error: { code: -32603, message: "failed to refresh MCP servers: boom" },
		});
		expect(harness.transcript.mcp.failure).toBe(
			"MCP サーバーの再接続に失敗しました: failed to refresh MCP servers: boom",
		);
		expect(harness.transcript.mcp.working).toEqual([]);
		harness.command({
			kind: "mcp",
			request: { action: "reconnect", server: "broken" },
		});
		expect(harness.transcript.mcp.failure).toBeUndefined();
	});
});
