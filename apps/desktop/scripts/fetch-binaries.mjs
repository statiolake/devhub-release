/**
 * Every binary DevHub bundles that it does not compile in this build: one
 * fetch, for every architecture the app carries (`docs/bundled-binaries.md`).
 *
 * `product.json` pins each asset by URL and sha256, one per `<os>-<arch>`:
 *
 * - `tools`: DevHub's own tools release (`scripts/build_tools.py`,
 *   `tools-<toolsDownloadVersion>`, which is `toolsVersion` unless
 *   product.json says otherwise). Each tarball holds tmux, bash and, from
 *   tools-4, OpenSSH, the tools with no good upstream distribution, as
 *   their build scripts wrote them. OpenSSH is this machine's alone: the ssh every SSH Workspace runs
 *   (`src/main/runtime/bundledSsh.ts`), never sent to a host.
 * - `rg`: ripgrep's own release (the static musl builds for the Linux
 *   hosts, the Apple Silicon build for this Mac), which the Editor's search
 *   runs (`src/main/editorHost/search.ts`).
 * - `node`: Node.js's Linux builds, for the hosts only (`Runtime.nodeProgram`,
 *   the extension host on an SSH host or in a container), several per
 *   architecture, each keyed by Node's own name for it: `linux-arm64` from
 *   nodejs.org (glibc 2.28 and later), and from unofficial-builds.nodejs.org
 *   `linux-x64-glibc-217` (every x64 glibc host from 2.17: nodejs.org's
 *   `linux-x64` is not carried) and `linux-<arch>-musl` (Alpine). A host is given the one its C library
 *   runs (`src/main/runtime/nodeBuild.ts`). A musl build needs the C++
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
 * The tools release is downloaded with `gh release download` (the repository
 * is private; an anonymous URL answers 404), so `gh` must be installed and
 * logged in, or `GH_TOKEN` set. Downloads are cached under `~/.cache/devhub/downloads/` (`$XDG_CACHE_HOME`)
 * and checked against the pin every time, so a build with a warm cache needs
 * no network.
 *
 * `DEVHUB_TOOLS_DIR=<dir>` takes the `tools` assets from a local
 * `scripts/build_tools.py` run instead of the release. The directory holds
 * `devhub-tools-<toolsDownloadVersion>-<os>-<arch>.tar.gz` and their `SHA256SUMS`,
 * and that file states their digests instead of `product.json`. This is for
 * testing a tools change before its release exists. A packaged build refuses
 * it (`scripts/package-nightly.py` checks the manifest).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { download } from "./download.mjs";

const LABEL = "fetch-binaries";
const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "out");
const product = JSON.parse(readFileSync(join(root, "product.json"), "utf8"));

/** The Linux machines DevHub reaches over SSH. */
const HOSTS = ["linux-x64", "linux-arm64"];
/** The tools a host is given from the bundle, beside the `devhub` command. */
const HOST_TOOLS = ["tmux", "bash", "rg", "node"];
/**
 * The tools release this build downloads and bundles: `toolsDownloadVersion`,
 * or `toolsVersion` (the release `scripts/build_tools.py` builds from this
 * tree) when it states none. The two differ only between a tools change
 * landing and its release being tagged and pinned: the tree then still
 * bundles the release before it, as `product.json` declares.
 */
const toolsDownloadVersion = String(
  product.toolsDownloadVersion ?? product.toolsVersion,
);
/** The first tools release that holds OpenSSH (`scripts/build_openssh.py`). */
const OPENSSH_SINCE_TOOLS = 4;
/**
 * Whether the release this build bundles holds DevHub's ssh. Declared by
 * `product.json`, never inferred from what a tarball happens to hold: a
 * build that bundles none has SSH Workspaces that fail, saying so
 * (`src/main/runtime/bundledSsh.ts`).
 */
const bundlesOpenssh = Number(toolsDownloadVersion) >= OPENSSH_SINCE_TOOLS;
/** The tools inside DevHub's own tools release. */
const RELEASE_TOOLS = ["tmux", "bash", ...(bundlesOpenssh ? ["openssh"] : [])];

const here = `${process.platform}-${process.arch === "arm64" ? "arm64" : "x64"}`;
if (!["darwin-arm64", ...HOSTS].includes(here)) {
  fail(
    `DevHub bundles for darwin-arm64, linux-x64 and linux-arm64, not ${here}`,
  );
}

