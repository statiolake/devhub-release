/**
 * What DevHub looks like, told to whatever wears it (`windowLook.ts`): each
 * wearer hears a change.
 * What the look is made of is `main/shell/snapshotWire.ts`'s and `shellTheme.ts`'s.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../../model/config.js";
import type { ShellTheme } from "./shellTheme.js";
import { quietNotices } from "./notices.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

/** What happened to the main window, in order. */
let window: string[] = [];
/** Close the list that stands, nothing chosen. */
let closeList: () => void = () => undefined;
vi.mock("./shellWindow.js", async (original) => ({
	...(await original<typeof import("./shellWindow.js")>()),
	shellWindow: () => ({
		comeForward: () => {
			window.push("forward");
		},
		modals: {
			choose: ({ kind }: { readonly kind: string }) => {
				window.push(kind);
				return new Promise<number>((resolve) => {
					closeList = () => {
						resolve(-1);
					};
				});
			},
		},
	}),
}));

let theme: ShellTheme | undefined;
vi.mock("./shellTheme.js", async (original) => ({
	...(await original<typeof import("./shellTheme.js")>()),
	shellThemeIfInstalled: () => theme,
}));

const { WindowLook } = await import("./windowLook.js");

beforeEach(() => {
	window = [];
	theme = undefined;
});

function world() {
	const told: string[] = [];
	const look = new WindowLook({
		config: defaultConfig,
		model: () => ({ terminalZoomPercent: 100 }),
		notices: quietNotices(),
		editors: () => ({ publishTheme: () => told.push("editors") }),
		extensionHosts: () => ({ themeChanged: () => told.push("extensions") }),
		publishLayoutState: () => told.push("layout"),
	});
	return { look, told };
}

describe("a change of what DevHub looks like", () => {
	it("is heard by the Editors, the extensions and the layout", () => {
		const { look, told } = world();
		look.publishAppearance();
		expect(told).toEqual(["editors", "extensions", "layout"]);
	});

	it("is the same each time it is asked, until something of it moves", () => {
		const { look } = world();
		expect(look.appearance()).toEqual(look.appearance());
	});

	it("gives the Editor the terminals' font", () => {
		const { look } = world();
		const { terminalFontFamily, terminalFontSize, terminalLineHeight } =
			look.appearance();
		expect(look.editorFont()).toEqual({
			family: terminalFontFamily,
			size: terminalFontSize,
			lineHeight: terminalLineHeight,
		});
	});
});

describe("Theme: Preview…", () => {
	beforeEach(() => {
		theme = fakeOf<ShellTheme>("ShellTheme", {
			available: () => [{ name: "Paper", kind: "light", origin: "devhub" }],
			wornName: () => "Paper",
			temporaryTheme: () => undefined,
			wearTemporarily: () => undefined,
		});
	});

	it("lists the themes on the main window", () => {
		const { look } = world();
		look.openThemePreview();
		expect(window).toEqual(["theme-preview"]);
		closeList();
	});

	it("asked for again while the list stands, brings the window forward and opens no second one", () => {
		const { look } = world();
		look.openThemePreview();
		look.openThemePreview();
		expect(window).toEqual(["theme-preview", "forward"]);
		closeList();
	});
});
