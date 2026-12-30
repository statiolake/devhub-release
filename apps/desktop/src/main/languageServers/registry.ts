/**
 * mason-registry (https://github.com/mason-org/mason-registry, Apache-2.0),
 * read: a release's compiled `registry.json`, and a package's recipe for one
 * place, as mason.nvim compiles it (`mason-core/installer/compiler/`;
 * `docs/language-servers.md`, "The recipe").
 */

import { LAST_LINES } from "../../model/restartBudget.js";
import { HOST_CONFIGURATION_TIMEOUT_MS } from "../../ipc/extensionHost.js";
import { MINUTE_MS } from "../../model/clock.js";
import { leadsOut } from "../../model/pathWithin.js";
import type { PackageLockEntry } from "./lock.js";
import { endedAs, type ProgramEnded } from "../../model/endedWords.js";
import { childEnvironmentMade } from "../shell/loginEnvironment.js";
import { runToEnd, type ProgramRun } from "../terminal/programRun.js";
import { isRecord, isStringList } from "../../model/record.js";
import { readZip, unreadableArchive } from "./archive.js";
import { interpolateAll } from "./expr.js";
import { githubAssetUrl, MASON_REGISTRY } from "./fetch.js";
import {
	coalesceByTarget,
	placeTargetName,
	candidateTargets,
	type PlaceTarget,
	type Targeted,
	anyHolds,
} from "./target.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import { isPartName, isNamesOnly } from "../../model/pathNames.js";
import { saidBy } from "../process/lineProcess.js";

const FILE_UNNAMED = "のファイルの名前が、パッケージの一覧に書かれていません。";

/** The fields DevHub reads. */
export interface RegistryPackage {
	readonly name: string;
	readonly licenses?: readonly string[];
	readonly source: RegistrySource;
	readonly bin?: Readonly<Record<string, string>>;
	readonly deprecation?: { readonly message?: string };
}

export interface RegistrySource {
	readonly id: string;
	readonly asset?: unknown;
	readonly download?: unknown;
	readonly build?: unknown;
	readonly extra_packages?: readonly string[];
	readonly supported_platforms?: readonly string[];
	readonly version_overrides?: readonly (RegistrySource & {
		readonly constraint: string;
	})[];
	readonly [key: string]: unknown;
}

/**
 * By pip, npm or the place's `go`. Under the host's wait for its servers, so
 * one that takes longer is said before that ends.
 */
export const SERVER_INSTALL_TIMEOUT_MS =
	HOST_CONFIGURATION_TIMEOUT_MS - MINUTE_MS;

interface InstallerEnd extends Pick<ProgramEnded, "code"> {
	/** Its errors last. */
	readonly output: string;
}

export async function runInstaller(
	run: Pick<ProgramRun, "file" | "args"> &
		Required<Pick<ProgramRun, "name" | "cwd" | "env">>,
): Promise<InstallerEnd> {
	const { code, stdout, stderr } = await runToEnd({
		...run,
		env: { ...(await childEnvironmentMade()), ...run.env },
		timeoutMs: SERVER_INSTALL_TIMEOUT_MS,
	});
	return {
		code,
		output: `${stdout.toString("utf8")}${stderr.toString("utf8")}`,
	};
}

export const BUILDS_NOTHING = "DevHub はビルドしません。";

const NOT_BUILT_HERE = `ソースからビルドするパッケージで、${BUILDS_NOTHING}`;

export class PackageRefused extends Refusal {
	override readonly name = "PackageRefused";
}

export function withinPackage(
	packageName: string,
	name: string,
	path: string,
): string {
	if (leadsOut(path))
		throw new PackageRefused(
			`${packageName} の実行ファイル ${name} がパッケージの外にあります (${path})`,
		);
	return path;
}

/** `why` is for the person. */
export function cannotInstall(message: string, why: string): PackageRefused {
	return new PackageRefused(message, `${why}${OWN_SERVER}`);
}

export const OWN_SERVER =
	"自分でインストールした言語サーバーなら、設定の [editor.language_servers] で、package を付けずに command に指定して使えます。";

/** A purl (`pkg:github/rust-lang/rust-analyzer@2026-11-30`), read. */
export interface Purl {
	readonly type: string;
	readonly namespace: string | undefined;
	readonly name: string;
	readonly version: string;
	/** `?extra=all` → `{ extra: "all" }`. */
	readonly qualifiers: Readonly<Record<string, string>>;
	/** `#cmd/staticcheck` → `cmd/staticcheck`; absent without one. */
	readonly subpath?: string;
}

