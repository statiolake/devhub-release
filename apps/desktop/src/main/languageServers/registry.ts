/**
 * mason-registry (https://github.com/mason-org/mason-registry, Apache-2.0),
 * read: a release's compiled `registry.json` (which release, and keeping it,
 * is `registryFeed.ts`'s), and a package's recipe for one
 * place (`planPackage`), as mason.nvim compiles it
 * (`mason-core/installer/compiler/`): `version_overrides`,
 * `supported_platforms`, the purl, the asset or download chosen by target,
 * `{{…}}` interpolated, `file:dir/` placements, and the bins.
 *
 * What DevHub installs: `pkg:github` release assets, `pkg:generic`
 * downloads, `pkg:npm`, `pkg:pypi` (wheels, on the Python DevHub
 * delivers: `pip.ts`) and `pkg:golang` (built on the place with the
 * place's own `go`: `golang.ts`). Everything else is refused with its
 * reason (`PackageRefused`), naming the package, the source and the target.
 */

import { readZip, unreadableArchive } from "./archive.js";
import { interpolateAll } from "./expr.js";
import { githubAssetUrl, MASON_REGISTRY } from "./fetch.js";
import {
	coalesceByTarget,
	targetHolds,
	targetName,
	targetsOf,
	type PlaceTarget,
	type Targeted,
} from "./target.js";

/** One package of `registry.json`, the fields DevHub reads. */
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

/** A refusal: what DevHub will not install, said whole. */
export class PackageRefused extends Error {
	override readonly name = "PackageRefused";
}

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
		throw new PackageRefused(
			`the registry's source id ${id} is not a purl DevHub reads`,
		);
	const path = (match[2] ?? "")
		.split("/")
		.map((part) => decodeURIComponent(part));
	const name = path.pop() ?? "";
	const subpath = (match[5] ?? "")
		.split("/")
		.filter((part) => part !== "" && part !== "." && part !== "..")
		.map((part) => decodeURIComponent(part))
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

/** The registry, by package name. */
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
			);
		}
		return found;
	}

	/** From the compiled `registry.json.zip`'s bytes. */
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

/** An asset or a download of the registry: its target, and the rest as it is. */
type Candidate = Targeted & { readonly [key: string]: unknown };

/** A file downloaded into the package: from `url`, at `out` (relative). */
export interface PlannedDownload {
	readonly url: string;
	/** Where it goes in the package, as mason places it (`libexec/x.tar.gz`). */
	readonly out: string;
}

/** What installing a package for one target means. */
export type PackagePlan =
	| {
			readonly kind: "files";
			readonly package: string;
			readonly version: string;
			readonly source: string;
			readonly target: string;
			readonly downloads: readonly PlannedDownload[];
			/** Bin name → mason's bin expression, interpolated (`exec:libexec/bin/x`). */
			readonly bins: Readonly<Record<string, string>>;
	  }
	| {
			readonly kind: "npm";
			readonly package: string;
			readonly version: string;
			readonly source: string;
			readonly target: string;
			/** `name@version`, then the extra packages. */
			readonly specs: readonly string[];
			readonly bins: Readonly<Record<string, string>>;
	  }
	| {
			readonly kind: "pypi";
			readonly package: string;
			readonly version: string;
			readonly source: string;
			readonly target: string;
			/** pip's requirements: `name[extras]==version`, then the extra packages. */
			readonly specs: readonly string[];
			/** `pypi:<script>` or `pyvenv:<module>`. */
			readonly bins: Readonly<Record<string, string>>;
	  }
	| {
			/** Built on the place, with its own `go` (`golang.ts`). */
			readonly kind: "golang";
			readonly package: string;
			readonly version: string;
			readonly source: string;
			readonly target: string;
			/**
			 * `go install`'s arguments, as mason's (`managers/golang.lua`):
			 * `<module>[/<subpath>]@<version>`, then each extra package
			 * `@latest`.
			 */
			readonly specs: readonly string[];
			/** `golang:<bin>`: the file `go install` put in GOBIN. */
			readonly bins: Readonly<Record<string, string>>;
	  };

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

