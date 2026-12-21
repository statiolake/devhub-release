import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "../../ipc/contract.js";
import { CONVERSATION_CHANNELS } from "../../ipc/conversation.js";
import { wireParse } from "../../ipc/webWire.js";
import type { WebConfig } from "../../model/config.js";
import type { ConversationEvent } from "../../model/conversation.js";
import { WEB_CALLS } from "./webCalls.js";
import {
	NOT_A_PHONE_COMMAND,
	PHONE_COMMANDS,
} from "../../model/phoneCommands.js";
import { WebConversations } from "./webConversations.js";
import { hostAllowed, startWebServer, type WebServer } from "./webServer.js";
import {
	CODE_MS,
	RENEW_WARNING_MS,
	SESSION_MS,
	WebSessions,
	webSessionsPath,
} from "./webSessions.js";
import { pageAddress, qrModules, showCode, webStatus } from "./webSignIn.js";

let server: WebServer | undefined;
let dir: string;
let shellRoot: string;
let sessions: WebSessions;
let cookie = "";
/** What each window handler was asked, by channel. */
const asked: { channel: string; args: unknown[] }[] = [];
const worked: { channel: string; agentId: string; args: unknown[] }[] = [];
let push: (channel: string, payload: unknown) => void = () => undefined;
let conversationEvent: (
	agentId: string,
	revision: number,
	event: ConversationEvent,
) => void = () => undefined;

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <title>DevHub</title>
    <script type="module" crossorigin src="./assets/web-abc.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>
`;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "devhub-web-"));
	shellRoot = join(dir, "shell");
	mkdirSync(join(shellRoot, "assets"), { recursive: true });
	writeFileSync(join(shellRoot, "web.html"), PAGE);
	writeFileSync(join(shellRoot, "assets", "web-abc.js"), "export {};\n");
	writeFileSync(join(dir, "secret.js"), "secret");
	sessions = new WebSessions(webSessionsPath(dir));
	asked.length = 0;
	worked.length = 0;
	drafts.length = 0;
	ran.length = 0;
});

afterEach(async () => {
	await server?.close();
	server = undefined;
	rmSync(dir, { recursive: true, force: true });
});

/** Signs in the way the page does, with a code the window showed. */
async function signIn(base: string): Promise<Response> {
	const { code } = sessions.mintCode();
	return fetch(`${base}/api/signin`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ code }),
	});
}

const snapshot = { revision: 3, workspaces: [] };
const drafts: [string, number[]][] = [];
/** The commands a phone's line ran. */
const ran: string[] = [];

async function start(): Promise<string> {
	const conversations = new WebConversations({
		of: () =>
			Promise.resolve({
				pagePort: false,
				snapshot: () =>
					Promise.resolve({
						transcript: { entries: [] } as never,
						revision: 7,
					}),
			}),
		onEvent: (listener) => {
			conversationEvent = listener as typeof conversationEvent;
		},
		draft: () => "half a thought",
		engine: undefined,
	});
	server = await startWebServer({
		host: "127.0.0.1",
		port: 0,
		sessions,
		shellRoot,
		palette: () => undefined,
		calls: {
			handler:
				(channel) =>
				(_event: never, ...args: unknown[]) => {
					asked.push({ channel, args });
					if (channel === CHANNELS.readEscalationEmbed)
						return {
							mediaType: "image/png",
							bytes: Buffer.from([137, 80, 78, 71]),
							signature: "s1",
						};
					return channel === CHANNELS.getSnapshot ? snapshot : undefined;
				},
			conversationWork: () =>
				new Map(
					Object.values(CONVERSATION_CHANNELS).map((channel) => [
						channel,
						(agentId: string, ...args: unknown[]) => {
							worked.push({ channel, agentId, args });
							return Promise.resolve(undefined);
						},
					]),
				),
			escalationDrafts: (stream, ids) => {
				drafts.push([stream, [...ids]]);
			},
			devhubLinkText: (link, markdown) =>
				markdown ? `[the place](${link})` : link,
			runCommand: (id) => {
				ran.push(id);
				return Promise.resolve(null);
			},
		},
		conversations: () => conversations,
		onPush: (listener) => {
			push = listener;
			return () => undefined;
		},
	});
	const base = `http://127.0.0.1:${String(server.port)}`;
	const signed = await signIn(base);
	cookie = (signed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	return base;
}

