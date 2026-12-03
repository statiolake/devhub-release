// @vitest-environment jsdom

/**
 * The phone's page, run in a DOM against a fake server: what it shows, what
 * it sends, and — the point of most of these — that a failure is shown
 * where the person looks, and what they had written or chosen is kept.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WEB_APP_JS, WEB_INDEX_HTML } from "./webPage.js";

interface Reply {
	readonly status?: number;
	readonly body?: unknown;
	/** Not JSON: what a proxy in front of DevHub might send. */
	readonly raw?: string;
	/** The network itself fails. */
	readonly offline?: boolean;
}

type Handler = (body: unknown) => Reply;

let routes: Record<string, Handler>;
let posted: { path: string; body: unknown }[];

function fakeFetch(path: string, init?: { method?: string; body?: string }) {
	const method = init?.method ?? "GET";
	const body =
		init?.body === undefined ? undefined : (JSON.parse(init.body) as unknown);
	if (method === "POST") posted.push({ path, body });
	const handler = routes[`${method} ${path.split("?")[0] ?? ""}`];
	const reply: Reply = handler
		? handler(body)
		: { status: 404, body: { error: "Not found." } };
	if (reply.offline) return Promise.reject(new TypeError("Failed to fetch"));
	const status = reply.status ?? 200;
	return Promise.resolve({
		ok: status >= 200 && status < 300,
		status,
		statusText: status === 502 ? "Bad Gateway" : "",
		json: () =>
			reply.raw === undefined
				? Promise.resolve(reply.body)
				: Promise.reject(new SyntaxError("Unexpected token <")),
	});
}

const AGENTS = [
	{
		id: "A2",
		name: "notes",
		status: "idle",
		workspace: "Scratch",
		requests: 0,
		unread: 0,
		since: null,
		failed: false,
	},
	{
		id: "A3",
		name: "builder",
		status: "working",
		workspace: "devhub",
		activity: "Running tests",
		requests: 0,
		unread: 0,
		since: null,
		failed: false,
	},
	{
		id: "A7",
		name: "asker",
		status: "waiting",
		workspace: "devhub",
		requests: 1,
		unread: 2,
		since: null,
		failed: false,
	},
];

const QUESTION = {
	id: "R1",
	kind: "question",
	answerable: true,
	summary: "question",
	questions: [
		{
			index: 1,
			id: "q1",
			header: "Layout",
			text: "Where does the answer go?",
			multiSelect: false,
			allowsOther: true,
			options: [
				{ n: 1, label: "On top", description: "Seen first." },
				{ n: 2, label: "Below", description: "In order." },
			],
		},
	],
};

const PERMISSION = {
	id: "R2",
	kind: "tool",
	answerable: false,
	summary: "Bash: rm -rf node_modules",
	questions: [],
};

const HOUR = 60 * 60 * 1000;
let sessionEnds: number;

const ESCALATION = {
	id: 143,
	taskId: 49,
	taskTitle: "Web UI for a phone",
	title: "Is the reworked page done?",
	state: "open",
	review: true,
	byDevhub: false,
	at: 0,
	body: "## What changed\n\n- a list **by need**\n- answers kept\n\nRun \x60pnpm test\x60.",
	options: ["はい (推奨どおり)", "Not yet"],
	recommendation: {
		text: "Merge it",
		option: null,
		reversible: true,
		undo: "Reopen",
	},
	links: [{ url: "https://example.com/pull/34", label: "PR #34" }],
	pictures: [{ n: 1, name: "after.png", caption: "After" }],
	answer: null,
};

const ORCH = {
	running: true,
	orchestratorAgentId: "O1",
	mode: "full",
	paused: false,
	questions: [ESCALATION],
	lanes: {
		answer: [
			{
				id: 49,
				title: "Web UI for a phone",
				status: "answer",
				needsAction: null,
				questions: 1,
				agents: [{ id: "A7", name: "asker", live: true, status: "waiting" }],
			},
		],
		inProgress: [
			{
				id: 50,
				title: "Other work",
				status: "in_progress",
				needsAction: null,
				questions: 0,
				agents: [],
			},
		],
		waiting: [],
	},
};

