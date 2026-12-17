/**
 * A `pkg:golang` language server, built on the place it runs on with that
 * place's own `go`, as mason.nvim builds it
 * (`installer/managers/golang.lua`): `go install <module>[/<subpath>]@<version>`,
 * then each `extra_packages` entry `@latest`, with `GOBIN` the package's
 * directory; a `golang:<bin>` bin is the file `<bin>` there.
 *
 * - **The place's `go`**, never one DevHub provides: resolved as main
 *   resolves the person's git and docker (`Runtime.resolveProgram` under
 *   the place's login environment), and run by that absolute path. A place
 *   with no `go` cannot have the package, and says so.
 * - **On the place**, not here: the binary is the place's own build, so it
 *   is not delivered by digest. Here it is built into
 *   `<root>/packages/<name>/<version>/<target>/` like every package; on an
 *   SSH host or in a container into
 *   `~/.devhub-server/language-servers/packages/<name>/<version>/<target>/`.
 *   Staging, then a rename, `devhub-package.json` written last: the
 *   directory holding it is an install.
 * - **Go's state is DevHub's**: `GOPATH`, `GOMODCACHE` and `GOCACHE` are
 *   one area per place (`<root>/go/` here, `…/language-servers/go/` on a
 *   host), shared by every golang package DevHub builds there (gopls and
 *   goimports share golang.org/x/tools), never the person's.
 *   `go install -modcacherw`, so the area can be removed with `rm -rf`;
 *   `GOWORK=off`. A `GOCACHEPROG` (a cache program, outside the area) is
 *   refused, saying so. The rest of the person's Go settings (`GOPROXY`,
 *   `GOPRIVATE`, `GOFLAGS`, `GOTOOLCHAIN`,
 *   their `go env -w` file) are read as they would be for them: a module
 *   that needs a newer Go is built as their own `go install` would build
 *   it (with `GOTOOLCHAIN=auto`, Go's default, Go fetches that toolchain
 *   into the module cache, DevHub's area; with `local`, it fails, saying
 *   so). DevHub itself provides no Go.
 * - **Never in a work tree**: `go` runs with its working directory the
 *   staging directory, so no `go.mod`, `go.work` or `toolchain` line of a
 *   Workspace's is read.
 * - **The lock** records the modules the binary was built from, as
 *   `go version -m` states them (`mod`, `dep` and `=>` lines with their
 *   `h1:` sums), so a module whose sum changes for the same version is
 *   refused; a bin it states no `mod` sum for is not installed. The binary's own digest is not locked: the same target built
 *   by another `go` differs.
 */

import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import {
	runtimeUnavailableMessage,
	type SettingsResolvedRuntimeWire,
} from "../../ipc/settings.js";
import { shellQuote } from "../runtime/quote.js";
import {
	machineName,
	machinePrefix,
	type ToolchainRuntime,
} from "../runtime/runtime.js";
import { withoutLinks } from "../runtime/tailscaleCheck.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import type { LockedArtifact } from "./lock.js";
import { PackageRefused, type PackagePlan } from "./registry.js";

export type GolangPlan = Extract<PackagePlan, { kind: "golang" }>;

/** What building on a place needs of it. */
export type GoPlace = Pick<
	ToolchainRuntime,
	"where" | "exec" | "environment" | "resolveProgram"
>;

/** A bin of a golang package: a file at the package's top, run as itself. */
export interface GolangBin {
	readonly path: string;
	readonly node: false;
}

/**
 * How long one build may take. The host waits 10 minutes for its servers
 * (`host/configuration`), so a build that takes longer is said before that.
 */
export const GO_BUILD_TIMEOUT_MS = 9 * 60_000;

/** Before each bin's `go version -m`, in the build's output. */
const BIN_MARK = "devhub-golang-bin ";

/** The lines of the build's output a failure carries. */
const TAIL_LINES = 15;