function call(base: string, name: string, args: unknown[], extra = {}) {
	return fetch(`${base}/api/call`, {
		method: "POST",
		headers: { "content-type": "application/json", cookie },
		body: JSON.stringify({ call: name, args, ...extra }),
	});
}

/** The page's event stream, read message by message. */
async function openStream(base: string) {
	const response = await fetch(`${base}/api/events`, { headers: { cookie } });
	expect(response.status).toBe(200);
	const reader = (response.body as ReadableStream<Uint8Array>).getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	const next = async (): Promise<{ channel: string; payload: unknown }> => {
		for (;;) {
			const end = buffer.indexOf("\n\n");
			if (end >= 0) {
				const block = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				const data = block
					.split("\n")
					.find((line) => line.startsWith("data: "));
				if (data !== undefined)
					return wireParse(data.slice(6)) as {
						channel: string;
						payload: unknown;
					};
				continue;
			}
			const { value, done } = await reader.read();
			if (done) throw new Error("the stream ended");
			buffer += decoder.decode(value, { stream: true });
		}
	};
	const hello = await next();
	expect(hello.channel).toBe("stream");
	return { id: hello.payload as string, next, close: () => reader.cancel() };
}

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
			const csp = page.headers.get("content-security-policy") ?? "";
			expect(csp).toContain("script-src 'self';");
			expect(csp).toContain("frame-ancestors 'none'");
		}
		const file = await fetch(`${base}/assets/web-abc.js`);
		expect(file.status).toBe(200);
		expect(file.headers.get("content-type")).toBe("text/javascript");
	});

	it("serves no file outside the build", async () => {
		const base = await start();
		for (const path of [
			"/assets/../../secret.js",
			"/assets/%2e%2e/%2e%2e/secret.js",
			"/assets/..%2f..%2fsecret.js",
		]) {
			const response = await fetch(`${base}${path}`);
			expect(await response.text()).not.toBe("secret");
		}
		for (const path of ["/assets/missing.js", "/assets/web.html"]) {
			const response = await fetch(`${base}${path}`);
			expect(response.status).toBe(404);
		}
	});

	it("answers no call and opens no stream without a sign-in", async () => {
		const base = await start();
		const none = await fetch(`${base}/api/call`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ call: "getSnapshot", args: [] }),
		});
		expect(none.status).toBe(401);
		expect(await none.json()).toEqual({
			error: "DevHub の QR コードを読み取ってサインインしてください。",
		});
		const wrong = await fetch(`${base}/api/events`, {
			headers: { cookie: "devhub_web=wrong" },
		});
		expect(wrong.status).toBe(401);
		expect(asked).toEqual([]);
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
		expect((await redeem()).status).toBe(401);
		const session = (await (
			await fetch(`${base}/api/session`, {
				headers: { cookie: set.split(";")[0] ?? "" },
			})
		).json()) as { expiresAt: number; warnAt: number };
		expect(session.warnAt).toBe(session.expiresAt - RENEW_WARNING_MS);
	});

	it("signs a phone out, and that cookie no longer works", async () => {
		const base = await start();
		const out = await fetch(`${base}/api/signout`, {
			method: "POST",
			headers: { "content-type": "application/json", cookie },
			body: "{}",
		});
		expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
		expect((await call(base, "getSnapshot", [])).status).toBe(401);
	});

	it("refuses a foreign Host, another origin and a body not JSON", async () => {
		const base = await start();
		expect(hostAllowed("evil.example.com")).toBe(false);
		expect(hostAllowed("devhub.tail1234.ts.net")).toBe(true);
		expect(hostAllowed("127.0.0.1:8787")).toBe(true);
		const foreign = await fetch(`${base}/api/call`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie,
				origin: "https://evil.example.com",
			},
			body: JSON.stringify({ call: "getSnapshot", args: [] }),
		});
		expect(foreign.status).toBe(403);
		const form = await fetch(`${base}/api/call`, {
			method: "POST",
			headers: { "content-type": "text/plain", cookie },
			body: "call=getSnapshot",
		});
		expect(form.status).toBe(415);
		expect(asked).toEqual([]);
	});
});

