/**
 * What one MCP server is trusted as: its identity (`McpIdentityWire`).
 *
 * A server is trusted by what decides what runs, never by its name or the
 * file it is in, so a server trusted once is trusted wherever it appears on
 * that machine, and anything that changes what runs asks again:
 *
 * - **A well-known package launcher** (`npx`, `bunx`, `pnpm dlx`, `yarn dlx`,
 *   `uvx`, `pipx run`, `docker run`): the package or image spec as written,
 *   whether it is pinned to one release, and what it resolves to now — npm's
 *   version and integrity (`npm view` on that machine, so its `.npmrc` and
 *   registry are the ones asked), PyPI's version and the sha256 of the
 *   release's files (pypi.org's JSON API), the image digest in the spec or
 *   the id of the image `docker run` would use on that machine. An unpinned
 *   spec (`@latest`, no version) is trusted as what it resolves to now, so a
 *   new release is asked about again. A package installed in the project's
 *   own `node_modules`, which `npx` runs in preference, is identified by
 *   that installed copy.
 * - **A local path** (`/…`, `./…`, `~/…`): its real path and the sha256 of
 *   the file.
 * - **Any other command**: the command and its arguments, and the program it
 *   is found as on that machine's PATH, by real path and sha256; script files
 *   its arguments name (`node ./server.js`) are hashed the same way.
 * - **An HTTP server**: its URL and its headers' names.
 * - **Whatever else the file says of a server**, field by field as it stands
 *   (a CLI may start a command for a server's headers, say), with the script
 *   files it names.
 *
 * Nothing that resolves this is ever the server itself: a registry is read,
 * a file is hashed, an image is inspected. What cannot be told is said
 * (`unresolved`, with why) and is part of the identity, so it shows on the
 * question and changes the identity once it can be told.
 *
 * Secrets: every header value, and each env value or argument that looks
 * like a secret (by its name or its shape), is kept only as a salted hash
 * (`HiddenValueWire`): never in the identity's words, the trust file, or a
 * log. A `${VAR}` reference is not a secret and is kept as written.
 */

import type { MachineId } from "../../model/machineId.js";
import { shapedAsSecret } from "../../model/secretShapes.js";
import { createHash, createHmac } from "node:crypto";
import { posix } from "node:path";
import type {
	HiddenValueWire,
	McpFileWire,
	McpIdentityWire,
	McpResolutionWire,
} from "../../ipc/trust.js";
import { failureText } from "../../model/failure.js";
import type { McpServerConfig } from "./mcpServers.js";
import {
	expandHome,
	isAbsoluteOrBelowHome,
	isHomePath,
} from "../../model/homePath.js";

/**
 * What resolving an identity asks of the machine the server would run on.
 * Each throws, in words a person can read, when it cannot answer.
 */
export interface McpProbe {
	/** The real path of a file, symlinks resolved; undefined when there is none. */
	realFile(path: string): Promise<string | undefined>;
	/** The file's sha256, hex. */
	sha256(path: string): Promise<string>;
	/** Where `command` is found on the machine's PATH; undefined when it is not. */
	which(command: string): Promise<string | undefined>;
	/** `$HOME` on the machine. */
	home(): Promise<string>;
	/** A text file of the machine, undefined when there is none. */
	readText(path: string): Promise<string | undefined>;
	/** npm's answer for a spec: the exact version and its integrity. */
	npm(spec: string, cwd: string): Promise<{ version: string; digest: string }>;
	/** PyPI's answer for a project at a version, or its latest. */
	pypi(
		name: string,
		version: string | undefined,
	): Promise<{ version: string; digest: string }>;
	/** The id of the image `docker run` would use, undefined when not on the machine. */
	dockerImage(image: string): Promise<string | undefined>;
}

/** Names whose values are secrets. */
const SECRET_NAME =
	/key|token|secret|passw|pwd|auth|credential|cookie|session|private|bearer|signature/iu;
