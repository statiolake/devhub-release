/**
 * Install, lock, delivery and the service the settings window asks (`docs/extensions.md`,
 * "Packaging, versions, updates"), against a fake `gh` and a fake host.
 */

import { sha256Hex } from "../../model/sha256.js";
import { machineId } from "../../model/machineId.js";
import { anExecResult } from "../runtime/runtime.testKit.js";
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
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXTENSION_API_VERSION } from "../../model/extensions/apiMembers.js";
import { parseManifest } from "../../model/extensions/manifestCheck.js";
import { extensionMismatch } from "../../model/extensionStanding.js";
import type { ExecRequest, ExecResult } from "../runtime/runtime.js";
import {
	checkExtensionConfig,
	extensionConflict,
	type InstalledBeside,
} from "./checks.js";
import { deliverExtension, type DeliveryPlace } from "./deliver.js";
import {
	installExtension,
	InstallRefused,
	type RunGh,
	runGhProgram,
} from "./install.js";
import { versionDirectory } from "./installed.js";
import { ExtensionLock } from "./lock.js";
import { readTgz } from "./tgz.js";
import { extensionAsset, makeTgz } from "./tgz.fixture.js";
import { checkUpdate, newestTag } from "./updates.js";
import { manifestText } from "../../model/extensions/manifest.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type {
	PartStateWire,
	ExtensionInfoWire,
} from "../../ipc/extensionBroker.js";

let scratch: string;
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "devhub-ext-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

interface FakeRelease {
	/** GitHub's `immutable` on the release; true when not given. */
	readonly immutable?: boolean;
	/** What the release attestation says of the asset; the asset itself when not given. */
	readonly attested?: {
		readonly name?: string;
		readonly sha256?: string;
		readonly tag?: string;
		readonly repository?: string;
	};
	/** `gh release verify-asset` fails with this on stderr. */
	readonly verifyFails?: string;
}

/**
 * A `gh` for the releases registered by tag: `gh api` answers the release
 * (immutable unless said), `release download` writes the asset, and
 * `release verify-asset` answers a release attestation of the file it is
 * given, as gh's `--format json` does. Any other tag is not found.
 */
function fakeGh(
	assets: Record<string, Buffer>,
	calls: string[][] = [],
	releases: Record<string, FakeRelease> = {},
): RunGh {
	const notFound = { code: 1, stdout: "", stderr: "release not found" };
	return (args) => {
		calls.push([...args]);
		if (args[0] === "api") {
			const tag = /\/releases\/tags\/(.+)$/u.exec(args[1] ?? "")?.[1] ?? "";
			if (assets[tag] === undefined) {
				return Promise.resolve({
					code: 1,
					stdout: "",
					stderr: "gh: Not Found (HTTP 404)",
				});
			}
			return Promise.resolve({
				code: 0,
				stdout: JSON.stringify({
					tag_name: tag,
					draft: false,
					immutable: releases[tag]?.immutable ?? true,
				}),
				stderr: "",
			});
		}
		if (args[0] === "release" && args[1] === "download") {
			const tag = args[2] ?? "";
			const dir = args[args.indexOf("--dir") + 1] ?? "";
			const asset = assets[tag];
			if (asset === undefined) return Promise.resolve(notFound);
			writeFileSync(join(dir, "devhub-extension.tgz"), asset);
			return Promise.resolve({ code: 0, stdout: "", stderr: "" });
		}
		if (args[0] === "release" && args[1] === "verify-asset") {
			const tag = args[2] ?? "";
			const file = args[3] ?? "";
			const repository = args[args.indexOf("-R") + 1] ?? "";
			const release = releases[tag];
			if (assets[tag] === undefined) return Promise.resolve(notFound);
			if (release?.verifyFails !== undefined) {
				return Promise.resolve({
					code: 1,
					stdout: "",
					stderr: release.verifyFails,
				});
			}
			const attested = release?.attested ?? {};
			const statement = {
				_type: "https://in-toto.io/Statement/v1",
				subject: [
					{
						uri: `pkg:github/${repository}@${tag}`,
						digest: { sha1: "0".repeat(40) },
					},
					{
						name: attested.name ?? "devhub-extension.tgz",
						digest: {
							sha256: attested.sha256 ?? sha256Hex(readFileSync(file)),
						},
					},
				],
				predicateType: "https://in-toto.io/attestation/release/v0.1",
				predicate: {
					repository: attested.repository ?? repository,
					tag: attested.tag ?? tag,
				},
			};
			return Promise.resolve({
				code: 0,
				stdout: JSON.stringify({
					attestation: { bundle: {} },
					verificationResult: { mediaType: "", statement },
				}),
				stderr: "",
			});
		}
		return Promise.resolve({ code: 0, stdout: "", stderr: "" });
	};
}

