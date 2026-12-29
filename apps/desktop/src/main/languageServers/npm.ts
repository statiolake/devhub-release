/**
 * A `pkg:npm` language server, installed on this machine for the place it
 * runs on, then delivered like any package: npm's own `npm install
 * --prefix`, for the place's `--os`, `--cpu` and `--libc` (so the optional
 * packages npm picks are the place's prebuilt ones), with
 * `--ignore-scripts`. npm is the one inside the Node DevHub delivers to
 * hosts (`out/host-tools`, `lib/node_modules/npm`), unpacked once under
 * `<root>/npm/`, run on this machine's DevHub Node (`Runtime.nodeProgram`:
 * Electron as Node). npm reads the person's own `.npmrc` (a registry, a
 * proxy) as it would for them.
 *
 * **Pure only.** A package that needs a native build (`binding.gyp`) is
 * refused, naming it: its build would be for this machine, not the place.
 * DevHub runs no package's script; one that has an install script is
 * installed without it, and each skipped script is said in main's log. What npm
 * installed is recorded in the lock by its `resolved` URL and `integrity`.
 */

import { leadsOut } from "../../model/pathWithin.js";
import {
	existsSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	statSync,
} from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, posix } from "node:path";
import { gunzipSync } from "node:zlib";
import type { NodeProgram } from "../runtime/runtime.js";
import { readTar, writeEntries, type ArchiveEntry } from "./archive.js";
import { byUrl, type LockedArtifact } from "./lock.js";
import { cannotInstall, runInstaller, installFailed } from "./registry.js";
import type { PlaceTarget } from "./target.js";
import { replaceDirectory } from "../../model/atomicFile.js";
import { Refusal } from "../../model/refusal.js";
import { appLacks } from "../runtime/appPrograms.js";
import { wholePath } from "../../model/pathNames.js";

/** How npm is run here. */
export interface NpmProgram {
	readonly node: Extract<NodeProgram, { kind: "resolved" }>;
	/** `npm-cli.js`. */
	readonly cli: string;
}

/**
 * npm, out of a Node tarball (`<top>/lib/node_modules/npm/…`), unpacked
 * once into `<root>/npm/<key>/`.
 */
export async function npmFromNodeTarball(
	root: string,
	key: string,
	tarball: Uint8Array,
): Promise<string> {
	const directory = join(root, "npm", key);
	const cli = join(directory, "bin", "npm-cli.js");
	if (existsSync(cli)) return cli;
	const entries = readTar(new Uint8Array(gunzipSync(tarball)));
	const npm: ArchiveEntry[] = [];
	for (const entry of entries) {
		const match = /^[^/]+\/lib\/node_modules\/npm\/(.+)$/u.exec(entry.path);
		if (match?.[1] !== undefined) npm.push({ ...entry, path: match[1] });
	}
	if (!npm.some((one) => one.path === "bin/npm-cli.js")) {
		const { message, shown } = appLacks(
			"npm",
			"the Node DevHub carries has no npm (lib/node_modules/npm/bin/npm-cli.js)",
		);
		throw new Refusal(message, shown);
	}
	await replaceDirectory(directory, (staging) => {
		writeEntries(staging, npm);
	});
	return cli;
}

/** npm's names for a place: `--os`, `--cpu`, `--libc`. */
export function npmPlatform(place: PlaceTarget): string[] {
	const flags = [`--os=${place.os}`, `--cpu=${place.arch}`];
	if (place.libc !== undefined)
		flags.push(`--libc=${place.libc === "gnu" ? "glibc" : "musl"}`);
	return flags;
}

/** npm, run to its end. */
const run = (program: NpmProgram, args: readonly string[], cwd: string) =>
	runInstaller({
		file: program.node.path,
		name: "npm",
		args: [program.cli, ...args],
		cwd,
		env: program.node.environment,
	});

/** What the installed tree holds that DevHub did not run. */
export interface Impurity {
	/** The package that is built natively (binding.gyp) when installed: the install is refused. */
	readonly native: string | undefined;
	/** Install scripts npm was told not to run (`--ignore-scripts`), said in the log. */
	readonly scripts: readonly string[];
}