function standardRoutes(): Record<string, Handler> {
	return {
		"GET /api/session": () => ({
			body: { expiresAt: sessionEnds, warnAt: sessionEnds - 24 * HOUR },
		}),
		"GET /api/orchestrator": () => ({ body: ORCH }),
		"GET /api/orchestrator/tasks/49": () => ({
			body: {
				task: ORCH.lanes.answer[0],
				links: [],
				escalations: [
					ESCALATION,
					{
						...ESCALATION,
						id: 120,
						state: "answered",
						title: "Earlier question",
						answer: { text: "Yes, go on", at: 0, by: null },
					},
				],
			},
		}),
		"GET /api/agents": () => ({ body: { agents: AGENTS } }),
		"GET /api/agents/A7/read": () => ({
			body: {
				status: "waiting",
				entries: [
					{ id: "e1", kind: "user", text: "> hello" },
					{ id: "e2", kind: "assistant", text: "One question first." },
				],
			},
		}),
		"GET /api/agents/A7/requests": () => ({
			body: { requests: [QUESTION, PERMISSION] },
		}),
	};
}

const $ = (selector: string) => document.querySelector(selector);
const $$ = (selector: string) => [...document.querySelectorAll(selector)];

/** Let the page's fetches and their `.json()` settle. */
async function settle(): Promise<void> {
	for (let i = 0; i < 30; i++) await Promise.resolve();
}

async function boot(hash = ""): Promise<void> {
	const body = /<body>([\s\S]*)<\/body>/.exec(WEB_INDEX_HTML)?.[1] ?? "";
	document.body.innerHTML = body.replace(/<script[^>]*><\/script>/, "");
	window.history.replaceState(null, "", `/${hash}`);
	new Function(WEB_APP_JS)();
	await settle();
}

async function openAsker(): Promise<void> {
	await boot();
	($('[data-agent="A7"]') as HTMLButtonElement).click();
	await settle();
}

beforeEach(() => {
	sessionEnds = Date.now() + 6 * 24 * HOUR;
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	routes = standardRoutes();
	posted = [];
	vi.stubGlobal("fetch", vi.fn(fakeFetch));
	window.scrollTo = () => undefined;
});

afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("the Agents", () => {
	it("puts the ones waiting on the person first, with what they ask", async () => {
		await boot();
		expect(
			$$(".section-title").map((node) => node.firstChild?.textContent),
		).toEqual(["Needs you", "Working", "Idle"]);
		const first = $(".list .agent") as HTMLElement;
		expect(first.dataset["agent"]).toBe("A7");
		expect(first.textContent).toContain("1 question");
		expect(first.textContent).toContain("2 new");
		expect($("#banner")?.hasAttribute("hidden")).toBe(true);
		expect(($("#back") as HTMLElement).hidden).toBe(true);
	});

	it("keeps the list and says why when a poll cannot reach DevHub", async () => {
		await boot();
		routes["GET /api/agents"] = () => ({ offline: true });
		await vi.advanceTimersByTimeAsync(4000);
		await settle();
		const banner = $("#banner") as HTMLElement;
		expect(banner.hidden).toBe(false);
		expect(banner.textContent).toContain("Not connected");
		expect(banner.textContent).toContain("Can't reach DevHub");
		expect(banner.textContent).toMatch(/Showing what was there at/);
		expect($$(".agent")).toHaveLength(3);

		routes = standardRoutes();
		(banner.querySelector("button") as HTMLButtonElement).click();
		await settle();
		expect(banner.hidden).toBe(true);
	});

	it("names a proxy's error page instead of failing to read it", async () => {
		routes["GET /api/agents"] = () => ({ status: 502, raw: "<html>" });
		await boot();
		const banner = $("#banner") as HTMLElement;
		expect(banner.hidden).toBe(false);
		expect(banner.textContent).toContain("DevHub answered 502 Bad Gateway.");
		expect(banner.textContent).toContain("Nothing could be loaded yet.");
	});

	it("says how to sign in again when the sign-in has ended", async () => {
		routes["GET /api/session"] = () => ({
			status: 401,
			body: { error: "Your sign-in has ended. Scan a new QR code in DevHub." },
		});
		await boot();
		expect($(".signin")).not.toBeNull();
		expect($(".signin .inline-error")?.textContent).toBe(
			"Your sign-in has ended. Scan a new QR code in DevHub.",
		);
		expect($(".signin")?.textContent).toContain("Settings → General → Phone");
		expect($('input[name="token"]')).toBeNull();
		expect(($("#banner") as HTMLElement).hidden).toBe(true);
		expect(($("#tabs") as HTMLElement).hidden).toBe(true);
	});
});

