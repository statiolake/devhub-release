/**
 * DevHub for a phone (`docs/web-ui.md`): a small HTTP server on this
 * machine's loopback and Tailscale addresses (`webAddresses.ts`), a listener
 * on each, serving DevHub's own renderer as one page (`web.html`, built
 * with the window's pages) and carrying the bridge calls that page makes —
 * `POST /api/call`, those a phone may make (`webCalls.ts`) — and the states
 * a phone hears of what the window's pages do, on one server-sent-events
 * stream per open page (`GET /api/events`).
 *
 * Who may ask: a phone signed in (`webSessions.ts`) — it read a one-time
 * code from a QR code DevHub's own window showed, and holds the two secrets it
 * got for it, one in the `devhub_web` cookie and one in the page, which says it
 * in a header (`PAGE_SECRET`). The page's files carry no data and
 * are served to anyone, so that it can say how to sign in. A request whose
 * `Host` is a name that is not a Tailscale name, `localhost` or an address is
 * refused (a page on the web must not reach this one by pointing its own
 * name at it), and so is a POST from another origin.
 */

import { isRecord } from "../../model/record.js";
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import type { ShellPalette } from "../../model/palette.js";
import { PHONE_STATES } from "../../ipc/phone.js";
import {
	NOT_SIGNED_IN,
	NO_STREAM,
	REFUSED,
	type CallAnswerWire,
	ANOTHER_BUILD,
	API,
	CALL_AT,
	callLimitMs,
	EVENTS_AT,
	PAGE_BUILD,
	PAGE_SECRET,
	SESSION_AT,
	SIGN_IN_AT,
	SIGN_OUT_AT,
	SIGN_IN_BY_CODE,
	type SignedInWire,
	STREAM_ALIVE,
	STREAM_FAILED,
	STREAM_HAS,
	STREAM_HEARTBEAT_MS,
	STREAM_OPENED,
	STREAM_SIGNED_OUT,
	type StreamAliveWire,
	wireParse,
	wireStringify,
	streamFrame,
} from "../../ipc/webWire.js";
import { failureText, failureStack } from "../../model/failure.js";
import { withPhoneAsks } from "../shell/phoneAsks.js";
import { served } from "../shell/shellPageProtocol.js";
import { AskedCalls, type CallReply } from "./askedCalls.js";
import type { AppErrorWire } from "../../ipc/failure.js";
import {
	askedAmiss,
	CallRefused,
	type PhoneHandler,
	runWebCall,
} from "./webCalls.js";
import type { PhoneStream } from "./phoneStream.js";
import type { WebConversations } from "./webConversations.js";
import { builtPage, sayingItsBuild } from "./pageBuild.js";
import { withPort } from "./webAddresses.js";
import { answerEncoding, sendCompressed } from "./webEncoding.js";
import { WebFiles } from "./webFiles.js";
import {
	RENEW_WARNING_MS,
	type WebSession,
	type WebSessions,
} from "./webSessions.js";
import { SseWriter } from "./sseWriter.js";
import { requestFailure } from "../pageIpc.js";
import { isWithin } from "../../model/pathWithin.js";

/** Where the server answers now. */
export interface WebListening {
	readonly port: number;
	/** The addresses it listens on, in the order they were asked for. */
	readonly addresses: readonly string[];
	/** Those it should listen on and could not, and why; each is tried again. */
	readonly failures: readonly {
		readonly address: string;
		readonly reason: string;
	}[];
}

