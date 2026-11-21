/**
 * The Claude Agent SDK backend: a Claude GUI Agent's "CLI" when it runs on
 * the API key (`docs/claude-billing.md`).
 *
 * It is started by the Agent's host in the CLI's place — same state
 * directory, same journal, same `in.log`, same restarts and sleep
 * (`hostScript.ts`) — and it speaks the very stream-json the Claude adapter
 * reads (`adapter.ts`), so the conversation, its replay and its view are the
 * same whichever backend is running. Inside, it drives one session through
 * the SDK's public `query()`:
 *
 * - **Out.** Every `SDKMessage` the query yields is printed as one line: they
 *   are the CLI's stream-json messages (`system`/`init`, `assistant`, `user`,
 *   `stream_event`, `result`, `rate_limit_event`, …), so the adapter maps
 *   them as it maps the CLI's — the turn's end (`result`), the usage, the
 *   session id.
 * - **In.** A `user` line is the next message of the streaming input. A
 *   `control_request` DevHub writes is carried out with the query's own
 *   method — `initialize` → `initializationResult()`, `interrupt` →
 *   `interrupt()`, `set_model` → `setModel()`, `set_permission_mode` →
 *   `setPermissionMode()`, `stop_task` → `stopTask()`, `background_tasks` →
 *   `backgroundTasks()`, `mcp_status`/`mcp_reconnect`/`mcp_toggle` →
 *   `mcpServerStatus()`/`reconnectMcpServer()`/`toggleMcpServer()` — and
 *   answered with a `control_response` as the CLI answers; any other is
 *   refused, saying the SDK backend does not do it.
 * - **Permissions.** `canUseTool` prints the CLI's `can_use_tool` control
 *   request and waits for DevHub's `control_response`, which is the SDK's
 *   `PermissionResult` already (`answerResponse`); the SDK's abort of an ask
 *   prints a `control_cancel_request`. MCP elicitations the same way
 *   (`onElicitation`).
 *
 * The API key is read by `sdkBridgeMain.ts` from where the settings say and
 * goes into the SDK's `env` option only (`sdkEnvironment`): never printed,
 * never in an argv, never logged.
 */

import { sdkOptionsFromArgv, type SdkArgvOptions } from "./sdkOptions.js";

type Json = Record<string, unknown>;

/** The part of the SDK's `Query` the bridge uses. */
export interface BridgeQuery extends AsyncIterable<unknown> {
	initializationResult(): Promise<unknown>;
	interrupt(): Promise<unknown>;
	setModel(model?: string): Promise<void>;
	setPermissionMode(mode: never): Promise<void>;
	stopTask(taskId: string): Promise<void>;
	backgroundTasks(toolUseId?: string): Promise<boolean>;
	mcpServerStatus(): Promise<unknown[]>;
	reconnectMcpServer(serverName: string): Promise<void>;
	toggleMcpServer(serverName: string, enabled: boolean): Promise<void>;
	close(): void;
}

export interface BridgePermissionOptions {
	readonly signal: AbortSignal;
	readonly suggestions?: readonly unknown[];
	readonly blockedPath?: string;
	readonly decisionReason?: string;
	readonly toolUseID: string;
	readonly title?: string;
}

export interface BridgeElicitation {
	readonly serverName: string;
	readonly message: string;
	readonly mode?: "form" | "url";
	readonly url?: string;
	readonly elicitationId?: string;
	readonly requestedSchema?: Record<string, unknown>;
}

/** What the bridge hands `query()`: the options its argv sets, and its own. */
export interface BridgeQueryOptions extends SdkArgvOptions {
	env: Record<string, string>;
	cwd: string;
	abortController: AbortController;
	canUseTool: (
		toolName: string,
		input: Record<string, unknown>,
		options: BridgePermissionOptions,
	) => Promise<Json>;
	onElicitation: (
		request: BridgeElicitation,
		options: { signal: AbortSignal },
	) => Promise<Json | null>;
	stderr: (data: string) => void;
}