describe("what a phone may call", () => {
	it("answers a read by the window's own handler", async () => {
		const base = await start();
		const response = await call(base, "getSnapshot", []);
		expect(await response.json()).toEqual({ value: snapshot });
		expect(asked).toEqual([{ channel: CHANNELS.getSnapshot, args: [] }]);
	});

	it("refuses every call not on the list, whatever it is named", async () => {
		const base = await start();
		for (const name of [
			"openSettings",
			"showContextMenu",
			"sidebarPointer",
			"conversation.attach-not",
			"conversation.events",
			"conversation.port",
			"review.get",
			"toString",
			"__proto__",
			"constructor",
		]) {
			expect(WEB_CALLS).not.toContain(name);
			const response = await call(base, name, []);
			expect(response.status).toBe(403);
		}
		expect(asked).toEqual([]);
		expect(worked).toEqual([]);
	});

	it("dispatches what the window dispatches, as the window does", async () => {
		const base = await start();
		const intents = [
			{ type: "mark_agent_unread", agentId: "A1" },
			{ type: "stop_agent", agentId: "A1" },
			{ type: "open_workspace_picker" },
		];
		for (const intent of intents)
			expect((await call(base, "dispatch", [intent])).status).toBe(200);
		expect(asked).toEqual(
			intents.map((intent) => ({ channel: CHANNELS.dispatch, args: [intent] })),
		);
	});

	it("runs on the desktop what only the desktop shows: never refused for coming from a phone", async () => {
		const base = await start();
		const runs: [string, string, unknown[]][] = [
			["openModal", CHANNELS.openModal, [{ kind: "workspace-picker" }]],
			[
				"openLinkedFile",
				CHANNELS.openLinkedFile,
				["W", "/w/a.ts", { kind: "lines", from: 1, to: 2 }],
			],
			["openOrchestratorFile", CHANNELS.openOrchestratorFile, ["/w/b.ts"]],
			[
				"openFileInBrowser",
				CHANNELS.openFileInBrowser,
				["/w/report.html", "builtin", { agentId: "A" }],
			],
			["attachContainer", CHANNELS.attachContainer, ["W"]],
			["closeWorkspace", CHANNELS.closeWorkspace, ["W"]],
			["restartOrchestrator", CHANNELS.restartOrchestrator, [true]],
			["setOrchestratorMode", CHANNELS.setOrchestratorMode, ["saving"]],
		];
		for (const [name, , args] of runs)
			expect((await call(base, name, args)).status).toBe(200);
		expect(asked).toEqual(runs.map(([, channel, args]) => ({ channel, args })));
		for (const name of [
			"conversation.openFile",
			"conversation.continueInTerminal",
		])
			expect((await call(base, name, ["A1", "/w/a.ts"])).status).toBe(200);
		expect(worked.map((each) => each.channel)).toEqual([
			CONVERSATION_CHANNELS.openFile,
			CONVERSATION_CHANNELS.continueInTerminal,
		]);
	});

	it("sends a message with pictures, MCP and a permission prompt's answer, as the window does", async () => {
		const base = await start();
		const photo = "A".repeat(3 * 1024 * 1024);
		const send = {
			kind: "send",
			text: "look",
			images: [
				{
					mediaType: "image/jpeg",
					source: { kind: "data", base64: photo },
					label: "IMG_0001.jpg",
				},
			],
		};
		const answer = {
			kind: "answer",
			request: "R1",
			answer: { kind: "permission", allow: true },
		};
		const mcp = { kind: "mcp", request: { action: "refresh" } };
		for (const wire of [send, { kind: "interrupt" }, answer, mcp]) {
			expect(
				(await call(base, "conversation.command", ["A1", wire])).status,
			).toBe(200);
		}
		expect(worked.map((each) => each.args[0])).toEqual([
			send,
			{ kind: "interrupt" },
			answer,
			mcp,
		]);
		expect(
			(await call(base, "conversation.command", [7, { kind: "interrupt" }]))
				.status,
		).toBe(400);
		expect(worked).toHaveLength(4);
	});

	it("refuses an Agent's goal from the phone, saying to set it on the desktop, and still sends its messages", async () => {
		const base = await start();
		for (const request of [
			{ action: "set", objective: "全テストが通るまで直す" },
			{ action: "pause" },
			{ action: "resume" },
			{ action: "clear" },
		]) {
			const refused = await call(base, "conversation.command", [
				"A1",
				{ kind: "goal", request },
			]);
			expect(refused.status).toBe(403);
			expect(await refused.text()).toContain("デスクトップの DevHub で");
		}
		expect(worked).toHaveLength(0);
		const send = { kind: "send", text: "/goal は送らない", images: [] };
		expect(
			(await call(base, "conversation.command", ["A1", send])).status,
		).toBe(200);
		expect(worked.map((each) => each.args[0])).toEqual([send]);
	});

	it("reads an answer's and a question's pictures as the window does, bytes as bytes", async () => {
		const base = await start();
		expect(
			(await call(base, "conversation.readEmbedFile", ["A1", "/w/a.png"]))
				.status,
		).toBe(200);
		expect(worked.at(-1)).toEqual({
			channel: CONVERSATION_CHANNELS.readEmbedFile,
			agentId: "A1",
			args: ["/w/a.png"],
		});
		const read = await call(base, "readEscalationEmbed", ["/tmp/shot.png"]);
		const value = wireParse(await read.text()) as {
			value: { bytes: Uint8Array };
		};
		expect([...value.value.bytes]).toEqual([137, 80, 78, 71]);
		expect(asked.at(-1)).toEqual({
			channel: CHANNELS.readEscalationEmbed,
			args: ["/tmp/shot.png"],
		});
	});

	it("takes a sign-in's body small, a call's large", async () => {
		const base = await start();
		const big = await fetch(`${base}/api/signin`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code: "x".repeat(8 * 1024) }),
		});
		expect(big.status).toBe(413);
	});
});

