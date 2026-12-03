/**
 * DevHub's page for a phone (`docs/web-ui.md`): a small HTTP server on the
 * address `[web]` names, answering a short, fixed list of requests with what
 * `devhub --tell` already does — the Agents, what one said, what it asks, a
 * message to it, an interrupt, an answer. Nothing else of DevHub is reachable
 * through it: every route builds one `TellCommand` of its own and no request
 * names a verb.
 *
 * It also shows the Orchestrator's side (`/api/orchestrator`): the open
 * questions to the person, answered the way the window answers them
 * (`WebOrchestrator.answer`), their pictures, and the tasks by lane.
 *
 * Who may ask: a phone signed in (`webSessions.ts`) — it read a one-time
 * code from a QR code DevHub's own window showed, and holds the session it
 * got for it in the `devhub_web` cookie. The page itself carries no data
 * and is served to anyone, so that it can say how to sign in. A request whose
 * `Host` is a name that is not a Tailscale name, `localhost` or an address is
 * refused (a page on the web must not reach this one by pointing its own
 * name at it), and so is a POST from another origin.
 */

import { realpath, readFile, stat } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, sep } from "node:path";
import type {
	EscalationWire,
	OrchestratorBoardWire,
	TaskWire,
} from "../../ipc/contract.js";
import { splitAttachments } from "../../model/escalationAttachments.js";
import { escalationQuickReplies, YES_REPLY } from "../../model/escalations.js";
import type { AnswerPart, TellCommand } from "../cli/tell/command.js";
import { RENEW_WARNING_MS, type WebSessions } from "./webSessions.js";
import { WEB_APP_CSS, WEB_APP_JS, WEB_INDEX_HTML } from "./webPage.js";

export interface WebTell {
	(
		command: TellCommand,
	): Promise<{ readonly message: string; readonly data: unknown }>;
}

export interface WebServer {
	readonly port: number;
	readonly host: string;
	close(): Promise<void>;
}

const COOKIE = "devhub_web";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_TEXT_CHARS = 20_000;

/**
 * The Orchestrator, as far as the page reaches into it: the board the
 * window draws, and the person's answer — the window's own door
 * (`OrchestratorService.answer`), since whoever is signed in is the person.
 */
export interface WebOrchestrator {
	/** Absent while DevHub has no Orchestrator yet. */
	board(): OrchestratorBoardWire | undefined;
	answer(id: number, markdown: string, choice?: string): Promise<void>;
	/** Where each escalation's pictures are copied: `<root>/<id>/`. */
	readonly attachmentsRoot: string;
}

/** The picture types an attachment may be, by its copy's extension. */
const PICTURE_TYPES: Readonly<Record<string, string>> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
};
const MAX_PICTURE_BYTES = 20 * 1024 * 1024;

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
		"content-security-policy":
			"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
		...extra,
	});
	response.end(body);
}

