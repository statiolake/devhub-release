import { linesSelected } from "../../model/editorFileAt.js";
import { wrong, fakeOf } from "../../model/fake.testKit.js";
import { anAgentId } from "../../model/ids.testKit.js";
import type { AgentId } from "../../model/ids.js";
import { SETTINGS_HEADINGS } from "../../model/settingsSections.js";
import { settingsPath } from "../../model/menuPath.js";
import { CODE_MS, SESSION_MS } from "../../ipc/web.js";
import {
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CONVERSATION_CALLS,
	CONVERSATION_STREAM_CALLS,
	PHONE_CONVERSATION_CALLS,
} from "../../ipc/conversation.js";
import {
	ANOTHER_BUILD,
	PAGE_BUILD,
	PAGE_SECRET,
	type SignedInWire,
	PHONE_PAGE_CALLS,
	PHONE_STREAM_CALLS,
	STREAM_ALIVE,
	STREAM_FAILED,
	STREAM_HAS,
	STREAM_HEARTBEAT_MS,
	versionsSaid,
	wireParse,
} from "../../ipc/webWire.js";
import type { ShellPalette } from "../../model/palette.js";
import type { Config } from "../../model/config.js";
import type { WebConfig } from "../../model/configTables/web.js";
import { type ConversationEvent, entryId } from "../../model/conversation.js";
import { AGENT_ACTION_CALLS } from "../../ipc/agentActions.js";
import { ESCALATION_EMBED_CALLS } from "../../ipc/escalationEmbeds.js";
import { LINK_CALLS } from "../../ipc/links.js";
import { TASK_MANAGER_CALLS } from "../../ipc/taskManager.js";
import { WORKSPACE_OPENING_CALLS } from "../../ipc/workspaceOpening.js";
import {
	NOT_A_PHONE_COMMAND,
	PHONE_COMMANDS,
} from "../../model/phoneCommands.js";
import { buildOf } from "./pageBuild.js";
import { withPort } from "./webAddresses.js";
import {
	hostAllowed,
	startWebServer,
	type WebListening,
	type WebServer,
} from "./webServer.js";
import {
	RENEW_WARNING_MS,
	WebSessions,
	webSessionsPath,
} from "./webSessions.js";
import { pageAddress, qrModules, showCode, webStatus } from "./webSignIn.js";
import {
	AGENT_PROFILE_CALLS,
	PHONE_INTENT_CALLS,
	PROJECTION_CALLS,
} from "../../ipc/appShell.js";
import { type AppError } from "../../model/appError.js";
import { errorWireAt } from "../../model/failure.js";
import { CONTEXT_MENU_CALLS } from "../../ipc/contextMenu.js";
import { groundOf } from "../shell/chords.testKit.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { ORCHESTRATOR_CALLS } from "../../ipc/orchestrator.js";
import { ROW_CALLS } from "../../ipc/rows.js";
import { USAGE_LIMIT_CALLS } from "../../ipc/usageLimits.js";
import type { CommandId } from "../../model/commands.js";
import { DEVHUB_THEMES } from "../../model/themes/devhubThemes.js";
import { shellPaletteOfTheme } from "../../model/themes/theme.js";
import { Refusal } from "../../model/refusal.js";
import { PAGE_CALLS } from "../../ipc/page.js";
import { PHONE_CALLS } from "../../ipc/phone.js";
import type { ConversationHandle } from "../agent/conversation/handle.js";
import { delta, aToolEntry } from "../../model/conversation.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

/** Main's port to the engine, answered as the engine does: each conversation is empty, at its seventh event. */
const enginePort = vi.hoisted(() => ({
	say: (_message: unknown): void => undefined,
}));
vi.mock("../electron.js", () => ({
	electron: {
		MessageChannelMain: class {
			readonly port1 = {};
			readonly port2 = {
				on: (_event: string, heard: (event: { data: unknown }) => void) => {
					enginePort.say = (data) => heard({ data });
				},
				start: () => undefined,
				close: () => undefined,
				postMessage: ({ type, rid }: { type: string; rid?: number }) => {
					if (rid === undefined) return;
					queueMicrotask(() =>
						enginePort.say(
							type === "attach"
								? {
										type: "attached",
										rid,
										transcript: { entries: [] },
										revision: 7,
									}
								: { type, rid, followed: true },
						),
					);
				},
			};
		},
	},
}));

const { answerPhone } = await import("./phoneParts.js");
const { requestFailure } = await import("../pageIpc.js");
type PhoneParts = import("./phoneParts.js").PhoneParts;
type ChordHost = import("../shell/keyboard.js").ChordHost;

const READ = LINK_CALLS.resolveItemKinds.channel;
const SNAPSHOT = PROJECTION_CALLS.onSnapshot.channel;
const DISPATCH = PHONE_INTENT_CALLS.dispatch.channel;

let server: WebServer | undefined;
let dir: string;
let shellRoot: string;
let sessions: WebSessions;
/** Both halves of the sign-in, as the page sends them. */
let signed: { cookie: string; [PAGE_SECRET]: string };
/** By channel. */
const asked: { channel: string; args: unknown[] }[] = [];
/** Tell every phone of a failure, as main does. */
let fail: (failure: AppError) => void;
let push: (channel: string, payload: unknown) => void = () => undefined;
let palette: ShellPalette | undefined;
/** What went wrong that the desktop says. */
const defects: unknown[] = [];
const conversationEvent = (
	agentId: AgentId,
	revision: number,
	event: ConversationEvent,
): void => {
	enginePort.say({ type: "events", batch: [[agentId, revision, event]] });
};

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <title>DevHub</title>
    <script type="module" crossorigin src="./assets/web-abc.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>
`;
const OF_THIS_BUILD = `${PAGE_BUILD}=${buildOf(PAGE)}`;

beforeEach(() => {
	dir = makeTempDir("devhub-web-");
	shellRoot = join(dir, "shell");
	mkdirSync(join(shellRoot, "assets"), { recursive: true });
	writeFileSync(join(shellRoot, "web.html"), PAGE);
	writeFileSync(join(shellRoot, "assets", "web-abc.js"), "export {};\n");
	writeFileSync(join(dir, "secret.js"), "secret");
	sessions = new WebSessions(webSessionsPath(dir));
	asked.length = 0;
	ran.length = 0;
	palette = undefined;
	defects.length = 0;
	standing.clear();
	refuses.clear();
	read = () => kinds;
});

afterEach(async () => {
	await server?.close();
	server = undefined;
});

async function signIn(base: string): Promise<Response> {
	const { code } = sessions.mintCode();
	return fetch(`${base}/api/signin?${OF_THIS_BUILD}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ code }),
	});
}