function environment(
	gh: RunGh,
	others: () => readonly InstalledBeside[] = () => [],
) {
	const root = join(scratch, "extensions");
	return {
		root,
		lock: new ExtensionLock(join(root, "lock.json")),
		gh,
		others,
	};
}

describe("the person's `gh`", () => {
	it("that is not there is told as a failure with no exit, in the person's words", async () => {
		const gh = runGhProgram(async () => ({ PATH: "/nonexistent" }));
		expect(await gh(["api", "user"])).toEqual({
			code: null,
			stdout: "",
			stderr: expect.stringContaining("GitHub CLI（gh）が見つかりません"),
		});
	});

	it("that is not signed in says how to sign in, where an update is looked for", async () => {
		const directory = mkdtempSync(join(tmpdir(), "devhub-gh-"));
		try {
			writeFileSync(
				join(directory, "gh"),
				"#!/bin/sh\necho 'please run:  gh auth login' >&2\necho 'Alternatively, populate the GH_TOKEN environment variable' >&2\nexit 4\n",
				{ mode: 0o755 },
			);
			expect(
				await checkUpdate(
					runGhProgram(async () => ({ PATH: directory })),
					"a/b",
					"v1",
				),
			).toEqual({
				kind: "unknown",
				reason:
					"GitHub にサインインしていません。ターミナルで `gh auth login` を実行してください。",
			});
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe("install", () => {
	it("downloads with gh, locks the sha256 and unpacks into <tag>-<sha>", async () => {
		const asset = extensionAsset();
		const calls: string[][] = [];
		const env = environment(fakeGh({ "v1.0.0": asset }, calls));
		const installed = await installExtension(env, {
			repository: "me/sample.devhub",
			tag: "v1.0.0",
		});
		expect(calls.map((call) => call.slice(0, 2))).toEqual([
			["api", "repos/me/sample.devhub/releases/tags/v1.0.0"],
			["release", "download"],
			["release", "verify-asset"],
		]);
		expect(calls[1]).toEqual(
			expect.arrayContaining([
				"v1.0.0",
				"-R",
				"me/sample.devhub",
				"-p",
				"devhub-extension.tgz",
			]),
		);
		expect(calls[2]?.slice(2, 3)).toEqual(["v1.0.0"]);
		expect(calls[2]).toEqual(
			expect.arrayContaining(["-R", "me/sample.devhub", "--format", "json"]),
		);
		expect(installed.entry.sha256).toBe(sha256Hex(asset));
		expect(installed.directory).toBe(
			versionDirectory(
				env.root,
				{ repository: "me/sample.devhub", tag: "v1.0.0" },
				sha256Hex(asset),
			),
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

	it("refuses a release that is not immutable, before downloading anything", async () => {
		const calls: string[][] = [];
		const env = environment(
			fakeGh({ "v1.0.0": extensionAsset() }, calls, {
				"v1.0.0": { immutable: false },
			}),
		);
		const refused = installExtension(env, {
			repository: "me/sample.devhub",
			tag: "v1.0.0",
		});
		await expect(refused).rejects.toThrow(
			/me\/sample\.devhub v1\.0\.0 はイミュータブルリリースではない/u,
		);
		await expect(refused).rejects.toMatchObject({ kind: "mutable" });
		expect(calls.map((call) => call[1])).toEqual([
			"repos/me/sample.devhub/releases/tags/v1.0.0",
		]);
		expect(env.lock.get("me/sample.devhub")).toBeUndefined();
		const absent: RunGh = (args) =>
			args[0] === "api"
				? Promise.resolve({
						code: 0,
						stdout: '{"tag_name":"v1.0.0"}',
						stderr: "",
					})
				: fakeGh({ "v1.0.0": extensionAsset() })(args);
		await expect(
			installExtension(environment(absent), {
				repository: "me/sample.devhub",
				tag: "v1.0.0",
			}),
		).rejects.toMatchObject({ kind: "mutable" });
	});

	it("refuses an asset the release's attestation does not verify", async () => {
		const asset = extensionAsset();
		const run = (release: FakeRelease) => {
			const env = environment(
				fakeGh({ "v1.0.0": asset }, [], { "v1.0.0": release }),
			);
			return installExtension(env, {
				repository: "me/sample.devhub",
				tag: "v1.0.0",
			}).finally(() => {
				expect(env.lock.get("me/sample.devhub")).toBeUndefined();
				expect(existsSync(join(env.root, "me"))).toBe(false);
			});
		};
		// gh's own refusal: the attestation does not name these bytes.
		await expect(
			run({
				verifyFails:
					"attestation for v1.0.0 does not contain subject sha256:0123",
			}),
		).rejects.toThrow(
			/me\/sample\.devhub v1\.0\.0: devhub-extension\.tgz はリリースのアテステーションで検証できません: `gh release verify-asset` が失敗しました: attestation for v1\.0\.0 does not contain subject/u,
		);
		await expect(
			run({ verifyFails: "no attestations found for tag v1.0.0" }),
		).rejects.toMatchObject({ kind: "unverified" });
		// gh said yes, but what it verified is not this asset of this release.
		await expect(
			run({ attested: { sha256: "ab".repeat(32) } }),
		).rejects.toThrow(
			/アテステーションの devhub-extension\.tgz は sha256:abab.*ダウンロードしたものは sha256:/u,
		);
		await expect(run({ attested: { name: "other.tgz" } })).rejects.toThrow(
			/アテステーションに devhub-extension\.tgz の記載がありません/u,
		);
		await expect(run({ attested: { tag: "v0.9.0" } })).rejects.toThrow(
			/タグ v0\.9\.0 向けで、v1\.0\.0 向けではありません/u,
		);
		await expect(
			run({ attested: { repository: "else/where" } }),
		).rejects.toThrow(
			/else\/where 向けで、me\/sample\.devhub 向けではありません/u,
		);
		await expect(
			run({
				verifyFails:
					'unknown command "verify-asset" for "gh release"\n\nUsage:  gh release <command> [flags]',
			}),
		).rejects.toThrow(
			/`release verify-asset` がありません。GitHub CLI を更新してください/u,
		);
	});

	it("refuses a tag whose bytes moved, until forgotten", async () => {
		const env = environment(fakeGh({ "v1.0.0": extensionAsset() }));
		await installExtension(env, {
			repository: "me/sample.devhub",
			tag: "v1.0.0",
		});
		const moved = extensionAsset({}, { "dist/extra.js": "x" });
		const again = { ...env, gh: fakeGh({ "v1.0.0": moved }) };
		await expect(
			installExtension(again, {
				repository: "me/sample.devhub",
				tag: "v1.0.0",
			}),
		).rejects.toThrow(
			/タグが移動されました.*「me\/sample\.devhub の承認を取り消す」/su,
		);
		env.lock.forget("me/sample.devhub");
		await expect(
			installExtension(again, {
				repository: "me/sample.devhub",
				tag: "v1.0.0",
			}),
		).resolves.toBeDefined();
	});

	it("refuses another API version, a missing part file, and a version that is not the tag", async () => {
		const run = (asset: Buffer, tag = "v1.0.0") =>
			installExtension(environment(fakeGh({ [tag]: asset })), {
				repository: "me/sample.devhub",
				tag,
			});
		await expect(run(extensionAsset({ apiVersion: 2 }))).rejects.toThrow(
			"me/sample.devhub v1.0.0 は拡張 API 2 向けです。この DevHub は API 5 です。設定の「拡張機能」で API 5 向けの版に上げてください。その版がまだ出ていなければ、出るまでこの拡張機能は動きません。",
		);
		await expect(
			run(
				extensionAsset({
					parts: { machine: { main: "dist/gone.js", capabilities: [] } },
				}),
			),
		).rejects.toThrow(/"dist\/gone.js" がアセットにありません/u);
		// Looked for where it is loaded from, however it is spelled.
		await expect(
			run(
				extensionAsset({
					parts: {
						machine: { main: "./dist//machine.js", capabilities: [] },
					},
				}),
			),
		).resolves.toBeDefined();
		await expect(run(extensionAsset(), "v2.0.0")).rejects.toThrow(
			/マニフェストのバージョンは 1\.0\.0/u,
		);
	});

	it("refuses an archive that escapes, links, or has no manifest", async () => {
		const run = (asset: Buffer) =>
			installExtension(environment(fakeGh({ "v1.0.0": asset })), {
				repository: "me/x",
				tag: "v1.0.0",
			});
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
			/manifest\.json がありません/u,
		);
	});

	it("says what gh said when it fails, and never takes a flag for a tag", async () => {
		const env = environment(fakeGh({}));
		await expect(
			installExtension(env, { repository: "me/x", tag: "v9" }),
		).rejects.toThrow(
			/me\/x v9: `gh api repos\/me\/x\/releases\/tags\/v9` が失敗しました: gh: Not Found \(HTTP 404\)/u,
		);
		const noAsset: RunGh = (args) =>
			args[0] === "api"
				? fakeGh({ v9: extensionAsset() })(args)
				: fakeGh({})(args);
		await expect(
			installExtension(environment(noAsset), { repository: "me/x", tag: "v9" }),
		).rejects.toThrow(
			/`gh release download v9 -R me\/x` が失敗しました: release not found/u,
		);
		await expect(
			installExtension(env, { repository: "me/x", tag: "--help" }),
		).rejects.toBeInstanceOf(InstallRefused);
	});

	it("holds one links holder per DevHub", async () => {
		const links = {
			parts: { ui: { main: "dist/ui.js", capabilities: ["links"] } },
		};
		const asset = extensionAsset(links, { "dist/ui.js": "" });
		const review = parseManifest(
			manifestText({
				name: "review",
				title: "R",
				activation: ["startup"],
				parts: { ui: { main: "dist/ui.js", capabilities: ["links"] } },
			}),
		);
		if (!review.ok) throw new Error("fixture");
		const env = environment(fakeGh({ "v1.0.0": asset }), () => [
			{
				entry: { repository: "alice/review-relay" },
				manifest: review.manifest,
			},
		]);
		await expect(
			installExtension(env, { repository: "me/sample.devhub", tag: "v1.0.0" }),
		).rejects.toThrow(/インストール済みの "review".*がすでに持っています/u);
	});
});

describe("checks against the manifest", () => {
	const manifest = (() => {
		const parsed = parseManifest(
			manifestText({
				name: "m",
				title: "M",
				apiVersion: EXTENSION_API_VERSION,
				activation: ["startup"],
				parts: {
					machine: {
						main: "a.js",
						capabilities: ["ui.read"],
						secrets: undefined,
					},
				},
			}),
		);
		if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
		return parsed.manifest;
	})();
	const config = (extra = {}) => ({
		version: "v1",
		enabled: true,
		secrets: {},
		hosts: {},
		...extra,
	});

	it("refuses a secret slot the manifest does not declare, and a grant nobody declares", () => {
		const problems = checkExtensionConfig(
			manifest,
			config({ secrets: { token: "t" }, hosts: { box: ["clipboard.read"] } }),
		);
		expect(problems.map((p) => p.path)).toEqual([
			"secrets.token",
			'hosts."box"[0]',
		]);
	});

	it("links: the same repository is not its own conflict", () => {
		const links = {
			...manifest,
			parts: {
				ui: { main: "a.js", capabilities: ["links" as const], servers: [] },
			},
		};
		const of = (repository: string) => [
			{ entry: { repository }, manifest: links },
		];
		expect(extensionConflict("a/b", links, of("a/b"))).toBeUndefined();
		expect(extensionConflict("a/b", links, of("a/c"))).toBeDefined();
	});

	it("refuses a task key another enabled extension takes, naming both", () => {
		const withTask = (key: string) => ({
			...manifest,
			command: {
				part: "ui" as const,
				palette: [],
				task: [{ id: "open", title: "Open", key }],
				fileTree: [],
			},
		});
		const holds = (repository: string, key: string) => [
			{ entry: { repository }, manifest: withTask(key) },
		];
		const review = holds("o/review", "d");
		expect(
			extensionConflict("o/review", withTask("d"), review),
		).toBeUndefined();
		expect(
			extensionConflict("o/review", withTask("d"), holds("o/x", "e")),
		).toBeUndefined();
		expect(extensionConflict("o/other", withTask("d"), review)).toBe(
			`"${manifest.name}" のタスク項目 open はキー d を使いますが、インストール済みの "${manifest.name}"（o/review）がすでに open に使っています。1 つのキーで実行できるタスク項目は 1 つだけです。使うには、どちらかをオフにしてください`,
		);
	});
});

describe("the lock", () => {
	it("refuses a lock it cannot read rather than replacing it", () => {
		const path = join(scratch, "lock.json");
		writeFileSync(path, "{nope");
		expect(() => new ExtensionLock(path)).toThrow(
			/lock\.json cannot be read \(.+\): repair or remove it/u,
		);
		expect(readFileSync(path, "utf8")).toBe("{nope");
	});

	/**
	 * What `docs/decisions/settings-reload.md`, record 2, rests on: the
	 * approvals DevHub runs on are the ones it read at start and the ones it
	 * wrote itself, never ones that appear in the file while it runs.
	 */
	it("is read once: an approval written into the file while DevHub runs is not one", () => {
		const path = join(scratch, "lock.json");
		const lock = new ExtensionLock(path);
		const entry = {
			repository: "a/b",
			tag: "v1",
			sha256: "a".repeat(64),
			installedAt: "t",
		};
		lock.record(entry);
		// Something else gives the version an approval in the file.
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				extensions: [{ ...entry, approved: { machine: ["host.exec"] } }],
			}),
		);
		expect(lock.get("a/b")?.approved).toBeUndefined();
		expect(lock.list().map((one) => one.approved)).toEqual([undefined]);
		// DevHub's next write is of what it holds: the file says so again.
		lock.record({ ...entry, repository: "c/d" });
		expect(new ExtensionLock(path).list().map((one) => one.approved)).toEqual([
			undefined,
			undefined,
		]);
		// The next run reads the file as it is, as a settings file at launch.
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				extensions: [{ ...entry, approved: { machine: ["host.exec"] } }],
			}),
		);
		expect(new ExtensionLock(path).get("a/b")?.approved).toEqual({
			machine: ["host.exec"],
		});
	});

	it("reads an approval as the roles and capabilities there are, and refuses one that is no approval", () => {
		const path = join(scratch, "lock.json");
		const written = (approved: unknown) => {
			writeFileSync(
				path,
				JSON.stringify({
					version: 1,
					extensions: [
						{
							repository: "a/b",
							tag: "v1",
							sha256: "0".repeat(64),
							installedAt: "2026-01-01T00:00:00.000Z",
							approved,
						},
					],
				}),
			);
			return () => new ExtensionLock(path).get("a/b")?.approved;
		};
		expect(
			written({ machine: ["host.exec", "host.moon"], moon: ["host.exec"] })(),
		).toEqual({ machine: ["host.exec"] });
		expect(written({ machine: "host.exec" })).toThrow(/approved\.machine/u);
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
		// A prerelease the person chose is newer than the last release.
		expect(await checkUpdate(gh, "a/b", "v2.1")).toEqual({ kind: "current" });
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
		names: { host: "fake" },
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
					resolve(
						anExecResult(
							anExecResult({
								code,
								stdout: Buffer.concat(out),
								stderr: Buffer.concat(err),
							}),
						),
					),
				);
				// A child that stops reading early (a bad archive) is its exit code's to say.
				child.stdin.on("error", () => undefined);
				child.stdin.end(request.stdin);
			});
		},
	};
	return host;
}

