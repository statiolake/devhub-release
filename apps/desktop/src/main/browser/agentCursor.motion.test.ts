import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { GLIDE_MIN_MS } from "./agentCursor.js";

it("the cursor's shortest glide is the design language's `--motion-fast`", () => {
	expect(
		readFileSync(
			new URL("../../shell/styles/tokens.css", import.meta.url),
			"utf8",
		),
	).toContain(`\n  --motion-fast: ${String(GLIDE_MIN_MS)}ms;`);
});