describe("what is the phone's own, by its stream", () => {
	it("holds the questions it is answering while its stream is open", async () => {
		const base = await start();
		const { id, close } = await openStream(base);
		expect(
			(await call(base, "setEscalationDrafts", [[4, 9]], { stream: id }))
				.status,
		).toBe(200);
		expect(
			(await call(base, "setEscalationDrafts", [["x"]], { stream: id })).status,
		).toBe(400);
		expect(
			(await call(base, "setEscalationDrafts", [[1]], { stream: "other" }))
				.status,
		).toBe(409);
		expect(drafts).toEqual([[id, [4, 9]]]);
		await close();
		await expect.poll(() => drafts.at(-1)).toEqual([id, []]);
	});

	it("copies a devhub: link as the window would, Markdown included", async () => {
		const base = await start();
		const read = async (markdown: boolean) =>
			(await (
				await call(base, "devhubLinkText", ["devhub:agent/A1", markdown])
			).json()) as { value: string };
		expect((await read(true)).value).toBe("[the place](devhub:agent/A1)");
		expect((await read(false)).value).toBe("devhub:agent/A1");
	});
});

describe("a command from a phone", () => {
	it("runs only the commands whose act the phone has, named alone", async () => {
		const base = await start();
		const run = async (line: string) =>
			(await (await call(base, "runCommandLine", [line])).json()) as {
				value: unknown;
			};
		expect((await run("orchestrator_start")).value).toBeNull();
		expect((await run(" add_workspace ")).value).toBeNull();
		for (const line of [
			"quit",
			"terminal_access_full",
			"orchestrator_start --help",
			"orchestrator_start; quit",
			"pane split",
			"toString",
		])
			expect((await run(line)).value).toEqual({
				kind: "refused",
				why: NOT_A_PHONE_COMMAND,
			});
		expect(ran).toEqual(["orchestrator_start", "add_workspace"]);
		expect(asked).toEqual([]);
	});

	it("names each by a call the phone has already", () => {
		for (const command of Object.values(PHONE_COMMANDS))
			expect(WEB_CALLS).toContain(command.call);
	});
});