describe("signing in", () => {
	it("redeems the code a QR code carried, cleans the address and shows the Agents", async () => {
		routes["POST /api/signin"] = () => ({
			body: { expiresAt: sessionEnds },
		});
		await boot("#signin=abc");
		expect(posted).toEqual([{ path: "/api/signin", body: { code: "abc" } }]);
		expect(window.location.hash).toBe("");
		expect($$(".agent")).toHaveLength(3);
		expect($("#toast")?.textContent).toBe("Signed in");
	});

	it("says why a code was not taken, and what to do", async () => {
		routes["POST /api/signin"] = () => ({
			status: 401,
			body: {
				error:
					"This QR code has expired or was already used. Show a new one in DevHub.",
			},
		});
		await boot("#signin=old");
		expect($(".signin .inline-error")?.textContent).toBe(
			"Not signed in: This QR code has expired or was already used. Show a new one in DevHub.",
		);
		expect(window.location.hash).toBe("");
	});

	it("says it cannot reach DevHub when signing in fails on the network", async () => {
		routes["POST /api/signin"] = () => ({ offline: true });
		await boot("#signin=abc");
		expect($(".signin .inline-error")?.textContent).toContain(
			"Can't reach DevHub",
		);
	});

	it("warns within the sign-in's last day, and says how to renew it", async () => {
		sessionEnds = Date.now() + 5 * HOUR + 10 * 60 * 1000;
		await boot();
		const notice = $("#notice") as HTMLElement;
		expect(notice.hidden).toBe(false);
		expect(notice.textContent).toContain("Sign-in ends in 5 hours");
		expect(notice.textContent).toContain("Show QR code");
	});

	it("says nothing about the sign-in while more than a day is left", async () => {
		await boot();
		expect(($("#notice") as HTMLElement).hidden).toBe(true);
		expect($(".footer")?.textContent).toContain("Signed in until");
	});

	it("signs out, and says so", async () => {
		routes["POST /api/signout"] = () => ({ body: { ok: true } });
		await boot();
		($(".footer button") as HTMLButtonElement).click();
		await settle();
		expect(posted).toEqual([{ path: "/api/signout", body: {} }]);
		expect($(".signin .inline-error")?.textContent).toContain("Signed out.");
	});

	it("keeps the page and says why when signing out fails", async () => {
		routes["POST /api/signout"] = () => ({ offline: true });
		await boot();
		($(".footer button") as HTMLButtonElement).click();
		await settle();
		expect($(".signin")).toBeNull();
		expect($("#banner")?.textContent).toContain("Not signed out");
	});
});

