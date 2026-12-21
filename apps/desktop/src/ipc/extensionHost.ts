/**
 * The one RPC of the extension hosts (`docs/editor-extensions.md`, "Hosts and
 * the one RPC"): JSON-RPC 2.0 on every port of the mesh, typed here, and
 * shared by the hosts (`src/extensionHost/`), main (`main/extensionHosts/`)
 * and the Editor page.
 *
 * - **Who is on a port** (`HostPeer`) and how a link host knows its ports by
 *   number (`HOST_LINK_PORTS`).
 * - **The messages** (`RpcMessage`) and the method table (`RpcMethods`,
 *   `RpcNotifications`): `host/*` is the host's; `doc/*`, `lsp/*`, `part/*`,
 *   `ext/*` and `page/*` are added to the same two tables by the rows that
 *   build them.
 * - **`RpcPeer`**, one end of one port, over `RpcChannel` — a port of any
 *   kind: Electron's `MessagePortMain`, a page's `MessagePort`, or one
 *   number of a host's framed stdin and stdout.
 *
 * Every message is a JSON value and nothing else, whatever port it takes:
 * a link host's ports are framed as JSON (`frames.ts`), which has no
 * `undefined`, no `Error` and no bytes, so a peer never sends them on any
 * port, and a direct port behaves as a framed one does.
 *
 * Pure, and free of `node:` imports, like `frames.ts`: the host imports it
 * under its purity rule and the page under its own.
 */

import type {
	BrokerMethods,
	BrokerNotifications,
	HostPlaceWire,
} from "./extensionBroker.js";

/** Where a host runs, by role (`docs/editor-extensions.md`, "Roles"). */
export type HostRole = "ui" | "machine" | "toolchain";

export const HOST_ROLES: readonly HostRole[] = ["ui", "machine", "toolchain"];

/**
 * A host's command-line flag for a role: `--ui`, `--machine`, `--toolchain`
 * (`--machine --toolchain` for both, the Workspace with no container).
 */
export function roleFlag(role: HostRole): `--${HostRole}` {
	return `--${role}`;
}

/** Who is at the other end of a port. */
export type HostPeer =
	/** Main: the host's supervisor, on its control port. */
	| { readonly kind: "main" }
	/** A Workspace's Editor page. */
	| { readonly kind: "page"; readonly workspace: string }
	/** A Workspace's page host (`side.html`), for its extension tabs. */
	| { readonly kind: "pageHost"; readonly workspace: string }
	/** The UI host, DevHub's one, with the broker. */
	| { readonly kind: "ui" }
	/** A `ui` part's Worker in the UI part runner: its port is its identity. */
	| { readonly kind: "uiPart"; readonly extension: string }
	/** A Workspace's machine or toolchain host, or both in one. */
	| {
			readonly kind: "host";
			readonly workspace: string;
			readonly roles: readonly HostRole[];
	  };

/** A peer as a phrase, for a log line or a status. */
export function describePeer(peer: HostPeer): string {
	switch (peer.kind) {
		case "main":
			return "main";
		case "page":
			return `the Editor page of ${peer.workspace}`;
		case "pageHost":
			return `the pages of ${peer.workspace}`;
		case "ui":
			return "the UI host";
		case "uiPart":
			return `the ui part of ${peer.extension}`;
		case "host":
			return `the ${peer.roles.join("+")} host of ${peer.workspace}`;
	}
}

/**
 * A machine or toolchain host's ports, by the number it knows each by on
 * its framed stdin and stdout (`StreamRequest.link`). They are fixed when the
 * host starts: a link has the ports it was opened with, so a peer that is
 * made again (a UI host restarted) means the host is started again too.
 */
export const HOST_LINK_PORTS = {
	/** Main's control port: `host/hello`, `host/log`, `host/status`. */
	main: 0,
	/** The Workspace's Editor page. */
	page: 1,
	/** The UI host. */
	ui: 2,
} as const;

/**
 * What main posts to the UI host (a utility process) on its parent port:
 * one of its ports, transferred with the message, and who is at the other
 * end. The first is main's own control port.
 */
export interface UiHostConnect {
	readonly type: "connect";
	readonly peer: HostPeer;
	/** A Workspace's host: where it runs, which the broker trusts. */
	readonly place?: HostPlaceWire;
}

// --- JSON ------------------------------------------------------------------

/** A JSON value: what a message may hold. */
export type JsonValue =
	| null
	| boolean
	| number
	| string
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

// --- JSON-RPC 2.0 ------------------------------------------------------------

export interface RpcRequest {
	readonly jsonrpc: "2.0";
	readonly id: number;
	readonly method: string;
	readonly params: JsonValue;
}

export interface RpcNotification {
	readonly jsonrpc: "2.0";
	readonly method: string;
	readonly params: JsonValue;
}

export interface RpcErrorBody {
	readonly code: number;
	readonly message: string;
	readonly data?: JsonValue;
}

export type RpcResponse =
	| { readonly jsonrpc: "2.0"; readonly id: number; readonly result: JsonValue }
	| {
			readonly jsonrpc: "2.0";
			readonly id: number | null;
			readonly error: RpcErrorBody;
	  };

export type RpcMessage = RpcRequest | RpcNotification | RpcResponse;

/** JSON-RPC 2.0's own error codes, and DevHub's (from -32000). */
export const RPC_ERRORS = {
	parse: -32700,
	invalidRequest: -32600,
	methodNotFound: -32601,
	invalidParams: -32602,
	internal: -32603,
	/** The peer went away before it answered. */
	closed: -32000,
	/** The peer did not answer in the time the caller gave it. */
	timedOut: -32001,
	/**
	 * The broker refused a capability (`PermissionError` in the part);
	 * `data` is `{ capability, hostsLine? }`.
	 */
	permission: -32010,
	/** The broker refused a call for another reason: the message says it. */
	refused: -32011,
} as const;

/** An error a peer answered with, or the end of a call that had no answer. */
export class RpcError extends Error {
	override readonly name = "RpcError";
	readonly code: number;
	readonly data: JsonValue | undefined;

	constructor(body: RpcErrorBody) {
		super(body.message);
		this.code = body.code;
		this.data = body.data;
	}
}

// --- The methods ------------------------------------------------------------

