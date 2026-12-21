/**
 * The extension host imports neither `electron` nor `main/`
 * (`docs/editor-extensions.md`, "Hosts and the one RPC"): the same file runs
 * under Electron as Node here and under a plain delivered Node on a host or
 * in a container, where neither exists.
 *
 * Two checks: every import specifier of `src/extensionHost/` (relative ones
 * only into it, into the pure `ipc/` modules it shares and into the one
 * named `main/` module below; `node:` built-ins allowed; tests may import
 * `vitest`), and the bundle itself, which must hold no `electron` and no
 * module but those.
 *
 * The `main/` module is the LSP client's: the LSP client maps paths through the
 * `PathMap`, one fact in one place. It may import nothing but
 * `node:`.
 *
 * The packages are the LSP's wire and types, Microsoft's official ones
 * (`docs/editor-extensions.md`, "Microsoft's wire, DevHub's client"): `vscode-jsonrpc` and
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
 * The modules the host shares: pure, with no `node:` import. The manifest's
 * module (the broker checks capabilities with it) brings the chord
 * grammar it validates `side` chords with.
 */
const SHARED = [
  "ipc/extensionHost.ts",
  "ipc/frames.ts",
  "ipc/extensionBroker.ts",
  "ipc/extensionManifest.ts",
  "model/keyNotation.ts",
  // The Workspace's settings tree, and the shape of what it
  // could not take: no import but each other.
  "model/workspaceSettings.ts",
  "model/settingsProblems.ts",
  // The one schema language an extension's settings are typed in: pure.
  "model/schema.ts",
  // The settings' scopes, declarations and language sections: the schema's type only.
  "model/settingLayers.ts",
  // A menu's path as running text (「設定 ▸ 信頼」): no import.
  "model/menuPath.ts",
  // The masking of secret values, main's and the broker's: no import.
  "model/redactions.ts",
].map((file) => join(SRC, file));
/**
 * `@devhub/api` (`packages/extension-api/`): its types, and the std modules
 * a part's process is given at run time (`parts/runner.ts`).
 */
const API_PACKAGE = resolve(SRC, "..", "..", "..", "packages", "extension-api");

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
].map((file) => join(SRC, file));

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

function badImport(file: string, specifier: string): string | undefined {
  const test = file.endsWith(".test.ts");
  if (test && specifier === "../../scripts/build-extension-host.mjs") {
    return undefined;
  }
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(file), specifier).replace(/\.js$/u, ".ts");
    if (
      target.startsWith(HOST + "/") ||
      SHARED.includes(target) ||
      MAIN_PURE.includes(target) ||
      (target.startsWith(API_PACKAGE + "/") && !SHARED.includes(file))
    )
      return undefined;
    return `imports ${specifier}, outside src/extensionHost, @devhub/api and the shared modules`;
  }
  if (MAIN_PURE.includes(file)) {
    return specifier.startsWith("node:")
      ? undefined
      : `imports ${specifier}: the host's main/ modules import only node:`;
  }
  if (specifier.startsWith("node:")) {
    return SHARED.includes(file)
      ? `imports ${specifier}: the shared ipc modules are pure`
      : undefined;
  }
  if (test && (specifier === "vitest" || specifier === "typescript")) {
    return undefined;
  }
  if (PACKAGES.has(specifier) && !SHARED.includes(file)) return undefined;
  return `imports ${specifier}: the host imports no package but the LSP's wire and types`;
}

describe("the extension host's purity", () => {
  it("imports nothing but itself, the shared ipc modules and Node", () => {
    const bad = [...sources(HOST), ...SHARED, ...MAIN_PURE].flatMap((file) =>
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
      // The host's own modules, and those it may share (the lists above).
      const allowed = new Set(
        [...SHARED, ...MAIN_PURE].map(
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
