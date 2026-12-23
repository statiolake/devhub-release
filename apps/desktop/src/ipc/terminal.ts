/**
 * The versioned terminal wire contract: attach, detach and their refusals.
 *
 * What a control client and its page say to each other once it is attached is
 * `terminalControl.ts`'s, over the page's port to the pty host.
 *
 * The contract carries only the semantic surface key and the opaque attachment
 * handle. Workspace paths, shells, and client processes are main-process
 * values and stop there.
 *
 * Nothing here may import Electron, Node, or the DOM: the file is compiled into
 * the main process, the preload, and the page alike.
 */

import { type Bridge, call, family, nothing, push } from "./calls.js";
import {
	between,
	count,
	exactly,
	named,
	oneOf,
	such,
	type Take,
	takes,
	text,
} from "./takes.js";
import type { ViewRequest } from "./terminalControl.js";
import { truncateDetail } from "../model/failure.js";
import { Refusal } from "../model/refusal.js";
import { isCanonicalUuid } from "../model/ids.js";
import { isPageId, type PageId } from "../model/pageId.js";

export const TERMINAL_PROTOCOL_VERSION = 1 as const;
const MAX_SURFACE_KEY_BYTES = 256;
/** The most columns, and rows, a terminal has: at its attach and after it. */
export const MAX_CELLS = 500;
const MAX_PIXEL = 10_000;
/** Generations travel as a Number: the exact safe-integer ceiling. */
export const MAX_TARGET_GENERATION = 9_007_199_254_740_991;

export type TerminalErrorCode =
	| "invalid_request"
	| "invalid_surface"
	| "surface_unavailable"
	| "stale_target"
	| "wrong_attachment"
	| "attachment_limit"
	| "session_unavailable"
	| "pty_unavailable"
	| "invalid_resize"
	| "channel_closed"
	| "runtime_unavailable"
	| "runtime_timed_out"
	| "runtime_incompatible"
	| "workspace_closing"
	| "workspace_root_missing"
	| "workspace_root_inaccessible"
	| "host_restarted"
	| "internal";

export interface TerminalError {
	readonly code: TerminalErrorCode;
	readonly summary: string;
}

export type ExitReason = "eof" | "detached" | "childExited";

const ERROR_SUMMARIES: Readonly<Record<TerminalErrorCode, string>> = {
	invalid_request: "ターミナルへのリクエストが不正です。",
	invalid_surface: "選択したターミナルの画面が不正です。",
	surface_unavailable: "選択したターミナルの画面を使用できません。",
	stale_target: "ターミナルの対象が古くなっています。",
	wrong_attachment: "このビューはターミナルの接続を所有していません。",
	attachment_limit: "このターミナルの画面はすでに接続されています。",
	session_unavailable: "ターミナルのセッションを使用できません。",
	pty_unavailable: "ターミナルのクライアントを接続できませんでした。",
	invalid_resize: "ターミナルのサイズが不正です。",
	channel_closed: "ターミナルのビューが切断されています。",
	runtime_unavailable: "ターミナルのランタイムを使用できません。",
	runtime_timed_out: "ターミナルのランタイムが時間内に応答しませんでした。",
	runtime_incompatible: "このバージョンの tmux には対応していません。",
	workspace_closing: "このワークスペースは閉じる処理中です。",
	workspace_root_missing: "ワークスペースのフォルダがもう存在しません。",
	workspace_root_inaccessible: "ワークスペースのフォルダを読み取れません。",
	host_restarted: "ターミナルのホストが再起動しました。再接続しています。",
	internal: "ターミナルのランタイムがリクエストを完了できませんでした。",
};

/**
 * The one failure type the terminal raises.
 *
 * It is an `Error` so a rejected request keeps a stack on the way to the root
 * handler, and it carries the wire code so the page can render exactly what the
 * main process decided instead of re-deriving a reason from a message.
 */
export interface TerminalFailureOptions extends ErrorOptions {
	/**
	 * A sentence that replaces the code's stock summary on the wire.
	 *
	 * Only for a failure whose stock words leave out the whole diagnostic — a
	 * runtime that is unavailable because a *named* executable was not found in
	 * *named* directories. It is composed from DevHub's own configuration, never
	 * from provider output; see `PortFailure`.
	 */
	readonly summary?: string;
}

export class TerminalFailure extends Refusal {
	readonly code: TerminalErrorCode;
	readonly summary: string;

