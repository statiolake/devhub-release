/**
 * The programs that run a package, or a script of the project, by a word
 * after them: which word is what they run. Read by the trust of an MCP server
 * (the package, and so the release, `main/trust/mcpIdentity.ts`) and by the
 * Task Manager (a process's name, `main/diagnostics/processTable.ts`).
 */

import { baseName } from "./pathNames.js";

/** The registries a package runner fetches from. */
export type PackageEcosystem = "npm" | "pypi" | "docker";

/** How a runner that fetches a package is read. */
export interface PackageRunner {
  /** What it is called, however it was written (`npm x` is `npm exec`). */
  readonly name: string;
  readonly ecosystem: PackageEcosystem;
  /** The flags that name the package, before the first word does. */
  readonly packageFlags: readonly string[];
  /** Its other flags that take a value (`takesValue`). */
  readonly otherValueFlags: readonly string[];
  /** It runs the copy in the project's `node_modules`, where there is one, before any from the registry. */
  readonly installedFirst?: true;
  /** The flags that say where it takes the package from. */
  readonly sourceFlags: readonly string[];
  /** The variables that say so, by name. */
  readonly sourceVariables: RegExp;
}

const NPM_FLAGS: Pick<
  PackageRunner,
  "ecosystem" | "packageFlags" | "sourceFlags" | "sourceVariables"
> = {
  ecosystem: "npm",
  packageFlags: ["--package", "-p"],
  sourceFlags: ["--registry", "--userconfig", "--globalconfig"],
  sourceVariables: /registry|userconfig|globalconfig/iu,
};
const PYPI: Pick<PackageRunner, "ecosystem" | "sourceVariables"> = {
  ecosystem: "pypi",
  sourceVariables:
    /^(?:UV|PIP)_.*(?:INDEX|FIND_LINKS|CONFIG|CONSTRAINT|OVERRIDE)/u,
};
const NPX: PackageRunner = {
  name: "npx",
  ...NPM_FLAGS,
  otherValueFlags: ["-c", "--call", "-w", "--workspace"],
  installedFirst: true,
};
const NPM_EXEC: PackageRunner = { ...NPX, name: "npm exec" };
const BUNX: PackageRunner = {
  name: "bunx",
  ...NPM_FLAGS,
  otherValueFlags: [],
  installedFirst: true,
};
const PNPM_DLX: PackageRunner = {
  name: "pnpm dlx",
  ...NPM_FLAGS,
  otherValueFlags: ["--allow-build"],
};
const YARN_DLX: PackageRunner = {
  name: "yarn dlx",
  ...NPM_FLAGS,
  otherValueFlags: [],
};
const UVX: PackageRunner = {
  name: "uvx",
  ...PYPI,
  packageFlags: ["--from"],
  sourceFlags: [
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
    "--config-file",
    "--directory",
    "--project",
  ],
  otherValueFlags: [
    "--with",
    "--with-editable",
    "--with-requirements",
    "--python",
    "-p",
    "--cache-dir",
  ],
};
const PIPX_RUN: PackageRunner = {
  name: "pipx run",
  ...PYPI,
  packageFlags: ["--spec"],
  sourceFlags: ["--index-url", "-i", "--pip-args"],
  otherValueFlags: ["--python"],
};
const DOCKER_RUN: PackageRunner = {
  name: "docker run",
  ecosystem: "docker",
  packageFlags: [],
  sourceFlags: [],
  sourceVariables: /^(?:DOCKER|CONTAINER)_(?:HOST|CONTEXT|CONFIG|CONNECTION)$/u,
  otherValueFlags: [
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
  ],
};

/** A program and its words before what it runs. `project`: that is the project's own, a script or an installed program, and no package is fetched. */
const COMMANDS: readonly (readonly [
  command: string,
  runs: PackageRunner | "project",
])[] = [
  ["npx", NPX],
  ["npm exec", NPM_EXEC],
  ["npm x", NPM_EXEC],
  ["npm run", "project"],
  ["npm", "project"],
  ["pnpx", PNPM_DLX],
  ["pnpm dlx", PNPM_DLX],
  ["pnpm exec", "project"],
  ["pnpm run", "project"],
  ["pnpm", "project"],
  ["yarn dlx", YARN_DLX],
  ["yarn exec", "project"],
  ["yarn run", "project"],
  ["yarn", "project"],
  ["bunx", BUNX],
  ["bun x", BUNX],
  ["bun run", "project"],
  ["uvx", UVX],
  ["uv tool run", UVX],
  ["uv run", "project"],
  ["pipx run", PIPX_RUN],
  ["docker run", DOCKER_RUN],
  ["podman run", DOCKER_RUN],
];

/** Whether the word after `flag` is its value, so not what `runner` runs: what names the package or where it is taken from always has one. */
export function takesValue(runner: PackageRunner, flag: string): boolean {
  return [runner.packageFlags, runner.sourceFlags, runner.otherValueFlags].some(
    (flags) => flags.includes(flag),
  );
}

/** The runner a command line is of, and the words after it. */
interface RunnerCalled {
  readonly runs: PackageRunner | "project";
  readonly rest: readonly string[];
}

/** Which runner `words` (a program, then its arguments) are of, and the words after it, any flag it was given before its verb among them. */
export function runnerOf(words: readonly string[]): RunnerCalled | undefined {
  const [program, ...args] = words;
  if (program === undefined) return undefined;
  const name = baseName(program);
  // The one of the most words: `npm exec` before `npm`.
  let best: (RunnerCalled & { readonly verbs: number }) | undefined;
  for (const [command, runs] of COMMANDS) {
    const [called, ...verbs] = command.split(" ");
    if (called !== name || (best !== undefined && best.verbs >= verbs.length))
      continue;
    const rest = [...args];
    let at = 0;
    const found = verbs.every((verb) => {
      while (rest[at]?.startsWith("-") === true) at += 1;
      if (rest[at] !== verb) return false;
      rest.splice(at, 1);
      return true;
    });
    if (found) best = { runs, rest, verbs: verbs.length };
  }
  return best;
}