describe("the Orchestrator", () => {
	async function openOrch(): Promise<void> {
		await boot();
		($('#tabs [data-tab="orch"]') as HTMLButtonElement).click();
		await settle();
	}

	it("counts what waits on the person on each tab", async () => {
		await boot();
		expect($("#badge-orch")?.textContent).toBe("1");
		expect($("#badge-agents")?.textContent).toBe("1");
	});

	it("shows the questions first, with their task, pictures, links and recommendation", async () => {
		await openOrch();
		expect($("#title")?.textContent).toBe("Orchestrator");
		const card = $('.question[data-escalation="143"]') as HTMLElement;
		expect(card.textContent).toContain("%49 · Web UI for a phone");
		expect(card.querySelector("h3")?.textContent).toBe(
			"Is the reworked page done?",
		);
		expect(card.querySelector(".md h4")?.textContent).toBe("What changed");
		expect(card.querySelector(".md li strong")?.textContent).toBe("by need");
		expect(card.querySelector(".md code")?.textContent).toBe("pnpm test");
		expect(card.querySelector(".md")?.innerHTML).not.toContain("<script");
		expect(
			(card.querySelector(".pictures img") as HTMLImageElement).getAttribute(
				"src",
			),
		).toBe("/api/orchestrator/escalations/143/pictures/1");
		expect(card.querySelector(".links a")?.textContent).toContain("PR #34");
		expect(card.querySelector(".recommend")?.textContent).toContain("Merge it");
		expect(
			$$(".section-title").map((node) => node.firstChild?.textContent),
		).toEqual(["Questions for you", "Needs your answer", "In progress"]);
	});

	it("draws Markdown as text, never as HTML", async () => {
		routes["GET /api/orchestrator"] = () => ({
			body: {
				...ORCH,
				questions: [
					{
						...ESCALATION,
						body: '<img src=x onerror="alert(1)"> [x](javascript:alert(1))',
					},
				],
			},
		});
		await openOrch();
		const md = $(".question .md") as HTMLElement;
		expect(md.querySelector("img")).toBeNull();
		expect(md.querySelector("a")).toBeNull();
		expect(md.textContent).toContain("<img src=x");
	});

	it("sends the choice and a note, the way the window answers", async () => {
		routes["POST /api/orchestrator/escalations/143/answer"] = () => ({
			body: { ok: true },
		});
		await openOrch();
		const card = $('.question[data-escalation="143"]') as HTMLElement;
		const submit = card.querySelector(".primary") as HTMLButtonElement;
		expect(submit.disabled).toBe(true);
		(card.querySelectorAll("input[type=radio]")[0] as HTMLInputElement).click();
		const note = card.querySelector("textarea") as HTMLTextAreaElement;
		note.value = "Looks good on my phone";
		note.dispatchEvent(new Event("input"));
		(card.querySelector("form") as HTMLFormElement).requestSubmit();
		await settle();
		expect(posted).toEqual([
			{
				path: "/api/orchestrator/escalations/143/answer",
				body: {
					text: "はい (推奨どおり)\n\nLooks good on my phone",
					choice: "はい (推奨どおり)",
				},
			},
		]);
		expect($("#toast")?.textContent).toBe("Answer sent");
	});

	it("says why an answer was not taken and keeps what was chosen and written", async () => {
		routes["POST /api/orchestrator/escalations/143/answer"] = () => ({
			status: 409,
			body: { error: "This question has already been answered." },
		});
		await openOrch();
		const card = $('.question[data-escalation="143"]') as HTMLElement;
		(card.querySelectorAll("input[type=radio]")[1] as HTMLInputElement).click();
		const note = card.querySelector("textarea") as HTMLTextAreaElement;
		note.value = "why";
		note.dispatchEvent(new Event("input"));
		(card.querySelector("form") as HTMLFormElement).requestSubmit();
		await settle();
		const error = card.querySelector(".inline-error") as HTMLElement;
		expect(error.hidden).toBe(false);
		expect(error.textContent).toBe(
			"The answer was not sent: This question has already been answered.",
		);
		expect(
			(card.querySelectorAll("input[type=radio]")[1] as HTMLInputElement)
				.checked,
		).toBe(true);
		expect(note.value).toBe("why");
		expect((card.querySelector(".primary") as HTMLButtonElement).disabled).toBe(
			false,
		);
	});

	it("keeps a half-written answer through a poll", async () => {
		await openOrch();
		const note = $(".question textarea") as HTMLTextAreaElement;
		note.value = "half";
		note.dispatchEvent(new Event("input"));
		await vi.advanceTimersByTimeAsync(4000);
		await settle();
		expect($(".question textarea")).toBe(note);
		expect(note.value).toBe("half");
	});

	it("keeps the questions and says why when a poll fails", async () => {
		await openOrch();
		routes["GET /api/orchestrator"] = () => ({ offline: true });
		await vi.advanceTimersByTimeAsync(4000);
		await settle();
		expect($("#banner")?.textContent).toContain("Not connected");
		expect($(".question")).not.toBeNull();
	});

	it("says so when DevHub's Orchestrator has not started", async () => {
		routes["GET /api/orchestrator"] = () => ({ body: { running: false } });
		await openOrch();
		expect($("main")?.textContent).toContain(
			"DevHub's Orchestrator has not started.",
		);
	});

	it("opens a task: its agents and its open questions", async () => {
		await openOrch();
		($('[data-task="49"]') as HTMLButtonElement).click();
		await settle();
		expect($("#title")?.textContent).toBe("%49 Web UI for a phone");
		expect(($("#back") as HTMLElement).hidden).toBe(false);
		expect(($("#tabs") as HTMLElement).hidden).toBe(true);
		expect($("main")?.textContent).not.toMatch(/null|undefined/);
		expect($('.question[data-escalation="143"]')).not.toBeNull();
		($('[data-agent="A7"]') as HTMLButtonElement).click();
		await settle();
		expect($("#title")?.textContent).toBe("asker");
		($("#back") as HTMLButtonElement).click();
		await settle();
		expect($("#title")?.textContent).toBe("Orchestrator");
	});

	it("says so when a task cannot be read", async () => {
		routes["GET /api/orchestrator/tasks/49"] = () => ({
			status: 404,
			body: { error: "No such task." },
		});
		await openOrch();
		($('[data-task="49"]') as HTMLButtonElement).click();
		await settle();
		expect($("#banner")?.textContent).toContain("No such task.");
		expect($(".skeleton")).toBeNull();
	});
});

