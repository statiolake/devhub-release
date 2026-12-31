/**
 * The sheet of `import_from_browser` (`browserImport.ts`): it can only be
 * answered with sites it offered, by its own id, once. What is read and kept
 * is `browser/cookieImport.test.ts`'s.
 */

import { CANCELLED } from "../../ipc/quickPick.js";
import { anAct } from "../questions/questions.testKit.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportChoice } from "../../model/cookieSites.js";
import type {
	CookieImportPorts,
	ImportSheet,
} from "../browser/cookieImport.js";
import { quietNotices } from "./notices.testKit.js";
import type { BrowserImportPorts } from "./browserImport.js";

interface Sheet {
	readonly id: string;
	readonly request: { readonly kind: string; readonly importId: string };
	readonly closed: () => void;
}
let sheets: Sheet[] = [];
const modals = {
	openWatched: (
		request: Sheet["request"],
		_act: unknown,
		closed: () => void,
	) => {
		const id = `sheet-${String(sheets.length + 1)}`;
		sheets.push({ id, request, closed });
		return id;
	},
	closeModal: (id: string, _answer: unknown) => {
		const closing = sheets.find((one) => one.id === id);
		sheets = sheets.filter((one) => one.id !== id);
		closing?.closed();
	},
};
vi.mock("./shellWindow.js", () => ({
	shellWindow: () => ({ modals }),
}));
let offered: ImportSheet;
let chosen: (ImportChoice | undefined)[] = [];
vi.mock("../browser/cookieImport.js", async (original) => ({
	...(await original<typeof import("../browser/cookieImport.js")>()),
	importFromBrowser: async (ports: CookieImportPorts) => {
		chosen.push(await ports.chooseSites(offered));
	},
}));

const { BrowserImport } = await import("./browserImport.js");

const importing = () =>
	new BrowserImport({
		config: () => ({ credentials: { sources: [] } }),
		questions: { act: () => anAct(), pick: async () => undefined },
		notices: quietNotices(),
		secrets: {} as BrowserImportPorts["secrets"],
		keptCookies: () => ({}) as ReturnType<BrowserImportPorts["keptCookies"]>,
	});

beforeEach(() => {
	sheets = [];
	chosen = [];
	offered = {
		source: "Google Chrome",
		sites: [
			{ site: "example.com", cookies: 2, passwords: 1 },
			{ site: "example.org", cookies: 1, passwords: 0 },
			{
				site: "example.org",
				cookies: 0,
				passwords: 1,
				replaces: { ref: "devhub://web/a", host: "example.org", user: "alice" },
			},
		],
		same: 0,
		keptOut: undefined,
	};
});

describe("the sites to import, asked of the person", () => {
	it("are the ones picked, and the sheet goes with its answer", async () => {
		const one = importing();
		const done = one.importFromBrowser();
		const sheet = sheets[0]!;
		one.answerCookieImport(sheet.request.importId, {
			cookies: ["example.org"],
			passwords: ["example.com"],
			replace: ["devhub://web/a"],
		});
		await done;
		expect(chosen).toEqual([
			{
				cookies: ["example.org"],
				passwords: ["example.com"],
				replace: ["devhub://web/a"],
			},
		]);
		expect(sheets).toEqual([]);
		// Answered: there is no such sheet any more.
		expect(() =>
			one.answerCookieImport(sheet.request.importId, {
				cookies: [],
				passwords: [],
				replace: [],
			}),
		).toThrow("no cookie import sheet");
	});

	it("can only be what the sheet offered, each for its own kind", () => {
		const one = importing();
		void one.importFromBrowser();
		const { importId } = sheets[0]!.request;
		for (const answer of [
			{ cookies: ["example.net"], passwords: [], replace: [] },
			{ cookies: [], passwords: ["example.org"], replace: [] },
			{ cookies: [], passwords: [], replace: ["devhub://web/b"] },
		])
			expect(() => one.answerCookieImport(importId, answer)).toThrow(
				"not all ones the import's sheet offered; nothing was imported",
			);
		expect(() =>
			one.answerCookieImport("another", {
				cookies: [],
				passwords: [],
				replace: [],
			}),
		).toThrow("no cookie import sheet");
		expect(chosen).toEqual([]);
		expect(sheets).toHaveLength(1);
	});

	it("are none when the person closes the sheet", async () => {
		const one = importing();
		const done = one.importFromBrowser();
		modals.closeModal(sheets[0]!.id, CANCELLED);
		await done;
		expect(chosen).toEqual([undefined]);
	});
});
