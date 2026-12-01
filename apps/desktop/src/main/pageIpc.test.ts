import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.mock("./electron.js", () => ({
	electron: { session: { defaultSession: "default-session" } },
}));

const { guardIpc, isDevhubPage, refusedSenderMessage } = await import(
	"./pageIpc.js"
);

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
		expect(isDevhubPage(event("devhub-app://shell/index.html"), DEFAULT)).toBe(
			true,
		);
		expect(isDevhubPage(event("devhub-app://shell/editor.html"), DEFAULT)).toBe(
			true,
		);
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
			expect(isDevhubPage(one, DEFAULT), why).toBe(false);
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
});

/**
 * Every IPC handler of DevHub's main process goes through `pageIpc`: a
 * file that reaches Electron's `ipcMain` any other way — a new handler
 * registered on it unguarded — fails here.
 */
describe("no handler outside the guard", () => {
	const root = fileURLToPath(new URL(".", import.meta.url));
	function sources(directory: string): string[] {
		return readdirSync(directory).flatMap((name) => {
			const path = join(directory, name);
			if (statSync(path).isDirectory()) return sources(path);
			return /\.(c|m)?ts$/u.test(name) && !/\.test\.ts$/u.test(name)
				? [path]
				: [];
		});
	}
	const files = sources(root).map((path) => ({
		path: relative(root, path),
		text: readFileSync(path, "utf8"),
	}));

	it("reaches ipcMain only in pageIpc.ts", () => {
		const raw = files.filter(
			({ path, text }) =>
				path !== "pageIpc.ts" &&
				(/\belectron\s*\.\s*ipcMain\b/u.test(text) ||
					/import\s*\{[^}]*\bipcMain\b[^}]*\}\s*from\s*["']electron["']/u.test(
						text,
					) ||
					/\bipcMain\s*:\s*electron\b/u.test(text) ||
					/require\(\s*["']electron["']\s*\)\s*\.\s*ipcMain/u.test(text)),
		);
		expect(raw.map(({ path }) => path)).toEqual([]);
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

	it("answers a web contents' own IPC only for a browser tab's zoom", () => {
		const scoped = files.filter(({ text }) =>
			/\.ipc\s*\.\s*(on|once|handle|handleOnce)\s*\(/u.test(text),
		);
		expect(scoped.map(({ path }) => path)).toEqual([
			"browser/workspaceBrowser.ts",
		]);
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
				"terminal/service.ts",
			]),
		);
	});
});
