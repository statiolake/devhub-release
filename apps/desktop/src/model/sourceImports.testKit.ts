/**
 * Which of the app's sources import which, for a test that holds a rule over
 * the imports of what ships.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isTestSupport } from "./testSupport.testKit.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Every TypeScript file under `src`, by its path from there. */
export function sourceFiles(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((path) => path.split(sep).join("/"))
    .filter((path) => /\.[cm]?tsx?$/u.test(path));
}

/** A source and its words, `path` from `src`. */
export interface Source {
  readonly path: string;
  readonly text: string;
}

/** Every source that ships, read. */
export function shippedSources(): readonly Source[] {
  return sourceFiles()
    .filter((path) => !isTestSupport(path))
    .map((path) => ({ path, text: readFileSync(join(SRC, path), "utf8") }));
}

/** The code without its comments, which may name anything they like. */
export function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** The source parsed. Dear: a guard parses only the files its words may be in. */
export function treeOf({ path, text }: Source): ts.SourceFile {
  return ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/** Every module specifier a source imports, exports from, or loads. */
export function specifiersOf(source: Source): string[] {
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
  visit(treeOf(source));
  return found;
}

/** What `text` has loaded before itself, as it names it: not a type, nor what it imports as it runs. */
function namedStatically(text: string): string[] {
  return [
    ...text.matchAll(
      /^(?:import|export)\s(?!type\b)([^;"'=]*?\bfrom\s+)?["']([^"']+)["']/gmu,
    ),
  ]
    .filter(
      ([, names]) =>
        names === undefined ||
        !/^\{(?:\s*type\s[^,}]*,?)+\s*\}\s*from\s+$/u.test(names),
    )
    .map(([, , specifier]) => specifier!);
}

/** The file of `src` that `specifier` names in the source at `path`; `has`: whether there is one. */
export function fileNamed(
  path: string,
  specifier: string,
  has: (path: string) => boolean,
): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const named = posix
    .join(posix.dirname(path), specifier.replace(/\?.*$/u, ""))
    .replace(/\.[jt]sx?$/u, "");
  return ["", "/index"]
    .flatMap((end) => [`${named}${end}.ts`, `${named}${end}.tsx`])
    .find(has);
}

/** The files of `src` that load before `source` does, by how it names them. */
export function staticImports(
  { path, text }: Source,
  has: (path: string) => boolean,
): ReadonlyMap<string, string> {
  return new Map(
    namedStatically(text).flatMap((specifier) => {
      const file = fileNamed(path, specifier, has);
      return file === undefined ? [] : [[specifier, file] as const];
    }),
  );
}

/** What the source at `path` imports by a relative path, each as its path from `src`. */
export function relativeImports(path: string): string[] {
  const text = readFileSync(join(SRC, path), "utf8");
  return [...text.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.[^"'?]*)/gu)].map(
    ([, specifier]) => posix.join(posix.dirname(path), specifier!),
  );
}

/**
 * What the source at `path` names that is there where it runs: what it
 * imports but for a type, and the module it starts a worker of.
 */
function loads(path: string): string[] {
  const text = readFileSync(join(SRC, path), "utf8");
  return [
    ...namedStatically(text),
    ...[
      /\bimport\s*\(\s*["']([^"']+)["']/gu,
      /\bnew URL\(\s*["'](\.[^"']+\.tsx?)["']/gu,
    ].flatMap((pattern) =>
      [...text.matchAll(pattern)].map(([, specifier]) => specifier!),
    ),
  ];
}

/**
 * Every module that loads with `entry` (a path from `src`), each with the way
 * to it, and what they name that is no file of `src`, a package or a part of
 * Node, with the way to that.
 */
export function loadedWith(entry: string): {
  readonly modules: ReadonlyMap<string, readonly string[]>;
  readonly others: ReadonlyMap<string, readonly string[]>;
} {
  const files = new Set(sourceFiles());
  const modules = new Map<string, readonly string[]>([[entry, [entry]]]);
  const others = new Map<string, readonly string[]>();
  // A map gives what is added while it is walked too.
  for (const [path, way] of modules) {
    for (const specifier of loads(path)) {
      const module = fileNamed(path, specifier, (each) => files.has(each));
      const [into, name] =
        module === undefined ? [others, specifier] : [modules, module];
      if (!into.has(name)) into.set(name, [...way, name]);
    }
  }
  return { modules, others };
}
