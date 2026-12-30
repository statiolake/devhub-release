/**
 * `McpProbe` on a machine, through its `Runtime`, and of PyPI. Nothing here
 * runs a server or installs a package: `npm view` reads the registry and the
 * machine's `.npmrc`, and runs no package script.
 */

import { briefly } from "../runtime/briefly.js";
import { sha256Sums } from "../../model/sha256Sums.js";
import { stringsIn } from "../../model/record.js";
import { sha256Hex } from "../../model/sha256.js";
import { SHA256 } from "../runtime/wholeFileScripts.js";
import { machineScript } from "../runtime/machineScript.js";
import { readText } from "../runtime/wholeText.js";
import { ranAsText, type Runtime } from "../runtime/runtime.js";
import { programWhy } from "../../model/programSaid.js";
import type { McpProbe } from "./mcpIdentity.js";
import { succeeded } from "../../model/endedWords.js";

const DEADLINE_MS = 20_000;
/**
 * As long as npm's registry says its own answer is good for (`max-age=300`;
 * PyPI says 900), so a version published since is seen as soon as `npx` itself
 * can see it. An `npm view` took 1.1 s, at every start of an Agent, for every
 * server of its.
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

/** Throws, saying why not. */
export type FetchJson = (url: string, signal: AbortSignal) => Promise<unknown>;

export function machineProbe(
	runtime: Runtime,
	options: {
		/** Where a bare command is looked up here (`resolveProgram`). */
		readonly searchPath: string;
		readonly fetchJson: FetchJson;
	},
): McpProbe {
	const run = async (argv: readonly string[], cwd?: string) => {
		const answer = await runtime.exec({
			argv,
			...(cwd === undefined ? {} : { cwd }),
			...briefly(DEADLINE_MS),
		});
		return ranAsText(answer);
	};
	const which = async (command: string): Promise<string | undefined> => {
		const found = await runtime.resolveProgram(command, options.searchPath);
		return found.kind === "absolute_path" || found.kind === "command_name"
			? found.value
			: undefined;
	};
	const program = async (name: string): Promise<string> => {
		const found = await which(name);
		if (found === undefined)
			throw new Error(`there is no ${name} on this machine to ask`);
		return found;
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
			if (!succeeded(answer) || digest === undefined) {
				const why = programWhy(answer.stderr);
				throw new Error(
					`its sha256 could not be read${why === "" ? "" : `: ${why}`}`,
				);
			}
			return digest;
		},
		which,
		home: () => runtime.home(),
		readText: (path) => readText(runtime, path, 1024 * 1024),
		npm: (spec, cwd) =>
			cached(`npm\0${runtime.id}\0${cwd}\0${spec}`, async () => {
				const npm = await program("npm");
				const answer = await run(
					[npm, "view", spec, "name", "version", "dist.integrity", "--json"],
					cwd,
				);
				if (!succeeded(answer))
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
				const body = (await options.fetchJson(
					url,
					AbortSignal.timeout(DEADLINE_MS),
				)) as {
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
		dockerImage: async (image) => {
			// Asked each time: an image pulled since is another one, and the machine
			// itself says which.
			const docker = await program("docker");
			const answer = await run([
				docker,
				"image",
				"inspect",
				"--format",
				"{{.Id}}",
				image,
			]);
			if (succeeded(answer)) return answer.stdout.trim();
			if (/no such (image|object)/iu.test(answer.stderr)) return undefined;
			throw new Error(
				`docker image inspect failed: ${programWhy(answer.stderr)}`,
			);
		},
	};
}
