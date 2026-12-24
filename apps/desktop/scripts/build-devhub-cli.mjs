/**
 * The `devhub` command as a static Go binary (`cli/`, docs/devhub-cli.md),
 * built from source into `out/cli/<os>-<arch>/devhub` for every platform
 * DevHub runs a `devhub` on: this Mac (darwin-arm64) and the Linux hosts it
 * reaches over SSH (linux-x64, linux-arm64). cgo is off, so each is one file
 * that cross-compiles from any machine and runs on glibc and musl alike.
 *
 * Nothing is downloaded and nothing is published: the packaged app carries
 * these in `Resources/app/out`, and a host is given the one for its platform
 * from there. `SHA256SUMS` beside them is what a delivery checks the bytes
 * against.
 *
 * Go is a build dependency, like the C compiler for `out/native`; unlike the
 * native helpers there is no build without it, because there is no DevHub
 * without its command. `go.mod` states the version (`GOTOOLCHAIN` fetches it
 * if the installed Go is older).
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { builtFrom, source, sourcesDigest } from "./devhub-cli-sources.mjs";
import { layout, TARGETS } from "./targets.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = `${root}/${layout.cli}`;

rmSync(out, { recursive: true, force: true });
rmSync(builtFrom, { force: true });
// Read before the build: an edit made during it leaves the build stale.
const sources = sourcesDigest();
const sums = [];
for (const platform of TARGETS) {
  const [goos, arch] = platform.split("-");
  // Go's name for it.
  const goarch = arch === "x64" ? "amd64" : arch;
  const name = `${platform}/${layout.cliProgram}`;
  const binary = `${out}/${name}`;
  mkdirSync(`${out}/${platform}`, { recursive: true });
  try {
    execFileSync(
      "go",
      ["build", "-trimpath", "-ldflags=-s -w", "-o", binary, "."],
      {
        cwd: source,
        stdio: "inherit",
        env: { ...process.env, CGO_ENABLED: "0", GOOS: goos, GOARCH: goarch },
      },
    );
  } catch (error) {
    throw new Error(
      error.code === "ENOENT"
        ? "building the devhub command needs Go (https://go.dev/dl/); cli/go.mod states the version"
        : `go build of the devhub command for ${platform} failed`,
    );
  }
  const digest = createHash("sha256")
    .update(readFileSync(binary))
    .digest("hex");
  sums.push(`${digest}  ${name}`);
}
writeFileSync(`${out}/SHA256SUMS`, `${sums.join("\n")}\n`);
writeFileSync(builtFrom, `${sources}\n`);