const PROBE = {
	stdoutBytes: 256 * 1024,
	stderrBytes: 64 * 1024,
	overflow: { kind: "truncate" },
} as const;

/** `golang:<bin>` (mason's `golang.bin_path`): `<bin>`, `<bin>.exe` on Windows. */
export function golangBin(bin: string, target: string): string {
	return target.startsWith("windows") || target.startsWith("win_")
		? `${bin}.exe`
		: bin;
}

/**
 * The bins of a golang plan, relative to its directory: `golang:<bin>`, or
 * a path (`exec:<path>`) inside it. Any other kind is refused, naming it.
 */
export function golangBins(plan: GolangPlan): Record<string, GolangBin> {
	const bins: Record<string, GolangBin> = {};
	for (const [name, expression] of Object.entries(plan.bins)) {
		const delegated = /^([a-z-]+):(.+)$/u.exec(expression);
		const kind = delegated?.[1];
		const target = delegated?.[2] ?? expression;
		let path: string;
		if (kind === "golang") path = golangBin(target, plan.target);
		else if (delegated === null || kind === "exec")
			path = posix.normalize(target);
		else
			throw new PackageRefused(
				`${plan.package} の実行ファイル ${name} は ${kind ?? ""} のプログラム (${expression}) で、golang のパッケージにはないものです`,
			);
		if (path.startsWith("../") || path.startsWith("/") || path === "..")
			throw new PackageRefused(
				`${plan.package} の実行ファイル ${name} がパッケージの外にあります (${path})`,
			);
		bins[name] = { path, node: false };
	}
	return bins;
}

/**
 * The modules `go version -m` says a binary was built from, as lock
 * artifacts (`golang:<module>@<version>`, its `h1:` sum). A module with no
 * sum (`(devel)`) is not recorded.
 */
export function goModules(said: string): LockedArtifact[] {
	const found = new Map<string, string>();
	for (const line of said.split("\n")) {
		const [kind, path, version, sum] = line.trim().split(/\s+/u);
		if (
			(kind === "mod" || kind === "dep" || kind === "=>") &&
			path !== undefined &&
			version !== undefined &&
			sum?.startsWith("h1:") === true
		)
			found.set(`golang:${path}@${version}`, sum);
	}
	return [...found]
		.map(([url, digest]) => ({ url, digest }))
		.sort((a, b) => a.url.localeCompare(b.url));
}

/** For a sentence, with its particle: `このマシンで`, `build-box で`. */
function machineOf(place: Pick<GoPlace, "where">, particle: string): string {
	const name = machineName(place.where);
	return name === "" ? `このマシン${particle}` : `${name} ${particle}`;
}

/** The place's `go`, by absolute path, or why there is none. */
export async function findGo(place: GoPlace): Promise<string> {
	const environment = await place.environment();
	const resolved: SettingsResolvedRuntimeWire = await place.resolveProgram(
		"go",
		environment["PATH"] ?? "",
	);
	if (resolved.kind === "absolute_path" && resolved.value.startsWith("/"))
		return resolved.value;
	const why =
		resolved.kind === "unavailable"
			? ` (${runtimeUnavailableMessage(resolved).replace(/\.$/u, "")})`
			: ` (${resolved.value} に解決され、絶対パスではありません)`;
	throw new Error(
		`このパッケージは go でビルドしますが、${machineOf(place, "に")} go がありません${why}`,
	);
}

/** Where a place keeps its builds and Go's state. */
export interface GoAreas {
	/** The package's directory there (`…/packages/<name>/<version>/<target>`). */
	readonly directory: string;
	/** Go's own state there: `GOPATH` and `GOMODCACHE` under it, and `GOCACHE`. */
	readonly go: string;
}

/** The environment `go` builds in on the place. */
export function goEnvironment(
	base: Readonly<Record<string, string>>,
	go: string,
	gobin: string,
): Record<string, string> {
	// GOFLAGS is left alone: an environment variable would hide the
	// person's `go env -w GOFLAGS`. `-modcacherw` is an argument instead.
	return {
		...base,
		GOBIN: gobin,
		GOPATH: posix.join(go, "path"),
		GOMODCACHE: posix.join(go, "path", "pkg", "mod"),
		GOCACHE: posix.join(go, "cache"),
		GOWORK: "off",
	};
}

