/**
 * The extension host imports neither `electron` nor `main/`
 * (`docs/extensions.md`, "Hosts and the one RPC"). Checked in its sources'
 * imports and in the bundle.
 *
 * The packages are the LSP's wire and types (`docs/language-servers.md`,
 * "Microsoft's wire, DevHub's client"); `vscode-languageserver-types` comes
 * with the protocol.
 */

import { readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { specifiersOf } from "../model/sourceImports.testKit.js";
import { makeTempDir } from "../model/temp.testKit.js";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const HOST = join(SRC, "extensionHost");
const API_PACKAGE = resolve(SRC, "..", "..", "..", "packages", "extension-api");
/** Its declarations alone: types and no code, so the shared modules name them too. */
const API_TYPES = join(API_PACKAGE, "devhub.ts");

const PACKAGES = new Set([
  "vscode-jsonrpc/node",
  "vscode-languageserver-protocol/node",
]);

/** The symlink to `std/docker/parse.ts`: no import at all, so the shared modules name its types too. */
const DOCKER_JSON = join(SRC, "main/runtime/dockerJson.ts");

/**
 * The `main/` modules the LSP client shares with main: one fact in one place.
 */
const MAIN_PURE = [
  DOCKER_JSON,
  ...[
    "main/runtime/pathMap.ts",
    "main/runtime/followedFolder.ts",
    "main/runtime/runnable.ts",
  ].map((file) => join(SRC, file)),
];

const SHARED_DIRS = ["ipc", "model"].map((dir) => join(SRC, dir) + "/");
const APP_STATE = join(SRC, "model/appModel.ts");

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

/** What each source imports, parsed once: most are asked about twice. */
const importsRead = new Map<string, string[]>();
function imports(file: string): string[] {
  const read =
    importsRead.get(file) ??
    specifiersOf({ path: file, text: readFileSync(file, "utf8") });
  importsRead.set(file, read);
  return read;
}

function targetOf(file: string, specifier: string): string {
  return resolve(dirname(file), specifier).replace(/\.js$/u, ".ts");
}

const isTest = (file: string) => file.endsWith(".test.ts");
const isShared = (file: string) =>
  SHARED_DIRS.some((dir) => file.startsWith(dir));

function shared(): readonly string[] {
  const found = new Set<string>();
  const reach = (file: string): void => {
    for (const specifier of imports(file)) {
      const target = targetOf(file, specifier);
      if (!specifier.startsWith(".") || !isShared(target) || found.has(target))
        continue;
      found.add(target);
      reach(target);
    }
  };
  [...sources(HOST).filter((file) => !isTest(file)), ...MAIN_PURE].forEach(
    reach,
  );
  return [...found].sort();
}

function badImport(file: string, specifier: string): string | undefined {
  const test = isTest(file);
  if (test && specifier === "../../scripts/build-extension-host.mjs") {
    return undefined;
  }
  if (specifier.startsWith(".")) {
    const target = targetOf(file, specifier);
    if (target === APP_STATE) return `imports ${specifier}, the app's state`;
    if (
      isShared(target) ||
      target === API_TYPES ||
      target === DOCKER_JSON ||
      (!isShared(file) &&
        (target.startsWith(HOST + "/") ||
          MAIN_PURE.includes(target) ||
          target.startsWith(API_PACKAGE + "/")))
    )
      return undefined;
    return `imports ${specifier}, outside src/extensionHost, @devhub/api and what is shared`;
  }
  if (isShared(file)) {
    return `imports ${specifier}: what the host shares is pure`;
  }
  if (MAIN_PURE.includes(file)) {
    return specifier.startsWith("node:")
      ? undefined
      : `imports ${specifier}: the host's main/ modules import only node:`;
  }
  if (specifier.startsWith("node:")) return undefined;
  if (test && (specifier === "vitest" || specifier === "typescript")) {
    return undefined;
  }
  if (PACKAGES.has(specifier)) return undefined;
  return `imports ${specifier}: the host imports no package but the LSP's wire and types`;
}

describe("the extension host's purity", () => {
  it("imports nothing but itself, Node and pure modules it shares", () => {
    const bad = [...sources(HOST), ...shared(), ...MAIN_PURE].flatMap((file) =>
      imports(file).flatMap((specifier) => {
        const why = badImport(file, specifier);
        return why === undefined ? [] : [`${relative(SRC, file)} ${why}`];
      }),
    );
    expect(bad).toEqual([]);
  });

  it("bundles to one file holding no electron and no module but those", async () => {
    const { buildExtensionHost } = (await import(
      // @ts-expect-error: a script, with no types.
      "../../scripts/build-extension-host.mjs"
    )) as { buildExtensionHost: (outDir: string) => Promise<string> };
    const out = makeTempDir("devhub-host-bundle-");
    try {
      const bundle = readFileSync(await buildExtensionHost(out), "utf8");
      expect(bundle).not.toMatch(/require\(["']electron["']\)/u);
      // esbuild heads each module it bundled with its path.
      const modules = [...bundle.matchAll(/^\/\/ (src\/\S+)$/gmu)].map(
        (match) => match[1],
      );
      expect(modules.length).toBeGreaterThan(0);
      const packages = new Set(
        [
          ...bundle.matchAll(
            /^\/\/ \S*node_modules\/\.pnpm\/[^/]+\/node_modules\/([^/]+)\//gmu,
          ),
        ].map((match) => match[1]),
      );
      expect([...packages].sort()).toEqual([
        "vscode-jsonrpc",
        "vscode-languageserver-protocol",
        "vscode-languageserver-types",
      ]);
      const allowed = new Set(
        [...shared(), ...MAIN_PURE].map(
          (file) => `src/${relative(SRC, file).split(sep).join("/")}`,
        ),
      );
      expect(
        modules.filter(
          (module) =>
            !module!.startsWith("src/extensionHost/") && !allowed.has(module!),
        ),
      ).toEqual([]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
