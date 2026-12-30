import {
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { briefly } from "./briefly.js";
import { LocalRuntime } from "./local.js";
import { machineScript } from "./machineScript.js";
import { PROBE_LIMITS } from "./remoteScript.js";
import { STAGED_FOLDER } from "./stagedFolder.js";

const local = new LocalRuntime();
/** `$2` is waited for once the staging is made: another command ends first. */
const PUT = `directory=$1
${STAGED_FOLDER}
echo whole > "$staging/file"
: > "$1.began.$3"
while [ -n "$2" ] && [ ! -e "$2" ]; do sleep 0.01; done
placed "$staging"
echo "wrote=$wrote"
`;
const put = async (directory: string, after = "", name = "a") => {
	const result = await local.exec({
		argv: machineScript(PUT, [directory, after, name]),
		...briefly(10_000),
		limits: PROBE_LIMITS,
	});
	expect(result.stderr.toString()).toBe("");
	return result.stdout.toString();
};

it("leaves the folder another command put there meanwhile, which may be in use", async () => {
	const root = makeTempDir("devhub-staged-");
	const directory = join(root, "tool");
	const go = join(root, "go");
	const late = put(directory, go, "late");
	await expect
		.poll(() => readdirSync(root), { timeout: 5_000 })
		.toContain("tool.began.late");
	expect(await put(directory)).toBe("wrote=1\n");
	const { ino } = statSync(directory);
	writeFileSync(go, "");
	expect(await late).toBe("wrote=\n");
	expect(statSync(directory).ino).toBe(ino);
	expect(readdirSync(directory)).toEqual(["file"]);
	expect(readdirSync(root).filter((name) => name.includes("unpack"))).toEqual(
		[],
	);
});

it("puts a whole one in the place of a damaged one", async () => {
	const root = makeTempDir("devhub-staged-");
	const directory = join(root, "tool");
	mkdirSync(directory);
	writeFileSync(join(directory, "broken"), "");
	expect(await put(directory)).toBe("wrote=1\n");
	expect(readdirSync(directory)).toEqual(["file"]);
	expect(readFileSync(join(directory, "file"), "utf8")).toBe("whole\n");
	expect(readdirSync(root).sort()).toEqual(["tool", "tool.began.a"]);
});