async function secretsIn(response: Response): Promise<typeof signed> {
	const { secret } = (await response.json()) as SignedInWire;
	const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	return { cookie, [PAGE_SECRET]: secret };
}

const kinds = [{ url: "https://github.com/o/r/issues/1", kind: "issue" }];
/** What answers `READ`. */
let read: () => unknown = () => kinds;
const snapshot = { revision: 3, workspaces: [] };
/** How each state of main's stands; a function is asked. */
const standing = new Map<string, unknown>();
/** What the window's handlers refuse, by channel: as `pageIpc.ts` names it. */
const refuses = new Map<string, Refusal>();
const ran: string[] = [];

async function start(
	addresses: () => readonly string[] = () => ["127.0.0.1"],
): Promise<string> {
	const own = new Map<string, (event: never, ...args: unknown[]) => unknown>();
	const { conversations } = answerPhone(
		fakeOf<Parameters<typeof answerPhone>[0]>("PageIpc", {
			handle: (channel: string, answer: (event: never) => unknown) => {
				own.set(channel, answer);
			},
			on: () => undefined,
		}),
		{
			links: {
				devhubLinkText: (link, markdown) =>
					markdown ? `[the place](${link})` : link,
			},
			keys: () =>
				new Proxy(
					fakeOf<ChordHost>("ChordHost", {
						ground: () => groundOf(scratchModel()),
					}),
					{
						get: (host, act: string) =>
							act in host
								? host[act as keyof ChordHost]
								: () => {
										ran.push(act);
										return Promise.resolve();
									},
					},
				),
			conversations: fakeOf<PhoneParts["conversations"]>("GuiConversations", {
				forPage: () =>
					Promise.resolve(fakeOf<ConversationHandle>("ConversationHandle", {})),
			}),
			engine: {
				attachPage: () => 1,
				onRestarted: () => undefined,
			},
			drafts: { forPage: () => Promise.resolve("half a thought") },
			config: () => fakeOf<Config>("Config", { workspace_sources: [] }),
		},
	);
	server = await startWebServer({
		addresses,
		recheckMs: 20,
		port: 0,
		sessions,
		shellRoot,
		build: buildOf(PAGE),
		palette: () => palette,
		handler: (channel) =>
			own.get(channel) ??
			((_event: never, ...args: unknown[]) => {
				asked.push({ channel, args });
				const refusal = refuses.get(channel);
				if (refusal !== undefined) throw requestFailure(refusal, channel);
				if (channel === ESCALATION_EMBED_CALLS.readEscalationEmbed.channel)
					return {
						mediaType: "image/png",
						bytes: Buffer.from([137, 80, 78, 71]),
						signature: "s1",
					};
				return channel === READ ? read() : undefined;
			}),
		conversations,
		stateNow: (channel) => {
			const stands = standing.get(channel);
			return typeof stands === "function"
				? (stands as () => unknown)()
				: stands;
		},
		onPhoneState: (listener) => {
			push = listener;
			return () => undefined;
		},
		onPhoneFailure: (listener) => {
			fail = listener;
			return () => undefined;
		},
		onError: (error) => defects.push(error),
	});
	const base = `http://127.0.0.1:${String(server.listening().port)}`;
	signed = await secretsIn(await signIn(base));
	return base;
}

function ask(base: string, body: Record<string, unknown>) {
	return fetch(`${base}/api/call?${OF_THIS_BUILD}`, {
		method: "POST",
		headers: { "content-type": "application/json", ...signed },
		body: JSON.stringify(body),
	});
}

let ids = 0;
function call(base: string, name: string, args: unknown[], extra = {}) {
	return ask(base, { id: `c${String(++ids)}`, call: name, args, ...extra });
}

interface Said {
	readonly channel: string;
	readonly payload: unknown;
	/** Of a state: which it is. */
	readonly version?: string;
}

/** Read message by message; `has`: the versions the page says it has. */
async function openStream(base: string, has: readonly string[] = []) {
	const query = has.length === 0 ? "" : `&${STREAM_HAS}=${versionsSaid(has)}`;
	const response = await fetch(`${base}/api/events?${OF_THIS_BUILD}${query}`, {
		headers: signed,
	});
	expect(response.status).toBe(200);
	const reader = (response.body as ReadableStream<Uint8Array>).getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	/** Every message, those that say the stream is alive among them. */
	const each = async (): Promise<Said> => {
		for (;;) {
			const end = buffer.indexOf("\n\n");
			if (end >= 0) {
				const block = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				const data = block
					.split("\n")
					.find((line) => line.startsWith("data: "));
				if (data !== undefined) return wireParse(data.slice(6)) as Said;
				continue;
			}
			const { value, done } = await reader.read();
			if (done) throw new Error("the stream ended");
			buffer += decoder.decode(value, { stream: true });
		}
	};
	const next = async () => {
		for (;;) {
			const message = await each();
			if (message.channel !== STREAM_ALIVE) return message;
		}
	};
	const hello = await next();
	expect(hello.channel).toBe("stream");
	return {
		id: hello.payload as string,
		each,
		next,
		close: () => reader.cancel(),
	};
}

const A1 = anAgentId("550e8400-e29b-41d4-a716-4466554400a1");

