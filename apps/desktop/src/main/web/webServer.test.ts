import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OrchestratorBoardWire } from "../../ipc/contract.js";
import type { WebConfig } from "../../model/config.js";
import type { TellCommand } from "../cli/tell/command.js";
import {
	forThePage,
	hostAllowed,
	startWebServer,
	type WebOrchestrator,
	type WebServer,
} from "./webServer.js";
import {
	CODE_MS,
	RENEW_WARNING_MS,
	SESSION_MS,
	WebSessions,
	webSessionsPath,
} from "./webSessions.js";
import { pageAddress, qrModules, showCode, webStatus } from "./webSignIn.js";

let server: WebServer | undefined;
const told: TellCommand[] = [];
let dir: string;
let sessions: WebSessions;
let cookie = "";
let board: OrchestratorBoardWire | undefined;
const answered: { id: number; markdown: string }[] = [];
let answerFails: Error | undefined;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "devhub-web-"));
	sessions = new WebSessions(webSessionsPath(dir));
	board = undefined;
	answered.length = 0;
	answerFails = undefined;
});

afterEach(async () => {
	await server?.close();
	server = undefined;
	rmSync(dir, { recursive: true, force: true });
});

function orchestrator(): WebOrchestrator {
	return {
		board: () => board,
		answer: async (id, markdown) => {
			await Promise.resolve();
			if (answerFails !== undefined) throw answerFails;
			answered.push({ id, markdown });
		},
		attachmentsRoot: join(dir, "escalations"),
	};
}

/** Signs in the way the page does, with a code the window showed. */
async function signIn(base: string): Promise<Response> {
	const { code } = sessions.mintCode();
	return fetch(`${base}/api/signin`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ code }),
	});
}

async function start(): Promise<string> {
	told.length = 0;
	server = await startWebServer({
		host: "127.0.0.1",
		port: 0,
		sessions,
		orchestrator: orchestrator(),
		tell: async (command) => {
			told.push(command);
			if (command.verb === "agents") {
				return {
					message: "",
					data: {
						agents: [
							{
								id: "A1",
								name: "one",
								status: "running",
								workspace: "w",
								secret: "not shown",
								state: {},
							},
						],
					},
				};
			}
			if (command.verb === "agent-read") {
				return {
					message: "> hi\n-- one: waiting, turn 2; cursor e1",
					data: {
						status: "waiting",
						turn: 2,
						requests: 1,
						entries: [
							{
								id: "e1",
								kind: "user",
								text: "> hi",
								truncated: false,
								length: 4,
							},
						],
					},
				};
			}
			if (command.verb === "agent-requests") {
				return {
					message: "",
					data: {
						requests: [
							{
								id: "R2",
								kind: "tool",
								answerable: false,
								text: "R2  a permission prompt: Bash: ls\n  (answer in DevHub)",
							},
						],
					},
				};
			}
			if (command.verb === "agent-interrupt") {
				throw new Error(
					"one has no turn to stop. Run 'devhub --tell agent status A1'.",
				);
			}
			return { message: "ok", data: {} };
		},
	});
	const base = `http://127.0.0.1:${String(server.port)}`;
	const signedIn = await signIn(base);
	cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	auth.cookie = cookie;
	jsonHeaders.cookie = cookie;
	return base;
}

const auth: Record<string, string> = {};
const jsonHeaders: Record<string, string> = {
	"content-type": "application/json",
};

