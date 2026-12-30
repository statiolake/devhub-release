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

import { APP_ERROR_SUMMARY } from "../model/failureCatalogue.js";
import type { GridSize } from "../model/geometry.js";
import type { Brand } from "../model/brand.js";
import { closeDiagnosticLabel } from "../model/closeFailureWords.js";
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
import { type AgentId, type PageId, isId, readId } from "../model/ids.js";
import { hexText } from "../model/hexText.js";

export const TERMINAL_PROTOCOL_VERSION = 1 as const;
const MAX_SURFACE_KEY_BYTES = 256;
/** The most columns, and rows, a terminal has: at its attach and after it. */
export const MAX_CELLS = 500;
/** The cells `room`, told in cells, holds whole: never under two, which a terminal can draw in. */
export const cellsHeld = (room: number): number =>
	Math.max(2, Math.floor(room));
const MAX_PIXEL = 10_000;
export type TerminalErrorCode =
	| "invalid_request"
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

const ERROR_SUMMARIES: Readonly<Record<TerminalErrorCode, string>> = {
	invalid_request: "ターミナルへのリクエストが不正です。",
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
	workspace_closing: `この${APP_ERROR_SUMMARY.workspace_closing}`,
	workspace_root_missing: closeDiagnosticLabel("root_missing"),
	workspace_root_inaccessible: closeDiagnosticLabel("root_inaccessible"),
	host_restarted: "ターミナルのホストが再起動しました。再接続しています。",
	internal: "ターミナルのランタイムがリクエストを完了できませんでした。",
};

export interface TerminalFailureOptions extends ErrorOptions {
	/**
	 * A sentence that replaces the code's stock summary on the wire
	 * (`PortFailure`).
	 *
	 * Only for a failure whose stock words leave out the whole diagnostic — a
	 * runtime that is unavailable because a *named* executable was not found in
	 * *named* directories.
	 */
	readonly summary?: string;
}

/** An `Error`, so a rejected request keeps a stack on the way to the root handler. */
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

	toWire(): TerminalError {
		return { code: this.code, summary: this.summary };
	}
}

export interface TerminalSize extends GridSize {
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

export interface AttachedView {
	readonly surfaceKey: string;
	readonly attachmentId: AttachmentId;
	readonly targetGeneration: number;
}

/** As main and the pty host hold it. */
export type HeldView = Pick<AttachedView, "surfaceKey" | "targetGeneration"> & {
	readonly viewLabel: string;
};

/** The very client that is held: another is never inferred. */
export function sameView(held: HeldView, asked: HeldView): boolean {
	return (
		held.surfaceKey === asked.surfaceKey &&
		held.viewLabel === asked.viewLabel &&
		held.targetGeneration === asked.targetGeneration
	);
}

export interface TerminalAttachReceipt extends AttachedView {
	readonly schemaVersion: 1;
}

/**
 * `hosted`: for a client the pty host runs, the generation of the host whose
 * port carries it.
 */
export interface TerminalAttachReply {
	readonly result: TerminalResult<TerminalAttachReceipt>;
	readonly hosted?: number;
}

/**
 * A refusal travels as a value: neither an exception across `invoke` nor a
 * custom error class across the context bridge keeps its code, and the code is
 * the contract.
 */
export type TerminalResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly error: TerminalError };

/**
 * An Agent's terminal is a PTY as a pane is, so it is a key this channel
 * answers about rather than a channel of its own. A key the grammar does not
 * know is refused at the wire (`terminalSurface`), before anything resolves it:
 * a new kind of surface has to be admitted here on purpose.
 */
const AGENT_SURFACE_PREFIX = "agent:";

/**
 * A terminal page, by its id.
 */
export const PAGE_SURFACE_PREFIX = "page:";

export function pageSurfaceKey(pageId: PageId): string {
	return `${PAGE_SURFACE_PREFIX}${pageId}`;
}

