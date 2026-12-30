/**
 * The Python DevHub delivers, as it delivers Node (`docs/language-servers.md`,
 * "DevHub's Python").
 */

import type { RegistryFeedOptions } from "./registryFeed.js";
import { deliveredDirectory } from "../runtime/machineHome.js";
import { isThisMachine } from "../../model/machineId.js";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";

import { replaceDirectory, replaceFile } from "../../model/atomicFile.js";
import { join, posix } from "node:path";
import { deliverArchive, type ArchiveKind } from "../extensions/deliver.js";
import { unpackDownload, writeEntries } from "./archive.js";
import {
	downloadPublished,
	keptDownload,
	type PublishedFile,
	type PythonPin,
} from "./fetch.js";
import type { PackagePlace } from "./packages.js";
import { cannotInstall } from "./registry.js";
import { placeTargetName, type PlaceTarget } from "./target.js";
import { keptUnlessFailed } from "../../model/keptUnlessFailed.js";
import { numbersAtLeast } from "../../model/versions.js";

/** The interpreter, relative to an unpacked build. */
export const PYTHON_INTERPRETER = "python/bin/python3";

const KIND: ArchiveKind = {
	directory: deliveredDirectory("python"),
	sentinel: PYTHON_INTERPRETER,
	what: "DevHub's Python",
};

const tarballName = (build: PythonBuild) => `${build.sha256}.tar.gz`;

const GLIBC_OLDEST: readonly number[] = [2, 17];

export interface PythonBuild extends PublishedFile {
	readonly target: string;
}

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
		if (!numbersAtLeast(place.libcVersion, GLIBC_OLDEST))
			throw cannotInstall(
				`DevHub's Python needs glibc ${GLIBC_OLDEST.join(".")} or later, and this place has glibc ${place.libcVersion.join(".")}`,
				`DevHub の Python を動かすには glibc ${GLIBC_OLDEST.join(".")} 以降が必要ですが、言語サーバーを動かすマシンの glibc は ${place.libcVersion.join(".")} です。`,
			);
	}
	return { target, ...build };
}

export interface PythonsOptions
	extends Pick<RegistryFeedOptions, "root" | "fetcher" | "log"> {
	readonly pin: PythonPin;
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

	tarball(build: PythonBuild): Promise<Uint8Array> {
		return keptUnlessFailed(this.#tarballs, build.sha256, () =>
			this.#tarball(build),
		);
	}

	async #tarball(build: PythonBuild): Promise<Uint8Array> {
		const directory = join(this.#options.root, "python");
		const path = join(directory, tarballName(build));
		const kept = await keptDownload(path, build.sha256);
		if (kept !== undefined) return kept;
		if (existsSync(path))
			this.#options.log(`${path} is damaged; DevHub's Python is fetched again`);
		const bytes = await downloadPublished(
			this.#options.fetcher,
			build,
			(actual) =>
				`DevHub's Python for ${build.target} (${build.url}) hashes to ${actual}, and DevHub pinned ${build.sha256}: it is refused`,
		);
		await replaceFile(path, (staged) => writeFile(staged, bytes));
		this.#options.log(
			`DevHub's Python ${this.version} for ${build.target} is kept`,
		);
		return bytes;
	}

	/** The interpreter of `build` unpacked on this machine. */
	here(build: PythonBuild): Promise<string> {
		return keptUnlessFailed(this.#unpacked, build.sha256, () =>
			this.#here(build),
		);
	}

	async #here(build: PythonBuild): Promise<string> {
		const directory = join(this.#options.root, "python", build.sha256);
		const interpreter = join(directory, PYTHON_INTERPRETER);
		if (existsSync(interpreter)) return interpreter;
		const bytes = await this.tarball(build);
		await replaceDirectory(directory, (staging) => {
			writeEntries(staging, unpackDownload(tarballName(build), bytes));
			if (!existsSync(join(staging, PYTHON_INTERPRETER)))
				throw new Error(
					`DevHub's Python for ${build.target} holds no ${PYTHON_INTERPRETER}`,
				);
		});
		return interpreter;
	}

	/** The interpreter on `place`, delivered there first. */
	async on(place: PackagePlace, target: PlaceTarget): Promise<string> {
		const build = this.build(target);
		if (isThisMachine(place.id)) return this.here(build);
		const tgz = await this.tarball(build);
		const { directory } = await deliverArchive(place, KIND, build.sha256, tgz);
		return posix.join(directory, PYTHON_INTERPRETER);
	}
}