describe("web server", () => {
	it("serves the page to anyone but data only to a phone signed in", async () => {
		const base = await start();
		expect((await fetch(`${base}/`)).status).toBe(200);
		const none = await fetch(`${base}/api/agents`);
		expect(none.status).toBe(401);
		expect(await none.json()).toEqual({
			error: "Sign in by scanning the QR code in DevHub.",
		});
		const wrong = await fetch(`${base}/api/agents`, {
			headers: { cookie: "devhub_web=wrong" },
		});
		expect(wrong.status).toBe(401);
		expect(await wrong.json()).toEqual({
			error: "Your sign-in has ended. Scan a new QR code in DevHub.",
		});
		// The token of before is gone: a bearer header signs nobody in.
		expect(
			(
				await fetch(`${base}/api/agents`, {
					headers: { authorization: `Bearer ${cookie.split("=")[1] ?? ""}` },
				})
			).status,
		).toBe(401);
		expect(told).toEqual([]);
	});

	it("lists agents without their whole record", async () => {
		const base = await start();
		const body = (await (
			await fetch(`${base}/api/agents`, { headers: auth })
		).json()) as { agents: Record<string, unknown>[] };
		expect(body.agents[0]).toMatchObject({ id: "A1", name: "one" });
		expect(body.agents[0]).not.toHaveProperty("secret");
	});

	it("signs in once per code, with an HttpOnly strict cookie for a week", async () => {
		const base = await start();
		const { code } = sessions.mintCode();
		const redeem = () =>
			fetch(`${base}/api/signin`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ code }),
			});
		const good = await redeem();
		expect(good.status).toBe(200);
		const set = good.headers.get("set-cookie") ?? "";
		expect(set).toContain("HttpOnly");
		expect(set).toContain("SameSite=Strict");
		const age = Number(/Max-Age=(\d+)/.exec(set)?.[1]);
		expect(age).toBeGreaterThan(SESSION_MS / 1000 - 5);
		expect(age).toBeLessThanOrEqual(SESSION_MS / 1000);
		const again = await redeem();
		expect(again.status).toBe(401);
		expect(await again.json()).toEqual({
			error:
				"This QR code has expired or was already used. Show a new one in DevHub.",
		});
		const mine = set.split(";")[0] ?? "";
		const session = (await (
			await fetch(`${base}/api/session`, { headers: { cookie: mine } })
		).json()) as { expiresAt: number; warnAt: number };
		expect(session.warnAt).toBe(session.expiresAt - RENEW_WARNING_MS);
	});

	it("refuses a code that is made up, missing or not a string", async () => {
		const base = await start();
		const post = (body: unknown) =>
			fetch(`${base}/api/signin`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		expect((await post({ code: "made-up" })).status).toBe(401);
		expect((await post({})).status).toBe(400);
		expect((await post({ code: 7 })).status).toBe(400);
	});

	it("signs a phone out, and that cookie no longer works", async () => {
		const base = await start();
		const out = await fetch(`${base}/api/signout`, {
			method: "POST",
			headers: jsonHeaders,
			body: "{}",
		});
		expect(out.status).toBe(200);
		expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
		expect((await fetch(`${base}/api/agents`, { headers: auth })).status).toBe(
			401,
		);
	});

	it("maps send, interrupt and answer to one fixed verb each", async () => {
		const base = await start();
		await fetch(`${base}/api/agents/A1/send`, {
			method: "POST",
			headers: jsonHeaders,
			body: JSON.stringify({ text: "hi" }),
		});
		await fetch(`${base}/api/agents/A1/interrupt`, {
			method: "POST",
			headers: jsonHeaders,
			body: "{}",
		});
		await fetch(`${base}/api/agents/A1/answer`, {
			method: "POST",
			headers: jsonHeaders,
			body: JSON.stringify({ request: "r1", options: [2] }),
		});
		expect(told.map((command) => command.verb)).toEqual([
			"agent-send",
			"agent-interrupt",
			"agent-answer",
		]);
	});

	it("refuses bad bodies, other verbs and another origin", async () => {
		const base = await start();
		const post = (
			path: string,
			body: string,
			headers: Record<string, string> = jsonHeaders,
		) => fetch(`${base}${path}`, { method: "POST", headers, body });
		expect((await post("/api/agents/A1/send", "{}")).status).toBe(400);
		expect((await post("/api/agents/A1/stop", "{}")).status).toBe(404);
		expect(
			(
				await post("/api/agents/A1/send", '{"text":"x"}', {
					...jsonHeaders,
					origin: "http://evil.example",
				})
			).status,
		).toBe(403);
		expect(
			(
				await post("/api/agents/A1/send", '{"text":"x"}', {
					...auth,
					"content-type": "text/plain",
				})
			).status,
		).toBe(415);
		expect(told).toEqual([]);
	});

	it("gives the page an Agent's entries and requests as data", async () => {
		const base = await start();
		const read = (await (
			await fetch(`${base}/api/agents/A1/read?last=5`, { headers: auth })
		).json()) as Record<string, unknown>;
		expect(read).toMatchObject({
			status: "waiting",
			entries: [{ id: "e1", kind: "user", text: "> hi", truncated: false }],
		});
		const open = (await (
			await fetch(`${base}/api/agents/A1/requests`, { headers: auth })
		).json()) as Record<string, unknown>;
		expect(open).toEqual({
			requests: [
				{
					id: "R2",
					kind: "tool",
					answerable: false,
					questions: [],
					summary: "Bash: ls",
				},
			],
		});
	});

	it("answers each question of a request by number", async () => {
		const base = await start();
		const answer = (body: unknown) =>
			fetch(`${base}/api/agents/A1/answer`, {
				method: "POST",
				headers: jsonHeaders,
				body: JSON.stringify(body),
			});
		const good = await answer({
			request: "R1",
			questions: [
				{ question: 1, options: [2] },
				{ question: 2, options: [], text: "my own" },
			],
		});
		expect(good.status).toBe(200);
		expect(told.at(-1)).toEqual({
			verb: "agent-answer",
			agent: "A1",
			request: "R1",
			options: [],
			questions: [
				{ question: "1", options: [2] },
				{ question: "2", options: [], text: "my own" },
			],
		});
		const unanswered = await answer({
			request: "R1",
			questions: [{ question: 1, options: [] }],
		});
		expect(unanswered.status).toBe(400);
		expect(await unanswered.json()).toEqual({
			error: "Every question needs an answer.",
		});
		expect(
			(await answer({ request: "R1", questions: [{ question: "x" }] })).status,
		).toBe(400);
		expect((await answer({ request: "R1", questions: [] })).status).toBe(400);
	});

	it("sends a failure to the page without the command-line advice", async () => {
		const base = await start();
		const failed = await fetch(`${base}/api/agents/A1/interrupt`, {
			method: "POST",
			headers: jsonHeaders,
			body: "{}",
		});
		expect(failed.status).toBe(500);
		expect(await failed.json()).toEqual({ error: "one has no turn to stop." });
		expect(
			forThePage(
				"web-ui has no open request R1. Run 'devhub --tell agent requests A7'.",
			),
		).toBe("web-ui has no open request R1.");
	});

	it("refuses a Host that is a foreign name", async () => {
		expect(hostAllowed("evil.example")).toBe(false);
		expect(hostAllowed("evil.example:8787")).toBe(false);
		expect(hostAllowed(undefined)).toBe(false);
		expect(hostAllowed("localhost:8787")).toBe(true);
		expect(hostAllowed("100.64.1.2:8787")).toBe(true);
		expect(hostAllowed("[::1]:8787")).toBe(true);
		expect(hostAllowed("box.tail1234.ts.net")).toBe(true);
	});
});