/** Undefined for another key. */
export function pageOfSurface(surfaceKey: string): PageId | undefined {
	return surfaceKey.startsWith(PAGE_SURFACE_PREFIX)
		? readId<PageId>(surfaceKey.slice(PAGE_SURFACE_PREFIX.length))
		: undefined;
}

export function agentOfSurface(surfaceKey: string): AgentId | undefined {
	if (!surfaceKey.startsWith(AGENT_SURFACE_PREFIX)) return undefined;
	const id = surfaceKey.slice(AGENT_SURFACE_PREFIX.length);
	return isId<AgentId>(id) ? id : undefined;
}

export function agentSurfaceKey(agentId: AgentId): string {
	return `${AGENT_SURFACE_PREFIX}${agentId}`;
}

// --- What a page may say of a terminal --------------------------------------

export const terminalSurface = such(
	text,
	(key) =>
		new TextEncoder().encode(key).byteLength <= MAX_SURFACE_KEY_BYTES &&
		(pageOfSurface(key) !== undefined || agentOfSurface(key) !== undefined),
	"a terminal's surface",
);

const cells = between(1, MAX_CELLS);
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

const ATTACHMENT_ID_BYTES = 16;

/** Hex, of `random` bytes. */
export type AttachmentId = Brand<string, "AttachmentId">;

const isAttachmentId = (raw: string): raw is AttachmentId =>
	/^[0-9a-f]+$/u.test(raw) && raw.length === ATTACHMENT_ID_BYTES * 2;

export const newAttachmentId = (
	random: (size: number) => Iterable<number>,
): AttachmentId => hexText(random(ATTACHMENT_ID_BYTES)) as AttachmentId;

/** What every request but an attach names. */
export const attachmentIdentity = {
	surfaceKey: terminalSurface,
	attachmentId: such(text, isAttachmentId, "an attachment's id"),
	targetGeneration: count,
};

const detachRequest: Take<TerminalAttachReceipt> = exactly({
	schemaVersion,
	...attachmentIdentity,
});

/**
 * The page has it as `DevhubTerminalApi`, which its preload
 * (`preload/terminal.ts`) makes of this and of the port.
 */
export const TERMINAL_CALLS = family(
	"terminal",
	{
		/** The page that asks holds the client. */
		attach: call<
			(channelId: string, request: TerminalAttachRequest) => TerminalAttachReply
		>({
			heard: takes(["channelId", named], ["request", attachRequest]),
		}),
		detach: call<
			(
				channelId: string,
				request: TerminalAttachReceipt,
			) => TerminalResult<void>
		>({
			heard: takes(["channelId", named], ["request", detachRequest]),
		}),
		/** "Restart Terminals" (`main/terminal/service.ts`). */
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
 * The page's `MessagePort` to the pty host (`preload/terminal.ts`), with that
 * host's `{ generation }`.
 */
export const TERMINAL_PORT_CHANNEL = "devhub:terminal:port";

/**
 * The surface the preload puts on `window.devhub.terminal`.
 *
 * Every call is addressed by `channelId`: the page's identity for one mounted
 * terminal surface. It is what lets one page hold several surfaces at once and
 * still have each request and each message belong to exactly one of them.
 */
export interface DevhubTerminalApi
	extends Pick<Bridge<typeof TERMINAL_CALLS>, "restart" | "onRevived"> {
	/** `onMessage`: the client's `ControlToPage` news, in order. */
	attach(
		channelId: string,
		request: TerminalAttachRequest,
		onMessage: (message: unknown) => void,
	): Promise<TerminalResult<TerminalAttachReceipt>>;
	control(
		channelId: string,
		request: ViewRequest,
	): Promise<TerminalResult<void>>;
	detach(
		channelId: string,
		request: TerminalAttachReceipt,
	): Promise<TerminalResult<void>>;
}

export function revivesSurface(
	only: string | undefined,
	surfaceKey: string,
): boolean {
	return only === undefined || only === surfaceKey;
}
