/**
 * A `pkg:golang` language server, built on the place it runs on with that
 * place's own `go` (`docs/language-servers.md`, "Go packages").
 */

import { briefly } from "../runtime/briefly.js";
import type { PackageBin } from "./packages.js";
import { endedAs, endedWords, succeeded } from "../../model/endedWords.js";
import { machineScript } from "../runtime/machineScript.js";
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { programSaid } from "../../model/programSaid.js";
import { runtimeUnavailableInJapanese } from "../../model/runtimeMissing.js";
import { programOn, type ToolchainRuntime } from "../runtime/runtime.js";
import {
	machineCalled,
	machinePrefix,
	machineWhere,
} from "../../model/machineName.js";
import { withoutLinks } from "../../model/withoutLinks.js";
import { byUrl, type LockedArtifact } from "./lock.js";
import {
	withinPackage,
	cannotInstall,
	SERVER_INSTALL_TIMEOUT_MS,
	PackageRefused,
	type PackagePlan,
	readBin,
	binNamed,
} from "./registry.js";
import { bothRead, reasonIn, Refusal } from "../../model/refusal.js";
import { linesJoined } from "../../model/cutText.js";
import { isAbsolutePath } from "../../model/pathNames.js";

export type GolangPlan = Extract<PackagePlan, { kind: "golang" }>;

export type GoPlace = Pick<
	ToolchainRuntime,
	"names" | "exec" | "environment" | "resolveProgram"
>;

export interface GolangBin extends PackageBin {
	readonly node: false;
}

/** Before each bin's `go version -m`, in the build's output. */
const BIN_MARK = "devhub-golang-bin ";

/** How the build's script ends where the person's `go` has a cache program. */
const CACHE_PROGRAM_EXIT = 7;

/** The lines of the build's output a failure carries. */
const TAIL_LINES = 15;

/** mason's `golang.bin_path`. */
export function golangBin(bin: string, target: string): string {
	return target.startsWith("windows") || target.startsWith("win_")
		? `${bin}.exe`
		: bin;
}

export function golangBins(plan: GolangPlan): Record<string, GolangBin> {
	const bins: Record<string, GolangBin> = {};
	for (const [name, expression] of Object.entries(plan.bins)) {
		const { kind, target } = readBin(expression);
		let path: string;
		if (kind === "golang") path = golangBin(target, plan.target);
		else if (kind === "exec") path = posix.normalize(target);
		else
			throw new PackageRefused(
				`${binNamed(plan.package, name, expression)}で、golang のパッケージにはないものです`,
			);
		bins[name] = {
			path: withinPackage(plan.package, name, path),
			node: false,
		};
	}
	return bins;
}

/**
 * The modules `go version -m` says a binary was built from. One with no sum
 * (`(devel)`) is left out.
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
	return [...found].map(([url, digest]) => ({ url, digest })).sort(byUrl);
}

export async function findGo(place: GoPlace): Promise<string> {
	const resolved = await programOn(place, "go");
	if (resolved.kind === "absolute_path" && isAbsolutePath(resolved.value))
		return resolved.value;
	const { message, shown } = reasonIn(
		resolved.kind === "unavailable"
			? runtimeUnavailableInJapanese(resolved)
			: bothRead(
					`go は ${resolved.value} に解決され、絶対パスではありません。`,
				),
		(why) =>
			`このパッケージは go でビルドしますが、使える go がありません。${why}${machineCalled(place.names, "に")} Go をインストールしてから、もう一度試してください。`,
	);
	throw new Refusal(message, shown);
}

export interface GoAreas {
	/** The package's own. */
	readonly directory: string;
	/** Go's own state (`goEnvironment`). */
	readonly go: string;
}

export function goEnvironment(
	base: Readonly<Record<string, string>>,
	go: string,
	gobin: string,
): Record<string, string> {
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
	/** On the place. */
	readonly staging: string;
	/** As `go version -m` says of the binary (`go1.24.7`). */
	readonly goVersion: string;
	readonly artifacts: readonly LockedArtifact[];
}

/** A step that failed: `what` it was, and to the log what its program said. */
function stepFailed(
	what: string,
	run: Parameters<typeof endedWords>[0] & { readonly stderr: Buffer },
): Refusal {
	return new Refusal(
		`${what}: ${failureOf(run.stderr) || endedWords(run)}`,
		`${what}。`,
	);
}

function failureOf(stderr: Buffer): string {
	return withoutLinks(linesJoined(programSaid(stderr.toString("utf8"))));
}

/** How long looking at, moving or removing a build's files on the place may take. */
const FILES_MS = 60_000;

export async function builtManifest(
	place: GoPlace,
	directory: string,
	manifest: string,
): Promise<string | undefined> {
	const asked = await place.exec({
		argv: machineScript(
			'if [ -f "$1" ]; then cat -- "$1" || exit 1; fi; exit 0',
			[posix.join(directory, manifest)],
		),
		...briefly(FILES_MS),
	});
	if (!succeeded(asked))
		throw stepFailed(
			`DevHub は ${machinePrefix(place.names)}${directory} がインストール済みか確かめられませんでした`,
			asked,
		);
	const text = asked.stdout.toString("utf8").trim();
	return text === "" ? undefined : text;
}

/**
 * The build: `$1` is `go`, `$2` the staging directory, `$3` the build's log,
 * `$4` and `$5` Go's own directories, `$6` how many packages follow; then the
 * packages, and each bin's name and path in the staging directory.
 */
