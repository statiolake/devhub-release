/**
 * `@devhub/api/std/docker`: a docker and Compose client over `std/exec`
 * (`docs/extensions.md`, "The standard library"). DevHub-specific:
 * it knows which `--format json` to ask for and reads the answers with
 * `./parse.ts`, the pure module main's `container.ts` reads with too.
 *
 * - **Argv only**, through `std/exec`: the part's place's login environment,
 *   `resolveProgram`'s "could not find 'docker'" sentence (a
 *   `ProgramUnavailable`, passed through) and cancellation (`signal`).
 * - **Docker's refusals are told apart.** A daemon that does not answer, a
 *   container that is gone, stopped or paused is a `DockerError` whose
 *   `refusal` says which and whose message is a sentence; any other failure
 *   is an `ExecError`.
 * - **`logs` is stdout and stderr together**, as a terminal shows them
 *   (Docker writes a container's stderr to its own stderr), so it runs
 *   `docker` under `/bin/sh -c 'exec "$0" "$@" 2>&1'` with docker's resolved
 *   absolute path and the argv as arguments, never as text.
 *
 * A `machine` or `toolchain` part's: it needs Node, which `ui` parts lack.
 */

import type { ExtensionContext } from "../../devhub.js";
import {
  exec,
  ExecError,
  lines,
  resolveProgram,
  type ExecOptions,
  type LineStream,
  ProgramUnavailable,
} from "../exec/index.js";
import {
  composeFilters,
  dockerRefusal,
  JSON_FORMAT,
  parseComposeProjects,
  parseComposePs,
  parseDiskUsage,
  parseImages,
  parseInspect,
  parseNetworks,
  parsePs,
  parseVolumes,
  type ComposeIdentity,
  type ComposeProject,
  type ComposeService,
  type DiskUsage,
  type DockerRefusal,
  type ImageRow,
  type InspectedContainer,
  type NetworkRow,
  type PsRow,
  type VolumeRow,
} from "./parse.js";

export * from "./parse.js";

/** What every call takes: `std/exec`'s options, and the program. */
export interface DockerOptions
  extends Pick<ExecOptions, "cwd" | "env" | "signal"> {
  /** `docker`, or a path; looked up as any program is. */
  readonly program?: string;
}

/** Docker refused: the daemon is not there, or the container is gone, stopped or paused. */
export class DockerError extends Error {
  override readonly name = "DockerError";
  readonly refusal: DockerRefusal;
  readonly argv: readonly string[];
  constructor(argv: readonly string[], refusal: DockerRefusal) {
    super(
      refusal.kind === "daemon"
        ? `Docker is not answering: ${refusal.said}`
        : `Docker refused ${argv.slice(1, 3).join(" ")}: ${refusal.said}`,
    );
    this.refusal = refusal;
    this.argv = argv;
  }
}

function program(options: DockerOptions): string {
  return options.program ?? "docker";
}

function execOptions(options: DockerOptions): ExecOptions {
  return { cwd: options.cwd, env: options.env, signal: options.signal };
}

/** Runs `docker …args`, answering stdout; a failure is a `DockerError` when Docker refused. */
export async function docker(
  ctx: ExtensionContext,
  args: readonly string[],
  options: DockerOptions = {},
): Promise<string> {
  const argv = [program(options), ...args];
  try {
    return (await exec(ctx, argv, execOptions(options))).stdout;
  } catch (failure) {
    throw told(argv, failure);
  }
}

function told(argv: readonly string[], failure: unknown): unknown {
  if (failure instanceof ExecError) {
    const refusal = dockerRefusal({
      code: failure.code,
      stdout: failure.stdout,
      stderr: failure.stderr,
    });
    if (refusal !== undefined) return new DockerError(argv, refusal);
  }
  return failure;
}

/** Whether `docker` is there and its daemon answers; rejects with the sentence when not. */
export async function ping(
  ctx: ExtensionContext,
  options: DockerOptions = {},
): Promise<void> {
  await docker(ctx, ["version", "--format", "{{.Server.Version}}"], options);
}

// ---- containers -----------------------------------------------------------------------

