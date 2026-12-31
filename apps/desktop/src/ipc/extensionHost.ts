/**
 * The one RPC of the extension hosts (`docs/extensions.md`, "Hosts and the one
 * RPC"): JSON-RPC 2.0 on every port of the mesh, typed here, and shared by the
 * hosts (`src/extensionHost/`), main (`main/extensionHosts/`) and the Editor
 * page.
 *
 * `host/*` methods are the host's own, `doc/*` and `lsp/*` the language
 * servers', `part/*` and `ext/*` an extension's part's, `page/*` its page's.
 *
 * Every message is a JSON value and nothing else, whatever port it takes: a
 * link host's ports are framed as JSON (`frames.ts`), which has no `undefined`,
 * no `Error` and no bytes, so a peer never sends them on any port, and a direct
 * port behaves as a framed one does.
 *
 * Pure, and free of `node:` imports, like `frames.ts`: the host imports it
 * under its purity rule and the page under its own.
 */

import type { ExtensionKey } from "../model/extensionKey.js";
import type { WorkspaceId } from "../model/ids.js";
import type { Eol } from "../model/eol.js";
import type { ContainerMount } from "../main/runtime/dockerJson.js";
import type { HostedServer } from "../model/hostedServer.js";
import type { EventPort } from "./eventPort.js";
import { isRecord } from "../model/record.js";
import { failureText } from "../model/failure.js";
import type {
	ServerDeclared,
	LspStanding,
	ServerStanding,
} from "../model/languageServerStanding.js";
import type {
	FileDiagnostics,
	FeatureAnswer,
	Diagnostic,
	Feature,
	RequestAt,
	RequestFeature,
	TriggeredFeature,
	WorkspaceEdit,
} from "../model/languageRequests.js";
import type { FileRef } from "../model/workspaceFile.js";
import type {
	PartRole,
	PermissionError,
	Range,
	ServerStatus,
} from "../../../../packages/extension-api/devhub.js";
import { valueShown, type JsonValue } from "../model/jsonValue.js";
import type {
	BrokerMethods,
	BrokerNotifications,
	HostPlaceWire,
} from "./extensionBroker.js";
import type {
	ProgramSetting,
	SettingsTree,
} from "../model/workspaceSettings.js";

/** A host's roles in one word (`machine+toolchain`): what it is called, and its key among a Workspace's. */
export function rolesText(roles: readonly string[]): string {
	return roles.join("+");
}

/** Both (`--machine --toolchain`) for a Workspace with no container. */
export function roleFlag(role: PartRole): `--${PartRole}` {
	return `--${role}`;
}

/** `extension` is its name, or its repository where that is all that is known. */
export function partOf(role: PartRole, extension: string): string {
	return `the ${role} part of ${extension}`;
}

/** In the Task Manager and in a sentence. */
export const UI_HOST_LABEL = "拡張機能ホスト（UI）";

/** Who is at the other end of a port. */
export type HostPeer =
	/** Main: the host's supervisor, on its control port. */
	| { readonly kind: "main" }
	/** A Workspace's Editor page. */
	| { readonly kind: "page"; readonly workspaceId: WorkspaceId }
	/** A Workspace's page host, for the extensions' pages in its panes. */
	| { readonly kind: "pageHost"; readonly workspaceId: WorkspaceId }
	/** The UI host, DevHub's one, with the broker. */
	| { readonly kind: "ui" }
	/** A `ui` part's Worker in the UI part runner: its port is its identity. */
	| { readonly kind: "uiPart"; readonly repository: ExtensionKey }
	/** A Workspace's machine or toolchain host, or both in one. */
	| {
			readonly kind: "host";
			readonly workspaceId: WorkspaceId;
			readonly roles: readonly PartRole[];
	  };

export function describePeer(
	/** A host as one of its Workspace's pages has it has no id in it. */
	peer: HostPeer | ExtensionHostEndWire["peer"],
): string {
	switch (peer.kind) {
		case "main":
			return "main";
		case "page":
			return `the Editor page of ${peer.workspaceId}`;
		case "pageHost":
			return `the pages of ${peer.workspaceId}`;
		case "ui":
			return "the UI host";
		case "uiPart":
			return partOf("ui", peer.repository);
		case "host":
			return `the ${rolesText(peer.roles)} host of ${"workspaceId" in peer ? peer.workspaceId : "このワークスペース"}`;
	}
}