/** The installed tree's native builds and install scripts. */
export function impurity(directory: string): Impurity {
	let native: string | undefined;
	const scripts: string[] = [];
	const visit = (folder: string): void => {
		if (!existsSync(folder)) return;
		for (const name of readdirSync(folder).sort()) {
			if (name.startsWith(".")) continue;
			const path = join(folder, name);
			if (name.startsWith("@")) {
				visit(path);
				continue;
			}
			if (!statSync(path).isDirectory()) continue;
			const manifest = join(path, "package.json");
			if (existsSync(manifest)) {
				const parsed = JSON.parse(readFileSync(manifest, "utf8")) as {
					name?: string;
					scripts?: Record<string, string>;
					gypfile?: boolean;
				};
				const who = parsed.name ?? name;
				if (
					native === undefined &&
					(existsSync(join(path, "binding.gyp")) || parsed.gypfile === true)
				)
					native = who;
				for (const script of ["preinstall", "install", "postinstall"]) {
					const body = parsed.scripts?.[script];
					if (body !== undefined) scripts.push(`${who}'s ${script} (${body})`);
				}
			}
			visit(join(path, "node_modules"));
		}
	};
	visit(join(directory, "node_modules"));
	return { native, scripts };
}

/**
 * What npm installed, from its lock: each tarball's URL and integrity, a git
 * repository's with the commit it was taken at. What came from somewhere and
 * names neither could be anything the next time, so it is not installed; one
 * that came inside another's tarball is held by that one's.
 */
export function npmArtifacts(directory: string): LockedArtifact[] {
	const path = join(directory, "package-lock.json");
	const parsed = JSON.parse(readFileSync(path, "utf8")) as {
		packages?: Record<
			string,
			{ resolved?: string; integrity?: string; inBundle?: boolean }
		>;
	};
	return Object.entries(parsed.packages ?? {})
		.filter(([key]) => key !== "")
		.flatMap(([key, { resolved, integrity, inBundle }]) => {
			if (resolved === undefined || inBundle === true) return [];
			const digest =
				integrity ?? /^git\+.*#([0-9a-f]{40,64})$/u.exec(resolved)?.[1];
			if (digest === undefined)
				throw cannotInstall(
					`${key} came from ${resolved} with no integrity, so what it holds cannot be recorded`,
					`${resolved} には中身を確かめるためのハッシュ（integrity）がなく、次に同じものが届いたか確かめられません。`,
				);
			return [{ url: resolved, digest }];
		})
		.sort(byUrl);
}

/** `npm:<bin>`: the file `node_modules/.bin/<bin>` links to, relative to the package. */
export function npmBin(directory: string, bin: string): string {
	const link = join(directory, "node_modules", ".bin", bin);
	let target: string;
	try {
		target = readlinkSync(link);
	} catch {
		throw cannotInstall(
			`npm installed no bin named ${bin} (node_modules/.bin/${bin})`,
			`実行ファイル ${bin} は、npm がインストールしたものの中にありません。`,
		);
	}
	const relative = posix.normalize(wholePath("node_modules/.bin", target));
	if (leadsOut(relative))
		throw cannotInstall(
			`the bin ${bin} points out of the package (${target})`,
			`実行ファイル ${bin} が、パッケージの外（${target}）を指しています。`,
		);
	return relative;
}

/** `npm install` of `specs` into `directory`, for `place`. */
export async function npmInstall(
	program: NpmProgram,
	directory: string,
	specs: readonly string[],
	place: PlaceTarget,
	cache: string,
): Promise<readonly string[]> {
	await mkdir(directory, { recursive: true });
	const { code, output } = await run(
		program,
		[
			"install",
			"--prefix",
			directory,
			"--cache",
			cache,
			"--ignore-scripts",
			"--omit=dev",
			"--no-audit",
			"--no-fund",
			"--no-update-notifier",
			...npmPlatform(place),
			...specs,
		],
		directory,
	);
	if (code !== 0) throw installFailed("npm", specs, { code, output });
	const { native, scripts } = impurity(directory);
	if (native !== undefined) {
		throw cannotInstall(
			`${native} is built natively (binding.gyp) when it is installed, and a native build here would be this machine's, not the place's`,
			`${native} はインストールするときにそのマシン用にビルドするパッケージ（binding.gyp）で、DevHub はビルドしません。`,
		);
	}
	return scripts;
}
