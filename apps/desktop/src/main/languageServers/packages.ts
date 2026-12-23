/**
 * Language servers from mason-registry (`docs/language-servers.md`,
 * "Language servers from mason-registry"): a server whose settings name a
 * `package` is installed by DevHub, on this machine, for the place its
 * host runs on, and delivered there.
 *
 * 1. mason-registry's latest release is read (`registryFeed.ts`, `registry.ts`),
 *    kept here and checked again every few hours.
 * 2. The place is asked what it is (`target.ts`), once per place.
 * 3. The package's recipe for that target (`planPackage`) is installed into
 *    `<root>/packages/<name>/<version>/<target>/` here: its files downloaded
 *    (`fetch.ts`) and checked against the lock (`lock.ts`), unpacked in Node
 *    (`archive.ts`), or npm run here for the place (`npm.ts`), or pip run
 *    here on DevHub's Python for the place, wheels only (`pip.ts`). Its bins are
 *    resolved and written into `devhub-package.json` beside them, last: the
 *    directory with it is an install. Once per package, version and target.
 *    A golang package is the exception: it is built on the place itself,
 *    with the place's own `go` (`golang.ts`), once per place, package,
 *    version and target, and step 4's delivery does not apply.
 * 4. A place other than this machine is given the tree as one gzipped tar
 *    at `~/.devhub-server/language-servers/<sha256>/` (`deliverArchive`),
 *    once per place per digest. This machine runs it where it is.
 * 5. The server's `command` resolves to the delivered bin (with the place's
 *    DevHub Node for a JavaScript bin, and the place's DevHub Python,
 *    delivered by digest too, for a Python one: `python.ts`).
 *
 * A failure at any step is the server's own: its wire carries
 * `unavailable`, naming the package, the target and what failed, and the
 * host shows the server `failed` with it.
 */

import { deliveredDirectory } from "../runtime/machineHome.js";
import { createHash } from "node:crypto";
import { Listeners } from "../../model/listeners.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import {
	existsSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import type { LspServerConfigWire } from "../../ipc/extensionHost.js";
import type { LanguageServerConfig } from "../../model/configTables/editor.js";
import { deliverArchive, type ArchiveKind } from "../extensions/deliver.js";
import { type NodeProgram, type ToolchainRuntime } from "../runtime/runtime.js";
import { machinePrefix, machineWhere } from "../../model/machineName.js";
import { joined } from "../../model/japaneseSpacing.js";
import {
	gzip,
	makeExecutable,
	treeTar,
	unpackDownload,
	writeEntries,
} from "./archive.js";
import {
	download,
	PYPI_INDEX,
	PYTHON,
	type PackageFetcher,
	type PythonPin,
} from "./fetch.js";
import { LocalRuntime } from "../runtime/local.js";
import { pipInstall, pythonBin } from "./pip.js";
import {
	builtManifest,
	goBuild,
	goDiscard,
	goFinish,
	golangBins,
	type GolangPlan,
} from "./golang.js";
import { Pythons } from "./python.js";
import { PackageLock, type LockedArtifact } from "./lock.js";
import { npmArtifacts, npmBin, npmInstall, type NpmProgram } from "./npm.js";
import {
	withinPackage,
	OWN_SERVER,
	PackageRefused,
	planPackage,
	type MasonRegistry,
	type PackagePlan,
} from "./registry.js";
import { RegistryFeed } from "./registryFeed.js";
import { probeTarget, type PlaceTarget } from "./target.js";
import { Refusal } from "../../model/refusal.js";
import { failureText, reasonOf } from "../../model/failure.js";
import { replaceDirectory, replaceFile } from "../../model/atomicFile.js";
import { isWithin } from "../../model/pathWithin.js";

/** The file at the top of an installed package: its bins. */
export const PACKAGE_MANIFEST = "devhub-package.json";

const KIND: ArchiveKind = {
	directory: deliveredDirectory("language-servers"),
	sentinel: PACKAGE_MANIFEST,
	what: "the language server package",
};

/** A bin of an installed package: a file in it, run itself or by Node. */
export interface PackageBin {
	/** Relative to the package's directory. */
	readonly path: string;
	/** A JavaScript file, run by the place's DevHub Node (`npm:`, `node:`). */
	readonly node: boolean;
	/** A Python launcher, run by the place's DevHub Python (`pypi:`, `pyvenv:`). */
	readonly python?: boolean;
}

