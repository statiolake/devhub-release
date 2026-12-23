import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { writeAgentFile } from "./agentFile.js";

const bytes = Buffer.from("picture");

describe("a file written where an Agent says", () => {
	it("is written in a temporary folder, its folders made, whatever the Workspace", () => {
		const scratch = join(makeTempDir("agent-file-"), "a", "b");
		writeAgentFile(join(scratch, "shot.png"), bytes, undefined);
		expect(readFileSync(join(scratch, "shot.png"), "utf8")).toBe("picture");
	});

	it("is refused anywhere else, nothing made, with where to write instead", () => {
		const root = makeTempDir("agent-file-");
		const outside = "/usr/devhub-agent-file-test";
		const write = () => {
			writeAgentFile(join(outside, "shot.png"), bytes, root);
		};
		expect(write).toThrow(`${outside}/shot.png には保存していない`);
		expect(write).toThrow(root);
		expect(write).toThrow(tmpdir());
		expect(existsSync(outside)).toBe(false);
	});

	it("goes by where the path really leads", () => {
		const root = realpathSync(makeTempDir("agent-file-"));
		symlinkSync("/usr", join(root, "out"));
		expect(() => {
			writeAgentFile(join(root, "out", "new", "shot.png"), bytes, root);
		}).toThrow("実際の場所は /usr/new になる");
		symlinkSync(join(root, "gone"), join(root, "nowhere"));
		expect(() => {
			writeAgentFile(join(root, "nowhere", "shot.png"), bytes, root);
		}).toThrow("ない場所");
		mkdirSync(join(root, "real"));
		symlinkSync(join(root, "real"), join(root, "near"));
		writeAgentFile(join(root, "near", "shot.png"), bytes, root);
		expect(existsSync(join(root, "real", "shot.png"))).toBe(true);
	});

	it("replaces a link at the name, and leaves what it led to", () => {
		const root = makeTempDir("agent-file-");
		writeFileSync(join(root, "kept.txt"), "kept");
		symlinkSync(join(root, "kept.txt"), join(root, "shot.png"));
		writeAgentFile(join(root, "shot.png"), bytes, root);
		expect(readFileSync(join(root, "kept.txt"), "utf8")).toBe("kept");
		expect(readFileSync(join(root, "shot.png"), "utf8")).toBe("picture");
		expect(readdirSync(root).sort()).toEqual(["kept.txt", "shot.png"]);
	});
});