describe("the Orchestrator on the page", () => {
	const PICTURES = "## 添付";
	function escalation(id: number, extra: Record<string, unknown> = {}) {
		return {
			id,
			taskId: 49,
			title: `Question ${String(id)}`,
			state: "open",
			question: { markdown: "Body **bold**", at: id, options: ["A", "B"] },
			links: ["https://example.com/pr/1"],
			linkLabels: { "https://example.com/pr/1": "PR" },
			createdAt: id,
			...extra,
		};
	}
	function task(escalations: unknown[], extra: Record<string, unknown> = {}) {
		return {
			id: 49,
			title: "Web UI",
			status: "answer",
			links: [],
			agents: [
				{ agentId: "A1", name: "worker", live: true, status: "working" },
			],
			escalations,
			...extra,
		};
	}
	function boardOf(tasks: unknown[]): OrchestratorBoardWire {
		return {
			orchestratorAgentId: "O1",
			mode: "full",
			paused: false,
			answer: tasks,
			inProgress: [],
			waiting: [],
		} as unknown as OrchestratorBoardWire;
	}

	it("says it is not running before DevHub has an Orchestrator", async () => {
		const base = await start();
		const body = (await (
			await fetch(`${base}/api/orchestrator`, { headers: auth })
		).json()) as Record<string, unknown>;
		expect(body).toEqual({ running: false });
		const detail = await fetch(`${base}/api/orchestrator/tasks/1`, {
			headers: auth,
		});
		expect(detail.status).toBe(503);
		expect(await detail.json()).toEqual({
			error: "DevHub's Orchestrator has not started yet.",
		});
	});

	it("lists the open questions with the window's choices and pictures by number", async () => {
		const folder = join(dir, "escalations", "7");
		board = boardOf([
			task([
				escalation(7, {
					recommendation: { text: "Merge it", reversible: true },
					review: true,
					question: {
						markdown: `Look at this\n\n${PICTURES}\n\n*shot.png*\n\n![shot.png](<${join(folder, "1-shot.png")}>)`,
						at: 7,
					},
				}),
				escalation(3, { state: "answered" }),
			]),
		]);
		const base = await start();
		const body = (await (
			await fetch(`${base}/api/orchestrator`, { headers: auth })
		).json()) as {
			questions: Record<string, unknown>[];
			lanes: Record<string, Record<string, unknown>[]>;
		};
		expect(body.questions).toHaveLength(1);
		expect(body.questions[0]).toMatchObject({
			id: 7,
			taskId: 49,
			taskTitle: "Web UI",
			body: "Look at this",
			options: ["はい (推奨どおり)"],
			review: true,
			pictures: [{ n: 1, name: "shot.png", caption: null }],
			recommendation: { text: "Merge it", reversible: true },
		});
		expect(body.lanes["answer"]?.[0]).toMatchObject({
			id: 49,
			questions: 1,
			agents: [{ id: "A1", name: "worker", live: true }],
		});
	});

	it("answers an open question by the window's door, once", async () => {
		board = boardOf([
			task([escalation(7), escalation(8, { state: "answered" })]),
		]);
		const base = await start();
		const answer = (id: number, body: unknown) =>
			fetch(`${base}/api/orchestrator/escalations/${String(id)}/answer`, {
				method: "POST",
				headers: jsonHeaders,
				body: JSON.stringify(body),
			});
		expect((await answer(7, { text: "A\n\nand a note" })).status).toBe(200);
		expect(answered).toEqual([{ id: 7, markdown: "A\n\nand a note" }]);
		const empty = await answer(7, { text: "  " });
		expect(empty.status).toBe(400);
		expect(await empty.json()).toEqual({
			error: "Choose an answer or write one.",
		});
		const done = await answer(8, { text: "B" });
		expect(done.status).toBe(409);
		expect(await done.json()).toEqual({
			error: "This question has already been answered.",
		});
		expect((await answer(99, { text: "B" })).status).toBe(404);
		expect(answered).toHaveLength(1);
	});

	it("says why an answer DevHub refused was not taken", async () => {
		board = boardOf([task([escalation(7)])]);
		answerFails = new Error("escalation 7 is no longer open");
		const base = await start();
		const failed = await fetch(
			`${base}/api/orchestrator/escalations/7/answer`,
			{
				method: "POST",
				headers: jsonHeaders,
				body: JSON.stringify({ text: "A" }),
			},
		);
		expect(failed.status).toBe(500);
		expect(await failed.json()).toEqual({
			error: "escalation 7 is no longer open",
		});
	});

	it("serves a question's picture from its own folder and nothing else", async () => {
		const folder = join(dir, "escalations", "7");
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "1-shot.png"), Buffer.from([137, 80, 78, 71]));
		mkdirSync(join(dir, "escalations", "8"), { recursive: true });
		const outside = join(dir, "secret.png");
		writeFileSync(outside, "secret");
		const section = (path: string) =>
			`Q\n\n${PICTURES}\n\n*shot.png*\n\n![shot.png](<${path}>)`;
		board = boardOf([
			task([
				escalation(7, {
					question: { markdown: section(join(folder, "1-shot.png")), at: 1 },
				}),
				escalation(8, { question: { markdown: section(outside), at: 2 } }),
				escalation(9, {
					question: { markdown: section(join(dir, "gone.png")), at: 3 },
				}),
			]),
		]);
		const base = await start();
		const picture = (id: number, n = 1) =>
			fetch(
				`${base}/api/orchestrator/escalations/${String(id)}/pictures/${String(n)}`,
				{ headers: auth },
			);
		const good = await picture(7);
		expect(good.status).toBe(200);
		expect(good.headers.get("content-type")).toBe("image/png");
		expect((await picture(8)).status).toBe(403);
		expect((await picture(9)).status).toBe(404);
		expect((await picture(7, 2)).status).toBe(404);
		expect(
			(await fetch(`${base}/api/orchestrator/escalations/7/pictures/1`)).status,
		).toBe(401);
	});

	it("opens a task with its past questions", async () => {
		board = boardOf([
			task([
				escalation(7),
				escalation(3, {
					state: "answered",
					answer: { markdown: "yes", at: 4 },
				}),
				escalation(5, { state: "waiting" }),
			]),
		]);
		const base = await start();
		const body = (await (
			await fetch(`${base}/api/orchestrator/tasks/49`, { headers: auth })
		).json()) as { escalations: Record<string, unknown>[] };
		expect(body.escalations.map((each) => each["id"])).toEqual([7, 3]);
		expect(body.escalations[1]).toMatchObject({
			answer: { text: "yes", by: null },
		});
		expect(
			(await fetch(`${base}/api/orchestrator/tasks/50`, { headers: auth }))
				.status,
		).toBe(404);
	});
});

