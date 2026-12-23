/** The MCP servers of a Claude session. */

import { describe, expect, it } from "vitest";
import {
	echo,
	init,
	json,
	perform,
	result,
	skippedLines,
} from "./adapter.testKit.js";
import { ClaudeAdapter } from "./adapter.js";
import type { ConversationCommand } from "../protocolAdapter.js";

describe("the MCP servers", () => {
	const SLACK = "plugin:slack:slack";

	/** The handshake answered; returns what the answer had DevHub write. */
	function handshake(adapter: ClaudeAdapter): readonly unknown[] {
		for (const line of adapter.opening()) adapter.sent(line);
		const step = adapter.received(
			json({
				type: "control_response",
				response: {
					subtype: "success",
					request_id: "boot:1",
					response: { commands: [], models: [] },
				},
			}),
		);
		for (const line of step.replies) adapter.sent(line);
		return step.replies.map((line) => JSON.parse(line));
	}

	function status(requestId: string, servers: readonly unknown[]): string {
		return json({
			type: "control_response",
			response: {
				subtype: "success",
				request_id: requestId,
				response: { mcpServers: servers },
			},
		});
	}

	function refused(requestId: string, error: string): string {
		return json({
			type: "control_response",
			response: { subtype: "error", request_id: requestId, error },
		});
	}

	/** The person's MCP request, written; the control request it was. */
	function request(
		adapter: ClaudeAdapter,
		mcp: Extract<ConversationCommand, { kind: "mcp" }>["request"],
	): { readonly request_id: string; readonly request: unknown } {
		const lines = adapter.encode({ kind: "mcp", request: mcp });
		expect(lines).toHaveLength(1);
		adapter.sent(lines[0]!);
		return JSON.parse(lines[0]!);
	}

	/** Up, with the status request answered with `servers`. */
	function reporting(servers: readonly unknown[]): ClaudeAdapter {
		const adapter = new ClaudeAdapter("boot");
		handshake(adapter);
		adapter.received(status("boot:2", servers));
		return adapter;
	}

	it("asks how they stand as soon as the CLI is up, before anything is said", () => {
		const adapter = new ClaudeAdapter("boot");
		expect(handshake(adapter)).toEqual([
			{
				type: "control_request",
				request_id: "boot:2",
				request: { subtype: "mcp_status" },
			},
		]);
		expect(adapter.transcript.mcp.servers).toBeUndefined();
	});

	it("reads each server's status, source and failure into the panel's state, with what can be done about it", () => {
		const adapter = reporting([
			{ name: "playwright", status: "connected", scope: "user" },
			{ name: SLACK, status: "needs-auth", scope: "plugin" },
			{ name: "db", status: "failed", error: "HTTP 503", scope: "project" },
			{ name: "slow", status: "pending", scope: "local" },
			{ name: "off", status: "disabled", scope: "user" },
			{ name: "odd", status: "sleeping" },
		]);
		expect(adapter.transcript.mcp.servers).toEqual([
			{
				name: "playwright",
				status: "connected",
				said: "connected",
				error: undefined,
				source: "自分の設定",
				actions: ["reconnect", "disable"],
			},
			{
				name: SLACK,
				status: "needs-sign-in",
				said: "needs-auth",
				error: undefined,
				source: "プラグイン",
				actions: ["sign-in", "reconnect", "disable"],
			},
			{
				name: "db",
				status: "failed",
				said: "failed",
				error: "HTTP 503",
				source: "このプロジェクト",
				actions: ["reconnect", "disable"],
			},
			{
				name: "slow",
				status: "connecting",
				said: "pending",
				error: undefined,
				source: "自分の設定（このプロジェクトだけ）",
				actions: ["disable"],
			},
			{
				name: "off",
				status: "disabled",
				said: "disabled",
				error: undefined,
				source: "自分の設定",
				actions: ["enable"],
			},
			{
				name: "odd",
				status: "unknown",
				said: "sleeping",
				error: undefined,
				source: undefined,
				actions: ["reconnect", "disable"],
			},
		]);
	});

	it.each([
		["claudeai", "claude.ai のコネクタ"],
		["managed", "組織の設定"],
		["elsewhere", "elsewhere"],
	])("says where %s is in the person's words", (scope, source) => {
		const adapter = reporting([{ name: "docs", status: "connected", scope }]);
		expect(adapter.transcript.mcp.servers?.[0]?.source).toBe(source);
	});

	it("says nothing about them in the conversation: they are the panel's", () => {
		const adapter = reporting([{ name: SLACK, status: "needs-auth" }]);
		adapter.received(
			init({
				mcp_servers: [{ name: SLACK, status: "failed", error: "HTTP 503" }],
				plugin_errors: [
					{ plugin: "broken", type: "dependency", message: "needs x@2" },
				],
			}),
		);
		expect(adapter.transcript.entries).toEqual([]);
		expect(adapter.transcript.mcp.pluginErrors).toEqual([
			{ plugin: "broken", message: "needs x@2" },
		]);
	});

	it("keeps them up to date: each turn's init, which keeps where each is configured, then the status asked after the turn", () => {
		const adapter = reporting([
			{ name: SLACK, status: "pending", scope: "plugin" },
		]);
		adapter.received(
			init({
				mcp_servers: [{ name: SLACK, status: "failed", error: "HTTP 503" }],
			}),
		);
		expect(adapter.transcript.mcp.servers).toEqual([
			expect.objectContaining({
				name: SLACK,
				status: "failed",
				error: "HTTP 503",
				source: "プラグイン",
			}),
		]);
		perform(adapter, {
			kind: "send",
			text: "hi",
			images: [],
			origin: "person",
		});
		adapter.received(echo("hi", "u1"));
		const ended = adapter.received(result());
		const asked = ended.replies.map((line) => JSON.parse(line));
		expect(asked).toEqual([
			{
				type: "control_request",
				request_id: expect.stringMatching(/^boot:\d+$/u),
				request: { subtype: "mcp_status" },
			},
		]);
		for (const line of ended.replies) adapter.sent(line);
		adapter.received(
			status(asked[0].request_id, [
				{ name: SLACK, status: "connected", scope: "plugin" },
			]),
		);
		expect(adapter.transcript.mcp.servers?.[0]?.status).toBe("connected");
	});

	it("asks again when the panel asks (refresh)", () => {
		const adapter = reporting([]);
		expect(request(adapter, { action: "refresh" }).request).toEqual({
			subtype: "mcp_status",
		});
	});

	it("reconnects a server with the documented mcp_reconnect, working until it is answered, and asks how they stand after", () => {
		const adapter = reporting([{ name: "db", status: "failed" }]);
		const sent = request(adapter, { action: "reconnect", server: "db" });
		expect(sent.request).toEqual({
			subtype: "mcp_reconnect",
			serverName: "db",
		});
		expect(adapter.transcript.mcp.working).toEqual([
			{ server: "db", action: "reconnect" },
		]);
		const answered = adapter.received(
			json({
				type: "control_response",
				response: {
					subtype: "success",
					request_id: sent.request_id,
					response: {},
				},
			}),
		);
		expect(adapter.transcript.mcp.working).toEqual([]);
		expect(answered.replies.map((line) => JSON.parse(line))).toEqual([
			expect.objectContaining({ request: { subtype: "mcp_status" } }),
		]);
	});

	it("enables and disables a server with the documented mcp_toggle", () => {
		const adapter = reporting([
			{ name: "on", status: "connected" },
			{ name: "off", status: "disabled" },
		]);
		expect(
			request(adapter, { action: "disable", server: "on" }).request,
		).toEqual({
			subtype: "mcp_toggle",
			serverName: "on",
			enabled: false,
		});
		expect(
			request(adapter, { action: "enable", server: "off" }).request,
		).toEqual({
			subtype: "mcp_toggle",
			serverName: "off",
			enabled: true,
		});
		expect(adapter.transcript.mcp.working).toEqual([
			{ server: "on", action: "disable" },
			{ server: "off", action: "enable" },
		]);
	});

	it("says a refused request in the panel until the person makes the next one", () => {
		const adapter = reporting([{ name: "db", status: "failed" }]);
		const first = request(adapter, { action: "reconnect", server: "db" });
		adapter.received(refused(first.request_id, "Server not found: db"));
		expect(adapter.transcript.mcp.failure).toBe(
			"再接続 (db)に失敗しました: Server not found: db",
		);
		expect(adapter.transcript.mcp.working).toEqual([]);
		expect(adapter.transcript.entries).toEqual([]);
		request(adapter, { action: "reconnect", server: "db" });
		expect(adapter.transcript.mcp.failure).toBeUndefined();
	});

	it("says a refused status request in the panel", () => {
		const adapter = new ClaudeAdapter("boot");
		handshake(adapter);
		adapter.received(refused("boot:2", "unknown subtype"));
		expect(adapter.transcript.mcp.failure).toBe(
			"MCP サーバーの一覧に失敗しました: unknown subtype",
		);
		expect(adapter.transcript.entries).toEqual([]);
	});

	it("skips a server list reported without its status", () => {
		const adapter = new ClaudeAdapter("boot");
		handshake(adapter);
		adapter.received(status("boot:2", [{ name: SLACK }]));
		expect(skippedLines(adapter)).toEqual([
			expect.stringContaining("control_response"),
		]);
	});
});