describe("delivery", () => {
	it("puts the asset at ~/.devhub-server/extensions/<sha256>/ once per place", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const host = fakeHost(home);
		const asset = extensionAsset();
		const sha = sha256Hex(asset);
		const [a, b] = await Promise.all([
			deliverExtension(host, sha, asset),
			deliverExtension(host, sha, asset),
		]);
		expect(a.directory).toBe(join(home, ".devhub-server/extensions", sha));
		expect(b).toBe(a);
		expect(existsSync(join(a.directory, "dist/machine.js"))).toBe(true);
		// One question (is it there?) and one delivery, for both callers.
		expect(host.runs).toBe(2);
		// Another DevHub, same host: already there, asked once, nothing sent.
		const again = fakeHost(home);
		const second = await deliverExtension(again, sha, asset);
		expect(second.wrote).toBe(false);
		expect(again.runs).toBe(1);
	});

	it("does not write in the folder another DevHub is unpacking it in", async () => {
		const home = join(scratch, "home");
		const asset = extensionAsset();
		const sha = sha256Hex(asset);
		// This process's, so one that is still at work.
		const others = join(
			home,
			`.devhub-server/extensions/${sha}.unpacking.${String(process.pid)}`,
		);
		mkdirSync(others, { recursive: true });
		writeFileSync(join(others, "half"), "");
		await deliverExtension(fakeHost(home), sha, asset);
		expect(existsSync(join(others, "half"))).toBe(true);
		expect(readdirSync(join(home, ".devhub-server/extensions")).sort()).toEqual(
			[sha, basename(others)],
		);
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
			deliverExtension(fakeHost(home), sha256Hex(bad), bad),
		).rejects.toThrow(/could not deliver/u);
		expect(
			existsSync(join(home, ".devhub-server/extensions", sha256Hex(bad))),
		).toBe(false);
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
	const declared = (version = "v1.0.0") => ({
		"me/sample.devhub": {
			version,
			enabled: true,
			secrets: { nope: "a-secret" },
			hosts: {},
		},
	});

	it("installs nothing and asks nothing until a press: Install shows what it asks for, Allow lets it run", async () => {
		const { ExtensionService } = await import("./service.js");
		const { RunningExtensions } = await import("./running.js");
		const asset = extensionAsset({});
		const root = join(scratch, "extensions");
		const lock = new ExtensionLock(join(root, "lock.json"));
		const calls: string[][] = [];
		const gh: RunGh = (args) => {
			calls.push([...args]);
			return args[0] === "api" && args[1]?.includes("/releases?") === true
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
		};
		let changed = 0;
		const service = new ExtensionService({
			root,
			lock: () => lock,
			gh,
			config: () => declared(),
			changed: () => {
				changed += 1;
			},
		});
		const running = new RunningExtensions({
			root,
			lock: () => lock,
			config: () => declared(),
			localId: machineId("local"),
			log: () => undefined,
			said: () => undefined,
		});
		// DevHub's start: a declared extension not installed is a state, not a
		// download, and nothing runs.
		expect(running.config().extensions).toEqual([]);
		expect(service.awaiting()).toBe(1);
		expect(service.local("me/sample.devhub")?.state).toBe("not-installed");
		expect(calls).toEqual([]);
		const [before] = await service.status("now");
		expect(before?.state).toBe("not-installed");
		expect(before?.available).toBe("v1.1.0");
		// Install: fetched, verified, locked; what it asks for comes back, and
		// it does not run yet.
		const installed = await service.install({
			repository: "me/sample.devhub",
			tag: "v1.0.0",
		});
		expect(installed).toEqual({
			title: "Sample",
			asks: [
				{
					role: "machine",
					items: [
						{
							text: "アクティブなエディタ（ワークスペースのフォルダにあるファイルだけ）とワークスペースの情報、テーマ、エージェントの一覧を読む",
							capability: "ui.read",
						},
					],
				},
			],
		});
		expect(calls.some((args) => args.includes("verify-asset"))).toBe(true);
		const [waiting] = await service.status("daily");
		expect(waiting?.state).toBe("not-allowed");
		expect(waiting?.asks).toEqual(installed.asks);
		expect(running.config().extensions).toEqual([]);
		expect(service.awaiting()).toBe(1);
		// Allow: written to the lock, and it may run.
		await service.allow({ repository: "me/sample.devhub", tag: "v1.0.0" });
		const [row] = await service.status("daily");
		expect(row?.state).toBe("installed");
		expect(lock.get("me/sample.devhub")?.approved).toEqual({
			machine: ["ui.read"],
		});
		expect(running.config().extensions).toHaveLength(1);
		expect(service.awaiting()).toBe(0);
		expect(changed).toBe(2);
		expect(row?.problems[0]).toMatch(
			/secrets\.nope: .*はシークレットのスロット "nope" を宣言していません/u,
		);
	});

	it("names what the start opens the window for: not installed, another tag, not allowed; not one the settings do not name", async () => {
		const { ExtensionService } = await import("./service.js");
		const root = join(scratch, "extensions");
		const lock = new ExtensionLock(join(root, "lock.json"));
		let config: Record<
			string,
			ReturnType<typeof declared>["me/sample.devhub"]
		> = {
			...declared(),
			"me/other.devhub": {
				...declared()["me/sample.devhub"],
				version: "v2.0.0",
			},
			"me/off.devhub": { ...declared()["me/sample.devhub"], enabled: false },
		};
		const service = new ExtensionService({
			root,
			lock: () => lock,
			gh: fakeGh({ "v1.0.0": extensionAsset({}) }),
			config: () => config,
		});
		expect(service.mismatched()).toEqual([
			"me/sample.devhub",
			"me/other.devhub",
		]);
		await service.install({ repository: "me/sample.devhub", tag: "v1.0.0" });
		expect(service.mismatched()).toEqual([
			"me/sample.devhub",
			"me/other.devhub",
		]);
		expect(extensionMismatch(service.local("me/sample.devhub")!)?.needs).toBe(
			"allow",
		);
		// The command line names each that does not run, with why; one
		// turned off is not the line's.
		expect(service.notRunning().map((one) => one.repository)).toEqual([
			"me/sample.devhub",
			"me/other.devhub",
		]);
		expect(service.notRunning()[0]?.reason).toMatch(
			/ v1\.0\.0 はインストール済みですが、まだ許可されていません$/u,
		);
		expect(service.notRunning()[1]?.reason).toBe(
			"me/other.devhub v2.0.0 はインストールされていません",
		);
		await service.allow({ repository: "me/sample.devhub", tag: "v1.0.0" });
		expect(service.mismatched()).toEqual(["me/other.devhub"]);
		expect(service.notRunning().map((one) => one.repository)).toEqual([
			"me/other.devhub",
		]);
		// The settings name another tag than the one installed.
		config = {
			...config,
			"me/sample.devhub": declared("v1.1.0")["me/sample.devhub"],
		};
		expect(extensionMismatch(service.local("me/sample.devhub")!)?.chip).toBe(
			"版が異なる: v1.0.0 → v1.1.0",
		);
		// Taken out of the settings: listed as such, and no reason to open.
		const { "me/sample.devhub": _gone, ...rest } = config;
		config = rest;
		expect(service.mismatched()).toEqual(["me/other.devhub"]);
		const rows = await service.status("daily");
		expect(rows.map((row) => [row.repository, row.state])).toEqual([
			["me/other.devhub", "not-installed"],
			["me/off.devhub", "not-installed"],
			["me/sample.devhub", "not-in-settings"],
		]);
		expect(rows.at(-1)?.version).toBe("v1.0.0");
	});

	it("refuses to allow a tag that is not the one installed", async () => {
		const { ExtensionService } = await import("./service.js");
		const root = join(scratch, "extensions");
		const lock = new ExtensionLock(join(root, "lock.json"));
		const service = new ExtensionService({
			root,
			lock: () => lock,
			gh: fakeGh({ "v1.0.0": extensionAsset({}) }),
			config: () => declared(),
		});
		await expect(
			service.allow({ repository: "me/sample.devhub", tag: "v1.0.0" }),
		).rejects.toThrow(/v1\.0\.0 is not installed: install it first/u);
		await service.install({ repository: "me/sample.devhub", tag: "v1.0.0" });
		await expect(
			service.allow({ repository: "me/sample.devhub", tag: "v2.0.0" }),
		).rejects.toThrow(/v2\.0\.0 is not installed \(v1\.0\.0 is\)/u);
	});

	it("says a declared version other than the installed one, and what an allowed one's parts do", async () => {
		const { ExtensionService } = await import("./service.js");
		const root = join(scratch, "extensions");
		const lock = new ExtensionLock(join(root, "lock.json"));
		let version = "v1.0.0";
		let info: ExtensionInfoWire | undefined;
		const retried: string[] = [];
		const service = new ExtensionService({
			root,
			lock: () => lock,
			gh: fakeGh({ "v1.0.0": extensionAsset({}) }),
			config: () => declared(version),
			info: () => Promise.resolve(info),
			retry: (repository) => {
				retried.push(repository);
				return Promise.resolve();
			},
		});
		await service.install({ repository: "me/sample.devhub", tag: "v1.0.0" });
		await service.allow({ repository: "me/sample.devhub", tag: "v1.0.0" });
		const part = (state: PartStateWire, message?: string) =>
			fakeOf<ExtensionInfoWire>("ExtensionInfoWire", {
				parts: [
					{
						role: "machine",
						instances: [{ workspace: "w", place: "local", state, message }],
					},
				],
			});
		info = undefined;
		expect((await service.status("daily"))[0]?.runtime).toBeUndefined();
		info = part("stopped");
		expect((await service.status("daily"))[0]?.runtime).toEqual({
			state: "idle",
		});
		info = part("running");
		expect((await service.status("daily"))[0]?.runtime).toEqual({
			state: "running",
		});
		info = part("down", "it exited 1");
		expect((await service.status("daily"))[0]?.runtime).toEqual({
			state: "failed",
			message: "it exited 1",
		});
		await service.retry("me/sample.devhub");
		expect(retried).toEqual(["me/sample.devhub"]);
		// The settings now name another tag: an update to install.
		version = "v1.1.0";
		const [row] = await service.status("daily");
		expect(row?.state).toBe("not-installed");
		expect(row?.installedTag).toBe("v1.0.0");
		expect(service.awaiting()).toBe(1);
	});
});

