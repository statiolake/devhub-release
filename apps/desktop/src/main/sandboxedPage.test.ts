import { EventEmitter } from "node:events";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../model/temp.testKit.js";

type Block = (details: object, answer: (said: object) => void) => void;

const session = {
	serve: undefined as ((request: Request) => Promise<Response>) | undefined,
	blocked: undefined as { urls: string[]; answer: Block } | undefined,
	asks: undefined as
		| ((page: object, what: string, answer: (yes: boolean) => void) => void)
		| undefined,
	checks: undefined as (() => boolean) | undefined,
};
const views: {
	readonly preferences: Electron.WebPreferences;
	readonly contents: EventEmitter & { opens?: () => { action: string } };
}[] = [];

vi.mock("./electron.js", () => ({
	electron: {
		session: {
			fromPartition: () => ({
				protocol: {
					handle: (_scheme: string, serve: typeof session.serve) => {
						session.serve = serve;
					},
				},
				webRequest: {
					onBeforeRequest: ({ urls }: { urls: string[] }, answer: Block) => {
						session.blocked = { urls, answer };
					},
				},
				setPermissionRequestHandler: (asks: typeof session.asks) => {
					session.asks = asks;
				},
				setPermissionCheckHandler: (checks: typeof session.checks) => {
					session.checks = checks;
				},
			}),
		},
		WebContentsView: class {
			readonly webContents = Object.assign(new EventEmitter(), {
				opens: undefined as (() => { action: string }) | undefined,
				setWindowOpenHandler(opens: () => { action: string }) {
					this.opens = opens;
				},
				loadURL: () => Promise.resolve(),
			});
			constructor(made: { webPreferences: Electron.WebPreferences }) {
				views.push({
					preferences: made.webPreferences,
					contents: this.webContents,
				});
			}
		},
	},
}));

const { openSandboxedPage } = await import("./sandboxedPage.js");

const directory = makeTempDir("devhub-sandboxed-page-");
writeFileSync(join(directory, "index.html"), "<title>page</title>");
writeFileSync(join(directory, "notes"), "no kind DevHub serves");
openSandboxedPage(
	{ name: "uiRunner", csp: (file) => `for ${file}`, label: "test" },
	"part",
	directory,
);

describe("a sandboxed page", () => {
	it("is confined, and is not slowed for being unseen", () => {
		expect(views[0]?.preferences).toMatchObject({
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			nodeIntegrationInWorker: false,
			nodeIntegrationInSubFrames: false,
			webSecurity: true,
			backgroundThrottling: false,
		});
	});

	it("opens no window and goes nowhere", () => {
		const { contents } = views[0]!;
		expect(contents.opens?.()).toEqual({ action: "deny" });
		const preventDefault = vi.fn();
		contents.emit("will-navigate", { preventDefault });
		expect(preventDefault).toHaveBeenCalledOnce();
	});

	it("reaches no network and is given no permission", () => {
		expect(session.blocked?.urls).toEqual([
			"http://*/*",
			"https://*/*",
			"ws://*/*",
			"wss://*/*",
		]);
		const request = vi.fn();
		session.blocked?.answer({}, request);
		expect(request).toHaveBeenCalledWith({ cancel: true });
		const permission = vi.fn();
		session.asks?.({}, "media", permission);
		expect(permission).toHaveBeenCalledWith(false);
		expect(session.checks?.()).toBe(false);
	});

	it("is served its own build's files, each under its policy, and nothing else", async () => {
		const at = async (path: string) =>
			session.serve!(new Request(`http://part/${path}`));
		const page = await at("index.html");
		expect(await page.text()).toBe("<title>page</title>");
		expect(page.headers.get("content-security-policy")).toBe("for index.html");
		for (const path of ["notes", "..%2f..%2fetc%2fpasswd.txt"])
			expect((await at(path)).status, path).toBe(404);
	});
});