/** What a host says it is. */
export interface HostIdentity {
	readonly roles: readonly HostRole[];
	readonly pid: number;
	/** `process.version` of the Node it runs on. */
	readonly node: string;
	/**
	 * The sha256 (hex) of the `host.js` it runs: which build it is, all of
	 * what it speaks. Main runs a host only of its own build's digest
	 * (`hosts.ts`); empty for a page answering `host/ping`.
	 */
	readonly digest: string;
	/** `[key: string]` so it is a `JsonValue`. */
	readonly [key: string]: JsonValue;
}

/** One peer of a host, as `host/status` found it. */
export type HostPeerStatus =
	| {
			readonly peer: HostPeer;
			readonly answered: true;
			readonly roundTripMs: number;
			readonly identity: HostIdentity;
	  }
	| {
			readonly peer: HostPeer;
			readonly answered: false;
			readonly error: string;
	  };

export interface HostStatus {
	readonly identity: HostIdentity;
	readonly uptimeMs: number;
	/** Every peer the host holds but the asker, each asked `host/ping` now. */
	readonly peers: readonly HostPeerStatus[];
}

export type HostLogLevel = "info" | "warn" | "error";

export interface HostLog {
	readonly level: HostLogLevel;
	readonly text: string;
}

/**
 * The requests, by method: `params` and `result`. Each feature that
 * adds methods adds them here.
 */
export interface RpcMethods extends BrokerMethods {
	/** Who answers: any host, on any port. */
	"host/ping": { readonly params: null; readonly result: HostIdentity };
	/**
	 * The host, and each of its other peers asked `host/ping` in turn: which
	 * pairs of the mesh carry a message now.
	 */
	"host/status": { readonly params: null; readonly result: HostStatus };
}

/** The notifications, by method: their `params`. */
export interface RpcNotifications extends BrokerNotifications {
	/** A host to main, first, on its control port. */
	"host/hello": HostIdentity;
	/** A host to main: a line of its log. */
	"host/log": HostLog;
	/**
	 * Main to a Workspace's host: its Workspace has been inactive for
	 * `INACTIVE_STOP_MS`: every language server stops, its
	 * documents kept for `host/resume`.
	 */
	"host/suspend": null;
	/** Main to a Workspace's host: active again, every server starts again with its documents. */
	"host/resume": null;
}

// --- The channel and the peer -------------------------------------------------

/**
 * One port, as a peer uses it: Electron's `MessagePortMain`, a page's
 * `MessagePort`, or a number on a framed stdin and stdout, each adapted.
 *
 * `listen` is called once; it starts the port. `onClose` runs once, when
 * the port is over from either side.
 */
export interface RpcChannel {
	post(message: RpcMessage): void;
	listen(onMessage: (message: unknown) => void, onClose: () => void): void;
	close(): void;
}

/**
 * The shape of Electron's `MessagePortMain` that `channelOfPort` needs (and
 * of `StreamRequest.link`'s ports).
 */
export interface EventPort {
	postMessage(message: unknown): void;
	on(event: "message", listener: (event: { data: unknown }) => void): unknown;
	on(event: "close", listener: () => void): unknown;
	start(): void;
	close(): void;
}

/** A `MessagePortMain`-shaped port as a channel. */
export function channelOfPort(port: EventPort): RpcChannel {
	return {
		post: (message) => port.postMessage(message),
		listen(onMessage, onClose) {
			port.on("message", ({ data }) => onMessage(data));
			port.on("close", onClose);
			port.start();
		},
		close: () => port.close(),
	};
}

type Handler = (params: JsonValue) => JsonValue | Promise<JsonValue>;

export interface RpcPeerOptions {
	/** For the errors it makes: who is at the other end. */
	readonly name: string;
	/**
	 * A message that is not JSON-RPC, a response to no call: said, never
	 * dropped in silence (a request that is not one is also answered).
	 */
	readonly anomaly: (text: string) => void;
	/** Milliseconds a call waits before it fails as timed out. */
	readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * One end of one port, speaking JSON-RPC 2.0.
 *
 * A call the other end has not answered when the port closes fails with
 * `RpcError` (`closed`); one not answered in `timeoutMs` fails as
 * `timedOut`, and its late answer is then an anomaly.
 */
export class RpcPeer {
	readonly #channel: RpcChannel;
	readonly #options: RpcPeerOptions;
	readonly #handlers = new Map<string, Handler>();
	readonly #notifications = new Map<string, (params: JsonValue) => void>();
	readonly #pending = new Map<
		number,
		{
			readonly resolve: (result: JsonValue) => void;
			readonly reject: (error: RpcError) => void;
			readonly timer: ReturnType<typeof setTimeout>;
		}
	>();
	readonly #closeListeners: (() => void)[] = [];
	#nextId = 1;
	#closed = false;

	constructor(channel: RpcChannel, options: RpcPeerOptions) {
		this.#channel = channel;
		this.#options = options;
		channel.listen(
			(message) => this.#received(message),
			() => this.#over(),
		);
	}

	get closed(): boolean {
		return this.#closed;
	}

	/** Answer `method`. A handler that throws answers with its message. */
	handle<M extends keyof RpcMethods>(
		method: M,
		handler: (
			params: RpcMethods[M]["params"],
		) => RpcMethods[M]["result"] | Promise<RpcMethods[M]["result"]>,
	): void {
		this.#handlers.set(method, handler as unknown as Handler);
	}

	/** Hear the notification `method`. */
	on<M extends keyof RpcNotifications>(
		method: M,
		listener: (params: RpcNotifications[M]) => void,
	): void {
		this.#notifications.set(
			method,
			listener as unknown as (params: JsonValue) => void,
		);
	}