export interface InstalledPackage {
	readonly package: string;
	readonly version: string;
	readonly target: string;
	/** The mason-registry release whose recipe installed it. */
	readonly registry: string;
	readonly bins: Readonly<Record<string, PackageBin>>;
	/**
	 * This machine's copy; for a golang package, the directory on the place
	 * it was built on (`LanguageServerPackages.build`).
	 */
	readonly directory: string;
}

export interface LanguageServerPackagesOptions {
	/** `<userData>/devhub/language-servers`. */
	readonly root: string;
	readonly fetcher: PackageFetcher;
	/** npm, to run here (`npm.ts`); asked only for an npm package. */
	npm(): Promise<NpmProgram>;
	/** The Python a pypi package runs on; default `PYTHON`. */
	readonly python?: PythonPin;
	/** pip's index; default PyPI's. */
	readonly pypiIndex?: string;
	/** This machine, as a place: where pip runs. Default `LocalRuntime`. */
	readonly local?: PackagePlace;
	/** How often mason-registry's latest release is asked for (`REGISTRY_CHECK_MS`). */
	readonly registryCheckEveryMs?: number;
	now(): Date;
	log(line: string): void;
}

/** A package had on a place: installed, and the directory it is in there. */
interface PackageOnPlace {
	readonly installed: InstalledPackage;
	readonly directory: string;
	readonly target: PlaceTarget;
}

interface Attempt {
	readonly server: PackageAsked;
	/** The servers it is for, by name. */
	readonly wanting: Set<string>;
	readonly had: Promise<PackageOnPlace>;
	/** How it failed: in which round (`tryAgain`), when, and the words; none while it is under way. */
	failed?: {
		readonly round: number;
		readonly at: number;
		readonly said: string;
	};
}

/** How long a failure stands before a file of the server's language, opened, has it tried again. */
const FAILURE_STANDS_MS = 60_000;

/** The place a server runs on, as far as packages are concerned. */
export type PackagePlace = Pick<
	ToolchainRuntime,
	| "id"
	| "names"
	| "home"
	| "exec"
	| "nodeProgram"
	| "environment"
	| "resolveProgram"
>;

export class LanguageServerPackages {
	readonly #options: LanguageServerPackagesOptions;
	readonly #lock: PackageLock;
	readonly feed: RegistryFeed;
	readonly pythons: Pythons;
	readonly #local: PackagePlace;
	readonly #targets = new WeakMap<PackagePlace, Promise<PlaceTarget>>();
	readonly #installs = new Map<string, Promise<InstalledPackage>>();
	readonly #builds = new WeakMap<
		PackagePlace,
		Map<string, Promise<InstalledPackage>>
	>();
	/**
	 * A package for a place: under way, or failed, by its place and
	 * `<name>@<version asked for>`. Every Workspace's host is given that one
	 * attempt. A failure stands, given to whoever asks, until somebody who
	 * wants the package looks again: `tryAgain`, `lookAgain`. Never by a timer.
	 */
	readonly #attempts = new WeakMap<PackagePlace, Map<string, Attempt>>();
	#round = 0;
	readonly #changed = new Listeners<() => void>();
	readonly #archives = new Map<
		string,
		Promise<{ sha256: string; tgz: Uint8Array }>
	>();

	constructor(options: LanguageServerPackagesOptions) {
		this.#options = options;
		this.#lock = new PackageLock(join(options.root, "lock.json"));
		this.#local = options.local ?? new LocalRuntime();
		this.pythons = new Pythons({
			root: options.root,
			fetcher: options.fetcher,
			pin: options.python ?? PYTHON,
			log: (line) => options.log(line),
		});
		this.feed = new RegistryFeed({
			root: options.root,
			fetcher: options.fetcher,
			...(options.registryCheckEveryMs === undefined
				? {}
				: { checkEveryMs: options.registryCheckEveryMs }),
			now: () => options.now(),
			log: (line) => options.log(line),
		});
	}

	/** The registry DevHub follows; its checks start with the first need. */
	registry(): Promise<MasonRegistry> {
		this.feed.start();
		return this.feed.current();
	}

