/**
 * A `pkg:pypi` language server, installed on this machine for
 * the place it runs on, then delivered like any package:
 *
 * - **pip** is the one inside DevHub's Python for this machine (`python.ts`),
 *   run here as `python3 -I -m pip install --isolated` (no person's
 *   `pip.conf`, no `PIP_*`, no user site), into `<package>/site`
 *   (`--target`), with `--report` for the lock.
 * - **Wheels only** (`--only-binary=:all:`): a source distribution is built
 *   by running its own build, which DevHub does not run, and a build here
 *   would be for this machine, not the place. A package with no wheel for
 *   the place is refused, saying so.
 * - **For the place**: a place whose target is not this machine's is given
 *   its own wheels by pip's `--platform` tags (`manylinux_2_<n>` up to its
 *   glibc, `musllinux_1_<n>`, `macosx_…`), `--python-version`,
 *   `--implementation cp` and `--abi`; the same target installs as pip
 *   would for itself.
 * - **The bins** (mason's `pypi:<script>` and `pyvenv:<module>`): pip's
 *   scripts name this machine's interpreter in their `#!`, so DevHub writes
 *   its own launcher per bin, `devhub-bin/<name>.py`, run by the place's
 *   DevHub Python with `-I`: a console script's entry point, a module run
 *   as `__main__`, or a Python script pip placed. A script that is a
 *   program (ruff's binary in its wheel's scripts) runs as itself.
 */

import { Refusal } from "../../model/refusal.js";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { LockedArtifact } from "./lock.js";
import { runToEnd } from "../terminal/programRun.js";
import { cannotInstall, SERVER_INSTALL_TIMEOUT_MS } from "./registry.js";
import { placeTargetName, type PlaceTarget } from "./target.js";
import { childEnvironmentMade } from "../shell/loginEnvironment.js";

/** How pip is run here. */
export interface PipProgram {
	/** This machine's DevHub Python. */
	readonly python: string;
	/** Its version (`3.13.18`): `--python-version` for another target. */
	readonly version: string;
	/** pip's index (`--index-url`). */
	readonly index: string;
}

/** pip's names for wheels a place runs, or `[]` for this machine's own. */
export function pipPlatform(
	place: PlaceTarget,
	here: PlaceTarget,
	version: string,
): string[] {
	if (
		place.os === here.os &&
		place.arch === here.arch &&
		place.libc === here.libc &&
		(place.libc !== "gnu" ||
			compareVersions(place.libcVersion, here.libcVersion) >= 0)
	)
		return [];
	const arch =
		place.arch === "x64"
			? "x86_64"
			: place.arch === "arm64"
				? "aarch64"
				: place.arch;
	const tags: string[] = [];
	if (place.os === "linux" && place.libc === "gnu") {
		const minor = place.libcVersion?.[1] ?? 17;
		for (let n = minor; n >= 5; n--)
			tags.push(`manylinux_2_${String(n)}_${arch}`);
		if (minor >= 17) tags.push(`manylinux2014_${arch}`);
		if (minor >= 12) tags.push(`manylinux2010_${arch}`);
		tags.push(`manylinux1_${arch}`);
	} else if (place.os === "linux" && place.libc === "musl") {
		const minor = place.libcVersion?.[1] ?? 2;
		for (let n = minor; n >= 1; n--)
			tags.push(`musllinux_1_${String(n)}_${arch}`);
	} else if (place.os === "darwin") {
		// pip widens a macOS tag to the older ones itself.
		tags.push(
			place.arch === "arm64" ? "macosx_11_0_arm64" : "macosx_10_13_x86_64",
		);
	} else {
		throw cannotInstall(
			`DevHub cannot name pip's wheels for ${place.os} ${place.arch}${place.libc === undefined ? "" : ` (${place.libc})`}`,
			`${placeTargetName(place)} 向けの Python のパッケージ（wheel）を、DevHub は選べません。`,
		);
	}
	const [major = "3", minorVersion = "13"] = version.split(".");
	return [
		...tags.flatMap((tag) => ["--platform", tag]),
		"--python-version",
		`${major}.${minorVersion}`,
		"--implementation",
		"cp",
		"--abi",
		`cp${major}${minorVersion}`,
		"--abi",
		"abi3",
		"--abi",
		"none",
	];
}