/** What a build left, before it is an install. */
export interface GoBuilt {
	/** The staging directory, on the place. */
	readonly staging: string;
	/** Which Go built it (`go1.24.7`), as `go version -m` says of the binary. */
	readonly goVersion: string;
	/** For the lock. */
	readonly artifacts: readonly LockedArtifact[];
}

function failureOf(stderr: Buffer): string {
	return withoutLinks(
		stderr
			.toString("utf8")
			.trim()
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line !== "")
			.join(" / "),
	);
}

/** The installed package's manifest, when the place has it. */
export async function builtManifest(
	place: GoPlace,
	directory: string,
	manifest: string,
): Promise<string | undefined> {
	const asked = await place.exec({
		argv: [
			"/bin/sh",
			"-c",
			`f=${shellQuote(posix.join(directory, manifest))}; if [ -f "$f" ]; then cat -- "$f" || exit 1; fi; exit 0`,
		],
		deadline: OperationDeadline.in(60_000),
		cancel: new CancellationToken(),
		limits: PROBE,
	});
	// Not an answer: never taken as "not installed", which would build
	// over a working install.
	if (asked.code !== 0)
		throw new Error(
			`DevHub は ${machinePrefix(place.where)}${directory} がインストール済みか確かめられませんでした: ${failureOf(asked.stderr) || `exit ${String(asked.code)}`}`,
		);
	const text = asked.stdout.toString("utf8").trim();
	return text === "" ? undefined : text;
}

/**
 * `go install` of the plan's specs into a staging directory beside
 * `areas.directory`, on the place, with its `go`; each bin checked to be a
 * file the build made.
 */