	target(place: PackagePlace): Promise<PlaceTarget> {
		let known = this.#targets.get(place);
		if (known === undefined) {
			known = probeTarget(place);
			this.#targets.set(place, known);
			known.catch(() => this.#targets.delete(place));
		}
		return known;
	}

	/**
	 * `server` run out of the package `asked` for, on `place`: its command
	 * the delivered bin, or `unavailable` saying why not.
	 */
	async installed(
		server: LspServerConfigWire,
		asked: PackageAsked,
		place: PackagePlace,
	): Promise<LspServerConfigWire> {
		const { said, logged } = failedWords(asked.package, place);
		let had: PackageOnPlace;
		try {
			had = await this.#onPlace(server.name, asked, place);
		} catch (failure: unknown) {
			// Logged by the one attempt.
			return { ...server, unavailable: said(failure) };
		}
		try {
			return {
				...server,
				...(await this.#commandOf(server.command, place, had)),
			};
		} catch (failure: unknown) {
			this.#options.log(logged(failure));
			return { ...server, unavailable: said(failure) };
		}
	}

	/** What failed is tried again when it is next asked for; what is under way goes on. */
	tryAgain(): void {
		this.#round += 1;
	}

	/**
	 * A file of the servers `wanting` was opened on `place`, and they do not
	 * run: a package of theirs that failed there a minute ago or more is
	 * tried again now. Nobody is told anything unless it comes out otherwise
	 * (`onDidChange`).
	 */
	lookAgain(place: PackagePlace, wanting: readonly string[]): void {
		const now = this.#options.now().getTime();
		for (const one of [...(this.#attempts.get(place)?.values() ?? [])])
			if (
				one.failed !== undefined &&
				now - one.failed.at >= FAILURE_STANDS_MS &&
				wanting.some((name) => one.wanting.has(name))
			)
				// Its failure is logged by the attempt, as every one's is.
				this.#attempt(one.server, place, one.wanting).had.catch(
					() => undefined,
				);
	}

	/**
	 * A package that had failed was had, or failed for another reason: every
	 * host given the failure is to ask again.
	 */
	onDidChange(listener: () => void): void {
		this.#changed.add(listener);
	}

	/** The package on `place`, by the one attempt every asker shares (`#attempts`). */
	#onPlace(
		name: string,
		server: PackageAsked,
		place: PackagePlace,
	): Promise<PackageOnPlace> {
		const known = this.#attempts.get(place)?.get(attemptKey(server));
		const attempt =
			known !== undefined &&
			(known.failed === undefined || known.failed.round === this.#round)
				? known
				: this.#attempt(server, place, known?.wanting);
		attempt.wanting.add(name);
		return attempt.had;
	}

	/** A new attempt, in the place of one that failed. */
	#attempt(
		server: PackageAsked,
		place: PackagePlace,
		wanting = new Set<string>(),
	): Attempt {
		let byPlace = this.#attempts.get(place);
		if (byPlace === undefined) {
			byPlace = new Map();
			this.#attempts.set(place, byPlace);
		}
		const attempts = byPlace;
		const key = attemptKey(server);
		const before = attempts.get(key)?.failed;
		const attempt: Attempt = {
			server,
			wanting,
			had: this.#bring(server, place),
		};
		attempts.set(key, attempt);
		const changed = (): void => {
			if (before !== undefined) this.#changed.tell();
		};
		attempt.had.then(
			() => {
				// Had: asked again, it is found installed.
				attempts.delete(key);
				changed();
			},
			(failure: unknown) => {
				const words = failedWords(server.package, place);
				const said = words.said(failure);
				attempt.failed = {
					round: this.#round,
					at: this.#options.now().getTime(),
					said,
				};
				this.#options.log(words.logged(failure));
				if (said !== before?.said) changed();
			},
		);
		return attempt;
	}

	async #bring(
		server: PackageAsked,
		place: PackagePlace,
	): Promise<PackageOnPlace> {
		const registry = await this.registry();
		const spec = registry.get(server.package);
		const version = server.version ?? this.#lock.get(server.package)?.version;
		const target = await this.target(place);
		const plan = planPackage(spec, version, target);
		// A golang package is built where it runs; any other is installed
		// here and delivered.
		const installed =
			plan.kind === "golang"
				? await this.build(plan, place, registry.tag)
				: await this.install(plan, target, registry.tag);
		return {
			installed,
			target,
			directory:
				place.id === THIS_MACHINE || plan.kind === "golang"
					? installed.directory
					: (await this.deliver(installed, place)).directory,
		};
	}

	/** What runs `command`, or the package's one bin: by what the bin needs on the place. */
	async #commandOf(
		command: readonly string[],
		place: PackagePlace,
		{ installed, directory, target }: PackageOnPlace,
	): Promise<Pick<LspServerConfigWire, "command" | "env" | "delivered">> {
		const words = command.length > 0 ? command : onlyBin(installed);
		const [program = "", ...rest] = words;
		const bin = installed.bins[program];
		if (bin === undefined) {
			throw new PackageRefused(
				`${installed.package} ${installed.version} に ${program} という実行ファイルはありません。あるのは ${Object.keys(installed.bins).join(", ") || "なし"} です`,
			);
		}
		const file = posix.join(directory, bin.path);
		// The words before `rest` are DevHub's own, installed and delivered
		// by it (`delivered`); the server's arguments are not.
		if (bin.python === true)
			return {
				command: [await this.pythons.on(place, target), "-I", file, ...rest],
				delivered: 3,
			};
		if (!bin.node) return { command: [file, ...rest], delivered: 1 };
		const node: NodeProgram = await place.nodeProgram();
		if (node.kind === "unavailable") {
			throw new Refusal(
				`実行ファイル ${program} は JavaScript ですが、DevHub の Node がありません: ${node.reason.message}`,
				`実行ファイル ${program} は JavaScript ですが、DevHub の Node がありません: ${node.reason.shown}`,
			);
		}
		return {
			command: [node.path, file, ...rest],
			delivered: 2,
			...(Object.keys(node.environment).length === 0
				? {}
				: { env: { ...node.environment } }),
		};
	}

	/** The package installed here for one target, once. */
	install(
		plan: PackagePlan,
		place: PlaceTarget,
		registry: string,
	): Promise<InstalledPackage> {
		if (plan.kind === "golang") return this.build(plan, this.#local, registry);
		const key = `${plan.package}@${plan.version}/${plan.target}`;
		let known = this.#installs.get(key);
		if (known === undefined) {
			known = this.#install(plan, place, registry);
			this.#installs.set(key, known);
			known.catch(() => this.#installs.delete(key));
		}
		return known;
	}

	#directory(plan: PackagePlan): string {
		return join(
			this.#options.root,
			"packages",
			plan.package,
			plan.version,
			plan.target,
		);
	}

	async #install(
		plan: PackagePlan,
		place: PlaceTarget,
		registry: string,
	): Promise<InstalledPackage> {
		const directory = this.#directory(plan);
		const manifest = join(directory, PACKAGE_MANIFEST);
		if (existsSync(manifest)) {
			return {
				...(JSON.parse(readFileSync(manifest, "utf8")) as Omit<
					InstalledPackage,
					"directory"
				>),
				directory,
			};
		}
		const said = `${plan.package} ${plan.version} (${plan.target})`;
		try {
			const record = await replaceDirectory(directory, async (staging) => {
				let artifacts: LockedArtifact[];
				if (plan.kind === "files") {
					artifacts = [];
					for (const one of plan.downloads) {
						const bytes = await download(this.#options.fetcher, one.url);
						artifacts.push({
							url: one.url,
							digest: createHash("sha256").update(bytes).digest("hex"),
						});
						let entries;
						try {
							entries = unpackDownload(posix.basename(one.out), bytes);
						} catch (failure: unknown) {
							throw new Refusal(
								`${one.url} could not be unpacked: ${failureText(failure)}`,
								`${one.url} を展開できませんでした。ダウンロードが途中で切れたか、DevHub の扱えない中身です。もう一度試してください。それでも同じなら、このパッケージは DevHub では使えません。${OWN_SERVER}`,
								{ cause: failure },
							);
						}
						writeEntries(join(staging, posix.dirname(one.out)), entries);
					}
				} else if (plan.kind === "pypi") {
					const here = await this.target(this.#local);
					const python = await this.pythons.here(this.pythons.build(here));
					// The place must have a Python of DevHub's, said before pip runs.
					this.pythons.build(place);
					artifacts = await pipInstall(
						{
							python,
							version: this.pythons.version,
							index: this.#options.pypiIndex ?? PYPI_INDEX,
						},
						staging,
						plan.specs,
						place,
						here,
						join(this.#options.root, "pip-cache"),
					);
				} else if (plan.kind === "npm") {
					const npm = await this.#options.npm();
					const skipped = await npmInstall(
						npm,
						staging,
						plan.specs,
						place,
						join(this.#options.root, "npm-cache"),
					);
					for (const script of skipped)
						this.#options.log(
							`${said}: npm did not run ${script}: DevHub runs no package's script`,
						);
					artifacts = npmArtifacts(staging);
				} else {
					throw new Error(`a ${plan.kind} package is not installed here`);
				}
				this.#lock.verifyAndRecord(
					plan.package,
					plan.version,
					plan.source.replace(/@[^@]*$/u, ""),
					plan.target,
					artifacts,
					registry,
					this.#options.now(),
				);
				const record: Omit<InstalledPackage, "directory"> = {
					package: plan.package,
					version: plan.version,
					target: plan.target,
					registry,
					bins: resolveBins(staging, plan),
				};
				writeFileSync(
					join(staging, PACKAGE_MANIFEST),
					`${JSON.stringify(record, null, 2)}\n`,
				);
				return record;
			});
			this.#options.log(
				`installed ${said} from ${plan.source} (mason-registry ${registry})`,
			);
			return { ...record, directory };
		} catch (failure: unknown) {
			if (failure instanceof PackageRefused) throw failure;
			throw about(said, failure);
		}
	}

	/**
	 * A golang package built on `place` with its own `go` (`golang.ts`),
	 * once per place, package, version and target: here under
	 * `<root>/packages/`, elsewhere under
	 * `~/.devhub-server/language-servers/packages/`, Go's state beside it.
	 */
	build(
		plan: GolangPlan,
		place: PackagePlace,
		registry: string,
	): Promise<InstalledPackage> {
		let byPlace = this.#builds.get(place);
		if (byPlace === undefined) {
			byPlace = new Map();
			this.#builds.set(place, byPlace);
		}
		const key = `${plan.package}@${plan.version}/${plan.target}`;
		let known = byPlace.get(key);
		if (known === undefined) {
			known = this.#build(plan, place, registry);
			const builds = byPlace;
			builds.set(key, known);
			known.catch(() => builds.delete(key));
		}
		return known;
	}

	async #build(
		plan: GolangPlan,
		place: PackagePlace,
		registry: string,
	): Promise<InstalledPackage> {
		const said = `${plan.package} ${plan.version} (${plan.target})`;
		try {
			const here = place.id === THIS_MACHINE;
			const base = here
				? this.#options.root
				: posix.join(
						await place.home(),
						deliveredDirectory("language-servers"),
					);
			const directory = here
				? this.#directory(plan)
				: posix.join(base, "packages", plan.package, plan.version, plan.target);
			const bins = golangBins(plan);
			const kept = await builtManifest(place, directory, PACKAGE_MANIFEST);
			if (kept !== undefined)
				return {
					...(JSON.parse(kept) as Omit<InstalledPackage, "directory">),
					bins,
					directory,
				};
			const built = await goBuild(
				place,
				plan,
				{ directory, go: posix.join(base, "go") },
				bins,
			);
			const record: Omit<InstalledPackage, "directory"> = {
				package: plan.package,
				version: plan.version,
				target: plan.target,
				registry,
				bins,
			};
			try {
				this.#lock.verifyAndRecord(
					plan.package,
					plan.version,
					plan.source.replace(/@[^@]*$/u, ""),
					plan.target,
					built.artifacts,
					registry,
					this.#options.now(),
				);
				await goFinish(
					place,
					built,
					directory,
					PACKAGE_MANIFEST,
					`${JSON.stringify(record, null, 2)}\n`,
				);
			} catch (failure: unknown) {
				await goDiscard(place, built);
				throw failure;
			}
			this.#options.log(
				`built ${said}${machineWhere(place.names)} from ${plan.source} with ${built.goVersion || "its go"} (mason-registry ${registry})`,
			);
			return { ...record, directory };
		} catch (failure: unknown) {
			if (failure instanceof PackageRefused) throw failure;
			throw about(said, failure);
		}
	}

	/** The installed tree as one gzipped tar, by its digest; kept beside it. */
	archive(
		installed: InstalledPackage,
	): Promise<{ sha256: string; tgz: Uint8Array }> {
		let known = this.#archives.get(installed.directory);
		if (known === undefined) {
			known = (async () => {
				const path = `${installed.directory}.tgz`;
				if (
					existsSync(path) &&
					statSync(path).mtimeMs >=
						statSync(join(installed.directory, PACKAGE_MANIFEST)).mtimeMs
				) {
					const tgz = new Uint8Array(await readFile(path));
					return {
						sha256: createHash("sha256").update(tgz).digest("hex"),
						tgz,
					};
				}
				const tgz = gzip(treeTar(installed.directory));
				await replaceFile(path, (staged) => writeFile(staged, tgz));
				return { sha256: createHash("sha256").update(tgz).digest("hex"), tgz };
			})();
			this.#archives.set(installed.directory, known);
			known.catch(() => this.#archives.delete(installed.directory));
		}
		return known;
	}

	/** The package on `place`, delivered by its archive's digest. */
	async deliver(
		installed: InstalledPackage,
		place: PackagePlace,
	): Promise<{ directory: string }> {
		const { sha256, tgz } = await this.archive(installed);
		return deliverArchive(place, KIND, sha256, tgz);
	}
}

