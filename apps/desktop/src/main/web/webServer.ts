/**
 * DevHub for a phone (`docs/web-ui.md`): a small HTTP server on the address
 * `[web]` names, serving DevHub's own renderer as one page (`web.html`, built
 * with the window's pages) and carrying the bridge calls that page makes —
 * `POST /api/call`, each one on the list in `webCalls.ts` — and the pushes
 * the window's pages get, on one server-sent-events stream per open page
 * (`GET /api/events`).
 *
 * Who may ask: a phone signed in (`webSessions.ts`) — it read a one-time
 * code from a QR code DevHub's own window showed, and holds the session it
 * got for it in the `devhub_web` cookie. The page's files carry no data and
 * are served to anyone, so that it can say how to sign in. A request whose
 * `Host` is a name that is not a Tailscale name, `localhost` or an address is
 * refused (a page on the web must not reach this one by pointing its own
 * name at it), and so is a POST from another origin.
 */

import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import type { ShellPalette } from "../../ipc/palette.js";
import { wireParse, wireStringify } from "../../ipc/webWire.js";
import type { AgentId } from "../../model/domain.js";
import { served } from "../shell/shellPageProtocol.js";
import {
	CallRefused,
	runWebCall,
	WEB_BROWSER_CHANGED,
	WEB_PUSHES,
	type WebCallTargets,
} from "./webCalls.js";
import type {
	WebConversationClient,
	WebConversations,
} from "./webConversations.js";
import { RENEW_WARNING_MS, type WebSessions } from "./webSessions.js";
import { SseWriter, sseFrame } from "./sseWriter.js";

export interface WebServer {
	readonly port: number;
	readonly host: string;
	close(): Promise<void>;
}

const COOKIE = "devhub_web";
/** A sign-in's body: a code, before anyone is known. */
const SIGNIN_BODY_BYTES = 4 * 1024;
/**
 * A call's body, from a phone signed in: room for the pictures a message
 * carries (a phone's photo is megabytes, and base64 a third more) and a
 * deck's slides saved on the desktop.
 */
const CALL_BODY_BYTES = 48 * 1024 * 1024;
/** How often a stream says it is alive, and checks its sign-in still is. */
const HEARTBEAT_MS = 20_000;
/** What a stream's socket may hold before pushes wait (`sseWriter.ts`). */
const STREAM_CAP_BYTES = 1024 * 1024;
/** How long a stream may stay congested with no drain before it is closed. */
const STREAM_STUCK_MS = 60_000;
/** TCP keepalive on a stream's socket: a vanished phone is found. */
const KEEPALIVE_MS = 30_000;

/**
 * What the page may load: its own scripts and workers, its own fonts,
 * pictures of its own or from https (a message's picture by its address,
 * as the window draws it), connections to itself only. Inline styles are allowed: the
 * palette is written into the page, and the conversation's renderers
 * (diagrams, highlighting) insert styles of their own.
 */
const CSP =
	"default-src 'none'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The page's files, by extension. */
const FILE_TYPES: Readonly<Record<string, string>> = {
	".js": "text/javascript",
	".mjs": "text/javascript",
	".css": "text/css",
	".json": "application/json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".ttf": "font/ttf",
	".wasm": "application/wasm",
};

/**
 * A name a request may carry in `Host`: `localhost`, an address (v4 or v6
 * literal), or a MagicDNS name (`*.ts.net`) — not any other name, which is
 * how a page elsewhere would reach this one through DNS rebinding.
 */
export function hostAllowed(hostHeader: string | undefined): boolean {
	if (hostHeader === undefined || hostHeader === "") return false;
	const name = hostHeader.startsWith("[")
		? hostHeader.slice(0, hostHeader.indexOf("]") + 1)
		: (hostHeader.split(":")[0] ?? "");
	const lower = name.toLowerCase();
	return (
		lower === "localhost" ||
		/^\d{1,3}(\.\d{1,3}){3}$/.test(lower) ||
		/^\[[0-9a-f:.]+\]$/.test(lower) ||
		lower.endsWith(".ts.net")
	);
}

function cookieOf(request: IncomingMessage): string | undefined {
	for (const part of (request.headers.cookie ?? "").split(";")) {
		const [name, ...rest] = part.trim().split("=");
		if (name === COOKIE) return rest.join("=");
	}
	return undefined;
}