function json(response: ServerResponse, status: number, body: unknown): void {
	send(response, status, "application/json", JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		const buffer = chunk as Buffer;
		size += buffer.length;
		if (size > MAX_BODY_BYTES) throw new HttpError(413, "Body too large.");
		chunks.push(buffer);
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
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

function agentName(raw: string): string {
	let name: string;
	try {
		name = decodeURIComponent(raw);
	} catch {
		throw new HttpError(400, "Bad agent name.");
	}
	if (name === "" || name.length > 200) throw new HttpError(400, "Bad agent.");
	return name;
}

/**
 * The page's answer to a request of several questions (or one, the same
 * way): per question, its 1-based index, the options chosen in it and the
 * text written for it — `agent answer --q` as JSON.
 */
function answerParts(value: unknown): AnswerPart[] {
	if (!Array.isArray(value) || value.length === 0 || value.length > 20) {
		throw new HttpError(400, "Questions is a list of answers.");
	}
	return value.map((raw: unknown) => {
		const part = record(raw);
		const question = part["question"];
		const options = part["options"] ?? [];
		const text = part["text"];
		if (!Number.isInteger(question) || (question as number) < 1) {
			throw new HttpError(400, "Each answer names its question by number.");
		}
		if (
			!Array.isArray(options) ||
			!options.every((option) => Number.isInteger(option) && option > 0)
		) {
			throw new HttpError(400, "Options are option numbers.");
		}
		if (text !== undefined && typeof text !== "string") {
			throw new HttpError(400, "Text is a string.");
		}
		if (typeof text === "string" && text.length > MAX_TEXT_CHARS) {
			throw new HttpError(413, "Too long.");
		}
		if (options.length === 0 && (text === undefined || text.trim() === "")) {
			throw new HttpError(400, "Every question needs an answer.");
		}
		return {
			question: String(question),
			options: options as number[],
			...(typeof text === "string" && text.trim() !== "" ? { text } : {}),
		};
	});
}

/**
 * An open request as the page shows it: a question with its parts, or, for
 * a permission prompt the page cannot answer, one line of what it asks —
 * without the command-line hints `agent requests` adds for an Agent.
 */
function requestRow(row: unknown): unknown {
	const each = record(row);
	const id = typeof each["id"] === "string" ? each["id"] : "";
	const first = (typeof each["text"] === "string" ? each["text"] : "").split(
		"\n",
	)[0];
	return {
		id,
		kind: each["kind"],
		answerable: each["answerable"] === true,
		questions: Array.isArray(each["questions"]) ? each["questions"] : [],
		summary: ((first ?? "").startsWith(id)
			? (first ?? "").slice(id.length)
			: (first ?? "")
		)
			.trim()
			.replace(
				/^(a permission prompt|an MCP server's request \([^)]*\)): /,
				"",
			),
	};
}

/** What the list shows of an Agent: not its whole record. */
function agentRow(row: unknown): unknown {
	const each = record(row);
	const state =
		typeof each["state"] === "object" && each["state"] !== null
			? (each["state"] as Record<string, unknown>)
			: {};
	const unread =
		typeof state["unread"] === "object" && state["unread"] !== null
			? (state["unread"] as Record<string, unknown>)
			: undefined;
	return {
		id: each["id"],
		name: each["name"],
		kind: each["kind"],
		status: each["status"],
		workspace: each["workspace"],
		activity: each["activity"],
		requests: each["requests"],
		since:
			typeof state["statusSince"] === "string" ? state["statusSince"] : null,
		unread: typeof unread?.["entries"] === "number" ? unread["entries"] : 0,
		failed: state["failure"] !== undefined && state["failure"] !== null,
	};
}

/** A task as a row of the page's board. */
function taskRow(task: TaskWire): unknown {
	return {
		id: task.id,
		title: task.title,
		status: task.status,
		needsAction: task.needsAction ?? null,
		questions: task.escalations.filter((each) => each.state === "open").length,
		agents: task.agents.map((agent) => ({
			id: agent.agentId,
			name: agent.name,
			live: agent.live,
			status: agent.status ?? null,
		})),
	};
}

/**
 * An escalation as the page shows it: the question's Markdown without its
 * `## 添付` section, whose pictures are listed by number instead (fetched
 * from `/api/orchestrator/escalations/<id>/pictures/<n>`), and the choices
 * the window offers — 「はい (推奨どおり)」 (`yes`, shown by what it does)
 * first when "yes" has no option of its own (no options; one with options
 * names its recommended option, `checkRecommendation`).
 */
function escalationRow(escalation: EscalationWire, task: TaskWire): unknown {
	const { body, attachments } = splitAttachments(escalation.question.markdown);
	const recommended = escalation.recommendation;
	const options =
		escalation.state === "open" ? escalationQuickReplies(escalation) : [];
	return {
		id: escalation.id,
		taskId: task.id,
		taskTitle: task.title,
		title: escalation.title,
		state: escalation.state,
		review: escalation.review === true,
		byDevhub: escalation.byDevhub === true,
		at: escalation.question.at,
		body,
		options,
		yes: YES_REPLY,
		recommendation:
			recommended === undefined
				? null
				: {
						text: recommended.text,
						option: recommended.option ?? null,
						reversible: recommended.reversible,
						undo: recommended.undo ?? null,
					},
		links: escalation.links.map((url) => ({
			url,
			label: escalation.linkLabels?.[url] ?? null,
		})),
		pictures: attachments.map((picture, index) => ({
			n: index + 1,
			name: picture.name,
			caption: picture.caption ?? null,
		})),
		answer:
			escalation.answer === undefined
				? null
				: {
						text: escalation.answer.markdown,
						at: escalation.answer.at,
						by: escalation.answer.by?.kind ?? null,
					},
	};
}

function everyTask(board: OrchestratorBoardWire): TaskWire[] {
	return [...board.answer, ...board.inProgress, ...board.waiting];
}

function findEscalation(
	board: OrchestratorBoardWire,
	id: number,
): { escalation: EscalationWire; task: TaskWire } | undefined {
	for (const task of everyTask(board)) {
		const escalation = task.escalations.find((each) => each.id === id);
		if (escalation !== undefined) return { escalation, task };
	}
	return undefined;
}

function boardOf(
	orchestrator: WebOrchestrator | undefined,
): OrchestratorBoardWire {
	const board = orchestrator?.board();
	if (board === undefined) {
		throw new HttpError(503, "DevHub's Orchestrator has not started yet.");
	}
	return board;
}

function positive(raw: string | undefined, what: string): number {
	const value = Number(raw);
	if (!Number.isSafeInteger(value) || value < 1) {
		throw new HttpError(400, `Bad ${what}.`);
	}
	return value;
}

/**
 * One of an escalation's pictures, by its place in the `## 添付` section:
 * only a file in that escalation's own folder, and only a picture, so a
 * path written into a question cannot make the page read anything else.
 */
async function sendPicture(
	response: ServerResponse,
	orchestrator: WebOrchestrator | undefined,
	id: number,
	n: number,
): Promise<void> {
	const found = findEscalation(boardOf(orchestrator), id);
	if (found === undefined) throw new HttpError(404, "No such question.");
	const picture = splitAttachments(found.escalation.question.markdown)
		.attachments[n - 1];
	if (picture === undefined) throw new HttpError(404, "No such picture.");
	const type = PICTURE_TYPES[extname(picture.path).toLowerCase()];
	if (type === undefined) throw new HttpError(415, "Not a picture.");
	let real: string;
	let folder: string;
	try {
		real = await realpath(picture.path);
		folder = await realpath(
			join(orchestrator?.attachmentsRoot ?? "", String(id)),
		);
	} catch {
		throw new HttpError(404, "The picture is no longer there.");
	}
	if (!real.startsWith(folder + sep)) {
		throw new HttpError(403, "That picture is not this question's.");
	}
	const info = await stat(real);
	if (!info.isFile() || info.size > MAX_PICTURE_BYTES) {
		throw new HttpError(413, "The picture is too large.");
	}
	const bytes = await readFile(real);
	response.writeHead(200, {
		"content-type": type,
		"content-length": String(bytes.length),
		"cache-control": "private, max-age=3600",
		"x-content-type-options": "nosniff",
		"referrer-policy": "no-referrer",
		"content-security-policy": "default-src 'none'",
	});
	response.end(bytes);
}

async function orchestratorRoute(
	request: IncomingMessage,
	response: ServerResponse,
	orchestrator: WebOrchestrator | undefined,
	method: string,
	path: string,
): Promise<void> {
	if (method === "GET" && path === "/api/orchestrator") {
		const board = orchestrator?.board();
		if (board === undefined) {
			json(response, 200, { running: false });
			return;
		}
		const questions = everyTask(board)
			.flatMap((task) =>
				task.escalations
					.filter((each) => each.state === "open")
					.map((each) => ({ each, task })),
			)
			.sort((a, b) => a.each.question.at - b.each.question.at)
			.map(({ each, task }) => escalationRow(each, task));
		json(response, 200, {
			running: board.orchestratorAgentId !== undefined,
			orchestratorAgentId: board.orchestratorAgentId ?? null,
			mode: board.mode ?? "off",
			paused: board.paused,
			questions,
			lanes: {
				answer: board.answer.map(taskRow),
				inProgress: board.inProgress.map(taskRow),
				waiting: board.waiting.map(taskRow),
			},
		});
		return;
	}
	const task = /^\/api\/orchestrator\/tasks\/(\d+)$/.exec(path);
	if (method === "GET" && task !== null) {
		const id = positive(task[1], "task");
		const found = everyTask(boardOf(orchestrator)).find(
			(each) => each.id === id,
		);
		if (found === undefined) throw new HttpError(404, "No such task.");
		json(response, 200, {
			task: taskRow(found),
			links: found.links.map((url) => ({
				url,
				label: found.linkLabels?.[url] ?? null,
			})),
			escalations: found.escalations
				.filter((each) => each.state !== "waiting")
				.map((each) => escalationRow(each, found)),
		});
		return;
	}
	const picture =
		/^\/api\/orchestrator\/escalations\/(\d+)\/pictures\/(\d+)$/.exec(path);
	if (method === "GET" && picture !== null) {
		await sendPicture(
			response,
			orchestrator,
			positive(picture[1], "question"),
			positive(picture[2], "picture"),
		);
		return;
	}
	const answer = /^\/api\/orchestrator\/escalations\/(\d+)\/answer$/.exec(path);
	if (method === "POST" && answer !== null) {
		const id = positive(answer[1], "question");
		const body = record(await readJson(request));
		const text = body["text"];
		const choice = body["choice"];
		if (typeof text !== "string" || text.trim() === "") {
			throw new HttpError(400, "Choose an answer or write one.");
		}
		if (text.length > MAX_TEXT_CHARS) throw new HttpError(413, "Too long.");
		const found = findEscalation(boardOf(orchestrator), id);
		if (found === undefined) throw new HttpError(404, "No such question.");
		if (found.escalation.state !== "open") {
			throw new HttpError(
				409,
				found.escalation.state === "answered"
					? "This question has already been answered."
					: "This question was withdrawn.",
			);
		}
		if (
			choice !== undefined &&
			(typeof choice !== "string" ||
				!escalationQuickReplies(found.escalation).includes(choice))
		)
			throw new HttpError(
				400,
				"Choose one of the quick replies on this question.",
			);
		await (orchestrator as WebOrchestrator).answer(id, text, choice);
		json(response, 200, { ok: true });
		return;
	}
	throw new HttpError(404, "Not found.");
}

interface Context {
	readonly tell: WebTell;
	readonly sessions: WebSessions;
	readonly orchestrator: WebOrchestrator | undefined;
}

async function route(
	request: IncomingMessage,
	response: ServerResponse,
	context: Context,
): Promise<void> {
	const { tell, sessions } = context;
	const url = new URL(request.url ?? "/", "http://devhub.invalid");
	const method = request.method ?? "GET";
	const path = url.pathname;

	if (method === "GET" && (path === "/" || path === "/index.html")) {
		send(response, 200, "text/html", WEB_INDEX_HTML);
		return;
	}
	if (method === "GET" && path === "/app.js") {
		send(response, 200, "text/javascript", WEB_APP_JS);
		return;
	}
	if (method === "GET" && path === "/app.css") {
		send(response, 200, "text/css", WEB_APP_CSS);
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
		const body = record(await readJson(request));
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
	if (session === undefined) {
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
		sessions.end(secret as string);
		send(response, 200, "application/json", JSON.stringify({ ok: true }), {
			"set-cookie": cookieFor(request, "", 0),
		});
		return;
	}
	if (path === "/api/orchestrator" || path.startsWith("/api/orchestrator/")) {
		await orchestratorRoute(
			request,
			response,
			context.orchestrator,
			method,
			path,
		);
		return;
	}

	if (method === "GET" && path === "/api/agents") {
		const answer = await tell({ verb: "agents" });
		const rows = (answer.data as { agents?: unknown[] } | undefined)?.agents;
		json(response, 200, { agents: (rows ?? []).map(agentRow) });
		return;
	}

	const match =
		/^\/api\/agents\/([^/]+)\/(read|requests|send|interrupt|answer)$/.exec(
			path,
		);
	if (match === null) throw new HttpError(404, "Not found.");
	const agent = agentName(match[1] ?? "");
	const action = match[2];

	if (method === "GET" && action === "read") {
		const last = Math.min(
			Math.max(
				Number.parseInt(url.searchParams.get("last") ?? "20", 10) || 20,
				1,
			),
			200,
		);
		const answer = await tell({ verb: "agent-read", agent, last });
		const data = (answer.data ?? {}) as Record<string, unknown>;
		json(response, 200, {
			text: answer.message,
			status: data["status"],
			turn: data["turn"],
			requests: data["requests"],
			entries: Array.isArray(data["entries"])
				? data["entries"].map((entry: unknown) => {
						const each = record(entry);
						return {
							id: each["id"],
							kind: each["kind"],
							text: each["text"],
							truncated: each["truncated"],
						};
					})
				: [],
		});
		return;
	}
	if (method === "GET" && action === "requests") {
		const answer = await tell({ verb: "agent-requests", agent });
		const rows = (answer.data as { requests?: unknown } | undefined)?.requests;
		json(response, 200, {
			requests: Array.isArray(rows) ? rows.map(requestRow) : [],
		});
		return;
	}
	if (method === "POST" && action === "send") {
		const body = record(await readJson(request));
		const text = body["text"];
		if (typeof text !== "string" || text.trim() === "") {
			throw new HttpError(400, "Say something to send.");
		}
		if (text.length > MAX_TEXT_CHARS) throw new HttpError(413, "Too long.");
		const answer = await tell({ verb: "agent-send", agent, text });
		json(response, 200, { text: answer.message });
		return;
	}
	if (method === "POST" && action === "interrupt") {
		const answer = await tell({ verb: "agent-interrupt", agent });
		json(response, 200, { text: answer.message });
		return;
	}
	if (method === "POST" && action === "answer") {
		const body = record(await readJson(request));
		const requestId = body["request"];
		const options = body["options"];
		const text = body["text"];
		const questions = body["questions"];
		if (typeof requestId !== "string" || requestId === "") {
			throw new HttpError(400, "Which request?");
		}
		if (
			options !== undefined &&
			(!Array.isArray(options) ||
				!options.every((option) => Number.isInteger(option) && option > 0))
		) {
			throw new HttpError(400, "Options are option numbers.");
		}
		if (text !== undefined && typeof text !== "string") {
			throw new HttpError(400, "Text is a string.");
		}
		const answer = await tell({
			verb: "agent-answer",
			agent,
			request: requestId,
			options: (options as number[] | undefined) ?? [],
			...(text === undefined ? {} : { text }),
			...(questions === undefined ? {} : { questions: answerParts(questions) }),
		});
		json(response, 200, { text: answer.message });
		return;
	}
	throw new HttpError(405, "Not allowed.");
}

/**
 * A failure from `tell` as the page shows it: the command-line advice some
 * messages end with ("Run 'devhub --tell …'.") is for an Agent at a shell,
 * not for the person on the phone.
 */
export function forThePage(message: string): string {
	return message.replace(/\s*Run '(devhub )?--tell [^']*'\.?/g, "").trim();
}

export interface WebServerOptions {
	readonly host: string;
	readonly port: number;
	readonly sessions: WebSessions;
	readonly tell: WebTell;
	/** The Orchestrator's side; absent: the page says it is not there. */
	readonly orchestrator?: WebOrchestrator;
	/** What went wrong that a person should see (a refused request is not it). */
	readonly onError?: (error: unknown) => void;
}

export function startWebServer(options: WebServerOptions): Promise<WebServer> {
	const server: Server = createServer((request, response) => {
		if (!hostAllowed(request.headers.host)) {
			send(response, 421, "text/plain", "Unknown host.");
			return;
		}
		route(request, response, {
			tell: options.tell,
			sessions: options.sessions,
			orchestrator: options.orchestrator,
		}).catch((error: unknown) => {
			if (error instanceof HttpError) {
				json(response, error.status, { error: error.message });
				return;
			}
			options.onError?.(error);
			const message = forThePage(
				error instanceof Error ? error.message : String(error),
			);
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
						server.close(() => {
							done();
						});
						server.closeAllConnections();
					}),
			});
		});
	});
}