export interface PsOptions extends DockerOptions {
  /** Include stopped containers (`--all`). */
  readonly all?: boolean;
  /** `--filter` values: `label=a=b`, `name=^/x$`, `status=running`. */
  readonly filters?: readonly string[];
}

/** `docker ps --no-trunc --format json`. */
export async function ps(
  ctx: ExtensionContext,
  options: PsOptions = {},
): Promise<PsRow[]> {
  return parsePs(
    await docker(
      ctx,
      [
        "ps",
        ...(options.all === true ? ["--all"] : []),
        "--no-trunc",
        ...(options.filters ?? []).flatMap((filter) => ["--filter", filter]),
        "--format",
        JSON_FORMAT,
      ],
      options,
    ),
  );
}

/** `docker inspect --type container`: one `InspectedContainer` per id, in order. */
export async function inspect(
  ctx: ExtensionContext,
  ids: readonly string[],
  options: DockerOptions = {},
): Promise<InspectedContainer[]> {
  if (ids.length === 0) return [];
  const found = parseInspect(
    await docker(ctx, ["inspect", "--type", "container", ...ids], options),
  );
  if (found.length !== ids.length) {
    throw new Error(
      `docker inspect answered ${String(found.length)} containers for ${String(ids.length)} ids`,
    );
  }
  return found;
}

export interface LogsOptions extends DockerOptions {
  /** The last lines first (`--tail`); all of them when absent. */
  readonly tail?: number;
  /** Keep following (`-f`); the stream ends only with the container or `cancel()`. */
  readonly follow?: boolean;
  readonly timestamps?: boolean;
}

/**
 * `docker logs [--tail N] [-f] <id>`, stdout and stderr in the order they
 * arrive, as a `LineStream` (`ended` carries a failure: await it).
 */
export async function logs(
  ctx: ExtensionContext,
  id: string,
  options: LogsOptions = {},
): Promise<LineStream> {
  const resolved = await resolveProgram(ctx, program(options), {
    cwd: options.cwd,
    env: options.env,
  });
  if (resolved.kind === "unavailable") throw new ProgramUnavailable(resolved);
  const argv = [
    "/bin/sh",
    "-c",
    'exec "$0" "$@" 2>&1',
    resolved.value,
    "logs",
    ...(options.tail === undefined ? [] : ["--tail", String(options.tail)]),
    ...(options.follow === true ? ["--follow"] : []),
    ...(options.timestamps === true ? ["--timestamps"] : []),
    id,
  ];
  return lines(ctx, argv, execOptions(options));
}

export type ContainerAction =
  | "start"
  | "stop"
  | "restart"
  | "pause"
  | "unpause"
  | "kill";

/** `docker <action> <ids>`. */
export async function act(
  ctx: ExtensionContext,
  action: ContainerAction,
  ids: readonly string[],
  options: DockerOptions = {},
): Promise<void> {
  await docker(ctx, [action, ...ids], options);
}

/** `docker rm [--force] [--volumes] <ids>`. */
export async function remove(
  ctx: ExtensionContext,
  ids: readonly string[],
  options: DockerOptions & {
    readonly force?: boolean;
    readonly volumes?: boolean;
  } = {},
): Promise<void> {
  await docker(
    ctx,
    [
      "rm",
      ...(options.force === true ? ["--force"] : []),
      ...(options.volumes === true ? ["--volumes"] : []),
      ...ids,
    ],
    options,
  );
}

// ---- compose --------------------------------------------------------------------------

/** `docker compose ls --all --format json`. */
export async function composeProjects(
  ctx: ExtensionContext,
  options: DockerOptions = {},
): Promise<ComposeProject[]> {
  return parseComposeProjects(
    await docker(ctx, ["compose", "ls", "--all", "--format", "json"], options),
  );
}

/** The containers `docker ps --all` finds for a project, or one of its services (by label, as `docker compose` does). */
export function composePs(
  ctx: ExtensionContext,
  project: string,
  service?: string,
  options: DockerOptions = {},
): Promise<PsRow[]> {
  return ps(ctx, {
    ...options,
    all: true,
    filters: composeFilters(project, service),
  });
}

