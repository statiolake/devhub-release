/**
 * Language servers from mason-registry: target selection, the registry's
 * recipes, the lock, and a package installed here and delivered to the
 * fake SSH host and the fake container (`docs/language-servers.md`,
 * "Language servers from mason-registry"). Every download is a fake
 * fetcher's; npm is a fake `npm-cli.js` that lays out what npm would.
 */

import { deliveredDirectory } from "../runtime/machineHome.js";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { containerAttachment } from "../../model/container.js";
import { makeSocketDir } from "../../model/scratch.testKit.js";
import { ContainerToolchains } from "../runtime/container.js";
import {
	fakeContainers,
	fakeDockerScript,
} from "../runtime/fakeDocker.fixture.js";
import { FAKE_SSH, FAKE_SSH_VERSION } from "../runtime/fakeSsh.fixture.js";
import { LocalRuntime } from "../runtime/local.js";
import { SshRuntime } from "../runtime/ssh.js";
import { shellQuote } from "../../model/shellQuote.js";
import type { HostTool, ToolDelivery } from "../runtime/toolDelivery.js";
import {
	gzip,
	readTar,
	readZip,
	treeTar,
	unpackDownload,
	writeEntries,
} from "./archive.js";
import { interpolate } from "./expr.js";
import { golangBin, golangBins, goModules, type GolangPlan } from "./golang.js";
import { download, type PackageFetcher } from "./fetch.js";
import { RegistryFeed } from "./registryFeed.js";
import { PackageLock } from "./lock.js";
import { LanguageServerPackages, type PackagePlace } from "./packages.js";
import {
	MasonRegistry,
	parsePurl,
	planPackage,
	type PackagePlan,
	type RegistryPackage,
} from "./registry.js";
import { npmPlatform } from "./npm.js";
import { pipPlatform } from "./pip.js";
import {
	coalesceByTarget,
	readTarget,
	targetHolds,
	placeTargetName,
	type PlaceTarget,
} from "./target.js";
import { APP_ERROR_SUMMARY } from "../../model/failureCatalogue.js";
import { reasonOf } from "../../model/failure.js";

const GNU: PlaceTarget = { os: "linux", arch: "x64", libc: "gnu" };
const MUSL: PlaceTarget = { os: "linux", arch: "x64", libc: "musl" };
const ARM_MAC: PlaceTarget = { os: "darwin", arch: "arm64", libc: undefined };

const sha256 = (bytes: Uint8Array): string =>
	createHash("sha256").update(bytes).digest("hex");