/** What names a package and the version asked for, in a server's settings. */
type PackageAsked = Pick<LanguageServerConfig, "version"> & {
	readonly package: string;
};

function attemptKey(server: PackageAsked): string {
	return `${server.package}@${server.version ?? ""}`;
}

/** What is said, and what is logged, of a package `place` could not have. */
function failedWords(
	name: string,
	place: PackagePlace,
): {
	readonly said: (failure: unknown) => string;
	readonly logged: (failure: unknown) => string;
} {
	const line = (why: string): string =>
		`${joined(machinePrefix(place.names, "で"), "言語サーバーの")}パッケージ ${name} を用意できませんでした: ${why}`;
	return {
		said: (failure) => line(reasonOf(failure).shown),
		logged: (failure) => line(reasonOf(failure).message),
	};
}

/** A failure of `said` (a package at a version for a target), naming it. */
function about(said: string, failure: unknown): Refusal {
	const { message, shown } = reasonOf(failure);
	return new Refusal(`${said}: ${message}`, `${said}: ${shown}`);
}

function onlyBin(installed: InstalledPackage): string[] {
	const names = Object.keys(installed.bins);
	if (names.length === 1) return [names[0] ?? ""];
	throw new PackageRefused(
		`${installed.package} には${names.length === 0 ? "実行ファイルがありません" : `実行ファイルが ${names.join(", ")} とあります`}。command に、実行するものを引数と一緒に設定してください`,
	);
}

