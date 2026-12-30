import { describe, expect, it, vi } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";

const opened: string[] = [];
vi.mock("../electron.js", () => ({
	electron: {
		shell: {
			openExternal: (url: string) => {
				opened.push(url);
				return Promise.resolve();
			},
		},
	},
}));

const { sendLinksToTheBrowser, setLinkOpener, staysInItsFrame } = await import(
	"./externalLinks.js"
);

type Listener = (event: {
	url: string;
	isMainFrame: boolean;
	preventDefault: () => void;
}) => void;

describe("a frame inside one of DevHub's pages", () => {
	it("stays on the document it was given", () => {
		const listeners = new Map<string, Listener>();
		const contents = fakeOf<Electron.WebContents>("WebContents", {
			setWindowOpenHandler: () => undefined,
			on: (event: string, listener: Listener) => listeners.set(event, listener),
		});
		sendLinksToTheBrowser(contents);
		const navigate = (url: string, isMainFrame: boolean) => {
			const preventDefault = vi.fn();
			listeners.get("will-frame-navigate")!({
				url,
				isMainFrame,
				preventDefault,
			});
			return preventDefault.mock.calls.length > 0;
		};
		expect(navigate("about:srcdoc", false)).toBe(false);
		expect(navigate("https://example.com/?leak", false)).toBe(true);
		expect(navigate("data:text/html,<p>x", false)).toBe(true);
		expect(navigate("devhub-app://agents.html", false)).toBe(true);
		expect(navigate("https://example.com", true)).toBe(false);
		// Nobody asked for it.
		expect(opened).toEqual([]);
		expect(staysInItsFrame("about:blank")).toBe(true);
	});
});

describe("the window's document", () => {
	it("never navigates and opens no window; a link out goes to the browser", () => {
		opened.length = 0;
		const listeners = new Map<string, (...args: unknown[]) => void>();
		let windowOpen:
			| ((details: { url: string }) => { action: string })
			| undefined;
		const contents = fakeOf<Electron.WebContents>("WebContents", {
			setWindowOpenHandler: (handler: typeof windowOpen) => {
				windowOpen = handler;
			},
			on: (event: string, listener: (...args: unknown[]) => void) =>
				listeners.set(event, listener),
		});
		sendLinksToTheBrowser(contents);
		const navigate = (url: string) => {
			const preventDefault = vi.fn();
			listeners.get("will-navigate")!({ preventDefault }, url);
			return preventDefault.mock.calls.length > 0;
		};
		for (const url of [
			"devhub-app://shell/index.html?other",
			"devhub-app://diagrams/mermaid-frame.html",
			"about:blank",
			"https://example.com/",
			"file:///etc/passwd",
		])
			expect(navigate(url), url).toBe(true);
		for (const url of [
			"about:blank",
			"devhub-app://shell/index.html",
			"https://example.com/w",
		])
			expect(windowOpen!({ url }).action, url).toBe("deny");
		// The links wait for the app's opener: never past it to the system's handler,
		// whatever the timing.
		expect(opened).toEqual([]);
		const handed: string[] = [];
		setLinkOpener((url) => {
			handed.push(url);
			return Promise.resolve();
		});
		expect(handed).toEqual(["https://example.com/", "https://example.com/w"]);
		navigate("mailto:a@example.com");
		expect(handed.at(-1)).toBe("mailto:a@example.com");
		expect(opened).toEqual([]);
	});
});