const BUILD_SCRIPT = [
	"go=$1; staging=$2; log=$3; specs=$6",
	'give_up() { rm -rf -- "$staging" "$log"; exit "$1"; }',
	'rm -rf -- "$staging" && mkdir -p -- "$staging" "$4" "$5" || exit 1',
	'cd -- "$staging" || exit 1',
	': > "$log" || exit 1',
	"shift 6",
	'cacheprog=$("$go" env GOCACHEPROG) || { echo "go env GOCACHEPROG failed" >&2; give_up 5; }',
	`if [ -n "$cacheprog" ]; then echo "go's GOCACHEPROG is set ($cacheprog), which would put the build's cache outside DevHub's area; DevHub does not build with a cache program" >&2; give_up ${String(CACHE_PROGRAM_EXIT)}; fi`,
	'while [ "$specs" -gt 0 ]; do',
	'  "$go" install -modcacherw "$1" >>"$log" 2>&1; code=$?',
	`  if [ "$code" -ne 0 ]; then { printf 'go install %s failed (exit %s):\\n' "$1" "$code"; tail -n ${String(TAIL_LINES)} "$log"; } >&2; give_up 3; fi`,
	"  shift; specs=$((specs - 1))",
	"done",
	// Each bin twice over: all are there before the first is asked about.
	"unset name",
	"for one do",
	'  if [ -z "${name+set}" ]; then name=$one; continue; fi',
	"  b=$staging/$one",
	`  if [ ! -f "$b" ] || [ -h "$b" ] || [ ! -x "$b" ]; then printf 'the build made no %s (the bin %s)\\n' "$one" "$name" >&2; give_up 4; fi`,
	"  unset name",
	"done",
	'rm -f -- "$log"',
	'while [ "$#" -gt 0 ]; do',
	`  printf '${BIN_MARK}%s\\n' "$1"`,
	`  "$go" version -m "$staging/$2" || { printf 'go version -m %s failed (the bin %s)\\n' "$2" "$1" >&2; give_up 6; }`,
	"  shift 2",
	"done",
	"exit 0",
].join("\n");

export async function goBuild(
	place: GoPlace,
	plan: GolangPlan,
	areas: GoAreas,
	bins: Readonly<Record<string, GolangBin>>,
): Promise<GoBuilt> {
	for (const spec of plan.specs)
		if (spec.startsWith("-"))
			throw cannotInstall(
				`${plan.package}'s go package ${spec} is not a package path`,
				`${plan.package} が指す go のパッケージ ${spec} は、パッケージのパスではありません。`,
			);
	const go = await findGo(place);
	const staging = `${areas.directory}.${randomUUID().slice(0, 8)}.building`;
	const log = `${staging}.log`;
	const env = goEnvironment(await place.environment(), areas.go, staging);
	const result = await place.exec({
		argv: machineScript(BUILD_SCRIPT, [
			go,
			staging,
			log,
			env.GOPATH,
			env.GOCACHE,
			String(plan.specs.length),
			...plan.specs,
			...Object.entries(bins).flatMap(([name, bin]) => [name, bin.path]),
		]),
		env,
		...briefly(SERVER_INSTALL_TIMEOUT_MS),
	});
	if (!succeeded(result)) {
		const why = failureOf(result.stderr);
		throw new Refusal(
			`${why || endedAs(result)} (built by ${go}${machineWhere(place.names)})`,
			result.code === CACHE_PROGRAM_EXIT
				? `${machineCalled(place.names, "の")} go に GOCACHEPROG が設定されているため、ビルドしませんでした。GOCACHEPROG は、ビルドのキャッシュを DevHub の管理しない場所に置きます。環境変数か go env -w での設定を外してから、もう一度試してください。`
				: `${machineCalled(place.names, "での")} ${go} によるビルドに失敗しました（${why === "" ? endedWords(result) : `go: ${why}`}）。`,
		);
	}
	const said = result.stdout.toString("utf8");
	const chunks = said.split(BIN_MARK).slice(1);
	let goVersion = "";
	try {
		for (const chunk of chunks) {
			const [name = "", first = "", ...rest] = chunk.split("\n");
			// `<file>: go1.24.7`.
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

export async function goFinish(
	place: GoPlace,
	built: GoBuilt,
	directory: string,
	manifest: string,
	text: string,
): Promise<void> {
	const result = await place.exec({
		argv: machineScript(
			[
				'cat > "$1/$3" && [ "$(($(wc -c < "$1/$3")))" -eq "$5" ] || exit 1',
				'rm -rf -- "$2" && mkdir -p -- "$4" && mv -- "$1" "$2" || exit 1',
			].join("\n"),
			[
				built.staging,
				directory,
				manifest,
				posix.dirname(directory),
				String(Buffer.byteLength(text)),
			],
		),
		stdin: new TextEncoder().encode(text),
		...briefly(FILES_MS),
	});
	if (!succeeded(result))
		throw stepFailed(
			`ビルドしたものを ${machinePrefix(place.names)}${directory} に置けませんでした`,
			result,
		);
}

export async function goDiscard(place: GoPlace, built: GoBuilt): Promise<void> {
	await place
		.exec({
			argv: machineScript('rm -rf -- "$1"', [built.staging]),
			...briefly(FILES_MS),
		})
		.catch(() => undefined);
}
