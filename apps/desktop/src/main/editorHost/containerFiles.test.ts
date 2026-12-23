/**
 * The Editor's container files: `EditorFiles` over a container's
 * toolchain, against the `docker` that is a script (`fakeDocker.fixture.ts`).
 * Every `docker exec` DevHub composes runs for real on this machine, so a
 * "container" path is a path here, under the test's own directory.
 */

import { fakeOf } from "../../model/fake.testKit.js";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Workspace } from "../../model/workspace.js";
import { containerAttachment } from "../../model/container.js";
import { ContainerToolchains } from "../runtime/container.js";
import {
	fakeContainers,
	fakeDockerScript,
} from "../runtime/fakeDocker.fixture.js";
import { LocalRuntime } from "../runtime/local.js";
import type { HostTool, ToolDelivery } from "../runtime/toolDelivery.js";
import { versionOf } from "../runtime/wholeFile.js";
import { containerFiles, NO_CONTAINER } from "./editorHost.js";
import { EditorFiles, type FileChange } from "./files.js";

/** The hash of a file holding `text` as UTF-8: what its machine's `sha256sum` says. */
const hashText = (text: string): string => versionOf(Buffer.from(text, "utf8"));

const ID = "a".repeat(64);
const REBUILT = "b".repeat(64);

const NO_DELIVERY = (tool: HostTool): ToolDelivery => ({
	tool,
	version: "0",
	directory: `.devhub-server/${tool}`,
	tarball: () => Promise.reject(new Error(`no ${tool} is delivered here`)),
});

async function until(what: string, check: () => boolean): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

