/**
 * `@devhub/api/std/exec`: running a program with the Runtime's semantics in
 * the part's place (`docs/extensions.md`, "The standard library").
 *
 * - **The place's login environment.** A `machine` or `toolchain` part's
 *   process is started by its host in that place's login environment (the
 *   Runtime's `environment()`), so a program runs in the part's own
 *   environment, with `env` laid over it.
 * - **`resolveProgram`'s search.** A name is looked up on that environment's
 *   `PATH`, a name with a `/` is its own location, and a program that is not
 *   there is a `ProgramUnavailable` whose message is DevHub's sentence for a
 *   missing runtime (`runtimeUnavailable` in DevHub's
 *   `ipc/settings.ts`), word for word.
 * - **Argv only**, never a shell string.
 * - **Without the part's Node flags.** Node puts a part's `--permission` and
 *   its grants into the `NODE_OPTIONS` of whatever the part starts, so a
 *   program written in Node would be held to the part's own files, and one
 *   on an older Node would not start at all. Here every program is started
 *   without them, Node or not (`started`). It takes no right the part has not: a
 *   part with `exec` can start any program, and only its own process is held
 *   to its flags.
 * - **Line streams** (`lines`), **cancellation** (`signal`: an
 *   `AbortSignal`, or anything with its three members), and **a non-zero
 *   exit as an error** (`ExecError`, with the program's stderr).
 *
 * As the Runtime does, a program runs in a process group of its own with no
 * stdin unless one is given, and cancelling it kills the group.
 *
 * In a `ui` part (a Worker, with no Node) `exec` runs over `host.exec`, on
 * this Mac: a declared program, argv only. What `host.exec` cannot honour,
 * `cwd`, `env`, `stdin`, a `signal`, `lines` and `resolveProgram`, is refused
 * with a sentence rather than imitated.
 *
 * This file uses no Node or DOM types, like `devhub.d.ts`: Node is reached
 * at run time, in a part that has it, through the narrow shapes below.
 */

import type { ExtensionContext } from "../../devhub.js";
import { saidWhy } from "./saidWhy.js";

/** How many searched directories the sentence names before it summarises (DevHub's `MAX_SEARCHED_DIRECTORIES`). */
export const MAX_SEARCHED_DIRECTORIES = 12;
/** How much of a program's stderr an `ExecError` keeps: the end, where a reason is. */
export const STDERR_KEPT = 64 * 1024;
/** How many lines `lines` holds for a reader that is behind before it stops reading the program. */
const LINES_HELD = 1024;

