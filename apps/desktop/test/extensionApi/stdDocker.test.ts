/**
 * `@devhub/api/std/docker` against a `docker` that is a script: each call's
 * argv and each parse, and a missing daemon's sentence. The pure reader is
 * also main's (`main/runtime/dockerJson.ts`); its main-side use is
 * `container.test.ts`.
 */

import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExtensionContext } from "../../../../packages/extension-api/devhub.js";
import {
  act,
  composeAct,
  composeDown,
  composePs,
  composeProjects,
  composeRebuild,
  composeServices,
  diskUsage,
  DockerError,
  images,
  inspect,
  logs,
  networks,
  ping,
  prune,
  ps,
  remove,
  volumes,
} from "../../../../packages/extension-api/std/docker/index.js";
import {
  parseLabelList,
  parsePs,
} from "../../../../packages/extension-api/std/docker/parse.js";
import { ProgramUnavailable } from "../../../../packages/extension-api/std/exec/index.js";

const ctx = {
  place: { role: "machine" },
  workspace: {
    info: { id: "w", label: "w", folder: "/", machine: { kind: "local" } },
  },
} as unknown as ExtensionContext;

const ID = "a".repeat(64);
const PS_ROW = {
  ID,
  Names: "api,web/link",
  Image: "node:22",
  Command: '"node server.js"',
  CreatedAt: "2026-01-01 10:00:00 +0900 JST",
  State: "running",
  Status: "Up 3 hours (healthy)",
  Ports: "0.0.0.0:80->80/tcp, :::80->80/tcp",
  Labels:
    "com.docker.compose.project=shop,com.docker.compose.service=api," +
    "com.docker.compose.project.config_files=/s/a.yml,/s/b.yml,x=1",
};

let dir: string;
let program: string;
let calls: string;

/** What the fake answers, by the words of its argv; the argv of every call is appended to `calls`. */
const SCRIPT = (state: string) => `#!/bin/sh
printf '%s\\n' "$*" >> "${state}/calls"
case "$1 $2" in
  "ps --no-trunc"|"ps --all") cat "${state}/ps" ;;
  "ps --no-trunc --filter"|"ps --all --no-trunc") cat "${state}/ps" ;;
esac
case "$1" in
  inspect) cat "${state}/inspect" ;;
  images) cat "${state}/images" ;;
  system) cat "${state}/df" ;;
  volume) cat "${state}/volumes" ;;
  network) cat "${state}/networks" ;;
  compose)
    case "$*" in
      *" ls "*) cat "${state}/composels" ;;
      *" ps "*) cat "${state}/composeps" ;;
    esac ;;
  logs)
    echo out-line
    echo err-line >&2
    if [ -f "${state}/follow" ]; then exec sleep 30; fi ;;
  version)
    if [ -f "${state}/down" ]; then
      echo "failed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running" >&2
      exit 1
    fi
    echo 29.0.0 ;;
  stop)
    echo "Error response from daemon: No such container: $2" >&2
    exit 1 ;;
  start)
    if [ "$2" = gone ]; then
      echo "Error response from daemon: No such container: $2" >&2
      echo "failed to start containers: $2" >&2
      exit 1
    fi ;;
esac
exit 0
`;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "devhub-std-docker-"));
  program = join(dir, "docker");
  calls = join(dir, "calls");
  await writeFile(program, SCRIPT(dir));
  await chmod(program, 0o755);
  await writeFile(calls, "");
  await writeFile(join(dir, "ps"), `${JSON.stringify(PS_ROW)}\n`);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function called(): Promise<string[]> {
  const text = await readFile(calls, "utf8");
  await writeFile(calls, "");
  return text.split("\n").filter((line) => line !== "");
}

const options = () => ({ program });

describe("std/docker's reader", () => {
  it("reads a label list whose values hold commas", () => {
    expect(parseLabelList("a=b,c=d,e,f=g=h")).toEqual({
      a: "b",
      c: "d,e",
      f: "g=h",
    });
    expect(parseLabelList("")).toEqual({});
  });

  it("refuses a line it cannot read, naming it", () => {
    expect(() => parsePs("nonsense\n")).toThrow(/docker ps.*nonsense/u);
    expect(() => parsePs('{"ID":"x"}\n')).toThrow(/no ID or Names/u);
    expect(parsePs("\n\n")).toEqual([]);
  });
});

