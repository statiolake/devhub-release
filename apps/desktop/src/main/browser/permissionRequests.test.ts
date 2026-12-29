/** What Chromium asks of a profile, and what the person is asked of it (`session.ts`, `handlePermissions`). */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { BrowserFile } from "./browserFile.js";
import { handlePermissions } from "./session.js";
import { fakeOf } from "../../model/fake.testKit.js";

vi.mock("../electron.js", () => ({ electron: {} }));

const SITE = "https://a.example.com";

/** A profile whose person has said `said`, and answers yes to what they are asked. */
function profile(said: Readonly<Record<string, boolean>> = {}) {
	const asked: (readonly string[])[] = [];
	let request: (...args: unknown[]) => void = () => undefined;
	let check: (...args: unknown[]) => boolean = () => false;
	handlePermissions(
		fakeOf<Electron.Session>("Session", {
			setPermissionRequestHandler: (next: typeof request) => (request = next),
			setPermissionCheckHandler: (next: typeof check) => (check = next),
		}),
		(_contents, permissions) => {
			asked.push(permissions);
			return Promise.resolve(true);
		},
		(_contents, permission) => said[permission],
		() => undefined,
	);
	return {
		asked,
		request: (permission: string, mediaTypes?: readonly string[]) =>
			new Promise<boolean>((answer) => {
				request({ getURL: () => SITE }, permission, answer, {
					requestingUrl: `${SITE}/call`,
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