describe("web sessions", () => {
	it("outlive a restart, and end after a week", () => {
		let now = 1_000_000;
		const path = webSessionsPath(dir);
		const first = new WebSessions(path, () => now);
		const { code } = first.mintCode();
		const signedIn = first.redeem(code);
		expect(signedIn).toBeDefined();
		if (process.platform !== "win32") {
			expect(statSync(path).mode & 0o777).toBe(0o600);
		}
		const secret = signedIn?.secret ?? "";
		// The file keeps a hash, not the secret.
		const restarted = new WebSessions(path, () => now);
		expect(restarted.check(secret)?.expiresAt).toBe(now + SESSION_MS);
		now += SESSION_MS - 1;
		expect(restarted.check(secret)).toBeDefined();
		now += 1;
		expect(restarted.check(secret)).toBeUndefined();
		expect(restarted.list()).toEqual([]);
	});

	it("takes a code once and only for a few minutes", () => {
		let now = 0;
		const store = new WebSessions(webSessionsPath(dir), () => now);
		const late = store.mintCode();
		now += CODE_MS;
		expect(store.redeem(late.code)).toBeUndefined();
		const once = store.mintCode();
		expect(store.redeem(once.code)).toBeDefined();
		expect(store.redeem(once.code)).toBeUndefined();
	});

	it("signs every phone out", () => {
		const store = new WebSessions(webSessionsPath(dir));
		const a = store.redeem(store.mintCode().code)?.secret ?? "";
		const b = store.redeem(store.mintCode().code)?.secret ?? "";
		const waiting = store.mintCode();
		store.endAll();
		expect(store.check(a)).toBeUndefined();
		expect(store.check(b)).toBeUndefined();
		expect(store.redeem(waiting.code)).toBeUndefined();
	});

	it("says so when its file is broken, and starts with nobody signed in", () => {
		const path = webSessionsPath(dir);
		writeFileSync(path, "{not json");
		const store = new WebSessions(path);
		expect(store.problem).toBe(
			"サインイン情報のファイルが壊れていたため、すべてサインアウトしました。",
		);
		expect(store.list()).toEqual([]);
	});
});