function compareVersions(
	a: readonly number[] | undefined,
	b: readonly number[] | undefined,
): number {
	if (a === undefined || b === undefined) return a === b ? 0 : -1;
	for (let index = 0; index < Math.max(a.length, b.length); index++) {
		const difference = (a[index] ?? 0) - (b[index] ?? 0);
		if (difference !== 0) return difference;
	}
	return 0;
}

/** pip, run to its end: what it printed, its errors last. */
async function run(
	python: string,
	args: readonly string[],
	cwd: string,
): Promise<{ code: number | null; output: string }> {
	const { code, stdout, stderr } = await runToEnd({
		file: python,
		name: "pip",
		args: ["-I", "-m", "pip", ...args],
		cwd,
		env: { ...(await childEnvironmentMade()), PIP_CONFIG_FILE: "/dev/null" },
		timeoutMs: SERVER_INSTALL_TIMEOUT_MS,
	});
	return {
		code,
		output: `${stdout.toString("utf8")}${stderr.toString("utf8")}`,
	};
}

/**
 * `pip install` of `specs` into `<directory>/site` for `place`, wheels only;
 * what it installed, from its report: each wheel's URL and sha256.
 */
export async function pipInstall(
	pip: PipProgram,
	directory: string,
	specs: readonly string[],
	place: PlaceTarget,
	here: PlaceTarget,
	cache: string,
): Promise<LockedArtifact[]> {
	await mkdir(directory, { recursive: true });
	const report = join(directory, "pip-report.json");
	const platform = pipPlatform(place, here, pip.version);
	const { code, output } = await run(
		pip.python,
		[
			"install",
			"--isolated",
			"--disable-pip-version-check",
			"--no-input",
			"--no-compile",
			"--no-warn-script-location",
			"--root-user-action=ignore",
			"--only-binary=:all:",
			"--index-url",
			pip.index,
			"--cache-dir",
			cache,
			"--target",
			join(directory, "site"),
			"--report",
			report,
			...platform,
			...specs,
		],
		directory,
	);
	if (code !== 0) {
		const lines = output.trim().split("\n");
		const missing =
			lines.find((line) =>
				line.includes("No matching distribution found for"),
			) ??
			lines.find((line) =>
				line.includes("Could not find a version that satisfies"),
			);
		if (missing !== undefined) {
			const said = missing.replace(/^ERROR:\s*/u, "").trim();
			throw cannotInstall(
				`pip found no wheel for ${place.os}_${place.arch}${place.libc === undefined ? "" : `_${place.libc}`} (${said}). DevHub installs wheels only: a source build would run the package's own build here${platform.length === 0 ? "" : ", for this machine and not the place"}`,
				`${placeTargetName(place)} 向けの wheel が見つかりませんでした（pip: ${said}）。DevHub は wheel だけをインストールし、ソースからはビルドしません。`,
			);
		}
		const last = lines.slice(-5).join(" / ");
		throw new Refusal(
			`pip install ${specs.join(" ")} failed (exit ${String(code)}): ${last}`,
			`pip install ${specs.join(" ")} に失敗しました（pip: ${last}）。`,
		);
	}
	return pipArtifacts(report);
}

/** What pip installed, from `--report`: each download's URL and sha256. */
export function pipArtifacts(report: string): LockedArtifact[] {
	const parsed = JSON.parse(readFileSync(report, "utf8")) as {
		install?: {
			download_info?: {
				url?: string;
				archive_info?: { hashes?: { sha256?: string } };
			};
		}[];
	};
	return (parsed.install ?? [])
		.flatMap((one) => {
			const url = one.download_info?.url;
			const digest = one.download_info?.archive_info?.hashes?.sha256;
			return url === undefined || digest === undefined ? [] : [{ url, digest }];
		})
		.sort((a, b) => a.url.localeCompare(b.url));
}