/**
 * Each bin of `plan` as a file in `directory` (mason's `link.lua`): a path,
 * `exec:<path>`, `npm:<bin>`, `node:<path>`, or a pypi package's
 * `pypi:<script>`/`pyvenv:<module>` (`pythonBin`); any other kind (a Java,
 * a .NET program) is refused, naming it. A file bin is made executable.
 */
export function resolveBins(
	directory: string,
	plan: PackagePlan,
): Record<string, PackageBin> {
	const bins: Record<string, PackageBin> = {};
	for (const [name, expression] of Object.entries(plan.bins)) {
		const delegated = /^([a-z-]+):(.+)$/u.exec(expression);
		const kind = delegated?.[1];
		const target = delegated?.[2] ?? expression;
		let bin: PackageBin;
		if (kind === "pypi" || kind === "pyvenv") {
			if (plan.kind !== "pypi")
				throw new PackageRefused(
					`${plan.package} の実行ファイル ${name} は ${kind} のプログラム (${expression}) ですが、パッケージが pypi のものではありません`,
				);
			const made = pythonBin(directory, plan.package, name, kind, target);
			bin = made.python
				? { path: made.path, node: false, python: true }
				: { path: made.path, node: false };
		} else if (delegated === null || kind === "exec") {
			bin = { path: posix.normalize(target), node: false };
		} else if (kind === "node") {
			bin = { path: posix.normalize(target), node: true };
		} else if (kind === "npm") {
			bin = { path: npmBin(directory, target), node: true };
		} else {
			throw new PackageRefused(
				`${plan.package} の実行ファイル ${name} は ${kind ?? ""} のプログラム (${expression}) で、DevHub は実行しません`,
			);
		}
		const file = join(directory, withinPackage(plan.package, name, bin.path));
		if (!existsSync(file))
			throw new PackageRefused(
				`${plan.package} の実行ファイル ${name} は ${bin.path} ですが、パッケージにありません`,
			);
		const real = realpathSync(file);
		const root = realpathSync(directory);
		if (!isWithin(real, root))
			throw new PackageRefused(
				`${plan.package} の実行ファイル ${name} は ${bin.path} で、パッケージの外につながっています`,
			);
		if (!bin.node && bin.python !== true) makeExecutable(real);
		bins[name] = bin;
	}
	return bins;
}
