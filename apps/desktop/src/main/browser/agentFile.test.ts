import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { writeAgentFile } from "./agentFile.js";

/** The mode every folder has, for a test to say. */
const folders = vi.hoisted(() => ({ mode: undefined as number | undefined }));
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	return {
		...fs,
		statSync: (...args: Parameters<typeof fs.statSync>) => {
			const found = fs.statSync(...args);
			return found === undefined || folders.mode === undefined
				? found
				: Object.assign(found, { mode: folders.mode });
		},
	};
});
afterEach(() => {
	folders.mode = undefined;
	vi.unstubAllEnvs();
});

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

	it("is written in the person's temporary folder and the Workspace's, each named by a link, and in one of anybody's that is sticky", () => {
		const ground = makeTempDir("agent-file-");
		const write = (folder: string) => {
			writeAgentFile(
				join(ground, folder, "shot.png"),
				bytes,
				join(ground, "workspace"),
			);
		};
		for (const [link, folder] of [
			["workspace", "work"],
			["temporary", "own"],
		] as const) {
			mkdirSync(join(ground, folder));
			symlinkSync(join(ground, folder), join(ground, link));
		}
		vi.stubEnv("TMPDIR", join(ground, "temporary"));
		folders.mode = 0o755;
		write("work");
		write("own");
		for (const mode of [0o755, 0o777, 0o1755]) {
			folders.mode = mode;
			expect(() => {
				write("other");
			}, mode.toString(8)).toThrow("には保存していない");
		}
		folders.mode = 0o1777;
		write("other");
	});

	it("goes by where the path really leads", () => {
		const root = makeTempDir("agent-file-");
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
