/**
 * The extension host imports neither `electron` nor `main/`
 * (`docs/extensions.md`, "Hosts and the one RPC"): the same file runs
 * under Electron as Node here and under a plain delivered Node on a host or
 * in a container, where neither exists.
 *
 * Two checks: every import specifier of `src/extensionHost/` (relative ones
 * only into it, into what it shares and into the named
 * `main/` modules below; `node:` built-ins allowed; tests may import
 * `vitest`), and the bundle itself, which must hold no `electron` and no
 * module but those.
 *
 * What it shares is every module of `ipc/` and `model/` it reaches, found by
 * its imports: each is pure (no `node:`, no package, nothing but such
 * modules and the API's types), and none is the app's own state.
 *
 * The `main/` modules are the LSP client's: it maps paths through the
 * `PathMap` and follows folders as main does (`followedFolder.ts`), one fact
 * in one place. They may import nothing but `node:` and what is shared.
 *
 * The packages are the LSP's wire and types, Microsoft's official ones
 * (`docs/language-servers.md`, "Microsoft's wire, DevHub's client"): `vscode-jsonrpc` and
 * `vscode-languageserver-protocol`, with `vscode-languageserver-types`, the
 * protocol's own dependency, in the bundle beside them. No other.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const HOST = join(SRC, "extensionHost");
/**
 * `@devhub/api` (`packages/extension-api/`): its types, and the std modules
 * a part's process is given at run time (`parts/runner.ts`).
 */
const API_PACKAGE = resolve(SRC, "..", "..", "..", "packages", "extension-api");
/** Its declarations alone: types and no code, so the shared modules name them too. */
const API_TYPES = join(API_PACKAGE, "devhub.ts");

/** The packages the host may import, and their `/node` entries. */
const PACKAGES = new Set([
  "vscode-jsonrpc/node",
  "vscode-languageserver-protocol/node",
]);

/** `main/` modules the host may import: pure, importing nothing but `node:`. */
const MAIN_PURE = [
  "main/runtime/pathMap.ts",
  // The symlink to `std/docker/parse.ts`: no import at all.
  "main/runtime/dockerJson.ts",
  // How a folder is followed, main's and the root watcher's.
  "main/runtime/followedFolder.ts",
  // Which errno says that nothing is there: no import.
  "main/runtime/meansAbsent.ts",
].map((file) => join(SRC, file));

/** Where what every process shares is. */
const SHARED_DIRS = ["ipc", "model"].map((dir) => join(SRC, dir) + "/");
/** What main alone holds: the app's state, no matter for a host. */
const APP_STATE = join(SRC, "model/appModel.ts");

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

function imports(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
  );
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      found.push(node.moduleSpecifier.text);
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require")) &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The source a relative `specifier` of `file` names. */
function targetOf(file: string, specifier: string): string {
  return resolve(dirname(file), specifier).replace(/\.js$/u, ".ts");
}

const isTest = (file: string) => file.endsWith(".test.ts");
const isShared = (file: string) =>
  SHARED_DIRS.some((dir) => file.startsWith(dir));

/** The modules the host shares: those its files reach, and those they reach. */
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
    const out = mkdtempSync(join(tmpdir(), "devhub-host-bundle-"));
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
      // The host's own modules, and those it shares.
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