function cookieFor(
	request: IncomingMessage,
	value: string,
	maxAgeSeconds: number,
): string {
	const secure = request.headers["x-forwarded-proto"] === "https";
	return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${String(maxAgeSeconds)}${secure ? "; Secure" : ""}`;
}

function send(
	response: ServerResponse,
	status: number,
	type: string,
	body: string,
	extra: Record<string, string> = {},
): void {
	response.writeHead(status, {
		"content-type": `${type}; charset=utf-8`,
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
		"referrer-policy": "no-referrer",
		"x-frame-options": "DENY",
		"content-security-policy": CSP,
		...extra,
	});
	response.end(body);
}

function json(response: ServerResponse, status: number, body: unknown): void {
	send(response, status, "application/json", wireStringify(body));
}

async function readJson(
	request: IncomingMessage,
	limit: number,
): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		const buffer = chunk as Buffer;
		size += buffer.length;
		if (size > limit) throw new HttpError(413, "Body too large.");
		chunks.push(buffer);
	}
	try {
		return wireParse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw new HttpError(400, "Body is not JSON.");
	}
}

class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

function record(value: unknown): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new HttpError(400, "Body is not an object.");
	}
	return value as Record<string, unknown>;
}

/** One open page's stream: where its pushes go, and what it attached. */
interface Stream extends WebConversationClient {
	readonly id: string;
	/** The sign-in the stream was opened with: it ends with it. */
	readonly secret: string;
	/** `key`: what a newer push supersedes (`SseWriter`); absent, it must arrive. */
	send(channel: string, payloadJson: string, key?: string): void;
}

/**
 * What a push on `WEB_PUSHES` supersedes: its channel, and for a Workspace's
 * own pushes (review, browser) that Workspace.
 */
export function supersedingKey(channel: string, payload: unknown): string {
	if (
		channel === WEB_BROWSER_CHANGED &&
		typeof payload === "object" &&
		payload !== null &&
		"workspaceId" in payload
	)
		return `${channel}/${String(payload.workspaceId)}`;
	return channel;
}

interface Context {
	readonly sessions: WebSessions;
	readonly shellRoot: string;
	readonly palette: () => ShellPalette | undefined;
	readonly calls: WebCallTargets;
	readonly conversations: WebConversations | undefined;
	readonly streams: Map<string, Stream>;
	readonly openStream: (
		request: IncomingMessage,
		response: ServerResponse,
		secret: string,
	) => void;
}

/**
 * The page, for any address that is not the API's or a file's: every pane
 * has an address of its own (`src/web/router.ts`), and each is the same
 * document. Written as the window's pages are served, wearing the palette;
 * its files are asked for from the root, whatever the address's depth.
 */
async function sendPage(
	response: ServerResponse,
	context: Context,
): Promise<void> {
	const html = await readFile(join(context.shellRoot, "web.html"), "utf8");
	send(
		response,
		200,
		"text/html",
		served(html, context.palette()).replaceAll('="./', '="/'),
	);
}

/** One of the page's built files, from the build's own directory only. */
async function sendFile(
	response: ServerResponse,
	context: Context,
	path: string,
): Promise<void> {
	const type = FILE_TYPES[extname(path).toLowerCase()];
	if (type === undefined) throw new HttpError(404, "Not found.");
	const root = await realpath(context.shellRoot);
	let real: string;
	try {
		real = await realpath(normalize(join(root, decodeURIComponent(path))));
	} catch {
		throw new HttpError(404, "Not found.");
	}
	if (!real.startsWith(root + sep)) throw new HttpError(404, "Not found.");
	const bytes = await readFile(real);
	response.writeHead(200, {
		"content-type": type,
		"content-length": String(bytes.length),
		// Built files are named by their content.
		"cache-control": "private, max-age=86400",
		"x-content-type-options": "nosniff",
		"referrer-policy": "no-referrer",
		"content-security-policy": CSP,
	});
	response.end(bytes);
}

async function route(
	request: IncomingMessage,
	response: ServerResponse,
	context: Context,
): Promise<void> {
	const { sessions } = context;
	const url = new URL(request.url ?? "/", "http://devhub.invalid");
	const method = request.method ?? "GET";
	const path = url.pathname;

	if (method === "GET" && path.startsWith("/assets/")) {
		await sendFile(response, context, path);
		return;
	}
	if (method === "GET" && path !== "/api" && !path.startsWith("/api/")) {
		await sendPage(response, context);
		return;
	}

	if (method === "POST") {
		const origin = request.headers.origin;
		if (origin !== undefined) {
			let originHost: string | undefined;
			try {
				originHost = new URL(origin).host;
			} catch {
				originHost = undefined;
			}
			if (originHost !== request.headers.host) {
				throw new HttpError(403, "Cross-origin request.");
			}
		}
		if (
			!(request.headers["content-type"] ?? "").startsWith("application/json")
		) {
			throw new HttpError(415, "Send JSON.");
		}
	}

	// The code a QR code in DevHub's window carried: once, for a session.
	if (method === "POST" && path === "/api/signin") {
		const body = record(await readJson(request, SIGNIN_BODY_BYTES));
		const code = body["code"];
		if (typeof code !== "string" || code === "" || code.length > 200) {
			throw new HttpError(400, "No sign-in code.");
		}
		const signedIn = sessions.redeem(code);
		if (signedIn === undefined) {
			throw new HttpError(
				401,
				"This QR code has expired or was already used. Show a new one in DevHub.",
			);
		}
		const previous = cookieOf(request);
		if (previous !== undefined) sessions.end(previous);
		send(
			response,
			200,
			"application/json",
			JSON.stringify({ expiresAt: signedIn.session.expiresAt }),
			{
				"set-cookie": cookieFor(
					request,
					signedIn.secret,
					Math.floor((signedIn.session.expiresAt - Date.now()) / 1000),
				),
			},
		);
		return;
	}

	const secret = cookieOf(request);
	const session = secret === undefined ? undefined : sessions.check(secret);
	if (secret === undefined || session === undefined) {
		throw new HttpError(
			401,
			secret === undefined
				? "Sign in by scanning the QR code in DevHub."
				: "Your sign-in has ended. Scan a new QR code in DevHub.",
		);
	}

	if (method === "GET" && path === "/api/session") {
		json(response, 200, {
			expiresAt: session.expiresAt,
			warnAt: session.expiresAt - RENEW_WARNING_MS,
		});
		return;
	}
	if (method === "POST" && path === "/api/signout") {
		sessions.end(secret);
		for (const stream of context.streams.values())
			if (stream.secret === secret) stream.send("signed-out", "null");
		send(response, 200, "application/json", JSON.stringify({ ok: true }), {
			"set-cookie": cookieFor(request, "", 0),
		});
		return;
	}
	if (method === "GET" && path === "/api/events") {
		context.openStream(request, response, secret);
		return;
	}
	if (method === "POST" && path === "/api/call") {
		const body = record(await readJson(request, CALL_BODY_BYTES));
		const call = body["call"];
		const args = body["args"] ?? [];
		if (typeof call !== "string" || !Array.isArray(args))
			throw new HttpError(400, "A call is a name and its arguments.");
		json(response, 200, {
			value:
				(await conversationCall(context, secret, call, body, args)) ??
				(await runWebCall(context.calls, call, args)) ??
				null,
		});
		return;
	}
	throw new HttpError(404, "Not found.");
}

/**
 * Attaching to a conversation and letting go of it, and the escalations
 * the page has an unsent answer for: the page's own stream is what holds
 * them, so the call names the stream, which must be one this sign-in
 * opened. `undefined` for every other call.
 */
async function conversationCall(
	context: Context,
	secret: string,
	call: string,
	body: Record<string, unknown>,
	args: readonly unknown[],
): Promise<unknown> {
	if (
		call !== "conversation.attach" &&
		call !== "conversation.detach" &&
		call !== "setEscalationDrafts"
	)
		return undefined;
	const stream = context.streams.get(String(body["stream"]));
	if (stream === undefined || stream.secret !== secret)
		throw new HttpError(409, "The page's stream is not open.");
	if (call === "setEscalationDrafts") {
		const ids = args[0];
		if (
			!Array.isArray(ids) ||
			!ids.every((id): id is number => Number.isSafeInteger(id))
		)
			throw new HttpError(400, "Drafts name escalations by number.");
		context.calls.escalationDrafts(stream.id, ids);
		return { ok: true };
	}
	const agentId = args[0];
	if (typeof agentId !== "string" || agentId === "")
		throw new HttpError(400, "A conversation request names an Agent.");
	const conversations = context.conversations;
	if (conversations === undefined)
		throw new HttpError(503, "DevHub has not finished starting.");
	if (call === "conversation.detach") {
		conversations.detach(stream, agentId as AgentId);
		return { ok: true };
	}
	return conversations.attach(stream, agentId as AgentId);
}

export interface WebServerOptions {
	readonly host: string;
	readonly port: number;
	readonly sessions: WebSessions;
	/** Where the built pages are: `web.html` and its `assets/`. */
	readonly shellRoot: string;
	/** The palette the page is served wearing, as the window's pages are. */
	readonly palette: () => ShellPalette | undefined;
	readonly calls: WebCallTargets;
	/** The conversations a page follows; absent until the Agents are wired. */
	readonly conversations?: () => WebConversations | undefined;
	/** Main's pushes to the window's pages: those on `WEB_PUSHES` go to every stream. */
	readonly onPush: (
		listener: (channel: string, payload: unknown) => void,
	) => () => void;
	/** What went wrong that a person should see (a refused request is not it). */
	readonly onError?: (error: unknown) => void;
}

export function startWebServer(options: WebServerOptions): Promise<WebServer> {
	const streams = new Map<string, Stream>();
	/**
	 * The latest push of each key: a stream opened (again: a drop,
	 * a stream closed for its backlog, a phone waking) is sent them first, so
	 * it never waits on the next change for a state it missed.
	 */
	const latest = new Map<string, { channel: string; payload: unknown }>();
	const stopPushes = options.onPush((channel, payload) => {
		if (!WEB_PUSHES.has(channel)) return;
		// Made JSON once for every stream; each push on the list is the whole
		// state of what it names, so a newer one supersedes a waiting one.
		const key = supersedingKey(channel, payload);
		latest.set(key, { channel, payload });
		if (streams.size === 0) return;
		const json = wireStringify(payload);
		for (const stream of streams.values()) stream.send(channel, json, key);
	});

	const openStream = (
		request: IncomingMessage,
		response: ServerResponse,
		secret: string,
	) => {
		response.writeHead(200, {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"referrer-policy": "no-referrer",
			"x-accel-buffering": "no",
		});
		// A phone gone quiet is found by TCP, not left ESTABLISHED for minutes.
		request.socket.setKeepAlive(true, KEEPALIVE_MS);
		const id = randomUUID();
		const writer = new SseWriter(response, {
			cap: STREAM_CAP_BYTES,
			stuckMs: STREAM_STUCK_MS,
			onClose: (why) => {
				console.log(
					`[devhub] web stream ${id}: closed, the phone reopens it and follows afresh: ${why}`,
				);
			},
		});
		const stream: Stream = {
			id,
			secret,
			attached: new Set(),
			send: (channel, payloadJson, key) => {
				writer.send(sseFrame(channel, payloadJson), key);
			},
		};
		streams.set(stream.id, stream);
		const letGo = options.conversations?.()?.add(stream);
		stream.send("stream", JSON.stringify(stream.id));
		for (const [key, push] of latest)
			stream.send(push.channel, wireStringify(push.payload), key);
		const heartbeat = setInterval(() => {
			if (options.sessions.check(secret) === undefined) {
				stream.send("signed-out", "null");
				response.end();
				return;
			}
			writer.comment("alive");
		}, HEARTBEAT_MS);
		const close = () => {
			clearInterval(heartbeat);
			writer.stop();
			streams.delete(stream.id);
			letGo?.();
			// The page's unsent answers went with it.
			options.calls.escalationDrafts(stream.id, []);
		};
		request.on("close", close);
		response.on("close", close);
	};

	const context: Context = {
		sessions: options.sessions,
		shellRoot: options.shellRoot,
		palette: options.palette,
		calls: options.calls,
		get conversations() {
			return options.conversations?.();
		},
		streams,
		openStream,
	};

	const server: Server = createServer((request, response) => {
		if (!hostAllowed(request.headers.host)) {
			send(response, 421, "text/plain", "Unknown host.");
			return;
		}
		route(request, response, context).catch((error: unknown) => {
			if (error instanceof HttpError || error instanceof CallRefused) {
				json(response, error.status, { error: error.message });
				return;
			}
			options.onError?.(error);
			const message = error instanceof Error ? error.message : String(error);
			if (!response.headersSent) json(response, 500, { error: message });
			else response.end();
		});
	});
	server.headersTimeout = 10_000;
	server.requestTimeout = 30_000;
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, options.host, () => {
			const address = server.address() as AddressInfo;
			resolve({
				host: options.host,
				port: address.port,
				close: () =>
					new Promise<void>((done) => {
						stopPushes();
						server.close(() => {
							done();
						});
						server.closeAllConnections();
					}),
			});
		});
	});
}
