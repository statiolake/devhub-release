/**
 * Every binary DevHub bundles that it does not compile in this build: one
 * fetch, for every architecture the app carries (`docs/bundled-binaries.md`).
 *
 * One per `<os>-<arch>`:
 *
 * - `tools`: DevHub's own build of tmux, bash and OpenSSH, the tools with
 *   no good upstream distribution, made by `scripts/build_tools.py` for this
 *   build: one tarball per tool and platform, each named by the key of what
 *   is run to build it. A build of the same key is taken from the
 *   tools cache; anything else is built, this machine's natively and a
 *   Linux one of another architecture in a container. Nothing is
 *   downloaded for it and no release is asked. OpenSSH is this machine's
 *   alone: the ssh every SSH Workspace runs (`src/main/runtime/bundledSsh.ts`),
 *   never sent to a host.
 * - `rg`: ripgrep's own release, pinned by URL and sha256 in `product.json` (the static musl builds for the Linux
 *   hosts, the Apple Silicon build for this Mac), which the Editor's search
 *   runs (`src/main/editorHost/search.ts`).
 * - `node`: Node.js's Linux builds, for the hosts only (`Runtime.nodeProgram`,
 *   the extension host on an SSH host or in a container), several per
 *   architecture, each keyed by Node's own name for it: `linux-arm64` from
 *   nodejs.org (glibc 2.28 and later), and from unofficial-builds.nodejs.org
 *   `linux-x64-glibc-217` (every x64 glibc host from 2.17: nodejs.org's
 *   `linux-x64` is not carried) and `linux-<arch>-musl` (Alpine). A host is given the one its C library
 *   runs (`src/main/runtime/nodeBuild.ts`). Each is pinned by URL and sha256. A musl build needs the C++
 *   runtime Alpine does not install by default, so its tarball is composed
 *   here: Node.js's, with `nodeMuslLibraries` (Alpine's own packages,
 *   pinned by URL and sha256) added under `lib/`. Nothing is unpacked for
 *   this machine: here DevHub's Node is Electron's, run as Node.
 *
 * What it writes:
 *
 *     out/tmux, out/bash, out/rg,     this machine's, unpacked, where the app
 *     out/openssh                     runs them from
 *     out/host-tools/<os>-<arch>/     each Linux host's tools, as tarballs,
 *                                     sent over SSH as they are
 *                                     (`src/main/runtime/toolDelivery.ts`)
 *     out/host-tools/manifest.json    what is there: per tool its version, and
 *                                     per platform (for node, per build) the
 *                                     file, its sha256, its one directory and
 *                                     where the binary is in it
 *
 * Nothing is downloaded at runtime. An SSH host gets what this step put in
 * the app.
 *
 * The upstream downloads are cached under `~/.cache/devhub/downloads/`
 * (`$XDG_CACHE_HOME`), each checked against its pin every time, and the
 * tools under `~/.cache/devhub/tools/` by `scripts/build_tools.py`, so a
 * build with a warm cache needs no network. Nothing here asks which
 * repository the checkout is: every build is made from the tree alone.
 *
 * `out/host-tools/manifest.json` also records the key of the ssh in
 * `out/openssh` (`opensshKey`), which names that build at runtime
 * (`bundledSshBuild`).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  answersVersion,
  versionAnswer,
} from "../src/main/shell/toolVersion.ts";
import { TAR_END, tarEnd, tarFile, tarRecords } from "../src/main/tar.ts";
import { download } from "./download.mjs";
import { HOSTS, layout, product, TARGETS, toolsFor } from "./targets.mjs";

const LABEL = "fetch-binaries";
const root = fileURLToPath(new URL("..", import.meta.url));

/** The tools unpacked for this machine. */
const OWN_TOOLS = toolsFor("here");
/** The tools a host is given from the bundle, beside the `devhub` command. */
const HOST_TOOLS = toolsFor("hosts");
const here = `${process.platform}-${process.arch === "arm64" ? "arm64" : "x64"}`;
if (!TARGETS.includes(here)) {
  fail(`DevHub bundles for ${TARGETS.join(", ")}, not ${here}`);
}