const cache = join(
  process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
  "devhub",
  "downloads",
);
const localTools = process.env.DEVHUB_TOOLS_DIR || undefined;

function fail(message) {
  console.error(`${LABEL}: ${message}`);
  process.exit(1);
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * The tools upstream releases, which are not DevHub's own. Node is for the
 * hosts alone (pinned for Linux only): this Mac's is Electron's, run as Node.
 */
const UPSTREAM_TOOLS = ["rg", "node"];

/**
 * Node's builds for one Linux host (`linux-x64`): the keys of
 * `nodeDownloadUrls` that are the host's own or the host's with Node's
 * suffix (`linux-x64-glibc-217`, `linux-x64-musl`; `linux-arm64` itself).
 */
const nodeBuilds = (platform) =>
  Object.keys(product.nodeDownloadUrls ?? {})
    .filter((key) => key === platform || key.startsWith(`${platform}-`))
    .sort();

/** The tools release's asset for `platform`, verified, from the cache or downloaded. */
function toolsAsset(platform) {
  if (localTools !== undefined) return localTool(platform);
  const url = product.toolsDownloadUrls?.[platform];
  const pin = product.toolsDownloadSha256?.[platform];
  if (url === undefined) fail(`product.json states no tools for ${platform}`);
  if (!/^[0-9a-f]{64}$/u.test(pin ?? "")) {
    fail(
      `product.json pins no sha256 for tools ${platform} (${url}). ` +
        `Copy toolsDownloadSha256 from the tools-${toolsDownloadVersion} ` +
        "release's SHA256SUMS, or build the tools with scripts/build_tools.py " +
        "and set DEVHUB_TOOLS_DIR to their directory.",
    );
  }
  const path = join(
    cache,
    `tools-${toolsDownloadVersion}-${platform}-${basename(url)}`,
  );
  if (existsSync(path) && sha256(readFileSync(path)) === pin) return path;
  console.log(`${LABEL}: ${url}`);
  const bytes = releaseAsset(url);
  if (sha256(bytes) !== pin) {
    fail(`${url} hashes to ${sha256(bytes)}; product.json pins ${pin}`);
  }
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${path}.part`, bytes);
  renameSync(`${path}.part`, path);
  return path;
}

/**
 * One upstream asset (`rg`, `node`) for `platform` (for node, one build's
 * key), verified, from the cache or downloaded.
 */
async function upstreamAsset(tool, platform) {
  const url = product[`${tool}DownloadUrls`]?.[platform];
  const pin = product[`${tool}DownloadSha256`]?.[platform];
  if (url === undefined) fail(`product.json states no ${tool} for ${platform}`);
  if (!/^[0-9a-f]{64}$/u.test(pin ?? "")) {
    fail(
      `product.json pins no sha256 for ${tool} ${platform} (${url}). ` +
        "Pin the sha256 the upstream release states.",
    );
  }
  const path = join(
    cache,
    `${tool}-${product[`${tool}Version`]}-${platform}-${basename(url)}`,
  );
  if (existsSync(path) && sha256(readFileSync(path)) === pin) return path;
  console.log(`${LABEL}: ${url}`);
  const bytes = await download(LABEL, url);
  if (sha256(bytes) !== pin) {
    fail(`${url} hashes to ${sha256(bytes)}; product.json pins ${pin}`);
  }
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${path}.part`, bytes);
  renameSync(`${path}.part`, path);
  return path;
}