export function parsePurl(id: string): Purl {
	const match = /^pkg:([a-z]+)\/(.+?)@([^?#]+)(?:\?([^#]*))?(?:#(.*))?$/u.exec(
		id,
	);
	if (match === null)
		throw cannotInstall(
			`the registry's source id ${id} is not a purl DevHub reads`,
			`このパッケージの入手先（${id}）を、DevHub は読めません。`,
		);
	const path = (match[2] ?? "")
		.split("/")
		.map((part) => decodeURIComponent(part));
	const name = path.pop() ?? "";
	// Decoded first: an encoded `..` is one too.
	const subpath = decodeURIComponent(match[5] ?? "")
		.split("/")
		.filter(isPartName)
		.join("/");
	return {
		type: match[1] ?? "",
		namespace: path.length === 0 ? undefined : path.join("/"),
		name,
		version: decodeURIComponent(match[3] ?? ""),
		qualifiers: Object.fromEntries(new URLSearchParams(match[4] ?? "")),
		...(subpath === "" ? {} : { subpath }),
	};
}

export class MasonRegistry {
	readonly #packages: ReadonlyMap<string, RegistryPackage>;
	readonly tag: string;

	constructor(packages: readonly RegistryPackage[], tag: string) {
		this.#packages = new Map(packages.map((one) => [one.name, one]));
		this.tag = tag;
	}

	get(name: string): RegistryPackage {
		const found = this.#packages.get(name);
		if (found === undefined) {
			throw new PackageRefused(
				`mason-registry ${this.tag} has no package named ${name}`,
				`パッケージの一覧（mason-registry ${this.tag}）に ${name} はありません。設定の package の名前を確かめてください。`,
			);
		}
		return found;
	}

	static fromZip(bytes: Uint8Array, tag: string): MasonRegistry {
		const entry = readZip(bytes).find(
			(one) => one.kind === "file" && one.path === "registry.json",
		);
		if (entry?.kind !== "file")
			throw new Error(
				`mason-registry ${tag}'s ${MASON_REGISTRY.asset} holds no registry.json`,
			);
		const parsed = JSON.parse(new TextDecoder().decode(entry.bytes)) as unknown;
		if (!Array.isArray(parsed))
			throw new Error(
				`mason-registry ${tag}'s registry.json is not a list of packages`,
			);
		return new MasonRegistry(parsed as RegistryPackage[], tag);
	}
}

// --- one package, for one place ---------------------------------------------

type Candidate = Targeted & { readonly [key: string]: unknown };

export interface PlannedDownload {
	readonly url: string;
	/** Where it goes in the package, as mason places it (`libexec/x.tar.gz`). */
	readonly out: string;
}

export interface PlannedPackage
	extends Pick<PackageLockEntry, "package" | "version" | "source"> {
	readonly target: string;
	/** Bin name → mason's bin expression, interpolated (`exec:libexec/bin/x`). */
	readonly bins: Readonly<Record<string, string>>;
}

interface RegistryPlan<K extends "npm" | "pypi" | "golang">
	extends PlannedPackage {
	readonly kind: K;
	/**
	 * What its program is told to install: `name@version` for npm,
	 * `name[extras]==version` for pip, `<module>[/<subpath>]@<version>` for `go
	 * install`; then each extra package.
	 */
	readonly specs: readonly string[];
}

export type PackagePlan =
	| (PlannedPackage & {
			readonly kind: "files";
			readonly downloads: readonly PlannedDownload[];
	  })
	| RegistryPlan<"npm">
	| RegistryPlan<"pypi">
	| RegistryPlan<"golang">;
interface SemVer {
	readonly parts: readonly number[];
}

function semver(text: string): SemVer | undefined {
	const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/u.exec(text);
	if (match === null) return undefined;
	return { parts: [1, 2, 3].map((index) => Number(match[index] ?? 0)) };
}

function compare(a: SemVer, b: SemVer): number {
	for (const [index, part] of a.parts.entries()) {
		const other = b.parts[index] ?? 0;
		if (part !== other) return part - other;
	}
	return 0;
}

/**
 * mason's `coalesce_source`: an override whose constraint holds, last first.
 */
export function sourceFor(
	source: RegistrySource,
	version: string | undefined,
): RegistrySource {
	if (version !== undefined && source.version_overrides !== undefined) {
		const requested = semver(version);
		for (const override of [...source.version_overrides].reverse()) {
			const [kind, constraint = ""] = override.constraint.split(/:(.*)/su);
			if (kind !== "semver" || requested === undefined) continue;
			const rule = semver(constraint.replace(/^[<>]=/u, ""));
			if (rule === undefined) continue;
			const order = compare(requested, rule);
			const holds = constraint.startsWith("<=")
				? order <= 0
				: constraint.startsWith(">=")
					? order >= 0
					: order === 0;
			if (holds) {
				const { constraint: _constraint, ...rest } = override;
				return rest;
			}
		}
	}
	const { version_overrides: _overrides, ...rest } = source;
	return rest;
}

/** `x.tar.gz:libexec/` → its source name and where it goes (`libexec/x.tar.gz`). */
function placement(file: string): { source: string; out: string } {
	const [source = "", out = source] = file.split(":");
	return { source, out: out.endsWith("/") ? `${out}${source}` : out };
}

function filesOf(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (isStringList(value)) return value as string[];
	return [];
}

/** How the refusal of a bin of that kind starts. */
export const binNamed = (
	packageName: string,
	name: string,
	expression: string,
): string =>
	`${packageName} の実行ファイル ${name} は ${readBin(expression).kind} のプログラム (${expression}) `;

/**
 * mason's bin expression. `exec` is the file itself, which a bare path is too.
 */
export function readBin(expression: string): {
	readonly kind: string;
	readonly target: string;
} {
	const named = /^([a-z-]+):(.+)$/u.exec(expression);
	return named === null
		? { kind: "exec", target: expression }
		: { kind: named[1]!, target: named[2]! };
}

/** A source's id without its version: `pkg:npm/pyright`. */
const withoutVersion = (id: string): string => id.replace(/@[^@]*$/u, "");

export const sourceName = (plan: PackagePlan): string =>
	withoutVersion(plan.source);

/** At the registry's own version when none is given. */
export function planPackage(
	spec: RegistryPackage,
	version: string | undefined,
	place: PlaceTarget,
): PackagePlan {
	const plan = recipe(spec, version, place);
	if (plan.kind === "files") {
		for (const one of plan.downloads) {
			const unreadable = unreadableArchive(one.out);
			if (unreadable !== undefined)
				throw cannotInstall(
					`${plan.package} ${plan.version} (${sourceName(plan)}) for ${plan.target}: ${unreadable.message}`,
					unreadable.shown,
				);
		}
	}
	return plan;
}

function recipe(
	spec: RegistryPackage,
	version: string | undefined,
	place: PlaceTarget,
): PackagePlan {
	const target = placeTargetName(place);
	const source = sourceFor(spec.source, version);
	const purl = parsePurl(source.id);
	const resolved = version ?? purl.version;
	const said = `${spec.name} ${resolved} (${withoutVersion(source.id)}) for ${target}`;
	const named = `${spec.name} ${resolved} `;
	// Both name folders of the install's.
	if (!isNamesOnly(spec.name) || !isNamesOnly(resolved))
		throw cannotInstall(
			`${said}: its name or version leads out of the folder of the packages`,
			`${named}は、名前かバージョンがパッケージのフォルダの外を指すため、インストールできません。`,
		);
	if (
		source.supported_platforms !== undefined &&
		!anyHolds(source.supported_platforms, place)
	) {
		throw cannotInstall(
			`${said}: the package supports ${source.supported_platforms.join(", ")} only`,
			`${named}は ${target} に対応していません（対応しているのは ${source.supported_platforms.join("、")}）。`,
		);
	}
	const builtFromSource = (): PackageRefused =>
		cannotInstall(
			`${said}: it is built from source on the machine it runs on (a "build" recipe), which DevHub does not do`,
			`${named}は、使うマシンで${NOT_BUILT_HERE}`,
		);
	const planned = {
		package: spec.name,
		version: resolved,
		source: source.id,
		target,
	};
	const context = { version: resolved };
	const bins = (
		sourceContext: Record<string, unknown>,
	): Record<string, string> => {
		const interpolated = interpolateAll(
			spec.bin ?? {},
			{
				version: resolved,
				source: sourceContext,
			},
			place,
		);
		return Object.fromEntries(
			Object.entries(interpolated).filter(([, value]) => value !== ""),
		);
	};
	const noneForTarget = (
		candidates: unknown,
		none: string,
		nothing: string,
	) => {
		const { message, shown } = libcNote(place);
		const has = candidateTargets(candidates as never);
		return cannotInstall(
			`${said}: ${none} for this target (it has ${has.join(", ")})${message}`,
			`${named}${nothing}がありません（あるのは ${has.join("、")}）。${shown}`,
		);
	};
	switch (purl.type) {
		case "github": {
			if (source.asset === undefined) {
				throw builtFromSource();
			}
			const chosen = coalesceByTarget<Candidate>(
				interpolateAll(source.asset as Candidate | Candidate[], context, place),
				place,
			);
			if (chosen === undefined) {
				throw noneForTarget(
					source.asset,
					"the release has no asset",
					`のリリースに、${target} 向けのファイル`,
				);
			}
			const files = filesOf(chosen["file"]);
			if (files.length === 0)
				throw cannotInstall(
					`${said}: the asset names no file`,
					`${named}${FILE_UNNAMED}`,
				);
			const repository = `${purl.namespace ?? ""}/${purl.name}`;
			const placed = files.map(placement);
			const normalized = {
				...chosen,
				file:
					typeof chosen["file"] === "string"
						? (placed[0]?.out ?? "")
						: placed.map((one) => one.out),
			};
			return {
				kind: "files",
				...planned,
				downloads: placed.map((one) => ({
					url: githubAssetUrl(repository, resolved, one.source),
					out: one.out,
				})),
				bins: bins({ ...source, asset: normalized }),
			};
		}
		case "generic": {
			if (source.download === undefined) {
				throw builtFromSource();
			}
			const chosen = coalesceByTarget<Candidate>(
				source.download as Candidate | Candidate[],
				place,
			);
			if (chosen === undefined) {
				throw noneForTarget(
					source.download,
					"it has no download",
					`に、${target} 向けのダウンロード`,
				);
			}
			const interpolated = interpolateAll(chosen, context, place);
			const files = interpolated["files"];
			if (!isRecord(files))
				throw cannotInstall(
					`${said}: the download names no files`,
					`${named}${FILE_UNNAMED}`,
				);
			return {
				kind: "files",
				...planned,
				downloads: Object.entries(files as Record<string, string>).map(
					([out, url]) => ({ url, out }),
				),
				bins: bins({ ...source, download: interpolated }),
			};
		}
		case "npm": {
			const name =
				purl.namespace === undefined
					? purl.name
					: `${purl.namespace}/${purl.name}`;
			return {
				kind: "npm",
				...planned,
				specs: [`${name}@${resolved}`, ...(source.extra_packages ?? [])],
				bins: bins({ ...source }),
			};
		}
		case "pypi": {
			const extra = purl.qualifiers["extra"];
			return {
				kind: "pypi",
				...planned,
				source: source.id.replace(/\?.*$/u, ""),
				specs: [
					`${purl.name}${extra === undefined || extra === "" ? "" : `[${extra}]`}==${resolved}`,
					...(source.extra_packages ?? []),
				],
				bins: bins({ ...source }),
			};
		}
		case "golang": {
			// mason's `get_package_name`: namespace/name[/subpath].
			const module = [purl.namespace, purl.name, purl.subpath]
				.filter((part) => part !== undefined)
				.join("/");
			return {
				kind: "golang",
				...planned,
				source: source.id.replace(/#.*$/u, ""),
				specs: [
					`${module}@${resolved}`,
					...(source.extra_packages ?? []).map((one) => `${one}@latest`),
				],
				bins: bins({ ...source }),
			};
		}
		case "cargo":
			throw cannotInstall(
				`${said}: a ${purl.type} package is built from source with its toolchain, which DevHub does not do; set \`command\` to a ${purl.name} you built`,
				`${named}は ${purl.type} で${NOT_BUILT_HERE}`,
			);
		default:
			throw cannotInstall(
				`${said}: DevHub installs github, generic, npm, pypi and golang packages, not ${purl.type}`,
				`${named}は ${purl.type} のパッケージです。DevHub がインストールできるのは github、generic、npm、pypi、golang のパッケージです。`,
			);
	}
}

function libcNote(place: PlaceTarget): Reason {
	return place.os === "linux" && place.libc === undefined
		? {
				message: `; DevHub could not tell this place's C library (${place.libcSaid ?? "nothing said"}), so no _gnu or _musl asset matched`,
				shown:
					"C ライブラリの種類が分からなかったため、_gnu と _musl のファイルは選べませんでした。",
			}
		: { message: "", shown: "" };
}

export function installFailed(
	program: "npm" | "pip",
	specs: readonly string[],
	{ code, output }: InstallerEnd,
): Refusal {
	const asked = `${program} install ${specs.join(" ")}`;
	const last = output.trim().split("\n").slice(-LAST_LINES).join(" / ");
	return new Refusal(
		`${asked} failed (${endedAs({ code })}): ${last}`,
		`${asked} に失敗しました${saidBy(program, last)}。`,
	);
}