/** The source for `version` (mason's `coalesce_source`): an override whose constraint holds, last first. */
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
	if (Array.isArray(value) && value.every((one) => typeof one === "string"))
		return value as string[];
	return [];
}

/**
 * A package's recipe for `place` at `version` (the registry's own when
 * absent), or a `PackageRefused` that says why there is none.
 */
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
				throw new PackageRefused(
					`${plan.package} ${plan.version} (${plan.source.replace(/@[^@]*$/u, "")}) for ${plan.target}: ${unreadable}`,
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
	const target = targetName(place);
	const source = sourceFor(spec.source, version);
	const purl = parsePurl(source.id);
	const resolved = version ?? purl.version;
	const said = `${spec.name} ${resolved} (${source.id.replace(/@.*$/u, "")}) for ${target}`;
	if (
		source.supported_platforms !== undefined &&
		!source.supported_platforms.some((one) => targetHolds(one, place))
	) {
		throw new PackageRefused(
			`${said}: the package supports ${source.supported_platforms.join(", ")} only`,
		);
	}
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
	switch (purl.type) {
		case "github": {
			if (source.asset === undefined) {
				throw new PackageRefused(
					`${said}: it is built from source on the machine it runs on (a "build" recipe), which DevHub does not do`,
				);
			}
			const chosen = coalesceByTarget<Candidate>(
				interpolateAll(source.asset as Candidate | Candidate[], context, place),
				place,
			);
			if (chosen === undefined) {
				throw new PackageRefused(
					`${said}: the release has no asset for this target (it has ${targetsOf(source.asset as never).join(", ")})${libcNote(place)}`,
				);
			}
			const files = filesOf(chosen["file"]);
			if (files.length === 0)
				throw new PackageRefused(`${said}: the asset names no file`);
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
				package: spec.name,
				version: resolved,
				source: source.id,
				target,
				downloads: placed.map((one) => ({
					url: githubAssetUrl(repository, resolved, one.source),
					out: one.out,
				})),
				bins: bins({ ...source, asset: normalized }),
			};
		}
		case "generic": {
			if (source.download === undefined) {
				throw new PackageRefused(
					`${said}: it is built from source on the machine it runs on (a "build" recipe), which DevHub does not do`,
				);
			}
			const chosen = coalesceByTarget<Candidate>(
				source.download as Candidate | Candidate[],
				place,
			);
			if (chosen === undefined) {
				throw new PackageRefused(
					`${said}: it has no download for this target (it has ${targetsOf(source.download as never).join(", ")})${libcNote(place)}`,
				);
			}
			const interpolated = interpolateAll(chosen, context, place);
			const files = interpolated["files"];
			if (files === null || typeof files !== "object")
				throw new PackageRefused(`${said}: the download names no files`);
			return {
				kind: "files",
				package: spec.name,
				version: resolved,
				source: source.id,
				target,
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
				package: spec.name,
				version: resolved,
				source: source.id,
				target,
				specs: [`${name}@${resolved}`, ...(source.extra_packages ?? [])],
				bins: bins({ ...source }),
			};
		}
		case "pypi": {
			const extra = purl.qualifiers["extra"];
			return {
				kind: "pypi",
				package: spec.name,
				version: resolved,
				source: source.id.replace(/\?.*$/u, ""),
				target,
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
				package: spec.name,
				version: resolved,
				source: source.id.replace(/#.*$/u, ""),
				target,
				specs: [
					`${module}@${resolved}`,
					...(source.extra_packages ?? []).map((one) => `${one}@latest`),
				],
				bins: bins({ ...source }),
			};
		}
		case "cargo":
			throw new PackageRefused(
				`${said}: a ${purl.type} package is built from source with its toolchain, which DevHub does not do; set \`command\` to a ${purl.name} you built`,
			);
		default:
			throw new PackageRefused(
				`${said}: DevHub installs github, generic, npm, pypi and golang packages, not ${purl.type}`,
			);
	}
}

function libcNote(place: PlaceTarget): string {
	return place.os === "linux" && place.libc === undefined
		? `; DevHub could not tell this place's C library (${place.libcSaid ?? "nothing said"}), so no _gnu or _musl asset matched`
		: "";
}
