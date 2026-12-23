/**
 * DevHub's Node on this machine (`Runtime.nodeProgram`), and what Node's
 * permission model does under each Node DevHub runs parts on: Electron's as
 * Node here, the delivered one on a host (`scripts/node-permission-probe.mjs`,
 * `docs/extensions.md`, "Permissions").
 *
 * The probe's answers are stated, not just printed: a new Electron or Node
 * that changes what a flag does fails here, and the design's "Permissions"
 * is read again.
 */

import { needs } from "../../model/needs.testKit.js";
import { lacksHostTools, lacksPlatform } from "./hostTools.testKit.js";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { devhubProduct } from "../product.js";
import { APP_ROOT, HOST_TOOLS } from "../shell/appRoot.js";
import { LocalRuntime } from "./local.js";
import type { HostToolsManifest } from "./toolDelivery.js";

const PROBE = join(APP_ROOT, "scripts", "node-permission-probe.mjs");

describe("the local runtime's Node", () => {
	it("is DevHub's own Electron, run as Node", async () => {
		expect(await new LocalRuntime().nodeProgram()).toEqual({
			kind: "resolved",
			path: process.execPath,
			environment: { ELECTRON_RUN_AS_NODE: "1" },
		});
	});
});

interface ProbeCase {
	readonly accepted: boolean;
	readonly permission?: boolean;
	readonly answers?: Readonly<Record<string, string>>;
	readonly stderr?: string;
}

interface Probe {
	readonly node: string;
	readonly electron: string | null;
	readonly cases: Readonly<Record<string, ProbeCase>>;
}

function probe(program: string, environment: Record<string, string>): Probe {
	const done = spawnSync(program, [PROBE], {
		encoding: "utf8",
		env: { ...process.env, ...environment },
		timeout: 120_000,
	});
	expect(done.status, done.stderr).toBe(0);
	return JSON.parse(done.stdout) as Probe;
}

/**
 * What both Nodes say, on Node 24: the seat belt holds for the file system,
 * programs and Workers, and there is no `--allow-net` — the network is open
 * under `--permission`. A symlink in a granted directory leads out of it. A
 * Node started under `--allow-child-process` is under the model too; any
 * other program it starts is not.
 */
function expectNode24Model(said: Probe): void {
	expect(said.node.split(".")[0]).toBe("24");
	const { cases } = said;
	expect(cases["none"]?.permission).toBe(false);
	expect(cases["permission"]).toMatchObject({
		accepted: true,
		permission: true,
		answers: {
			read: "denied",
			write: "denied",
			childProcess: "denied",
			net: "allowed",
			worker: "denied",
			wasm: "allowed",
		},
	});
	expect(cases["allow-fs-read"]?.answers).toEqual({
		readGranted: "allowed",
		read: "denied",
		readThroughSymlink: "allowed",
		writeGranted: "denied",
	});
	expect(cases["allow-fs-write"]?.answers).toEqual({
		writeGranted: "allowed",
		write: "denied",
	});
	expect(cases["allow-child-process"]?.answers).toEqual({
		childProcess: "allowed",
		// A Node it starts inherits the model; any other program does not.
		grandchildRead: "denied",
		programRead: "allowed",
	});
	expect(cases["allow-worker"]?.answers).toEqual({ worker: "allowed" });
	expect(cases["allow-net"]).toMatchObject({ accepted: false });
	expect(cases["allow-net"]?.stderr).toMatch(/bad option: --allow-net/u);
}

describe("Node's permission model", () => {
	it("under Electron's Node, as the local runtime runs it", () => {
		const electron = execFileSync(
			join(APP_ROOT, "scripts", "electron-path.sh"),
			{ encoding: "utf8" },
		).trim();
		const said = probe(electron, { ELECTRON_RUN_AS_NODE: "1" });
		expect(said.electron).not.toBeNull();
		expectNode24Model(said);
	}, 180_000);

	// The delivered Node runs where its build does: a Linux machine of an
	// architecture DevHub delivers for (and on CI's `baseline-cpu`).
	const platform = `${process.platform}-${process.arch}`;
	const hostTools = HOST_TOOLS;
	it(
		"under the delivered Node",
		{
			timeout: 180_000,
			...needs(lacksPlatform("linux-x64", "linux-arm64"), lacksHostTools()),
		},
		() => {
			const manifest = JSON.parse(
				readFileSync(join(hostTools, "manifest.json"), "utf8"),
			) as HostToolsManifest;
			// x64 glibc hosts are given the glibc-217 build, arm64's is nodejs.org's.
			const bundled =
				manifest.tools.node?.platforms[
					platform === "linux-x64" ? "linux-x64-glibc-217" : platform
				];
			expect(bundled).toBeDefined();
			const root = mkdtempSync(join(tmpdir(), "devhub-delivered-node-"));
			try {
				execFileSync("tar", [
					"xzf",
					join(hostTools, bundled?.file ?? ""),
					"-C",
					root,
				]);
				const said = probe(
					join(root, bundled?.topLevelDirectory ?? "", "bin", "node"),
					{},
				);
				expect(said.node).toBe(devhubProduct().nodeVersion);
				expect(said.electron).toBeNull();
				expectNode24Model(said);
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
	);
});