export type BridgeQueryFunction = (params: {
	prompt: AsyncIterable<Json>;
	options: BridgeQueryOptions;
}) => BridgeQuery;

export interface BridgeIo {
	/** DevHub's lines, from the host's FIFO. */
	readonly lines: AsyncIterable<string>;
	/** One line for the journal (no newline). */
	write(line: string): void;
	/** A sentence for the host's `err`. Never the key. */
	complain(text: string): void;
}

/** A queue the SDK reads its streaming input from. */
class InputQueue implements AsyncIterable<Json> {
	readonly #items: Json[] = [];
	#wake: (() => void) | undefined;
	#done = false;

	push(item: Json): void {
		this.#items.push(item);
		this.#wake?.();
	}

	end(): void {
		this.#done = true;
		this.#wake?.();
	}

	async *[Symbol.asyncIterator](): AsyncIterator<Json> {
		for (;;) {
			const item = this.#items.shift();
			if (item !== undefined) {
				yield item;
				continue;
			}
			if (this.#done) return;
			await new Promise<void>((resolve) => {
				this.#wake = resolve;
			});
			this.#wake = undefined;
		}
	}
}

function success(requestId: string, response: unknown): string {
	return JSON.stringify({
		type: "control_response",
		response: {
			subtype: "success",
			request_id: requestId,
			...(response === undefined ? {} : { response }),
		},
	});
}

function failure(requestId: string, error: string): string {
	return JSON.stringify({
		type: "control_response",
		response: { subtype: "error", request_id: requestId, error },
	});
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The words of a refused control request. */
export function unsupportedOnSdk(subtype: string): string {
	return `${subtype} is not available while this Agent runs on the API key (the Agent SDK backend)`;
}

export interface BridgeDependencies {
	readonly argv: readonly string[];
	readonly cwd: string;
	/** The SDK's `env` option, the key in it (`sdkEnvironment`). */
	readonly env: Record<string, string>;
	readonly query: BridgeQueryFunction;
	readonly io: BridgeIo;
}

/**
 * Run one session to its end. Resolves with the exit status: 0 once the
 * query ends of itself, 1 when it failed (said on stderr).
 */
export async function runSdkBridge(deps: BridgeDependencies): Promise<{
	readonly done: Promise<number>;
	readonly stop: () => void;
}> {
	const { io } = deps;
	const input = new InputQueue();
	const abortController = new AbortController();
	const answers = new Map<string, (response: Json) => void>();
	let next = 0;
	const ask = (request: Json, signal: AbortSignal): Promise<Json> => {
		next += 1;
		const requestId = `sdk-${String(next)}`;
		return new Promise<Json>((resolve) => {
			answers.set(requestId, resolve);
			signal.addEventListener(
				"abort",
				() => {
					if (!answers.delete(requestId)) return;
					io.write(
						JSON.stringify({
							type: "control_cancel_request",
							request_id: requestId,
						}),
					);
					resolve({ subtype: "error", error: "cancelled" });
				},
				{ once: true },
			);
			io.write(
				JSON.stringify({
					type: "control_request",
					request_id: requestId,
					request,
				}),
			);
		});
	};
	const options: BridgeQueryOptions = {
		...sdkOptionsFromArgv(deps.argv),
		env: deps.env,
		cwd: deps.cwd,
		abortController,
		canUseTool: async (toolName, toolInput, permission) => {
			const response = await ask(
				{
					subtype: "can_use_tool",
					tool_name: toolName,
					input: toolInput,
					permission_suggestions: permission.suggestions ?? [],
					tool_use_id: permission.toolUseID,
					...(permission.decisionReason === undefined
						? {}
						: { decision_reason: permission.decisionReason }),
					...(permission.blockedPath === undefined
						? {}
						: { blocked_path: permission.blockedPath }),
				},
				permission.signal,
			);
			if (
				response.subtype === "success" &&
				typeof response.response === "object"
			)
				return response.response as Json;
			return {
				behavior: "deny",
				message:
					typeof response.error === "string"
						? response.error
						: "DevHub gave no answer",
			};
		},
		onElicitation: async (request, { signal }) => {
			const response = await ask(
				{
					subtype: "elicitation",
					mcp_server_name: request.serverName,
					message: request.message,
					...(request.mode === undefined ? {} : { mode: request.mode }),
					...(request.url === undefined ? {} : { url: request.url }),
					...(request.elicitationId === undefined
						? {}
						: { elicitation_id: request.elicitationId }),
					...(request.requestedSchema === undefined
						? {}
						: { requested_schema: request.requestedSchema }),
				},
				signal,
			);
			if (
				response.subtype === "success" &&
				typeof response.response === "object"
			)
				return response.response as Json;
			return { action: "cancel" };
		},
		stderr: (data) => io.complain(data.replace(/\n$/u, "")),
	};
	const query = deps.query({ prompt: input, options });

	const control = async (requestId: string, request: Json): Promise<void> => {
		const subtype = String(request.subtype);
		try {
			switch (subtype) {
				case "initialize":
					io.write(success(requestId, await query.initializationResult()));
					return;
				case "interrupt":
					await query.interrupt();
					break;
				case "set_model":
					await query.setModel(
						typeof request.model === "string" ? request.model : undefined,
					);
					break;
				case "set_permission_mode":
					await query.setPermissionMode(request.mode as never);
					break;
				case "stop_task":
					await query.stopTask(String(request.task_id));
					break;
				case "background_tasks":
					io.write(
						success(requestId, {
							backgrounded: await query.backgroundTasks(
								typeof request.tool_use_id === "string"
									? request.tool_use_id
									: undefined,
							),
						}),
					);
					return;
				case "mcp_status":
					io.write(
						success(requestId, { mcpServers: await query.mcpServerStatus() }),
					);
					return;
				case "mcp_reconnect":
					await query.reconnectMcpServer(String(request.serverName));
					break;
				case "mcp_toggle":
					await query.toggleMcpServer(
						String(request.serverName),
						request.enabled === true,
					);
					break;
				default:
					io.write(failure(requestId, unsupportedOnSdk(subtype)));
					return;
			}
			io.write(success(requestId, undefined));
		} catch (error) {
			io.write(failure(requestId, message(error)));
		}
	};

	const take = (line: string): void => {
		if (line.trim() === "") return;
		let parsed: Json;
		try {
			parsed = JSON.parse(line) as Json;
		} catch {
			io.complain(`devhub-sdk-bridge: a line DevHub wrote is not JSON`);
			return;
		}
		switch (parsed.type) {
			case "user":
				input.push(parsed);
				return;
			case "control_request": {
				const request = parsed.request as Json | undefined;
				if (typeof parsed.request_id !== "string" || request === undefined)
					return;
				void control(parsed.request_id, request);
				return;
			}
			case "control_response": {
				const response = parsed.response as Json | undefined;
				const requestId = response?.request_id;
				if (typeof requestId !== "string") return;
				const answer = answers.get(requestId);
				if (answer === undefined) return;
				answers.delete(requestId);
				answer(response!);
				return;
			}
			default:
				io.complain(
					`devhub-sdk-bridge: DevHub wrote a ${String(parsed.type)} line, which the SDK backend does not take`,
				);
		}
	};

	const done = (async (): Promise<number> => {
		const reading = (async () => {
			for await (const line of io.lines) take(line);
			input.end();
		})();
		void reading.catch((error: unknown) =>
			io.complain(
				`devhub-sdk-bridge: reading DevHub's input stopped: ${message(error)}`,
			),
		);
		try {
			for await (const each of query) io.write(JSON.stringify(each));
			return 0;
		} catch (error) {
			if (abortController.signal.aborted) return 143;
			io.complain(
				`devhub-sdk-bridge: the Agent SDK's query failed: ${message(error)}`,
			);
			return 1;
		}
	})();
	return {
		done,
		stop: () => {
			abortController.abort();
			query.close();
		},
	};
}