describe("a Workspace's switches from a phone", () => {
	it("sets what its Agents may do through the window's own call, and nothing else of the browser", async () => {
		const base = await start();
		const grant = { agentId: "a1", grant: "private", on: true };
		expect((await call(base, "setAgentAccess", ["W", grant])).status).toBe(200);
		expect(
			(await call(base, "setAgentAccess", ["W", { terminal: "full" }])).status,
		).toBe(200);
		expect(asked.slice(-2)).toEqual([
			{ channel: CHANNELS.setAgentAccess, args: ["W", grant] },
			{ channel: CHANNELS.setAgentAccess, args: ["W", { terminal: "full" }] },
		]);
		// No browser of its own: no tabs, no navigation.
		for (const call_ of ["browser.get", "browser.navigate"])
			expect((await call(base, call_, ["W"])).status).toBe(403);
	});
});

describe("the page's stream", () => {
	it("carries the window's pushes on the list, and no others", async () => {
		const base = await start();
		const stream = await openStream(base);
		push(CHANNELS.workspacePicker, { secret: "not for the phone" });
		push(CHANNELS.snapshotChanged, snapshot);
		expect(await stream.next()).toEqual({
			channel: CHANNELS.snapshotChanged,
			payload: snapshot,
		});
		await stream.close();
	});

	it("sends a stream opened (again) the latest of each push first", async () => {
		const base = await start();
		push(CHANNELS.snapshotChanged, { ...snapshot, old: true });
		push(CHANNELS.snapshotChanged, snapshot);
		push(CHANNELS.workspacePicker, { secret: "not for the phone" });
		const stream = await openStream(base);
		expect(await stream.next()).toEqual({
			channel: CHANNELS.snapshotChanged,
			payload: snapshot,
		});
		await stream.close();
	});

	it("follows a conversation it attached, and only that one", async () => {
		const base = await start();
		const stream = await openStream(base);
		const attached = await call(base, "conversation.attach", ["A1"], {
			stream: stream.id,
		});
		expect(await attached.json()).toEqual({
			value: {
				transcript: { entries: [] },
				revision: 7,
				draft: "half a thought",
			},
		});
		conversationEvent("A2", 1, { kind: "x" } as never);
		conversationEvent("A1", 8, { kind: "y" } as never);
		expect(await stream.next()).toEqual({
			channel: "conversation.events",
			payload: [["A1", 8, { kind: "y" }]],
		});
		await stream.close();
	});

	it("carries bytes on the stream as bytes, in a push and in a conversation's events", async () => {
		const base = await start();
		const stream = await openStream(base);
		push(CHANNELS.snapshotChanged, {
			...snapshot,
			picture: new Uint8Array([137, 80]),
		});
		const pushed = (await stream.next()).payload as { picture: unknown };
		expect(pushed.picture).toBeInstanceOf(Uint8Array);
		expect([...(pushed.picture as Uint8Array)]).toEqual([137, 80]);
		await call(base, "conversation.attach", ["A1"], { stream: stream.id });
		conversationEvent("A1", 8, {
			kind: "y",
			bytes: Buffer.from([78, 71]),
		} as never);
		const events = (await stream.next()).payload as [
			[string, number, { bytes: unknown }],
		];
		expect(events[0][2].bytes).toBeInstanceOf(Uint8Array);
		expect([...(events[0][2].bytes as Uint8Array)]).toEqual([78, 71]);
		await stream.close();
	});

	it("closes a stream a phone stopped reading rather than drop a conversation's events, so it reopens and follows afresh", async () => {
		const base = await start();
		const stream = await openStream(base);
		await call(base, "conversation.attach", ["A1"], { stream: stream.id });
		const said: string[] = [];
		const log = vi.spyOn(console, "log").mockImplementation((line) => {
			said.push(String(line));
		});
		try {
			// The phone reads nothing more: far more than any socket buffer.
			const big = "x".repeat(256 * 1024);
			for (let i = 0; i < 200; i += 1)
				conversationEvent("A1", i, { kind: big } as never);
			expect(said).toEqual([
				expect.stringMatching(
					/^\[devhub\] web stream .*: closed, .*never dropped$/u,
				),
			]);
			// The socket is cut: the page's EventSource sees it drop and reopens.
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
		const response = await call(base, "conversation.attach", ["A1"], {
			stream: "made-up",
		});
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