export async function goBuild(
	place: GoPlace,
	plan: GolangPlan,
	areas: GoAreas,
	bins: Readonly<Record<string, GolangBin>>,
): Promise<GoBuilt> {
	for (const spec of plan.specs)
		if (spec.startsWith("-"))
			throw new PackageRefused(
				`${plan.package}'s go package ${spec} is not a package path`,
			);
	const go = await findGo(place);
	const environment = await place.environment();
	const staging = `${areas.directory}.${randomUUID().slice(0, 8)}.building`;
	const log = `${staging}.log`;
	const q = shellQuote;
	const lines = [
		`go=${q(go)}; staging=${q(staging)}; log=${q(log)}`,
		`rm -rf -- "$staging" && mkdir -p -- "$staging" ${q(posix.join(areas.go, "path"))} ${q(posix.join(areas.go, "cache"))} || exit 1`,
		`cd -- "$staging" || exit 1`,
		`: > "$log" || exit 1`,
		// A cache program would keep the build's cache outside DevHub's area,
		// and an empty GOCACHEPROG does not clear one set by `go env -w`.
		`cacheprog=$("$go" env GOCACHEPROG) || { echo "go env GOCACHEPROG failed" >&2; rm -rf -- "$staging" "$log"; exit 5; }`,
		`if [ -n "$cacheprog" ]; then echo "go's GOCACHEPROG is set ($cacheprog), which would put the build's cache outside DevHub's area; DevHub does not build with a cache program" >&2; rm -rf -- "$staging" "$log"; exit 5; fi`,
		...plan.specs.map(
			(spec) =>
				`"$go" install -modcacherw ${q(spec)} >>"$log" 2>&1; code=$?; if [ "$code" -ne 0 ]; then { echo "go install ${spec.replaceAll(/["$`\\]/gu, "")} failed (exit $code):"; tail -n ${String(TAIL_LINES)} "$log"; } >&2; rm -rf -- "$staging" "$log"; exit 3; fi`,
		),
		...Object.entries(bins).map(
			([name, bin]) =>
				`b="$staging"/${q(bin.path)}; if [ ! -f "$b" ] || [ -h "$b" ] || [ ! -x "$b" ]; then echo ${q(`the build made no ${bin.path} (the bin ${name})`)} >&2; rm -rf -- "$staging" "$log"; exit 4; fi`,
		),
		`rm -f -- "$log"`,
		...Object.entries(bins).map(
			([name, bin]) =>
				`echo ${q(`${BIN_MARK}${name}`)}; "$go" version -m "$staging"/${q(bin.path)} || { echo ${q(`go version -m ${bin.path} failed (the bin ${name})`)} >&2; rm -rf -- "$staging"; exit 6; }`,
		),
		`exit 0`,
	];
	const result = await place.exec({
		argv: ["/bin/sh", "-c", lines.join("\n")],
		env: goEnvironment(environment, areas.go, staging),
		deadline: OperationDeadline.in(GO_BUILD_TIMEOUT_MS),
		cancel: new CancellationToken(),
		limits: PROBE,
	});
	if (result.code !== 0) {
		const why = failureOf(result.stderr);
		throw new Error(
			why === ""
				? `${machineOf(place, "での")} ${go} によるビルドに失敗しました (exit ${String(result.code)}${result.signal === null ? "" : `, ${result.signal}`})`
				: `${why} (${machineOf(place, "で")} ${go} によりビルド)`,
		);
	}
	const said = result.stdout.toString("utf8");
	const chunks = said.split(BIN_MARK).slice(1);
	let goVersion = "";
	try {
		for (const chunk of chunks) {
			const [name = "", first = "", ...rest] = chunk.split("\n");
			// `<file>: go1.24.7`: the Go that built it (with GOTOOLCHAIN=auto,
			// perhaps not the one DevHub ran).
			goVersion ||= /:\s*(\S+)\s*$/u.exec(first)?.[1] ?? "";
			if (!rest.some((line) => /^\s*mod\s+\S+\s+\S+\s+h1:/u.test(line)))
				throw new Error(
					`go version -m states no module with its h1: sum for the bin ${name}, so it cannot be locked`,
				);
		}
		if (chunks.length !== Object.keys(bins).length)
			throw new Error(
				"go version -m did not answer for every bin, so the build cannot be locked",
			);
	} catch (failure: unknown) {
		await goDiscard(place, { staging, goVersion, artifacts: [] });
		throw failure;
	}
	return { staging, goVersion, artifacts: goModules(said) };
}

/** Write the manifest into the build and make it the install. */
export async function goFinish(
	place: GoPlace,
	built: GoBuilt,
	directory: string,
	manifest: string,
	text: string,
): Promise<void> {
	const q = shellQuote;
	const script = [
		`staging=${q(built.staging)}; directory=${q(directory)}`,
		`cat > "$staging"/${q(manifest)} || exit 1`,
		`rm -rf -- "$directory" && mkdir -p -- ${q(posix.dirname(directory))} && mv -- "$staging" "$directory" || exit 1`,
	].join("\n");
	const result = await place.exec({
		argv: ["/bin/sh", "-c", script],
		stdin: new TextEncoder().encode(text),
		deadline: OperationDeadline.in(60_000),
		cancel: new CancellationToken(),
		limits: PROBE,
	});
	if (result.code !== 0)
		throw new Error(
			`ビルドしたものを ${machinePrefix(place.where)}${directory} に置けませんでした: ${failureOf(result.stderr) || `exit ${String(result.code)}`}`,
		);
}

/** Remove a build that is not to be an install. */
export async function goDiscard(place: GoPlace, built: GoBuilt): Promise<void> {
	await place
		.exec({
			argv: ["/bin/sh", "-c", `rm -rf -- ${shellQuote(built.staging)}`],
			deadline: OperationDeadline.in(60_000),
			cancel: new CancellationToken(),
			limits: PROBE,
		})
		.catch(() => undefined);
}