	/** Run once the port is over (at once if it is). */
	onClose(listener: () => void): void {
		if (this.#closed) listener();
		else this.#closeListeners.push(listener);
	}

	request<M extends keyof RpcMethods>(
		method: M,
		params: RpcMethods[M]["params"],
		timeoutMs = this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
	): Promise<RpcMethods[M]["result"]> {
		if (this.#closed) {
			return Promise.reject(this.#closedError(method));
		}
		const id = this.#nextId++;
		return new Promise<RpcMethods[M]["result"]>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id);
				reject(
					new RpcError({
						code: RPC_ERRORS.timedOut,
						message: `${this.#options.name} did not answer ${method} in ${String(timeoutMs)} ms`,
					}),
				);
			}, timeoutMs);
			this.#pending.set(id, {
				resolve: resolve as (result: JsonValue) => void,
				reject,
				timer,
			});
			this.#channel.post({
				jsonrpc: "2.0",
				id,
				method,
				params: params as JsonValue,
			});
		});
	}

	notify<M extends keyof RpcNotifications>(
		method: M,
		params: RpcNotifications[M],
	): void {
		if (this.#closed) return;
		this.#channel.post({ jsonrpc: "2.0", method, params: params as JsonValue });
	}

	close(): void {
		if (this.#closed) return;
		this.#channel.close();
		this.#over();
	}

	#closedError(method: string): RpcError {
		return new RpcError({
			code: RPC_ERRORS.closed,
			message: `${this.#options.name} went away before it answered ${method}`,
		});
	}

	#over(): void {
		if (this.#closed) return;
		this.#closed = true;
		for (const [id, call] of this.#pending) {
			clearTimeout(call.timer);
			this.#pending.delete(id);
			call.reject(
				new RpcError({
					code: RPC_ERRORS.closed,
					message: `${this.#options.name} went away before it answered`,
				}),
			);
		}
		for (const listener of this.#closeListeners.splice(0)) listener();
	}

	#received(message: unknown): void {
		if (this.#closed) return;
		if (!isObject(message) || message["jsonrpc"] !== "2.0") {
			this.#options.anomaly(
				`${this.#options.name} sent a message that is not JSON-RPC 2.0: ${preview(message)}`,
			);
			return;
		}
		const id = message["id"];
		const method = message["method"];
		if (typeof method === "string") {
			const params = (message["params"] ?? null) as JsonValue;
			if (id === undefined) {
				this.#notified(method, params);
			} else if (typeof id === "number") {
				void this.#answer(id, method, params);
			} else {
				this.#refuse(null, `a request's id is a number, not ${preview(id)}`);
			}
			return;
		}
		if (typeof id !== "number") {
			this.#options.anomaly(
				`${this.#options.name} sent a response to no call: ${preview(message)}`,
			);
			return;
		}
		const call = this.#pending.get(id);
		if (call === undefined) {
			this.#options.anomaly(
				`${this.#options.name} answered call ${String(id)}, which is not waiting (it timed out, or was never made)`,
			);
			return;
		}
		this.#pending.delete(id);
		clearTimeout(call.timer);
		const error = message["error"];
		if (isObject(error)) {
			call.reject(
				new RpcError({
					code:
						typeof error["code"] === "number"
							? error["code"]
							: RPC_ERRORS.internal,
					message:
						typeof error["message"] === "string"
							? error["message"]
							: preview(error),
					...(error["data"] === undefined
						? {}
						: { data: error["data"] as JsonValue }),
				}),
			);
			return;
		}
		call.resolve((message["result"] ?? null) as JsonValue);
	}

	#notified(method: string, params: JsonValue): void {
		const listener = this.#notifications.get(method);
		if (listener === undefined) {
			this.#options.anomaly(
				`${this.#options.name} sent the notification ${method}, which nothing here hears`,
			);
			return;
		}
		listener(params);
	}

	async #answer(id: number, method: string, params: JsonValue): Promise<void> {
		const handler = this.#handlers.get(method);
		if (handler === undefined) {
			this.#post({
				jsonrpc: "2.0",
				id,
				error: {
					code: RPC_ERRORS.methodNotFound,
					message: `${method} is not a method here`,
				},
			});
			return;
		}
		let result: JsonValue;
		try {
			result = await handler(params);
		} catch (failure: unknown) {
			this.#post({
				jsonrpc: "2.0",
				id,
				error:
					failure instanceof RpcError
						? {
								code: failure.code,
								message: failure.message,
								...(failure.data === undefined ? {} : { data: failure.data }),
							}
						: {
								code: RPC_ERRORS.internal,
								message:
									failure instanceof Error ? failure.message : String(failure),
							},
			});
			return;
		}
		this.#post({ jsonrpc: "2.0", id, result: result ?? null });
	}

	#refuse(id: number | null, message: string): void {
		this.#options.anomaly(`${this.#options.name}: ${message}`);
		this.#post({
			jsonrpc: "2.0",
			id,
			error: { code: RPC_ERRORS.invalidRequest, message },
		});
	}

	#post(message: RpcResponse): void {
		if (!this.#closed) this.#channel.post(message);
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function preview(value: unknown): string {
	let text: string;
	try {
		text = JSON.stringify(value) ?? String(value);
	} catch {
		text = String(value);
	}
	return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

// --- The Editor page's ends -------------------------------------------------------

/**
 * The window message the Editor page's preload posts each of the page's
 * ends with (the port is the message's one transferred port): its port to
 * the UI host, or to one of its Workspace's hosts.
 */
export const EXTENSION_HOST_PORT_MESSAGE = "devhub:extension-host-port";

/**
 * Which end it is. `generation` grows with each end main hands the page, so
 * an end that arrives after a newer one for the same peer is dropped. An end
 * replaces the page's earlier end for the same peer (`ui`, or the same
 * `roles`); the earlier port is closed by then, or is about to be.
 */
export interface ExtensionHostEndWire {
	readonly generation: number;
	readonly peer:
		| { readonly kind: "ui" }
		| { readonly kind: "host"; readonly roles: readonly HostRole[] };
}

/**
 * A Workspace's host as main supervises it, told to its Editor page.
 *
 * - `starting`: asked for, not answering yet (Node delivered, the host
 *   started).
 * - `running`: it said `host/hello`.
 * - `disconnected`: its link dropped (an `ssh` or `docker exec` refused), or
 *   it could not be started (no Node there, the program not written, a
 *   toolchain that cannot be had); started again on `Runtime.resumed()` or
 *   the page's next request (`reconnectExtensionHosts`).
 * - `down`: it died more often than the restart rule allows (5 times in 3
 *   minutes), or, for the UI host, could not be launched; `message` says
 *   why, with its last stderr. It stays down until the page starts again.
 */
export interface ExtensionHostStateWire {
	readonly roles: readonly HostRole[];
	readonly state: "starting" | "running" | "disconnected" | "down";
	readonly message?: string;
}

// --- doc/* and lsp/*: the Editor page and the language servers ------------

/**
 * A position as the Editor has it: Monaco's, from 1, its columns UTF-16
 * code units. A host's LSP client maps it to LSP's (from 0) and back.
 */
export interface DocPos {
	readonly lineNumber: number;
	readonly column: number;
}

/** Monaco's `IRange`, as `DocPos`. */
export interface DocRange {
	readonly startLineNumber: number;
	readonly startColumn: number;
	readonly endLineNumber: number;
	readonly endColumn: number;
}

/**
 * A buffer's file as the page names it: the `FileRef`, a machine path or a
 * container file. The host maps a machine path into its own place.
 */
export interface DocFile {
	readonly on: "machine" | "toolchain";
	readonly path: string;
}

/**
 * A feature a server can provide for a document: the core's `Feature`
 * (`editor/core/languageFeatures.ts`), which `page/hosts.ts` checks this
 * against at compile time.
 */
export type LspFeature =
	| "definition"
	| "declaration"
	| "typeDefinition"
	| "implementation"
	| "references"
	| "hover"
	| "signatureHelp"
	| "rename"
	| "prepareRename"
	| "codeAction"
	| "executeCommand"
	| "rangeFormatting"
	| "formatting"
	| "documentSymbol"
	| "completion"
	| "completionResolve"
	| "diagnostics"
	| "inlineCompletion"
	| "semanticTokens"
	| "semanticTokensRange";

/** The features asked with `lsp/request`: every `LspFeature` that is a request. */
export type LspRequestFeature = Exclude<LspFeature, "diagnostics">;

/** The LSP method each requested feature is: the host sends it, the page names it. */
export const LSP_FEATURE_METHODS: Readonly<Record<LspRequestFeature, string>> =
	{
		definition: "textDocument/definition",
		declaration: "textDocument/declaration",
		typeDefinition: "textDocument/typeDefinition",
		implementation: "textDocument/implementation",
		references: "textDocument/references",
		hover: "textDocument/hover",
		signatureHelp: "textDocument/signatureHelp",
		rename: "textDocument/rename",
		prepareRename: "textDocument/prepareRename",
		codeAction: "textDocument/codeAction",
		executeCommand: "workspace/executeCommand",
		rangeFormatting: "textDocument/rangeFormatting",
		formatting: "textDocument/formatting",
		documentSymbol: "textDocument/documentSymbol",
		completion: "textDocument/completion",
		completionResolve: "completionItem/resolve",
		inlineCompletion: "textDocument/inlineCompletion",
		semanticTokens: "textDocument/semanticTokens/full",
		semanticTokensRange: "textDocument/semanticTokens/range",
	};

/**
 * What happened to a server's inline completion item on the page,
 * as its extension's parts hear it: a notification with these methods on
 * `languages.onNotification(server, method)`, its params `{ item }` (the
 * item as the server sent it) and, partly accepted, `acceptedLength` (the
 * characters accepted so far, from the start of its `insertText`). DevHub
 * sends them to no server: what a server wants told (Copilot's
 * `textDocument/didShowCompletion`) its part sends.
 */
export const LSP_INLINE_EVENTS = {
	shown: "devhub/inlineCompletion/didShow",
	partiallyAccepted: "devhub/inlineCompletion/didPartiallyAccept",
} as const;

/** `lsp/inline`: the page to a host, about an item of `server`'s for document `doc`. */
export interface LspInlineEvent {
	readonly doc: number;
	readonly server: string;
	readonly kind: keyof typeof LSP_INLINE_EVENTS;
	readonly item: JsonValue;
	readonly acceptedLength?: number;
}

/**
 * The legend of the semantic tokens the page takes (LSP's standard names;
 * Monaco's provider has one legend for every language). The host re-encodes
 * each server's tokens into it (`semanticTokensOf`): a type or modifier it
 * has no name for is dropped.
 */
export const SEMANTIC_TOKEN_TYPES: readonly string[] = [
	"namespace",
	"type",
	"class",
	"enum",
	"interface",
	"struct",
	"typeParameter",
	"parameter",
	"variable",
	"property",
	"enumMember",
	"event",
	"function",
	"method",
	"macro",
	"keyword",
	"modifier",
	"comment",
	"string",
	"number",
	"regexp",
	"operator",
	"decorator",
];

/**
 * Its modifiers, in the order Monaco joins them to the type for the theme's
 * rule (`variable.readonly`): those the theme styles first.
 */
export const SEMANTIC_TOKEN_MODIFIERS: readonly string[] = [
	"readonly",
	"defaultLibrary",
	"declaration",
	"definition",
	"static",
	"deprecated",
	"abstract",
	"async",
	"modification",
	"documentation",
];

/**
 * `doc/open`: a buffer the host's servers take, whole. `doc` is the page's
 * id for this open on this port, new at each open (never a buffer number),
 * and every message of either side about the document names it by that id,
 * so one that crosses a `doc/close` is known for it. `version` is the
 * page's own count, which only grows while the buffer is the page's (not
 * Monaco's version id, which a reload of the file starts again).
 */
export interface DocOpen {
	readonly doc: number;
	readonly file: DocFile;
	/** Monaco's language id (`editor.language`). */
	readonly language: string;
	readonly version: number;
	readonly text: string;
	readonly eol: "\n" | "\r\n";
	/**
	 * The servers (by name) whose `enabledBy` setting is `false` for this
	 * document now: the host does not give it to them. Absent: none.
	 */
	readonly withheld?: readonly string[];
}

/**
 * `doc/withheld`: which servers the document is withheld from now, the
 * whole list. The host closes it on a server newly in the list
 * (`didClose`, and asks it nothing more for it) and opens it on one no
 * longer in it.
 */
export interface DocWithheld {
	readonly doc: number;
	readonly withheld: readonly string[];
}

/**
 * One change: `range` replaced by `text`, in the document as the changes
 * before it in the same `doc/change` left it (LSP's incremental
 * `didChange`). Without `range` it is the whole text.
 */
export interface DocTextChange {
	readonly range?: DocRange;
	readonly text: string;
}

/** `doc/change`: the document at `version`, after `changes` in order. */
export interface DocChange {
	readonly doc: number;
	readonly version: number;
	readonly changes: readonly DocTextChange[];
}

/** `doc/save`, `doc/close`: which document. */
export interface DocRef {
	readonly doc: number;
}

/** A server a host runs (or will run) for the page, and how it is now. */
export interface LspServerInfo {
	/** Its name in `[editor.language_servers.<name>]` or its part's manifest. */
	readonly name: string;
	/** The Monaco language ids it takes; `"*"` takes every language. */
	readonly languages: readonly string[];
	/** Where it is declared: `settings` (`[editor.language_servers]`), else its extension's repository. */
	readonly from?: string;
	/**
	 * `idle`: none of its documents is open; `starting`; `running`;
	 * `failed`: it could not start, or died past the restart rule
	 * (`message` says why).
	 */
	readonly state: "idle" | "starting" | "running" | "failed";
	readonly message?: string;
	/** What its part says of it (`languages.setStatus`), while it says it. */
	readonly status?: LspServerStatus;
	/**
	 * The boolean setting that gates its serving per document, by its full
	 * key (`<extension>.<setting>`, the manifest's `enabledBy`): a document
	 * whose effective value is `false` is not given to it.
	 */
	readonly enabledBy?: string;
	/** What a click on its word in the status bar runs (`LspServerConfigWire.statusCommand`). */
	readonly statusCommand?: string;
	/** The page a click on its word opens over the status bar (`LspServerConfigWire.statusPage`). */
	readonly statusPage?: string;
	/**
	 * The notifications its part deliberately does not hear, each with why
	 * (`languages.ignoreNotifications`): no anomaly, listed by `:lsp info`.
	 */
	readonly ignored?: readonly {
		readonly method: string;
		readonly reason: string;
	}[];
}

/**
 * A part's word on its own server (`languages.setStatus`): shown
 * beside the server's name in the Editor's status bar. `serving: false`
 * withholds it: its documents are told it provides nothing, so no feature
 * is asked of it while the status holds (Copilot signed out).
 */
export interface LspServerStatus {
	readonly text: string;
	readonly tone: "info" | "warning" | "error";
	readonly detail?: string;
	readonly serving: boolean;
}

export interface LspServers {
	readonly servers: readonly LspServerInfo[];
	/**
	 * What keeps servers from this host that main would otherwise have
	 * named (`HostConfiguration.problems`): said in `:lsp info` and the
	 * status item, as long as it holds.
	 */
	readonly problems?: readonly string[];
}

/**
 * How one server stands for one document: serving it, or why not. The
 * host decides it where it decides to serve (`LspClient`'s placement), so
 * what `:lsp info` and the status item say is what happened.
 *
 * - `running`, `starting`, `stopping`: its instance for the document's
 *   root, in that state (`reason`, when running, what it has switched off:
 *   `disable`).
 * - `stopped`: by `:lsp stop`, or its Workspace inactive (`host/suspend`).
 * - `failed`: it could not start, or died past the restart rule; or main
 *   could not make it (`unavailable`: a package, a program not trusted).
 * - `installing`: main is installing its package.
 * - `off`: withheld from the document by its `enabledBy` setting, or by its
 *   part (`serving: false`).
 * - `none`: not given the document: no root (`root_required`), the file in
 *   no mount of the container, the same path open in another Workspace.
 */
export interface LspStanding {
	readonly name: string;
	readonly state:
		| "running"
		| "starting"
		| "stopping"
		| "stopped"
		| "failed"
		| "installing"
		| "off"
		| "none";
	/** Why it is not serving the document; what a running one has switched off. */
	readonly reason?: string;
	readonly root?: string;
	readonly pid?: number;
	/** How many documents its instance has. */
	readonly documents?: number;
	readonly restarts?: number;
}

/** `lsp/standing`: every server of the host that takes the document's language, for it; the whole list each time it changes. */
export interface LspDocStanding {
	readonly doc: number;
	readonly servers: readonly LspStanding[];
}

/**
 * `lsp/provides`: what each of the host's servers provides for one document
 * now (after its `initialize`, and again on a registration), the whole list
 * each time.
 */
export interface LspProvides {
	readonly doc: number;
	readonly servers: readonly {
		readonly name: string;
		readonly features: readonly LspFeature[];
		/** Its trigger characters, by feature (LSP's `triggerCharacters`), when it has any. */
		readonly triggers?: LspTriggers;
	}[];
}

/** A server's trigger characters, by feature: `completion`'s, `signatureHelp`'s. */
export type LspTriggers = Readonly<
	Partial<Record<LspTriggeredFeature, readonly string[]>>
>;
export type LspTriggeredFeature = "completion" | "signatureHelp";

/** The core's `Diagnostic`. */
export interface LspDiagnostic {
	readonly range: DocRange;
	readonly severity: "error" | "warning" | "info" | "hint";
	readonly message: string;
	readonly source?: string;
	readonly code?: string;
	readonly tags?: readonly ("unnecessary" | "deprecated")[];
}

/**
 * `lsp/allDiagnostics`: each server's diagnostics of each file it has
 * published them for, as the page names the file.
 */
export interface LspAllDiagnostics {
	readonly files: readonly {
		readonly file: DocFile;
		readonly server: string;
		readonly diagnostics: readonly LspDiagnostic[];
	}[];
}

/** `lsp/diagnostics`: one server's diagnostics of one document, all of them. */
export interface LspDiagnostics {
	readonly doc: number;
	readonly server: string;
	readonly diagnostics: readonly LspDiagnostic[];
}

/**
 * `lsp/request`: one feature of one server, at the document as the page
 * last sent it. `at` is the core's `RequestAt<feature>` and the result its
 * `Answer<feature>` (`editor/core/languageFeatures.ts`), in `DocPos` and
 * `DocRange`. `token` is the page's, for `lsp/cancel`.
 */
export interface LspRequest {
	readonly doc: number;
	readonly server: string;
	readonly feature: LspFeature;
	readonly at: JsonValue;
	readonly token: number;
}

/** `lsp/cancel`: the page let go of `lsp/request` `token` (`$/cancelRequest`). */
export interface LspCancel {
	readonly token: number;
}

// Interfaces merge: these rows join `host/*`'s in the tables above.

/**
 * How long a host waits for main's `host/configuration`: a delivery of a
 * part's extension over ssh included. Until it has it, a host cannot say
 * its servers, so the page's `lsp/servers` waits as long
 * (`LSP_SERVERS_TIMEOUT_MS`).
 */
export const HOST_CONFIGURATION_TIMEOUT_MS = 10 * 60_000;

/**
 * How long the page waits for a host's `lsp/servers`: the host's own wait
 * for its configuration, then a minute for its answer. A host still being
 * readied is waited for, not reported; only one that failed or never
 * answered is.
 */
export const LSP_SERVERS_TIMEOUT_MS = HOST_CONFIGURATION_TIMEOUT_MS + 60_000;

export interface RpcMethods {
	/** The page to a host: the servers it runs for this page, now. */
	"lsp/servers": { readonly params: null; readonly result: LspServers };
	/** The page to a host: a feature asked of one server. */
	"lsp/request": { readonly params: LspRequest; readonly result: JsonValue };
}

export interface RpcNotifications {
	/** The page to a host whose servers take the buffer's language. */
	"doc/open": DocOpen;
	"doc/change": DocChange;
	/** Written (`didSave`). */
	"doc/save": DocRef;
	"doc/close": DocRef;
	/** The servers withheld from the document changed (`enabledBy`). */
	"doc/withheld": DocWithheld;
	"lsp/cancel": LspCancel;
	/** A host to the page: its servers changed (one started, failed, ...). */
	"lsp/serversChanged": LspServers;
	/** A host to the page: how its servers stand for one of its documents. */
	"lsp/standing": LspDocStanding;
	"lsp/provides": LspProvides;
	"lsp/diagnostics": LspDiagnostics;
}

// --- host/configuration and the LSP client's rows ---------------------------

/**
 * A language server as a host runs it: `[editor.language_servers.<name>]`
 * (the `LanguageServerConfig`) or, a `toolchain` part's manifest.
 * `source` says which, so a server is named in its own words.
 */
export interface LspServerConfigWire {
	readonly name: string;
	readonly source:
		| { readonly kind: "settings" }
		| { readonly kind: "part"; readonly extension: string };
	/** The argv; the program is resolved where the host runs. */
	readonly command: readonly string[];
	/** Monaco language ids; `"*"` takes every language. */
	readonly languages: readonly string[];
	/**
	 * The nearest ancestor holding one is the root; none: the Workspace's
	 * folder. A marker with `*`, `?`, `[` or `{` is a glob matched against
	 * each directory's entries (`*.csproj`).
	 */
	readonly rootMarkers: readonly string[];
	/** Started only under a root marker: no Workspace folder to fall back on. */
	readonly rootRequired: boolean;
	/** The features never asked of it: not advertised, nor requested, nor registered. */
	readonly disable: readonly LspClientFeature[];
	/**
	 * Its defaults (a part's `servers[].settings`; `{}` for a settings
	 * server), under `HostConfiguration.workspaceSettings`;
	 * together they answer `workspace/configuration`.
	 */
	readonly settings: { readonly [key: string]: JsonValue };
	/**
	 * Its `initializationOptions`' defaults (a part's
	 * `servers[].initializationOptions`; `{}` for a settings server): the
	 * lowest layer of `initOptionsSection`, or all of them without one.
	 */
	readonly initOptions: { readonly [key: string]: JsonValue };
	/**
	 * The section of the settings tree the server takes
	 * as its `initializationOptions`, over `initOptions`
	 * (`init_options_section`; a part's `initOptionsSection`): `""` the whole
	 * tree, absent none.
	 */
	readonly initOptionsSection?: string;
	/**
	 * Set on top of the host's environment for this server: a `${node}`
	 * command's Node (`NodeProgram.environment`, Electron's
	 * `ELECTRON_RUN_AS_NODE` on this Mac).
	 */
	readonly env?: { readonly [name: string]: string };
	/**
	 * Why this server cannot run here, said by main: a settings server whose
	 * `package` could not be installed or delivered (`main/languageServers/`,
	 * the package, target and what failed). The host never starts it and
	 * shows it `failed` with this.
	 */
	readonly unavailable?: string;
	/**
	 * Main is installing its package (`main/languageServers/`): what and
	 * since when. The host does not start it; main sends the servers again
	 * (`host/servers`) once the install has ended, either way.
	 */
	readonly installing?: string;
	/**
	 * How many words at the start of `command` are DevHub's own, as main
	 * resolved them: a package DevHub installed and delivered (decision
	 * 23: its file, after DevHub's Node or Python and `-I`), or `${node}`,
	 * DevHub's own Node. Each, where it was sent, is judged at the spawn
	 * (`host/program`) only for being in the Workspace's folder; every
	 * word after them, and one a `resolveLaunch` moved, in full.
	 */
	readonly delivered?: number;
	/**
	 * The words of `command` that name a file of the extension DevHub
	 * delivered (`${extension}/…`, a part's), by their text: judged, like
	 * `delivered`'s, only for being in the Workspace's folder, wherever a
	 * `resolveLaunch` put them.
	 */
	readonly extensionWords?: readonly string[];
	/**
	 * A part's server: the boolean setting that gates its serving, by its
	 * full key (`<extension>.<setting>`, from the manifest's `enabledBy`).
	 * The page resolves it for each document (global, the document's
	 * language, the buffer) and withholds the documents where it is
	 * `false` (`doc/open`'s `withheld`, `doc/withheld`); the host serves a
	 * document only to the servers not withheld from it.
	 */
	readonly enabledBy?: string;
	/**
	 * A part's server: the command its word in the Editor's status bar
	 * runs when clicked, as a binding names it (`ext:<owner/repo>:<id>`,
	 * from the manifest's `statusCommand`).
	 */
	readonly statusCommand?: string;
	/**
	 * A part's server: the extension (`owner/repo`) whose page a click on
	 * its word opens in a card over the status bar, from the manifest's
	 * `statusPage`. Never with `statusCommand`.
	 */
	readonly statusPage?: string;
	/**
	 * The words of `command` that named `${root}` (a part's), by index:
	 * each is judged as a program would be, at the start too.
	 */
	readonly rooted?: readonly number[];
}

/**
 * A feature a server's `disable` may name (`[editor.language_servers.*]`):
 * LSP's `textDocument` client capabilities, synchronisation and diagnostics
 * aside. A switched-off one is left out of the capabilities the server is
 * told, and DevHub never asks it of that server; several DevHub asks of no
 * server yet (`inlayHint`, `codeLens`, `documentHighlight`, …), which are
 * off already and stay off when DevHub has them.
 */
export const LSP_CLIENT_FEATURES = [
	"callHierarchy",
	"codeAction",
	"codeLens",
	"colorProvider",
	"completion",
	"declaration",
	"definition",
	"documentHighlight",
	"documentLink",
	"documentSymbol",
	"foldingRange",
	"formatting",
	"hover",
	"implementation",
	"inlayHint",
	"inlineCompletion",
	"inlineValue",
	"linkedEditingRange",
	"moniker",
	"onTypeFormatting",
	"rangeFormatting",
	"references",
	"rename",
	"selectionRange",
	"semanticTokens",
	"signatureHelp",
	"typeDefinition",
	"typeHierarchy",
] as const;

export type LspClientFeature = (typeof LSP_CLIENT_FEATURES)[number];

/**
 * Whether a `root_markers` entry is a glob (`*.csproj`): it holds one of
 * `*?[{`. It is one name, matched against a directory's entries with
 * `extensionHost/lsp/server.ts`'s `globRegex` (LSP's glob syntax).
 */
export function isRootMarkerGlob(marker: string): boolean {
	return /[*?[{]/u.test(marker);
}

export function isLspClientFeature(name: string): name is LspClientFeature {
	return (LSP_CLIENT_FEATURES as readonly string[]).includes(name);
}

/** One of `docker inspect`'s mounts: `main/runtime/pathMap.ts`'s `ContainerMount`. */
export interface PathMountWire {
	readonly type: string;
	readonly source: string;
	readonly destination: string;
}

/**
 * `host/configuration`: what main tells a host it asks at its start. A
 * change of the settings takes effect at the host's next start.
 */
export interface HostConfiguration {
	/** The Workspace's folder, on its machine; `null` for the UI host. */
	readonly folder: string | null;
	/**
	 * The servers this host runs: a toolchain host's (a `machine` part's on
	 * a machine host), and the `ui` parts' on the UI host, which main
	 * sends again as `host/servers` when they change.
	 */
	readonly servers: readonly LspServerConfigWire[];
	/**
	 * The toolchain's bind mounts when it is a container (the host maps
	 * machine paths through them both ways); `null` when it is the machine.
	 */
	readonly mounts: readonly PathMountWire[] | null;
	/**
	 * The settings tree (`SETTINGS_LAYERS` but the extension's defaults),
	 * over each server's own `settings`: a Workspace's host's, its
	 * Workspace's; the UI host's, whose servers serve every Workspace, the
	 * layers up to the person's. Sent again as `host/workspaceSettings` when
	 * it changes.
	 */
	readonly workspaceSettings: { readonly [key: string]: JsonValue };
	/**
	 * What keeps servers from this host that would otherwise be named: the
	 * settings file refused (so its servers are the defaults' or the last
	 * accepted), a part's server not run (its name taken). Sent again with
	 * `host/servers`; shown in `:lsp info` and the status item.
	 */
	readonly problems?: readonly string[];
}

/** One running (or failed) server: one per (name, root). */
export interface LspInstanceInfo {
	readonly name: string;
	/** As the server sees it (a container's path in a container). */
	readonly root: string;
	readonly state: "starting" | "running" | "stopping" | "failed";
	readonly pid?: number;
	/** The program resolved, then its arguments. */
	readonly command: readonly string[];
	/** The files open in it, as the page names them. */
	readonly documents: readonly string[];
	readonly restarts: number;
	readonly message?: string;
}

/** `lsp/info`: every server the host runs, configured and running. */
export interface LspInfo {
	readonly servers: readonly LspServerInfo[];
	readonly instances: readonly LspInstanceInfo[];
}

/** `lsp/restart`, `lsp/stop`: one server by name (every root), or all of them. */
export interface LspServerRef {
	readonly server: string | null;
}

/** What `lsp/restart` and `lsp/stop` did: the names they acted on. */
export interface LspActed {
	readonly servers: readonly string[];
}

/**
 * One line of a server's LSP trace (`docs/editor-extensions.md`, "The LSP
 * trace"): a JSON-RPC message as it crossed the server's pipes, or what
 * happened around it (`system`). Recorded by the host
 * (`extensionHost/lsp/trace.ts`), its secrets already replaced and its
 * large values already cut, so nothing here needs hiding.
 */
export interface LspTraceEntry {
	/** Its place in its server's record: one count per (name, root), from 1. */
	readonly seq: number;
	/** The host's clock, in milliseconds since the epoch. */
	readonly at: number;
	readonly kind:
		| "request"
		| "response"
		| "error"
		| "notification"
		| "malformed"
		| "system";
	/** `out`: DevHub to the server; `in`: the server to DevHub. None for `system`. */
	readonly dir?: "out" | "in";
	/** A response's is its request's. */
	readonly method?: string;
	readonly id?: string | number | null;
	/** One line of what it says: `42 items, incomplete`, `main.go:12:5`. */
	readonly summary: string;
	/** `params`, `result` or `error`, redacted and cut (`cut`). */
	readonly payload?: JsonValue;
	/** The payload's JSON length before it was cut, in characters. */
	readonly size?: number;
	/** Something of the payload was left out: said where, in the payload. */
	readonly cut?: boolean;
	/** The document it is about (`textDocument.uri`, or a response's request's). */
	readonly doc?: string;
	/** A response: its request's `seq`, and how long it took. */
	readonly answers?: number;
	readonly elapsedMs?: number;
	/** `$/cancelRequest`: the `seq` of the request it cancels. */
	readonly cancels?: number;
	/** What is wrong with it: a response to no request in the record, a message that is not JSON-RPC. */
	readonly anomaly?: string;
	/** `system`: where the line came from, and the line. */
	readonly source?: "stderr" | "devhub" | "anomaly";
	readonly text?: string;
	/**
	 * An anomaly said again, word for word: kept once, at its first time,
	 * with how many times it was said in all (`× N`) and when last.
	 */
	readonly repeats?: number;
	readonly lastAt?: number;
}

/**
 * A server's last `initialize`, in short, kept whatever the level (once
 * per start), so a record from before recording began still says what
 * the server is. Redacted as the record is; `initializationOptions` by
 * its keys alone.
 */
export interface LspTraceInit {
	/** When DevHub asked it. */
	readonly at: number;
	/** `clientInfo`: `DevHub 0.1.0`. */
	readonly client: string;
	/** `rootUri` (or `rootPath`), as sent. */
	readonly root: string;
	/** The keys of `initializationOptions`. */
	readonly initOptions: readonly string[];
	/** Its answer: `serverInfo`'s name and version, when it says them. */
	readonly server?: string;
	/** Its capabilities' names (`completion`, `inlineCompletion`), once it answered. */
	readonly capabilities?: readonly string[];
	/** Its error answer, in one line. */
	readonly error?: string;
}

/** The most lines one server's trace keeps: the host's record, and the page's copy of it. */
export const LSP_TRACE_ENTRIES = 20_000;

/** One server's record (`lsp/trace/read`, `lsp/trace/entries`). */
export interface LspTraceStream {
	readonly server: string;
	readonly root: string;
	readonly entries: readonly LspTraceEntry[];
	/** Its last `initialize`, kept whatever the level; none before its first start. */
	readonly init?: LspTraceInit;
}

/**
 * `lsp/trace/level`: whether this page wants the conversations recorded
 * (the view is open, or `editor.lsp_trace`), and the methods it wants
 * whole. A host records while any of its pages does.
 */
export interface LspTraceLevel {
	readonly on: boolean;
	/** Methods whose payloads are kept whole, never cut (still redacted). */
	readonly full: readonly string[];
}

/** `window/showMessage`, to the page. */
export interface LspMessage {
	readonly server: string;
	readonly severity: "error" | "warning" | "info" | "log";
	readonly text: string;
}

/** `$/progress` of work done, to the page: one token's state, `done` at its end. */
export interface LspProgress {
	readonly server: string;
	readonly token: string;
	readonly title: string;
	readonly message?: string;
	readonly percentage?: number;
	readonly done: boolean;
}

/** `window/showMessageRequest`: a question; the answer is an action's index, or `null`. */
export interface LspAsk {
	readonly server: string;
	readonly severity: "error" | "warning" | "info" | "log";
	readonly text: string;
	readonly actions: readonly string[];
}

export interface LspAskAnswer {
	readonly choice: number | null;
}

/** `window/showDocument`: a file to open in the Editor, or a URI for the browser. */
export interface LspShowDocument {
	readonly server: string;
	readonly target:
		| { readonly kind: "file"; readonly file: DocFile }
		| { readonly kind: "external"; readonly uri: string };
	readonly selection?: DocRange;
	readonly takeFocus: boolean;
}

/**
 * `workspace/applyEdit`, to the page's edit applier: `edit` is the
 * core's `WorkspaceEdit`, in `DocRange`s, its versions the page's.
 */
export interface LspApplyEdit {
	readonly server: string;
	readonly label?: string;
	readonly edit: JsonValue;
}

export interface LspApplied {
	readonly applied: boolean;
	readonly failureReason?: string;
}

export interface RpcMethods {
	/** A host to main, at its start: its servers, folder and path mounts. */
	"host/configuration": {
		readonly params: null;
		readonly result: HostConfiguration;
	};
	/**
	 * A host to main, just before it starts a server's process: whether the
	 * program may run (`FolderTrust.programsCovered`, "A program in the
	 * folder"). `argv` is what it would spawn, its first word an absolute
	 * path (found on `PATH` here); `programs` the values of the
	 * `PROGRAM_SETTINGS` keys the server is given. Main judges them as this
	 * host's place names them; `refused` says why not. A host that has no
	 * answer does not start the server.
	 */
	"host/program": {
		readonly params: {
			readonly server: string;
			readonly argv: readonly string[];
			readonly programs: readonly {
				readonly key: string;
				readonly value: string;
			}[];
		};
		readonly result: { readonly refused: string | null };
	};
	/**
	 * The UI host to main: a Workspace's folder on its machine, the
	 * workspace folder its `ui` parts' servers are told of; `null` when it
	 * has none.
	 */
	"host/folder": {
		readonly params: { readonly workspace: string };
		readonly result: { readonly folder: string | null };
	};
	/** The page to a host: `:lsp info`. */
	"lsp/info": { readonly params: null; readonly result: LspInfo };
	/** The page to a host: `:lsp restart [name]`. */
	"lsp/restart": { readonly params: LspServerRef; readonly result: LspActed };
	/** The page to a host: `:lsp stop [name]`. */
	"lsp/stop": { readonly params: LspServerRef; readonly result: LspActed };
	/** The page to a host: every server's LSP trace as it is now. */
	"lsp/trace/read": {
		readonly params: null;
		readonly result: { readonly streams: readonly LspTraceStream[] };
	};
	/**
	 * The page to a host: every file's diagnostics its servers hold for the
	 * page (`:diagnostics`), open in the Editor or not.
	 */
	"lsp/allDiagnostics": {
		readonly params: null;
		readonly result: LspAllDiagnostics;
	};
	/** A host to the page: `window/showMessageRequest`. */
	"lsp/ask": { readonly params: LspAsk; readonly result: LspAskAnswer };
	/** A host to the page: `window/showDocument`; the result is whether it was shown. */
	"lsp/showDocument": {
		readonly params: LspShowDocument;
		readonly result: { readonly success: boolean };
	};
	/** A host to the page: `workspace/applyEdit`. */
	"lsp/applyEdit": {
		readonly params: LspApplyEdit;
		readonly result: LspApplied;
	};
}

export interface RpcNotifications {
	/** The page to a host: an inline completion item was shown or partly accepted. */
	"lsp/inline": LspInlineEvent;
	/** The page to a host: whether it wants the LSP trace recorded (sent first on each end). */
	"lsp/trace/level": LspTraceLevel;
	/** The page to a host: forget every server's trace. */
	"lsp/trace/clear": null;
	/** A host to a page that wants the trace: what was recorded since the last, every 100 ms. */
	"lsp/trace/entries": { readonly streams: readonly LspTraceStream[] };
	/**
	 * Main to the UI host: its servers, the `ui` parts', again,
	 * after an install, a change of the extensions or an approval. The UI
	 * host lives as long as DevHub, so it does not wait for its next start.
	 */
	"host/servers": {
		readonly servers: readonly LspServerConfigWire[];
		readonly problems?: readonly string[];
	};
	/**
	 * Main to a host: which folders are trusted changed. Each running
	 * server's program is asked again (`host/program`); one now refused is
	 * stopped, saying why.
	 */
	"host/recheck": null;
	/**
	 * Main to a host (a Workspace's, or the UI host): its tree changed; each
	 * running server is told (`workspace/didChangeConfiguration`).
	 */
	"host/workspaceSettings": {
		readonly settings: { readonly [key: string]: JsonValue };
		/**
		 * A value taken only because the Workspace's folder was trusted is no
		 * longer taken: every server is started again on the tree, not only
		 * told it (what was started on it may have run it).
		 */
		readonly restart?: true;
	};
	/** A host to the page: `window/showMessage`. */
	"lsp/message": LspMessage;
	/** A host to the page: `$/progress`. */
	"lsp/progress": LspProgress;
}