/** `console_scripts` of every distribution in `site`: name → `module:attr`. */
export function consoleScripts(site: string): Record<string, string> {
	const out: Record<string, string> = {};
	if (!existsSync(site)) return out;
	for (const name of readdirSync(site).sort()) {
		if (!name.endsWith(".dist-info")) continue;
		const path = join(site, name, "entry_points.txt");
		if (!existsSync(path)) continue;
		let section = "";
		for (const raw of readFileSync(path, "utf8").split("\n")) {
			const line = raw.trim();
			const heading = /^\[(.+)\]$/u.exec(line);
			if (heading !== null) {
				section = heading[1] ?? "";
				continue;
			}
			if (section !== "console_scripts") continue;
			const entry = /^([^=\s]+)\s*=\s*([\w.]+)\s*:\s*([\w.]+)/u.exec(line);
			if (entry?.[1] !== undefined)
				out[entry[1]] = `${entry[2] ?? ""}:${entry[3] ?? ""}`;
		}
	}
	return out;
}

const LAUNCHER_HEAD = `# Written by DevHub: runs this package's code from its site directory.
import os, site, sys
_site = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "site")
sys.path.insert(0, _site)
site.addsitedir(_site)
`;

/** A bin of a pypi package: the file to run, and whether DevHub's Python runs it. */
export interface PythonBin {
	readonly path: string;
	readonly python: boolean;
}

/**
 * `pypi:<script>` or `pyvenv:<module>` in `directory` (`site/` holding
 * what pip installed): a launcher DevHub writes into `devhub-bin/`, or a
 * program pip placed in `site/bin/`, run as itself.
 */
export function pythonBin(
	directory: string,
	packageName: string,
	name: string,
	kind: "pypi" | "pyvenv",
	target: string,
): PythonBin {
	const launcher = `devhub-bin/${name}.py`;
	const write = (body: string): PythonBin => {
		mkdirSync(join(directory, "devhub-bin"), { recursive: true });
		writeFileSync(join(directory, launcher), `${LAUNCHER_HEAD}${body}`);
		return { path: launcher, python: true };
	};
	if (kind === "pyvenv") {
		if (!/^[\w.]+$/u.test(target))
			throw cannotInstall(
				`${packageName}'s bin ${name} runs the module ${target}, which is not a module name`,
				`${packageName} の実行ファイル ${name} が指す ${target} は、Python のモジュール名ではありません。`,
			);
		return write(
			`import runpy\nrunpy.run_module(${JSON.stringify(target)}, run_name="__main__", alter_sys=True)\n`,
		);
	}
	const site = join(directory, "site");
	const entry = consoleScripts(site)[target];
	if (entry !== undefined) {
		const [module = "", attribute = ""] = entry.split(":");
		const [head = "", ...rest] = attribute.split(".");
		return write(
			`from ${module} import ${head} as _entry\n` +
				rest.map((part) => `_entry = _entry.${part}\n`).join("") +
				`sys.argv[0] = ${JSON.stringify(target)}\nsys.exit(_entry())\n`,
		);
	}
	const placed = join(site, "bin", target);
	if (!existsSync(placed))
		throw cannotInstall(
			`${packageName} installed no script named ${target} (no console_scripts entry, no site/bin/${target})`,
			`${packageName} の実行ファイル ${name} が指すスクリプト ${target} は、インストールしたものの中にありません。`,
		);
	const head = readFileSync(placed).subarray(0, 2).toString("latin1");
	if (head !== "#!") return { path: `site/bin/${target}`, python: false };
	return write(
		`import runpy\nsys.argv[0] = ${JSON.stringify(target)}\nrunpy.run_path(os.path.join(_site, "bin", ${JSON.stringify(target)}), run_name="__main__")\n`,
	);
}
