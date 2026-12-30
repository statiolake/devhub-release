import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { BrowserFile } from "./browserFile.js";
import { browserSession, handlePermissions } from "./session.js";
import type { BrowserSessionHooks } from "./session.js";
import { fakeOf } from "../../model/fake.testKit.js";

const electron = vi.hoisted(() => ({
	session: { fromPartition: (_partition: string): unknown => undefined },
}));
vi.mock("../electron.js", () => ({ electron }));

const SITE = "https://a.example.com";

/** The person has said `said`, and answers `answer` to what they are asked. */
function profile(
	said: Readonly<Record<string, boolean>> = {},
	answer = () => Promise.resolve(true),
) {
	const asked: (readonly string[])[] = [];
	const outside: string[] = [];
	let request: (...args: unknown[]) => void = () => undefined;
	let check: (...args: unknown[]) => boolean = () => false;
	handlePermissions(
		fakeOf<Electron.Session>("Session", {
			setPermissionRequestHandler: (next: typeof request) => (request = next),
			setPermissionCheckHandler: (next: typeof check) => (check = next),
		}),
		(_contents, permissions) => {
			asked.push(permissions);
			return answer();
		},
		(_contents, permission) => said[permission],
		(_contents, url) => outside.push(url),
	);
	return {
		asked,
		outside,
		request: (
			permission: string,
			mediaTypes?: readonly string[],
			externalURL?: string,
		) =>
			new Promise<boolean>((answered) => {
				request({ getURL: () => SITE }, permission, answered, {
					requestingUrl: `${SITE}/call`,
					externalURL,
					...(mediaTypes === undefined ? {} : { mediaTypes }),
				});
			}),
		check: (permission: string, mediaType?: string) =>
			check(null, permission, SITE, { mediaType }),
	};
}

describe("what is granted without asking", () => {
	it("is refused where it is held back of the page as it is, and asks nobody", async () => {
		const copy = "clipboard-sanitized-write";
		const open = profile();
		expect(await open.request(copy)).toBe(true);
		expect(open.check(copy)).toBe(true);
		const held = profile({ [copy]: false, notifications: true });
		expect(await held.request(copy)).toBe(false);
		expect(held.check(copy)).toBe(false);
		expect(await held.request("notifications")).toBe(false);
		expect([...open.asked, ...held.asked]).toEqual([]);
	});
});

describe("another app", () => {
	it("is never Chromium's to open, whatever was said: the link goes to the person", async () => {
		const { asked, outside, request, check } = profile({ openExternal: true });
		expect(
			await request("openExternal", undefined, "zoommtg://example.com/join"),
		).toBe(false);
		expect(outside).toEqual(["zoommtg://example.com/join"]);
		expect(check("openExternal")).toBe(false);
		expect(asked).toEqual([]);
	});
});

describe("an ask nobody answered", () => {
	it("is refused", async () => {
		const { request } = profile({}, () => Promise.reject(new Error("gone")));
		expect(await request("geolocation")).toBe(false);
	});
});

describe("the profile the person signs in with", () => {
	it("opens no local file", async () => {
		const schemes = new Map<string, (request: Request) => unknown>();
		electron.session.fromPartition = () =>
			fakeOf<Electron.Session>("Session", {
				getUserAgent: () => "",
				setUserAgent: () => undefined,
				setPermissionRequestHandler: () => undefined,
				setPermissionCheckHandler: () => undefined,
				on: () => undefined,
				protocol: {
					handle: (scheme: string, how: (request: Request) => unknown) =>
						schemes.set(scheme, how),
				},
			});
		browserSession(fakeOf<BrowserSessionHooks>("BrowserSessionHooks", {}));
		const answer = (await schemes.get("file")?.(
			new Request("file:///etc/hosts"),
		)) as Response;
		expect(answer.ok).toBe(false);
	});
});

describe("a page's ask for the camera or the microphone", () => {
	it("names the one it asks for, and both where it asks for both or does not say", async () => {
		const { asked, request } = profile();
		await request("media", ["video"]);
		await request("media", ["audio"]);
		await request("media", ["video", "audio"]);
		await request("media");
		await request("geolocation");
		expect(asked).toEqual([
			["camera"],
			["microphone"],
			["camera", "microphone"],
			["camera", "microphone"],
			["geolocation"],
		]);
	});

	it("asks only for what is not said yet, and not at all where one was refused", async () => {
		const some = profile({ camera: true });
		expect(await some.request("media", ["video"])).toBe(true);
		expect(some.asked).toEqual([]);
		await some.request("media", ["video", "audio"]);
		expect(some.asked).toEqual([["microphone"]]);
		expect(some.check("media", "video")).toBe(true);
		expect(some.check("media", "audio")).toBe(false);
		expect(some.check("media", "unknown")).toBe(false);
		const none = profile({ microphone: false });
		expect(await none.request("media", ["video", "audio"])).toBe(false);
		expect(none.asked).toEqual([]);
	});

	it("reads an answer kept of both at once as each one's", () => {
		const userData = makeTempDir("devhub-browser-file-");
		mkdirSync(userData, { recursive: true });
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({ permissions: { [SITE]: { media: true, midi: false } } }),
		);
		expect(new BrowserFile(userData).permissions()).toEqual([
			{ site: SITE, permission: "camera", allowed: true },
			{ site: SITE, permission: "microphone", allowed: true },
			{ site: SITE, permission: "midi", allowed: false },
		]);
	});
});