/**
 * A machine or toolchain host's ports, by the number it knows each by on
 * its framed stdin and stdout (`StreamRequest.link`). They are fixed when the
 * host starts: a link has the ports it was opened with, so a peer that is
 * made again (a UI host restarted) means the host is started again too.
 */
export const HOST_LINK_PORTS = {
	/** Main's control port. */
	main: 0,
	page: 1,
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
	readonly place?: HostPlaceWire;
}

// --- JSON-RPC 2.0 ------------------------------------------------------------

export interface RpcNotification {
	readonly jsonrpc: "2.0";
	readonly method: string;
	readonly params: JsonValue;
}

export interface RpcRequest extends RpcNotification {
	readonly id: number;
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

export type PermissionRefusal = Pick<
	PermissionError,
	"capability" | "hostsLine"
>;

/** JSON-RPC 2.0's own error codes, and DevHub's (from -32000). */
export const RPC_ERRORS = {
	parse: -32700,
	invalidRequest: -32600,
	methodNotFound: -32601,
	invalidParams: -32602,
	internal: -32603,
	closed: -32000,
	timedOut: -32001,
	/** The broker refused a capability; `data` is a `PermissionRefusal`. */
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

export function invalidParams(message: string): RpcError {
	return new RpcError({ code: RPC_ERRORS.invalidParams, message });
}

export function refused(message: string): RpcError {
	return new RpcError({ code: RPC_ERRORS.refused, message });
}

/** The words of a peer's refusal are for the person as they are. */
export function isRefused(failure: unknown): failure is RpcError {
	return failure instanceof RpcError && failure.code === RPC_ERRORS.refused;
}

// --- The methods ------------------------------------------------------------

export interface HostIdentity {
	readonly roles: readonly PartRole[];
	readonly pid: number;
	/** `process.version` of the Node it runs on. */
	readonly node: string;
	/**
	 * The sha256 (hex) of the `host.js` it runs: its build, all of what it speaks.
	 * Empty for a page answering `host/ping`.
	 */
	readonly digest: string;
	/** `[key: string]` so it is a `JsonValue`. */
	readonly [key: string]: JsonValue;
}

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

export interface RpcMethods extends BrokerMethods {
	/** Who answers: any host, on any port. */
	"host/ping": { readonly params: null; readonly result: HostIdentity };
	/** Which pairs of the mesh carry a message now. */
	"host/status": { readonly params: null; readonly result: HostStatus };
}

export interface RpcNotifications extends BrokerNotifications {
	/** A host to main, first, on its control port. */
	"host/hello": HostIdentity;
	/** A host to main. */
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
	readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export const PAGE_REQUEST_TIMEOUT_MS = 60_000;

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
			readonly method: string;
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

	/** A handler that throws answers with its message. */
	handle(
		method: "lsp/request",
		handler: <F extends RequestFeature>(
			params: LspRequest<F>,
		) => Promise<FeatureAnswer<F>>,
	): void;
	handle<M extends Exclude<keyof RpcMethods, "lsp/request">>(
		method: M,
		handler: (
			params: RpcMethods[M]["params"],
		) => RpcMethods[M]["result"] | Promise<RpcMethods[M]["result"]>,
	): void;
	handle<M extends keyof RpcMethods>(
		method: M,
		handler: (
			params: RpcMethods[M]["params"],
		) => RpcMethods[M]["result"] | Promise<RpcMethods[M]["result"]>,
	): void {
		this.#handlers.set(method, handler as unknown as Handler);
	}

	on<M extends keyof RpcNotifications>(
		method: M,
		listener: (params: RpcNotifications[M]) => void,
	): void {
		this.#notifications.set(
			method,
			listener as unknown as (params: JsonValue) => void,
		);
	}

	/** At once if it is over. */
	onClose(listener: () => void): void {
		if (this.#closed) listener();
		else this.#closeListeners.push(listener);
	}

	request<F extends RequestFeature>(
		method: "lsp/request",
		params: LspRequest<F>,
		timeoutMs?: number,
	): Promise<FeatureAnswer<F>>;
	request<M extends Exclude<keyof RpcMethods, "lsp/request">>(
		method: M,
		params: RpcMethods[M]["params"],
		timeoutMs?: number,
	): Promise<RpcMethods[M]["result"]>;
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
				method,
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
			call.reject(this.#closedError(call.method));
		}
		for (const listener of this.#closeListeners.splice(0)) listener();
	}

	#received(message: unknown): void {
		if (this.#closed) return;
		if (!isRecord(message) || message["jsonrpc"] !== "2.0") {
			this.#options.anomaly(
				`${this.#options.name} sent a message that is not JSON-RPC 2.0: ${valueShown(message)}`,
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
				this.#refuse(null, `a request's id is a number, not ${valueShown(id)}`);
			}
			return;
		}
		if (typeof id !== "number") {
			this.#options.anomaly(
				`${this.#options.name} sent a response to no call: ${valueShown(message)}`,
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
		if (isRecord(error)) {
			call.reject(
				new RpcError({
					code:
						typeof error["code"] === "number"
							? error["code"]
							: RPC_ERRORS.internal,
					message:
						typeof error["message"] === "string"
							? error["message"]
							: valueShown(error),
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
								message: failureText(failure),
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

// --- The Editor page's ends -------------------------------------------------------

/** The window message an `ExtensionHostEndWire` comes by, its port the one transferred. */
export const EXTENSION_HOST_PORT_MESSAGE = "devhub:extension-host-port";

/**
 * Which end it is. `generation` grows with each end main hands the page, so
 * an end that arrives after a newer one for the same peer is dropped. An end
 * replaces the page's earlier end for the same peer (`ui`, or the same
 * `roles`); the earlier port is closed by then, or is about to be.
 */
export interface ExtensionHostEndWire {
	readonly generation: number;
	/** A host's is one of the page's own Workspace: its id is not said. */
	readonly peer:
		| Extract<HostPeer, { readonly kind: "ui" }>
		| Omit<Extract<HostPeer, { readonly kind: "host" }>, "workspaceId">;
}

/** Whichever generation it is of. */
export const endKey = (peer: ExtensionHostEndWire["peer"]): string =>
	peer.kind === "ui" ? peer.kind : rolesText(peer.roles);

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
 * - `down`: it died more often than the restart rule allows
 *   (`EXTENSION_RESTARTS`), or, for the UI host, could not be launched; `message` says
 *   why, with its last stderr. It stays down until the page starts again;
 *   the UI host, until a page of an extension is tried again.
 */
export interface ExtensionHostStateWire {
	readonly roles: readonly PartRole[];
	readonly state: "starting" | "running" | "disconnected" | "down";
	readonly message?: string;
}

// --- doc/* and lsp/*: the Editor page and the language servers ------------

/**
 * What happened to a server's inline completion item on the page, as its
 * extension's parts hear it: a notification with these methods on
 * `languages.onNotification(server, method)`, its params `{ item }` (the item
 * as the server sent it) and, partly accepted, `acceptedLength` (the characters
 * accepted so far, from the start of its `insertText`).
 */
export const LSP_INLINE_EVENTS = {
	shown: "devhub/inlineCompletion/didShow",
	partiallyAccepted: "devhub/inlineCompletion/didPartiallyAccept",
} as const;

/** `lsp/inline`: the page to a host, about an item of `server`'s for document `doc`. */
export interface LspInlineEvent extends DocServer {
	readonly kind: keyof typeof LSP_INLINE_EVENTS;
	readonly item: JsonValue;
	readonly acceptedLength?: number;
}

/**
 * `doc/open`: a buffer the host's servers take, whole. `doc` is the page's id
 * for this open on this port, new at each open, and `version` the page's own
 * count (`docs/extensions.md`).
 */
export interface DocOpen {
	readonly doc: number;
	readonly file: FileRef;
	/** Monaco's language id (`editor.language`). */
	readonly language: string;
	readonly version: number;
	readonly text: string;
	readonly eol: Eol;
	/**
	 * The servers (by name) whose `enabledBy` setting is `false` for this
	 * document now: the host does not give it to them. Absent: none.
	 */
	readonly withheld?: readonly string[];
}

/**
 * `doc/withheld`: which servers the document is withheld from now, the whole
 * list.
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
	readonly range?: Range;
	readonly text: string;
}

/** `doc/change`: the document at `version`, after `changes` in order. */
export interface DocChange {
	readonly doc: number;
	readonly version: number;
	readonly changes: readonly DocTextChange[];
}

export interface DocRef {
	readonly doc: number;
}

interface DocServer extends DocRef {
	readonly server: string;
}

export interface LspServerInfo
	extends ServerDeclared,
		Pick<
			HostedServer,
			"name" | "languages" | "enabledBy" | "statusCommand" | "statusPage"
		> {
	/**
	 * `idle`: none of its documents is open; the others as `ServerStanding`
	 * says (`message`: why it `failed`).
	 */
	readonly state:
		| "idle"
		| Extract<ServerStanding, "starting" | "running" | "failed">;
	readonly message?: string;
	/** Absent while its part says none. */
	readonly status?: LspServerStatus;
}

/**
 * A part's word on its own server (`languages.setStatus`): shown
 * beside the server's name in the Editor's status bar. `serving: false`
 * withholds it: its documents are told it provides nothing, so no feature
 * is asked of it while the status holds (Copilot signed out).
 */
export type LspServerStatus = ServerStatus &
	Required<Pick<ServerStatus, "tone" | "serving">>;

export interface LspServers {
	readonly servers: readonly LspServerInfo[];
	/**
	 * `HostConfiguration.problems`, and the folders the host cannot follow for its
	 * servers.
	 */
	readonly problems?: readonly string[];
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
		readonly features: readonly Feature[];
		readonly triggers?: LspTriggers;
	}[];
}

export type LspTriggers = Readonly<
	Partial<Record<TriggeredFeature, readonly string[]>>
>;
/**
 * `lsp/allDiagnostics`: each server's diagnostics of each file it has
 * published them for, as the page names the file.
 */
export interface LspAllDiagnostics {
	readonly files: readonly (FileDiagnostics & { readonly server: string })[];
}

/** `lsp/diagnostics`: one server's diagnostics of one document, all of them. */
export interface LspDiagnostics extends DocServer {
	readonly diagnostics: readonly Diagnostic[];
}

/**
 * `lsp/request`: at the document as the page last sent it. `token` is the
 * page's, for `lsp/cancel`.
 */
export interface LspRequest<F extends RequestFeature = RequestFeature>
	extends DocServer {
	readonly feature: F;
	readonly at: RequestAt<F>;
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
 * A host still being readied is waited for, not reported; only one that failed
 * or never answered is.
 */
export const LSP_SERVERS_TIMEOUT_MS =
	HOST_CONFIGURATION_TIMEOUT_MS + PAGE_REQUEST_TIMEOUT_MS;

export interface RpcMethods {
	/** The page to a host. */
	"lsp/servers": { readonly params: null; readonly result: LspServers };
	/** The page to a host. */
	"lsp/request": {
		readonly params: LspRequest;
		readonly result: FeatureAnswer<RequestFeature>;
	};
}

export interface RpcNotifications {
	/** The page to a host whose servers take the buffer's language. */
	"doc/open": DocOpen;
	"doc/change": DocChange;
	/** Written (`didSave`). */
	"doc/save": DocRef;
	"doc/close": DocRef;
	"doc/withheld": DocWithheld;
	"lsp/cancel": LspCancel;
	/** A host to the page: its servers changed (one started, failed, ...). */
	"lsp/serversChanged": LspServers;
	"lsp/standing": LspDocStanding;
	"lsp/provides": LspProvides;
	"lsp/diagnostics": LspDiagnostics;
}

// --- host/configuration and the LSP client's rows ---------------------------

/** A server as it is run: one for each folder it serves (its root). */
export interface ServerOfRoot {
	readonly server: string;
	/** Another folder than the Workspace's needs that one's trust. */
	readonly root: string;
}

export interface ProgramAsked extends ServerOfRoot {
	readonly argv: readonly string[];
	readonly programs: readonly ProgramSetting[];
}

export type ServersGiven = Pick<HostConfiguration, "servers" | "problems">;

/**
 * What main tells a host that asks, at its start. What of it changes later is
 * sent again (`host/servers`, `host/workspaceSettings`).
 */
export interface HostConfiguration {
	/** The Workspace's folder, on its machine; `null` for the UI host. */
	readonly folder: string | null;
	/**
	 * A toolchain host's (a `machine` part's on a machine host), and the `ui`
	 * parts' on the UI host.
	 */
	readonly servers: readonly HostedServer[];
	/**
	 * The toolchain's bind mounts when it is a container (the host maps
	 * machine paths through them both ways); `null` when it is the machine.
	 */
	readonly mounts: readonly ContainerMount[] | null;
	/**
	 * The settings tree (`SETTINGS_LAYERS` but the extension's defaults), over
	 * each server's own `settings`: a Workspace's host's, its Workspace's; the UI
	 * host's, whose servers serve every Workspace, the layers up to the person's.
	 */
	readonly workspaceSettings: SettingsTree;
	/**
	 * What keeps servers from this host that would otherwise be named: the
	 * settings file refused (so its servers are the defaults' or the last
	 * accepted), a part's server not run (its name taken).
	 */
	readonly problems?: readonly string[];
}

/** One per (name, root). */
export interface LspInstanceInfo {
	readonly name: string;
	/** As the server sees it (a container's path in a container). */
	readonly root: string;
	readonly state: Extract<
		ServerStanding,
		"starting" | "running" | "stopping" | "failed" | "untrusted"
	>;
	readonly pid?: number;
	/** The program resolved, then its arguments. */
	readonly command: readonly string[];
	/** The files open in it, as the page names them. */
	readonly documents: readonly string[];
	readonly restarts: number;
	readonly message?: string;
}

/**
 * Why a server's program may not run (`host/program`), in the person's words:
 *
 * - `untrusted`: it is for a folder that is not trusted. Nothing is wrong with
 *   the server. `folder` is that folder as main names it, `null` the
 *   Workspace's own.
 * - `refused`: anything else (a program in another's repository, say).
 */
export type ProgramRefused =
	| {
			readonly kind: "untrusted";
			readonly reason: string;
			readonly folder: string | null;
	  }
	| { readonly kind: "refused"; readonly reason: string };

export interface LspServerFailure {
	readonly server: string;
	/** Whole: with the paths looked in and the program's own last words. */
	readonly message: string;
	/** In a few words, as a notice draws it: no path, no words of the program's. */
	readonly reason: string;
}

export interface LspInfo {
	readonly servers: readonly LspServerInfo[];
	readonly instances: readonly LspInstanceInfo[];
}

/** `lsp/restart`, `lsp/stop`: one server by name (every root), or all of them. */
export interface LspServerRef {
	readonly server: string | null;
}

export interface LspActed {
	readonly servers: readonly string[];
}

/** Written to the server (`out`), or read from it (`in`). */
export type LspDirection = "out" | "in";

/** Who a line that is no message is from: the server's stderr, DevHub, or DevHub on what should not be. */
export type LspTraceSource = "stderr" | "devhub" | "anomaly";

/**
 * One line of a server's LSP trace (`docs/language-servers.md`, "The LSP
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
	/** None for `system`. */
	readonly dir?: LspDirection;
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
	readonly source?: LspTraceSource;
	readonly text?: string;
	/** `system`: the server's process started here, so nothing asked before is answered. */
	readonly started?: true;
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
	readonly at: number;
	/** `clientInfo`: `DevHub 0.1.0`. */
	readonly client: string;
	/** `rootUri` (or `rootPath`), as sent. */
	readonly root: string;
	readonly initOptions: readonly string[];
	/** Its answer's `serverInfo`: name and version, when it says them. */
	readonly server?: string;
	/** Its capabilities' names (`completion`, `inlineCompletion`), once it answered. */
	readonly capabilities?: readonly string[];
	readonly error?: string;
}

/** The most lines one server's trace keeps: the host's record, and the page's copy of it. */
export const LSP_TRACE_ENTRIES = 20_000;

export interface HostTrace extends TraceStreams {
	readonly host: string;
}

export interface TraceStreams {
	readonly streams: readonly LspTraceStream[];
}

export interface LspTraceStream extends ServerOfRoot {
	readonly entries: readonly LspTraceEntry[];
	readonly init?: LspTraceInit;
}

/**
 * `lsp/trace/level`: whether this page wants the conversations recorded
 * (the view is open, or `editor.lsp_trace`), and the methods it wants
 * whole. A host records while any of its pages does.
 */
export interface LspTraceLevel {
	readonly on: boolean;
	/** Methods whose payloads are kept whole, still redacted. */
	readonly full: readonly string[];
}

/** How grave a server says its message is (`MessageType`). */
export type LspMessageSeverity = "error" | "warning" | "info" | "log";

export interface LspMessage {
	readonly server: string;
	readonly severity: LspMessageSeverity;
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
export interface LspAsk extends LspMessage {
	readonly actions: readonly string[];
}

export interface LspAskAnswer {
	readonly choice: number | null;
}

/** `window/showDocument`: a file to open in the Editor, or a URI for the browser. */
export interface LspShowDocument {
	readonly server: string;
	readonly target:
		| { readonly kind: "file"; readonly file: FileRef }
		| { readonly kind: "external"; readonly uri: string };
	readonly selection?: Range;
	readonly takeFocus: boolean;
}

/**
 * `workspace/applyEdit`, to the page's edit applier: `edit`'s versions are
 * the page's.
 */
export interface LspApplyEdit {
	readonly server: string;
	readonly label?: string;
	readonly edit: WorkspaceEdit;
}

export interface LspApplied {
	readonly applied: boolean;
	readonly failureReason?: string;
}

export interface RpcMethods {
	/** A host to main, at its start. */
	"host/configuration": {
		readonly params: null;
		readonly result: HostConfiguration;
	};
	/**
	 * A host to main, just before it starts a server's process: whether the
	 * program may run (`FolderTrust.programsCovered`, "A program in the folder").
	 * `argv` is what it would spawn, its first word an absolute path (found on
	 * `PATH` here); `programs` the values of the `PROGRAM_SETTINGS` keys the
	 * server is given. Main judges them as this host's place names them. A host
	 * that has no answer does not start the server.
	 */
	"host/program": {
		readonly params: ProgramAsked;
		readonly result: { readonly refused: ProgramRefused | null };
	};
	/**
	 * The UI host to main: a Workspace's folder on its machine, the
	 * workspace folder its `ui` parts' servers are told of; `null` when it
	 * has none.
	 */
	"host/folder": {
		readonly params: { readonly workspaceId: WorkspaceId };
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
		readonly result: TraceStreams;
	};
	/** The page to a host: `:diagnostics`, of files not open in the Editor too. */
	"lsp/allDiagnostics": {
		readonly params: null;
		readonly result: LspAllDiagnostics;
	};
	/** A host to the page. */
	"lsp/ask": { readonly params: LspAsk; readonly result: LspAskAnswer };
	/** A host to the page; the result is whether it was shown. */
	"lsp/showDocument": {
		readonly params: LspShowDocument;
		readonly result: { readonly success: boolean };
	};
	/** A host to the page. */
	"lsp/applyEdit": {
		readonly params: LspApplyEdit;
		readonly result: LspApplied;
	};
}

export interface RpcNotifications {
	"lsp/inline": LspInlineEvent;
	/** The page to a host, first on each end. */
	"lsp/trace/level": LspTraceLevel;
	/** The page to a host: forget every server's trace. */
	"lsp/trace/clear": null;
	/** A host to a page that wants the trace: what was recorded since the last, every `TRACE_FLUSH_MS`. */
	"lsp/trace/entries": TraceStreams;
	/**
	 * Main to a host (a Workspace's, or the UI host): its servers again,
	 * after an install, or a change of the extensions, the settings or an
	 * approval. The host takes them as they are now, without a restart.
	 */
	"host/servers": ServersGiven;
	/**
	 * A Workspace's host to main: every server of its that does not run, with
	 * why, each time that changes: its program is not there, or it ended until
	 * the restart limit. One stays until it runs or is let go. What main
	 * itself decided (a server sent `unavailable`, a program it refused) is
	 * not here: main has it.
	 */
	"host/serverFailures": { readonly failures: readonly LspServerFailure[] };
	/**
	 * A Workspace's host to main: a document of these servers, each sent
	 * `unavailable`, was opened, or would be given to these, each sent
	 * `untrusted`. A package of theirs that failed is tried again
	 * (`LanguageServerPackages.lookAgain`); one that waits for the folder's
	 * trust is said (`WorkspaceSettings.untrusted`).
	 */
	"host/serversWanted": { readonly servers: readonly string[] };
	/**
	 * Main to a host: which folders are trusted changed. Each running server's
	 * program is asked again (`host/program`).
	 */
	"host/recheck": null;
	/**
	 * Main to a host (a Workspace's, or the UI host): its tree changed; each
	 * running server is told (`workspace/didChangeConfiguration`).
	 */
	"host/workspaceSettings": {
		readonly settings: SettingsTree;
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

export function isOpen(peer: RpcPeer | undefined): peer is RpcPeer {
	return peer !== undefined && !peer.closed;
}