describe("Settings → Phone", () => {
	const config: WebConfig = { enabled: true, host: "127.0.0.1", port: 8787 };
	const listening = { host: "127.0.0.1", port: 8787 };

	it("opens [web] url when set, and warns that the loopback is not a phone's", () => {
		expect(
			pageAddress({ ...config, url: "https://box.tail.ts.net/" }, listening),
		).toEqual({ url: "https://box.tail.ts.net" });
		const local = pageAddress(config, listening);
		expect(local.url).toBe("http://127.0.0.1:8787");
		expect(local.warning).toContain("[web] url");
		expect(pageAddress(config, { host: "100.64.1.2", port: 8787 })).toEqual({
			url: "http://100.64.1.2:8787",
		});
	});

	it("shows a code that signs in, as a square QR code", () => {
		const store = new WebSessions(webSessionsPath(dir));
		const shown = showCode({
			config: { ...config, url: "https://box.tail.ts.net" },
			listening,
			sessions: store,
		});
		expect(shown.ok).toBe(true);
		if (!shown.ok) return;
		const code = /#signin=(.+)$/.exec(shown.value.url)?.[1] ?? "";
		expect(shown.value.url.startsWith("https://box.tail.ts.net/#signin=")).toBe(
			true,
		);
		expect(store.redeem(code)).toBeDefined();
		const size = shown.value.modules.length;
		expect(size).toBeGreaterThanOrEqual(21);
		expect(shown.value.modules.every((row) => row.length === size)).toBe(true);
		expect(qrModules("x")[0]?.slice(0, 7)).toBe("1111111");
	});

	it("says why no code can be shown", () => {
		expect(showCode({ config: { ...config, enabled: false } })).toEqual({
			ok: false,
			reason:
				"The page for a phone is off. Set `[web] enabled = true` in settings.toml and restart DevHub.",
		});
		expect(
			showCode({
				config,
				problem: "The page for a phone did not start: EADDRINUSE",
			}),
		).toEqual({
			ok: false,
			reason: "The page for a phone did not start: EADDRINUSE",
		});
		expect(webStatus({ config })).toEqual({
			enabled: true,
			problem: "The page for a phone is not running.",
			sessions: [],
		});
	});
});