describe("std/docker's calls", () => {
  it("lists containers by `ps --no-trunc --format {{json .}}`, with the labels read", async () => {
    const rows = await ps(ctx, { ...options(), all: true });
    expect(await called()).toEqual(["ps --all --no-trunc --format {{json .}}"]);
    expect(rows).toEqual([
      {
        id: ID,
        name: "api",
        names: ["api", "web/link"],
        image: "node:22",
        command: '"node server.js"',
        state: "running",
        status: "Up 3 hours (healthy)",
        createdAt: "2026-01-01 10:00:00 +0900 JST",
        ports: "0.0.0.0:80->80/tcp, :::80->80/tcp",
        labels: {
          "com.docker.compose.project": "shop",
          "com.docker.compose.service": "api",
          "com.docker.compose.project.config_files": "/s/a.yml,/s/b.yml",
          x: "1",
        },
      },
    ]);
  });

  it("filters a Compose project's containers by its labels", async () => {
    await composePs(ctx, "shop", "api", options());
    expect(await called()).toEqual([
      "ps --all --no-trunc --filter label=com.docker.compose.project=shop " +
        "--filter label=com.docker.compose.service=api --format {{json .}}",
    ]);
  });

  it("inspects ids in order and refuses a count that does not match", async () => {
    const element = {
      Id: ID,
      Name: "/api",
      Created: "2026-01-01T01:00:00Z",
      State: { Status: "running", Running: true, Paused: false },
      Config: { User: "node", Image: "node:22", Labels: { a: "b" } },
      Mounts: [{ Type: "bind", Source: "/s", Destination: "/w" }],
      NetworkSettings: {
        Ports: {
          "80/tcp": [{ HostIp: "0.0.0.0", HostPort: "8080" }],
          "9/udp": null,
        },
      },
    };
    await writeFile(join(dir, "inspect"), JSON.stringify([element]));
    const [one] = await inspect(ctx, [ID], options());
    expect(await called()).toEqual([`inspect --type container ${ID}`]);
    expect(one).toEqual({
      id: ID,
      name: "api",
      running: true,
      paused: false,
      status: "running",
      user: "node",
      labels: { a: "b" },
      mounts: [{ type: "bind", source: "/s", destination: "/w" }],
      image: "node:22",
      created: "2026-01-01T01:00:00Z",
      ports: [
        { container: "80/tcp", host: { ip: "0.0.0.0", port: "8080" } },
        { container: "9/udp" },
      ],
    });
    await expect(inspect(ctx, ["x", "y"], options())).rejects.toThrow(
      /1 containers for 2 ids/u,
    );
    expect(await inspect(ctx, [], options())).toEqual([]);
    await called();
  });

  it("streams logs, stderr with stdout, and stops the follow", async () => {
    const plain = await logs(ctx, "c1", { ...options(), tail: 50 });
    const seen: string[] = [];
    for await (const line of plain) seen.push(line);
    await plain.ended;
    expect(seen.sort()).toEqual(["err-line", "out-line"]);
    expect(await called()).toEqual(["logs --tail 50 c1"]);

    await writeFile(join(dir, "follow"), "");
    const following = await logs(ctx, "c1", {
      ...options(),
      tail: 5,
      follow: true,
    });
    const first: string[] = [];
    for await (const line of following) {
      first.push(line);
      if (first.length === 2) break;
    }
    following.cancel();
    await expect(following.ended).rejects.toThrow(/cancelled/u);
    expect(await called()).toEqual(["logs --tail 5 --follow c1"]);
    await rm(join(dir, "follow"));
  });

  it("runs actions, removals and prunes as argv", async () => {
    await act(ctx, "start", ["a", "b"], options());
    await act(ctx, "restart", ["a"], options());
    await remove(ctx, ["a"], { ...options(), force: true, volumes: true });
    await prune(ctx, "containers", options());
    await prune(ctx, "images", { ...options(), all: true });
    await prune(ctx, "volumes", options());
    expect(await called()).toEqual([
      "start a b",
      "restart a",
      "rm --force --volumes a",
      "container prune --force",
      "image prune --force --all",
      "volume prune --force",
    ]);
  });

  it("runs Compose by project, files and service", async () => {
    const target = {
      project: "shop",
      configFiles: ["/s/a.yml", "/s/b.yml"],
      workingDir: "/s",
      service: "api",
    };
    await composeAct(ctx, "stop", { project: "shop" }, options());
    await composeAct(ctx, "restart", target, options());
    await composeRebuild(ctx, target, options());
    await composeDown(
      ctx,
      { project: "shop" },
      { ...options(), volumes: true },
    );
    expect(await called()).toEqual([
      "compose -p shop stop",
      "compose -p shop --project-directory /s -f /s/a.yml -f /s/b.yml restart api",
      "compose -p shop --project-directory /s -f /s/a.yml -f /s/b.yml up --detach --build api",
      "compose -p shop down --volumes",
    ]);
  });

  it("reads Compose's projects and services (an array or a line each)", async () => {
    await writeFile(
      join(dir, "composels"),
      JSON.stringify([
        {
          Name: "shop",
          Status: "running(2), exited(1)",
          ConfigFiles: "/s/a.yml,/s/b.yml",
        },
      ]),
    );
    expect(await composeProjects(ctx, options())).toEqual([
      {
        name: "shop",
        status: "running(2), exited(1)",
        configFiles: ["/s/a.yml", "/s/b.yml"],
      },
    ]);
    const service = {
      ID: ID,
      Name: "shop-api-1",
      Service: "api",
      State: "running",
      Status: "Up",
      Image: "node:22",
    };
    const expected = [
      {
        id: ID,
        name: "shop-api-1",
        service: "api",
        state: "running",
        status: "Up",
        image: "node:22",
      },
    ];
    await writeFile(join(dir, "composeps"), `${JSON.stringify(service)}\n`);
    expect(await composeServices(ctx, "shop", options())).toEqual(expected);
    await writeFile(join(dir, "composeps"), JSON.stringify([service]));
    expect(await composeServices(ctx, "shop", options())).toEqual(expected);
    await called();
  });

  it("reads the resources", async () => {
    await writeFile(
      join(dir, "images"),
      `${JSON.stringify({ ID: "sha256:1", Repository: "node", Tag: "22", Size: "1GB", CreatedSince: "2 days ago" })}\n`,
    );
    await writeFile(
      join(dir, "volumes"),
      `${JSON.stringify({ Name: "pgdata", Driver: "local" })}\n`,
    );
    await writeFile(
      join(dir, "networks"),
      `${JSON.stringify({ ID: "n1", Name: "bridge", Driver: "bridge", Scope: "local" })}\n`,
    );
    await writeFile(
      join(dir, "df"),
      `${JSON.stringify({ Type: "Images", TotalCount: "3", Active: "1", Size: "2GB", Reclaimable: "1GB (50%)" })}\n`,
    );
    expect(await images(ctx, options())).toEqual([
      {
        id: "sha256:1",
        repository: "node",
        tag: "22",
        size: "1GB",
        createdSince: "2 days ago",
      },
    ]);
    expect(await volumes(ctx, options())).toEqual([
      { name: "pgdata", driver: "local" },
    ]);
    expect(await networks(ctx, options())).toEqual([
      { id: "n1", name: "bridge", driver: "bridge", scope: "local" },
    ]);
    expect(await diskUsage(ctx, options())).toEqual([
      {
        type: "Images",
        total: 3,
        active: 1,
        size: "2GB",
        reclaimable: "1GB (50%)",
      },
    ]);
    await called();
  });
});

