import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import {
	cancelledFailure,
	drawnFailure,
	NamedFailure,
	namedFailureAt,
	wireIn,
} from "../model/failure.js";
import { cancelledIn } from "../ipc/cancelledAnswer.js";
import { maskOf } from "../model/redactions.js";
import { Refusal } from "../model/refusal.js";
import { handedOut } from "./secrets/handedOut.js";
import { ConfigError } from "../model/configError.js";
import { ruleMessage } from "../model/diagnosticReason.js";
import { RegionGone } from "./shell/regionInstances.js";
import { APP_ERROR_SUMMARY } from "../model/failureCatalogue.js";
import { shippedSources } from "../model/sourceImports.testKit.js";

vi.mock("./electron.js", () => ({
	electron: { session: { defaultSession: "default-session" } },
}));

const {
	guardIpc,
	isFromDevhubPage,
	pageIpcHandler,
	phoneIpc,
	refusedSenderMessage,
	reportMessageFailures,
	requestFailure,
} = await import("./pageIpc.js");

const DEFAULT = "default-session";
function event(
	url: string,
	options: { session?: unknown; subframe?: boolean; gone?: boolean } = {},
) {
	const frame = { url };
	const other = { url: "devhub-app://shell/index.html" };
	return {
		sender: {
			session: options.session ?? DEFAULT,
			mainFrame: options.subframe === true ? other : frame,
		},
		senderFrame: options.gone === true ? null : frame,
	} as never;
}

describe("who DevHub's IPC answers", () => {
	it("is DevHub's own page: the main frame of the default session, at devhub-app://shell", () => {
		expect(
			isFromDevhubPage(event("devhub-app://shell/index.html"), DEFAULT),
		).toBe(true);
		expect(
			isFromDevhubPage(event("devhub-app://shell/editor.html"), DEFAULT),
		).toBe(true);
	});

	it("is never a browser tab, a frame inside a page, another scheme, or a frame gone", () => {
		for (const [why, one] of [
			[
				"a tab: another session",
				event("https://example.com/", { session: "browser" }),
			],
			[
				"a tab that went to DevHub's scheme's URL",
				event("devhub-app://shell/index.html", { session: "browser" }),
			],
			["the web in the default session", event("https://example.com/")],
			["a file", event("file:///etc/passwd")],
			["a look-alike host", event("devhub-app://shell.evil/index.html")],
			[
				"a frame inside a page",
				event("devhub-app://shell/x.html", { subframe: true }),
			],
			["a frame gone", event("devhub-app://shell/index.html", { gone: true })],
		] as const) {
			expect(isFromDevhubPage(one, DEFAULT), why).toBe(false);
		}
	});
});