describe("one Agent", () => {
	it("offers a question's options to tap, and sends the one picked", async () => {
		routes["POST /api/agents/A7/answer"] = () => ({
			body: { text: "Answered." },
		});
		await openAsker();
		const card = $('.card.ask[data-request="R1"]') as HTMLElement;
		expect(card.textContent).toContain("Where does the answer go?");
		const submit = card.querySelector(".primary") as HTMLButtonElement;
		expect(submit.disabled).toBe(true);
		(card.querySelectorAll("input[type=radio]")[1] as HTMLInputElement).click();
		expect(submit.disabled).toBe(false);
		(card.querySelector("form") as HTMLFormElement).requestSubmit();
		await settle();
		expect(posted).toEqual([
			{
				path: "/api/agents/A7/answer",
				body: { request: "R1", questions: [{ question: 1, options: [2] }] },
			},
		]);
		expect($("#toast")?.textContent).toBe("Answer sent");
	});

	it("shows why an answer was not sent and keeps the choice", async () => {
		routes["POST /api/agents/A7/answer"] = () => ({
			status: 500,
			body: { error: "asker has no open request R1." },
		});
		await openAsker();
		const card = $('.card.ask[data-request="R1"]') as HTMLElement;
		(card.querySelectorAll("input[type=radio]")[0] as HTMLInputElement).click();
		(card.querySelector("form") as HTMLFormElement).requestSubmit();
		await settle();
		const error = card.querySelector(".inline-error") as HTMLElement;
		expect(error.hidden).toBe(false);
		expect(error.textContent).toBe(
			"The answer was not sent: asker has no open request R1.",
		);
		expect(
			(card.querySelectorAll("input[type=radio]")[0] as HTMLInputElement)
				.checked,
		).toBe(true);
		expect((card.querySelector(".primary") as HTMLButtonElement).disabled).toBe(
			false,
		);
	});

	it("keeps a choice when a poll redraws an unchanged question", async () => {
		await openAsker();
		(
			document.querySelectorAll(
				'[data-request="R1"] input[type=radio]',
			)[1] as HTMLInputElement
		).click();
		await vi.advanceTimersByTimeAsync(4000);
		await settle();
		expect(
			(
				document.querySelectorAll(
					'[data-request="R1"] input[type=radio]',
				)[1] as HTMLInputElement
			).checked,
		).toBe(true);
	});

	it("shows a permission prompt as something to answer in DevHub, with no field", async () => {
		await openAsker();
		const card = $('[data-request="R2"]') as HTMLElement;
		expect(card.textContent).toContain("Permission prompt");
		expect(card.textContent).toContain("Bash: rm -rf node_modules");
		expect(card.querySelector("input, textarea, button")).toBeNull();
	});

	it("shows the conversation by kind, not as command-line text", async () => {
		await openAsker();
		expect($(".entry.user")?.textContent).toBe("hello");
		expect($(".entry.assistant")?.textContent).toBe("One question first.");
		expect(document.body.textContent).not.toContain("--q");
	});

	it("keeps a message that could not be sent, and says why", async () => {
		routes["POST /api/agents/A7/send"] = () => ({ offline: true });
		await openAsker();
		const input = $(".composer textarea") as HTMLTextAreaElement;
		input.value = "keep going";
		input.dispatchEvent(new Event("input"));
		($(".composer form") as HTMLFormElement).requestSubmit();
		await settle();
		expect(input.value).toBe("keep going");
		const error = $(".composer .inline-error") as HTMLElement;
		expect(error.hidden).toBe(false);
		expect(error.textContent).toContain("Not sent: Can't reach DevHub");

		routes["POST /api/agents/A7/send"] = () => ({ body: { text: "ok" } });
		($(".composer form") as HTMLFormElement).requestSubmit();
		await settle();
		expect(input.value).toBe("");
		expect(error.hidden).toBe(true);
	});

	it("says so when the Agent's view cannot be read", async () => {
		routes["GET /api/agents/A7/requests"] = () => ({
			status: 500,
			body: { error: "No agent asker." },
		});
		await openAsker();
		const banner = $("#banner") as HTMLElement;
		expect(banner.hidden).toBe(false);
		expect(banner.textContent).toContain("Couldn't update");
		expect(banner.textContent).toContain("No agent asker.");
	});

	it("asks before interrupting a working Agent", async () => {
		routes["GET /api/agents/A3/read"] = () => ({
			body: { status: "working", entries: [] },
		});
		routes["GET /api/agents/A3/requests"] = () => ({ body: { requests: [] } });
		routes["POST /api/agents/A3/interrupt"] = () => ({
			status: 500,
			body: { error: "builder is gone." },
		});
		await boot();
		($('[data-agent="A3"]') as HTMLButtonElement).click();
		await settle();
		const stop = $(".danger") as HTMLButtonElement;
		stop.click();
		expect(posted).toEqual([]);
		expect(stop.textContent).toBe("Tap to confirm");
		stop.click();
		await settle();
		expect(posted.map((each) => each.path)).toEqual([
			"/api/agents/A3/interrupt",
		]);
		expect(($("#banner") as HTMLElement).textContent).toContain(
			"builder is gone.",
		);
		expect(($("#banner") as HTMLElement).textContent).toContain(
			"Not interrupted",
		);
	});
});

describe("an Agent that cannot be read at all", () => {
	it("does not claim to show what was there, and leaves no endless placeholder", async () => {
		routes["GET /api/agents/A7/read"] = () => ({
			status: 500,
			body: { error: "DevHub is not answering" },
		});
		await openAsker();
		const banner = $("#banner") as HTMLElement;
		expect(banner.textContent).toContain(
			"DevHub is not answering. Nothing could be loaded yet.",
		);
		expect($(".skeleton")).toBeNull();
		expect($("#log")?.textContent).toContain("Couldn't load this yet.");
	});
});