/** One pinned file that is not a tool's own asset (an Alpine package), verified. */
async function pinnedFile(url, pin) {
  if (!/^[0-9a-f]{64}$/u.test(pin ?? "")) {
    fail(`product.json pins no sha256 for ${url}`);
  }
  const path = join(cache, `${pin.slice(0, 16)}-${basename(url)}`);
  if (existsSync(path) && sha256(readFileSync(path)) === pin) return path;
  console.log(`${LABEL}: ${url}`);
  const bytes = await download(LABEL, url);
  if (sha256(bytes) !== pin) {
    fail(`${url} hashes to ${sha256(bytes)}; product.json pins ${pin}`);
  }
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${path}.part`, bytes);
  renameSync(`${path}.part`, path);
  return path;
}

// --- a musl Node's tarball ---------------------------------------------------
//
// Node.js's musl build links Alpine's libstdc++ and libgcc_s, which a bare
// Alpine does not have. The tarball a musl host is given is Node.js's, with
// those added under `<top>/lib/`, where the runtime points LD_LIBRARY_PATH
// (`runtime/nodeBuild.ts`). They are taken from Alpine's own packages,
// pinned in `nodeMuslLibraries`. Both are tar, read and written here in a
// few lines rather than by the build machine's `tar`, whose flags differ
// between GNU and BSD: the new entries are appended where Node.js's archive
// ends, and nothing of Node.js's is rewritten.

const BLOCK = 512;

/** A NUL-terminated string field of a tar header. */
const tarString = (bytes) => {
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end === -1 ? bytes.length : end).toString("utf8");
};

/** A numeric field of a tar header: octal, or base-256 when its top bit is set. */
function tarNumber(bytes) {
  if (bytes[0] & 0x80) {
    let value = bytes[0] & 0x7f;
    for (const byte of bytes.subarray(1)) value = value * 256 + byte;
    return value;
  }
  const text = tarString(bytes).trim();
  return text.length === 0 ? 0 : Number.parseInt(text, 8);
}

/** A pax extended header's records (`<length> <key>=<value>\n`). */
function paxRecords(data) {
  const records = {};
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space === -1) break;
    const length = Number.parseInt(data.subarray(at, space).toString(), 10);
    if (!(length > 0)) break;
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    records[record.slice(0, equals)] = record.slice(equals + 1);
    at += length;
  }
  return records;
}

/**
 * The entries of an uncompressed tar, long names (pax, GNU) applied, and
 * where its end-of-archive blocks start (its length when it has none, as an
 * Alpine package's segments have none).
 */
function tarEntries(tar) {
  const entries = [];
  let at = 0;
  let pax = {};
  let longName;
  let longLink;
  while (at + BLOCK <= tar.length) {
    const header = tar.subarray(at, at + BLOCK);
    if (header.every((byte) => byte === 0)) return { entries, end: at };
    const size = tarNumber(header.subarray(124, 136));
    const type = header[156] === 0 ? "0" : String.fromCharCode(header[156]);
    const data = tar.subarray(at + BLOCK, at + BLOCK + size);
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "x") pax = paxRecords(data);
    else if (type === "L") longName = tarString(data);
    else if (type === "K") longLink = tarString(data);
    else if (type !== "g") {
      const ustar = tarString(header.subarray(257, 263)) === "ustar";
      const prefix = ustar ? tarString(header.subarray(345, 500)) : "";
      const short = tarString(header.subarray(0, 100));
      entries.push({
        name: pax.path ?? longName ?? (prefix ? `${prefix}/${short}` : short),
        type,
        linkname:
          pax.linkpath ?? longLink ?? tarString(header.subarray(157, 257)),
        mode: tarNumber(header.subarray(100, 108)),
        mtime: tarNumber(header.subarray(136, 148)),
        data,
      });
      pax = {};
      longName = undefined;
      longLink = undefined;
    }
  }
  return { entries, end: at };
}

/** A ustar header for one regular file. */
function tarFileHeader(name, size, mode, mtime) {
  if (Buffer.byteLength(name) > 100)
    fail(`${name} is too long for a tar header`);
  const header = Buffer.alloc(BLOCK);
  const octal = (value, offset, length) =>
    header.write(
      `${value.toString(8).padStart(length - 1, "0")}\0`,
      offset,
      "latin1",
    );
  header.write(name, 0, "utf8");
  octal(mode & 0o7777, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(mtime, 136, 12);
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  header.write("ustar\0" + "00", 257, "latin1");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return header;
}

/** One file out of an Alpine package (`.apk`: gzip members of tar), symlinks followed. */
function packageFile(apk, wanted) {
  const { entries } = tarEntries(gunzipSync(readFileSync(apk)));
  let name = wanted;
  for (let hops = 0; hops < 8; hops += 1) {
    const entry = entries.find((candidate) => candidate.name === name);
    if (entry === undefined) fail(`${apk} has no ${name}`);
    if (entry.type === "0") return entry;
    if (entry.type !== "2") fail(`${apk}: ${name} is not a file or a symlink`);
    name = posix.normalize(
      entry.linkname.startsWith("/")
        ? entry.linkname.slice(1)
        : posix.join(posix.dirname(name), entry.linkname),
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
    JSON.stringify([1, product.nodeDownloadSha256[build], libraries]),
  ).slice(0, 16);
  const path = join(
    cache,
    `node-${product.nodeVersion}-${build}-devhub-${inputs}.tar.gz`,
  );
  if (existsSync(path)) return path;
  const top = topLevel(upstream, binaryPath("node"));
  const tar = gunzipSync(readFileSync(upstream));
  const { end } = tarEntries(tar);
  const added = [];
  for (const { url, sha256: pin, file } of libraries) {
    const entry = packageFile(await pinnedFile(url, pin), file);
    const name = `${top}/lib/${posix.basename(file)}`;
    added.push(tarFileHeader(name, entry.data.length, entry.mode, entry.mtime));
    added.push(entry.data);
    const padding = (BLOCK - (entry.data.length % BLOCK)) % BLOCK;
    added.push(Buffer.alloc(padding));
  }
  added.push(Buffer.alloc(2 * BLOCK));
  const composed = Buffer.concat([tar.subarray(0, end), ...added]);
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${path}.part`, gzipSync(composed, { level: 9 }));
  renameSync(`${path}.part`, path);
  return path;
}