/** A reference to a variable, which is not itself a secret. */
const REFERENCE =
	/^\$\{[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}$|^\$[A-Za-z_][A-Za-z0-9_]*$/u;

export function looksSecret(name: string, value: string): boolean {
	if (REFERENCE.test(value)) return false;
	return SECRET_NAME.test(name) || shapedAsSecret(value);
}

function hidden(salt: string, value: string): HiddenValueWire {
	return {
		hidden: true,
		hash: createHmac("sha256", salt).update(value).digest("hex").slice(0, 32),
	};
}

/** Arguments with the secret-looking ones hidden: a value after `--token`, or one shaped like a key. */
function maskedArgs(
	salt: string,
	args: readonly string[],
): (string | HiddenValueWire)[] {
	return args.map((arg, index) => {
		const flag = /^(--?[A-Za-z0-9-_]+)=(.*)$/u.exec(arg);
		if (flag !== null && looksSecret(flag[1]!, flag[2]!))
			return hidden(salt, arg);
		const before = args[index - 1];
		if (
			before !== undefined &&
			/^--?[A-Za-z]/u.test(before) &&
			!before.includes("=") &&
			SECRET_NAME.test(before) &&
			!REFERENCE.test(arg)
		)
			return hidden(salt, arg);
		// `-e API_KEY=…` (docker), `--header "Authorization: Bearer …"`.
		const pair = /^([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*(.+)$/su.exec(arg);
		if (pair !== null && looksSecret(pair[1]!, pair[2]!))
			return hidden(salt, arg);
		if (shapedAsSecret(arg) && !arg.includes("/")) return hidden(salt, arg);
		return arg;
	});
}

/** A field DevHub does not know, as it stands; hidden whole when a secret is in it. */
function alsoValue(
	salt: string,
	field: string,
	value: unknown,
): string | HiddenValueWire {
	const text = typeof value === "string" ? value : JSON.stringify(value);
	const secret = (name: string, each: unknown): boolean =>
		typeof each === "string"
			? looksSecret(name, each)
			: typeof each === "object" &&
				each !== null &&
				Object.entries(each).some(([key, one]) => secret(key, one));
	return secret(field, value) ? hidden(salt, text) : text;
}

/** A launcher's package, as the arguments name it. */
export interface LauncherPackage {
	readonly launcher: string;
	readonly ecosystem: "npm" | "pypi" | "docker";
	readonly spec: string;
}

/** Flags of each launcher that take a value, so the package is the first word that is not one. */
const VALUE_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
	npx: new Set(["-p", "--package", "-c", "--call", "-w", "--workspace"]),
	bunx: new Set(["-p", "--package"]),
	"pnpm dlx": new Set(["--package", "--allow-build"]),
	"yarn dlx": new Set(["-p", "--package"]),
	uvx: new Set([
		"--from",
		"--with",
		"--with-editable",
		"--with-requirements",
		"--python",
		"-p",
		"--index",
		"--index-url",
		"--default-index",
		"--extra-index-url",
		"-i",
		"--find-links",
		"-f",
		"--constraints",
		"-c",
		"--overrides",
		"--cache-dir",
		"--directory",
	]),
	"pipx run": new Set([
		"--spec",
		"--python",
		"--pip-args",
		"--index-url",
		"-i",
	]),
	"docker run": new Set([
		"-e",
		"--env",
		"--env-file",
		"-v",
		"--volume",
		"--mount",
		"--name",
		"-p",
		"--publish",
		"--network",
		"--net",
		"-w",
		"--workdir",
		"-u",
		"--user",
		"--entrypoint",
		"-l",
		"--label",
		"--platform",
		"--pull",
		"--cpus",
		"-m",
		"--memory",
		"--add-host",
		"--cap-add",
		"--cap-drop",
		"--device",
		"--security-opt",
		"--tmpfs",
		"-h",
		"--hostname",
		"--ipc",
		"--pid",
		"--restart",
		"--runtime",
		"--shm-size",
		"--ulimit",
		"--log-driver",
		"--log-opt",
		"--gpus",
		"--group-add",
		"--stop-signal",
		"--dns",
		"--init-path",
		"--cidfile",
	]),
};

/** Which launcher `command args` is, and the rest of its words. */
function launcherOf(
	command: string,
	args: readonly string[],
):
	| { readonly launcher: string; readonly words: readonly string[] }
	| undefined {
	const base = posix.basename(command);
	if (base === "npx" || base === "bunx" || base === "uvx")
		return { launcher: base, words: args };
	const [first, ...rest] = args;
	if (base === "pnpm" && first === "dlx")
		return { launcher: "pnpm dlx", words: rest };
	if (base === "yarn" && first === "dlx")
		return { launcher: "yarn dlx", words: rest };
	if (base === "pipx" && first === "run")
		return { launcher: "pipx run", words: rest };
	if ((base === "docker" || base === "podman") && first === "run")
		return { launcher: "docker run", words: rest };
	return undefined;
}

/** The package a launcher command runs, if it is one. */
export function launcherPackage(
	command: string,
	args: readonly string[],
): LauncherPackage | undefined {
	const found = launcherOf(command, args);
	if (found === undefined) return undefined;
	const { launcher, words } = found;
	const takesValue = VALUE_FLAGS[launcher] ?? new Set<string>();
	const named: Record<string, string> = {};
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
			if (equals !== -1) named[flag] = word.slice(equals + 1);
			else if (takesValue.has(flag)) {
				named[flag] = words[at + 1] ?? "";
				at += 1;
			}
			continue;
		}
		positional = word;
		break;
	}
	const ecosystem =
		launcher === "uvx" || launcher === "pipx run"
			? "pypi"
			: launcher === "docker run"
				? "docker"
				: "npm";
	const spec =
		launcher === "uvx"
			? (named["--from"] ?? positional)
			: launcher === "pipx run"
				? (named["--spec"] ?? positional)
				: ecosystem === "npm"
					? (named["--package"] ?? named["-p"] ?? positional)
					: positional;
	if (spec === undefined || spec === "") return undefined;
	return { launcher, ecosystem, spec };
}