describe("the guard every handler is registered through", () => {
	function fakeIpc() {
		const handlers = new Map<string, (...args: unknown[]) => unknown>();
		const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
		return {
			handlers,
			listeners,
			ipc: {
				handle: (
					channel: string,
					listener: (...args: unknown[]) => unknown,
				) => {
					handlers.set(channel, listener);
				},
				on: (channel: string, listener: (...args: unknown[]) => void) => {
					listeners.set(channel, [...(listeners.get(channel) ?? []), listener]);
				},
				removeHandler: (channel: string) => {
					handlers.delete(channel);
				},
				removeListener: (channel: string, listener: unknown) => {
					listeners.set(
						channel,
						(listeners.get(channel) ?? []).filter((one) => one !== listener),
					);
				},
				off: (channel: string, listener: unknown) => {
					listeners.set(
						channel,
						(listeners.get(channel) ?? []).filter((one) => one !== listener),
					);
				},
			},
		};
	}
	const trusted = (one: { senderFrame: { url: string } | null }) =>
		one.senderFrame?.url.startsWith("devhub-app://shell/") === true;

	it("answers a page's invoke, and refuses anyone else's before the handler runs", async () => {
		const fake = fakeIpc();
		const refused: string[] = [];
		const guard = guardIpc(fake.ipc as never, trusted as never, (channel) =>
			refused.push(channel),
		);
		const ran: unknown[] = [];
		guard.handle("devhub:dispatch", (_event, intent) => {
			ran.push(intent);
			return "done";
		});
		const handler = fake.handlers.get("devhub:dispatch")!;
		expect(await handler(event("devhub-app://shell/index.html"), "a")).toBe(
			"done",
		);
		expect(() =>
			handler(event("https://evil.test/", { session: "browser" }), "b"),
		).toThrow(refusedSenderMessage("devhub:dispatch"));
		expect(ran).toEqual(["a"]);
		expect(refused).toEqual(["devhub:dispatch"]);
	});

	it("never lets a message's failure out of the door: it is the person's to hear, and a late region's is only logged", () => {
		const fake = fakeIpc();
		const failed: [string, unknown][] = [];
		const late: [string, string][] = [];
		const guard = guardIpc(
			fake.ipc as never,
			trusted as never,
			() => undefined,
			undefined,
			() => false,
			() => undefined,
			(channel, error) => failed.push([channel, error]),
			(channel, gone) => late.push([channel, gone.message]),
		);
		const bug = new Error("there is no side region 17 in the window");
		guard.on("devhub:page-host:start-pages", () => {
			throw bug;
		});
		guard.on("devhub:editor:start-hosts", () => {
			throw new RegionGone("editor", 4);
		});
		const send = (channel: string) =>
			fake.listeners.get(channel)![0]!(
				event("devhub-app://shell/index.html"),
				17,
			);
		expect(() => send("devhub:page-host:start-pages")).not.toThrow();
		expect(() => send("devhub:editor:start-hosts")).not.toThrow();
		expect(failed).toEqual([["devhub:page-host:start-pages", bug]]);
		expect(late).toEqual([
			[
				"devhub:editor:start-hosts",
				"the editor region 4 has gone from the window",
			],
		]);
	});

	it("leaves a late region's request unanswered, and names any other failure", async () => {
		const quiet = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const fake = fakeIpc();
		const late: string[] = [];
		const guard = guardIpc(
			fake.ipc as never,
			trusted as never,
			() => undefined,
			undefined,
			() => false,
			() => undefined,
			() => undefined,
			(channel) => late.push(channel),
		);
		guard.handle("devhub:pageHost:getPageHost", (_event, id) => {
			if (id === 3) throw new RegionGone("pageHost", 3);
			throw new Error(`there is no side region ${String(id)} in the window`);
		});
		const handler = fake.handlers.get("devhub:pageHost:getPageHost")!;
		const answered = vi.fn();
		void (
			handler(event("devhub-app://shell/index.html"), 3) as Promise<unknown>
		).then(answered, answered);
		await expect(
			handler(event("devhub-app://shell/index.html"), 99) as Promise<unknown>,
		).rejects.toThrow(/there is no side region 99/u);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(answered).not.toHaveBeenCalled();
		expect(late).toEqual(["devhub:pageHost:getPageHost"]);
		quiet.mockRestore();
	});

	it("leaves a request that failed once the shutdown let go of the runtimes unanswered, said as the quit's", async () => {
		const said = vi.spyOn(console, "log").mockImplementation(() => undefined);
		const quiet = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const fake = fakeIpc();
		let lettingGo = false;
		const guard = guardIpc(
			fake.ipc as never,
			trusted as never,
			() => undefined,
			undefined,
			() => false,
			() => undefined,
			() => undefined,
			() => undefined,
			(ended) => {
				if (lettingGo) console.log(`[devhub] quit: ${ended}`);
				return lettingGo;
			},
		);
		guard.handle("devhub:pane:shown", () => {
			throw new Error("tmux could not be started: DevHub is quitting");
		});
		const handler = fake.handlers.get("devhub:pane:shown")!;
		// Before the runtimes are let go of, a failure is a failure.
		await expect(
			handler(event("devhub-app://shell/index.html")) as Promise<unknown>,
		).rejects.toThrow(/DevHub is quitting/u);
		lettingGo = true;
		const answered = vi.fn();
		void (
			handler(event("devhub-app://shell/index.html")) as Promise<unknown>
		).then(answered, answered);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(answered).not.toHaveBeenCalled();
		expect(said).toHaveBeenCalledWith(
			"[devhub] quit: the devhub:pane:shown request in flight ended on: tmux could not be started: DevHub is quitting",
		);
		said.mockRestore();
		quiet.mockRestore();
	});

	it("answers a cancelled request as that, neither rejected (Electron logs it), logged nor told; the phone's way in throws it", async () => {
		const logged = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const fake = fakeIpc();
		const handlers = new Map<string, (...args: never[]) => unknown>();
		const guard = guardIpc(
			fake.ipc as never,
			trusted as never,
			() => undefined,
			handlers as never,
		);
		const told = vi.fn();
		reportMessageFailures(told);
		const stopped = cancelledFailure("検索はキャンセルされました。");
		guard.handle("devhub:lookup", () => Promise.reject(stopped));
		guard.on("devhub:said", () => {
			throw stopped;
		});
		const page = event("devhub-app://shell/index.html");
		const answer = await fake.handlers.get("devhub:lookup")!(page);
		expect(wireIn(new Error(cancelledIn(answer)))).toEqual(stopped.wire);
		fake.listeners.get("devhub:said")![0]!(page);
		await expect(
			Promise.resolve(handlers.get("devhub:lookup")!(page as never)),
		).rejects.toBe(stopped);
		expect(told).not.toHaveBeenCalled();
		expect(logged).not.toHaveBeenCalled();
		logged.mockRestore();
	});

	it("names every failure of a handler, carrying its cause", async () => {
		// The catch-all logs its cause's stack; not this test's to show.
		const quiet = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const fake = fakeIpc();
		const handlers = new Map<string, (...args: never[]) => unknown>();
		const guard = guardIpc(
			fake.ipc as never,
			trusted as never,
			() => undefined,
			handlers as never,
		);
		const cause = new Error("the disk is full");
		guard.handle("devhub:browser:act", () => {
			throw cause;
		});
		const worded = namedFailureAt("file_not_found", "/nowhere");
		guard.handle("devhub:voice:begin", () => Promise.reject(worded));
		const page = event("devhub-app://shell/side.html");

		const failure = await Promise.resolve(
			fake.handlers.get("devhub:browser:act")!(page),
		).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(NamedFailure);
		expect((failure as NamedFailure).wire.code).toBe("unexpected_failure");
		// The channel is the program's word: logged, never in the sentence.
		expect((failure as NamedFailure).wire.summary).toBe(
			APP_ERROR_SUMMARY.unexpected_failure,
		);
		expect((failure as NamedFailure).wire.detail).toContain("the disk is full");
		expect((failure as NamedFailure).cause).toBe(cause);

		// A failure already worded crosses as itself.
		await expect(
			Promise.resolve(fake.handlers.get("devhub:voice:begin")!(page)),
		).rejects.toBe(worded);

		// The phone's way in (`pageIpcHandler`) gets the same words.
		await expect(
			Promise.resolve(handlers.get("devhub:browser:act")!(page as never)),
		).rejects.toBeInstanceOf(NamedFailure);

		// A refused sender is not a failure of the request: its own sentence.
		expect(() =>
			fake.handlers.get("devhub:browser:act")!(
				event("https://evil.test/", { session: "browser" }),
			),
		).toThrow(refusedSenderMessage("devhub:browser:act"));
		quiet.mockRestore();
	});

	it("names a setting's refusal with where and why, and its code only to be copied", () => {
		const { wire } = requestFailure(
			new ConfigError({ code: "invalid_timeout", path: ["a", "timeout_ms"] }),
			"devhub:settings:change",
		);
		expect(drawnFailure(wire)).toEqual({
			level: "info",
			summary: APP_ERROR_SUMMARY.request_refused,
			detail: `a.timeout_ms: ${ruleMessage("invalid_timeout")}`,
			technical: `a.timeout_ms: ${ruleMessage("invalid_timeout")}（CONFIG_invalid_timeout）`,
		});
	});

	it("words a failure the same way for a call that reaches the work without IPC", () => {
		const failure = requestFailure(new Error("gone"), "devhub:conversation:x");
		// The channel is the program's word: logged, never in the sentence.
		expect(failure.wire.summary).toBe(APP_ERROR_SUMMARY.unexpected_failure);
		const worded = namedFailureAt("file_not_found");
		expect(requestFailure(worded, "devhub:x")).toBe(worded);
	});

	it("masks a secret value in a failure's words", () => {
		const value = "value-of-the-page-ipc-test";
		handedOut.add(value);
		for (const error of [
			new Refusal(`asked ${value}`, `${value} は使えません`),
			namedFailureAt("file_not_found", `${value} がありません`),
		]) {
			const said = requestFailure(error, "devhub:x");
			expect(said.message).not.toContain(value);
			expect(said.message).toContain(maskOf(value.length));
		}
	});

	it("drops anyone else's send, answers their sendSync with null, and removes by the listener given", () => {
		const fake = fakeIpc();
		const guard = guardIpc(
			fake.ipc as never,
			trusted as never,
			() => undefined,
		);
		const ran: unknown[] = [];
		const listener = (_event: unknown, value: unknown) => {
			ran.push(value);
		};
		guard.on("devhub:sync", listener as never);
		const [wrapped] = fake.listeners.get("devhub:sync")!;
		const page = {
			...(event("devhub-app://shell/index.html") as object),
			returnValue: undefined,
		};
		wrapped!(page, 1);
		const tab = {
			...(event("https://evil.test/") as object),
			returnValue: "unset",
		};
		wrapped!(tab, 2);
		expect(ran).toEqual([1]);
		expect(tab.returnValue).toBeNull();
		guard.removeListener("devhub:sync", listener as never);
		expect(fake.listeners.get("devhub:sync")).toEqual([]);
	});

	describe("while DevHub starts", () => {
		const page = event("devhub-app://shell/index.html");
		const starting = () => {
			const fake = fakeIpc();
			const waiting: (() => void)[] = [];
			const guard = guardIpc(
				fake.ipc as never,
				trusted as never,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				(channel, _given, serve) => {
					if (channel === "devhub:now") return false;
					waiting.push(serve);
					return true;
				},
			);
			return { fake, guard, waiting };
		};

		it("an ask that has to wait reaches its handler once it is served, and is answered then", async () => {
			const { fake, guard, waiting } = starting();
			const ran: unknown[] = [];
			guard.handle("devhub:later", (_event, given) => {
				ran.push(given);
				return `${String(given)} done`;
			});
			guard.on("devhub:said", (_event, given) => ran.push(given));
			guard.handle("devhub:now", () => "at once");
			const answer = fake.handlers.get("devhub:later")!(page, "first");
			fake.listeners.get("devhub:said")![0]!(page, "second");
			expect(await fake.handlers.get("devhub:now")!(page)).toBe("at once");
			expect(ran).toEqual([]);
			for (const serve of waiting) serve();
			expect(ran).toEqual(["first", "second"]);
			expect(await answer).toBe("first done");
		});

		it("one that is refused as it is served rejects, and the ones after it are served", async () => {
			const { fake, guard, waiting } = starting();
			guard.handle("devhub:refused", () => {
				throw new Error("not here");
			});
			guard.handle("devhub:later", () => "done");
			const refused = fake.handlers.get("devhub:refused")!(page);
			const later = fake.handlers.get("devhub:later")!(page);
			for (const serve of waiting) serve();
			await expect(refused).rejects.toThrow("not here");
			expect(await later).toBe("done");
		});
	});

	describe("what a phone alone may ask", () => {
		it("is reached by the phone's server, with a failure named as a page's is", async () => {
			const cause = new Error("the disk is full");
			const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
			phoneIpc().handle("devhub:phoneTest:keep", (_event, ...args) => args);
			phoneIpc().handle("devhub:phoneTest:fail", () => {
				throw cause;
			});
			const asked = (channel: string, ...args: unknown[]) =>
				Promise.resolve().then(() =>
					pageIpcHandler(channel)!({ sender: null } as never, ...args),
				);
			await expect(asked("devhub:phoneTest:keep", "A", 1)).resolves.toEqual([
				"A",
				1,
			]);
			await expect(asked("devhub:phoneTest:fail")).rejects.toBeInstanceOf(
				NamedFailure,
			);
			quiet.mockRestore();
		});

		it("is answered once, and is a call", () => {
			phoneIpc().handle("devhub:phoneTest:once", () => undefined);
			expect(() =>
				phoneIpc().handle("devhub:phoneTest:once", () => undefined),
			).toThrow(/answered twice/);
			expect(() => phoneIpc().on("devhub:phoneTest:said", () => {})).toThrow(
				/no call/,
			);
		});
	});

	describe("once DevHub has closed its pages on the way out", () => {
		// What crashed a quit while busy: a page's message, queued as the
		// window went, reached a handler that asked for the window
		// (`shell/lifecycle.ts`). The door is shut instead, by design.
		function closing() {
			const fake = fakeIpc();
			let closed = false;
			const said: string[] = [];
			const guard = guardIpc(
				fake.ipc as never,
				trusted as never,
				() => undefined,
				undefined,
				() => closed,
				(channel) => said.push(channel),
			);
			return {
				fake,
				guard,
				said,
				close: () => {
					closed = true;
				},
			};
		}
		const page = () => event("devhub-app://shell/index.html");

		it("runs no handler, never answers an invoke, and says the channel", async () => {
			const { fake, guard, said, close } = closing();
			const ran: unknown[] = [];
			guard.handle("devhub:toasts-size", (_event, size) => {
				ran.push(size);
				return "answered";
			});
			close();
			const answer = fake.handlers.get("devhub:toasts-size")!(page(), 1);
			const settled = await Promise.race([
				Promise.resolve(answer).then(() => "settled"),
				new Promise((resolve) => setTimeout(resolve, 20, "pending")),
			]);
			expect(settled).toBe("pending");
			expect(ran).toEqual([]);
			expect(said).toEqual(["devhub:toasts-size"]);
		});

		it("delivers no send, and answers a sendSync null", () => {
			const { fake, guard, said, close } = closing();
			const ran: unknown[] = [];
			guard.on("devhub:raise-failure", (_event, wire) => {
				ran.push(wire);
			});
			close();
			const sync = { ...(page() as object), returnValue: "unset" };
			fake.listeners.get("devhub:raise-failure")![0]!(sync, "failure");
			expect(ran).toEqual([]);
			expect(sync.returnValue).toBeNull();
			expect(said).toEqual(["devhub:raise-failure"]);
		});

		it("answers a channel whose service has let go of it with the closed door, not Electron's 'no handler'", async () => {
			const { fake, guard, said, close } = closing();
			guard.handle("devhub:terminal:attach", () => "attached");
			close();
			guard.removeHandler("devhub:terminal:attach");
			const door = fake.handlers.get("devhub:terminal:attach");
			expect(door).toBeDefined();
			const settled = await Promise.race([
				Promise.resolve(door!(page())).then(() => "settled"),
				new Promise((resolve) => setTimeout(resolve, 20, "pending")),
			]);
			expect(settled).toBe("pending");
			expect(said).toEqual(["devhub:terminal:attach"]);
		});

		it("removes a handler outright while DevHub runs", () => {
			const { fake, guard } = closing();
			guard.handle("devhub:x", () => undefined);
			guard.removeHandler("devhub:x");
			expect(fake.handlers.has("devhub:x")).toBe(false);
		});
	});
});

