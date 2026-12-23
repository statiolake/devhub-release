/** A cookie in the words of CDP and Playwright, and back in Electron's. */

import { describe, expect, it } from "vitest";
import { cookieUrl, electronCookie, outsideCookie } from "./cookieShapes.js";

describe("a cookie's shapes", () => {
	it("says each SameSite in the outside's word, and none when its site named none", () => {
		const said = (sameSite: Electron.Cookie["sameSite"]) =>
			outsideCookie({ name: "sid", value: "v", sameSite }).sameSite;
		expect(said("no_restriction")).toBe("None");
		expect(said("lax")).toBe("Lax");
		expect(said("strict")).toBe("Strict");
		expect(said("unspecified")).toBeUndefined();
	});

	it("comes back as it was told", () => {
		const kept = {
			name: "sid",
			value: "v",
			domain: ".example.com",
			path: "/a",
			secure: true,
			httpOnly: true,
			expirationDate: 10,
			sameSite: "strict",
		} as const;
		expect(electronCookie(outsideCookie(kept))).toEqual({
			...kept,
			url: "https://example.com/a",
		});
		// A session cookie stays one.
		const { expirationDate: _none, ...session } = kept;
		expect(electronCookie(outsideCookie(session))).not.toHaveProperty(
			"expirationDate",
		);
	});

	it("is set at its own host, whatever path it names", () => {
		expect(cookieUrl(false, ".example.com", undefined)).toBe(
			"http://example.com/",
		);
		expect(cookieUrl(true, "example.com", ".evil.example")).toBe(
			"https://example.com/",
		);
	});
});