/** `docker compose -p P ps --all --format json`: Compose's own view, a row per container: a service with none has no row. */
export async function composeServices(
  ctx: ExtensionContext,
  project: string,
  options: DockerOptions = {},
): Promise<ComposeService[]> {
  return parseComposePs(
    await docker(
      ctx,
      ["compose", "-p", project, "ps", "--all", "--format", "json"],
      options,
    ),
  );
}

/**
 * What `docker compose` acts on: a project, and what else of a container's
 * `ComposeIdentity` is given. Without `configFiles` (`-f`) Compose finds the
 * project by its labels, enough for stop, start, restart and down;
 * `workingDir` is its `--project-directory`; `service` limits it to one.
 */
export interface ComposeTarget
  extends Pick<ComposeIdentity, "project">,
    Partial<Omit<ComposeIdentity, "project">> {}

function composeArgs(target: ComposeTarget): string[] {
  return [
    "compose",
    "-p",
    target.project,
    ...(target.workingDir === undefined
      ? []
      : ["--project-directory", target.workingDir]),
    ...(target.configFiles ?? []).flatMap((file) => ["-f", file]),
  ];
}

/** `docker compose … <stop|start|restart> [service]`. */
export async function composeAct(
  ctx: ExtensionContext,
  action: "start" | "stop" | "restart",
  target: ComposeTarget,
  options: DockerOptions = {},
): Promise<void> {
  await docker(
    ctx,
    [
      ...composeArgs(target),
      action,
      ...(target.service === undefined ? [] : [target.service]),
    ],
    options,
  );
}

/** `docker compose … up -d --build [service]`: rebuild and recreate (needs the project's files). */
export async function composeRebuild(
  ctx: ExtensionContext,
  target: ComposeTarget,
  options: DockerOptions = {},
): Promise<void> {
  await docker(
    ctx,
    [
      ...composeArgs(target),
      "up",
      "--detach",
      "--build",
      ...(target.service === undefined ? [] : [target.service]),
    ],
    options,
  );
}

/** `docker compose … down [--volumes]`. */
export async function composeDown(
  ctx: ExtensionContext,
  target: ComposeTarget,
  options: DockerOptions & { readonly volumes?: boolean } = {},
): Promise<void> {
  await docker(
    ctx,
    [
      ...composeArgs(target),
      "down",
      ...(options.volumes === true ? ["--volumes"] : []),
    ],
    options,
  );
}

// ---- resources ------------------------------------------------------------------------

export async function images(
  ctx: ExtensionContext,
  options: DockerOptions = {},
): Promise<ImageRow[]> {
  return parseImages(
    await docker(
      ctx,
      ["images", "--no-trunc", "--format", JSON_FORMAT],
      options,
    ),
  );
}

export async function volumes(
  ctx: ExtensionContext,
  options: DockerOptions = {},
): Promise<VolumeRow[]> {
  return parseVolumes(
    await docker(ctx, ["volume", "ls", "--format", JSON_FORMAT], options),
  );
}

export async function networks(
  ctx: ExtensionContext,
  options: DockerOptions = {},
): Promise<NetworkRow[]> {
  return parseNetworks(
    await docker(
      ctx,
      ["network", "ls", "--no-trunc", "--format", JSON_FORMAT],
      options,
    ),
  );
}

/** `docker system df --format json`: totals and what is reclaimable. */
export async function diskUsage(
  ctx: ExtensionContext,
  options: DockerOptions = {},
): Promise<DiskUsage[]> {
  return parseDiskUsage(
    await docker(ctx, ["system", "df", "--format", JSON_FORMAT], options),
  );
}

export type PruneScope = "containers" | "images" | "volumes" | "networks";

/** `docker <scope> prune --force`: what Docker printed (what it removed and the space freed). */
export async function prune(
  ctx: ExtensionContext,
  scope: PruneScope,
  options: DockerOptions & { readonly all?: boolean } = {},
): Promise<string> {
  const group = scope === "containers" ? "container" : scope.slice(0, -1);
  return docker(
    ctx,
    [
      group,
      "prune",
      "--force",
      ...(scope === "images" && options.all === true ? ["--all"] : []),
    ],
    options,
  );
}
