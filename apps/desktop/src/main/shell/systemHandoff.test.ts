import { describe, expect, it, vi } from "vitest";
import { Refusal } from "../../model/refusal.js";
import { hushed } from "../../model/console.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type { CheckHandler, RequestHandler } from "../permissionHandlers.js";
import {
	holdSession,
	navigationLine,
	openWithSystem,
} from "./systemHandoff.js";

/** A path that is there. */
const HERE = import.meta.dirname;

const openPath = vi.hoisted(() => vi.fn<(path: string) => Promise<string>>());
vi.mock("../electron.js", () => ({ electron: { shell: { openPath } } }));

const PAGE = "contents 7, https://example.slack.com/ssb/redirect (window)";

describe("a file or folder opened with the system", () => {
	it("is opened, and one the system would not open is refused with its path and why", async () => {
		openPath.mockResolvedValueOnce("");
		await expect(openWithSystem(HERE)).resolves.toBeUndefined();
		openPath.mockResolvedValueOnce("no application");
		const refused = await openWithSystem(HERE).catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(Refusal);
		expect((refused as Refusal).shown).toContain(
			`${HERE} を開けませんでした（no application）。`,
		);
	});

	it("is refused where it is not there, which the system says nothing of on Linux", async () => {
		openPath.mockClear();
		openPath.mockResolvedValue("");
		const gone = `${HERE}/not-there`;
		await expect(openWithSystem(gone)).rejects.toMatchObject({
			shown: expect.stringContaining(
				`${gone} を開けませんでした（ファイルかフォルダがありません）。`,
			) as string,
		});
		expect(openPath).not.toHaveBeenCalled();
	});
});

describe("a session held", () => {
	/** What `permission` comes to in it, `handler` having been set after. */
	function heldWith(handler?: {
		request: RequestHandler;
		check: CheckHandler;
	}) {
		let request: RequestHandler = null;
		let check: CheckHandler = null;
		const session = fakeOf<Electron.Session>("Session", {
			storagePath: null,
			setPermissionRequestHandler: (next: RequestHandler) => {
				request = next;
			},
			setPermissionCheckHandler: (next: CheckHandler) => {
				check = next;
			},
		});
		holdSession(session);
		if (handler !== undefined) {
			session.setPermissionRequestHandler(handler.request);
			session.setPermissionCheckHandler(handler.check);
		}
		const contents = fakeOf<Electron.WebContents>("WebContents", {
			id: 7,
			isDestroyed: () => false,
			getURL: () => "https://example.com/",
		});
		type Asked = Parameters<NonNullable<RequestHandler>>;
		return {
			asked: (permission: Asked[1]) => {
				const answer = vi.fn();
				request!(contents, permission, answer, {} as Asked[3]);
				return answer.mock.calls;
			},
			checked: (permission: Parameters<NonNullable<CheckHandler>>[1]) =>
				check!(contents, permission, "https://example.com", {
					isMainFrame: true,
				}),
		};
	}

	it("launches no app by Chromium's hand, whatever the handler answers", () => {
		hushed("warn");
		const request = vi.fn<NonNullable<RequestHandler>>((_c, _p, answer) => {
			answer(true);
		});
		const held = heldWith({ request, check: () => true });
		expect(held.asked("openExternal")).toEqual([[false]]);
		expect(request).toHaveBeenCalledOnce();
		expect(held.checked("openExternal")).toBe(false);
		expect(held.asked("notifications")).toEqual([[true]]);
		expect(held.checked("notifications")).toBe(true);
	});

	it("grants nothing while no handler is set", () => {
		hushed("warn");
		const held = heldWith();
		for (const permission of ["openExternal", "notifications"] as const) {
			expect(held.asked(permission)).toEqual([[false]]);
			expect(held.checked(permission)).toBe(false);
		}
	});
});

describe("a navigation to another app, said as it starts", () => {
	it("says a frame's navigation to an app's scheme, with its page and initiator", () => {
		const line = navigationLine(
			{
				url: "slack://channel?team=T1",
				isMainFrame: false,
				isSameDocument: false,
				frameUrl: "https://example.slack.com/ssb/redirect",
				initiator: "https://example.slack.com",
			},
			PAGE,
			true,
		);
		expect(line).toBe(
			`[devhub] handoff: a navigation to slack://channel?team=T1 starts in ${PAGE}, a subframe (https://example.slack.com/ssb/redirect), started by the page https://example.slack.com`,
		);
	});

	it("says one the browser started, and a session not held as the anomaly", () => {
		const line = navigationLine(
			{ url: "slack://open", isMainFrame: true, isSameDocument: false },
			PAGE,
			false,
		);
		expect(line).toContain("the main frame");
		expect(line).toContain("no initiating frame");
		expect(line).toContain("its session is NOT held");
	});

	it("says nothing of the web, a blank page, or a same-document move", () => {
		for (const url of [
			"https://app.slack.com/client",
			"about:blank",
			"data:text/html,x",
		])
			expect(
				navigationLine(
					{ url, isMainFrame: true, isSameDocument: false },
					PAGE,
					true,
				),
			).toBeUndefined();
		expect(
			navigationLine(
				{ url: "slack://open", isMainFrame: true, isSameDocument: true },
				PAGE,
				true,
			),
		).toBeUndefined();
	});
});
