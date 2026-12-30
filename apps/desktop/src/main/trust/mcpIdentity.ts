/**
 * What one MCP server is trusted as: what decides what runs, never its name or
 * the file it is in (`docs/agent-gui.md`, "Folder trust", kind by kind).
 * Nothing that resolves it is ever the server itself. What cannot be told is
 * said (`unresolved`, with why) and is part of the identity, so it shows on the
 * question and changes the identity once it can be told.
 *
 * What may be shown of a value is `secretShapes.ts`'s to say, and the rest is
 * kept only as a salted hash: never in the identity's words, the trust file, or
 * a log (`masked`).
 */

import { textOrJson, jsonIn } from "../../model/jsonValue.js";
import { sha256Hex } from "../../model/sha256.js";
import type { MachineId } from "../../model/machineId.js";
import {
	isReference,
	namesSecret,
	shapedAsSecret,
	shownOf,
	shownText,
} from "../../model/secretShapes.js";
import { createHmac } from "node:crypto";
import {
	type McpFile,
	type McpIdentity,
	type McpProgramIdentity,
	type McpResolution,
	wordsLine,
	type NamedShownOrHidden,
	type ShownOrHidden,
	type McpPackage,
} from "../../model/mcpIdentity.js";
import { failureText } from "../../model/failure.js";
import {
	type PackageRunner,
	runnerOf,
	takesValue,
} from "../../model/packageRunners.js";
import type { McpServerConfig } from "./mcpServers.js";
import { isAbsolutePath, joinPath } from "../../model/pathNames.js";
import {
	expandHome,
	isAbsoluteOrBelowHome,
	isHomePath,
} from "../../model/homePath.js";

/** What its bytes are is `digest`. */
type RegistryAnswer = Pick<
	Extract<McpResolution, { kind: "resolved" }>,
	"version" | "digest"
>;

/**
 * Asked of the machine the server would run on. Each throws, in words a person
 * can read, when it cannot answer.
 */
export interface McpProbe {
	/** Undefined: there is none. */
	realFile(path: string): Promise<string | undefined>;
	sha256(path: string): Promise<string>;
	/** On the machine's PATH. */
	which(command: string): Promise<string | undefined>;
	home(): Promise<string>;
	/** Undefined: there is none. */
	readText(path: string): Promise<string | undefined>;
	npm(spec: string, cwd: string): Promise<RegistryAnswer>;
	/** `version` undefined: its latest. */
	pypi(name: string, version: string | undefined): Promise<RegistryAnswer>;
	/** Of the image `docker run` would use; undefined: not on the machine. */
	dockerImage(image: string): Promise<string | undefined>;
}

/** Keyed by this file's salt, so that nobody without it can try values. */
function digestOf(salt: string, value: ShownOrHidden): string {
	return typeof value === "string"
		? createHmac("sha256", salt).update(value).digest("hex").slice(0, 32)
		: value.hash;
}

/** `shown` undefined: nothing of it may be. */
function shownAs(
	salt: string,
	value: string,
	shown: string | undefined,
): ShownOrHidden {
	return shown === value
		? value
		: {
				hidden: true,
				hash: digestOf(salt, value),
				...(shown === undefined ? {} : { shown }),
			};
}

/** One hidden already stays so. */
function maskedValue(
	salt: string,
	name: string,
	value: ShownOrHidden,
): ShownOrHidden {
	return typeof value === "string"
		? shownAs(salt, value, shownOf(name, value))
		: value;
}

/** Read whole, but for the secrets in them. */
function maskedWords(salt: string, words: ShownOrHidden): ShownOrHidden {
	return typeof words === "string"
		? shownAs(salt, words, shownText(words))
		: words;
}

