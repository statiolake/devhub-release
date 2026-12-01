/**
 * Install, lock, delivery and bundled loading (`docs/editor-extensions.md`,
 * "Packaging, versions, updates"), against a fake `gh` and a fake host.
 */

import { spawn } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
	existsSync,
	readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseManifest } from "../../ipc/extensionManifest.js";
import type { ExecRequest, ExecResult } from "../runtime/runtime.js";
import { checkExtensionConfig, linksConflict } from "./checks.js";
import { deliverExtension, type DeliveryPlace } from "./deliver.js";
import {
	installExtension,
	InstallRefused,
	sha256Of,
	versionDirectory,
	type RunGh,
} from "./install.js";
import { ExtensionLock } from "./lock.js";
import { loadBundledExtensions } from "./bundled.js";
import { readTgz } from "./tgz.js";
import { extensionAsset, makeTgz } from "./tgz.fixture.js";
import { checkUpdate, newestTag } from "./updates.js";

let scratch: string;
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "devhub-ext-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

/** A `gh` that "downloads" the asset registered for a tag, and fails for any other. */
function fakeGh(assets: Record<string, Buffer>, calls: string[][] = []): RunGh {
	return (args) => {
		calls.push([...args]);
		if (args[0] === "release") {
			const tag = args[2] ?? "";
			const dir = args[args.indexOf("--dir") + 1] ?? "";
			const asset = assets[tag];
			if (asset === undefined) {
				return Promise.resolve({
					code: 1,
					stdout: "",
					stderr: "release not found",
				});
			}
			writeFileSync(join(dir, "devhub-extension.tgz"), asset);
		}
		return Promise.resolve({ code: 0, stdout: "", stderr: "" });
	};
}

function environment(gh: RunGh, others = () => [] as never[]) {
	const root = join(scratch, "extensions");
	return {
		root,
		lock: new ExtensionLock(join(root, "lock.json")),
		gh,
		others,
	};
}

