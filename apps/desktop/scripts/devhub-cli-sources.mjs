// What a built `devhub` command is of: `build-devhub-cli.mjs` leaves the
// digest of its sources beside the build, and the tests that run the command
// refuse one built from others (`src/main/cli/devhub.testKit.ts`).
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { layout } from "./targets.mjs";

export const source = fileURLToPath(new URL("../../../cli/", import.meta.url));

/** Where the digest of what was built is left: outside what is packaged as the command. */
export const builtFrom = fileURLToPath(
  new URL(`../${layout.cli}.sources`, import.meta.url),
);

/** The digest of what `go build` reads of `cli/`, as it is now. */
export function sourcesDigest() {
  const digest = createHash("sha256");
  for (const name of readdirSync(source).sort()) {
    if (name.endsWith("_test.go") || !/\.go$|^go\.(mod|sum)$/u.test(name))
      continue;
    const bytes = readFileSync(source + name);
    digest.update(`${name} ${bytes.length}\n`).update(bytes);
  }
  return digest.digest("hex");
}
