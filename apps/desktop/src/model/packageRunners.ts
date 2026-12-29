/**
 * The programs that run a package, or a script of the project, by a word
 * after them: which word is what they run. Read by the trust of an MCP server
 * (the package, and so the release, `main/trust/mcpIdentity.ts`) and by the
 * Task Manager (a process's name, `main/diagnostics/processTable.ts`).
 */

import { baseName } from "./pathNames.js";

/** How a runner that fetches a package is read. */
export interface PackageRunner {
  /** What it is called, however it was written (`npm x` is `npm exec`). */
  readonly name: string;
  readonly ecosystem: "npm" | "pypi" | "docker";
  /** The flags that name the package, before the first word does. */
  readonly packageFlags: readonly string[];
  /** The flags that take a value, so the package is the first word that is not one. */
  readonly valueFlags: ReadonlySet<string>;
  /** It runs the copy in the project's `node_modules`, where there is one, before any from the registry. */
  readonly installedFirst?: true;
}

const NPM_FLAGS: Pick<PackageRunner, "ecosystem" | "packageFlags"> = {
  ecosystem: "npm",
  packageFlags: ["--package", "-p"],
};
const NPX_VALUES = new Set([
  "-p",
  "--package",
  "-c",
  "--call",
  "-w",
  "--workspace",
]);

const NPX: PackageRunner = {
  name: "npx",
  ...NPM_FLAGS,
  valueFlags: NPX_VALUES,
  installedFirst: true,
};
const NPM_EXEC: PackageRunner = { ...NPX, name: "npm exec" };
const BUNX: PackageRunner = {
  name: "bunx",
  ...NPM_FLAGS,
  valueFlags: new Set(["-p", "--package"]),
  installedFirst: true,
};
const PNPM_DLX: PackageRunner = {
  name: "pnpm dlx",
  ...NPM_FLAGS,
  valueFlags: new Set(["--package", "--allow-build"]),
};
const YARN_DLX: PackageRunner = {
  name: "yarn dlx",
  ...NPM_FLAGS,
  valueFlags: new Set(["-p", "--package"]),
};
const UVX: PackageRunner = {
  name: "uvx",
  ecosystem: "pypi",
  packageFlags: ["--from"],
  valueFlags: new Set([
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
};
const PIPX_RUN: PackageRunner = {
  name: "pipx run",
  ecosystem: "pypi",
  packageFlags: ["--spec"],
  valueFlags: new Set([
    "--spec",
    "--python",
    "--pip-args",
    "--index-url",
    "-i",
  ]),
};
const DOCKER_RUN: PackageRunner = {
  name: "docker run",
  ecosystem: "docker",
  packageFlags: [],
  valueFlags: new Set([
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

/** Which runner `words` (a program, then its arguments) are of, and the words after it, any flag it was given before its verb among them. */
export function runnerOf(words: readonly string[]):
  | {
      readonly runs: PackageRunner | "project";
      readonly rest: readonly string[];
    }
  | undefined {
  const [program, ...args] = words;
  if (program === undefined) return undefined;
  const name = baseName(program);
  // The one of the most words: `npm exec` before `npm`.
  let best:
    | { runs: PackageRunner | "project"; rest: string[]; verbs: number }
    | undefined;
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