describe("an installed extension that does not run", () => {
	it("is said once, in the log and as a notice, and as a release to wait for when its API is another", async () => {
		const { ExtensionService } = await import("./service.js");
		const { RunningExtensions } = await import("./running.js");
		const asset = extensionAsset({});
		const root = join(scratch, "extensions");
		const lock = new ExtensionLock(join(root, "lock.json"));
		const config = () => ({
			"me/sample.devhub": {
				version: "v1.0.0",
				enabled: true,
				secrets: {},
				hosts: {},
			},
		});
		const service = new ExtensionService({
			root,
			lock: () => lock,
			gh: fakeGh({ "v1.0.0": asset }),
			config,
		});
		await service.install({ repository: "me/sample.devhub", tag: "v1.0.0" });
		const directory = versionDirectory(
			root,
			{ repository: "me/sample.devhub", tag: "v1.0.0" },
			sha256Hex(asset),
		);
		const path = join(directory, "manifest.json");
		const written = readFileSync(path, "utf8");
		// As one installed under a DevHub of the API before.
		writeFileSync(
			path,
			JSON.stringify({
				...JSON.parse(written),
				apiVersion: 2,
				// API 2 listed the implied events: said only as the API it is written for.
				activation: ["page", "command"],
			}),
		);
		const logged: string[] = [];
		const said: [string, string | undefined][] = [];
		const running = new RunningExtensions({
			root,
			lock: () => lock,
			config,
			localId: machineId("local"),
			log: (line) => logged.push(line),
			said: (repository, why) => said.push([repository, why]),
		});
		expect(running.config().extensions).toEqual([]);
		expect(running.config().extensions).toEqual([]);
		const why =
			"me/sample.devhub v1.0.0 は拡張 API 2 向けです。この DevHub は API 5 です。設定の「拡張機能」で API 5 向けの版に上げてください。その版がまだ出ていなければ、出るまでこの拡張機能は動きません。";
		expect(said).toEqual([["me/sample.devhub", why]]);
		expect(logged).toEqual([why]);
		// Installing it again would not help: the row offers no Install.
		const [row] = await service.status("daily");
		expect(row?.state).toBe("older-api");
		expect(row?.problems).toEqual([why]);
		// Mended and allowed: the notice goes.
		writeFileSync(path, written);
		await service.allow({ repository: "me/sample.devhub", tag: "v1.0.0" });
		expect(running.config().extensions).toHaveLength(1);
		expect(said.at(-1)).toEqual(["me/sample.devhub", undefined]);
	});
});

