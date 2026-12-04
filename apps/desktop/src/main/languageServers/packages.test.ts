/**
 * Language servers from mason-registry: target selection, the registry's
 * recipes, the lock, and a package installed here and delivered to the
 * fake SSH host and the fake container (`docs/editor-extensions.md`,
 * "Language servers from mason-registry"). Every download is a fake
 * fetcher's; npm is a fake `npm-cli.js` that lays out what npm would.
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readlinkSync } from "node:fs";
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
import { containerAttachment } from "../../model/domain.js";
import { makeSocketDir } from "../../model/testScratch.js";
import { ContainerToolchains } from "../runtime/container.js";
import {
	fakeContainers,
	fakeDockerScript,
} from "../runtime/fakeDocker.fixture.js";
import { FAKE_SSH } from "../runtime/fakeSsh.fixture.js";
import { LocalRuntime } from "../runtime/local.js";
import { SshRuntime } from "../runtime/ssh.js";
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
import type { PackageFetcher } from "./fetch.js";
import { RegistryFeed } from "./registryFeed.js";
import { PackageLock } from "./lock.js";
import {
	LanguageServerPackages,
	LANGUAGE_SERVERS_DIRECTORY,
	type PackagePlace,
} from "./packages.js";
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
	targetName,
	type PlaceTarget,
} from "./target.js";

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

const REFUSED: readonly RegistryPackage[] = [
	{
		name: "csharp-thing",
		source: { id: "pkg:nuget/csharp-thing@1.0.0" },
		bin: { thing: "dotnet:thing.dll" },
	},
	{
		name: "gopls",
		source: { id: "pkg:golang/golang.org/x/tools/gopls@v0.24.0" },
		bin: { gopls: "golang:gopls" },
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
			/DevHub installs github, generic, npm and pypi packages, not nuget/u,
		);
		expect(() =>
			planPackage(REFUSED[1] as RegistryPackage, undefined, GNU),
		).toThrow(/golang package is built from source/u);
		expect(() =>
			planPackage(REFUSED[2] as RegistryPackage, undefined, GNU),
		).toThrow(/cargo package is built from source/u);
		expect(() =>
			planPackage(REFUSED[3] as RegistryPackage, undefined, GNU),
		).toThrow(/installs github, generic, npm and pypi packages, not gem/u);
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
		await writeFile(join(root, "lock.json"), "{");
		expect(() => new PackageLock(join(root, "lock.json")).get("ra")).toThrow(
			/is not JSON/u,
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

const REGISTRY = registryZip([LUA, RA, NPM, GENERIC, PYPI, ...REFUSED]);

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
const HERE_NAME = targetName(HERE);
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
		const wire = await packages(root).serverWire(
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
		const again = await later.serverWire("ra", server, new LocalRuntime());
		expect(again.command).toEqual(wire.command);
		expect(lock().version).toBe(locked);
		publishRegistry("test-tag", REGISTRY);
	});

	it("runs from this machine's cache when the place is this machine", async () => {
		const root = join(scratch, "local");
		const wire = await packages(root).serverWire(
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
			localEnvironment: { ...process.env, SHELL: "/bin/sh", HOME: remoteHome },
			tmux: NO_DELIVERY("tmux"),
		});
		const made = packages(root);
		const server = { ...SERVER, command: [], package: "rust-analyzer" };
		const before = fetched.length;
		const [a, b] = await Promise.all([
			made.serverWire("ra", server, ssh),
			made.serverWire("ra", server, ssh),
		]);
		expect(a.unavailable).toBeUndefined();
		expect(b).toEqual(a);
		const program = a.command[0] ?? "";
		expect(program).toMatch(
			new RegExp(
				`^${remoteHome}/${LANGUAGE_SERVERS_DIRECTORY}/[0-9a-f]{64}/${RA_HERE.bins["rust-analyzer"] ?? ""}$`,
				"u",
			),
		);
		expect(run([program, "x"])).toBe("fake-ls x\n");
		// One download for both, the registry's three (its release, checksums, zip) included.
		expect(fetched.length - before).toBe(4);
		// A second DevHub start: nothing downloaded, the delivery already there.
		const again = await packages(root).serverWire("ra", server, ssh);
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
		const wire = await packages(join(scratch, "container")).serverWire(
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
			program.startsWith(join(state, "home", LANGUAGE_SERVERS_DIRECTORY)),
		).toBe(true);
		expect(program.endsWith("/libexec/bin/lua-language-server")).toBe(true);
		expect(existsSync(program)).toBe(true);
	});

	it("installs an npm package for the place with npm's platform flags, its bin run by the place's Node", async () => {
		const root = join(scratch, "npm");
		const wire = await packages(root).serverWire(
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
			const wire = await packages(join(scratch, "npm-script"), log).serverWire(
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
			const wire = await packages(join(scratch, "npm-native")).serverWire(
				"ts",
				server,
				new LocalRuntime(),
			);
			expect(wire.unavailable).toMatch(
				/typescript-language-server is built natively \(binding\.gyp\) when it is installed, and a native build here would be this machine's/u,
			);
		} finally {
			delete process.env["FAKE_NPM_NATIVE"];
		}
	});

	it("says, as the server's own failure, what it could not install, and a changed artifact", async () => {
		const log: string[] = [];
		const local = new LocalRuntime();
		const golang = await packages(join(scratch, "refused"), log).serverWire(
			"go",
			{ ...SERVER, command: [], package: "gopls" },
			local,
		);
		expect(golang.unavailable).toMatch(
			/^the language server package gopls: gopls v0\.24\.0 \(pkg:golang\/golang\.org\/x\/tools\/gopls\) for [a-z0-9_]+: a golang package is built from source/u,
		);
		expect(
			log.filter((line) => line.startsWith("the language server package")),
		).toHaveLength(1);
		const wrongBin = await packages(join(scratch, "local")).serverWire(
			"lua",
			{ ...SERVER, command: ["lua"], package: "lua-language-server" },
			local,
		);
		expect(wrongBin.unavailable).toMatch(
			/has no bin named lua; its bins are lua-language-server/u,
		);
		// The same version's asset changed upstream: refused by the lock.
		const root = join(scratch, "moved");
		await packages(root).serverWire(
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
			const moved = await packages(root).serverWire(
				"ra",
				{ ...SERVER, command: [], package: "rust-analyzer" },
				local,
			);
			expect(moved.unavailable).toMatch(
				/rust-analyzer 2026-11-30 \([a-z0-9_]+\): .* was locked at [0-9a-f]{64} and now is [0-9a-f]{64}, so it is refused/u,
			);
		} finally {
			if (original !== undefined) assets.set(url, original);
		}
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
				builds: { [HERE_NAME]: python, [targetName(OTHER)]: python },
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
		const wire = await pyPackages(root, log).serverWire(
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
				expect.stringMatching(/\.installing\/site$/u),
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
			localEnvironment: { ...process.env, SHELL: "/bin/sh", HOME: remoteHome },
			tmux: NO_DELIVERY("tmux"),
		});
		const wire = await pyPackages(root).serverWire("py", PY_SERVER, ssh);
		expect(wire.unavailable).toBeUndefined();
		expect(wire.command[0]).toBe(
			`${remoteHome}/.devhub-server/python/${python.sha256}/python/bin/python3`,
		);
		expect(wire.command[2]).toMatch(
			new RegExp(
				`^${remoteHome}/${LANGUAGE_SERVERS_DIRECTORY}/[0-9a-f]{64}/devhub-bin/fake-pyls\\.py$`,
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
		const wire = await pyPackages(join(scratch, "pypi-container")).serverWire(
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
				join(state, "home", LANGUAGE_SERVERS_DIRECTORY),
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
				`pip found no wheel for ${targetName(OTHER)} \\(No matching distribution found for fake-pyls\\[all\\]==1\\.2\\.0\\)\\. DevHub installs wheels only: a source build would run the package's own build here, for this machine and not the place`,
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