	constructor(code: TerminalErrorCode, options?: TerminalFailureOptions) {
		// The wire carries only the code and its summary. The cause stays on
		// this side, where the log and the root handler can still read why.
		const summary = truncateDetail(options?.summary ?? ERROR_SUMMARIES[code]);
		super(summary, undefined, { cause: options?.cause });
		this.name = "TerminalFailure";
		this.code = code;
		this.summary = summary;
	}

	/** The wire projection: the code and the summary, nothing else. */
	toWire(): TerminalError {
		return { code: this.code, summary: this.summary };
	}
}

export interface TerminalSize {
	readonly cols: number;
	readonly rows: number;
	readonly pixelWidth: number;
	readonly pixelHeight: number;
}

export interface TerminalAttachRequest extends TerminalSize {
	readonly schemaVersion: 1;
	readonly surfaceKey: string;
	/**
	 * Must be zero on attach. Main allocates the opaque attachment generation
	 * after resolving the active semantic surface.
	 */
	readonly targetGeneration: 0;
}

export interface TerminalAttachReceipt {
	readonly schemaVersion: 1;
	readonly attachmentId: string;
	readonly surfaceKey: string;
	readonly targetGeneration: number;
}

export type TerminalReceipt = TerminalAttachReceipt;

export interface TerminalDetachRequest {
	readonly schemaVersion: 1;
	readonly surfaceKey: string;
	readonly attachmentId: string;
	readonly targetGeneration: number;
}

/**
 * What main answers an attach with: the result, and for a client the pty host
 * runs, the generation of the host whose port carries it. The preload makes a
 * `TerminalResult` of it for the page.
 */
export interface TerminalAttachReply {
	readonly result: TerminalResult<TerminalAttachReceipt>;
	readonly hosted?: number;
}

/**
 * What a terminal request replies.
 *
 * The wire code is the whole point of the contract's error type, and an
 * exception thrown across `invoke` arrives as a message with no structure. So a
 * refusal travels as a value and is turned back into a thrown failure in
 * exactly one place — the preload — which is the page's root for it.
 */
export type TerminalResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly error: TerminalError };

/**
 * An Agent's surface.
 *
 * An Agent's terminal is a PTY as a pane is, so it is a key this channel
 * answers about rather than a channel of its own. It is listed here because
 * the grammar is checked at the wire (`terminalSurface`), before anything
 * resolves it: a key it does not know is refused, so a new kind of surface has
 * to be admitted here on purpose and cannot arrive by accident.
 */
export const AGENT_SURFACE_PREFIX = "agent:";

/**
 * A terminal page's surface (`model/layoutTree.ts`): a pane of a
 * Workspace's layout, by the Workspace and the pane's id (its PTY's).
 */
export const PAGE_SURFACE_PREFIX = "page:";

/** The surface key for a Workspace's pane. */
export function pageSurfaceKey(workspaceId: string, id: string): string {
	return `${PAGE_SURFACE_PREFIX}${workspaceId}:${id}`;
}

/** The Workspace and pane a page's surface key names; undefined for another key. */
export function pageOfSurface(
	surfaceKey: string,
): { readonly workspaceId: string; readonly id: PageId } | undefined {
	if (!surfaceKey.startsWith(PAGE_SURFACE_PREFIX)) return undefined;
	const [workspaceId, id, ...rest] = surfaceKey
		.slice(PAGE_SURFACE_PREFIX.length)
		.split(":");
	if (
		workspaceId === undefined ||
		id === undefined ||
		rest.length > 0 ||
		!isCanonicalUuid(workspaceId) ||
		!isPageId(id)
	)
		return undefined;
	return { workspaceId, id };
}

/**
 * Where a link clicked in a terminal came from (`LinkTarget`): an Agent's
 * terminal is the Agent's, a Workspace's pane the Workspace's.
 */
export function linkTargetOfSurface(
	surfaceKey: string,
): { readonly workspaceId: string } | { readonly agentId: string } | undefined {
	if (surfaceKey.startsWith(AGENT_SURFACE_PREFIX))
		return { agentId: surfaceKey.slice(AGENT_SURFACE_PREFIX.length) };
	const page = pageOfSurface(surfaceKey);
	return page === undefined ? undefined : { workspaceId: page.workspaceId };
}

/** The surface key for an Agent, from its Agent id. */
export function agentSurfaceKey(agentId: string): string {
	return `${AGENT_SURFACE_PREFIX}${agentId}`;
}

// --- What a page may say of a terminal --------------------------------------