describe("the web server", () => {
	it("serves the page at every pane's address, its files from the root", async () => {
		const base = await start();
		for (const path of [
			"/",
			"/agents",
			"/agent/A1",
			"/orchestrator",
			"/task/12",
			"/nowhere/at/all",
		]) {
			const page = await fetch(`${base}${path}`);
			expect(page.status).toBe(200);
			const html = await page.text();
			// From the root, whatever the depth of the address.
			expect(html).toContain('src="/assets/web-abc.js"');
			expect(html).toContain('id="devhub-chrome"');
			const csp = (page.headers.get("content-security-policy") ?? "").split(
				"; ",
			);
			expect(csp).toEqual(
				expect.arrayContaining([
					"default-src 'none'",
					"script-src 'self'",
					"connect-src 'self'",
					"base-uri 'none'",
					"form-action 'none'",
					"frame-ancestors 'none'",
				]),
			);
			expect(page.headers.get("x-frame-options")).toBe("DENY");
		}
		const file = await fetch(`${base}/assets/web-abc.js`);
		expect(file.status).toBe(200);
		expect(file.headers.get("content-type")).toBe(
			"text/javascript; charset=utf-8",
		);
	});

	it("answers a page of another build one thing, whatever it asks and whoever asks, and does nothing of it", async () => {
		const base = await start();
		const { code } = sessions.mintCode();
		const post = {
			method: "POST",
			headers: { "content-type": "application/json", ...signed },
		};
		const called = JSON.stringify({ id: "c", call: DISPATCH, args: [] });
		for (const says of ["", `?${PAGE_BUILD}=`, `?${PAGE_BUILD}=before`])
			for (const [path, init] of [
				["session", { headers: signed }],
				["session", {}],
				["events", { headers: signed }],
				["call", { ...post, body: called }],
				["call", { ...post, body: "no JSON" }],
				["signout", { ...post, body: "{}" }],
				["signin", { ...post, body: JSON.stringify({ code }) }],
			] as const) {
				const answer = await fetch(`${base}/api/${path}${says}`, init);
				expect([path, answer.status]).toEqual([path, ANOTHER_BUILD]);
				// Words an older page shows as it shows any refusal.
				const { error } = (await answer.json()) as { error: AppError };
				expect(error).toMatchObject({ code: "request_refused" });
				expect(error.detail).toContain("ページを再読み込みして");
			}
		expect(asked).toEqual([]);
		expect(defects).toEqual([]);
		// The sign-in stands, and the code is still good for once.
		const session = `${base}/api/session?${OF_THIS_BUILD}`;
		expect((await fetch(session, { headers: signed })).status).toBe(200);
		expect(sessions.redeem(code)).toBeDefined();
	});

	it("tells the page which build it is of: the same in any palette, another once it is built again", async () => {
		const base = await start();
		const says = async () =>
			new RegExp(`<meta name="${PAGE_BUILD}" content="([^"]+)"`, "u").exec(
				await (await fetch(`${base}/agents`)).text(),
			)?.[1];
		expect(await says()).toBe(buildOf(PAGE));
		palette = shellPaletteOfTheme(DEVHUB_THEMES[0]!);
		expect(await says()).toBe(buildOf(PAGE));
		// Put in its place while this DevHub runs: it is not this DevHub's page.
		const next = PAGE.replace("web-abc", "web-abd");
		writeFileSync(join(shellRoot, "web.html"), next);
		expect(await says()).toBe(buildOf(next));
		expect(
			(await fetch(`${base}/api/session?${PAGE_BUILD}=${buildOf(next)}`))
				.status,
		).toBe(ANOTHER_BUILD);
	});

	it("says with every answer that it is what it says it is, and tells its address to nobody", async () => {
		const base = await start();
		for (const [path, headers] of [
			["/", {}],
			["/assets/web-abc.js", {}],
			[`/api/session?${OF_THIS_BUILD}`, {}],
			[`/api/session?${OF_THIS_BUILD}`, signed],
			[`/api/events?${OF_THIS_BUILD}`, signed],
		] as const) {
			const answer = await fetch(`${base}${path}`, { headers });
			await answer.body?.cancel();
			expect(answer.headers.get("x-content-type-options"), path).toBe(
				"nosniff",
			);
			expect(answer.headers.get("referrer-policy"), path).toBe("no-referrer");
		}
	});

	it("serves no file outside the build", async () => {
		const base = await start();
		symlinkSync(
			join(dir, "secret.js"),
			join(shellRoot, "assets", "leads-out.js"),
		);
		writeFileSync(join(shellRoot, "assets", "notes.txt"), "of no page");
		for (const path of [
			"/assets/../../secret.js",
			"/assets/%2e%2e/%2e%2e/secret.js",
			"/assets/..%2f..%2fsecret.js",
		]) {
			const response = await fetch(`${base}${path}`);
			expect(await response.text()).not.toBe("secret");
		}
		for (const path of [
			"/assets/missing.js",
			"/assets/web.html",
			"/assets/leads-out.js",
			"/assets/notes.txt",
		]) {
			const response = await fetch(`${base}${path}`);
			expect(response.status).toBe(404);
		}
	});

	it("answers no call and opens no stream without a sign-in", async () => {
		const base = await start();
		const none = await fetch(`${base}/api/call?${OF_THIS_BUILD}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ id: "a", call: READ, args: [] }),
		});
		expect(none.status).toBe(401);
		expect(await none.json()).toMatchObject({
			error: {
				code: "request_refused",
				detail: "DevHub の QR コードを読み取ってサインインしてください。",
			},
		});
		const forged = await fetch(`${base}/api/events?${OF_THIS_BUILD}`, {
			headers: { ...signed, cookie: "devhub_web=wrong" },
		});
		expect(forged.status).toBe(401);
		expect(asked).toEqual([]);
	});

	it.each([
		["the cookie, which every server at the address is sent", "cookie"],
		["what the page keeps", PAGE_SECRET],
	] as const)("answers nothing to %s alone", async (_what, only) => {
		const base = await start();
		const half = { [only]: signed[only] };
		const json = { "content-type": "application/json", ...half };
		const { code } = sessions.mintCode();
		for (const [path, init] of [
			["session", { headers: half }],
			["events", { headers: half }],
			[
				"call",
				{
					method: "POST",
					headers: json,
					body: JSON.stringify({ id: "a", call: READ, args: [] }),
				},
			],
			["signout", { method: "POST", headers: json, body: "{}" }],
		] as const) {
			const answer = await fetch(
				`${base}/api/${path}?${OF_THIS_BUILD}`,
				init as RequestInit,
			);
			expect([path, answer.status]).toEqual([path, 401]);
			const { error } = (await answer.json()) as { error: AppError };
			// A phone from before the page kept one is told why it signs in again.
			if (only === "cookie")
				expect(error.detail).toMatch(
					/ページだけが持つ鍵がありません.*QR コードを読み取って/u,
				);
		}
		// Nor does it end the sign-in it is half of, signing in with it included.
		await fetch(`${base}/api/signin?${OF_THIS_BUILD}`, {
			method: "POST",
			headers: json,
			body: JSON.stringify({ code }),
		});
		expect(asked).toEqual([]);
		expect((await call(base, READ, [])).status).toBe(200);
	});

	it("takes the two halves of two sign-ins for none", async () => {
		const base = await start();
		const other = await secretsIn(await signIn(base));
		signed = { ...signed, [PAGE_SECRET]: other[PAGE_SECRET] };
		expect((await call(base, READ, [])).status).toBe(401);
	});

	it("puts the page's half in the answer to its sign-in, and nowhere else", async () => {
		const said = vi.spyOn(console, "log");
		const base = await start();
		const secret = signed[PAGE_SECRET];
		const page = await fetch(base);
		expect(await page.text()).not.toContain(secret);
		expect(signed.cookie).not.toContain(secret);
		expect(JSON.stringify(said.mock.calls)).not.toContain(secret);
	});

	const signInWith = (base: string, code: string, origin = base) =>
		fetch(`${base}/api/signin?${OF_THIS_BUILD}`, {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: JSON.stringify({ code }),
		});

	it("has a cookie for https alone when the page was opened over it, whoever took the TLS off", async () => {
		const base = await start();
		const cookieFrom = async (origin: string) =>
			(await signInWith(base, sessions.mintCode().code, origin)).headers.get(
				"set-cookie",
			);
		expect(await cookieFrom(base)).not.toContain("Secure");
		expect(await cookieFrom(base.replace("http:", "https:"))).toContain(
			"; Secure",
		);
	});

	it("signs in once per code, with an HttpOnly strict cookie for a week", async () => {
		const base = await start();
		const { code } = sessions.mintCode();
		const redeem = () => signInWith(base, code);
		const good = await redeem();
		expect(good.status).toBe(200);
		const set = good.headers.get("set-cookie") ?? "";
		expect(set).toContain("HttpOnly");
		expect(set).toContain("SameSite=Strict");
		const age = Number(/Max-Age=(\d+)/.exec(set)?.[1]);
		expect(age).toBeGreaterThan(SESSION_MS / 1000 - 5);
		expect((await redeem()).status).toBe(401);
		const session = (await (
			await fetch(`${base}/api/session?${OF_THIS_BUILD}`, {
				headers: await secretsIn(good),
			})
		).json()) as { expiresAt: number; warnAt: number };
		expect(session.warnAt).toBe(session.expiresAt - RENEW_WARNING_MS);
	});

	it("ends the sign-in a phone had as it signs in anew", async () => {
		const base = await start();
		const { code } = sessions.mintCode();
		const anew = await fetch(`${base}/api/signin?${OF_THIS_BUILD}`, {
			method: "POST",
			headers: { "content-type": "application/json", ...signed },
			body: JSON.stringify({ code }),
		});
		expect(anew.status).toBe(200);
		expect((await call(base, READ, [])).status).toBe(401);
		expect(sessions.list()).toHaveLength(1);
	});

	it("signs a phone out, and that cookie no longer works", async () => {
		const base = await start();
		const out = await fetch(`${base}/api/signout?${OF_THIS_BUILD}`, {
			method: "POST",
			headers: { "content-type": "application/json", ...signed },
			body: "{}",
		});
		expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
		expect((await call(base, READ, [])).status).toBe(401);
	});

	it("shows an open page nothing more from the moment every phone is signed out", async () => {
		const base = await start();
		const page = await openStream(base);
		sessions.endAll();
		// What it was told before, then that, then nothing.
		for (;;) if ((await page.next()).channel === "signed-out") break;
		await expect(page.next()).rejects.toThrow("the stream ended");
	});

	it("shows an open page nothing more once its sign-in ran out", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		try {
			let now = Date.now();
			sessions = new WebSessions(webSessionsPath(dir), () => now);
			const base = await start();
			const page = await openStream(base);
			now += SESSION_MS;
			vi.advanceTimersByTime(STREAM_HEARTBEAT_MS);
			expect((await page.next()).channel).toBe("signed-out");
			await expect(page.next()).rejects.toThrow("the stream ended");
		} finally {
			vi.useRealTimers();
		}
	});

	it("compresses what a call answers, and nothing that is a refusal or the sign-in's", async () => {
		const base = await start();
		const encodingOf = (response: Response) =>
			response.headers.get("content-encoding");
		expect(encodingOf(await signIn(base))).toBeNull();
		expect(encodingOf(await call(base, READ, []))).toBeNull();
		const many = Array.from({ length: 200 }, () => kinds[0]);
		read = () => many;
		const long = await call(base, READ, []);
		expect(encodingOf(long)).toMatch(/^(br|gzip)$/u);
		expect(long.headers.get("vary")).toBe("accept-encoding");
		expect(long.headers.get("cache-control")).toBe("no-store");
		expect(await long.json()).toEqual({ kind: "done", value: many });
		refuses.set(READ, new Refusal("だめな理由。".repeat(1_000)));
		const refused = await call(base, READ, []);
		expect(refused.status).toBe(400);
		expect(encodingOf(refused)).toBeNull();
	});

	it("refuses a foreign Host, another origin and a body not JSON", async () => {
		const base = await start();
		expect(hostAllowed("evil.example.com")).toBe(false);
		expect(hostAllowed("evil.example.com:8787")).toBe(false);
		expect(hostAllowed("127.0.0.1.example.com")).toBe(false);
		expect(hostAllowed(undefined)).toBe(false);
		expect(hostAllowed("devhub.tail1234.ts.net")).toBe(true);
		expect(hostAllowed("127.0.0.1:8787")).toBe(true);
		const foreign = await fetch(`${base}/api/call?${OF_THIS_BUILD}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...signed,
				origin: "https://evil.example.com",
			},
			body: JSON.stringify({ id: "a", call: READ, args: [] }),
		});
		expect(foreign.status).toBe(403);
		const statusAs = (host: string) =>
			new Promise((resolve, reject) => {
				request(
					`${base}/api/session?${OF_THIS_BUILD}`,
					{ headers: { ...signed, host } },
					(response) => {
						response.resume();
						resolve(response.statusCode);
					},
				)
					.on("error", reject)
					.end();
			});
		expect(await statusAs("devhub.tail1234.ts.net")).toBe(200);
		expect(await statusAs("evil.example.com")).toBe(421);
		const form = await fetch(`${base}/api/call?${OF_THIS_BUILD}`, {
			method: "POST",
			headers: { "content-type": "text/plain", ...signed },
			body: `call=${READ}`,
		});
		expect(form.status).toBe(415);
		expect(asked).toEqual([]);
	});
});

