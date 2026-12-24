/** git's one answer to where a folder stands, read; the questions are pinned where they are asked. */

import { describe, expect, it } from "vitest";
import {
	readCheckoutAnswer,
	readTopAnswer,
	readWorkTreeAnswer,
} from "./folderInGit.js";

describe("where a folder stands in git", () => {
	it("is read whole, a path's spaces included", () => {
		expect(readWorkTreeAnswer("sub /\n/a /.git\n/a /.git\n/a \n")).toEqual({
			prefix: "sub /",
			gitDir: "/a /.git",
			commonDir: "/a /.git",
			toplevel: "/a ",
		});
		expect(readCheckoutAnswer("\n/a.git\n/a.git\ntrue\n")).toEqual({
			prefix: "",
			gitDir: "/a.git",
			commonDir: "/a.git",
			bare: true,
		});
		expect(readTopAnswer("\n/a \n")).toEqual({ prefix: "", toplevel: "/a " });
		expect(readTopAnswer("sub/\n/a\n")).toEqual({
			prefix: "sub/",
			toplevel: "/a",
		});
	});

	it.each([
		"",
		"--path-format=absolute\n\n.git\n.git\n/x\n",
		"\n.git\n/x/.git\n/x\n",
		"\n/x/.git\n.git\n/x\n",
		"\n/x/.git\n/x/.git\n",
		"\n/x/.git\n/x/.git\nx\n",
		// A newline in a path.
		"\n/x\ny/.git\n/x\ny/.git\n/x\ny\n",
	])("is nothing in an answer of another shape: %j", (output) => {
		expect(readWorkTreeAnswer(output)).toBeUndefined();
		expect(readCheckoutAnswer(output)).toBeUndefined();
		expect(readTopAnswer(output)).toBeUndefined();
	});
});
