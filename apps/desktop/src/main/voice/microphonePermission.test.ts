import { describe, expect, it, vi } from "vitest";

import {
	allowsAgentsMicrophoneCheck,
	allowsAgentsMicrophoneRequest,
	letAgentsPageDictate,
} from "./microphonePermission.js";
import { SHELL_DOCUMENT } from "../../model/origins.js";

const SHELL = "devhub-app://shell";

describe("allowsAgentsMicrophoneRequest", () => {
	it("allows audio for the window's document, which draws every composer", () => {
		expect(
			allowsAgentsMicrophoneRequest("media", {
				requestingUrl: SHELL_DOCUMENT,
				mediaTypes: ["audio"],
			}),
		).toBe(true);
		expect(
			allowsAgentsMicrophoneRequest("media", {
				requestingUrl: `${SHELL_DOCUMENT}?x=1#y`,
				mediaTypes: ["audio"],
			}),
		).toBe(true);
	});

	it("refuses video, unnamed media, other permissions and other pages", () => {
		const cases: [string, string, string[]][] = [
			["media", SHELL_DOCUMENT, ["audio", "video"]],
			["media", SHELL_DOCUMENT, ["video"]],
			["media", SHELL_DOCUMENT, []],
			["geolocation", SHELL_DOCUMENT, ["audio"]],
			["media", `${SHELL}/settings.html`, ["audio"]],
			["media", "https://example.com/", ["audio"]],
			["media", "https://evil.example/agents.html", ["audio"]],
		];
		for (const [permission, url, mediaTypes] of cases)
			expect(
				allowsAgentsMicrophoneRequest(permission, {
					requestingUrl: url,
					mediaTypes,
				}),
			).toBe(false);
	});
});

describe("allowsAgentsMicrophoneCheck", () => {
	it("allows an audio check from the window's document", () => {
		expect(
			allowsAgentsMicrophoneCheck("media", SHELL_DOCUMENT, SHELL, {
				mediaType: "audio",
			}),
		).toBe(true);
	});

	it("refuses anything else", () => {
		expect(
			allowsAgentsMicrophoneCheck("media", SHELL_DOCUMENT, SHELL, {
				mediaType: "video",
			}),
		).toBe(false);
		expect(
			allowsAgentsMicrophoneCheck("media", `${SHELL}/settings.html`, SHELL, {
				mediaType: "audio",
			}),
		).toBe(false);
		expect(
			allowsAgentsMicrophoneCheck("media", SHELL_DOCUMENT, "https://x", {
				mediaType: "audio",
			}),
		).toBe(false);
		expect(
			allowsAgentsMicrophoneCheck("clipboard-read", SHELL_DOCUMENT, SHELL, {
				mediaType: "audio",
			}),
		).toBe(false);
	});
});

describe("letAgentsPageDictate", () => {
	function fakeSession() {
		const installed: { request?: unknown; check?: unknown } = {};
		const session = {
			setPermissionRequestHandler: (handler: unknown) => {
				installed.request = handler;
			},
			setPermissionCheckHandler: (handler: unknown) => {
				installed.check = handler;
			},
		};
		return { session, installed };
	}

	it("lets the window's document through a handler that refuses everything", () => {
		const { session, installed } = fakeSession();
		letAgentsPageDictate(session as never);
		const otherRequest = vi.fn(
			(_c: unknown, _p: string, callback: (ok: boolean) => void) =>
				callback(false),
		);
		const otherCheck = vi.fn(() => false);
		session.setPermissionRequestHandler(otherRequest as never);
		session.setPermissionCheckHandler(otherCheck as never);

		const request = installed.request as (
			c: unknown,
			p: string,
			cb: (ok: boolean) => void,
			d: object,
		) => void;
		const check = installed.check as (
			c: unknown,
			p: string,
			o: string,
			d: object,
		) => boolean;

		const answers: boolean[] = [];
		request(null, "media", (ok) => answers.push(ok), {
			requestingUrl: SHELL_DOCUMENT,
			mediaTypes: ["audio"],
		});
		request(null, "media", (ok) => answers.push(ok), {
			requestingUrl: SHELL_DOCUMENT,
			mediaTypes: ["video"],
		});
		expect(answers).toEqual([true, false]);
		expect(otherRequest).toHaveBeenCalledTimes(1);

		const contents = { getURL: () => SHELL_DOCUMENT };
		expect(check(contents, "media", SHELL, { mediaType: "audio" })).toBe(true);
		expect(check(contents, "media", SHELL, { mediaType: "video" })).toBe(false);
		expect(otherCheck).toHaveBeenCalledTimes(1);
	});

	it("refuses everything else when the handler is cleared", () => {
		const { session, installed } = fakeSession();
		letAgentsPageDictate(session as never);
		session.setPermissionRequestHandler(null as never);
		session.setPermissionCheckHandler(null as never);
		const answers: boolean[] = [];
		(
			installed.request as (
				c: unknown,
				p: string,
				cb: (ok: boolean) => void,
				d: object,
			) => void
		)(null, "geolocation", (ok) => answers.push(ok), {
			requestingUrl: SHELL_DOCUMENT,
		});
		expect(answers).toEqual([false]);
		expect(
			(installed.check as (...a: unknown[]) => boolean)(
				null,
				"notifications",
				SHELL,
				{},
			),
		).toBe(false);
	});
});