describe("an extension that takes what another has", () => {
	it("does not run while the other, before it in the settings, does, and both the notice and the row say why", async () => {
		const { ExtensionService } = await import("./service.js");
		const { RunningExtensions } = await import("./running.js");
		const asset = (name: string) =>
			extensionAsset(
				{
					name,
					parts: { ui: { main: "dist/ui.js", capabilities: ["links"] } },
				},
				{ "dist/ui.js": "" },
			);
		const root = join(scratch, "extensions");
		const lock = new ExtensionLock(join(root, "lock.json"));
		let firstEnabled = false;
		const one = (enabled: boolean) => ({
			version: "v1.0.0",
			enabled,
			secrets: {},
			hosts: {},
		});
		const config = () => ({
			"me/first.devhub": one(firstEnabled),
			"me/second.devhub": one(true),
		});
		const service = (name: string) =>
			new ExtensionService({
				root,
				lock: () => lock,
				gh: fakeGh({ "v1.0.0": asset(name) }),
				config,
			});
		for (const name of ["first", "second"]) {
			await service(name).install({
				repository: `me/${name}.devhub`,
				tag: "v1.0.0",
			});
			await service(name).allow({
				repository: `me/${name}.devhub`,
				tag: "v1.0.0",
			});
		}
		const said: [string, string | undefined][] = [];
		const running = new RunningExtensions({
			root,
			lock: () => lock,
			config,
			localId: machineId("local"),
			log: () => undefined,
			said: (repository, why) => said.push([repository, why]),
		});
		const runs = () =>
			running.config().extensions.map((extension) => extension.repository);
		expect(runs()).toEqual(["me/second.devhub"]);
		expect(said).toEqual([]);
		firstEnabled = true;
		expect(runs()).toEqual(["me/first.devhub"]);
		const row = service("second").local("me/second.devhub");
		expect(row?.state).toBe("conflicting");
		expect(row?.problems[0]).toMatch(
			/^me\/second\.devhub v1\.0\.0: "second" は `links` 権限を.*（me\/first\.devhub）がすでに持っています/u,
		);
		expect(said).toEqual([["me/second.devhub", row?.problems[0]]]);
		// No press mends it, and the command line names it all the same.
		expect(service("second").mismatched()).toEqual([]);
		expect(
			service("second")
				.notRunning()
				.map(({ repository }) => repository),
		).toEqual(["me/second.devhub"]);
	});
});

describe("DevHub's start", () => {
	it("opens Settings ▸ Extensions while the declared extensions differ from what is installed, and only then", async () => {
		const { checkExtensionsAtStart } = await import("./service.js");
		const run = (mismatched: () => readonly string[]) => {
			let opened = 0;
			const log: string[] = [];
			checkExtensionsAtStart(
				{ mismatched },
				() => {
					opened += 1;
				},
				(line) => log.push(line),
			);
			return { opened, log };
		};
		expect(run(() => [])).toEqual({ opened: 0, log: [] });
		expect(run(() => ["o/a", "o/b"])).toEqual({
			opened: 1,
			log: [
				"not as the settings declare: o/a, o/b; Settings ▸ Extensions is opened",
			],
		});
		// A lock that cannot be read: opened, where it is said, and logged.
		const broken = run(() => {
			throw new Error("lock.json is not JSON");
		});
		expect(broken.opened).toBe(1);
		expect(broken.log[0]).toMatch(/cannot be read.*lock\.json is not JSON/u);
	});
});
