/**
 * The extensions DevHub ships (`extensions/bundled.json`): each a pinned
 * release of a repository, by repository, tag and the sha256 of its
 * `devhub-extension.tgz` (`docs/editor-extensions.md`, "Release and
 * pinning"). Review is the first.
 *
 * What it writes, inside the app and nothing downloaded at runtime:
 *
 *     out/extensions/<sha256>.tgz      each asset as released
 *     out/extensions/manifest.json     { extensions: [{ repository, tag,
 *                                      sha256, file }], localReview? }
 *
 * The asset comes from the release with the person's `gh` (the repository
 * can be private), is cached under `~/.cache/devhub/downloads/` and is
 * checked against the pin every time: a wrong digest ends the build.
 * An empty list makes no `gh` call.
 *
 * `--review <dir>` takes `<dir>/devhub-extension.tgz`, a local build of
 * Review's `devhub/`, in place of the pinned asset of
 * `statiolake/review-relay`, for work across both repositories. Never the
 * default; the manifest then says `localReview`, and packaging refuses it.
 *
 * For tests: `--bundled <file>`, `--out <dir>`, `--cache <dir>`, `--gh <program>`.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LABEL = "build-extensions";
const ASSET = "devhub-extension.tgz";
const REVIEW = "statiolake/review-relay";
const root = fileURLToPath(new URL("..", import.meta.url));

function fail(message) {
  console.error(`${LABEL}: ${message}`);
  process.exit(1);
}

const options = { review: undefined };
const flags = {
  "--bundled": join(root, "extensions", "bundled.json"),
  "--out": join(root, "out", "extensions"),
  "--cache": join(
    process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    "devhub",
    "downloads",
  ),
  "--gh": "gh",
};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const flag = argv[i];
  const value = argv[i + 1];
  if (value === undefined) fail(`${flag} takes a value`);
  if (flag === "--review") options.review = resolve(value);
  else if (flag in flags)
    flags[flag] = flag === "--gh" ? value : resolve(value);
  else fail(`unknown option ${flag}`);
}
const gh = flags["--gh"];
const out = flags["--out"];
const cache = flags["--cache"];

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

let bundled;
try {
  bundled = JSON.parse(readFileSync(flags["--bundled"], "utf8"));
} catch (error) {
  fail(`${flags["--bundled"]}: ${error.message}`);
}
if (!Array.isArray(bundled.extensions))
  fail('bundled.json has no "extensions" list');

function pinned(entry) {
  const { repository, tag } = entry;
  if (
    !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/u.test(repository ?? "") ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]*$/u.test(tag ?? "") ||
    !/^[0-9a-f]{64}$/u.test(entry.sha256 ?? "")
  ) {
    fail(
      `bundled.json: ${JSON.stringify(entry)} needs repository, tag and sha256`,
    );
  }
  const cached = join(
    cache,
    `ext-${repository.replace("/", "-")}-${tag}-${entry.sha256}.tgz`,
  );
  if (existsSync(cached) && sha256(readFileSync(cached)) === entry.sha256) {
    return readFileSync(cached);
  }
  const directory = join(cache, `gh-ext-${process.pid}`);
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  try {
    console.log(`${LABEL}: ${repository} ${tag}`);
    const ran = spawnSync(
      gh,
      [
        "release",
        "download",
        tag,
        "-R",
        repository,
        "-p",
        ASSET,
        "--dir",
        directory,
      ],
      { encoding: "utf8" },
    );
    if (ran.error?.code === "ENOENT")
      fail("the gh CLI is not installed (https://cli.github.com/)");
    if (ran.status !== 0) {
      fail(
        `gh could not download ${repository} ${tag}:\n${ran.stderr}${ran.stdout}`,
      );
    }
    const bytes = readFileSync(join(directory, ASSET));
    if (sha256(bytes) !== entry.sha256) {
      fail(
        `${repository} ${tag} hashes to ${sha256(bytes)}; bundled.json pins ${entry.sha256}`,
      );
    }
    mkdirSync(cache, { recursive: true });
    writeFileSync(`${cached}.part`, bytes);
    renameSync(`${cached}.part`, cached);
    return bytes;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const manifest = { extensions: [] };
for (const entry of bundled.extensions) {
  let bytes;
  if (options.review !== undefined && entry.repository === REVIEW) {
    const path = join(options.review, ASSET);
    if (!existsSync(path)) fail(`--review: ${path} is not there`);
    bytes = readFileSync(path);
    manifest.localReview = options.review;
    entry.sha256 = sha256(bytes);
  } else {
    bytes = pinned(entry);
  }
  const file = `${entry.sha256}.tgz`;
  writeFileSync(join(out, file), bytes);
  manifest.extensions.push({
    repository: entry.repository,
    tag: entry.tag,
    sha256: entry.sha256,
    file,
  });
}
if (options.review !== undefined && manifest.localReview === undefined) {
  fail(`--review: bundled.json names no ${REVIEW}`);
}
writeFileSync(
  join(out, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
console.log(
  `${LABEL}: ${String(manifest.extensions.length)} bundled extension(s)`,
);
