import { describe, expect, it } from "vitest";
import { servedPath } from "./servedPath.js";

describe("servedPath", () => {
	it.each([
		["/a.js", "/app/page/a.js"],
		["/assets/a%20b.js", "/app/page/assets/a b.js"],
		["//a.js", "/app/page/a.js"],
		["/assets/..%2fa.js", "/app/page/a.js"],
		["/..%2f..%2fetc", undefined],
		["/..%2fpage-other/a.js", undefined],
	])("%s is %s", (pathname, path) => {
		expect(servedPath("/app/page", pathname)).toBe(path);
		expect(servedPath("/app/page/", pathname)).toBe(path);
	});
});
