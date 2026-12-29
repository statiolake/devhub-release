/**
 * What `docker` says, read: the pure half of `@devhub/api/std/docker`
 * (`docs/extensions.md`, "The standard library"). It imports nothing
 * and uses no Node or DOM types, so `std/docker` reads with it in any part
 * and DevHub's main process reads with it too: `main/runtime/container.ts`,
 * `pathMap.ts` and `shell/containers.ts` import it through the symlink
 * `apps/desktop/src/main/runtime/dockerJson.ts` (main is emitted with
 * `rootDir: src`, so it cannot name `packages/`). One fact in one place.
 *
 * Everything is read from `--format json` (`{{json .}}` where Docker's own
 * `json` shorthand is not old enough everywhere): one JSON object per line
 * for `ps`, `images`, `volume ls`, `network ls` and `system df`; an array for
 * `inspect` and `compose ls`; `compose ps` is either, by Compose's version.
 * An answer DevHub does not understand is thrown, naming what was wrong,
 * never read as an empty list.
 */

/** The labels Compose writes on every container it makes. */
export const COMPOSE_PROJECT_LABEL = "com.docker.compose.project";
export const COMPOSE_SERVICE_LABEL = "com.docker.compose.service";

/** The `--format` for the commands that print a row per line. */
export const JSON_FORMAT = "{{json .}}";

/** What `docker ps` is asked for (`ps --no-trunc --format PS_FORMAT`). */
export const PS_FORMAT = JSON_FORMAT;

/** What `docker start` ends with, after the daemon's sentence for each container. */
const START_FAILED = /^(?:Error: )?failed to start containers: /iu;

/** The line Docker ends with, but for `START_FAILED`, which says no reason. */
function dockerSaid(stderr: string): string {
  return (
    stderr
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !START_FAILED.test(line))
      .pop() ?? ""
  );
}

type Json = Record<string, unknown>;

function record(value: unknown, what: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${what} is not an object`);
  }
  return value as Json;
}

function text(value: Json, key: string): string {
  const found = value[key];
  return typeof found === "string" ? found : "";
}

/** The JSON object of each non-empty line, or the array one line holds. */
function jsonLines(stdout: string, command: string): Json[] {
  const rows: Json[] = [];
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`${command} answered a line DevHub cannot read: ${line}`);
    }
    if (Array.isArray(parsed)) {
      for (const each of parsed) rows.push(record(each, `${command}'s row`));
    } else rows.push(record(parsed, `${command}'s row`));
  }
  return rows;
}

