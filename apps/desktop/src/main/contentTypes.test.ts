import { describe, expect, it } from "vitest";
import { contentTypeOf } from "./contentTypes.js";

describe("contentTypeOf", () => {
	it("goes by the extension, whatever its case, and says when it knows none", () => {
		expect(contentTypeOf("pkg/vis_bg.wasm")).toBe("application/wasm");
		expect(contentTypeOf("/a/B.PNG")).toBe("image/png");
		expect(contentTypeOf("x.unknown")).toBeUndefined();
	});
});