describe("std/docker's failures", () => {
  it("says a missing daemon in a sentence of its own", async () => {
    await writeFile(join(dir, "down"), "");
    const failure = await ping(ctx, options()).then(
      () => undefined,
      (error: unknown) => error,
    );
    await rm(join(dir, "down"));
    expect(failure).toBeInstanceOf(DockerError);
    expect((failure as DockerError).refusal.kind).toBe("daemon");
    expect((failure as DockerError).message).toMatch(
      /^Docker is not answering: failed to connect to the docker API/u,
    );
  });

  it("tells a container that is gone, and passes other failures through", async () => {
    const gone = await act(ctx, "stop", ["x"], options()).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect((gone as DockerError).refusal.kind).toBe("gone");
    await called();
  });

  it("reads the daemon's sentence, not what docker start ends with", async () => {
    const gone = await act(ctx, "start", ["gone"], options()).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect((gone as DockerError).refusal).toEqual({
      kind: "gone",
      said: "Error response from daemon: No such container: gone",
    });
    await called();
  });

  it("says a missing docker as std/exec does", async () => {
    await expect(
      ps(ctx, { program: "devhub-no-such-docker" }),
    ).rejects.toBeInstanceOf(ProgramUnavailable);
    await expect(
      logs(ctx, "c", { program: "devhub-no-such-docker" }),
    ).rejects.toBeInstanceOf(ProgramUnavailable);
  });
});
