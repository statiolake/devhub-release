/**
 * `McpProbe` on a machine: what resolving an MCP server's identity
 * (`mcpIdentity.ts`) asks of the machine the server would run on, through
 * its `Runtime`, and of PyPI.
 *
 * Nothing here runs a server or installs a package: a file is hashed
 * (`sha256sum`, or `shasum -a 256` on a Mac), npm is asked what a spec
 * resolves to (`npm view`, which reads the registry and the machine's
 * `.npmrc`, and runs no package script), PyPI's JSON API is read, and an
 * image is inspected (`docker image inspect`). Registry answers are kept
 * for a while (`CACHE_MS`), so Agents starting together do not each ask.
 */

import { PROBE_LIMITS } from "../runtime/remoteScript.js";
import { sha256Sums } from "../../model/sha256Sums.js";
import { stringsIn } from "../../model/record.js";
import { sha256Hex } from "../../model/sha256.js";
import { SHA256 } from "../runtime/wholeFileScripts.js";
import { machineScript } from "../runtime/machineScript.js";
import type { MachineId } from "../../model/machineId.js";
import { readText } from "../runtime/wholeText.js";
import type { Runtime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { programWhy } from "../../model/programSaid.js";
import type { McpProbe } from "./mcpIdentity.js";

const DEADLINE_MS = 20_000;
/**
 * How long a registry's answer is kept: as long as npm's registry says its own
 * is good for (`max-age=300`; PyPI says 900), so a version published since is
 * seen as soon as `npx` itself can see it. An `npm view` took 1.1 s, at every
 * start of an Agent, for every server of its.
 */
const CACHE_MS = 5 * 60 * 1000;

const FILE_SHA256 = `${SHA256}
sha256 < "$1" || { [ $? -eq 127 ] && echo "this machine has neither sha256sum nor shasum" >&2; exit 1; }`;

const cache = new Map<string, { at: number; answer: Promise<unknown> }>();

function cached<T>(key: string, compute: () => Promise<T>): Promise<T> {
	const hit = cache.get(key);
	if (hit !== undefined && Date.now() - hit.at < CACHE_MS)
		return hit.answer as Promise<T>;
	const answer = compute();
	cache.set(key, { at: Date.now(), answer });
	// A failure is not kept: the next start asks again.
	answer.catch(() => cache.delete(key));
	return answer;
}

/** A JSON document over HTTPS, or a throw saying why not. */
export type FetchJson = (url: string) => Promise<unknown>;

export function machineProbe(
	runtime: Runtime,
	machine: MachineId,
	options: {
		/** The PATH a bare command is looked up on, here (`resolveProgram`). */
		readonly searchPath: string;
		readonly fetchJson: FetchJson;
	},
): McpProbe {
	const run = async (argv: readonly string[], cwd?: string) => {
		const answer = await runtime.exec({
			argv,
			...(cwd === undefined ? {} : { cwd }),
			deadline: OperationDeadline.in(DEADLINE_MS),
			cancel: new CancellationToken(),
			limits: PROBE_LIMITS,
		});
		return {
			code: answer.code,
			stdout: answer.stdout.toString("utf8"),
			stderr: answer.stderr.toString("utf8").trim(),
		};
	};
	const program = async (name: string): Promise<string> => {
		const found = await runtime.resolveProgram(name, options.searchPath);
		if (found.kind !== "absolute_path" && found.kind !== "command_name")
			throw new Error(`there is no ${name} on this machine to ask`);
		return found.value;
	};
	return {
		async realFile(path) {
			const kind = await runtime.stat(path);
			if (kind === "absent") return undefined;
			if (kind === "directory") throw new Error(`${path} is a folder`);
			return runtime.realpath(path);
		},
		async sha256(path) {
			const answer = await run(
				machineScript(FILE_SHA256, [path], "devhub-sha256"),
			);
			const digest = sha256Sums(answer.stdout).get("-");
			if (answer.code !== 0 || digest === undefined)
				throw new Error(
					`its sha256 could not be read${answer.stderr === "" ? "" : `: ${answer.stderr}`}`,
				);
			return digest;
		},
		async which(command) {
			const found = await runtime.resolveProgram(command, options.searchPath);
			return found.kind === "absolute_path" || found.kind === "command_name"
				? found.value
				: undefined;
		},
		home: () => runtime.home(),
		readText: (path) => readText(runtime, path, 1024 * 1024),
		npm: (spec, cwd) =>
			cached(`npm\0${machine}\0${cwd}\0${spec}`, async () => {
				const npm = await program("npm");
				const answer = await run(
					[npm, "view", spec, "name", "version", "dist.integrity", "--json"],
					cwd,
				);
				if (answer.code !== 0)
					throw new Error(
						`npm view ${spec} failed: ${programWhy(answer.stderr).replace(/^npm (error|ERR!) /u, "")}`,
					);
				const parsed = JSON.parse(answer.stdout) as unknown;
				// A range several versions match answers each; npx runs the highest.
				const last = (Array.isArray(parsed) ? parsed.at(-1) : parsed) as
					| Record<string, unknown>
					| undefined;
				const version = last?.["version"];
				const integrity = last?.["dist.integrity"];
				if (typeof version !== "string" || typeof integrity !== "string")
					throw new Error(`npm view ${spec} named no version and integrity`);
				return { version, digest: integrity };
			}),
		pypi: (name, version) =>
			cached(`pypi\0${name}\0${version ?? ""}`, async () => {
				const url = `https://pypi.org/pypi/${encodeURIComponent(name)}/${version === undefined ? "" : `${encodeURIComponent(version)}/`}json`;
				const body = (await options.fetchJson(url)) as {
					info?: { version?: unknown };
					urls?: { digests?: { sha256?: unknown } }[];
				};
				const found = body.info?.version;
				const digests = stringsIn(
					(body.urls ?? []).map((file) => file.digests?.sha256),
				).sort();
				if (typeof found !== "string" || digests.length === 0)
					throw new Error(`pypi.org named no release files for ${name}`);
				return {
					version: found,
					digest:
						digests.length === 1
							? `sha256:${digests[0]!}`
							: `sha256:${sha256Hex(digests.join("\n"))} (${String(digests.length)} files)`,
				};
			}),
		dockerImage: (image) =>
			cached(`docker\0${machine}\0${image}`, async () => {
				const docker = await program("docker");
				const answer = await run([
					docker,
					"image",
					"inspect",
					"--format",
					"{{.Id}}",
					image,
				]);
				if (answer.code === 0) return answer.stdout.trim();
				if (/no such (image|object)/iu.test(answer.stderr)) return undefined;
				throw new Error(
					`docker image inspect failed: ${programWhy(answer.stderr)}`,
				);
			}),
	};
}