/**
 * The bytes of one asset of DevHub's own tools release, through `gh`. The
 * repository can be private, where an anonymous download of the release URL
 * answers 404, so the URL in `product.json` only names the asset: its
 * repository, tag and file. `gh` brings the login (or `GH_TOKEN`). No `gh`,
 * or one not logged in, ends the build and says so; nothing falls back to
 * the anonymous URL.
 */
function releaseAsset(url) {
  const named = url.match(
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\/([^/]+)$/u,
  );
  if (named === null) fail(`${url} is not a GitHub release asset URL`);
  const [, repo, tag, file] = named;
  const probe = spawnSync("gh", ["auth", "status"], { encoding: "utf8" });
  if (probe.error?.code === "ENOENT") {
    fail(
      `the gh CLI is not installed; it downloads ${file} from ${repo}'s ` +
        "release (https://cli.github.com/)",
    );
  }
  if (probe.status !== 0) {
    fail(
      `gh is not logged in (run \`gh auth login\`, or set GH_TOKEN), so ` +
        `${file} cannot be downloaded from ${repo}:\n${probe.stderr}${probe.stdout}`,
    );
  }
  const directory = join(cache, `gh-${process.pid}`);
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  try {
    execFileSync(
      "gh",
      [
        "release",
        "download",
        tag,
        "--repo",
        repo,
        "--pattern",
        file,
        "--dir",
        directory,
        "--clobber",
      ],
      { stdio: "inherit" },
    );
    return readFileSync(join(directory, file));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function localTool(platform) {
  const name = `devhub-tools-${toolsDownloadVersion}-${platform}.tar.gz`;
  const path = join(localTools, name);
  const sums = readFileSync(join(localTools, "SHA256SUMS"), "utf8");
  const stated = sums
    .split("\n")
    .map((line) => line.trim().split(/\s+\*?/u))
    .find(([, file]) => file === name)?.[0];
  if (stated === undefined || !existsSync(path)) {
    fail(`DEVHUB_TOOLS_DIR=${localTools} has no ${name} in its SHA256SUMS`);
  }
  if (sha256(readFileSync(path)) !== stated) {
    fail(`${path} is not the sha256 its SHA256SUMS states`);
  }
  console.log(
    `${LABEL}: tools for ${platform} from ${path} (DEVHUB_TOOLS_DIR)`,
  );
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

/** Where the binary is in its tool's directory (`toolBinaryPath`). */
const binaryPath = (tool) =>
  tool === "rg" ? tool : tool === "openssh" ? "bin/ssh" : `bin/${tool}`;

/** Unpacks `archive` into `out/<name>`, unless the stamp says it is there. */
function unpackInto(name, archive, identity) {
  const target = join(out, name);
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
 * The tools release's tarball for one platform, opened: its `tools.json`,
 * checked against `product.json`, and each tool's tarball verified.
 */
function openTools(archive, platform) {
  const directory = join(
    cache,
    "tools-unpacked",
    `${platform}-${sha256(readFileSync(archive)).slice(0, 16)}`,
  );
  const top = `devhub-tools-${platform}`;
  if (!existsSync(join(directory, top, "tools.json"))) {
    rmSync(`${directory}.part`, { recursive: true, force: true });
    mkdirSync(`${directory}.part`, { recursive: true });
    execFileSync("tar", ["-xzf", archive, "-C", `${directory}.part`]);
    rmSync(directory, { recursive: true, force: true });
    renameSync(`${directory}.part`, directory);
  }
  const manifest = JSON.parse(
    readFileSync(join(directory, top, "tools.json"), "utf8"),
  );
  if (manifest.toolsVersion !== toolsDownloadVersion) {
    fail(
      `${archive} is tools ${manifest.toolsVersion}; product.json pins ${toolsDownloadVersion}`,
    );
  }
  const tools = {};
  for (const tool of RELEASE_TOOLS) {
    const entry = manifest.tools?.[tool];
    if (entry?.version !== product[`${tool}Version`]) {
      fail(
        `${archive} holds ${tool} ${entry?.version}; product.json pins ${product[`${tool}Version`]}`,
      );
    }
    const path = join(directory, top, entry.file);
    if (sha256(readFileSync(path)) !== entry.sha256) {
      fail(`${archive}: ${entry.file} is not the sha256 its tools.json states`);
    }
    tools[tool] = { path, sha256: entry.sha256 };
  }
  return tools;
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
  return { [platform]: { ...tools[tool], file: file(platform) } };
}

// --- this machine's ---------------------------------------------------------

const release = {};
for (const platform of new Set([here, ...HOSTS])) {
  release[platform] = openTools(toolsAsset(platform), platform);
}

const rg = await upstreamAsset("rg", here);
const unpacked = [
  unpackInto("rg", rg, product.rgDownloadSha256[here]) && "rg",
  unpackInto("tmux", release[here].tmux.path, release[here].tmux.sha256) &&
    "tmux",
  unpackInto("bash", release[here].bash.path, release[here].bash.sha256) &&
    "bash",
  bundlesOpenssh &&
    unpackInto(
      "openssh",
      release[here].openssh.path,
      release[here].openssh.sha256,
    ) &&
    "openssh",
].filter(Boolean);
if (!bundlesOpenssh) {
  // No ssh of an earlier build left behind: what is in `out/` is what
  // product.json declares, and the app says why SSH Workspaces cannot run.
  rmSync(join(out, "openssh"), { recursive: true, force: true });
  console.warn(
    `${LABEL}: WARNING: tools-${toolsDownloadVersion} has no OpenSSH, so this ` +
      "build has no ssh and its SSH Workspaces fail, saying so. Local " +
      `Workspaces are unaffected. Tag tools-${product.toolsVersion} and pin ` +
      "it in product.json (toolsDownloadUrls, toolsDownloadSha256, no " +
      "toolsDownloadVersion) to bundle it.",
  );
}
const reported = execFileSync(join(out, "tmux", "bin", "tmux"), ["-V"], {
  encoding: "utf8",
}).trim();
if (reported !== `tmux ${product.tmuxVersion}`) {
  fail(
    `out/tmux/bin/tmux says ${JSON.stringify(reported)}; product.json pins tmux ${product.tmuxVersion}`,
  );
}
// `ssh -V` answers on stderr, and with an empty environment: what the app
// checks at its first ssh (`sshClient.ts`), checked here first.
if (bundlesOpenssh) {
  const sshSaid = spawnSync(join(out, "openssh", "bin", "ssh"), ["-V"], {
    encoding: "utf8",
    env: {},
  });
  const sshFirst = (sshSaid.stderr ?? "").trim().split("\n", 1)[0];
  if (
    sshSaid.status !== 0 ||
    !sshFirst.startsWith(`OpenSSH_${product.opensshVersion},`)
  ) {
    fail(
      `out/openssh/bin/ssh says ${JSON.stringify(sshFirst)} (exit ${sshSaid.status}); ` +
        `product.json pins OpenSSH_${product.opensshVersion}`,
    );
  }
}

// --- every host's -----------------------------------------------------------

const hostTools = join(out, "host-tools");
const manifest = { tools: {} };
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
    const archives = await toolArchives(tool, platform, release[platform]);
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
if (localTools !== undefined) manifest.localTools = localTools;
writeFileSync(
  join(hostTools, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);

console.log(
  `${LABEL}: out/tmux, out/bash, out/rg${bundlesOpenssh ? ", out/openssh" : ""} for ${here}` +
    ` (tools-${toolsDownloadVersion})` +
    (unpacked.length > 0
      ? ` (unpacked ${unpacked.join(", ")})`
      : " (as they were)") +
    `; out/host-tools for ${HOSTS.join(", ")} (${copied} copied)`,
);