/** A surface's key, of the kinds above. */
export const terminalSurface = such(
	text,
	(key) =>
		new TextEncoder().encode(key).byteLength <= MAX_SURFACE_KEY_BYTES &&
		(pageOfSurface(key) !== undefined ||
			(key.startsWith(AGENT_SURFACE_PREFIX) &&
				isCanonicalUuid(key.slice(AGENT_SURFACE_PREFIX.length)))),
	"a terminal's surface",
);

const cells = between(1, MAX_CELLS);
/** How large a terminal is: as it is attached, and as it is made after. */
export const terminalCells = { cols: cells, rows: cells };
const pixels = between(0, MAX_PIXEL);

const schemaVersion = oneOf(TERMINAL_PROTOCOL_VERSION);

const attachRequest: Take<TerminalAttachRequest> = exactly({
	schemaVersion,
	surfaceKey: terminalSurface,
	targetGeneration: oneOf(0),
	...terminalCells,
	pixelWidth: pixels,
	pixelHeight: pixels,
});

/** Whose client it is: what every request but an attach names. */
export const attachmentIdentity = {
	surfaceKey: terminalSurface,
	attachmentId: such(
		text,
		(id) => /^[0-9a-f]{32}$/u.test(id),
		"an attachment's id",
	),
	targetGeneration: count,
};

const detachRequest: Take<TerminalDetachRequest> = exactly({
	schemaVersion,
	...attachmentIdentity,
});

/**
 * What a terminal's page says to main: attach, detach, and what the page is
 * told of the pty host. The page has it as `DevhubTerminalApi`, which its
 * preload (`preload/terminal.ts`) makes of this and of the port.
 */
export const TERMINAL_CALLS = family(
	"terminal",
	{
		/**
		 * The page that asks holds the client. That it cannot be attached is an
		 * answer (`TerminalResult`), never a rejection.
		 */
		attach: call<
			(channelId: string, request: TerminalAttachRequest) => TerminalAttachReply
		>({
			heard: takes(["channelId", named], ["request", attachRequest]),
		}),
		/** As `attach`: the client is the page's own, and a refusal is an answer. */
		detach: call<
			(
				channelId: string,
				request: TerminalDetachRequest,
			) => TerminalResult<void>
		>({
			heard: takes(["channelId", named], ["request", detachRequest]),
		}),
		/**
		 * "Restart Terminals": the pty host is started afresh and every page is
		 * told (`onRevived`); the tmux sessions are untouched.
		 */
		restart: call<() => void>({ heard: nothing }),
		/** The pty host of a generation ended; its clients are gone. */
		onRestarted: push<{ readonly generation: number }>(),
		/**
		 * Attach again if you have no client. To every page, with no key: the
		 * terminals were restarted (`restart`). To one page, with a surface key:
		 * that surface's attach failed and its machine has since connected (a
		 * Tailscale sign-in finished, a host came back).
		 */
		onRevived: push<string | undefined>(),
	},
	"page",
);

/**
 * The page's `MessagePort` to the pty host of a generation (`main/ptyHost/`),
 * with that generation (`{ generation }`): a control client the host runs
 * talks to its page there. A port is transferred with its message, so this is
 * no push of a family: the preload takes the port and keeps it.
 */
export const TERMINAL_PORT_CHANNEL = "devhub:terminal:port";

/**
 * The surface the preload puts on `window.devhub.terminal`.
 *
 * Every call is addressed by `channelId`: the page's identity for one mounted
 * terminal surface. It is what lets one page hold several surfaces at once and
 * still have each request and each message belong to exactly one of them.
 *
 * A refusal comes back as a `TerminalResult`, not as a thrown error: a custom
 * error class does not survive the context bridge with its code intact, and the
 * code is the contract. The page's client is where a refusal becomes a throw.
 */
export interface DevhubTerminalApi
	extends Pick<Bridge<typeof TERMINAL_CALLS>, "restart" | "onRevived"> {
	/** `onMessage`: the client's `ControlToPage` news, in order. */
	attach(
		channelId: string,
		request: TerminalAttachRequest,
		onMessage: (message: unknown) => void,
	): Promise<TerminalResult<TerminalAttachReceipt>>;
	/** A control client's request (`terminalControl.ts`). */
	control(
		channelId: string,
		request: ViewRequest,
	): Promise<TerminalResult<void>>;
	detach(
		channelId: string,
		request: TerminalDetachRequest,
	): Promise<TerminalResult<void>>;
}

/**
 * Whether an `onRevived` names this surface: with no key it is every surface
 * ("Restart Terminals"); with one, only the surface that key is.
 */
export function revivesSurface(
	only: string | undefined,
	surfaceKey: string,
): boolean {
	return only === undefined || only === surfaceKey;
}