const cache = join(
  process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
  "devhub",
  "downloads",
);
/** `bytes` at `path`, whole or not at all. */
function writeWhole(path, bytes) {
  writeFileSync(`${path}.part`, bytes);
  renameSync(`${path}.part`, path);
}

function fail(message) {
  console.error(`${LABEL}: ${message}`);
  process.exit(1);
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * The tools upstream releases, which are not DevHub's own. Node is for the
 * hosts alone (pinned for Linux only): this Mac's is Electron's, run as Node.
 */
const UPSTREAM_TOOLS = Object.keys(layout.programs).filter(
  (tool) => product[`${tool}DownloadUrls`] !== undefined,
);

/**
 * Node's builds for one Linux host (`linux-x64`): the keys of
 * `nodeDownloadUrls` that are the host's own or the host's with Node's
 * suffix (`linux-x64-glibc-217`, `linux-x64-musl`; `linux-arm64` itself).
 */
const nodeBuilds = (platform) =>
  Object.keys(product.nodeDownloadUrls ?? {})
    .filter((key) => key === platform || key.startsWith(`${platform}-`))
    .sort();

/**
 * DevHub's own tools for every platform in `platforms`, by
 * `scripts/build_tools.py`: each from its cache when a build of the same key
 * is there, otherwise built (this machine's here, a Linux one of another
 * architecture in a container), or the build ends with why. Each is checked
 * against the version `product.json` pins and the sha256 its build stated.
 * `{ [platform]: { [tool]: { key, version, path, sha256 } } }`.
 */
function ownToolArchives(platforms) {
  const directory = mkdtempSync(join(tmpdir(), "devhub-tools-"));
  const listing = join(directory, "paths.json");
  let built;
  try {
    const ran = spawnSync(
      "python3",
      [
        join(root, "..", "..", "scripts", "build_tools.py"),
        ...platforms,
        "--paths-file",
        listing,
      ],
      { stdio: "inherit" },
    );
    if (ran.error !== undefined || ran.status !== 0) {
      fail(
        `scripts/build_tools.py ${platforms.join(" ")} failed ` +
          `(${ran.error?.message ?? `exit ${ran.status}`}; its reason is above)`,
      );
    }
    built = JSON.parse(readFileSync(listing, "utf8"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  for (const [platform, tools] of Object.entries(built)) {
    for (const [tool, { version, path, sha256: stated }] of Object.entries(
      tools,
    )) {
      const pinned = product[`${tool}Version`];
      if (version !== pinned) {
        fail(
          `${path} is ${platform}'s ${tool} ${version}; product.json pins ${pinned}`,
        );
      }
      if (sha256(readFileSync(path)) !== stated) {
        fail(`${path} is not the sha256 its tool.json states`);
      }
    }
  }
  return built;
}

/** The file at `url`, held to `pin`: from the cache as `name`, or downloaded. */
async function pinnedFile(url, pin, name) {
  if (!/^[0-9a-f]{64}$/u.test(pin ?? "")) {
    fail(
      `product.json pins no sha256 for ${url}. ` +
        "Pin the sha256 the upstream release states.",
    );
  }
  const path = join(cache, name);
  if (existsSync(path) && sha256(readFileSync(path)) === pin) return path;
  console.log(`${LABEL}: ${url}`);
  const bytes = await download(LABEL, url);
  if (sha256(bytes) !== pin) {
    fail(`${url} hashes to ${sha256(bytes)}; product.json pins ${pin}`);
  }
  mkdirSync(cache, { recursive: true });
  writeWhole(path, bytes);
  return path;
}

/** One upstream asset (`rg`, `node`) for `platform` (for node, one build's key). */
function upstreamAsset(tool, platform) {
  const url = product[`${tool}DownloadUrls`]?.[platform];
  if (url === undefined) fail(`product.json states no ${tool} for ${platform}`);
  return pinnedFile(
    url,
    product[`${tool}DownloadSha256`]?.[platform],
    `${tool}-${product[`${tool}Version`]}-${platform}-${basename(url)}`,
  );
}

// --- a musl Node's tarball ---------------------------------------------------
//
// Node.js's musl build links Alpine's libstdc++ and libgcc_s, which a bare
// Alpine does not have. The tarball a musl host is given is Node.js's, with
// those added under `<top>/lib/`, where the runtime points LD_LIBRARY_PATH
// (`runtime/nodeBuild.ts`). They are taken from Alpine's own packages,
// pinned in `nodeMuslLibraries`. Both are tar, read and written as the app
// does (`src/main/tar.ts`) rather than by the build machine's `tar`, whose
// flags differ between GNU and BSD: the new entries are appended where
// Node.js's archive ends, and nothing of Node.js's is rewritten.

/** One file out of an Alpine package (`.apk`: gzip members of tar), symlinks followed. */
function packageFile(apk, wanted) {
  const entries = [...tarRecords(gunzipSync(readFileSync(apk)))];
  let name = wanted;
  for (let hops = 0; hops < 8; hops += 1) {
    const entry = entries.find((candidate) => candidate.name === name);
    if (entry === undefined) fail(`${apk} has no ${name}`);
    if (entry.type === "0" || entry.type === "\0") return entry;
    if (entry.type !== "2") fail(`${apk}: ${name} is not a file or a symlink`);
    name = posix.normalize(
      entry.link.startsWith("/")
        ? entry.link.slice(1)
        : posix.join(posix.dirname(name), entry.link),
    );
  }
  return fail(`${apk}: ${wanted} is a chain of symlinks`);
}

/**
 * The tarball a musl host is given: Node.js's (`upstream`), with each of
 * `nodeMuslLibraries[build]` appended as `<top>/lib/<its name>`. Kept in
 * the download cache under the digest of everything it is made of.
 */
async function muslNodeTarball(build, upstream) {
  const libraries = product.nodeMuslLibraries?.[build];
  if (!Array.isArray(libraries) || libraries.length === 0) {
    fail(`product.json states no nodeMuslLibraries for ${build}`);
  }
  const inputs = sha256(
    JSON.stringify([2, product.nodeDownloadSha256[build], libraries]),
  ).slice(0, 16);
  const path = join(
    cache,
    `node-${product.nodeVersion}-${build}-devhub-${inputs}.tar.gz`,
  );
  if (existsSync(path)) return path;
  const top = topLevel(upstream, binaryPath("node"));
  const tar = gunzipSync(readFileSync(upstream));
  const added = [];
  for (const { url, sha256: pin, file } of libraries) {
    const apk = await pinnedFile(
      url,
      pin,
      `${pin.slice(0, 16)}-${basename(url)}`,
    );
    added.push(
      ...tarFile(
        `${top}/lib/${posix.basename(file)}`,
        packageFile(apk, file).body,
        true,
      ),
    );
  }
  const composed = Buffer.concat([
    tar.subarray(0, tarEnd(tar)),
    ...added,
    TAR_END,
  ]);
  mkdirSync(cache, { recursive: true });
  writeWhole(path, gzipSync(composed, { level: 9 }));
  return path;
}

/** The one directory every entry of a tarball is under. */
function topLevel(archive, binary) {
  const names = execFileSync("tar", ["-tzf", archive], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  })
    .split("\n")
    .filter(Boolean);
  const roots = new Set(names.map((name) => name.split("/")[0]));
  if (roots.size !== 1) {
    fail(`${archive} holds ${roots.size} top-level entries, not one directory`);
  }
  const [top] = roots;
  if (binary !== undefined && !names.includes(`${top}/${binary}`)) {
    fail(`${archive} has no ${top}/${binary}`);
  }
  return top;
}

/** Where the binary is in its tool's directory. */
const binaryPath = (tool) => layout.programs[tool].path;
/** Where a tool is unpacked for this machine, beneath `apps/desktop`. */
const toolPath = (tool) => posix.join(layout.tools, tool);
const ownBinary = (tool) => posix.join(toolPath(tool), binaryPath(tool));

/** Unpacks `archive` as this machine's `name`, unless the stamp says it is there. */
function unpackInto(name, archive, identity) {
  const target = join(root, toolPath(name));
  const stamp = join(target, ".devhub-source");
  if (
    existsSync(stamp) &&
    readFileSync(stamp, "utf8").trim() === identity &&
    existsSync(join(target, binaryPath(name)))
  ) {
    return false;
  }
  const top = topLevel(archive, binaryPath(name));
  // Beside the target and renamed into place, so an interrupted build
  // leaves no half a tool behind the name.
  const staging = `${target}.unpacking`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "-C", staging], { stdio: "inherit" });
  rmSync(target, { recursive: true, force: true });
  renameSync(join(staging, top), target);
  rmSync(staging, { recursive: true, force: true });
  writeFileSync(stamp, `${identity}\n`);
  return true;
}

/**
 * One host's tarballs of one tool, keyed as the manifest keys them: the
 * platform itself, or for node each of its builds. Each with its digest and
 * the file it is in `out/host-tools`.
 */
async function toolArchives(tool, platform, tools) {
  const file = (key) =>
    `${platform}/${tool}-${product[`${tool}Version`]}${key.slice(platform.length)}.tar.gz`;
  if (tool === "node") {
    const builds = nodeBuilds(platform);
    if (builds.length === 0)
      fail(`product.json states no node for ${platform}`);
    const archives = {};
    for (const build of builds) {
      const upstream = await upstreamAsset(tool, build);
      const path = build.endsWith("-musl")
        ? await muslNodeTarball(build, upstream)
        : upstream;
      archives[build] = {
        path,
        sha256: sha256(readFileSync(path)),
        file: file(build),
      };
    }
    return archives;
  }
  if (UPSTREAM_TOOLS.includes(tool)) {
    return {
      [platform]: {
        path: await upstreamAsset(tool, platform),
        sha256: product[`${tool}DownloadSha256`][platform],
        file: file(platform),
      },
    };
  }
  const { path, sha256: digest } = tools[tool];
  return { [platform]: { path, sha256: digest, file: file(platform) } };
}

// --- this machine's ---------------------------------------------------------

const ownTools = ownToolArchives([...new Set([here, ...HOSTS])]);

const unpacked = [];
for (const tool of OWN_TOOLS) {
  const { path, sha256: digest } = (
    await toolArchives(tool, here, ownTools[here])
  )[here];
  if (unpackInto(tool, path, digest)) unpacked.push(tool);
}
// Each answers the version it is pinned at, with an empty environment: what
// the app checks at its first ssh (`sshClient.ts`), checked here first.
for (const tool of OWN_TOOLS) {
  const { flag, says } = versionAnswer(tool, product[`${tool}Version`]);
  const ran = spawnSync(join(root, ownBinary(tool)), [flag], {
    encoding: "utf8",
    env: {},
  });
  // `ssh -V` answers on stderr.
  const said = `${ran.stdout ?? ""}${ran.stderr ?? ""}`.trim();
  if (ran.status !== 0 || !answersVersion(said, says)) {
    fail(
      `${ownBinary(tool)} says ${JSON.stringify(said.split("\n", 1)[0])} (exit ${ran.status}); ` +
        `product.json pins ${says}`,
    );
  }
}

// --- every host's -----------------------------------------------------------

const hostTools = join(root, layout.hostTools);
const manifest = { opensshKey: ownTools[here].openssh.key, tools: {} };
for (const tool of HOST_TOOLS) {
  manifest.tools[tool] = {
    version: product[`${tool}Version`],
    binary: binaryPath(tool),
    platforms: {},
  };
}
let copied = 0;
for (const platform of HOSTS) {
  for (const tool of HOST_TOOLS) {
    const archives = await toolArchives(tool, platform, ownTools[platform]);
    for (const [key, { path, sha256: digest, file }] of Object.entries(
      archives,
    )) {
      const target = join(hostTools, file);
      if (
        !existsSync(target) ||
        statSync(target).size !== statSync(path).size ||
        sha256(readFileSync(target)) !== digest
      ) {
        mkdirSync(join(hostTools, platform), { recursive: true });
        copyFileSync(path, `${target}.part`);
        renameSync(`${target}.part`, target);
        copied += 1;
      }
      manifest.tools[tool].platforms[key] = {
        file,
        sha256: digest,
        topLevelDirectory: topLevel(path, binaryPath(tool)),
      };
    }
  }
}
writeFileSync(
  join(hostTools, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);

console.log(
  `${LABEL}: ${OWN_TOOLS.map(toolPath).join(", ")} for ${here}` +
    (unpacked.length > 0
      ? ` (unpacked ${unpacked.join(", ")})`
      : " (as they were)") +
    `; out/host-tools for ${HOSTS.join(", ")} (${copied} copied)`,
);