/** An npm spec's name and the version range or tag written, if any. */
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

/** A PyPI spec's project name and the exact version written, if it is exact. */
export function pypiSpec(spec: string): {
	readonly name: string;
	readonly exact: string | undefined;
	readonly registry: boolean;
} {
	if (/^(\.|\/|~|git\+|https?:|file:)/u.test(spec))
		return { name: spec, exact: undefined, registry: false };
	const match =
		/^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(?:(==|@)\s*([A-Za-z0-9._+!-]+)|.*)$/u.exec(
			spec,
		);
	if (match === null) return { name: spec, exact: undefined, registry: false };
	const version = match[4];
	return {
		name: match[1]!,
		exact: version === undefined || version === "latest" ? undefined : version,
		registry: true,
	};
}

const EXACT_SEMVER = /^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/u;

/**
 * The version an installed package's `package.json` names, or that it names
 * none: such a copy is still the one that runs, and is told by its digest.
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

async function resolvePackage(
	pkg: LauncherPackage,
	probe: McpProbe,
	cwd: string,
): Promise<{
	readonly name: string;
	readonly pinned: boolean;
	readonly resolved: McpResolutionWire;
}> {
	const unresolved = (reason: string): McpResolutionWire => ({
		kind: "unresolved",
		reason,
	});
	if (pkg.ecosystem === "npm") {
		const { name, requested, registry } = npmSpec(pkg.spec);
		const pinned = requested !== undefined && EXACT_SEMVER.test(requested);
		if (!registry)
			return {
				name,
				pinned: false,
				resolved: unresolved("not a registry package, so no release to pin"),
			};
		// `npx` runs a copy installed in the project before any from the registry.
		if (pkg.launcher === "npx") {
			const manifest = posix.join(cwd, "node_modules", name, "package.json");
			let installed: string | undefined;
			try {
				installed = await probe.readText(manifest);
			} catch (error: unknown) {
				return { name, pinned, resolved: unresolved(failureText(error)) };
			}
			if (installed !== undefined) {
				return {
					name,
					pinned,
					resolved: {
						kind: "resolved",
						version: installedVersion(installed),
						digest: `sha256-${createHash("sha256").update(installed).digest("hex")}`,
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
			return { name, pinned, resolved: unresolved(failureText(error)) };
		}
	}
	if (pkg.ecosystem === "pypi") {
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

/** A path as the server would see it: `~` is the home, relative is from its folder. */
async function absolute(
	path: string,
	cwd: string,
	probe: McpProbe,
): Promise<string> {
	return posix.resolve(
		cwd,
		isHomePath(path) ? expandHome(path, await probe.home()) : path,
	);
}

