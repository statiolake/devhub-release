import { describe, expect, it } from "vitest";
import { traceWords } from "./keyTrace.js";

describe("a command line as the key trace keeps it", () => {
	it("names keys and hides text", () => {
		expect(
			traceWords(["send-keys", "-K", "-c", "c1", "--", "a", "C-b", "Enter"]),
		).toBe("send-keys -K -c c1 -- printable C-b Enter");
		expect(
			traceWords(["send-keys", "-K", "-c", "c1", "-l", "--", "secret"]),
		).toBe("send-keys -K -c c1 -l -- (6 characters)");
		expect(traceWords(["send-keys", "-t", "%1", "-H", "61", "62"])).toBe(
			"send-keys -H (2 bytes)",
		);
	});
});