export interface WebServer {
	listening(): WebListening;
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
/** How long a sign-in, or a sign-out, may take to say what it asks. */
const SHORT_BODY_MS = 30_000;
/**
 * How often the machine's addresses are read again: Tailscale comes up, goes
 * down and changes its address while DevHub runs, and Node tells of none.
 */
const RECHECK_MS = 5_000;
/** The characters of a state's version: enough of its hash to be of no other. */
const VERSION_LENGTH = 16;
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
	".webp": "image/webp",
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

/** Whose request it is, by both secrets; without, why it is nobody's, for the phone to say. */
function signedInAs(
	request: IncomingMessage,
	sessions: WebSessions,
): WebSession | CallRefused {
	const cookie = cookieOf(request);
	const page = request.headers[PAGE_SECRET]?.toString();
	if (cookie !== undefined && page !== undefined) {
		const session = sessions.check({ cookie, page });
		if (session !== undefined) return session;
	}
	return new CallRefused(
		NOT_SIGNED_IN,
		cookie === undefined && page === undefined
			? SIGN_IN_BY_CODE
			: page === undefined
				? "このスマートフォンのサインインには、ページだけが持つ鍵がありません（DevHub の更新や、ブラウザのデータの消去のあとに起こります）。DevHub で新しい QR コードを読み取って、もう一度サインインしてください。"
				: // A session that ended leaves nothing behind that says how.
					"このスマートフォンのサインインは終わっています（DevHub でサインアウトされたか、期限が切れました）。DevHub で新しい QR コードを読み取ってください。",
	);
}

function cookieFor(
	request: IncomingMessage,
	value: string,
	maxAgeSeconds: number,
): string {
	// What the page itself says it was opened over: what stands in front of
	// DevHub and speaks TLS does not always say so. A browser names its page
	// with every POST, and only a POST sets the cookie.
	const secure = request.headers.origin?.startsWith("https://") === true;
	return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${String(maxAgeSeconds)}${secure ? "; Secure" : ""}`;
}

function send(
	response: ServerResponse,
	status: number,
	type: string,
	body: string,
	extra: Record<string, string> = {},
): void {
	response.writeHead(status, { ...headersOf(type), ...extra });
	response.end(body);
}

/** What every answer says: it is what it says it is, and its address is told to nobody. */
const GUARDED = {
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
} as const;

/** What every answer that is no file of the page's says of itself. */
const headersOf = (type: string) => ({
	"content-type": `${type}; charset=utf-8`,
	"cache-control": "no-store",
	...GUARDED,
	"x-frame-options": "DENY",
	"content-security-policy": CSP,
});

/** What a call is answered: its value compressed as the browser takes it, a refusal as it is. */
async function sendReply(
	request: IncomingMessage,
	response: ServerResponse,
	reply: CallReply,
): Promise<void> {
	const encoding =
		reply.status === 200
			? answerEncoding(
					request.headers["accept-encoding"]?.toString(),
					reply.body,
				)
			: undefined;
	if (encoding === undefined) {
		send(response, reply.status, "application/json", reply.body);
		return;
	}
	response.writeHead(reply.status, {
		...headersOf("application/json"),
		"content-encoding": encoding,
		vary: "accept-encoding",
	});
	await sendCompressed(encoding, reply.body, response);
}

function json(response: ServerResponse, status: number, body: unknown): void {
	send(response, status, "application/json", wireStringify(body));
}

async function readJson(
	request: IncomingMessage,
	limit: number,
	withinMs: number,
): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	const late = setTimeout(() => {
		request.destroy(
			new CallRefused(
				408,
				"The body did not come in time.",
				"送ったものが時間内に届きませんでした。通信の状態を確かめて、もう一度送ってください。",
			),
		);
	}, withinMs);
	try {
		for await (const chunk of request) {
			const buffer = chunk as Buffer;
			size += buffer.length;
			if (size > limit)
				throw new CallRefused(
					413,
					"Body too large.",
					"送ったものが大きすぎます。添付を減らして、もう一度送ってください。",
				);
			chunks.push(buffer);
		}
	} finally {
		clearTimeout(late);
	}
	try {
		return wireParse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw askedAmiss(REFUSED, "Body is not JSON.");
	}
}

function record(value: unknown): Record<string, unknown> {
	if (!isRecord(value)) {
		throw askedAmiss(REFUSED, "Body is not an object.");
	}
	return value as Record<string, unknown>;
}

/** One open page's stream: where its pushes go, and what it attached. */
interface Stream extends PhoneStream {
	/** The sign-in the stream was opened with (`WebSession.id`): it ends with it. */
	readonly session: string;
	/** `key`: what a newer one supersedes (`SseWriter`); absent, it must arrive. */
	send(channel: string, payloadJson: string, key?: string): void;
	/** Say how a state stands, unless the page has it so. */
	state(said: StateSaid): void;
	/** Whether its sign-in still stands; if not, the page is told so and the stream ends. */
	stands(): boolean;
}

interface Context {
	readonly sessions: WebSessions;
	readonly build: string;
	readonly shellRoot: string;
	readonly palette: () => ShellPalette | undefined;
	readonly files: WebFiles;
	readonly handler: PhoneHandler;
	readonly asked: AskedCalls;
	readonly streams: Map<string, Stream>;
	readonly openStream: (
		request: IncomingMessage,
		response: ServerResponse,
		session: string,
		has: ReadonlySet<string>,
	) => void;
	/** What a call that failed is answered with, as a page is told it (`requestFailure`), raised when DevHub did not expect it. */
	readonly failed: (error: unknown) => CallReply;
}

/**
 * The page, for any address that is not the API's or a file's: every pane
 * has an address of its own (`src/web/router.ts`), and each is the same
 * document. Written as the window's pages are served, wearing the palette;
 * its files are asked for from the root, whatever the address's depth.
 */
async function sendPage(
	request: IncomingMessage,
	response: ServerResponse,
	context: Context,
): Promise<void> {
	const html = sayingItsBuild(await builtPage(context.shellRoot));
	await sendKept(
		request,
		response,
		context,
		"web.html",
		Buffer.from(served(html, context.palette()).replaceAll('="./', '="/')),
		{
			"content-type": "text/html; charset=utf-8",
			"x-frame-options": "DENY",
		},
	);
}

/** The page or one of its files, compressed and as the browser may keep it (`webFiles.ts`). */
async function sendKept(
	request: IncomingMessage,
	response: ServerResponse,
	context: Context,
	name: string,
	bytes: Buffer,
	headers: Record<string, string>,
): Promise<void> {
	const answer = await context.files.answer(name, bytes, {
		acceptEncoding: request.headers["accept-encoding"]?.toString(),
		ifNoneMatch: request.headers["if-none-match"],
	});
	response.writeHead(answer.status, {
		...answer.headers,
		...GUARDED,
		"content-security-policy": CSP,
		...headers,
	});
	response.end(answer.body);
}

/** One of the page's built files, from the build's own directory only. */
async function sendFile(
	request: IncomingMessage,
	response: ServerResponse,
	context: Context,
	path: string,
): Promise<void> {
	const type = FILE_TYPES[extname(path).toLowerCase()];
	if (type === undefined) throw askedAmiss(404, "Not found.");
	const root = await realpath(context.shellRoot);
	let real: string;
	try {
		real = await realpath(normalize(join(root, decodeURIComponent(path))));
	} catch {
		throw askedAmiss(404, "Not found.");
	}
	if (!isWithin(real, root)) throw askedAmiss(404, "Not found.");
	await sendKept(
		request,
		response,
		context,
		real.slice(root.length + 1),
		await readFile(real),
		{ "content-type": type },
	);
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
		await sendFile(request, response, context, path);
		return;
	}
	if (method === "GET" && path !== API && !path.startsWith(`${API}/`)) {
		await sendPage(request, response, context);
		return;
	}

	// Before anything of what is asked is looked at, whoever asks: a page of
	// another build asks in other names, and hears in other shapes, than these.
	if (url.searchParams.get(PAGE_BUILD) !== context.build)
		throw new CallRefused(
			ANOTHER_BUILD,
			"The page is of another build than this DevHub, which takes nothing from it. Load the page again, then look at what came of what it had asked.",
			"このページは、今動いている DevHub と版が違います。ここからの操作は受け付けられず、表示も更新されません。ページを再読み込みして、行った操作の結果を確かめてください。",
		);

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
				throw askedAmiss(403, "Cross-origin request.");
			}
		}
		if (
			!(request.headers["content-type"] ?? "").startsWith("application/json")
		) {
			throw askedAmiss(415, "Send JSON.");
		}
	}

	// The code a QR code in DevHub's window carried: once, for a session.
	if (method === "POST" && path === SIGN_IN_AT) {
		const body = record(
			await readJson(request, SIGNIN_BODY_BYTES, SHORT_BODY_MS),
		);
		const code = body["code"];
		if (typeof code !== "string" || code === "" || code.length > 200) {
			throw askedAmiss(REFUSED, "No sign-in code.");
		}
		const signedIn = sessions.redeem(code);
		if (signedIn === undefined) {
			throw new CallRefused(
				NOT_SIGNED_IN,
				"この QR コードは期限切れか、すでに使われています。DevHub で新しいものを表示してください。",
			);
		}
		const previous = signedInAs(request, sessions);
		if (!(previous instanceof CallRefused)) sessions.end(previous.id);
		send(
			response,
			200,
			"application/json",
			JSON.stringify({
				expiresAt: signedIn.session.expiresAt,
				secret: signedIn.secrets.page,
			} satisfies SignedInWire),
			{
				"set-cookie": cookieFor(
					request,
					signedIn.secrets.cookie,
					Math.floor((signedIn.session.expiresAt - Date.now()) / 1000),
				),
			},
		);
		return;
	}

	const session = signedInAs(request, sessions);
	if (session instanceof CallRefused) throw session;

	if (method === "GET" && path === SESSION_AT) {
		json(response, 200, {
			expiresAt: session.expiresAt,
			warnAt: session.expiresAt - RENEW_WARNING_MS,
		});
		return;
	}
	if (method === "POST" && path === SIGN_OUT_AT) {
		sessions.end(session.id);
		send(response, 200, "application/json", JSON.stringify({ ok: true }), {
			"set-cookie": cookieFor(request, "", 0),
		});
		return;
	}
	if (method === "GET" && path === EVENTS_AT) {
		const has = url.searchParams.get(STREAM_HAS)?.split(",") ?? [];
		context.openStream(request, response, session.id, new Set(has));
		return;
	}
	if (method === "POST" && path === CALL_AT) {
		const body = record(
			await readJson(
				request,
				CALL_BODY_BYTES,
				callLimitMs(Number(request.headers["content-length"] ?? 0)),
			),
		);
		const id = body["id"];
		if (typeof id !== "string" || id === "" || id.length > 100)
			throw askedAmiss(REFUSED, "A call has an id of the page's.");
		const call = body["call"];
		const args = body["args"] ?? [];
		if (
			(call !== undefined && typeof call !== "string") ||
			!Array.isArray(args)
		)
			throw askedAmiss(REFUSED, "A call is a name and its arguments.");
		const reply = await context.asked.answer(
			session.id,
			id,
			call === undefined
				? undefined
				: () => runCall(context, session.id, call, body["stream"], args),
		);
		await sendReply(request, response, reply);
		return;
	}
	throw askedAmiss(404, "Not found.");
}

/** One call, run: its value, or why it was refused or failed, as it is answered. */
async function runCall(
	context: Context,
	session: string,
	call: string,
	named: unknown,
	args: readonly unknown[],
): Promise<CallReply> {
	try {
		const { value, asks } = await withPhoneAsks(() =>
			runWebCall(context.handler, call, args, session, () => {
				// One this sign-in opened.
				const stream = context.streams.get(String(named));
				if (stream === undefined || stream.session !== session)
					throw askedAmiss(NO_STREAM, "The page's stream is not open.");
				return stream;
			}),
		);
		// The page is answered what a window is: nothing is not `null`.
		const answer: CallAnswerWire = {
			...(value === undefined ? { state: "nothing" as const } : { value }),
			...(asks.length === 0 ? {} : { asks }),
		};
		return { status: 200, body: wireStringify(answer) };
	} catch (error) {
		return context.failed(error);
	}
}

/** Why an address could not be listened on, in words for Settings → Phone. */
function listenFailure(error: NodeJS.ErrnoException): string {
	switch (error.code) {
		case "EADDRINUSE":
			return "ほかのプログラムがこのポートを使っています";
		case "EADDRNOTAVAIL":
			return "このマシンに今このアドレスがありません";
		case "EACCES":
			return "このポートで待ち受ける権限がありません";
		default:
			return failureText(error);
	}
}

/** A state as the stream says it: already JSON, and which it is. */
interface StateSaid {
	readonly channel: string;
	readonly json: string;
	readonly version: string;
}

/**
 * A state as the streams say it. Its version is of what it says and nothing
 * else: the page that has it needs it no more, whoever told it and when.
 */
function stateSaid(channel: string, value: unknown): StateSaid {
	const json = wireStringify(value);
	const version = createHash("sha256")
		.update(`${channel} ${json}`)
		.digest("base64url")
		.slice(0, VERSION_LENGTH);
	return { channel, json, version };
}

export interface WebServerOptions {
	/** The addresses to listen on now; asked again every `recheckMs`. */
	readonly addresses: () => readonly string[];
	readonly recheckMs?: number;
	readonly port: number;
	readonly sessions: WebSessions;
	/** Where the built pages are: `web.html` and its `assets/`. */
	readonly shellRoot: string;
	/** The build of the page this DevHub is of (`pageBuild.ts`). */
	readonly build: string;
	/** The palette the page is served wearing, as the window's pages are. */
	readonly palette: () => ShellPalette | undefined;
	/** What answers a phone's calls (`phoneParts.ts`). */
	readonly handler: PhoneHandler;
	/** The conversations a page follows. */
	readonly conversations: WebConversations;
	/** How a state a phone hears stands now (`stateNow`, `main/pageStates.ts`). */
	readonly stateNow: (channel: string) => unknown;
	/** Each state a phone hears, as it changed: it goes to every stream. */
	readonly onPhoneState: (
		listener: (channel: string, payload: unknown) => void,
	) => () => void;
	/** What failed that no page asked about: said by every page there is. */
	readonly onPhoneFailure: (
		listener: (failure: AppErrorWire) => void,
	) => () => void;
	/** What went wrong that a person should see (a refused request is not it). */
	readonly onError?: (error: unknown) => void;
}

/**
 * Starts the server, once its first round of listening is over. An address
 * that cannot be listened on does not stop the others: it is among
 * `listening().failures`, and is tried again.
 */
export async function startWebServer(
	options: WebServerOptions,
): Promise<WebServer> {
	const streams = new Map<string, Stream>();
	/** This run: a page of another holds what this one never said. */
	const run = randomUUID();
	const stopPushes = options.onPhoneState((channel, payload) => {
		if (streams.size === 0) return;
		// Made JSON once for every stream.
		const said = stateSaid(channel, payload);
		for (const stream of streams.values()) stream.state(said);
	});
	const stopFailures = options.onPhoneFailure((error) => {
		const said = wireStringify({ error });
		for (const stream of streams.values()) stream.send(STREAM_FAILED, said);
	});
	// A phone signed out is shown nothing more from that moment.
	const stopEnded = options.sessions.onEnded(() => {
		for (const stream of [...streams.values()]) stream.stands();
		options.conversations.signedOut((session) =>
			options.sessions.stands(session),
		);
	});

	const openStream = (
		request: IncomingMessage,
		response: ServerResponse,
		session: string,
		has: ReadonlySet<string>,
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
		// Kept for the next: one said while the stream is congested takes the
		// place of the one that answered.
		let lastAsked: string | undefined;
		/** Which of each state the page has: what it came with, then what it was told. */
		const told = new Map<string, string>();
		/** What lets go of what the page held by it. */
		const closed: (() => void)[] = [];
		const stream: Stream = {
			id,
			session,
			attached: new Set(),
			send: (channel, payloadJson, key) => {
				writer.send(streamFrame(channel, payloadJson), key);
			},
			state: ({ channel, json, version }) => {
				if (told.get(channel) === version) return;
				told.set(channel, version);
				writer.send(streamFrame(channel, json, version), channel);
			},
			alive: (answers) => {
				lastAsked = answers ?? lastAsked;
				const payload: StreamAliveWire = {
					run,
					...(lastAsked === undefined ? {} : { answers: lastAsked }),
				};
				stream.send(STREAM_ALIVE, JSON.stringify(payload), STREAM_ALIVE);
			},
			stands: () => {
				if (options.sessions.stands(session)) return true;
				stream.send(STREAM_SIGNED_OUT, "null");
				response.end();
				// At once, not when the connection has closed: nothing more is
				// written to it.
				close();
				return false;
			},
			onClosed: (listener) => {
				closed.push(listener);
			},
		};
		streams.set(stream.id, stream);
		stream.onClosed(options.conversations.add(stream));
		stream.send(STREAM_OPENED, JSON.stringify(stream.id));
		// The page begins to listen to every state at once: each as it stands,
		// but for those it has already (a stream lost, a phone waking).
		for (const channel of PHONE_STATES)
			try {
				const stands = options.stateNow(channel);
				if (stands === undefined) continue;
				const said = stateSaid(channel, stands);
				if (has.has(said.version)) told.set(channel, said.version);
				else stream.state(said);
			} catch (error: unknown) {
				stream.send(STREAM_FAILED, context.failed(error).body);
			}
		stream.alive();
		const heartbeat = setInterval(() => {
			// One that ran out by its age is found here.
			if (stream.stands()) stream.alive();
		}, STREAM_HEARTBEAT_MS);
		const close = () => {
			clearInterval(heartbeat);
			writer.stop();
			streams.delete(stream.id);
			for (const letGo of closed.splice(0)) letGo();
		};
		request.on("close", close);
		response.on("close", close);
	};

	const context: Context = {
		sessions: options.sessions,
		build: options.build,
		shellRoot: options.shellRoot,
		palette: options.palette,
		files: new WebFiles(),
		handler: options.handler,
		asked: new AskedCalls(),
		streams,
		openStream,
		failed: (error) => {
			const { wire } = requestFailure(error, "phone");
			// What was refused, or failed as it may, is the page's to say, whoever
			// named it: this server, or the handler that answered.
			const unexpected = wire.code === "unexpected_failure";
			if (unexpected) options.onError?.(error);
			return {
				status:
					error instanceof CallRefused
						? error.status
						: unexpected
							? 500
							: REFUSED,
				body: wireStringify({ error: wire }),
			};
		},
	};

	const answer = (request: IncomingMessage, response: ServerResponse) => {
		if (!hostAllowed(request.headers.host)) {
			send(response, 421, "text/plain", "Unknown host.");
			return;
		}
		route(request, response, context).catch((error: unknown) => {
			const { status, body } = context.failed(error);
			if (response.headersSent) response.end();
			else send(response, status, "application/json", body);
		});
	};

	/** A listener on each address, all one server: the same pages, sign-ins and streams. */
	const listeners = new Map<string, Server>();
	const failures = new Map<string, string>();
	let port = options.port;
	let closed = false;

	const listen = (address: string) =>
		new Promise<void>((resolve) => {
			const server = createServer(answer);
			server.headersTimeout = 10_000;
			// A call may carry a phone's photos over a phone's network; what
			// comes before anyone is known has less (`SHORT_BODY_MS`).
			server.requestTimeout = callLimitMs(CALL_BODY_BYTES);
			server.once("error", (error) => {
				const reason = listenFailure(error);
				if (failures.get(address) !== reason)
					console.warn(
						`[devhub] web: not listening on ${withPort(address, port)}, tried again every few seconds —`,
						failureStack(error),
					);
				failures.set(address, reason);
				resolve();
			});
			server.listen(port, address, () => {
				server.removeAllListeners("error");
				server.on("error", (error) => options.onError?.(error));
				// Port 0 is any free one: the first listener's, for them all.
				port = (server.address() as AddressInfo).port;
				failures.delete(address);
				listeners.set(address, server);
				console.log(`[devhub] web: listening on ${withPort(address, port)}`);
				resolve();
			});
		});

	const stop = (address: string, server: Server) => {
		listeners.delete(address);
		return new Promise<void>((done) => {
			server.close(() => {
				done();
			});
			server.closeAllConnections();
		});
	};

	/** Listens on what is new among the addresses, and stops on what is gone. */
	const follow = async () => {
		const wanted = options.addresses();
		for (const address of failures.keys())
			if (!wanted.includes(address)) failures.delete(address);
		for (const [address, server] of listeners) {
			if (wanted.includes(address)) continue;
			console.log(
				`[devhub] web: ${withPort(address, port)} is gone from this machine, no longer listening on it`,
			);
			await stop(address, server);
		}
		for (const address of wanted)
			if (!closed && !listeners.has(address)) await listen(address);
	};

	let round = follow();
	await round;
	let following = false;
	const recheck = setInterval(() => {
		if (following) return;
		following = true;
		round = follow()
			.catch((error: unknown) => options.onError?.(error))
			.finally(() => {
				following = false;
			});
	}, options.recheckMs ?? RECHECK_MS);

	return {
		listening: () => ({
			port,
			addresses: options
				.addresses()
				.filter((address) => listeners.has(address)),
			failures: [...failures].map(([address, reason]) => ({
				address,
				reason,
			})),
		}),
		close: async () => {
			closed = true;
			clearInterval(recheck);
			stopPushes();
			stopFailures();
			stopEnded();
			await round;
			await Promise.all(
				[...listeners].map(([address, server]) => stop(address, server)),
			);
		},
	};
}