/** By the one before it and by its own shape. */
function shownArg(
	before: ShownOrHidden | undefined,
	arg: string,
): string | undefined {
	if (isReference(arg)) return arg;
	// `--token abc`.
	if (
		typeof before === "string" &&
		/^--?[A-Za-z]/u.test(before) &&
		!before.includes("=") &&
		namesSecret(before)
	)
		return undefined;
	// `--token=abc`, `-e API_KEY=…` (docker), `--header "Authorization: Bearer …"`.
	const pair =
		/^(--?[A-Za-z0-9-_]+)=(.*)$/su.exec(arg) ??
		/^([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*(.+)$/su.exec(arg);
	if (pair !== null && shownOf(pair[1]!, pair[2]!) === undefined)
		return undefined;
	// A long path is a path.
	if (shapedAsSecret(arg) && !arg.includes("/")) return undefined;
	return shownText(arg);
}

function maskedArgs(
	salt: string,
	args: readonly ShownOrHidden[],
): ShownOrHidden[] {
	return args.map((arg, index) =>
		typeof arg === "string"
			? shownAs(salt, arg, shownArg(args[index - 1], arg))
			: arg,
	);
}

/** As it stands; hidden whole when a secret is in what it holds. */
function maskedField(
	salt: string,
	field: string,
	value: ShownOrHidden,
): ShownOrHidden {
	if (typeof value !== "string") return value;
	const secret = (name: string, each: unknown): boolean =>
		typeof each === "string"
			? shownOf(name, each) !== each
			: typeof each === "object" &&
				each !== null &&
				Object.entries(each).some(([key, one]) => secret(key, one));
	const held = jsonIn(value);
	return typeof held === "object" && held !== null
		? shownAs(salt, value, secret(field, held) ? undefined : value)
		: maskedValue(salt, field, value);
}

export interface LauncherPackage {
	readonly runner: PackageRunner;
	readonly spec: string;
	/** The launcher's own, before what it runs. */
	readonly flags: readonly string[];
}

/** Undefined: it is no launcher's. */
export function launcherPackage(
	command: string,
	args: readonly string[],
): LauncherPackage | undefined {
	const found = runnerOf([command, ...args]);
	if (found === undefined || found.runs === "project") return undefined;
	const { runs: runner, rest: words } = found;
	const named: Record<string, string> = {};
	const flags: string[] = [];
	let positional: string | undefined;
	for (let at = 0; at < words.length; at += 1) {
		const word = words[at]!;
		if (word === "--") {
			positional = words[at + 1];
			break;
		}
		if (word.startsWith("-")) {
			const equals = word.indexOf("=");
			const flag = equals === -1 ? word : word.slice(0, equals);
			flags.push(flag);
			if (equals !== -1) named[flag] = word.slice(equals + 1);
			else if (takesValue(runner, flag)) {
				named[flag] = words[at + 1] ?? "";
				at += 1;
			}
			continue;
		}
		positional = word;
		break;
	}
	const spec =
		runner.packageFlags
			.map((flag) => named[flag])
			.find((each) => each !== undefined) ?? positional;
	if (spec === undefined || spec === "") return undefined;
	return { runner, spec, flags };
}

/** `requested`: the version range or tag written. */
export function npmSpec(spec: string): {
	readonly name: string;
	readonly requested: string | undefined;
	readonly registry: boolean;
} {
	if (
		/^(\.|\/|~|file:|git[+:]|github:|https?:)/u.test(spec) ||
		spec.includes("#")
	)
		return { name: spec, requested: undefined, registry: false };
	const at = spec.indexOf("@", spec.startsWith("@") ? 1 : 0);
	return at === -1
		? { name: spec, requested: undefined, registry: true }
		: {
				name: spec.slice(0, at),
				requested: spec.slice(at + 1),
				registry: true,
			};
}

/** `exact`: the version written, if it is exact. */
export function pypiSpec(spec: string): {
	readonly name: string;
	readonly exact: string | undefined;
	readonly registry: boolean;
} {
	const elsewhere = { name: spec, exact: undefined, registry: false };
	if (/^(\.|\/|~|git\+|https?:|file:)/u.test(spec)) return elsewhere;
	const match =
		/^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(?:(==|@)\s*([A-Za-z0-9._+!-]+)|.*)$/u.exec(
			spec,
		);
	if (match === null) return elsewhere;
	const version = match[4];
	return {
		name: match[1]!,
		exact: version === undefined || version === "latest" ? undefined : version,
		registry: true,
	};
}

const EXACT_SEMVER = /^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/u;

/**
 * Naming none, such a copy is still the one that runs, and is told by its
 * digest.
 */
function installedVersion(manifest: string): string {
	let read: unknown;
	try {
		read = JSON.parse(manifest);
	} catch {
		return "unknown (its package.json is not JSON)";
	}
	const version = (read as { version?: unknown } | null)?.version;
	return typeof version === "string" ? version : "unknown";
}

/**
 * What of the server's own says where the package is taken from; none: the
 * machine's settings do.
 */
function sourceNamed(
	{ runner, flags }: LauncherPackage,
	variables: readonly string[],
): string | undefined {
	return (
		flags.find((flag) => runner.sourceFlags.includes(flag)) ??
		variables.find((name) => runner.sourceVariables.test(name))
	);
}

async function resolvePackage(
	pkg: LauncherPackage,
	variables: readonly string[],
	probe: McpProbe,
	cwd: string,
): Promise<Pick<McpPackage, "name" | "pinned" | "resolved">> {
	const unresolved = (reason: string): McpResolution => ({
		kind: "unresolved",
		reason,
	});
	const source = sourceNamed(pkg, variables);
	if (source !== undefined)
		return {
			name: pkg.spec,
			pinned: false,
			resolved: unresolved(
				`the server's own ${source} says where it is taken from, so it may be anything of that name`,
			),
		};
	if (pkg.runner.ecosystem === "npm") {
		const { name, requested, registry } = npmSpec(pkg.spec);
		const pinned = requested !== undefined && EXACT_SEMVER.test(requested);
		if (!registry)
			return {
				name,
				pinned: false,
				resolved: unresolved("not a registry package, so no release to pin"),
			};
		const failed = (error: unknown) => ({
			name,
			pinned,
			resolved: unresolved(failureText(error)),
		});
		if (pkg.runner.installedFirst === true) {
			const manifest = joinPath(cwd, `node_modules/${name}/package.json`);
			let installed: string | undefined;
			try {
				installed = await probe.readText(manifest);
			} catch (error: unknown) {
				return failed(error);
			}
			if (installed !== undefined) {
				return {
					name,
					pinned,
					resolved: {
						kind: "resolved",
						version: installedVersion(installed),
						digest: `sha256-${sha256Hex(installed)}`,
						from: `the project's node_modules (${manifest})`,
					},
				};
			}
		}
		try {
			const answer = await probe.npm(pkg.spec, cwd);
			return {
				name,
				pinned,
				resolved: { kind: "resolved", ...answer, from: "npm view" },
			};
		} catch (error: unknown) {
			return failed(error);
		}
	}
	if (pkg.runner.ecosystem === "pypi") {
		const { name, exact, registry } = pypiSpec(pkg.spec);
		if (!registry)
			return {
				name,
				pinned: false,
				resolved: unresolved("not a PyPI package, so no release to pin"),
			};
		try {
			const answer = await probe.pypi(name, exact);
			return {
				name,
				pinned: exact !== undefined,
				resolved: { kind: "resolved", ...answer, from: "pypi.org" },
			};
		} catch (error: unknown) {
			return {
				name,
				pinned: exact !== undefined,
				resolved: unresolved(failureText(error)),
			};
		}
	}
	const digest = /@(sha256:[0-9a-f]{64})$/u.exec(pkg.spec)?.[1];
	const name = pkg.spec.replace(/@sha256:[0-9a-f]{64}$/u, "");
	if (digest !== undefined)
		return {
			name,
			pinned: true,
			resolved: { kind: "resolved", version: name, digest, from: "the spec" },
		};
	try {
		const id = await probe.dockerImage(pkg.spec);
		return {
			name,
			pinned: false,
			resolved:
				id === undefined
					? unresolved(
							"not on this machine yet: docker run pulls whatever the tag names then",
						)
					: {
							kind: "resolved",
							version: pkg.spec,
							digest: id,
							from: "the image on this machine",
						},
		};
	} catch (error: unknown) {
		return { name, pinned: false, resolved: unresolved(failureText(error)) };
	}
}

/**
 * As the server would see it. A `..` in it stays: after a link it leads
 * elsewhere than its text does, and the machine is asked where (`realFile`).
 */
async function absolute(
	path: string,
	cwd: string,
	probe: McpProbe,
): Promise<string> {
	const whole = isHomePath(path) ? expandHome(path, await probe.home()) : path;
	return isAbsolutePath(whole)
		? whole
		: joinPath(cwd, whole.replace(/^(?:\.\/+)+/u, ""));
}

/** As it is now. */
async function hashed(
	word: string,
	cwd: string,
	probe: McpProbe,
): Promise<McpFile> {
	const path = await absolute(word, cwd, probe);
	try {
		const real = await probe.realFile(path);
		if (real === undefined)
			return { kind: "unresolved", path, reason: "there is no such file" };
		return { kind: "hashed", path: real, sha256: await probe.sha256(real) };
	} catch (error: unknown) {
		return { kind: "unresolved", path, reason: failureText(error) };
	}
}

/** Whether `word` can only be a path of this machine. */
const isLocalPath = (word: string): boolean =>
	isAbsoluteOrBelowHome(word) || /^\.\.?\//u.test(word);
const SCRIPT = /\.(m?js|cjs|ts|mts|py|rb|sh|pl|php|jar|lua)$/u;
/** Each is asked of the machine. */
const MAX_FILES = 64;

/** Each as it is now. */
async function scriptsOf(
	words: readonly string[],
	cwd: string,
	probe: McpProbe,
): Promise<readonly McpFile[]> {
	const files: McpFile[] = [];
	const named = words
		.filter((word) => isLocalPath(word) || SCRIPT.test(word))
		.filter((word) => !word.startsWith("-"));
	for (const script of named.slice(0, MAX_FILES)) {
		const file = await hashed(script, cwd, probe);
		// A word that only looks like a path, and is none, is just a word.
		if (file.kind === "hashed" || isLocalPath(script)) files.push(file);
	}
	for (const path of named.slice(MAX_FILES))
		files.push({
			kind: "unresolved",
			path,
			reason: `it names more than ${String(MAX_FILES)} files, and this one was not looked at`,
		});
	return files;
}

/** `ownPath`: the server is given a `PATH` of its own. */
async function programOf(
	command: string,
	cwd: string,
	ownPath: boolean,
	probe: McpProbe,
): Promise<McpFile> {
	if (command.includes("/") || isLocalPath(command))
		return hashed(command, cwd, probe);
	const unresolved = (reason: string): McpFile => ({
		kind: "unresolved",
		path: command,
		reason,
	});
	if (ownPath)
		return unresolved(
			"the server's own PATH says where it is found, so it may be anything of that name",
		);
	try {
		const found = await probe.which(command);
		return found === undefined
			? unresolved("not found on this machine's PATH")
			: await hashed(found, cwd, probe);
	} catch (error: unknown) {
		return unresolved(failureText(error));
	}
}

/**
 * `folder` is where the Agent starts: a relative path in the server's
 * configuration is from its `cwd`, or from there. The key is what it is
 * remembered by on `machine`.
 */
export async function mcpIdentity(
	machine: MachineId,
	server: McpServerConfig,
	folder: string,
	probe: McpProbe,
	salt: string,
): Promise<{ readonly identity: McpIdentity; readonly key: string }> {
	let identity: McpIdentity;
	if (server.transport === "http") {
		identity = {
			transport: "http",
			url: server.url,
			headers: server.headers.map(([name, value]) => ({
				name,
				value: { hidden: true, hash: digestOf(salt, value) },
			})),
		};
	} else {
		const { command } = server;
		const cwd =
			server.cwd === undefined
				? folder
				: await absolute(server.cwd, folder, probe);
		const base: McpProgramIdentity = {
			transport: "stdio",
			command,
			args: [...server.args],
			...(server.cwd === undefined ? {} : { cwd: server.cwd }),
			env: server.env.map(([name, value]) => ({ name, value })),
		};
		const ownPath = server.env.some(([name]) => name === "PATH");
		const pkg = launcherPackage(command, server.args);
		if (pkg !== undefined) {
			const resolved = await resolvePackage(
				pkg,
				server.env.map(([name]) => name),
				probe,
				cwd,
			);
			identity = {
				...base,
				package: {
					launcher: pkg.runner.name,
					ecosystem: pkg.runner.ecosystem,
					spec: pkg.spec,
					...resolved,
				},
				// The machine's own by its name alone: anything else is a
				// program of its own, whatever it is called.
				...(ownPath || command.includes("/")
					? { binary: await programOf(command, cwd, ownPath, probe) }
					: {}),
			};
		} else {
			const binary = await programOf(command, cwd, ownPath, probe);
			const files = await scriptsOf(server.args, cwd, probe);
			identity = {
				...base,
				binary,
				...(files.length === 0 ? {} : { files }),
			};
		}
	}
	if (server.also.length > 0) {
		const files = await scriptsOf(
			server.also.flatMap(([, value]) =>
				typeof value === "string" ? value.split(/\s+/u) : [],
			),
			folder,
			probe,
		);
		identity = {
			...identity,
			also: server.also.map(([name, value]) => ({
				name,
				value: textOrJson(value),
			})),
			...(files.length === 0
				? {}
				: { files: [...(identity.files ?? []), ...files] }),
		};
	}
	return {
		identity: masked(identity, salt),
		key: identityKey(machine, identity, salt),
	};
}

/** One that is so already stays as it is. */
export function masked(identity: McpIdentity, salt: string): McpIdentity {
	const { also, files } = identity;
	const file = (each: McpFile): McpFile =>
		each.kind === "hashed"
			? { ...each, path: shownText(each.path) }
			: {
					...each,
					path: shownText(each.path),
					reason: shownText(each.reason),
				};
	const further = {
		...(files === undefined ? {} : { files: files.map(file) }),
		...(also === undefined
			? {}
			: {
					also: also.map(({ name, value }) => ({
						name,
						value: maskedField(salt, name, value),
					})),
				}),
	};
	if (identity.transport === "http")
		return { ...identity, url: maskedWords(salt, identity.url), ...further };
	const { command, args, cwd, env, package: pkg, binary } = identity;
	return {
		...identity,
		command: maskedWords(salt, command),
		args: maskedArgs(salt, args),
		...(cwd === undefined ? {} : { cwd: maskedWords(salt, cwd) }),
		env: env.map(({ name, value }) => ({
			name,
			value: maskedValue(salt, name, value),
		})),
		...(pkg === undefined
			? {}
			: {
					package: {
						...pkg,
						spec: shownText(pkg.spec),
						name: shownText(pkg.name),
						resolved:
							pkg.resolved.kind === "resolved"
								? { ...pkg.resolved, version: shownText(pkg.resolved.version) }
								: { ...pkg.resolved, reason: shownText(pkg.resolved.reason) },
					},
				}),
		...(binary === undefined ? {} : { binary: file(binary) }),
		...further,
	};
}

/**
 * Each value by its hash, whether it is shown or not, so that a change of what
 * counts as a secret asks nobody about a server again. What could not be told
 * is keyed as that, not by why, so that a registry that fails in other words
 * each time (a log file's name in npm's last line) asks once, not at every
 * start. `identity` is one whose texts are whole but where a value is hidden:
 * never one `masked` has cut a package's or a file's name in.
 */
export function identityKey(
	machine: MachineId,
	identity: McpIdentity,
	salt: string,
): string {
	const value = (each: ShownOrHidden | undefined) =>
		each === undefined ? null : digestOf(salt, each);
	const named = (each: readonly NamedShownOrHidden[] = []) =>
		each.map((one) => [one.name, value(one.value)]);
	const file = (each: McpFile) =>
		each.kind === "hashed" ? [each.path, each.sha256] : [each.path];
	const program = identity.transport === "stdio" ? identity : undefined;
	const address = identity.transport === "http" ? identity : undefined;
	const { package: pkg, binary } = program ?? {};
	// Both kinds' fields, in this order: the keys kept so far are of it.
	return sha256Hex(
		JSON.stringify({
			machine,
			transport: identity.transport,
			command: value(program?.command),
			args: (program?.args ?? []).map(value),
			cwd: value(program?.cwd),
			env: named(program?.env),
			url: value(address?.url),
			headers: named(address?.headers),
			package:
				pkg === undefined
					? null
					: [
							pkg.launcher,
							pkg.ecosystem,
							pkg.spec,
							pkg.name,
							pkg.pinned,
							pkg.resolved.kind === "resolved"
								? [pkg.resolved.version, pkg.resolved.digest, pkg.resolved.from]
								: null,
						],
			binary: binary === undefined ? null : file(binary),
			files: (identity.files ?? []).map(file),
			also: named(identity.also),
		}),
	);
}

/** In one line, for a sentence: never a secret in it. */
export function maskedCommandLine(words: readonly string[]): string {
	return shownText(wordsLine(maskedArgs("", words)));
}