describe("install", () => {
	it("downloads with gh, locks the sha256 and unpacks into <tag>-<sha>", async () => {
		const asset = extensionAsset();
		const calls: string[][] = [];
		const env = environment(fakeGh({ "v1.0.0": asset }, calls));
		const installed = await installExtension(env, "me/sample.devhub", "v1.0.0");
		expect(calls[0]).toEqual(
			expect.arrayContaining([
				"release",
				"download",
				"v1.0.0",
				"-R",
				"me/sample.devhub",
				"-p",
				"devhub-extension.tgz",
			]),
		);
		expect(installed.entry.sha256).toBe(sha256Of(asset));
		expect(installed.directory).toBe(
			versionDirectory(env.root, "me/sample.devhub", "v1.0.0", sha256Of(asset)),
		);
		expect(
			readFileSync(join(installed.directory, "dist/machine.js"), "utf8"),
		).toBe("export {};\n");
		expect(
			new ExtensionLock(join(env.root, "lock.json")).get("me/sample.devhub")
				?.tag,
		).toBe("v1.0.0");
		expect(
			readdirSync(env.root).filter((n) => n.startsWith(".download")),
		).toEqual([]);
	});

	it("refuses a tag whose bytes moved, until forgotten", async () => {
		const env = environment(fakeGh({ "v1.0.0": extensionAsset() }));
		await installExtension(env, "me/sample.devhub", "v1.0.0");
		const moved = extensionAsset({}, { "dist/extra.js": "x" });
		const again = { ...env, gh: fakeGh({ "v1.0.0": moved }) };
		await expect(
			installExtension(again, "me/sample.devhub", "v1.0.0"),
		).rejects.toThrow(/tag was moved.*forget me\/sample\.devhub/su);
		env.lock.forget("me/sample.devhub");
		await expect(
			installExtension(again, "me/sample.devhub", "v1.0.0"),
		).resolves.toBeDefined();
	});

	it("refuses another API version, a missing part file, and a version that is not the tag", async () => {
		const run = (asset: Buffer, tag = "v1.0.0") =>
			installExtension(
				environment(fakeGh({ [tag]: asset })),
				"me/sample.devhub",
				tag,
			);
		await expect(run(extensionAsset({ apiVersion: 2 }))).rejects.toThrow(
			/extension API 2; this DevHub has 1/u,
		);
		await expect(
			run(
				extensionAsset({
					parts: { machine: { main: "dist/gone.js", capabilities: [] } },
				}),
			),
		).rejects.toThrow(/"dist\/gone.js" is not in the asset/u);
		await expect(run(extensionAsset(), "v2.0.0")).rejects.toThrow(
			/manifest says version 1\.0\.0/u,
		);
	});

	it("refuses an archive that escapes, links, or has no manifest", async () => {
		const run = (asset: Buffer) =>
			installExtension(
				environment(fakeGh({ "v1.0.0": asset })),
				"me/x",
				"v1.0.0",
			);
		await expect(
			run(makeTgz([{ name: "../evil", body: "x" }])),
		).rejects.toThrow(/leaves/u);
		await expect(
			run(makeTgz([{ name: "/etc/evil", body: "x" }])),
		).rejects.toThrow(/absolute/u);
		await expect(run(makeTgz([{ name: "l", type: "2" }]))).rejects.toThrow(
			/link/u,
		);
		await expect(run(makeTgz([{ name: "a.txt", body: "x" }]))).rejects.toThrow(
			/no manifest\.json/u,
		);
	});

	it("says what gh said when it fails, and never takes a flag for a tag", async () => {
		const env = environment(fakeGh({}));
		await expect(installExtension(env, "me/x", "v9")).rejects.toThrow(
			/release not found/u,
		);
		await expect(
			installExtension(env, "me/x", "--help"),
		).rejects.toBeInstanceOf(InstallRefused);
	});

	it("holds one links holder per DevHub, bundled ones included", async () => {
		const links = {
			parts: { ui: { main: "dist/ui.js", capabilities: ["links"] } },
		};
		const asset = extensionAsset(links, { "dist/ui.js": "" });
		const review = parseManifest(
			JSON.stringify({
				name: "review",
				title: "R",
				version: "1.0.0",
				apiVersion: 1,
				activation: ["startup"],
				parts: { ui: { main: "dist/ui.js", capabilities: ["links"] } },
			}),
		);
		if (!review.ok) throw new Error("fixture");
		const env = environment(
			fakeGh({ "v1.0.0": asset }),
			() =>
				[
					{
						repository: "statiolake/review-relay",
						manifest: review.manifest,
						bundled: true,
					},
				] as never[],
		);
		await expect(
			installExtension(env, "me/sample.devhub", "v1.0.0"),
		).rejects.toThrow(/bundled "review".*already holds it/u);
	});
});

describe("checks against the manifest", () => {
	const manifest = (() => {
		const parsed = parseManifest(
			JSON.stringify({
				name: "m",
				title: "M",
				version: "1.0.0",
				apiVersion: 1,
				activation: ["startup"],
				parts: {
					machine: {
						main: "a.js",
						capabilities: ["ui.read"],
						secrets: undefined,
					},
				},
				settings: {
					interval: { type: "integer", default: 1, description: "d" },
					ratio: { type: "number", default: 1, description: "d" },
					name: { type: "string", default: "", description: "d" },
					on: { type: "boolean", default: true, description: "d" },
				},
			}),
		);
		if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
		return parsed.manifest;
	})();
	const config = (settings: Record<string, never>, extra = {}) => ({
		version: "v1",
		enabled: true,
		settings,
		secrets: {},
		hosts: {},
		...extra,
	});

	it("accepts each declared type and refuses the rest", () => {
		expect(
			checkExtensionConfig(
				manifest,
				config({ interval: 3, ratio: 1.5, name: "x", on: false } as never),
			),
		).toEqual([]);
		const bad = checkExtensionConfig(
			manifest,
			config({ interval: 1.5, name: 3, on: "yes", other: 1 } as never),
		);
		expect(bad.map((p) => p.path)).toEqual([
			"settings.interval",
			"settings.name",
			"settings.on",
			"settings.other",
		]);
	});

	it("refuses a secret slot the manifest does not declare, and a grant nobody declares", () => {
		const problems = checkExtensionConfig(
			manifest,
			config(
				{},
				{ secrets: { token: "t" }, hosts: { box: ["clipboard.read"] } },
			),
		);
		expect(problems.map((p) => p.path)).toEqual([
			"secrets.token",
			'hosts."box"[0]',
		]);
	});

	it("links: the same repository is not its own conflict", () => {
		const candidate = { repository: "a/b", manifest, bundled: false };
		expect(linksConflict(candidate, [candidate])).toBeUndefined();
	});
});