describe("the Editor's container files, through a container's toolchain", () => {
	let state: string;
	let inside: string;
	let toolchains: ContainerToolchains;
	let files: EditorFiles;
	const changes: FileChange[] = [];
	const machine = new LocalRuntime();

	/** The Workspace's toolchain as the app gives it (`toolchainFor`). */
	const toolchain = () =>
		toolchains.toolchainFor({
			machine,
			folder: "/src/api",
			attachment: containerAttachment({ ref: { by: "name", name: "api" } }),
		});

	beforeEach(async () => {
		state = await mkdtemp(join(tmpdir(), "devhub-container-files-"));
		inside = join(state, "usr-lib");
		await mkdir(inside);
		const docker = join(state, "docker");
		await writeFile(docker, fakeDockerScript(state), { mode: 0o755 });
		await chmod(docker, 0o755);
		toolchains = new ContainerToolchains({ delivery: NO_DELIVERY, docker });
		await fakeContainers(state, [{ id: ID, name: "api" }]);
		changes.length = 0;
		files = new EditorFiles(toolchain, {
			local: false,
			pollMs: 50,
			onChange: (change) => changes.push(change),
		});
	});
	afterEach(async () => {
		await files.close();
		await rm(state, { recursive: true, force: true });
	});

	const log = () => readFile(join(state, "log"), "utf8");

	it("reads and writes one by `docker exec` in the container, keeping its mode", async () => {
		const path = join(inside, "lib.rs");
		await writeFile(path, "fn main() {}\n");
		await chmod(path, 0o750);
		const read = await files.read(path);
		expect(read).toEqual({
			kind: "text",
			text: "fn main() {}\n",
			encoding: "utf-8" as const,
			bom: false,
			hash: hashText("fn main() {}\n"),
		});
		if (read.kind !== "text") throw new Error("not read");
		const toRead = await log();
		const written = await files.write({
			path,
			text: "fn main() { run() }\n",
			encoding: "utf-8" as const,
			bom: false,
			hash: read.hash,
			force: false,
		});
		expect(written).toEqual({
			kind: "written",
			hash: hashText("fn main() { run() }\n"),
			bytes: 20,
			created: false,
		});
		expect(await readFile(path, "utf8")).toBe("fn main() { run() }\n");
		expect((await stat(path)).mode & 0o777).toBe(0o750);
		// Both went into the container by its id, the write as one command.
		const into = `exec -i ${ID} /bin/sh -c`;
		expect(toRead).toContain(into);
		const toWrite = (await log()).slice(toRead.length);
		expect(toWrite.split(into)).toHaveLength(2);
	});

	it("refuses a write over a file that changed in the container (E949), unless forced", async () => {
		const path = join(inside, "x.rs");
		await writeFile(path, "one\n");
		const read = await files.read(path);
		if (read.kind !== "text") throw new Error("not read");
		await writeFile(path, "changed inside\n");
		const request = {
			path,
			text: "mine\n",
			encoding: "utf-8" as const,
			bom: false,
			hash: read.hash,
			force: false,
		};
		expect(await files.write(request)).toEqual({ kind: "changed" });
		expect(await readFile(path, "utf8")).toBe("changed inside\n");
		expect((await files.write({ ...request, force: true })).kind).toBe(
			"written",
		);
		expect(await readFile(path, "utf8")).toBe("mine\n");
	});

	it("polls a followed one and says a change and a deletion", async () => {
		const path = join(inside, "y.rs");
		await writeFile(path, "a\n");
		await files.read(path);
		files.watch([path]);
		await writeFile(path, "b\n");
		await until("the change", () => changes.length === 1);
		expect(changes[0]).toEqual({
			path,
			read: {
				kind: "text",
				text: "b\n",
				encoding: "utf-8",
				bom: false,
				hash: hashText("b\n"),
			},
		});
		await rm(path);
		await until("the deletion", () => changes.length === 2);
		expect(changes[1]).toEqual({ path, read: { kind: "absent" } });
	});

	it("never starts a container stopped under a poll, nor calls its files changed; the next read does (a reconnect)", async () => {
		const path = join(inside, "s.rs");
		await writeFile(path, "s\n");
		await files.read(path);
		files.watch([path]);
		await writeFile(join(state, `stopped-${ID}`), "");
		// Several polls: none asks for the toolchain, so none starts it, and a
		// look that reached nothing is no change.
		const asked = () =>
			readFileSync(join(state, "log"), "utf8").split("\n").length;
		const before = asked();
		await until("several polls", () => asked() >= before + 4);
		expect(changes).toEqual([]);
		const started = () =>
			log().then((said) =>
				said.split("\n").some((line) => line.startsWith("start ")),
			);
		expect(await started()).toBe(false);
		// the rule: a command may first find it stopped and be refused;
		// the next asking for the toolchain starts it.
		let read = await files.read(path);
		if (read.kind === "refused") {
			expect(read.reason).toMatch(/not running|stopped|exited/u);
			read = await files.read(path);
		}
		expect(read.kind).toBe("text");
		expect(await started()).toBe(true);
	});

	it("reads through the new container once it is rebuilt (another id)", async () => {
		const path = join(inside, "z.rs");
		await writeFile(path, "z\n");
		expect((await files.read(path)).kind).toBe("text");
		// Rebuilt: the old id is gone, the ref names a new one.
		await fakeContainers(
			state,
			[{ id: REBUILT, name: "api" }],
			[
				{ id: ID, name: "api" },
				{ id: REBUILT, name: "api" },
			],
		);
		await writeFile(join(state, `gone-${ID}`), "");
		const noticed = await files.read(path);
		expect(noticed.kind).toBe("refused");
		// The next look asks for the toolchain again: the new container's.
		expect((await files.read(path)).kind).toBe("text");
		expect(await log()).toContain(`exec -i ${REBUILT} /bin/sh -c`);
	});

	it("says Docker's words when its daemon is down", async () => {
		const path = join(inside, "w.rs");
		await writeFile(path, "w\n");
		await writeFile(join(state, "down"), "");
		const read = await files.read(path);
		expect(read.kind).toBe("refused");
		if (read.kind === "refused")
			expect(read.reason).toMatch(/failed to connect to the docker API/u);
	});
});

describe("which toolchain a container file is read in", () => {
	const workspace = (container?: string) =>
		fakeOf<Workspace>("Workspace", {
			container:
				container === undefined
					? undefined
					: containerAttachment({ ref: { by: "name", name: container } }),
		});

	it("is refused without a container: the toolchain is then the machine", async () => {
		let asked = false;
		const ports = {
			workspace: () => workspace(),
			toolchain: () => {
				asked = true;
				return Promise.resolve(new LocalRuntime());
			},
		};
		await expect(containerFiles(ports, "w1")).rejects.toThrow(NO_CONTAINER);
		expect(asked).toBe(false);
		await expect(
			containerFiles({ ...ports, workspace: () => undefined }, "w1"),
		).rejects.toThrow(/ワークスペース w1 はもう開いていません/u);
	});

	it("is the Workspace's toolchain, asked for each time, with one attached", async () => {
		let asked = 0;
		const runtime = new LocalRuntime();
		const ports = {
			workspace: () => workspace("api"),
			toolchain: () => {
				asked += 1;
				return Promise.resolve(runtime);
			},
		};
		expect(await containerFiles(ports, "w1")).toBe(runtime);
		expect(await containerFiles(ports, "w1")).toBe(runtime);
		expect(asked).toBe(2);
	});
});