/** A JSON array of objects (`inspect`, `compose ls`), or nothing printed. */
function jsonArray(stdout: string, command: string): Json[] {
  if (stdout.trim() === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`${command} answered something that is not JSON`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${command} answered something that is not a list`);
  }
  return parsed.map((each) => record(each, `${command}'s element`));
}

// ---- refusals --------------------------------------------------------------------------

/** What stopped a `docker` command before the container ran anything. */
export interface DockerRefusal {
  readonly kind: "daemon" | "gone" | "stopped" | "paused";
  /** Docker's own line. */
  readonly said: string;
}

/**
 * Whether a `docker` command's ending is Docker refusing rather than the
 * program in the container answering.
 *
 * Read from Docker's own words, because the exit code cannot say it:
 * `docker exec` exits 1 for a missing container, a stopped one and a daemon
 * that is not there (checked against Engine 29.9.3), and 1 is also what half
 * the commands DevHub runs return for ordinary reasons. So only a failure
 * that wrote nothing to stdout and whose stderr ends with one of Docker's
 * sentences counts (`dockerSaid`): `Error response from daemon: …` for the container, and
 * the client's own for a daemon it could not reach (`failed to connect to the
 * docker API` since 29, `Cannot connect to the Docker daemon` before, `error
 * during connect` on a remote context).
 */
export function dockerRefusal(result: {
  readonly code: number | null;
  readonly stdout?: string;
  readonly stderr: string;
}): DockerRefusal | undefined {
  if (result.code === 0 || result.code === null) return undefined;
  if (result.stdout !== undefined && result.stdout.length > 0) return undefined;
  const said = dockerSaid(result.stderr);
  if (
    /^(failed to connect to the docker API|Cannot connect to the Docker daemon|error during connect)/iu.test(
      said,
    )
  ) {
    return { kind: "daemon", said };
  }
  if (!said.startsWith("Error response from daemon:")) return undefined;
  if (/No such container/iu.test(said)) return { kind: "gone", said };
  if (/is not running/u.test(said)) return { kind: "stopped", said };
  if (/is paused/u.test(said)) return { kind: "paused", said };
  return undefined;
}

// ---- ps --------------------------------------------------------------------------------

/** One row of `docker ps --no-trunc --format json`. */
export interface PsRow {
  /** The full id (`--no-trunc`). */
  readonly id: string;
  /** The first of Docker's names, without a leading `/`. */
  readonly name: string;
  /** Every name (a linked container has several). */
  readonly names: readonly string[];
  readonly image: string;
  readonly command: string;
  /** `running`, `exited`, `created`, `paused`, `restarting`, `dead`, `removing`. */
  readonly state: string;
  /** Docker's sentence: `Up 3 hours (healthy)`, `Exited (1) 2 days ago`. */
  readonly status: string;
  readonly createdAt: string;
  /** Docker's `0.0.0.0:80->80/tcp, :::80->80/tcp`, as written. */
  readonly ports: string;
  readonly labels: Readonly<Record<string, string>>;
}

/**
 * `docker ps`'s `Labels`, `a=b,c=d`. A value may hold commas (Compose's
 * `config_files` does), so a segment that does not start a `key=` continues
 * the previous value.
 */
export function parseLabelList(text: string): Record<string, string> {
  const labels: Record<string, string> = {};
  let last: string | undefined;
  for (const segment of text.split(",")) {
    const equals = segment.indexOf("=");
    if (
      equals > 0 &&
      /^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(segment.slice(0, equals))
    ) {
      last = segment.slice(0, equals);
      labels[last] = segment.slice(equals + 1);
    } else if (last !== undefined) {
      labels[last] = `${labels[last] ?? ""},${segment}`;
    } else if (segment !== "") {
      throw new Error(`docker ps answered labels DevHub cannot read: ${text}`);
    }
  }
  return labels;
}

/** A container's name: the engine writes a `/` before it. */
const withoutSlash = (name: string): string => name.replace(/^\//u, "");

/** `docker ps [--all] --no-trunc --format PS_FORMAT`'s stdout. */
export function parsePs(stdout: string): PsRow[] {
  return jsonLines(stdout, "docker ps").map((row) => {
    const id = text(row, "ID");
    const names = text(row, "Names")
      .split(",")
      .map((name) => withoutSlash(name))
      .filter((name) => name !== "");
    if (id === "" || names.length === 0) {
      throw new Error("docker ps answered a container with no ID or Names");
    }
    return {
      id,
      name: names[0] ?? "",
      names,
      image: text(row, "Image"),
      command: text(row, "Command"),
      state: text(row, "State"),
      status: text(row, "Status"),
      createdAt: text(row, "CreatedAt"),
      ports: text(row, "Ports"),
      labels: parseLabelList(text(row, "Labels")),
    };
  });
}

/** The `--filter` values for one Compose project and service. */
export function composeFilters(project: string, service?: string): string[] {
  return [
    `label=${COMPOSE_PROJECT_LABEL}=${project}`,
    ...(service === undefined
      ? []
      : [`label=${COMPOSE_SERVICE_LABEL}=${service}`]),
  ];
}

/** The Compose labels of a container, when it has them. */
export interface ComposeIdentity {
  readonly project: string;
  readonly service: string;
  /** The `-f` files, in order, when the label is there. */
  readonly configFiles: readonly string[];
  /** The project's folder on the machine, when the label is there. */
  readonly workingDir: string | undefined;
}

export function composeIdentity(
  labels: Readonly<Record<string, string>>,
): ComposeIdentity | undefined {
  const project = labels[COMPOSE_PROJECT_LABEL];
  const service = labels[COMPOSE_SERVICE_LABEL];
  if (project === undefined || service === undefined) return undefined;
  const files = labels["com.docker.compose.project.config_files"] ?? "";
  return {
    project,
    service,
    configFiles: files === "" ? [] : files.split(","),
    workingDir: labels["com.docker.compose.project.working_dir"],
  };
}

// ---- inspect ---------------------------------------------------------------------------

/** One entry of `docker inspect`'s `Mounts`, as much of it as the path map reads. */
export interface ContainerMount {
  /**
   * Docker's `Type`: `bind` is a machine directory or file; anything else
   * (`volume`, `tmpfs`, `npipe`) is not on the machine.
   */
  readonly type: string;
  /** The machine's path for a bind, the volume's for a volume. */
  readonly source: string;
  /** The path in the container. */
  readonly destination: string;
}

/**
 * `docker inspect`'s `Mounts` as `ContainerMount`s: the value of
 * `docker inspect --format '{{json .Mounts}}' <id>`, parsed.
 *
 * `null` is no mounts (Docker writes `null` for an empty list). Anything else
 * that is not a list of objects with a string `Type` and `Destination` is
 * refused, naming what was wrong: an answer DevHub does not understand is not
 * a container with no mounts.
 */
export function mountsFromInspect(value: unknown): ContainerMount[] {
  if (value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error("docker inspect's Mounts is not a list");
  }
  return value.map((entry: unknown, index) => {
    if (typeof entry !== "object" || entry === null) {
      throw new Error(
        `docker inspect's Mounts[${String(index)}] is not an object`,
      );
    }
    const mount = entry as Record<string, unknown>;
    const type = mount["Type"];
    const source = mount["Source"] ?? "";
    const destination = mount["Destination"];
    if (
      typeof type !== "string" ||
      typeof source !== "string" ||
      typeof destination !== "string"
    ) {
      throw new Error(
        `docker inspect's Mounts[${String(index)}] has no Type, Source or Destination`,
      );
    }
    return { type, source, destination };
  });
}

/** A published port of a container. */
export interface PublishedPort {
  /** `80/tcp`. */
  readonly container: string;
  /** Where it is published; absent for an exposed port that is not. */
  readonly host?: { readonly ip: string; readonly port: string };
}

/** What DevHub reads of one `docker inspect --type container`. */
export interface InspectedContainer {
  /** The full id. */
  readonly id: string;
  /** Without Docker's leading `/`. */
  readonly name: string;
  readonly running: boolean;
  readonly paused: boolean;
  /** `State.Status`, for a sentence. */
  readonly status: string;
  /** `Config.User`; empty is the image's default, root. */
  readonly user: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly mounts: readonly ContainerMount[];
  /** `Config.Image`, as it was created. */
  readonly image: string;
  /** `Created`, as Docker wrote it. */
  readonly created: string;
  readonly ports: readonly PublishedPort[];
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function publishedPorts(value: unknown): PublishedPort[] {
  if (typeof value !== "object" || value === null) return [];
  const ports: PublishedPort[] = [];
  for (const [container, bindings] of Object.entries(value)) {
    if (!Array.isArray(bindings) || bindings.length === 0) {
      ports.push({ container });
      continue;
    }
    for (const binding of bindings as unknown[]) {
      const ip = field(binding, "HostIp");
      const port = field(binding, "HostPort");
      ports.push(
        typeof port === "string"
          ? { container, host: { ip: typeof ip === "string" ? ip : "", port } }
          : { container },
      );
    }
  }
  return ports;
}

/** One element of `docker inspect`'s array, read. */
export function parseInspectedContainer(value: unknown): InspectedContainer {
  const id = field(value, "Id");
  const name = field(value, "Name");
  const state = field(value, "State");
  const config = field(value, "Config");
  if (typeof id !== "string" || typeof name !== "string") {
    throw new Error("docker inspect answered a container with no Id or Name");
  }
  const labels: Record<string, string> = {};
  const rawLabels = field(config, "Labels");
  if (typeof rawLabels === "object" && rawLabels !== null) {
    for (const [key, label] of Object.entries(rawLabels)) {
      if (typeof label === "string") labels[key] = label;
    }
  }
  const user = field(config, "User");
  const status = field(state, "Status");
  const image = field(config, "Image");
  const created = field(value, "Created");
  return {
    id,
    name: withoutSlash(name),
    running: field(state, "Running") === true,
    paused: field(state, "Paused") === true,
    status: typeof status === "string" ? status : "unknown",
    user: typeof user === "string" ? user : "",
    labels,
    mounts: mountsFromInspect(field(value, "Mounts") ?? null),
    image: typeof image === "string" ? image : "",
    created: typeof created === "string" ? created : "",
    ports: publishedPorts(field(field(value, "NetworkSettings"), "Ports")),
  };
}

/** `docker inspect --type container <ids>`'s stdout: one container per element. */
export function parseInspect(stdout: string): InspectedContainer[] {
  return jsonArray(stdout, "docker inspect").map(parseInspectedContainer);
}

// ---- compose ---------------------------------------------------------------------------

/** One project of `docker compose ls --all --format json`. */
export interface ComposeProject {
  readonly name: string;
  /** Compose's sentence: `running(2), exited(1)`. */
  readonly status: string;
  /** The `-f` files, in order. */
  readonly configFiles: readonly string[];
}

export function parseComposeProjects(stdout: string): ComposeProject[] {
  return jsonArray(stdout, "docker compose ls").map((row) => {
    const name = text(row, "Name");
    if (name === "")
      throw new Error("docker compose ls answered a project with no Name");
    const files = text(row, "ConfigFiles");
    return {
      name,
      status: text(row, "Status"),
      configFiles: files === "" ? [] : files.split(","),
    };
  });
}

/** One container of `docker compose -p P ps --all --format json`. */
export interface ComposeService {
  readonly id: string;
  readonly name: string;
  readonly service: string;
  readonly state: string;
  readonly status: string;
  readonly image: string;
}

/** Compose before 2.21 printed an array, since then a line per container. */
export function parseComposePs(stdout: string): ComposeService[] {
  return jsonLines(stdout, "docker compose ps").map((row) => {
    const id = text(row, "ID");
    if (id === "")
      throw new Error("docker compose ps answered a container with no ID");
    return {
      id,
      name: text(row, "Name"),
      service: text(row, "Service"),
      state: text(row, "State"),
      status: text(row, "Status"),
      image: text(row, "Image"),
    };
  });
}

// ---- resources -------------------------------------------------------------------------

/** One image of `docker images --no-trunc --format json`. */
export interface ImageRow {
  readonly id: string;
  readonly repository: string;
  readonly tag: string;
  readonly size: string;
  readonly createdSince: string;
}

export function parseImages(stdout: string): ImageRow[] {
  return jsonLines(stdout, "docker images").map((row) => ({
    id: text(row, "ID"),
    repository: text(row, "Repository"),
    tag: text(row, "Tag"),
    size: text(row, "Size"),
    createdSince: text(row, "CreatedSince"),
  }));
}

/** One volume of `docker volume ls --format json`. */
export interface VolumeRow {
  readonly name: string;
  readonly driver: string;
}

export function parseVolumes(stdout: string): VolumeRow[] {
  return jsonLines(stdout, "docker volume ls").map((row) => {
    const name = text(row, "Name");
    if (name === "")
      throw new Error("docker volume ls answered a volume with no Name");
    return { name, driver: text(row, "Driver") };
  });
}

/** One network of `docker network ls --no-trunc --format json`. */
export interface NetworkRow {
  readonly id: string;
  readonly name: string;
  readonly driver: string;
  readonly scope: string;
}

export function parseNetworks(stdout: string): NetworkRow[] {
  return jsonLines(stdout, "docker network ls").map((row) => {
    const name = text(row, "Name");
    if (name === "")
      throw new Error("docker network ls answered a network with no Name");
    return {
      id: text(row, "ID"),
      name,
      driver: text(row, "Driver"),
      scope: text(row, "Scope"),
    };
  });
}

/** One line of `docker system df --format json`. */
export interface DiskUsage {
  /** `Images`, `Containers`, `Local Volumes`, `Build Cache`. */
  readonly type: string;
  readonly total: number;
  readonly active: number;
  /** Docker's text: `1.2GB`. */
  readonly size: string;
  /** Docker's text: `800MB (66%)`. */
  readonly reclaimable: string;
}

export function parseDiskUsage(stdout: string): DiskUsage[] {
  return jsonLines(stdout, "docker system df").map((row) => {
    const count = (key: string): number => {
      const found = row[key];
      const parsed =
        typeof found === "number"
          ? found
          : Number.parseInt(String(found ?? ""), 10);
      if (!Number.isFinite(parsed)) {
        throw new Error(
          `docker system df answered a ${key} that is not a number`,
        );
      }
      return parsed;
    };
    return {
      type: text(row, "Type"),
      total: count("TotalCount"),
      active: count("Active"),
      size: text(row, "Size"),
      reclaimable: text(row, "Reclaimable"),
    };
  });
}