/** What cancels a program: an `AbortSignal`, or anything with these members. */
export interface CancelSignal {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

export interface ExecOptions {
  /** The folder it runs in, in the part's place; the part's own when absent. */
  readonly cwd?: string;
  /** Laid over the login environment; `undefined` takes a variable out. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Written to its stdin, which is then closed. Without it there is no stdin. */
  readonly stdin?: string;
  /** Kills the program (its process group) and rejects with `ExecCancelled`. */
  readonly signal?: CancelSignal;
}

/** What a program that exited 0 wrote. */
export interface ExecOutput {
  readonly stdout: string;
  readonly stderr: string;
}

/** How a program was looked for (DevHub's `SettingsRuntimeLookupWire`). */
export type ProgramLookup =
  | { readonly kind: "path"; readonly directories: readonly string[] }
  | { readonly kind: "explicit"; readonly path: string };

/** Where a program was looked for, by name. */
export type ProgramPlace =
  | {
      readonly kind: "machine";
      /** The machine's name; absent on the one DevHub runs on. */
      readonly machine?: string;
    }
  | {
      readonly kind: "container";
      /** The container's name, where the Workspace names it by one. */
      readonly container?: string;
      /** The machine it is on; absent on the one DevHub runs on. */
      readonly machine?: string;
    };

/** What a program name means in the part's place, as a Runtime answers it. */
export type ResolvedProgram =
  | { readonly kind: "absolute_path"; readonly value: string }
  | {
      readonly kind: "unavailable";
      readonly configured: string;
      readonly lookup: ProgramLookup;
      readonly place: ProgramPlace;
    };

/** The program is not there: its message is DevHub's sentence for it. */
export class ProgramUnavailable extends Error {
  override readonly name = "ProgramUnavailable";
  readonly configured: string;
  readonly lookup: ProgramLookup;
  readonly place: ProgramPlace;
  constructor(resolved: Extract<ResolvedProgram, { kind: "unavailable" }>) {
    super(unavailableSentence(resolved));
    this.configured = resolved.configured;
    this.lookup = resolved.lookup;
    this.place = resolved.place;
  }
}

/** The program ran and did not exit 0: its code or signal, and what it wrote. */
export class ExecError extends Error {
  override readonly name = "ExecError";
  readonly argv: readonly string[];
  readonly code: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  /** The end of its stderr (`STDERR_KEPT`). */
  readonly stderr: string;
  constructor(
    argv: readonly string[],
    ended: { readonly code: number | null; readonly signal: string | null },
    output: ExecOutput,
    where: string,
  ) {
    const how =
      ended.code !== null
        ? `exited with ${String(ended.code)}`
        : `was ended by ${ended.signal ?? "an unknown signal"}`;
    const reason = saidWhy(output.stderr);
    super(
      `${argv[0] ?? "the program"}${where} ${how}${reason === "" ? "" : `: ${reason}`}`,
    );
    this.argv = argv;
    this.code = ended.code;
    this.signal = ended.signal;
    this.stdout = output.stdout;
    this.stderr = output.stderr;
  }
}

/** The program was stopped because its `signal` was aborted. */
export class ExecCancelled extends Error {
  override readonly name = "ExecCancelled";
  readonly argv: readonly string[];
  /**
   * `cause`, when there is one, is why its process group could not be
   * signalled (anything but "no such group").
   */
  constructor(argv: readonly string[], cause?: unknown) {
    super(
      `${argv[0] ?? "the program"} was cancelled`,
      cause === undefined ? undefined : { cause },
    );
    this.argv = argv;
  }
}

/**
 * Runs `argv` and answers what it wrote once it exits 0.
 *
 * Rejects with `ProgramUnavailable` for a program that is not there,
 * `ExecError` for a non-zero exit or a signal, `ExecCancelled` once
 * `signal` aborts, and an `Error` saying why when it could not be started
 * (a `cwd` that is not there, a script whose interpreter is not).
 */
export async function exec(
  ctx: ExtensionContext,
  argv: readonly string[],
  options: ExecOptions = {},
): Promise<ExecOutput> {
  checkArgv(argv);
  if (ctx.place.role === "ui") return execOnHost(ctx, argv, options);
  const run = start(ctx, argv, options, undefined);
  return run.ended;
}

/** A program's stdout as lines while it runs. */
export interface LineStream extends AsyncIterable<string> {
  /**
   * How it ended: resolves when it exits 0, rejects as `exec` does. The
   * lines never throw; this is the one place a failure is read from, and a
   * caller must await it.
   */
  readonly ended: Promise<void>;
  /** Stops it: kills its process group; `ended` rejects with `ExecCancelled`. */
  cancel(): void;
}

/**
 * Runs `argv` and yields its stdout line by line as it is written (`\n` or
 * `\r\n`; a last line without one is still a line). A `machine` or
 * `toolchain` part's: `host.exec` answers once, at the end.
 */
export function lines(
  ctx: ExtensionContext,
  argv: readonly string[],
  options: ExecOptions = {},
): LineStream {
  checkArgv(argv);
  if (ctx.place.role === "ui") {
    throw new Error(
      "std/exec: lines() needs a machine or toolchain part; in a ui part host.exec answers once, at the end (use exec())",
    );
  }
  const held: string[] = [];
  let waiting: ((next: IteratorResult<string>) => void) | undefined;
  let done = false;
  let reading: Running | undefined;
  const deliver = (line: string) => {
    if (waiting !== undefined) {
      const wake = waiting;
      waiting = undefined;
      wake({ value: line, done: false });
      return;
    }
    held.push(line);
    if (held.length >= LINES_HELD) reading?.pause();
  };
  reading = start(ctx, argv, options, deliver);
  const finish = () => {
    done = true;
    if (waiting !== undefined) {
      const wake = waiting;
      waiting = undefined;
      wake({ value: undefined, done: true });
    }
  };
  const ended = reading.ended.then(
    () => finish(),
    (error: unknown) => {
      finish();
      throw error;
    },
  );
  const running = reading;
  return {
    ended,
    cancel: () => running.kill(),
    [Symbol.asyncIterator](): AsyncIterator<string> {
      return {
        next: () => {
          const line = held.shift();
          if (line !== undefined) {
            if (held.length < LINES_HELD / 2) running.resume();
            return Promise.resolve({ value: line, done: false });
          }
          if (done) return Promise.resolve({ value: undefined, done: true });
          return new Promise((resolve) => {
            waiting = resolve;
          });
        },
        return: () => {
          // A reader that stops early has stopped wanting the program.
          if (!done) running.kill();
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };
}

/**
 * What `program` means in the part's place: its absolute path, or
 * `unavailable` with the search (the directories of the environment's
 * `PATH`, or the path itself). As a remote Runtime answers it, by
 * `command -v` under the place's environment.
 */
export async function resolveProgram(
  ctx: ExtensionContext,
  program: string,
  options: Pick<ExecOptions, "cwd" | "env"> = {},
): Promise<ResolvedProgram> {
  if (ctx.place.role === "ui") {
    throw new Error(
      "std/exec: resolveProgram() needs a machine or toolchain part; a ui part runs only the programs its manifest declares, through host.exec",
    );
  }
  const env = environment(options.env);
  const answer = await probe(program, options.cwd, env);
  if (answer.kind === "found")
    return { kind: "absolute_path", value: answer.path };
  if (answer.kind === "no-cwd") {
    throw new Error(
      `std/exec: ${answer.cwd}${placeSaid(placeOf(ctx))} is not a folder`,
    );
  }
  return unavailable(ctx, program, options.cwd, env);
}

// ---- the sentence ----------------------------------------------------------------------

/** The `message` of DevHub's `runtimeUnavailable`, for the same facts. */
function unavailableSentence(
  resolved: Extract<ResolvedProgram, { kind: "unavailable" }>,
): string {
  const where = placeSaid(resolved.place);
  if (resolved.lookup.kind === "explicit") {
    const path = resolved.lookup.path;
    const named =
      path === resolved.configured
        ? path
        : `'${resolved.configured}' (${path})`;
    return `DevHub could not find ${named}${where}.`;
  }
  const name = `'${resolved.configured}'`;
  const directories = resolved.lookup.directories;
  if (directories.length === 0) {
    return `DevHub could not find ${name} on PATH${where} (PATH is empty).`;
  }
  const shown = directories.slice(0, MAX_SEARCHED_DIRECTORIES);
  const more = directories.length - shown.length;
  const searched =
    shown.join(", ") + (more > 0 ? `, and ${String(more)} more` : "");
  return `DevHub could not find ${name} on PATH${where} (looked in: ${searched}).`;
}

// ---- Node, reached at run time ---------------------------------------------------------

interface Readable {
  setEncoding(encoding: "utf8"): void;
  on(event: "data", listener: (chunk: string) => void): void;
  pause(): void;
  resume(): void;
}

interface Writable {
  on(event: "error", listener: (error: Error) => void): void;
  end(data: string): void;
}

interface Child {
  readonly pid?: number;
  readonly stdin: Writable | null;
  readonly stdout: Readable;
  readonly stderr: Readable;
  kill(signal: string): boolean;
  on(
    event: "error",
    listener: (error: Error & { readonly code?: string }) => void,
  ): void;
  on(
    event: "close",
    listener: (code: number | null, signal: string | null) => void,
  ): void;
}

interface ChildProcessModule {
  spawn(
    file: string,
    args: readonly string[],
    options: {
      readonly cwd?: string;
      readonly env: Readonly<Record<string, string>>;
      readonly stdio: readonly ["pipe" | "ignore", "pipe", "pipe"];
      readonly detached: true;
    },
  ): Child;
}

/** What this file reads of the global object in a part's Node. */
interface Globals {
  readonly process?: {
    /** There under `--permission` alone. */
    readonly permission?: unknown;
    readonly env: Readonly<Record<string, string | undefined>>;
    kill(pid: number, signal: string): void;
  };
}

const globals = globalThis as unknown as Globals;

/** A specifier TypeScript does not resolve, so this file needs no Node types. */
const CHILD_PROCESS: string = "node:child_process";
let childProcess: Promise<ChildProcessModule> | undefined;

function nodeChildProcess(): Promise<ChildProcessModule> {
  childProcess ??= import(CHILD_PROCESS) as Promise<ChildProcessModule>;
  return childProcess;
}

function nodeProcess(): NonNullable<Globals["process"]> {
  const process = globals.process;
  if (process === undefined) {
    throw new Error(
      "std/exec: this part has no Node process; a program runs from a machine or toolchain part",
    );
  }
  return process;
}

/** The part's environment (the place's login environment) with `extra` laid over it. */
function environment(
  extra: Readonly<Record<string, string | undefined>> | undefined,
): Readonly<Record<string, string>> {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries(nodeProcess().env)) {
    if (value !== undefined) merged[name] = value;
  }
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (value === undefined) delete merged[name];
    else merged[name] = value;
  }
  return merged;
}

/**
 * `argv` as it is spawned: through `env`, which sets `NODE_OPTIONS` to what
 * `env` has, or takes it out, after Node has added the part's flags to it
 * (`spawn` adds them to any environment it is given). `env` keeps the
 * process and every other variable. It reads a first word with a `=` as a
 * variable, so such a program is started by a shell it starts. Without
 * `--permission` nothing is added, and `argv` is spawned as it is.
 */
function started(
  argv: readonly string[],
  env: Readonly<Record<string, string>>,
): [string, ...string[]] {
  const [file = "", ...args] = argv;
  if (nodeProcess().permission === undefined) return [file, ...args];
  const own = env["NODE_OPTIONS"];
  return [
    "/usr/bin/env",
    ...(own === undefined ? ["-u", "NODE_OPTIONS"] : [`NODE_OPTIONS=${own}`]),
    ...(file.includes("=")
      ? ["/bin/sh", "-c", 'exec "$@"', "env", file, ...args]
      : [file, ...args]),
  ];
}

/**
 * What `spawn` would have said of a program `env` could not start: `env`
 * exits 127 for one not there and 126 for one that cannot be run, with its
 * reason, which names it. `undefined` for any other end: a program of its
 * own that ended so because of another one says its own words.
 */
function envCouldNot(
  file: string,
  code: number | null,
  stderr: string,
): (Error & { readonly code: string }) | undefined {
  if (code !== 126 && code !== 127) return undefined;
  const why = /^(?:\/usr\/bin\/)?env: (.*)/u.exec(stderr)?.[1];
  if (why?.includes(file) !== true) return undefined;
  return Object.assign(new Error(why), {
    code: code === 127 ? "ENOENT" : "EACCES",
  });
}

// ---- running one -----------------------------------------------------------------------

interface Running {
  readonly ended: Promise<ExecOutput>;
  kill(): void;
  pause(): void;
  resume(): void;
}

function start(
  ctx: ExtensionContext,
  argv: readonly string[],
  options: ExecOptions,
  onLine: ((line: string) => void) | undefined,
): Running {
  let child: Child | undefined;
  let killed = false;
  let killFailure: unknown;
  let paused = false;
  const cancelled = () => killed;
  const killGroup = () => {
    killed = true;
    if (child?.pid === undefined) return;
    try {
      nodeProcess().kill(-child.pid, "SIGKILL");
    } catch (error: unknown) {
      // ESRCH: the group is already gone, which is what this asks for.
      // Anything else (macOS says EPERM for a group of zombies only) is
      // the cancellation's cause, and the program itself is killed.
      if ((error as { readonly code?: unknown }).code !== "ESRCH") {
        killFailure ??= error;
        child.kill("SIGKILL");
      }
    }
  };
  const ended = (async (): Promise<ExecOutput> => {
    const signal = options.signal;
    if (signal?.aborted === true) throw new ExecCancelled(argv);
    const abort = () => killGroup();
    signal?.addEventListener("abort", abort);
    const env = environment(options.env);
    const { spawn } = await nodeChildProcess();
    if (cancelled()) {
      signal?.removeEventListener("abort", abort);
      throw new ExecCancelled(argv);
    }
    const file = argv[0] ?? "";
    const [program, ...args] = started(argv, env);
    let spawned: Child;
    try {
      spawned = spawn(program, args, {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        env,
        stdio: [
          options.stdin === undefined ? "ignore" : "pipe",
          "pipe",
          "pipe",
        ],
        detached: true,
      });
    } catch (error: unknown) {
      // Node's permission model refuses a part with no `exec` here
      // (ERR_ACCESS_DENIED), before there is a child.
      signal?.removeEventListener("abort", abort);
      throw new Error(
        `std/exec: ${file}${placeSaid(placeOf(ctx))} could not be started: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    child = spawned;
    let stdout = "";
    let stderr = "";
    let partial = "";
    spawned.stdout.setEncoding("utf8");
    spawned.stderr.setEncoding("utf8");
    if (paused) spawned.stdout.pause();
    spawned.stdout.on("data", (chunk) => {
      if (onLine === undefined) {
        stdout += chunk;
        return;
      }
      partial += chunk;
      let newline = partial.indexOf("\n");
      while (newline >= 0) {
        onLine(withoutCarriageReturn(partial.slice(0, newline)));
        partial = partial.slice(newline + 1);
        newline = partial.indexOf("\n");
      }
    });
    spawned.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-STDERR_KEPT);
    });
    if (options.stdin !== undefined && spawned.stdin !== null) {
      // A program that exits before reading it all is answered by its exit,
      // not by the EPIPE of the write.
      spawned.stdin.on("error", () => undefined);
      spawned.stdin.end(options.stdin);
    }
    const outcome = await new Promise<
      | { readonly kind: "closed"; code: number | null; signal: string | null }
      | { readonly kind: "error"; error: Error & { readonly code?: string } }
    >((resolve) => {
      spawned.on("error", (error) => resolve({ kind: "error", error }));
      spawned.on("close", (code, ended) =>
        resolve({ kind: "closed", code, signal: ended }),
      );
    });
    signal?.removeEventListener("abort", abort);
    if (onLine !== undefined && partial !== "") {
      onLine(withoutCarriageReturn(partial));
    }
    if (killed) throw new ExecCancelled(argv, killFailure);
    if (outcome.kind === "error") {
      const code = outcome.error.code;
      if (code === "ENOENT" || code === "EACCES") {
        throw await notStarted(ctx, argv, options.cwd, env, outcome.error);
      }
      throw new Error(
        `std/exec: ${file}${placeSaid(placeOf(ctx))} could not be started: ${outcome.error.message}`,
        { cause: outcome.error },
      );
    }
    const output = { stdout, stderr };
    if (outcome.code !== 0) {
      const could =
        nodeProcess().permission === undefined
          ? undefined
          : envCouldNot(file, outcome.code, stderr);
      if (could !== undefined) {
        throw await notStarted(ctx, argv, options.cwd, env, could);
      }
      throw new ExecError(argv, outcome, output, placeSaid(placeOf(ctx)));
    }
    return output;
  })();
  return {
    ended,
    kill: killGroup,
    pause: () => {
      paused = true;
      child?.stdout.pause();
    },
    resume: () => {
      if (!paused) return;
      paused = false;
      child?.stdout.resume();
    },
  };
}

/**
 * Why `spawn` said ENOENT or EACCES. `execvp` says ENOENT for a program that
 * is not there, a `cwd` that is not, and a script whose interpreter is not;
 * and EACCES for a program that is not there when a directory of `PATH`
 * could not be searched (a `PATH` naming another user's home), as well as
 * for one found but not executable. Only a program not there is "could not
 * find".
 */
async function notStarted(
  ctx: ExtensionContext,
  argv: readonly string[],
  cwd: string | undefined,
  env: Readonly<Record<string, string>>,
  error: Error & { readonly code?: string },
): Promise<Error> {
  const program = argv[0] ?? "";
  const answer = await probe(program, cwd, env);
  if (answer.kind === "no-cwd") {
    return new Error(
      `std/exec: ${program} could not be started: ${answer.cwd}${placeSaid(placeOf(ctx))} is not a folder`,
      { cause: error },
    );
  }
  if (answer.kind === "found") {
    return new Error(
      error.code === "ENOENT"
        ? `std/exec: ${answer.path}${placeSaid(placeOf(ctx))} could not be started: the interpreter its first line names is not there`
        : `std/exec: ${answer.path}${placeSaid(placeOf(ctx))} could not be started: ${error.message}`,
      { cause: error },
    );
  }
  return new ProgramUnavailable(unavailable(ctx, program, cwd, env));
}

/** `command -v` in the place, under `env`, from `cwd` (checked first). */
async function probe(
  program: string,
  cwd: string | undefined,
  env: Readonly<Record<string, string>>,
): Promise<
  | { readonly kind: "found"; readonly path: string }
  | { readonly kind: "no-cwd"; readonly cwd: string }
  | { readonly kind: "missing" }
> {
  const script =
    'if [ -n "$2" ]; then cd -- "$2" 2>/dev/null || { echo "no-cwd"; exit 0; }; fi; ' +
    'found=$(command -v -- "$1") || exit 1; ' +
    'case "$found" in /*) printf "found %s\\n" "$found";; ' +
    '*/*) printf "found %s\\n" "$(pwd)/${found#./}";; *) exit 1;; esac';
  const { spawn } = await nodeChildProcess();
  const child = spawn("/bin/sh", ["-c", script, "sh", program, cwd ?? ""], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", () => undefined);
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (exit) => resolve(exit));
  });
  const said = stdout.trim();
  if (code === 0 && said === "no-cwd")
    return { kind: "no-cwd", cwd: cwd ?? "" };
  if (code === 0 && said.startsWith("found /")) {
    return { kind: "found", path: said.slice("found ".length) };
  }
  if (code === 1) return { kind: "missing" };
  throw new Error(
    `std/exec: looking ${program} up failed (/bin/sh exited with ${String(code)})`,
  );
}

function unavailable(
  ctx: ExtensionContext,
  program: string,
  cwd: string | undefined,
  env: Readonly<Record<string, string>>,
): Extract<ResolvedProgram, { kind: "unavailable" }> {
  const place = placeOf(ctx);
  if (program.includes("/")) {
    const path =
      program.startsWith("/") || cwd === undefined
        ? program
        : `${cwd.replace(/\/+$/u, "")}/${program.replace(/^\.\//u, "")}`;
    return {
      kind: "unavailable",
      configured: program,
      lookup: { kind: "explicit", path },
      place,
    };
  }
  return {
    kind: "unavailable",
    configured: program,
    lookup: {
      kind: "path",
      directories: (env["PATH"] ?? "")
        .split(":")
        .filter((directory) => directory.length > 0),
    },
    place,
  };
}

// ---- a ui part: over host.exec ---------------------------------------------------------

async function execOnHost(
  ctx: ExtensionContext,
  argv: readonly string[],
  options: ExecOptions,
): Promise<ExecOutput> {
  const refused = (
    [
      "cwd",
      "env",
      "stdin",
      "signal",
    ] as const satisfies readonly (keyof ExecOptions)[]
  ).filter((name) => options[name] !== undefined);
  if (refused.length > 0) {
    throw new Error(
      `std/exec: a ui part runs programs through host.exec, which takes argv alone: ${refused.join(", ")} cannot be honoured there`,
    );
  }
  const answer = await ctx.host.exec(argv);
  const output = { stdout: answer.stdout, stderr: answer.stderr };
  if (answer.code !== 0) {
    throw new ExecError(argv, { code: answer.code, signal: null }, output, "");
  }
  return output;
}

// ---- small helpers ---------------------------------------------------------------------

function checkArgv(argv: readonly string[]): void {
  if (argv.length === 0 || argv[0] === "") {
    throw new Error("std/exec: argv names no program");
  }
}

/** The part's place, by name. */
function placeOf(ctx: ExtensionContext): ProgramPlace {
  const info = ctx.workspace?.info;
  const on = info?.machine.kind === "ssh" ? { machine: info.machine.host } : {};
  if (ctx.place.role !== "toolchain") return { kind: "machine", ...on };
  return {
    kind: "container",
    ...(info?.container?.by === "name"
      ? { container: info.container.name }
      : {}),
    ...on,
  };
}

/**
 * A place in a sentence, as DevHub's `machineWhere` says it: `""` on the
 * machine DevHub runs on, `" on build-box"`, `" in the container api on
 * build-box"`.
 */
function placeSaid(place: ProgramPlace): string {
  const on = place.machine === undefined ? "" : ` on ${place.machine}`;
  if (place.kind === "machine") return on;
  const name = place.container === undefined ? "" : ` ${place.container}`;
  return ` in the container${name}${on}`;
}

function withoutCarriageReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
