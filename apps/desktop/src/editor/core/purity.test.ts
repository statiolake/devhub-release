/**
 * `editor/core/` and `editor/session/` are pure (`docs/editor.md` "The
 * code"): no DOM, no Monaco, no React, no Electron, no Node. They import
 * only each other, `src/model/` and the published API's types (`@devhub/api`,
 * whose positions, ranges and edits are the core's), so every feature runs in vitest against
 * the fakes, and the engine can never reach past `TextBuffer` and
 * `WindowView` into the page.
 *
 * Two checks, as `styles/siblingRules.test.ts` reads stylesheets:
 *
 * - every import specifier: no `monaco-editor`, `react`, `electron`,
 *   `node:` or Node built-in, and relative imports only into the pure
 *   folders (test support may import `vitest`);
 * - every global: the files are type-checked with the ES library alone, no
 *   DOM, so a use of `document` or `window` (or any other browser global)
 *   is a name that does not exist. A local named `window` (a Vim window) is
 *   no global, and is fine.
 *
 * This file itself reads the disk, so it is the one file not checked.
 */

import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { isTestSupport } from "../../model/testSupport.testKit";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
const PURE = ["editor/core", "editor/session"].map((d) => join(SRC, d));
const ALLOWED_ROOTS = [...PURE, join(SRC, "model")];
/** `devhub.d.ts`, as an import names it. */
const API_TYPES = resolve(SRC, "../../../packages/extension-api/devhub");
const SELF = fileURLToPath(import.meta.url);

function sources(directory: string): string[] {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries.flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/u.test(entry.name) && path !== SELF ? [path] : [];
  });
}

const NODE_BUILTINS = new Set(builtinModules);
const FORBIDDEN = /^(?:monaco-editor|react|react-dom|electron)(?:\/|$)/u;

/** What is wrong with one import of `file`, or `undefined`. */
export function badImport(file: string, specifier: string): string | undefined {
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(file), specifier);
    if (target === API_TYPES) return undefined;
    return ALLOWED_ROOTS.some(
      (root) => target === root || target.startsWith(root + "/"),
    )
      ? undefined
      : `imports ${specifier}, outside editor/core, editor/session and model`;
  }
  if (FORBIDDEN.test(specifier)) return `imports ${specifier}`;
  if (
    specifier.startsWith("node:") ||
    NODE_BUILTINS.has(specifier.split("/")[0])
  ) {
    return `imports ${specifier} (Node)`;
  }
  if (specifier === "vitest" && isTestSupport(file)) return undefined;
  return `imports ${specifier}, a package the pure core does not use`;
}

/** Every module specifier a source imports, exports from, or loads. */
function specifiers(text: string): string[] {
  const source = ts.createSourceFile(
    "x.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      found.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument)
    ) {
      const literal = node.argument.literal;
      if (ts.isStringLiteral(literal)) found.push(literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The browser and Node globals the files use: names a program with the ES library alone cannot find. */
export function unknownGlobals(files: ReadonlyMap<string, string>): string[] {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts"],
    types: [],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
  };
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (name) => files.get(name) ?? readFile(name);
  host.fileExists = (name) => files.has(name) || fileExists(name);
  host.getSourceFile = (name, version) =>
    files.has(name)
      ? ts.createSourceFile(name, files.get(name) ?? "", version)
      : getSourceFile(name, version);
  const program = ts.createProgram([...files.keys()], options, host);
  const CANNOT_FIND_NAME = new Set([
    2304, 2580, 2582, 2583, 2584, 2591, 2592, 2867, 2868,
  ]);
  return program
    .getSemanticDiagnostics()
    .filter(
      (d) =>
        d.file !== undefined &&
        files.has(d.file.fileName) &&
        CANNOT_FIND_NAME.has(d.code),
    )
    .map((d) => {
      const file = d.file as ts.SourceFile;
      const { line } = file.getLineAndCharacterOfPosition(d.start ?? 0);
      return `${relative(SRC, file.fileName)}:${String(line + 1)}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
    });
}

describe("the editor's core and session are pure", () => {
  const files = PURE.flatMap(sources);

  it("there are files to check", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it("import nothing but each other, model and (in tests) vitest", () => {
    const offending = files.flatMap((file) =>
      specifiers(readFileSync(file, "utf8"))
        .map((s) => badImport(file, s))
        .filter((why): why is string => why !== undefined)
        .map((why) => `${relative(SRC, file)}: ${why}`),
    );
    expect(offending).toEqual([]);
  });

  it("use no DOM or Node global", () => {
    const sourcesOnly = new Map(
      files
        .filter((file) => !isTestSupport(file))
        .map((file) => [file, readFileSync(file, "utf8")]),
    );
    expect(unknownGlobals(sourcesOnly)).toEqual([]);
  }, 60_000);

  it("the checks catch what they are for", () => {
    const file = join(PURE[0], "probe.ts");
    expect(badImport(file, "monaco-editor/editor/editor.api.js")).toBeDefined();
    expect(badImport(file, "react")).toBeDefined();
    expect(badImport(file, "electron")).toBeDefined();
    expect(badImport(file, "node:fs")).toBeDefined();
    expect(badImport(file, "fs")).toBeDefined();
    expect(badImport(file, "vitest")).toBeDefined();
    expect(badImport(file, "../page/main")).toBeDefined();
    expect(badImport(file, "../../shell/neovim/keys")).toBeDefined();
    expect(badImport(file, "./types")).toBeUndefined();
    expect(badImport(file, "../session/layout")).toBeUndefined();
    expect(badImport(file, "../../model/vimKeys")).toBeUndefined();
    expect(badImport(join(PURE[0], "x.test.ts"), "vitest")).toBeUndefined();
    expect(
      unknownGlobals(
        new Map([
          [
            file,
            [
              "export const a = document.title;",
              "export const b = window.innerWidth;",
              "export const c = process.env;",
              "export function d(window: { id: number }) { return window.id; }",
              "export const e = new Intl.Segmenter();",
            ].join("\n"),
          ],
        ]),
      ).map((line) => line.replace(/^.*:\d+: /u, "")),
    ).toEqual([
      expect.stringContaining("'document'"),
      expect.stringContaining("'window'"),
      expect.stringContaining("'process'"),
    ]);
  }, 60_000);
});