/**
 * Whether a source names Electron's `ipcMain` in its code — as an
 * identifier, a property, a binding or a string — whatever the comments
 * say. Read by the parser, not by a pattern, so a new spelling of the same
 * reach (a destructuring across lines, an alias, `electron["ipcMain"]`, a
 * re-export) cannot slip past it. Nothing outside `pageIpc.ts` has a reason
 * to say the word: the guarded registrations are `ipc`.
 */
function namesIpcMain(path: string, text: string): boolean {
	// Only a file that has the word at all can name it; most do not.
	if (!text.includes("ipcMain")) return false;
	const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
	const visit = (node: ts.Node): boolean => {
		if (
			(ts.isIdentifier(node) ||
				ts.isStringLiteralLike(node) ||
				ts.isPrivateIdentifier(node)) &&
			node.text === "ipcMain"
		)
			return true;
		return ts.forEachChild(node, visit) ?? false;
	};
	return visit(source);
}

/**
 * Every IPC handler of DevHub's main process goes through `pageIpc`: a
 * file that reaches Electron's `ipcMain` any other way — a new handler
 * registered on it unguarded — fails here.
 */
describe("no handler outside the guard", () => {
	const files = shippedSources().filter(({ path }) => path.startsWith("main/"));

	it("reaches ipcMain only in pageIpc.ts", () => {
		const raw = files.filter(
			({ path, text }) =>
				path !== "main/pageIpc.ts" && namesIpcMain(path, text),
		);
		expect(raw.map(({ path }) => path)).toEqual([]);
	});

	it("sees every way of naming it: member, destructuring, alias, string key, re-export", () => {
		const reached = [
			"electron.ipcMain.handle('x', f);",
			"electron?.ipcMain.on('x', f);",
			"const { app,\n\tipcMain,\n\tprotocol } = electron;",
			"const { ipcMain: main } = electron;",
			"const e = electron; e.ipcMain.handle('x', f);",
			'electron["ipcMain"].handle("x", f);',
			"Reflect.get(electron, 'ipcMain');",
			'export { ipcMain } from "electron";',
			'import { ipcMain as main } from "electron";',
			"const main = require('electron').ipcMain;",
		];
		expect(reached.filter((text) => !namesIpcMain("x.ts", text))).toEqual([]);
		expect(
			namesIpcMain(
				"x.ts",
				"// ipcMain in a comment\n/** `ipcMain` */ const ipc = pageIpc();",
			),
		).toBe(false);
	});

	it("takes Electron's whole module only in electron.ts, so ipcMain cannot come another way", () => {
		const raw = files.filter(
			({ path, text }) =>
				path !== "electron.ts" &&
				(/(require\(\s*["']electron["']\s*\)|createRequire\([^)]*\)\(\s*["']electron["']\s*\))/u.test(
					text,
				) ||
					/import\s+(\*\s+as\s+\w+|\w+)\s*(,\s*\{[^}]*\})?\s*from\s*["']electron["']/u.test(
						text,
					) ||
					/import\(\s*["']electron["']\s*\)/u.test(text)),
		);
		expect(raw.map(({ path }) => path)).toEqual([]);
	});

	// A browser tab's zoom was the one web contents' own IPC; it is now its
	// element's CSS zoom in the document, and a tab's one preload asks
	// nothing of main (`preload/tabPage.ts`).
	it("answers no web contents' own IPC: every handler is behind the guard", () => {
		const scoped = files.filter(({ text }) =>
			/\.ipc\s*\.\s*(on|once|handle|handleOnce)\s*\(/u.test(text),
		);
		expect(scoped.map(({ path }) => path)).toEqual([]);
	});

	it("finds the handlers it guards (the scan reads the registrations)", () => {
		const registering = files
			.filter(({ text }) => /\bpageIpc\(\)/u.test(text))
			.map(({ path }) => path)
			.sort();
		expect(registering).toEqual(
			expect.arrayContaining([
				"shell/appController.ts",
				"shell/bootstrapShell.ts",
				"shell/settingsWindow.ts",
				"shell/taskManagerWindow.ts",
				"shell/tokenManagerWindow.ts",
				"shell/framesProtocol.ts",
				"terminal/service.ts",
			]),
		);
	});
});