describe("the lock", () => {
	it("refuses a lock it cannot read rather than replacing it", () => {
		const path = join(scratch, "lock.json");
		writeFileSync(path, "{nope");
		expect(() => new ExtensionLock(path)).toThrow(/not valid JSON/u);
	});

	it("keeps an approval for the same bytes and clears it for others", () => {
		const lock = new ExtensionLock(join(scratch, "lock.json"));
		const entry = {
			repository: "a/b",
			tag: "v1",
			sha256: "a".repeat(64),
			installedAt: "t",
		};
		lock.record(entry);
		lock.recordApproval("a/b", { machine: ["ui.read"] });
		lock.record(entry);
		expect(lock.get("a/b")?.approved).toEqual({ machine: ["ui.read"] });
		lock.record({ ...entry, tag: "v2", sha256: "b".repeat(64) });
		expect(lock.get("a/b")?.approved).toBeUndefined();
	});
});

describe("updates", () => {
	const releases = JSON.stringify([
		{ tag_name: "v3", draft: true, assets: [{ name: "devhub-extension.tgz" }] },
		{
			tag_name: "v2.1",
			prerelease: true,
			assets: [{ name: "devhub-extension.tgz" }],
		},
		{ tag_name: "v2", assets: [{ name: "other.zip" }] },
		{ tag_name: "v1.3.0", assets: [{ name: "devhub-extension.tgz" }] },
		{ tag_name: "v1.2.0", assets: [{ name: "devhub-extension.tgz" }] },
	]);
	it("names the newest published release with the asset", async () => {
		expect(newestTag(releases)).toBe("v1.3.0");
		const gh: RunGh = () =>
			Promise.resolve({ code: 0, stdout: releases, stderr: "" });
		expect(await checkUpdate(gh, "a/b", "v1.2.0")).toEqual({
			kind: "available",
			tag: "v1.3.0",
		});
		expect(await checkUpdate(gh, "a/b", "v1.3.0")).toEqual({ kind: "current" });
		const failing: RunGh = () =>
			Promise.resolve({ code: 1, stdout: "", stderr: "HTTP 404" });
		expect(await checkUpdate(failing, "a/b", "v1")).toEqual({
			kind: "unknown",
			reason: "HTTP 404",
		});
	});
});

/** A host that is a directory: `exec` runs the argv here with `HOME` there. */
function fakeHost(home: string): DeliveryPlace & { runs: number } {
	const host = {
		runs: 0,
		where: " on fake",
		home: () => Promise.resolve(home),
		exec(request: ExecRequest): Promise<ExecResult> {
			host.runs += 1;
			return new Promise((resolve) => {
				const child = spawn(request.argv[0] ?? "", request.argv.slice(1), {
					env: { PATH: process.env["PATH"], HOME: home },
				});
				const out: Buffer[] = [];
				const err: Buffer[] = [];
				child.stdout.on("data", (c: Buffer) => out.push(c));
				child.stderr.on("data", (c: Buffer) => err.push(c));
				child.on("close", (code) =>
					resolve({
						code,
						signal: null,
						stdout: Buffer.concat(out),
						stderr: Buffer.concat(err),
					}),
				);
				// A child that stops reading early (a bad archive) is its exit code's to say.
				child.stdin.on("error", () => undefined);
				child.stdin.end(request.stdin);
			});
		},
	};
	return host as never;
}

describe("delivery", () => {
	it("puts the asset at ~/.devhub-server/extensions/<sha256>/ once per place", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const host = fakeHost(home);
		const asset = extensionAsset();
		const sha = sha256Of(asset);
		const [a, b] = await Promise.all([
			deliverExtension(host, sha, asset),
			deliverExtension(host, sha, asset),
		]);
		expect(a.directory).toBe(join(home, ".devhub-server/extensions", sha));
		expect(b).toBe(a);
		expect(existsSync(join(a.directory, "dist/machine.js"))).toBe(true);
		expect(host.runs).toBe(1);
		// Another DevHub, same host: already there, nothing rewritten.
		const second = await deliverExtension(fakeHost(home), sha, asset);
		expect(second.wrote).toBe(false);
	});

	it("refuses bytes that are not the digest", async () => {
		const host = fakeHost(scratch);
		await expect(
			deliverExtension(host, "0".repeat(64), extensionAsset()),
		).rejects.toThrow(/damaged/u);
	});

	it("leaves nothing behind a failed unpack", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const bad = Buffer.from("not a tarball");
		await expect(
			deliverExtension(fakeHost(home), sha256Of(bad), bad),
		).rejects.toThrow(/could not deliver/u);
		expect(
			existsSync(join(home, ".devhub-server/extensions", sha256Of(bad))),
		).toBe(false);
	});
});

