/**
 * The Python DevHub delivers, as it delivers Node: a
 * python-build-standalone CPython (`fetch.ts`, `PYTHON`), pinned per target
 * by sha256, downloaded on this machine when a `pkg:pypi` package first needs
 * it, kept as `<root>/python/<sha256>.tar.gz`, and
 *
 * - **here**: unpacked once into `<root>/python/<sha256>/` (in Node,
 *   `archive.ts`); this machine's runs pip (`pip.ts`), and runs a server
 *   when the place is this machine;
 * - **on another place**: delivered by digest to
 *   `~/.devhub-server/python/<sha256>/` (`deliverArchive`), once per place.
 *
 * Its interpreter is `python/bin/python3` under either. The place never
 * reaches the internet for it.
 */

import { deliveredDirectory } from "../runtime/machineHome.js";
import { createHash } from "node:crypto";
import { THIS_MACHINE } from "../../model/machineId.js";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";

import { replaceDirectory, replaceFile } from "../../model/atomicFile.js";
import { join, posix } from "node:path";
import { deliverArchive, type ArchiveKind } from "../extensions/deliver.js";
import { unpackDownload, writeEntries } from "./archive.js";
import {
	download,
	notWhatWasPublished,
	type PackageFetcher,
	type PythonPin,
} from "./fetch.js";
import type { PackagePlace } from "./packages.js";
import { cannotInstall } from "./registry.js";
import { placeTargetName, type PlaceTarget } from "./target.js";

/** The interpreter, relative to an unpacked build. */
export const PYTHON_INTERPRETER = "python/bin/python3";

const KIND: ArchiveKind = {
	directory: deliveredDirectory("python"),
	sentinel: PYTHON_INTERPRETER,
	what: "DevHub's Python",
};

/** The oldest glibc python-build-standalone's builds run on. */
const GLIBC_OLDEST: readonly number[] = [2, 17];

export interface PythonBuild {
	readonly target: string;
	readonly url: string;
	readonly sha256: string;
}

/** The pinned build for `place`, or a refusal naming why there is none. */
export function pythonBuildFor(
	pin: PythonPin,
	place: PlaceTarget,
): PythonBuild {
	const target = placeTargetName(place);
	const build = pin.builds[target];
	if (build === undefined) {
		throw cannotInstall(
			`DevHub carries no Python for ${target} (it has ${Object.keys(pin.builds).join(", ")})`,
			`DevHub には ${target} で動く Python がありません（あるのは ${Object.keys(pin.builds).join("、")}）。`,
		);
	}
	if (place.libc === "gnu" && place.libcVersion !== undefined) {
		const [major = 0, minor = 0] = place.libcVersion;
		const [floorMajor = 0, floorMinor = 0] = GLIBC_OLDEST;
		if (major < floorMajor || (major === floorMajor && minor < floorMinor))
			throw cannotInstall(
				`DevHub's Python needs glibc ${GLIBC_OLDEST.join(".")} or later, and this place has glibc ${place.libcVersion.join(".")}`,
				`DevHub の Python を動かすには glibc ${GLIBC_OLDEST.join(".")} 以降が必要ですが、このマシンの glibc は ${place.libcVersion.join(".")} です。`,
			);
	}
	return { target, ...build };
}

export interface PythonsOptions {
	/** `<userData>/devhub/language-servers`. */
	readonly root: string;
	readonly fetcher: PackageFetcher;
	readonly pin: PythonPin;
	log(line: string): void;
}

export class Pythons {
	readonly #options: PythonsOptions;
	readonly #tarballs = new Map<string, Promise<Uint8Array>>();
	readonly #unpacked = new Map<string, Promise<string>>();

	constructor(options: PythonsOptions) {
		this.#options = options;
	}

	get version(): string {
		return this.#options.pin.version;
	}

	build(place: PlaceTarget): PythonBuild {
		return pythonBuildFor(this.#options.pin, place);
	}

	/** The build's tarball: kept here, else downloaded and checked against the pin. */
	tarball(build: PythonBuild): Promise<Uint8Array> {
		let known = this.#tarballs.get(build.sha256);
		if (known === undefined) {
			known = this.#tarball(build);
			this.#tarballs.set(build.sha256, known);
			known.catch(() => this.#tarballs.delete(build.sha256));
		}
		return known;
	}

	async #tarball(build: PythonBuild): Promise<Uint8Array> {
		const directory = join(this.#options.root, "python");
		const path = join(directory, `${build.sha256}.tar.gz`);
		const sha = (bytes: Uint8Array): string =>
			createHash("sha256").update(bytes).digest("hex");
		if (existsSync(path)) {
			const kept = new Uint8Array(await readFile(path));
			if (sha(kept) === build.sha256) return kept;
			this.#options.log(`${path} is damaged; DevHub's Python is fetched again`);
		}
		const bytes = await download(this.#options.fetcher, build.url);
		const actual = sha(bytes);
		if (actual !== build.sha256) {
			throw notWhatWasPublished(
				build.url,
				`DevHub's Python for ${build.target} (${build.url}) hashes to ${actual}, and DevHub pinned ${build.sha256}: it is refused`,
			);
		}
		await replaceFile(path, (staged) => writeFile(staged, bytes));
		this.#options.log(
			`DevHub's Python ${this.version} for ${build.target} is kept`,
		);
		return bytes;
	}

	/** The interpreter of `build` unpacked on this machine. */
	here(build: PythonBuild): Promise<string> {
		let known = this.#unpacked.get(build.sha256);
		if (known === undefined) {
			known = this.#here(build);
			this.#unpacked.set(build.sha256, known);
			known.catch(() => this.#unpacked.delete(build.sha256));
		}
		return known;
	}

	async #here(build: PythonBuild): Promise<string> {
		const directory = join(this.#options.root, "python", build.sha256);
		const interpreter = join(directory, PYTHON_INTERPRETER);
		if (existsSync(interpreter)) return interpreter;
		const bytes = await this.tarball(build);
		await replaceDirectory(directory, (staging) => {
			writeEntries(staging, unpackDownload(`${build.sha256}.tar.gz`, bytes));
			if (!existsSync(join(staging, PYTHON_INTERPRETER)))
				throw new Error(
					`DevHub's Python for ${build.target} holds no ${PYTHON_INTERPRETER}`,
				);
		});
		return interpreter;
	}

	/**
	 * The interpreter on `place` for `target`: this machine's copy when the
	 * place is this machine, else the build delivered there by its digest.
	 */
	async on(place: PackagePlace, target: PlaceTarget): Promise<string> {
		const build = this.build(target);
		if (place.id === THIS_MACHINE) return this.here(build);
		const tgz = await this.tarball(build);
		const { directory } = await deliverArchive(place, KIND, build.sha256, tgz);
		return posix.join(directory, PYTHON_INTERPRETER);
	}
}