describe("what a phone may call", () => {
	it("answers a read by the window's own handler", async () => {
		const base = await start();
		const response = await call(base, READ, []);
		expect(await response.json()).toEqual({ kind: "done", value: kinds });
		expect(asked).toEqual([{ channel: READ, args: [] }]);
	});

	it("answers a family's call that says it is the phone's, by its channel", async () => {
		const base = await start();
		const { channel } = AGENT_ACTION_CALLS.runAgentAction;
		expect((await call(base, channel, [A1, "commit"])).status).toBe(200);
		expect(asked).toEqual([{ channel, args: [A1, "commit"] }]);
	});

	it("runs a call once, however often the phone asks for it, and answers the same", async () => {
		const base = await start();
		const one = {
			id: "one",
			call: DISPATCH,
			args: [{ type: "request_close_agent" }],
		};
		const first = await (await ask(base, one)).text();
		expect(await (await ask(base, one)).text()).toBe(first);
		expect(await (await ask(base, { id: "one" })).text()).toBe(first);
		expect(asked).toHaveLength(1);
	});

	it("says a call it never had did not arrive, and does nothing", async () => {
		const base = await start();
		expect(await (await ask(base, { id: "lost" })).json()).toEqual({
			kind: "never-arrived",
		});
		expect(asked).toEqual([]);
	});

	it("tells no other sign-in what became of a call", async () => {
		const base = await start();
		await ask(base, { id: "mine", call: READ, args: [] });
		signed = await secretsIn(await signIn(base));
		expect(await (await ask(base, { id: "mine" })).json()).toEqual({
			kind: "never-arrived",
		});
	});

	it("refuses a call without an id: it could not be asked about", async () => {
		const base = await start();
		for (const id of [undefined, "", 7, "x".repeat(101)])
			expect((await ask(base, { id, call: READ, args: [] })).status).toBe(400);
		expect(asked).toEqual([]);
	});

	it("refuses every call not on the list, whatever it is named", async () => {
		const base = await start();
		for (const name of [
			// A family's, that is not the phone's; and one that is, by its name alone.
			TASK_MANAGER_CALLS.kill.channel,
			PAGE_CALLS.raiseFailure.channel,
			AGENT_ACTION_CALLS.onAgentActions.channel,
			"runAgentAction",
			"streamAlive",
			CONTEXT_MENU_CALLS.showContextMenu.channel,
			"sidebarPointer",
			`${PHONE_STREAM_CALLS.attach.channel}-not`,
			"conversation.events",
			// The window's own of a conversation, and what no phone asks of one.
			CONVERSATION_CALLS.send.channel,
			CONVERSATION_CALLS.goal.channel,
			CONVERSATION_STREAM_CALLS.attach.channel,
			PHONE_CONVERSATION_CALLS.send.channel.replace(/send$/u, "goal"),
			"review.get",
			"toString",
			"__proto__",
			"constructor",
		]) {
			const response = await call(base, name, []);
			expect(response.status).toBe(403);
		}
		expect(asked).toEqual([]);
	});

	it("dispatches what the window dispatches, as the window does", async () => {
		const base = await start();
		const intents = [
			{ type: "mark_agent_unread", agentId: A1 },
			{ type: "request_close_agent", agentId: A1 },
			{ type: "toggle_sidebar" },
		];
		for (const intent of intents)
			expect((await call(base, DISPATCH, [intent])).status).toBe(200);
		expect(asked).toEqual(
			intents.map((intent) => ({ channel: DISPATCH, args: [intent] })),
		);
	});

	it("answers with why its handler refused it, which is the page's to say: nothing went wrong on the desktop", async () => {
		const base = await start();
		refuses.set(DISPATCH, new Refusal("その Agent はもういません。"));
		const refused = await call(base, DISPATCH, [
			{ type: "request_close_agent" },
		]);
		expect(refused.status).toBe(400);
		expect(await refused.json()).toMatchObject({
			error: { code: "request_refused", detail: "その Agent はもういません。" },
		});
		expect(defects).toEqual([]);
	});

	it("runs on the desktop what only the desktop shows: never refused for coming from a phone", async () => {
		const base = await start();
		const runs: [string, unknown[]][] = [
			[
				LINK_CALLS.openLinkedFile.channel,
				["W", "/w/a.ts", linesSelected(1, 2)],
			],
			[LINK_CALLS.openOrchestratorFile.channel, ["/w/b.ts"]],
			[
				LINK_CALLS.openFileInBrowser.channel,
				["/w/report.html", "builtin", { agentId: "A" }],
			],
			[ROW_CALLS.attachContainer.channel, ["W"]],
			[ROW_CALLS.openCliInTerminal.channel, [A1]],
			[ROW_CALLS.closeWorkspace.channel, ["W"]],
			[ORCHESTRATOR_CALLS.restartOrchestrator.channel, [true]],
			[ORCHESTRATOR_CALLS.setOrchestratorMode.channel, ["saving"]],
			[PHONE_CONVERSATION_CALLS.openFile.channel, [A1, "/w/a.ts"]],
		];
		for (const [name, args] of runs)
			expect((await call(base, name, args)).status).toBe(200);
		expect(asked).toEqual(runs.map(([channel, args]) => ({ channel, args })));
	});

	it("sends a message with pictures, MCP and a permission prompt's answer, as the window does", async () => {
		const base = await start();
		const photo = "A".repeat(3 * 1024 * 1024);
		const { send, interrupt, answer, mcp } = PHONE_CONVERSATION_CALLS;
		const said: [string, unknown[]][] = [
			[
				send.channel,
				[
					A1,
					{
						id: "held:1",
						text: "look",
						images: [
							{
								mediaType: "image/jpeg",
								source: { kind: "data", base64: photo },
								label: "IMG_0001.jpg",
							},
						],
					},
				],
			],
			[interrupt.channel, [A1]],
			[answer.channel, [A1, "R1", { kind: "permission", allow: true }]],
			[mcp.channel, [A1, { action: "refresh" }]],
		];
		for (const [name, args] of said)
			expect((await call(base, name, args)).status).toBe(200);
		expect(asked).toEqual(said.map(([channel, args]) => ({ channel, args })));
	});

	it("reads an answer's and a question's pictures as the window does, bytes as bytes", async () => {
		const base = await start();
		expect(
			(
				await call(base, PHONE_CONVERSATION_CALLS.readEmbedFile.channel, [
					A1,
					"/w/a.png",
				])
			).status,
		).toBe(200);
		expect(asked.at(-1)).toEqual({
			channel: PHONE_CONVERSATION_CALLS.readEmbedFile.channel,
			args: [A1, "/w/a.png"],
		});
		const read = await call(
			base,
			ESCALATION_EMBED_CALLS.readEscalationEmbed.channel,
			["/tmp/shot.png"],
		);
		const value = wireParse(await read.text()) as {
			value: { bytes: Uint8Array };
		};
		expect([...value.value.bytes]).toEqual([137, 80, 78, 71]);
		expect(asked.at(-1)).toEqual({
			channel: ESCALATION_EMBED_CALLS.readEscalationEmbed.channel,
			args: ["/tmp/shot.png"],
		});
	});

	it("takes a sign-in's body small, a call's large", async () => {
		const base = await start();
		const big = await fetch(`${base}/api/signin?${OF_THIS_BUILD}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code: "x".repeat(8 * 1024) }),
		});
		expect(big.status).toBe(413);
	});
});

describe("what is the phone's own, by its stream", () => {
	it("answers a call that answers nothing with that, which is not `null`", async () => {
		const base = await start();
		expect(await (await call(base, DISPATCH, [])).json()).toEqual({
			kind: "done",
		});
	});

	it("copies a devhub: link as the window would, Markdown included", async () => {
		const base = await start();
		const read = async (markdown: boolean) =>
			(await (
				await call(base, PHONE_PAGE_CALLS.devhubLinkText.channel, [
					"devhub:agent/A1",
					markdown,
				])
			).json()) as { value: string };
		expect((await read(true)).value).toBe("[the place](devhub:agent/A1)");
		expect((await read(false)).value).toBe("devhub:agent/A1");
	});
});

describe("a command from a phone", () => {
	it("runs only the commands whose act the phone has, named alone", async () => {
		const base = await start();
		const run = async (line: string) =>
			(await (
				await call(base, PHONE_PAGE_CALLS.runCommandLine.channel, [line])
			).json()) as {
				value?: unknown;
			};
		// Answered as a window is: `null` says that it was not refused.
		expect(await run("orchestrator_start")).toEqual({
			kind: "done",
			value: null,
		});
		expect(await run(" orchestrator_start ")).toEqual({
			kind: "done",
			value: null,
		});
		for (const line of [
			"quit",
			// Its page opens the sheet itself.
			"add_workspace",
			"agent_access_secrets_for_programs",
			"agent_access_reset",
			"orchestrator_start --help",
			"orchestrator_start; quit",
			"pane split",
			"toString",
		])
			expect((await run(line)).value).toEqual({
				kind: "refused",
				reason: NOT_A_PHONE_COMMAND,
			});
		expect(ran).toEqual(["orchestrator_start", "orchestrator_start"]);
		expect(asked).toEqual([]);
	});

	it("names each by a call the phone has already", () => {
		const sameAct: Partial<Record<CommandId, string>> = {
			add_workspace: WORKSPACE_OPENING_CALLS.selectWorkspacePicker.channel,
			open_issue_picker: WORKSPACE_OPENING_CALLS.assignIssue.channel,
			orchestrator_start: ORCHESTRATOR_CALLS.startOrchestrator.channel,
			orchestrator_recheck: ORCHESTRATOR_CALLS.recheckOrchestrator.channel,
			orchestrator_full: ORCHESTRATOR_CALLS.setOrchestratorMode.channel,
			orchestrator_saving: ORCHESTRATOR_CALLS.setOrchestratorMode.channel,
			orchestrator_off: ORCHESTRATOR_CALLS.setOrchestratorMode.channel,
		};
		expect(Object.keys(PHONE_COMMANDS).sort()).toEqual(
			Object.keys(sameAct).sort(),
		);
		for (const call_ of Object.values(sameAct))
			expect([...PHONE_CALLS.keys()]).toContain(call_);
	});
});

describe("a Workspace's switches from a phone", () => {
	it("sets what its Agents may do through the window's own call, and nothing else of the browser", async () => {
		const base = await start();
		const grant = { agentId: "a1", grant: "private", on: true };
		expect(
			(
				await call(base, ORCHESTRATOR_CALLS.setAgentAccess.channel, [
					"W",
					grant,
				])
			).status,
		).toBe(200);
		expect(
			(
				await call(base, ORCHESTRATOR_CALLS.setAgentAccess.channel, [
					"W",
					{ terminal: "full" },
				])
			).status,
		).toBe(200);
		expect(asked.slice(-2)).toEqual([
			{
				channel: ORCHESTRATOR_CALLS.setAgentAccess.channel,
				args: ["W", grant],
			},
			{
				channel: ORCHESTRATOR_CALLS.setAgentAccess.channel,
				args: ["W", { terminal: "full" }],
			},
		]);
		// No browser of its own: no tabs, no navigation.
		for (const call_ of ["browser.get", "browser.navigate"])
			expect((await call(base, call_, ["W"])).status).toBe(403);
	});
});

describe("the page's stream", () => {
	/** A state as the stream says it, whichever version it is. */
	const said = (channel: string, payload: unknown) => ({
		channel,
		payload,
		version: expect.any(String) as unknown,
	});

	it("carries the changes of a phone's states", async () => {
		const base = await start();
		const stream = await openStream(base);
		push(SNAPSHOT, snapshot);
		expect(await stream.next()).toEqual(said(SNAPSHOT, snapshot));
		await stream.close();
	});

	it("says first how each stands as it is opened, then that it is alive, and of which run", async () => {
		const base = await start();
		standing.set(SNAPSHOT, { ...snapshot, old: true });
		standing.set(WORKSPACE_OPENING_CALLS.onWorkspacePicker.channel, {
			secret: "not for the phone",
		});
		const first = await openStream(base);
		expect(await first.each()).toEqual(
			said(SNAPSHOT, { ...snapshot, old: true }),
		);
		const alive = await first.each();
		expect(alive).toEqual({
			channel: STREAM_ALIVE,
			payload: { run: expect.any(String) as unknown },
		});
		standing.set(SNAPSHOT, snapshot);
		const second = await openStream(base);
		expect(await second.each()).toEqual(said(SNAPSHOT, snapshot));
		expect(await second.each()).toEqual(alive);
		await first.close();
		await second.close();
	});

	it("says no state again that the page has, whoever told it, and each that has changed since", async () => {
		const base = await start();
		const limits = USAGE_LIMIT_CALLS.onUsageLimits.channel;
		standing.set(SNAPSHOT, snapshot);
		standing.set(limits, { clis: [] });
		const first = await openStream(base);
		const has = new Map<string, string>();
		for (const each of [await first.each(), await first.each()])
			has.set(each.channel, each.version ?? "");
		push(limits, { clis: ["codex"] });
		has.set(limits, (await first.next()).version ?? "");
		await first.close();

		standing.set(limits, { clis: ["codex"] });
		const same = await openStream(base, [...has.values()]);
		expect((await same.each()).channel).toBe(STREAM_ALIVE);
		await same.close();

		standing.set(SNAPSHOT, { ...snapshot, revision: 4 });
		const moved = await openStream(base, [...has.values()]);
		expect(await moved.each()).toEqual(
			said(SNAPSHOT, { ...snapshot, revision: 4 }),
		);
		expect((await moved.each()).channel).toBe(STREAM_ALIVE);
		await moved.close();
	});

	it("says a change that changed nothing to nobody, and one back to what was before", async () => {
		const base = await start();
		standing.set(SNAPSHOT, snapshot);
		const stream = await openStream(base);
		await stream.next();
		push(SNAPSHOT, { ...snapshot });
		push(SNAPSHOT, { ...snapshot, revision: 4 });
		push(SNAPSHOT, snapshot);
		expect(await stream.next()).toEqual(
			said(SNAPSHOT, { ...snapshot, revision: 4 }),
		);
		expect(await stream.next()).toEqual(said(SNAPSHOT, snapshot));
		await stream.close();
	});

	it("says why a state could not be read, and the others all the same", async () => {
		const base = await start();
		standing.set(AGENT_PROFILE_CALLS.onAgentProfiles.channel, () => {
			throw new Refusal("プロファイルを読み込めませんでした。");
		});
		standing.set(SNAPSHOT, snapshot);
		const stream = await openStream(base);
		const all = [await stream.next(), await stream.next()];
		expect(all.find((each) => each.channel === SNAPSHOT)?.payload).toEqual(
			snapshot,
		);
		expect(
			all.find((each) => each.channel === STREAM_FAILED)?.payload,
		).toMatchObject({
			error: { detail: "プロファイルを読み込めませんでした。" },
		});
		await stream.close();
	});

	it("says a failure no page asked about on every stream", async () => {
		const base = await start();
		const streams = [await openStream(base), await openStream(base)];
		const error = errorWireAt("operation_failed");
		fail(error);
		for (const stream of streams) {
			expect(await stream.next()).toEqual({
				channel: STREAM_FAILED,
				payload: { error },
			});
			await stream.close();
		}
	});

	it("says back on itself what the page asked, and only for the sign-in that opened it", async () => {
		const base = await start();
		const stream = await openStream(base);
		await stream.each();
		const question = (id: string, asks: unknown) =>
			call(base, PHONE_STREAM_CALLS.streamAlive.channel, [asks], {
				stream: id,
			});
		expect((await question(stream.id, "q1")).status).toBe(200);
		expect((await stream.each()).payload).toMatchObject({ answers: "q1" });
		expect((await question(stream.id, 7)).status).toBe(500);
		expect((await question("made-up", "q2")).status).toBe(409);
		signed = await secretsIn(await signIn(base));
		expect((await question(stream.id, "q3")).status).toBe(409);
		await stream.close();
	});

	it("follows a conversation it attached, and only that one", async () => {
		const base = await start();
		const stream = await openStream(base);
		const attached = await call(
			base,
			PHONE_STREAM_CALLS.attach.channel,
			[A1, {}],
			{
				stream: stream.id,
			},
		);
		const { value } = (await attached.json()) as { value: { run: string } };
		expect(value).toEqual({
			kind: "anew",
			run: expect.any(String) as unknown,
			transcript: { entries: [] },
			revision: 7,
			draft: "half a thought",
		});
		conversationEvent(anAgentId("A2"), 1, delta("e", 0, "x"));
		conversationEvent(A1, 8, delta("e", 0, "y"));
		expect(await stream.next()).toEqual({
			channel: "conversation.events",
			payload: [[A1, 8, delta("e", 0, "y")]],
		});
		await stream.close();
		// On its next stream it says what it has, and is given the rest.
		conversationEvent(A1, 9, delta("e", 0, "z"));
		const again = await openStream(base);
		const rest = await call(
			base,
			PHONE_STREAM_CALLS.attach.channel,
			[A1, { held: { run: value.run, revision: 8 } }],
			{ stream: again.id },
		);
		expect(await rest.json()).toEqual({
			kind: "done",
			value: { kind: "rest", events: [[A1, 9, delta("e", 0, "z")]] },
		});
		await again.close();
	});

	it("refuses what does not say what the page has, or lacks", async () => {
		const base = await start();
		const stream = await openStream(base);
		for (const [name, asked] of [
			[PHONE_STREAM_CALLS.attach.channel, { held: { run: "R" } }],
			[PHONE_STREAM_CALLS.attach.channel, { opensAt: 4 }],
			[PHONE_PAGE_CALLS.earlier.channel, undefined],
			[PHONE_PAGE_CALLS.earlier.channel, -1],
		] as const)
			expect(
				(await call(base, name, [A1, asked], { stream: stream.id })).status,
			).toBe(500);
		// DevHub's own page never asks so: it is a defect, said on the desktop.
		expect(defects).toHaveLength(4);
		await stream.close();
	});

	it("carries bytes on the stream as bytes, in a state and in a conversation's events", async () => {
		const base = await start();
		const stream = await openStream(base);
		push(SNAPSHOT, {
			...snapshot,
			picture: new Uint8Array([137, 80]),
		});
		const pushed = (await stream.next()).payload as { picture: unknown };
		expect(pushed.picture).toBeInstanceOf(Uint8Array);
		expect([...(pushed.picture as Uint8Array)]).toEqual([137, 80]);
		await call(base, PHONE_STREAM_CALLS.attach.channel, [A1, {}], {
			stream: stream.id,
		});
		conversationEvent(A1, 8, {
			kind: "entry",
			entry: aToolEntry({
				id: entryId("t"),
				input: { bytes: wrong(Buffer.from([78, 71])) },
			}),
		});
		const events = (await stream.next()).payload as [
			[string, number, { entry: { input: { bytes: unknown } } }],
		];
		const { bytes } = events[0][2].entry.input;
		expect(bytes).toBeInstanceOf(Uint8Array);
		expect([...(bytes as Uint8Array)]).toEqual([78, 71]);
		await stream.close();
	});

	it("closes a stream a phone stopped reading rather than drop a conversation's events, so it reopens and follows afresh", async () => {
		const base = await start();
		const stream = await openStream(base);
		await call(base, PHONE_STREAM_CALLS.attach.channel, [A1, {}], {
			stream: stream.id,
		});
		const said: string[] = [];
		const log = vi.spyOn(console, "log").mockImplementation((line) => {
			said.push(String(line));
		});
		try {
			// The phone reads nothing more: far more than any socket buffer.
			const big = "x".repeat(256 * 1024);
			for (let i = 0; i < 200; i += 1)
				conversationEvent(A1, i, delta("e", 0, big));
			expect(said).toEqual([
				expect.stringMatching(
					/^\[devhub\] web stream .*: closed, .*never dropped$/u,
				),
			]);
			await expect(
				(async () => {
					for (;;) await stream.next();
				})(),
			).rejects.toThrow();
		} finally {
			log.mockRestore();
		}
	});

	it("attaches only for a stream this sign-in opened", async () => {
		const base = await start();
		const response = await call(
			base,
			PHONE_STREAM_CALLS.attach.channel,
			[A1, {}],
			{
				stream: "made-up",
			},
		);
		expect(response.status).toBe(409);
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
		const secrets = signedIn!.secrets;
		const kept = readFileSync(path, "utf8");
		expect(kept).not.toContain(secrets.cookie);
		expect(kept).not.toContain(secrets.page);
		const restarted = new WebSessions(path, () => now);
		expect(restarted.check(secrets)?.expiresAt).toBe(now + SESSION_MS);
		now += SESSION_MS - 1;
		expect(restarted.check(secrets)).toBeDefined();
		now += 1;
		expect(restarted.check(secrets)).toBeUndefined();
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
		const a = store.redeem(store.mintCode().code)!.secrets;
		const b = store.redeem(store.mintCode().code)!.secrets;
		const waiting = store.mintCode();
		store.endAll();
		expect(store.check(a)).toBeUndefined();
		expect(store.check(b)).toBeUndefined();
		expect(store.redeem(waiting.code)).toBeUndefined();
		expect(new WebSessions(webSessionsPath(dir)).check(a)).toBeUndefined();
	});

	it("lets go of what a sign-in held though its end cannot be kept", () => {
		const store = new WebSessions(webSessionsPath(dir));
		const { secrets } = store.redeem(store.mintCode().code)!;
		const letGo = vi.fn();
		store.onEnded(letGo);
		rmSync(dir, { recursive: true });
		writeFileSync(dir, "no folder any more");
		expect(() => store.endAll()).toThrow();
		expect(letGo).toHaveBeenCalledOnce();
		expect(store.check(secrets)).toBeUndefined();
	});

	it("keeps so many sign-ins, the oldest going first", () => {
		const store = new WebSessions(webSessionsPath(dir));
		const phones = Array.from(
			{ length: 21 },
			() => store.redeem(store.mintCode().code)!.secrets,
		);
		expect(store.check(phones[0]!)).toBeUndefined();
		expect(store.check(phones[1]!)).toBeDefined();
		expect(store.list()).toHaveLength(20);
	});

	it("signs in nobody whose page was given nothing to keep", () => {
		const path = webSessionsPath(dir);
		const before = { id: "a", hash: "0".repeat(64), createdAt: 0 };
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				sessions: [{ ...before, expiresAt: Date.now() + SESSION_MS }],
			}),
		);
		const store = new WebSessions(path);
		expect(store.list()).toEqual([]);
		expect(store.problem).toBeUndefined();
	});

	it("says so when its file is broken, and starts with nobody signed in", () => {
		const path = webSessionsPath(dir);
		writeFileSync(path, "{not json");
		const store = new WebSessions(path);
		expect(store.problem?.detail).toContain(
			`${path}.corrupt に移し、すべてのスマートフォンをサインアウトしました。`,
		);
		expect(store.list()).toEqual([]);
	});
});

/**
 * A second address of this machine, standing in for Tailscale's: `::1`, or
 * `127.0.0.2` on a machine without IPv6 (Linux answers on all of
 * `127.0.0.0/8`; a Mac does not, and always has `::1`).
 */
async function secondAddress(): Promise<string> {
	for (const address of ["::1", "127.0.0.2"]) {
		const binds = await new Promise<boolean>((resolve) => {
			const probe = createServer();
			probe.once("error", () => {
				resolve(false);
			});
			probe.listen(0, address, () => {
				probe.close(() => {
					resolve(true);
				});
			});
		});
		if (binds) return address;
	}
	throw new Error("this machine has no second loopback address");
}

describe("the addresses it listens on", () => {
	it("follows them as they come and go, and tries again one it could not have", async () => {
		const second = await secondAddress();
		// 192.0.2.1 is documentation's own, on no machine.
		let addresses = ["127.0.0.1"];
		const base = await start(() => addresses);
		const port = String(server?.listening().port);
		const there = `http://${withPort(second, Number(port))}/`;
		addresses = ["127.0.0.1", second, "192.0.2.1"];
		await vi.waitFor(() => {
			expect(server?.listening().addresses).toEqual(["127.0.0.1", second]);
			expect(server?.listening().failures).toEqual([
				{
					address: "192.0.2.1",
					reason: "このマシンに今このアドレスがありません",
				},
			]);
		});
		expect((await fetch(there)).status).toBe(200);
		addresses = ["127.0.0.1"];
		await vi.waitFor(async () => {
			expect(server?.listening().failures).toEqual([]);
			await expect(fetch(there)).rejects.toThrow();
		});
		expect((await fetch(base)).status).toBe(200);
	});
});

describe("Settings → Phone", () => {
	const config: WebConfig = { enabled: true, port: 8787 };
	const on = (...addresses: string[]): WebListening => ({
		port: 8787,
		addresses,
		failures: [],
	});
	const listening = on("127.0.0.1", "::1", "100.64.1.2");

	it("opens [web] url when set, else the Tailscale address", () => {
		expect(
			pageAddress({ ...config, url: "https://box.tail.ts.net/" }, listening),
		).toEqual({ url: "https://box.tail.ts.net" });
		expect(pageAddress(config, listening)).toEqual({
			url: "http://100.64.1.2:8787",
		});
		expect(pageAddress(config, on("127.0.0.1", "fd7a:115c:a1e0::5"))).toEqual({
			url: "http://[fd7a:115c:a1e0::5]:8787",
		});
	});

	it("says a phone cannot open it, and why", () => {
		const alone = pageAddress(config, on("127.0.0.1", "::1"));
		expect(alone.url).toBe("http://127.0.0.1:8787");
		expect(alone.warning).toContain("Tailscale のアドレスがない");
		expect(
			pageAddress(
				{ ...config, url: "https://box.tail.ts.net" },
				on("127.0.0.1"),
			).warning,
		).toContain("Tailscale のアドレスがありません");
		expect(
			pageAddress({ ...config, host: "127.0.0.1" }, on("127.0.0.1")).warning,
		).toContain('[web] host が "127.0.0.1"');
		const refused = webStatus({
			config,
			addresses: ["127.0.0.1", "100.64.1.2"],
			listening: {
				...on("127.0.0.1"),
				failures: [{ address: "100.64.1.2", reason: "使用中" }],
			},
			sessions: new WebSessions(webSessionsPath(dir)),
		});
		expect(refused.problem).toContain("100.64.1.2:8787 で待ち受けられません");
		expect(refused.problem).not.toContain("Tailscale のアドレスがない");
	});

	it("shows a code that signs in, as a square QR code", () => {
		const store = new WebSessions(webSessionsPath(dir));
		const shown = showCode({
			config: { ...config, url: "https://box.tail.ts.net" },
			addresses: listening.addresses,
			listening,
			sessions: store,
		});
		const code = /#signin=(.+)$/.exec(shown.url)?.[1] ?? "";
		expect(shown.url.startsWith("https://box.tail.ts.net/#signin=")).toBe(true);
		expect(store.redeem(code)).toBeDefined();
		const size = shown.modules.length;
		expect(size).toBeGreaterThanOrEqual(21);
		expect(shown.modules.every((row) => row.length === size)).toBe(true);
		expect(qrModules("x")[0]?.slice(0, 7)).toBe("1111111");
	});

	it("says why no code can be shown", () => {
		const { addresses } = listening;
		const sessions = new WebSessions(webSessionsPath(dir));
		expect(() =>
			showCode({ config: { ...config, enabled: false }, addresses, sessions }),
		).toThrow(
			`スマートフォン用ページはオフです。${settingsPath("General", SETTINGS_HEADINGS.phone)} でオンにしてください。`,
		);
		expect(() =>
			showCode({
				config,
				addresses,
				sessions,
				problem: "スマートフォン用ページを開始できませんでした: x",
			}),
		).toThrow("スマートフォン用ページを開始できませんでした: x");
		expect(
			webStatus({ config, addresses, sessions, problem: "x" }),
		).toMatchObject({ enabled: true, problem: "x", sessions: [] });
	});
});