describe("bundled extensions", () => {
	function app(pin?: string) {
		const asset = extensionAsset();
		const dir = join(scratch, "app", "out", "extensions");
		mkdirSync(dir, { recursive: true });
		const sha = sha256Of(asset);
		writeFileSync(join(dir, `${sha}.tgz`), asset);
		writeFileSync(
			join(dir, "manifest.json"),
			JSON.stringify({
				extensions: [
					{
						repository: "me/sample.devhub",
						tag: "v1.0.0",
						sha256: pin ?? sha,
						file: `${sha}.tgz`,
					},
				],
			}),
		);
		return { dir, asset, sha };
	}

	it("finds, verifies and unpacks a bundled extension under the profile", () => {
		const { dir, asset, sha } = app();
		const [found] = loadBundledExtensions(dir, join(scratch, "profile"));
		expect(found?.manifest.name).toBe("sample");
		expect(found?.directory).toBe(join(scratch, "profile", "bundled", sha));
		expect(existsSync(join(found?.directory ?? "", "dist/machine.js"))).toBe(
			true,
		);
		expect(sha256Of(found?.tgz() ?? new Uint8Array())).toBe(sha256Of(asset));
	});

	it("refuses an asset that is not its pin, and a build with no manifest", () => {
		const { dir } = app("f".repeat(64));
		expect(() => loadBundledExtensions(dir, scratch)).toThrow(/damaged/u);
		expect(() => loadBundledExtensions(join(scratch, "none"), scratch)).toThrow(
			/build:extensions/u,
		);
	});

	it("is delivered by the same digest as an installed one", async () => {
		const { dir } = app();
		const [found] = loadBundledExtensions(dir, join(scratch, "profile"));
		const home = join(scratch, "home");
		mkdirSync(home);
		const delivered = await deliverExtension(
			fakeHost(home),
			found?.sha256 ?? "",
			found?.tgz() ?? new Uint8Array(),
		);
		expect(delivered.directory.endsWith(found?.sha256 ?? "?")).toBe(true);
	});
});

describe("readTgz", () => {
	it("reads the files of an archive with their modes", () => {
		const files = readTgz(
			makeTgz([
				{ name: "bin/run", body: "x", mode: 0o755 },
				{ name: "a", body: "y" },
			]),
		);
		expect(files.map((f) => [f.path, f.executable])).toEqual([
			["bin/run", true],
			["a", false],
		]);
	});
});

describe("the service the settings window asks", () => {
	it("installs a tag, then reports it with the settings it disagrees with", async () => {
		const { ExtensionService } = await import("./service.js");
		const asset = extensionAsset({
			settings: { n: { type: "integer", default: 1, description: "d" } },
		});
		const root = join(scratch, "extensions");
		const lock = new ExtensionLock(join(root, "lock.json"));
		const gh: RunGh = (args) =>
			args[0] === "api"
				? Promise.resolve({
						code: 0,
						stdout: JSON.stringify([
							{
								tag_name: "v1.1.0",
								assets: [{ name: "devhub-extension.tgz" }],
							},
						]),
						stderr: "",
					})
				: fakeGh({ "v1.0.0": asset })(args);
		const service = new ExtensionService({
			root,
			lock: () => lock,
			gh,
			bundled: () => [],
			config: () => ({
				"me/sample.devhub": {
					version: "v1.0.0",
					enabled: true,
					settings: { n: 1.5 },
					secrets: {},
					hosts: {},
				},
			}),
		});
		expect((await service.status(true))[0]?.state).toBe("not-installed");
		const [row] = await service.install("me/sample.devhub", "v1.0.0");
		expect(row?.state).toBe("installed");
		expect(row?.available).toBe("v1.1.0");
		expect(row?.problems[0]).toMatch(/settings\.n: "n" is an integer/u);
	});
});