/** A zip of `files`, deflated, with unix modes (what `readZip` reads). */
function zipOf(
	files: Record<string, { text: string; mode?: number }>,
): Uint8Array {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const [name, { text, mode = 0o644 }] of Object.entries(files)) {
		const data = Buffer.from(text);
		const packed = deflateRawSync(data);
		const nameBytes = Buffer.from(name);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(8, 8);
		local.writeUInt32LE(packed.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(nameBytes.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(8, 10);
		central.writeUInt32LE(packed.length, 20);
		central.writeUInt32LE(data.length, 24);
		central.writeUInt16LE(nameBytes.length, 28);
		central.writeUInt32LE(((0o100000 | mode) << 16) >>> 0, 38);
		central.writeUInt32LE(offset, 42);
		locals.push(local, nameBytes, packed);
		centrals.push(central, nameBytes);
		offset += 30 + nameBytes.length + packed.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(Object.keys(files).length, 8);
	end.writeUInt16LE(Object.keys(files).length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

const SERVER_SCRIPT = '#!/bin/sh\necho "fake-ls $*"\n';

/** lua-language-server's shape: a tar.gz placed in `libexec/`, its bin `exec:`. */
const LUA: RegistryPackage = {
	name: "lua-language-server",
	licenses: ["MIT"],
	source: {
		id: "pkg:github/LuaLS/lua-language-server@3.19.2",
		asset: [
			{
				target: "darwin_arm64",
				file: "lls-{{version}}-darwin-arm64.tar.gz:libexec/",
				bin: "exec:libexec/bin/lua-language-server",
			},
			{
				target: "linux_x64_gnu",
				file: "lls-{{version}}-linux-x64.tar.gz:libexec/",
				bin: "exec:libexec/bin/lua-language-server",
			},
			// Not lua-language-server's: so every machine the tests run on has one.
			{
				target: "unix",
				file: "lls-{{version}}-any.tar.gz:libexec/",
				bin: "exec:libexec/bin/lua-language-server",
			},
		],
	},
	bin: { "lua-language-server": "{{source.asset.bin}}" },
};

/** rust-analyzer's: a lone `.gz` per target, gnu and musl. */
const RA: RegistryPackage = {
	name: "rust-analyzer",
	source: {
		id: "pkg:github/rust-lang/rust-analyzer@2026-11-30",
		asset: [
			{
				target: "linux_x64_gnu",
				file: "rust-analyzer-x86_64-unknown-linux-gnu.gz",
				bin: "rust-analyzer-x86_64-unknown-linux-gnu",
			},
			{
				target: "linux_x64_musl",
				file: "rust-analyzer-x86_64-unknown-linux-musl.gz",
				bin: "rust-analyzer-x86_64-unknown-linux-musl",
			},
			{
				target: "darwin_arm64",
				file: "rust-analyzer-aarch64-apple-darwin.gz",
				bin: "rust-analyzer-aarch64-apple-darwin",
			},
			{
				target: "unix",
				file: "rust-analyzer-any.gz",
				bin: "rust-analyzer-any",
			},
		],
	},
	bin: { "rust-analyzer": "{{source.asset.bin}}" },
};

/** ruff's ordering: `linux_x64` before `linux_x64_musl`. */
const RUFF: RegistryPackage = {
	name: "ruff",
	source: {
		id: "pkg:github/astral-sh/ruff@0.17.6",
		asset: [
			{
				target: "linux_x64",
				file: "ruff-x86_64-unknown-linux-musl.tar.gz",
				bin: "ruff-x86_64-unknown-linux-musl/ruff",
			},
			{
				target: "linux_x64_musl",
				file: "ruff-musl-second.tar.gz",
				bin: "x/ruff",
			},
		],
	},
	bin: { ruff: "{{source.asset.bin}}" },
};

/** A zip release asset (clangd's shape) with `version | strip_prefix`. */
const ZIPPED: RegistryPackage = {
	name: "zls",
	source: {
		id: "pkg:github/zigtools/zls@v0.15.0",
		asset: {
			target: "unix",
			file: 'zls-{{version | strip_prefix "v"}}.zip',
			bin: "zls",
		},
	},
	bin: { zls: "{{source.asset.bin}}" },
};

const GENERIC: RegistryPackage = {
	name: "bzl",
	source: {
		id: "pkg:generic/bzl@v1.4.22",
		download: [
			{
				target: "darwin_arm64",
				files: { bzl: "https://get.example.test/darwin_arm64/{{version}}/bzl" },
				bin: "bzl",
			},
			{
				target: "linux_x64",
				files: { bzl: "https://get.example.test/linux_amd64/{{version}}/bzl" },
				bin: "bzl",
			},
		],
	},
	bin: { bzl: "{{source.download.bin}}" },
};

const NPM: RegistryPackage = {
	name: "typescript-language-server",
	source: {
		id: "pkg:npm/typescript-language-server@6.1.0",
		extra_packages: ["typescript@6.0.3"],
	},
	bin: { "typescript-language-server": "npm:typescript-language-server" },
};

/** A pypi package: its extra, an extra package, a console script, a module and a program. */
const PYPI: RegistryPackage = {
	name: "fake-pyls",
	source: {
		id: "pkg:pypi/fake-pyls@1.2.0?extra=all",
		extra_packages: ["fake-helper"],
	},
	bin: {
		"fake-pyls": "pypi:fake-pyls",
		"fake-pyls-module": "pyvenv:fakepyls",
		"fake-native": "pypi:fake-native",
	},
};

/** gopls's shape: a golang module, its bin `golang:`. */
const GOPLS: RegistryPackage = {
	name: "gopls",
	source: { id: "pkg:golang/golang.org/x/tools/gopls@v0.24.0" },
	bin: { gopls: "golang:gopls" },
};

/** staticcheck's: a module with a `#subpath`, and (not staticcheck's) an extra package. */
const STATICCHECK: RegistryPackage = {
	name: "staticcheck",
	source: {
		id: "pkg:golang/honnef.co/go/tools@v0.8.2#cmd/staticcheck",
		extra_packages: ["example.test/helper/cmd/helper"],
	},
	bin: { staticcheck: "golang:staticcheck" },
};

const REFUSED: readonly RegistryPackage[] = [
	{
		name: "csharp-thing",
		source: { id: "pkg:nuget/csharp-thing@1.0.0" },
		bin: { thing: "dotnet:thing.dll" },
	},
	{
		name: "taplo",
		source: { id: "pkg:cargo/taplo-cli@0.10.0" },
		bin: { taplo: "cargo:taplo" },
	},
	{
		name: "solargraph",
		source: { id: "pkg:gem/solargraph@0.50.0" },
		bin: { solargraph: "gem:solargraph" },
	},
];

describe("a place's target", () => {
	it("is read from uname and the C library probe", () => {
		expect(readTarget("Linux\nx86_64\nglibc 2.35\n")).toEqual({
			...GNU,
			libcVersion: [2, 35],
		});
		expect(
			readTarget("Linux\naarch64\nmusl libc (aarch64)\nVersion 1.2.4\n"),
		).toEqual({
			os: "linux",
			arch: "arm64",
			libc: "musl",
			libcVersion: [1, 2, 4],
		});
		expect(readTarget("Darwin\narm64\n")).toEqual(ARM_MAC);
		expect(readTarget("Linux\nx86_64\n").libc).toBeUndefined();
	});

	it("holds as mason's does: OS, then the architecture, then the C library", () => {
		expect(targetHolds("unix", GNU)).toBe(true);
		expect(targetHolds("unix", ARM_MAC)).toBe(true);
		expect(targetHolds("linux", GNU)).toBe(true);
		expect(targetHolds("linux_x64", MUSL)).toBe(true);
		expect(targetHolds("linux_x64_gnu", MUSL)).toBe(false);
		expect(targetHolds("linux_x64_musl", MUSL)).toBe(true);
		expect(targetHolds("linux_arm64_gnu", GNU)).toBe(false);
		expect(targetHolds("darwin_arm64", ARM_MAC)).toBe(true);
		expect(targetHolds("darwin_x64", ARM_MAC)).toBe(false);
		expect(targetHolds("win_x64", GNU)).toBe(false);
		expect(targetHolds("linux_x64_openbsd", GNU)).toBe(false);
	});

	it("takes the first candidate that holds, in the registry's order", () => {
		const assets = RUFF.source.asset as { target: string; file: string }[];
		expect(coalesceByTarget(assets, MUSL)?.file).toBe(
			"ruff-x86_64-unknown-linux-musl.tar.gz",
		);
		expect(coalesceByTarget(assets, ARM_MAC)).toBeUndefined();
	});
});

describe("a package's recipe", () => {
	it("chooses the asset by target, places it, and interpolates the bins", () => {
		const plan = planPackage(LUA, undefined, GNU);
		expect(plan).toMatchObject({
			kind: "files",
			version: "3.19.2",
			target: "linux_x64_gnu",
			downloads: [
				{
					url: "https://github.com/LuaLS/lua-language-server/releases/download/3.19.2/lls-3.19.2-linux-x64.tar.gz",
					out: "libexec/lls-3.19.2-linux-x64.tar.gz",
				},
			],
			bins: { "lua-language-server": "exec:libexec/bin/lua-language-server" },
		});
		expect(planPackage(RA, undefined, MUSL)).toMatchObject({
			target: "linux_x64_musl",
			bins: { "rust-analyzer": "rust-analyzer-x86_64-unknown-linux-musl" },
		});
		expect(planPackage(ZIPPED, "v0.16.1", ARM_MAC)).toMatchObject({
			version: "v0.16.1",
			downloads: [{ out: "zls-0.16.1.zip" }],
		});
		expect(planPackage(GENERIC, undefined, MUSL)).toMatchObject({
			kind: "files",
			downloads: [
				{ url: "https://get.example.test/linux_amd64/v1.4.22/bzl", out: "bzl" },
			],
			bins: { bzl: "bzl" },
		});
		expect(planPackage(NPM, undefined, GNU)).toMatchObject({
			kind: "npm",
			specs: ["typescript-language-server@6.1.0", "typescript@6.0.3"],
		});
	});

	it("takes a version override whose constraint holds", () => {
		const spec: RegistryPackage = {
			name: "x",
			source: {
				id: "pkg:github/o/x@2.0.0",
				asset: { target: "linux", file: "new-{{version}}.tar.gz" },
				version_overrides: [
					{
						constraint: "semver:<=1.5.0",
						id: "pkg:github/o/x@1.5.0",
						asset: { target: "linux", file: "old-{{version}}.tar.gz" },
					},
				],
			},
			bin: {},
		};
		expect(planPackage(spec, "1.2.0", GNU)).toMatchObject({
			downloads: [{ out: "old-1.2.0.tar.gz" }],
		});
		expect(planPackage(spec, "1.9.0", GNU)).toMatchObject({
			downloads: [{ out: "new-1.9.0.tar.gz" }],
		});
	});

	it("refuses what it cannot install, naming the package, the source and the target", () => {
		const macOnly: RegistryPackage = {
			...LUA,
			source: {
				id: "pkg:github/LuaLS/lua-language-server@3.19.2",
				asset: [
					{ target: "darwin_arm64", file: "a.tar.gz" },
					{ target: "linux_x64_gnu", file: "b.tar.gz" },
				],
			},
		};
		expect(() => planPackage(macOnly, undefined, MUSL)).toThrow(
			/lua-language-server 3\.19\.2 \(pkg:github\/LuaLS\/lua-language-server\) for linux_x64_musl: the release has no asset for this target \(it has darwin_arm64, linux_x64_gnu\)/u,
		);
		expect(() =>
			planPackage(
				{
					...LUA,
					source: {
						id: "pkg:github/o/x@1",
						asset: { target: "unix", file: "x.tar.xz" },
					},
				},
				undefined,
				GNU,
			),
		).toThrow(/x\.tar\.xz is compressed in a way Node cannot read/u);
		expect(() =>
			planPackage(REFUSED[0] as RegistryPackage, undefined, GNU),
		).toThrow(
			/DevHub installs github, generic, npm, pypi and golang packages, not nuget/u,
		);
		expect(() =>
			planPackage(REFUSED[1] as RegistryPackage, undefined, GNU),
		).toThrow(/cargo package is built from source/u);
		expect(() =>
			planPackage(REFUSED[2] as RegistryPackage, undefined, GNU),
		).toThrow(
			/installs github, generic, npm, pypi and golang packages, not gem/u,
		);
		expect(() =>
			planPackage(macOnly, undefined, {
				os: "linux",
				arch: "x64",
				libc: undefined,
				libcSaid: "?",
			}),
		).toThrow(/could not tell this place's C library/u);
	});

	it("reads mason's expressions, and refuses one it does not", () => {
		expect(
			interpolate('{{version | strip_prefix "v"}}', { version: "v1.2" }, GNU),
		).toBe("1.2");
		expect(
			interpolate('a{{take_if_not(is_platform("win"), ".py")}}', {}, GNU),
		).toBe("a.py");
		expect(
			interpolate('a{{ "x" | take_if(is_platform("darwin")) }}', {}, GNU),
		).toBe("a");
		expect(interpolate("{{source.asset.bin}}", { source: {} }, GNU)).toBe("");
		expect(() => interpolate("{{os.execute('x')}}", {}, GNU)).toThrow(
			/not one DevHub reads/u,
		);
		expect(parsePurl("pkg:npm/%40vue/language-server@3.0.0")).toEqual({
			type: "npm",
			namespace: "@vue",
			name: "language-server",
			version: "3.0.0",
			qualifiers: {},
		});
	});
});

describe("archives", () => {
	it("are read whole: tar, zip and a lone gzip, a link kept inside the package", async () => {
		const tree = await mkdtemp(join(tmpdir(), "devhub-ls-tree-"));
		await mkdir(join(tree, "bin"), { recursive: true });
		await writeFile(join(tree, "bin", "s"), SERVER_SCRIPT, { mode: 0o755 });
		await symlink("s", join(tree, "bin", "link"));
		const long = `${"d".repeat(80)}/${"f".repeat(60)}`;
		await mkdir(join(tree, "d".repeat(80)), { recursive: true });
		await writeFile(join(tree, long), "x");
		const tar = treeTar(tree);
		expect(treeTar(tree)).toEqual(tar);
		const entries = readTar(tar);
		expect(entries.find((one) => one.path === "bin/s")).toMatchObject({
			kind: "file",
			executable: true,
		});
		expect(entries.find((one) => one.path === "bin/link")).toEqual({
			kind: "symlink",
			path: "bin/link",
			target: "s",
		});
		expect(entries.some((one) => one.path === long)).toBe(true);
		// The system's tar reads it as DevHub delivers it.
		const listed = spawnSync("tar", ["tzf", "-"], { input: gzip(tar) });
		expect(listed.stdout.toString()).toContain(long);
		const zip = readZip(zipOf({ "a/b": { text: "hi", mode: 0o755 } }));
		expect(zip).toMatchObject([
			{ kind: "file", path: "a/b", executable: true },
		]);
		expect(
			unpackDownload("x.gz", gzip(new TextEncoder().encode("bin"))),
		).toMatchObject([{ kind: "file", path: "x" }]);
		// A file under a link is never written through it.
		const out = await mkdtemp(join(tmpdir(), "devhub-ls-out-"));
		expect(() =>
			writeEntries(join(out, "pkg"), [
				{ kind: "symlink", path: "p", target: "d" },
				{ kind: "directory", path: "d" },
			]),
		).not.toThrow();
		expect(() =>
			writeEntries(join(out, "pkg"), [
				{
					kind: "file",
					path: "p/y",
					bytes: new Uint8Array(1),
					executable: false,
				},
			]),
		).toThrow(/would be written through the link p/u);
		await rm(out, { recursive: true, force: true });
		expect(() => unpackDownload("x.tar.xz", new Uint8Array(1))).toThrow(
			/Node cannot read/u,
		);
		await rm(tree, { recursive: true, force: true });
	});
});

describe("the lock", () => {
	it("records each artifact's digest and refuses one that changed for the same version", async () => {
		const root = await mkdtemp(join(tmpdir(), "devhub-ls-lock-"));
		const lock = new PackageLock(join(root, "lock.json"));
		const now = new Date("2026-12-03T00:00:00Z");
		lock.verifyAndRecord(
			"ra",
			"1",
			"pkg:github/o/ra",
			"linux_x64_gnu",
			[{ url: "u", digest: "a" }],
			"reg-1",
			now,
		);
		lock.verifyAndRecord(
			"ra",
			"1",
			"pkg:github/o/ra",
			"linux_x64_gnu",
			[{ url: "u", digest: "a" }],
			"reg-1",
			now,
		);
		expect(() =>
			new PackageLock(join(root, "lock.json")).verifyAndRecord(
				"ra",
				"1",
				"pkg:github/o/ra",
				"linux_x64_gnu",
				[{ url: "u", digest: "b" }],
				"reg-1",
				now,
			),
		).toThrow(/was locked at a and now is b, so it is refused/u);
		// Another version is an update, not a change.
		lock.verifyAndRecord(
			"ra",
			"2",
			"pkg:github/o/ra",
			"linux_x64_gnu",
			[{ url: "u", digest: "b" }],
			"reg-2",
			now,
		);
		expect(lock.get("ra")?.version).toBe("2");
		// An entry with no digest to hold an artifact to is no pin.
		await writeFile(
			join(root, "lock.json"),
			JSON.stringify({
				packages: [
					{ package: "ra", version: "2", targets: { t: [{ url: "u" }] } },
				],
			}),
		);
		expect(() => new PackageLock(join(root, "lock.json")).get("ra")).toThrow(
			/packages\[0\] is malformed/u,
		);
		await writeFile(join(root, "lock.json"), "{");
		expect(() => new PackageLock(join(root, "lock.json")).get("ra")).toThrow(
			/lock\.json cannot be read \(.+\): repair or remove it/u,
		);
		await rm(root, { recursive: true, force: true });
	});
});

// --- installed here, delivered there -----------------------------------------

let scratch: string;
let bin: string;
let sockets: string;
let remoteHome: string;
const assets = new Map<string, Uint8Array>();
const fetched: string[] = [];

const fetcher = (url: string): Promise<Response> => {
	fetched.push(url);
	const bytes = assets.get(url);
	return Promise.resolve(
		bytes === undefined
			? new Response("not found", { status: 404 })
			: new Response(Buffer.from(bytes)),
	);
};

function registryZip(packages: readonly RegistryPackage[]): Uint8Array {
	return zipOf({ "registry.json": { text: JSON.stringify(packages) } });
}

const REGISTRY = registryZip([
	LUA,
	RA,
	NPM,
	GENERIC,
	PYPI,
	GOPLS,
	STATICCHECK,
	...REFUSED,
]);

/**
 * The fake GitHub: mason-registry's latest release is `tag`, with its
 * `registry.json.zip` and the `checksums.txt` that states its digest.
 */
function publishRegistry(
	tag: string,
	zip: Uint8Array,
	stated: string = sha256(zip),
): void {
	assets.set(
		"https://api.github.com/repos/mason-org/mason-registry/releases/latest",
		new TextEncoder().encode(JSON.stringify({ tag_name: tag })),
	);
	const base = `https://github.com/mason-org/mason-registry/releases/download/${tag}`;
	assets.set(`${base}/registry.json.zip`, zip);
	assets.set(
		`${base}/checksums.txt`,
		new TextEncoder().encode(
			`${"1".repeat(64)}  registry.json\n${stated}  registry.json.zip\n`,
		),
	);
}

/** A fake `npm-cli.js`: lays out a package with a JS bin, `.bin` link and lock, and notes its argv. */
const FAKE_NPM = `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const prefix = args[args.indexOf("--prefix") + 1];
fs.writeFileSync(path.join(prefix, "npm-args.json"), JSON.stringify(args));
const pkg = path.join(prefix, "node_modules", "typescript-language-server");
fs.mkdirSync(path.join(pkg, "lib"), { recursive: true });
fs.writeFileSync(path.join(pkg, "lib", "cli.mjs"), "console.log('tsls ' + process.argv.slice(2).join(' '))\\n");
fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "typescript-language-server", bin: "lib/cli.mjs", scripts: process.env.FAKE_NPM_SCRIPT ? { postinstall: "node build.js" } : {} }));
if (process.env.FAKE_NPM_NATIVE) fs.writeFileSync(path.join(pkg, "binding.gyp"), "{}");
fs.mkdirSync(path.join(prefix, "node_modules", ".bin"), { recursive: true });
fs.symlinkSync("../typescript-language-server/lib/cli.mjs", path.join(prefix, "node_modules", ".bin", "typescript-language-server"));
fs.writeFileSync(path.join(prefix, "package-lock.json"), JSON.stringify({ packages: { "": {}, "node_modules/typescript-language-server": { resolved: "https://registry.npmjs.org/tsls.tgz", integrity: "sha512-abc" } } }));
`;

function packages(root: string, log: string[] = []): LanguageServerPackages {
	return new LanguageServerPackages({
		root,
		fetcher,
		npm: async () => {
			const cli = join(root, "fake-npm.cjs");
			await writeFile(cli, FAKE_NPM);
			return {
				node: {
					kind: "resolved",
					path: process.execPath,
					environment: { ELECTRON_RUN_AS_NODE: "1" },
				},
				cli,
			};
		},
		now: () => new Date("2026-12-03T00:00:00Z"),
		log: (line) => log.push(line),
	});
}

const SERVER = {
	languages: ["lua"],
	rootMarkers: [],
	rootRequired: false,
	disable: [],
	settings: {},
	initOptions: {},
} as const;

/** `server`, a settings server that names a package, installed for `place`. */
function onPlace(
	packages: LanguageServerPackages,
	name: string,
	server: {
		readonly command: readonly string[];
		readonly package: string;
		readonly version?: string;
	},
	place: PackagePlace,
) {
	const { package: _, version: _version, ...said } = server;
	return packages.installed(
		{ ...SERVER, ...said, name, source: { kind: "settings" } },
		server,
		place,
	);
}

beforeAll(async () => {
	scratch = await mkdtemp(join(tmpdir(), "devhub-ls-"));
	bin = await mkdtemp(join(tmpdir(), "devhub-ls-ssh-"));
	sockets = makeSocketDir("lssh");
	remoteHome = join(scratch, "remote-home");
	await mkdir(remoteHome, { recursive: true });
	await writeFile(join(bin, "ssh"), FAKE_SSH, { mode: 0o700 });
	await chmod(join(bin, "ssh"), 0o700);
	publishRegistry("test-tag", REGISTRY);
	// lua-language-server's archive: bin/lua-language-server under its top.
	const tree = join(scratch, "lls-tree");
	await mkdir(join(tree, "bin"), { recursive: true });
	await writeFile(join(tree, "bin", "lua-language-server"), SERVER_SCRIPT, {
		mode: 0o644,
	});
	await writeFile(join(tree, "main.lua"), "-- lua\n");
	for (const download of (planPackage(LUA, undefined, HERE) as FilesPlan)
		.downloads)
		assets.set(download.url, gzip(treeTar(tree)));
	for (const download of (planPackage(RA, undefined, HERE) as FilesPlan)
		.downloads)
		assets.set(download.url, gzip(new TextEncoder().encode(SERVER_SCRIPT)));
});

afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
	await rm(bin, { recursive: true, force: true });
	await rm(sockets, { recursive: true, force: true });
});

/** This machine's target, as the places here (all this machine) answer it. */
function hereTarget(): PlaceTarget {
	const said = spawnSync("/bin/sh", [
		"-c",
		"uname -s; uname -m; getconf GNU_LIBC_VERSION 2>/dev/null || ldd --version 2>&1 | head -n 2",
	]).stdout.toString();
	return readTarget(said);
}

/** This machine, which every place here is. */
const HERE = hereTarget();
const HERE_NAME = placeTargetName(HERE);
type FilesPlan = Extract<PackagePlan, { kind: "files" }>;
const RA_HERE = planPackage(RA, undefined, HERE) as FilesPlan;

function run(argv: readonly string[]): string {
	const [program = "", ...rest] = argv;
	return spawnSync(program, rest, {
		env: { ...process.env },
	}).stdout.toString();
}

describe("a package installed here and delivered", () => {
	it("follows mason-registry's latest release, keeps it, and works offline from it", async () => {
		const root = join(scratch, "registry");
		let clock = new Date("2026-12-03T00:00:00Z");
		const log: string[] = [];
		let offline = false;
		const github: PackageFetcher = (url, init) => {
			if (offline) return Promise.reject(new Error("no network"));
			if (url.startsWith("https://api.github.com/"))
				expect(init?.headers["accept"]).toBe("application/vnd.github+json");
			return fetcher(url);
		};
		const feed = (): RegistryFeed =>
			new RegistryFeed({
				root,
				fetcher: github,
				checkEveryMs: 60_000,
				now: () => clock,
				log: (line) => log.push(line),
			});
		publishRegistry("reg-a", REGISTRY);
		const first = feed();
		const before = fetched.length;
		expect((await first.current()).tag).toBe("reg-a");
		expect((await first.current()).get("rust-analyzer").name).toBe(
			"rust-analyzer",
		);
		expect(fetched.length - before).toBe(3);
		expect(await first.kept()).toEqual({
			tag: "reg-a",
			sha256: sha256(REGISTRY),
			checkedAt: clock.toISOString(),
		});
		// A new DevHub, offline: the kept release, asked about nothing.
		offline = true;
		expect((await feed().current()).tag).toBe("reg-a");
		// Stale and offline: the kept one still, the failed check said.
		clock = new Date(clock.getTime() + 120_000);
		const stale = feed();
		expect((await stale.current()).tag).toBe("reg-a");
		await expect(stale.check()).rejects.toThrow(/no network/u);
		await vi.waitFor(() =>
			expect(log.some((line) => line.includes("and keeps reg-a"))).toBe(true),
		);
		// The registry moves on: a check takes it, and the old zip goes.
		offline = false;
		const newer = registryZip([LUA, RA]);
		publishRegistry("reg-b", newer);
		expect(await first.check()).toEqual({ tag: "reg-b", was: "reg-a" });
		expect((await first.current()).tag).toBe("reg-b");
		expect(existsSync(join(root, "registry", "reg-a.json.zip"))).toBe(false);
		expect(log).toContain("mason-registry is now reg-b (it was reg-a)");
		// The same tag again: only asked, nothing downloaded.
		const asked = fetched.length;
		expect(await first.check()).toEqual({ tag: "reg-b" });
		expect(fetched.length - asked).toBe(1);
		// A release whose zip does not hash to its checksums is refused; reg-b stays.
		publishRegistry("reg-c", REGISTRY, "0".repeat(64));
		await expect(first.check()).rejects.toThrow(
			/hashes to .* and its release's checksums.txt states 0{64}: it is refused/u,
		);
		expect((await first.current()).tag).toBe("reg-b");
		expect((await first.kept())?.tag).toBe("reg-b");
		// A record that does not read is set aside and said, and GitHub asked.
		publishRegistry("reg-b", newer);
		const current = join(root, "registry", "current.json");
		writeFileSync(current, "{ half");
		expect((await feed().current()).tag).toBe("reg-b");
		expect(existsSync(`${current}.corrupt`)).toBe(true);
		expect(log.some((line) => line.includes(`${current}.corrupt`))).toBe(true);
		expect((await first.kept())?.tag).toBe("reg-b");
		// No copy and no network: said whole.
		offline = true;
		await expect(
			new RegistryFeed({
				root: join(scratch, "registry-none"),
				fetcher: github,
				now: () => clock,
				log: () => undefined,
			}).current(),
		).rejects.toThrow(
			/DevHub has no copy of mason-registry and could not fetch one: DevHub could not download https:\/\/api\.github\.com\/.*: no network/u,
		);
		publishRegistry("test-tag", REGISTRY);
		expect(() => MasonRegistry.fromZip(REGISTRY, "t").get("nope")).toThrow(
			/has no package named nope/u,
		);
	});

	it("keeps a server on its locked version when the registry moves, and records the registry used", async () => {
		const root = join(scratch, "moves");
		publishRegistry("test-tag", REGISTRY);
		const server = { ...SERVER, command: [], package: "rust-analyzer" };
		const wire = await onPlace(
			packages(root),
			"ra",
			server,
			new LocalRuntime(),
		);
		expect(wire.unavailable).toBeUndefined();
		const lock = (): { version: string; registry: string } =>
			(
				JSON.parse(readFileSync(join(root, "lock.json"), "utf8")) as {
					packages: { version: string; registry: string }[];
				}
			).packages[0] ?? { version: "", registry: "" };
		expect(lock()).toMatchObject({ registry: "test-tag" });
		const locked = lock().version;
		// The registry's newer recipe names another version; the lock's stays.
		const bumped: RegistryPackage = {
			...RA,
			source: {
				...RA.source,
				id: RA.source.id.replace(/@.*$/u, "@2099-01-01"),
			},
		};
		publishRegistry("test-tag-2", registryZip([bumped]));
		const later = packages(root);
		await later.feed.check();
		const again = await onPlace(later, "ra", server, new LocalRuntime());
		expect(again.command).toEqual(wire.command);
		expect(lock().version).toBe(locked);
		publishRegistry("test-tag", REGISTRY);
	});

	it("runs from this machine's cache when the place is this machine", async () => {
		const root = join(scratch, "local");
		const wire = await onPlace(
			packages(root),
			"lua",
			{
				...SERVER,
				command: ["lua-language-server", "--stdio"],
				package: "lua-language-server",
			},
			new LocalRuntime(),
		);
		expect(wire.unavailable).toBeUndefined();
		expect(wire.command).toEqual([
			join(
				root,
				`packages/lua-language-server/3.19.2/${HERE_NAME}/libexec/bin/lua-language-server`,
			),
			"--stdio",
		]);
		expect(run(wire.command)).toBe("fake-ls --stdio\n");
		// The bare file is DevHub's own; the server's arguments are not.
		expect(wire.delivered).toBe(1);
		const lock = JSON.parse(readFileSync(join(root, "lock.json"), "utf8")) as {
			packages: {
				version: string;
				targets: Record<string, { digest: string }[]>;
			}[];
		};
		expect(lock.packages[0]?.version).toBe("3.19.2");
		expect(lock.packages[0]?.targets[HERE_NAME]?.[0]?.digest).toMatch(
			/^[0-9a-f]{64}$/u,
		);
	});

	it("delivers to the fake SSH host by digest, once, and the server runs there", async () => {
		const root = join(scratch, "ssh");
		const ssh = new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: join(sockets, "c"),
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: { ...process.env, SHELL: "/bin/sh", HOME: remoteHome },
			tmux: NO_DELIVERY("tmux"),
		});
		const made = packages(root);
		const server = { ...SERVER, command: [], package: "rust-analyzer" };
		const before = fetched.length;
		const [a, b] = await Promise.all([
			onPlace(made, "ra", server, ssh),
			onPlace(made, "ra", server, ssh),
		]);
		expect(a.unavailable).toBeUndefined();
		expect(b).toEqual(a);
		const program = a.command[0] ?? "";
		expect(program).toMatch(
			new RegExp(
				`^${remoteHome}/${deliveredDirectory("language-servers")}/[0-9a-f]{64}/${RA_HERE.bins["rust-analyzer"] ?? ""}$`,
				"u",
			),
		);
		expect(run([program, "x"])).toBe("fake-ls x\n");
		// One download for both, the registry's three (its release, checksums, zip) included.
		expect(fetched.length - before).toBe(4);
		// A second DevHub start: nothing downloaded, the delivery already there.
		const again = await onPlace(packages(root), "ra", server, ssh);
		expect(again.command).toEqual(a.command);
		expect(fetched.length - before).toBe(4);
	});

	it("delivers into the fake container, under its own home", async () => {
		const state = join(scratch, "docker");
		await mkdir(state, { recursive: true });
		const docker = join(state, "docker");
		await writeFile(docker, fakeDockerScript(state), { mode: 0o755 });
		const id = "a".repeat(64);
		await fakeContainers(state, [{ id, name: "api" }]);
		const toolchain = await new ContainerToolchains({
			delivery: NO_DELIVERY,
			docker,
		}).toolchainFor({
			machine: new LocalRuntime(),
			folder: "/src/api",
			attachment: containerAttachment({ ref: { by: "name", name: "api" } }),
		});
		const wire = await onPlace(
			packages(join(scratch, "container")),
			"lua",
			{
				...SERVER,
				command: ["lua-language-server"],
				package: "lua-language-server",
			},
			toolchain as unknown as PackagePlace,
		);
		expect(wire.unavailable).toBeUndefined();
		const program = wire.command[0] ?? "";
		expect(
			program.startsWith(
				join(state, "home", deliveredDirectory("language-servers")),
			),
		).toBe(true);
		expect(program.endsWith("/libexec/bin/lua-language-server")).toBe(true);
		expect(existsSync(program)).toBe(true);
	});

	it("installs an npm package for the place with npm's platform flags, its bin run by the place's Node", async () => {
		const root = join(scratch, "npm");
		const wire = await onPlace(
			packages(root),
			"ts",
			{
				...SERVER,
				command: ["typescript-language-server", "--stdio"],
				package: "typescript-language-server",
			},
			new LocalRuntime(),
		);
		expect(wire.unavailable).toBeUndefined();
		const directory = join(
			root,
			`packages/typescript-language-server/6.1.0/${HERE_NAME}`,
		);
		const args = JSON.parse(
			readFileSync(join(directory, "npm-args.json"), "utf8"),
		) as string[];
		expect(args).toEqual(
			expect.arrayContaining([
				"--ignore-scripts",
				...npmPlatform(HERE),
				"typescript-language-server@6.1.0",
				"typescript@6.0.3",
			]),
		);
		expect(wire.command.slice(1)).toEqual([
			join(directory, "node_modules/typescript-language-server/lib/cli.mjs"),
			"--stdio",
		]);
		// The place's Node and the bin are DevHub's own; `--stdio` is not.
		expect(wire.delivered).toBe(2);
		expect(
			readlinkSync(
				join(directory, "node_modules/.bin/typescript-language-server"),
			),
		).toBe("../typescript-language-server/lib/cli.mjs");
		const lock = await readFile(join(root, "lock.json"), "utf8");
		expect(lock).toContain("sha512-abc");
	});

	it("installs an npm package without its install script, said; refuses one built natively", async () => {
		const server = {
			...SERVER,
			command: ["typescript-language-server"],
			package: "typescript-language-server",
		};
		process.env["FAKE_NPM_SCRIPT"] = "1";
		try {
			const log: string[] = [];
			const wire = await onPlace(
				packages(join(scratch, "npm-script"), log),
				"ts",
				server,
				new LocalRuntime(),
			);
			expect(wire.unavailable).toBeUndefined();
			expect(log).toContainEqual(
				expect.stringMatching(
					/npm did not run typescript-language-server's postinstall \(node build\.js\)/u,
				),
			);
		} finally {
			delete process.env["FAKE_NPM_SCRIPT"];
		}
		process.env["FAKE_NPM_NATIVE"] = "1";
		try {
			const wire = await onPlace(
				packages(join(scratch, "npm-native")),
				"ts",
				server,
				new LocalRuntime(),
			);
			expect(wire.unavailable).toMatch(
				/typescript-language-server はインストールするときにそのマシン用にビルドするパッケージ（binding\.gyp）で、DevHub はビルドしません。/u,
			);
		} finally {
			delete process.env["FAKE_NPM_NATIVE"];
		}
	});

	it("tries a failing package once for every Workspace, and again when one opens or, a minute on, its file does", async () => {
		const log: string[] = [];
		let asked = 0;
		let clock = 0;
		let net: "down" | "refusing" | "up" = "down";
		const down = new LanguageServerPackages({
			root: join(scratch, "one-attempt"),
			fetcher: async (url) => {
				asked += 1;
				await new Promise((resolve) => setTimeout(resolve, 5));
				if (net === "down") throw new Error("net::ERR_INTERNET_DISCONNECTED");
				return net === "up" ? fetcher(url) : new Response("", { status: 503 });
			},
			npm: () => Promise.reject(new Error("no npm")),
			now: () => new Date(clock),
			log: (line) => log.push(line),
		});
		let changes = 0;
		down.onDidChange(() => (changes += 1));
		const local = new LocalRuntime();
		const wanted = { ...SERVER, command: [], package: "rust-analyzer" };
		const ask = () => onPlace(down, "ra", wanted, local);
		const failures = () =>
			log.filter((line) => line.startsWith("言語サーバーのパッケージ")).length;
		const [first, second] = await Promise.all([ask(), ask()]);
		expect(first.unavailable).toMatch(/rust-analyzer を用意できませんでした/u);
		expect(second).toEqual(first);
		// A host answered again, long after too: the failure stands.
		clock += 3_600_000;
		const once = asked;
		expect(await ask()).toEqual(first);
		expect(asked).toBe(once);
		expect(failures()).toBe(1);

		// A Workspace opened: tried anew, once for all.
		down.tryAgain();
		await Promise.all([ask(), ask()]);
		expect(failures()).toBe(2);
		// Failed as before: nobody needs telling.
		expect(changes).toBe(0);

		// A file of its language opened: within the minute nothing is tried,
		// nor for another server's.
		clock += 59_000;
		down.lookAgain(local, ["ra"]);
		clock += 1_000;
		down.lookAgain(local, ["go"]);
		const still = asked;
		expect(await ask()).toEqual(first);
		expect(asked).toBe(still);
		// A minute on, one attempt, however many files; another cause is told.
		net = "refusing";
		down.lookAgain(local, ["ra"]);
		down.lookAgain(local, ["ra"]);
		await expect.poll(failures).toBe(3);
		expect(changes).toBe(1);

		// Had: everybody given the failure is to ask again.
		clock += 60_000;
		net = "up";
		down.lookAgain(local, ["ra"]);
		await expect.poll(() => changes).toBe(2);
		expect((await ask()).unavailable).toBeUndefined();
	});

	it("says, as the server's own failure, what it could not install, and a changed artifact", async () => {
		const log: string[] = [];
		const local = new LocalRuntime();
		const cargo = await onPlace(
			packages(join(scratch, "refused"), log),
			"toml",
			{ ...SERVER, command: [], package: "taplo" },
			local,
		);
		expect(cargo.unavailable).toMatch(
			/^言語サーバーのパッケージ taplo を用意できませんでした: taplo 0\.10\.0 は cargo でソースからビルドするパッケージで、DevHub はビルドしません。自分でインストールした言語サーバーなら、/u,
		);
		// The log keeps what the person is spared.
		expect(
			log.filter((line) => line.startsWith("言語サーバーのパッケージ")),
		).toEqual([
			expect.stringMatching(
				/taplo 0\.10\.0 \(pkg:cargo\/taplo-cli\) for [a-z0-9_]+: a cargo package is built from source/u,
			),
		]);
		const wrongBin = await onPlace(
			packages(join(scratch, "local")),
			"lua",
			{ ...SERVER, command: ["lua"], package: "lua-language-server" },
			local,
		);
		expect(wrongBin.unavailable).toMatch(
			/に lua という実行ファイルはありません。あるのは lua-language-server です/u,
		);
		// The same version's asset changed upstream: refused by the lock.
		const root = join(scratch, "moved");
		await onPlace(
			packages(root),
			"ra",
			{ ...SERVER, command: [], package: "rust-analyzer" },
			local,
		);
		await rm(join(root, "packages"), { recursive: true, force: true });
		const url = RA_HERE.downloads[0]?.url ?? "";
		const original = assets.get(url);
		assets.set(
			url,
			gzip(new TextEncoder().encode("#!/bin/sh\necho changed\n")),
		);
		try {
			const moved = await onPlace(
				packages(root),
				"ra",
				{ ...SERVER, command: [], package: "rust-analyzer" },
				local,
			);
			expect(moved.unavailable).toMatch(
				/rust-analyzer 2026-11-30 \([a-z0-9_]+\): .* の中身が、前にインストールしたときから変わっているため、インストールしませんでした/u,
			);
		} finally {
			if (original !== undefined) assets.set(url, original);
		}
	});
});

describe("a download", () => {
	it("cut short is one that did not come, not DevHub's fault", async () => {
		const url = "https://example.com/a.tar.gz";
		const cut = new Response(
			new ReadableStream({
				start: (controller) => {
					controller.error(new Error("terminated"));
				},
			}),
		);
		const failed = await download(() => Promise.resolve(cut), url).then(
			() => undefined,
			(failure: unknown) => reasonOf(failure),
		);
		expect(failed?.message).toMatch(/could not download .*: terminated/u);
		expect(failed?.shown).toMatch(/ネットワークのつながりを確かめて/u);
	});
});

function NO_DELIVERY(tool: HostTool): ToolDelivery {
	return {
		tool,
		version: "0",
		directory: `.devhub-server/${tool}`,
		tarball: () => Promise.reject(new Error(`no ${tool} is delivered here`)),
	};
}

// --- a pypi package, on DevHub's Python --------------------------------------

/**
 * A fake pip (`python3 -I -m pip …` in the fake Python): notes its argv, and
 * lays out what pip would from the fake index (`<index>/<name>.json`: the
 * files, the `console_scripts`, the wheel's digest, the platforms it has
 * wheels for), with `--report`.
 */
const FAKE_PIP = `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const valued = new Set(["--index-url", "--cache-dir", "--target", "--report", "--platform", "--python-version", "--implementation", "--abi"]);
const specs = [];
const flags = {};
for (let i = 1; i < args.length; i++) {
  if (valued.has(args[i])) { (flags[args[i]] ??= []).push(args[i + 1]); i++; }
  else if (!args[i].startsWith("-")) specs.push(args[i]);
}
const target = flags["--target"][0];
fs.mkdirSync(target, { recursive: true });
fs.writeFileSync(path.join(target, "..", "pip-args.json"), JSON.stringify(args));
const index = new URL(flags["--index-url"][0]).pathname;
const install = [];
for (const spec of specs) {
  const name = /^[A-Za-z0-9_.-]+/.exec(spec)[0];
  const file = path.join(index, name + ".json");
  const known = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined;
  const platforms = flags["--platform"] ?? [];
  if (known === undefined || (known.platforms !== undefined && platforms.length > 0 && !platforms.some((one) => known.platforms.includes(one)))) {
    process.stderr.write("ERROR: Could not find a version that satisfies the requirement " + spec + "\\nERROR: No matching distribution found for " + spec + "\\n");
    process.exit(1);
  }
  for (const [rel, text] of Object.entries(known.files)) {
    fs.mkdirSync(path.dirname(path.join(target, rel)), { recursive: true });
    fs.writeFileSync(path.join(target, rel), text);
  }
  const info = path.join(target, name.replaceAll("-", "_") + "-" + known.version + ".dist-info");
  fs.mkdirSync(info, { recursive: true });
  if (known.entry_points) fs.writeFileSync(path.join(info, "entry_points.txt"), known.entry_points);
  install.push({ metadata: { name, version: known.version }, download_info: { url: "https://files.test/" + name + "-" + known.version + "-py3-none-any.whl", archive_info: { hashes: { sha256: known.sha256 } } } });
}
fs.writeFileSync(flags["--report"][0], JSON.stringify({ version: "1", install }));
`;

/** This machine's python3, which the fake Python runs everything but pip on; "" with none. */
const SYSTEM_PYTHON = spawnSync("/bin/sh", ["-c", "command -v python3"])
	.stdout.toString()
	.trim();

describe("a pypi package on DevHub's Python", () => {
	let python: { url: string; sha256: string };
	let index: string;
	const OTHER: PlaceTarget = {
		os: "linux",
		arch: HERE.arch === "arm64" ? "x64" : "arm64",
		libc: "musl",
		libcVersion: [1, 2, 5],
	};

	beforeAll(async () => {
		const tools = join(scratch, "pip-tools");
		await mkdir(tools, { recursive: true });
		await writeFile(join(tools, "fake-pip.cjs"), FAKE_PIP);
		const tree = join(scratch, "python-tree");
		await mkdir(join(tree, "python", "bin"), { recursive: true });
		await writeFile(
			join(tree, "python", "bin", "python3"),
			[
				"#!/bin/sh",
				'if [ "$1" = -I ] && [ "$2" = -m ] && [ "$3" = pip ]; then',
				"  shift 3",
				`  ELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${join(tools, "fake-pip.cjs")}" "$@"`,
				"fi",
				`exec "${SYSTEM_PYTHON || "/nonexistent/python3"}" "$@"`,
				"",
			].join("\n"),
			{ mode: 0o755 },
		);
		const tgz = gzip(treeTar(tree));
		python = { url: "https://python.test/cpython.tar.gz", sha256: sha256(tgz) };
		assets.set(python.url, tgz);
		index = join(scratch, "pypi-index");
		await mkdir(index, { recursive: true });
		await writeFile(
			join(index, "fake-pyls.json"),
			JSON.stringify({
				version: "1.2.0",
				sha256: "a".repeat(64),
				platforms: [
					"manylinux_2_17_x86_64",
					"manylinux_2_17_aarch64",
					`musllinux_1_2_${OTHER.arch === "x64" ? "x86_64" : "aarch64"}`,
				],
				files: {
					"fakepyls/__init__.py":
						"import sys\ndef main():\n    print('fake-pyls ' + ' '.join(sys.argv[1:]) + ' as ' + sys.argv[0])\n",
					"fakepyls/__main__.py": "from fakepyls import main\nmain()\n",
					"bin/fake-pyls": "#!/this/machine/python3\nimport fakepyls\n",
					"bin/fake-native": "\u007fELF a program\n",
				},
				entry_points: "[console_scripts]\nfake-pyls = fakepyls:main\n",
			}),
		);
		await writeFile(
			join(index, "fake-helper.json"),
			JSON.stringify({
				version: "0.1",
				sha256: "b".repeat(64),
				files: { "fakehelper.py": "" },
			}),
		);
	});

	function pyPackages(
		root: string,
		log: string[] = [],
	): LanguageServerPackages {
		return new LanguageServerPackages({
			root,
			fetcher,
			python: {
				version: "3.13.18",
				builds: { [HERE_NAME]: python, [placeTargetName(OTHER)]: python },
			},
			pypiIndex: `file://${index}`,
			npm: () => Promise.reject(new Error("no npm here")),
			now: () => new Date("2026-12-03T00:00:00Z"),
			log: (line) => log.push(line),
		});
	}

	const PY_SERVER = {
		...SERVER,
		command: ["fake-pyls", "--stdio"],
		package: "fake-pyls",
	} as const;

	it("plans pip's requirements, the extra and the extra packages", () => {
		const plan = planPackage(PYPI, undefined, GNU);
		expect(plan).toMatchObject({
			kind: "pypi",
			version: "1.2.0",
			source: "pkg:pypi/fake-pyls@1.2.0",
			specs: ["fake-pyls[all]==1.2.0", "fake-helper"],
		});
		expect(
			parsePurl("pkg:pypi/darker@3.0.0?extra=black,isort").qualifiers,
		).toEqual({ extra: "black,isort" });
	});

	it("names the place's wheels to pip, or none for this machine's own", () => {
		expect(pipPlatform(GNU, GNU, "3.13.18")).toEqual([]);
		const musl = pipPlatform(
			{ ...MUSL, arch: "arm64", libcVersion: [1, 2, 4] },
			{ ...GNU, libcVersion: [2, 35] },
			"3.13.18",
		);
		expect(musl.filter((_, i) => musl[i - 1] === "--platform")).toEqual([
			"musllinux_1_2_aarch64",
			"musllinux_1_1_aarch64",
		]);
		expect(musl).toEqual(
			expect.arrayContaining(["--python-version", "3.13", "--abi", "cp313"]),
		);
		const older = pipPlatform(
			{ ...GNU, libcVersion: [2, 28] },
			{ ...GNU, libcVersion: [2, 35] },
			"3.13.18",
		);
		expect(older).toEqual(
			expect.arrayContaining([
				"manylinux_2_28_x86_64",
				"manylinux_2_17_x86_64",
				"manylinux2014_x86_64",
			]),
		);
		expect(older).not.toContain("manylinux_2_29_x86_64");
		expect(
			pipPlatform(ARM_MAC, { ...GNU, libcVersion: [2, 35] }, "3.13.18"),
		).toEqual(expect.arrayContaining(["macosx_11_0_arm64"]));
	});

	it("installs wheels here with DevHub's Python, writes launchers, and runs the server on that Python", async () => {
		const root = join(scratch, "pypi-local");
		const log: string[] = [];
		const wire = await onPlace(
			pyPackages(root, log),
			"py",
			PY_SERVER,
			new LocalRuntime(),
		);
		expect(wire.unavailable).toBeUndefined();
		const directory = join(root, `packages/fake-pyls/1.2.0/${HERE_NAME}`);
		expect(wire.command).toEqual([
			join(root, "python", python.sha256, "python/bin/python3"),
			"-I",
			join(directory, "devhub-bin/fake-pyls.py"),
			"--stdio",
		]);
		// DevHub's Python, `-I` and the launcher are DevHub's own.
		expect(wire.delivered).toBe(3);
		const args = JSON.parse(
			readFileSync(join(directory, "pip-args.json"), "utf8"),
		) as string[];
		expect(args).toEqual(
			expect.arrayContaining([
				"install",
				"--isolated",
				"--only-binary=:all:",
				"--index-url",
				`file://${index}`,
				"--target",
				expect.stringMatching(/\.tmp\/site$/u),
				"fake-pyls[all]==1.2.0",
				"fake-helper",
			]),
		);
		expect(args).not.toContain("--platform");
		const manifest = JSON.parse(
			readFileSync(join(directory, "devhub-package.json"), "utf8"),
		) as { bins: Record<string, { path: string; python?: boolean }> };
		expect(manifest.bins).toEqual({
			"fake-pyls": {
				path: "devhub-bin/fake-pyls.py",
				node: false,
				python: true,
			},
			"fake-pyls-module": {
				path: "devhub-bin/fake-pyls-module.py",
				node: false,
				python: true,
			},
			"fake-native": { path: "site/bin/fake-native", node: false },
		});
		const lock = JSON.parse(readFileSync(join(root, "lock.json"), "utf8")) as {
			packages: {
				targets: Record<string, { url: string; digest: string }[]>;
			}[];
		};
		expect(lock.packages[0]?.targets[HERE_NAME]).toEqual([
			{
				url: "https://files.test/fake-helper-0.1-py3-none-any.whl",
				digest: "b".repeat(64),
			},
			{
				url: "https://files.test/fake-pyls-1.2.0-py3-none-any.whl",
				digest: "a".repeat(64),
			},
		]);
		expect(log).toContain(`DevHub's Python 3.13.18 for ${HERE_NAME} is kept`);
		if (SYSTEM_PYTHON !== "") {
			expect(run(wire.command)).toBe("fake-pyls --stdio as fake-pyls\n");
			const module = [
				wire.command[0] ?? "",
				"-I",
				join(directory, "devhub-bin/fake-pyls-module.py"),
				"x",
			];
			expect(run(module)).toMatch(/^fake-pyls x as /u);
		}
	});

	it("delivers DevHub's Python and the package to the fake SSH host by digest", async () => {
		const root = join(scratch, "pypi-ssh");
		const ssh = new SshRuntime({
			host: "py-box.example.com",
			controlDirectory: join(sockets, "p"),
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: { ...process.env, SHELL: "/bin/sh", HOME: remoteHome },
			tmux: NO_DELIVERY("tmux"),
		});
		const wire = await onPlace(pyPackages(root), "py", PY_SERVER, ssh);
		expect(wire.unavailable).toBeUndefined();
		expect(wire.command[0]).toBe(
			`${remoteHome}/.devhub-server/python/${python.sha256}/python/bin/python3`,
		);
		expect(wire.command[2]).toMatch(
			new RegExp(
				`^${remoteHome}/${deliveredDirectory("language-servers")}/[0-9a-f]{64}/devhub-bin/fake-pyls\\.py$`,
				"u",
			),
		);
		expect(existsSync(wire.command[0] ?? "")).toBe(true);
		if (SYSTEM_PYTHON !== "")
			expect(run(wire.command)).toBe("fake-pyls --stdio as fake-pyls\n");
	});

	it("delivers DevHub's Python into the fake container, under its own home", async () => {
		const state = join(scratch, "py-docker");
		await mkdir(state, { recursive: true });
		const docker = join(state, "docker");
		await writeFile(docker, fakeDockerScript(state), { mode: 0o755 });
		await fakeContainers(state, [{ id: "b".repeat(64), name: "py" }]);
		const toolchain = await new ContainerToolchains({
			delivery: NO_DELIVERY,
			docker,
		}).toolchainFor({
			machine: new LocalRuntime(),
			folder: "/src/py",
			attachment: containerAttachment({ ref: { by: "name", name: "py" } }),
		});
		const wire = await onPlace(
			pyPackages(join(scratch, "pypi-container")),
			"py",
			PY_SERVER,
			toolchain as unknown as PackagePlace,
		);
		expect(wire.unavailable).toBeUndefined();
		expect(wire.command[0]).toBe(
			join(
				state,
				"home",
				".devhub-server/python",
				python.sha256,
				"python/bin/python3",
			),
		);
		expect(existsSync(wire.command[0] ?? "")).toBe(true);
		expect(
			(wire.command[2] ?? "").startsWith(
				join(state, "home", deliveredDirectory("language-servers")),
			),
		).toBe(true);
	});

	it("asks pip for another target's wheels, and refuses a package with none, saying why", async () => {
		const root = join(scratch, "pypi-other");
		const made = pyPackages(root);
		const installed = await made.install(
			planPackage(PYPI, undefined, OTHER),
			OTHER,
			"test-tag",
		);
		const args = JSON.parse(
			readFileSync(join(installed.directory, "pip-args.json"), "utf8"),
		) as string[];
		const arch = OTHER.arch === "x64" ? "x86_64" : "aarch64";
		expect(args).toEqual(
			expect.arrayContaining([
				"--platform",
				`musllinux_1_2_${arch}`,
				"--implementation",
				"cp",
				"--abi",
				"cp313",
			]),
		);
		await writeFile(
			join(index, "fake-pyls.json"),
			JSON.stringify({
				version: "1.2.0",
				sha256: "a".repeat(64),
				platforms: ["manylinux_2_17_x86_64"],
				files: {},
			}),
		);
		const other: PlaceTarget = { ...OTHER, libcVersion: [1, 2, 4] };
		await expect(
			pyPackages(join(scratch, "pypi-none")).install(
				planPackage(PYPI, undefined, other),
				other,
				"test-tag",
			),
		).rejects.toThrow(
			new RegExp(
				`pip found no wheel for ${placeTargetName(OTHER)} \\(No matching distribution found for fake-pyls\\[all\\]==1\\.2\\.0\\)\\. DevHub installs wheels only: a source build would run the package's own build here, for this machine and not the place`,
				"u",
			),
		);
		await expect(
			pyPackages(join(scratch, "pypi-nopython")).install(
				planPackage(PYPI, undefined, ARM_MAC_X64),
				ARM_MAC_X64,
				"test-tag",
			),
		).rejects.toThrow(/DevHub carries no Python for darwin_x64/u);
	});
});

const ARM_MAC_X64: PlaceTarget = { os: "darwin", arch: "x64", libc: undefined };

// --- a golang package, built on the place with its own go --------------------

/**
 * A fake `go`: `install <spec>` writes a script named for the module's
 * last element into GOBIN (`# spec:` inside it) and notes its argv, its
 * working directory and Go's variables; `version -m` states the module
 * from that line, with a dependency; `FAKE_GO_FAIL` makes a build fail
 * with a line naming a link.
 */
const FAKE_GO = `#!/bin/sh
case "$1" in
version)
  if [ "$2" = "-m" ]; then
    if [ -n "$FAKE_GO_VERSIONM_FAIL" ]; then echo "go: $3: not a Go binary" >&2; exit 1; fi
    spec=$(sed -n 's/^# spec: //p' "$3")
    if [ -n "$FAKE_GO_NOMOD" ]; then printf '%s: go1.99.0\\n\\tpath\\t%s\\n' "$3" "\${spec%@*}"; exit 0; fi
    printf '%s: go1.99.0\\n\\tpath\\t%s\\n\\tmod\\t%s\\t%s\\th1:%s=\\n\\tdep\\texample.test/dep\\tv1.0.0\\th1:dep=\\n\\tdep\\texample.test/devel\\t(devel)\\t\\n' "$3" "\${spec%@*}" "\${spec%@*}" "\${spec##*@}" "$(echo "$spec" | cksum | cut -d' ' -f1)"
  else
    echo "go version go1.98.0 fake/amd64"
  fi ;;
env)
  [ "$2" = GOCACHEPROG ] && echo "$FAKE_GO_CACHEPROG" ;;
install)
  for a; do spec=$a; done
  { echo "args=$*"; echo "pwd=$(pwd)"; for v in GOBIN GOPATH GOMODCACHE GOCACHE GOTOOLCHAIN GOFLAGS GOWORK GOCACHEPROG; do eval "echo $v=\\$$v"; done; } >> "$GOBIN/go-calls.txt"
  if [ -n "$FAKE_GO_FAIL" ]; then
    i=0; while [ $i -lt 30 ]; do echo "go: downloading example.test/m$i v1.0.0" >&2; i=$((i+1)); done
    echo "go: $spec: reading https://proxy.golang.org/golang.org/x/tools/@v/list: 404 Not Found" >&2
    exit 1
  fi
  mod=\${spec%@*}; name=\${mod##*/}
  { echo '#!/bin/sh'; echo "# spec: $spec"; echo "echo \\"$name \\$*\\""; } > "$GOBIN/$name"
  chmod +x "$GOBIN/$name" ;;
*) echo "fake go: $*" >&2; exit 2 ;;
esac
`;

describe("a golang package, built with the place's go", () => {
	let goBin: string;
	let noGo: string;

	beforeAll(async () => {
		goBin = join(scratch, "fake-go-bin");
		noGo = join(scratch, "no-go-bin");
		await mkdir(goBin, { recursive: true });
		await mkdir(noGo, { recursive: true });
		await writeFile(join(goBin, "go"), FAKE_GO, { mode: 0o755 });
		await chmod(join(goBin, "go"), 0o755);
	});

	/** This machine, its PATH `path` and `extra` in its environment. */
	function goPlace(
		path: string,
		extra: Record<string, string> = {},
	): PackagePlace {
		const local = new LocalRuntime();
		return {
			id: local.id,
			names: local.names,
			home: () => local.home(),
			exec: (request) =>
				// `FAKE_PROBE_FAILS`: the question whether it is installed fails.
				extra["FAKE_PROBE_FAILS"] !== undefined &&
				request.argv.some((word) => word.endsWith("devhub-package.json"))
					? Promise.resolve({
							code: 2,
							signal: null,
							stdout: Buffer.from(""),
							stderr: Buffer.from("cat: Input/output error\n"),
						})
					: local.exec(request),
			nodeProgram: () => local.nodeProgram(),
			environment: async () => ({
				...(await local.environment()),
				PATH: path,
				...extra,
			}),
			resolveProgram: (configured, searchPath) =>
				local.resolveProgram(configured, searchPath),
		};
	}

	const withGo = (): string => `${goBin}:/usr/bin:/bin`;

	it("plans mason's go install: the module, its subpath, extra packages @latest, the bins", () => {
		expect(
			parsePurl("pkg:golang/honnef.co/go/tools@v0.8.2#cmd/staticcheck"),
		).toMatchObject({
			type: "golang",
			namespace: "honnef.co/go",
			name: "tools",
			version: "v0.8.2",
			subpath: "cmd/staticcheck",
		});
		expect(parsePurl("pkg:golang/x/y@v1").subpath).toBeUndefined();
		expect(planPackage(GOPLS, undefined, GNU)).toEqual({
			kind: "golang",
			package: "gopls",
			version: "v0.24.0",
			source: "pkg:golang/golang.org/x/tools/gopls@v0.24.0",
			target: "linux_x64_gnu",
			specs: ["golang.org/x/tools/gopls@v0.24.0"],
			bins: { gopls: "golang:gopls" },
		});
		const plan = planPackage(STATICCHECK, "v0.9.0", ARM_MAC);
		expect(plan).toMatchObject({
			kind: "golang",
			version: "v0.9.0",
			target: "darwin_arm64",
			specs: [
				"honnef.co/go/tools/cmd/staticcheck@v0.9.0",
				"example.test/helper/cmd/helper@latest",
			],
		});
		expect(golangBins(plan as GolangPlan)).toEqual({
			staticcheck: { path: "staticcheck", node: false },
		});
		expect(golangBin("gopls", "windows_x64")).toBe("gopls.exe");
		expect(() =>
			golangBins({
				...(plan as GolangPlan),
				bins: { x: "npm:x" },
			}),
		).toThrow(/staticcheck の実行ファイル x は npm のプログラム \(npm:x\)/u);
		expect(() =>
			golangBins({ ...(plan as GolangPlan), bins: { x: "exec:../x" } }),
		).toThrow(/パッケージの外にあります/u);
		expect(
			goModules(
				"/x/gopls: go1.25\n\tpath\tgolang.org/x/tools/gopls\n\tmod\tgolang.org/x/tools/gopls\tv0.24.0\th1:abc=\n\tdep\tgolang.org/x/mod\tv0.30.0\th1:def=\n\t=>\t./local\t(devel)\t\n\tbuild\t-compiler=gc\n",
			),
		).toEqual([
			{ url: "golang:golang.org/x/mod@v0.30.0", digest: "h1:def=" },
			{ url: "golang:golang.org/x/tools/gopls@v0.24.0", digest: "h1:abc=" },
		]);
	});

	it("builds here with the place's go into the package's directory, Go's state DevHub's, and runs it", async () => {
		const root = join(scratch, "golang");
		const log: string[] = [];
		const place = goPlace(withGo(), {
			GOFLAGS: "-trimpath",
			GOTOOLCHAIN: "go1.99.0+auto",
		});
		const made = packages(root, log);
		const server = {
			...SERVER,
			command: ["gopls", "serve"],
			package: "gopls",
		};
		const [wire, twice] = await Promise.all([
			onPlace(made, "go", server, place),
			onPlace(made, "go", server, place),
		]);
		expect(wire.unavailable).toBeUndefined();
		expect(twice).toEqual(wire);
		const directory = join(root, `packages/gopls/v0.24.0/${HERE_NAME}`);
		expect(wire.command).toEqual([join(directory, "gopls"), "serve"]);
		// The built file is DevHub's own, as any package's; `serve` is not.
		expect(wire.delivered).toBe(1);
		expect(run(wire.command)).toBe("gopls serve\n");
		// One build for both callers; never in a work tree; Go's state in DevHub's area.
		const calls = readFileSync(join(directory, "go-calls.txt"), "utf8");
		expect(calls.match(/^args=/gmu)).toHaveLength(1);
		expect(calls).toContain(
			"args=install -modcacherw golang.org/x/tools/gopls@v0.24.0\n",
		);
		expect(calls).toMatch(
			new RegExp(
				`^pwd=${root}/packages/gopls/v0\\.24\\.0/${HERE_NAME}\\.[0-9a-f]{8}\\.building$`,
				"mu",
			),
		);
		expect(calls).toContain(`GOPATH=${join(root, "go", "path")}\n`);
		expect(calls).toContain(
			`GOMODCACHE=${join(root, "go", "path", "pkg", "mod")}\n`,
		);
		expect(calls).toContain(`GOCACHE=${join(root, "go", "cache")}\n`);
		// The person's toolchain choice is theirs.
		expect(calls).toContain("GOTOOLCHAIN=go1.99.0+auto\n");
		// The person's GOFLAGS as they are: `-modcacherw` is an argument.
		expect(calls).toContain("GOFLAGS=-trimpath\n");
		expect(calls).toContain("GOWORK=off\n");
		expect(log).toContainEqual(
			expect.stringMatching(
				/^built gopls v0\.24\.0 \(.*\) from pkg:golang\/golang\.org\/x\/tools\/gopls@v0\.24\.0 with go1\.99\.0 /u,
			),
		);
		const lock = (): {
			package: string;
			version: string;
			source: string;
			targets: Record<string, { url: string; digest: string }[]>;
		} =>
			(
				JSON.parse(readFileSync(join(root, "lock.json"), "utf8")) as {
					packages: {
						package: string;
						version: string;
						source: string;
						targets: Record<string, { url: string; digest: string }[]>;
					}[];
				}
			).packages[0] ?? { package: "", version: "", source: "", targets: {} };
		expect(lock()).toMatchObject({
			package: "gopls",
			version: "v0.24.0",
			source: "pkg:golang/golang.org/x/tools/gopls",
		});
		expect(lock().targets[HERE_NAME]?.map((one) => one.url)).toEqual([
			"golang:example.test/dep@v1.0.0",
			"golang:golang.org/x/tools/gopls@v0.24.0",
		]);
		// A second DevHub: the install is there, nothing built.
		const again = await onPlace(packages(root), "go", server, place);
		expect(again.command).toEqual(wire.command);
		expect(
			readFileSync(join(directory, "go-calls.txt"), "utf8").match(/^args=/gmu),
		).toHaveLength(1);
		// Another version: built anew, and the lock follows it.
		const newer = await onPlace(
			packages(root),
			"go",
			{ ...server, version: "v0.25.0" },
			place,
		);
		expect(newer.command[0]).toBe(
			join(root, `packages/gopls/v0.25.0/${HERE_NAME}/gopls`),
		);
		expect(lock().version).toBe("v0.25.0");
		expect(lock().targets[HERE_NAME]?.map((one) => one.url)).toContain(
			"golang:golang.org/x/tools/gopls@v0.25.0",
		);
		// With no `version`, the server stays on the locked one.
		const locked = await onPlace(packages(root), "go", server, place);
		expect(locked.command[0]).toBe(newer.command[0]);
	});

	it("builds a module's subpath and its extra packages", async () => {
		const root = join(scratch, "golang-sub");
		const wire = await onPlace(
			packages(root),
			"sc",
			{ ...SERVER, command: [], package: "staticcheck" },
			goPlace(withGo()),
		);
		expect(wire.unavailable).toBeUndefined();
		const directory = join(root, `packages/staticcheck/v0.8.2/${HERE_NAME}`);
		expect(wire.command).toEqual([join(directory, "staticcheck")]);
		const calls = readFileSync(join(directory, "go-calls.txt"), "utf8");
		expect(calls).toContain(
			"args=install -modcacherw honnef.co/go/tools/cmd/staticcheck@v0.8.2\n",
		);
		expect(calls).toContain(
			"args=install -modcacherw example.test/helper/cmd/helper@latest\n",
		);
		expect(existsSync(join(directory, "helper"))).toBe(true);
	});

	it("refuses a build that made no file for a bin", async () => {
		const plan = planPackage(GOPLS, undefined, HERE) as GolangPlan;
		await expect(
			packages(join(scratch, "golang-nobin")).build(
				{ ...plan, bins: { other: "golang:other" } },
				goPlace(withGo()),
				"t",
			),
		).rejects.toThrow(
			/^gopls v0\.24\.0 \([a-z0-9_]+\): the build made no other \(the bin other\)/u,
		);
		expect(
			existsSync(join(scratch, "golang-nobin", "packages/gopls/v0.24.0")) &&
				(await import("node:fs")).readdirSync(
					join(scratch, "golang-nobin", "packages/gopls/v0.24.0"),
				).length > 0,
		).toBe(false);
	});

	it("refuses a build with a cache program, or one go version -m cannot lock", async () => {
		const cases: [Record<string, string>, RegExp, RegExp][] = [
			[
				{ FAKE_GO_CACHEPROG: "/opt/cacheprog" },
				/GOCACHEPROG が設定されているため、ビルドしませんでした。/u,
				/go's GOCACHEPROG is set \(\/opt\/cacheprog\), which would put the build's cache outside DevHub's area/u,
			],
			[
				{ FAKE_GO_VERSIONM_FAIL: "1" },
				/ビルドに失敗しました（go: .*go version -m gopls failed \(the bin gopls\)/u,
				/go version -m gopls failed \(the bin gopls\)/u,
			],
			[
				{ FAKE_GO_NOMOD: "1" },
				new RegExp(APP_ERROR_SUMMARY.unexpected_failure, "u"),
				/go version -m states no module with its h1: sum for the bin gopls, so it cannot be locked/u,
			],
		];
		for (const [extra, said, logged] of cases) {
			const root = join(
				scratch,
				`golang-unlocked-${Object.keys(extra)[0] ?? ""}`,
			);
			const log: string[] = [];
			const wire = await onPlace(
				packages(root, log),
				"go",
				{ ...SERVER, command: [], package: "gopls" },
				goPlace(withGo(), extra),
			);
			expect(wire.unavailable).toMatch(said);
			expect(log.join("\n")).toMatch(logged);
			const parent = join(root, "packages/gopls/v0.24.0");
			expect(
				existsSync(parent) ? (await import("node:fs")).readdirSync(parent) : [],
			).toEqual([]);
			expect(existsSync(join(root, "lock.json"))).toBe(false);
		}
	});

	it("says a failed question whether it is installed, and keeps the install", async () => {
		const root = join(scratch, "golang-probe");
		const server = { ...SERVER, command: [], package: "gopls" };
		const wire = await onPlace(packages(root), "go", server, goPlace(withGo()));
		expect(wire.unavailable).toBeUndefined();
		const failed = await onPlace(
			packages(root),
			"go",
			server,
			goPlace(withGo(), { FAKE_PROBE_FAILS: "1" }),
		);
		expect(failed.unavailable).toMatch(
			/DevHub は .*\/packages\/gopls\/v0\.24\.0\/[a-z0-9_]+ がインストール済みか確かめられませんでした。$/u,
		);
		// Not rebuilt over it.
		expect(run(wire.command)).toBe("gopls \n");
		expect(
			readFileSync(
				join(root, `packages/gopls/v0.24.0/${HERE_NAME}/go-calls.txt`),
				"utf8",
			).match(/^args=/gmu),
		).toHaveLength(1);
	});

	it("says a place with no go cannot have the package", async () => {
		const root = join(scratch, "golang-none");
		const log: string[] = [];
		const wire = await onPlace(
			packages(root, log),
			"go",
			{ ...SERVER, command: [], package: "gopls" },
			goPlace(noGo),
		);
		expect(wire.unavailable).toMatch(
			/^言語サーバーのパッケージ gopls を用意できませんでした: gopls v0\.24\.0 \([a-z0-9_]+\): このパッケージは go でビルドしますが、使える go がありません。PATH に go が見つかりません。このマシンに Go をインストールしてから、もう一度試してください。$/u,
		);
		// The log has the places searched too.
		expect(log).toContain(
			wire.unavailable?.replace(
				"PATH に go が見つかりません。",
				`PATH に go が見つかりません。探した場所: ${noGo}。`,
			),
		);
		expect(existsSync(join(root, "packages"))).toBe(false);
		expect(existsSync(join(root, "lock.json"))).toBe(false);
	});

	it("says a failed build with the end of its output, links cut, and leaves nothing behind", async () => {
		const root = join(scratch, "golang-fails");
		const place = goPlace(withGo(), { FAKE_GO_FAIL: "1" });
		const wire = await onPlace(
			packages(root),
			"go",
			{ ...SERVER, command: [], package: "gopls" },
			place,
		);
		expect(wire.unavailable).toMatch(
			/gopls v0\.24\.0 \([a-z0-9_]+\): このマシンでの .*\/fake-go-bin\/go によるビルドに失敗しました（go: go install golang\.org\/x\/tools\/gopls@v0\.24\.0 failed \(exit 1\): .*go: downloading example\.test\/m29 v1\.0\.0 \/ go: golang\.org\/x\/tools\/gopls@v0\.24\.0: reading https:\/\/proxy\.golang\.org\/…: 404 Not Found）。$/u,
		);
		// Only the end of the output.
		expect(wire.unavailable).not.toContain("example.test/m0 ");
		const parent = join(root, "packages/gopls/v0.24.0");
		const left = existsSync(parent)
			? (await import("node:fs")).readdirSync(parent)
			: [];
		expect(left).toEqual([]);
		expect(existsSync(join(root, "lock.json"))).toBe(false);
	});

	it("builds on the fake SSH host with the host's go, under its home, and delivers nothing", async () => {
		const root = join(scratch, "golang-ssh");
		const ssh = new SshRuntime({
			host: "go-box.example.com",
			controlDirectory: join(sockets, "g"),
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: {
				...process.env,
				SHELL: "/bin/sh",
				HOME: remoteHome,
				PATH: withGo(),
			},
			tmux: NO_DELIVERY("tmux"),
		});
		const before = fetched.length;
		const wire = await onPlace(
			packages(root),
			"go",
			{ ...SERVER, command: ["gopls"], package: "gopls" },
			ssh,
		);
		expect(wire.unavailable).toBeUndefined();
		const directory = join(
			remoteHome,
			deliveredDirectory("language-servers"),
			`packages/gopls/v0.24.0/${HERE_NAME}`,
		);
		expect(wire.command).toEqual([join(directory, "gopls")]);
		expect(wire.delivered).toBe(1);
		expect(run([...wire.command, "x"])).toBe("gopls x\n");
		const calls = readFileSync(join(directory, "go-calls.txt"), "utf8");
		expect(calls).toContain(
			`GOPATH=${join(remoteHome, deliveredDirectory("language-servers"), "go", "path")}\n`,
		);
		// Built there, not here: no package directory here, nothing delivered by digest.
		expect(existsSync(join(root, "packages"))).toBe(false);
		expect(fetched.length - before).toBeLessThanOrEqual(3);
	});

	it("builds in the fake container with the container's go, under its own home", async () => {
		const state = join(scratch, "golang-docker");
		await mkdir(state, { recursive: true });
		const docker = join(state, "docker");
		await writeFile(docker, fakeDockerScript(state), { mode: 0o755 });
		const id = "b".repeat(64);
		await fakeContainers(state, [{ id, name: "go-api" }]);
		// The container's go is on its login shell's PATH, which is what DevHub
		// runs its commands with (the fake runs them here, as this machine's
		// login shell would set PATH, with the container's home).
		await mkdir(join(state, "home"), { recursive: true });
		await writeFile(
			join(state, "home", ".profile"),
			`PATH=${shellQuote(goBin)}:"$PATH"; export PATH\n`,
		);
		const path = process.env["PATH"];
		process.env["PATH"] = `${goBin}:${path ?? ""}`;
		let machine: LocalRuntime;
		try {
			machine = new LocalRuntime();
			await machine.environment();
		} finally {
			process.env["PATH"] = path;
		}
		const toolchain = await new ContainerToolchains({
			delivery: NO_DELIVERY,
			docker,
		}).toolchainFor({
			machine,
			folder: "/src/api",
			attachment: containerAttachment({ ref: { by: "name", name: "go-api" } }),
		});
		const root = join(scratch, "golang-container");
		const wire = await onPlace(
			packages(root),
			"go",
			{ ...SERVER, command: ["gopls"], package: "gopls" },
			toolchain as unknown as PackagePlace,
		);
		expect(wire.unavailable).toBeUndefined();
		expect(wire.command).toEqual([
			join(
				state,
				"home",
				deliveredDirectory("language-servers"),
				`packages/gopls/v0.24.0/${HERE_NAME}/gopls`,
			),
		]);
		expect(run([...wire.command, "y"])).toBe("gopls y\n");
		expect(existsSync(join(root, "packages"))).toBe(false);
	});
});