async function hashed(path: string, probe: McpProbe): Promise<McpFileWire> {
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
/** At most this many script arguments are hashed. */
const MAX_FILES = 8;

/** The script files among `words`, each as it is now. */
async function scriptsOf(
	words: readonly string[],
	cwd: string,
	probe: McpProbe,
): Promise<readonly McpFileWire[]> {
	const files: McpFileWire[] = [];
	for (const script of words
		.filter((word) => isLocalPath(word) || SCRIPT.test(word))
		.filter((word) => !word.startsWith("-"))
		.slice(0, MAX_FILES)) {
		const file = await hashed(await absolute(script, cwd, probe), probe);
		// A word that only looks like a path, and is none, is just a word.
		if (file.kind === "hashed" || isLocalPath(script)) files.push(file);
	}
	return files;
}

/**
 * The identity of `server`, and the key it is remembered by on `machine`.
 * `folder` is where the Agent starts: a relative path in the server's
 * configuration is from its `cwd`, or from there.
 */
export async function mcpIdentity(
	machine: MachineId,
	server: McpServerConfig,
	folder: string,
	probe: McpProbe,
	salt: string,
): Promise<{ readonly identity: McpIdentityWire; readonly key: string }> {
	let identity: McpIdentityWire;
	if (server.transport === "http") {
		identity = {
			transport: "http",
			url: server.url ?? "",
			headers: server.headers.map(([name, value]) => ({
				name,
				value: hidden(salt, value),
			})),
		};
	} else {
		const command = server.command ?? "";
		const cwd =
			server.cwd === undefined
				? folder
				: await absolute(server.cwd, folder, probe);
		const base: McpIdentityWire = {
			transport: "stdio",
			command,
			args: maskedArgs(salt, server.args),
			...(server.cwd === undefined ? {} : { cwd: server.cwd }),
			env: server.env.map(([name, value]) => ({
				name,
				value: looksSecret(name, value) ? hidden(salt, value) : value,
			})),
		};
		const pkg = launcherPackage(command, server.args);
		if (pkg !== undefined) {
			const resolved = await resolvePackage(pkg, probe, cwd);
			identity = {
				...base,
				package: {
					launcher: pkg.launcher,
					ecosystem: pkg.ecosystem,
					spec: pkg.spec,
					...resolved,
				},
			};
		} else {
			const binary = isLocalPath(command)
				? await hashed(await absolute(command, cwd, probe), probe)
				: await probe.which(command).then(
						(found): Promise<McpFileWire> | McpFileWire =>
							found === undefined
								? {
										kind: "unresolved",
										path: command,
										reason: "not found on this machine's PATH",
									}
								: hashed(found, probe),
						(error: unknown): McpFileWire => ({
							kind: "unresolved",
							path: command,
							reason: failureText(error),
						}),
					);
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
				value: alsoValue(salt, name, value),
			})),
			...(files.length === 0
				? {}
				: { files: [...(identity.files ?? []), ...files] }),
		};
	}
	const key = createHash("sha256")
		.update(JSON.stringify({ machine, identity: keyed(identity) }))
		.digest("hex");
	return { identity, key };
}

/**
 * The identity as it is keyed: what could not be told is keyed as that, not
 * by why, so a registry that fails in other words each time (a log file's
 * name in npm's last line) asks once, not at every start.
 */
function keyed(identity: McpIdentityWire): McpIdentityWire {
	const file = (each: McpFileWire): McpFileWire =>
		each.kind === "unresolved" ? { ...each, reason: "" } : each;
	const pkg = identity.package;
	return {
		...identity,
		...(pkg === undefined || pkg.resolved.kind === "resolved"
			? {}
			: { package: { ...pkg, resolved: { kind: "unresolved", reason: "" } } }),
		...(identity.binary === undefined ? {} : { binary: file(identity.binary) }),
		...(identity.files === undefined
			? {}
			: { files: identity.files.map(file) }),
	};
}

/** The identity in one line, for a sentence: never a hidden value. */
export function identityLine(identity: McpIdentityWire): string {
	if (identity.transport === "http") return identity.url ?? "";
	return wordsLine([identity.command ?? "", ...(identity.args ?? [])]);
}

function wordsLine(words: readonly (string | HiddenValueWire)[]): string {
	return words
		.map((word) => (typeof word === "string" ? word : "‹hidden›"))
		.join(" ");
}

/** A command in one line, for a sentence: never an argument that looks like a secret. */
export function maskedCommandLine(words: readonly string[]): string {
	return wordsLine(maskedArgs("", words));
}
