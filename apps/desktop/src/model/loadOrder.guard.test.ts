/**
 * No file reads, while it is loaded, a value of a file that imports it back.
 *
 * Two files that import each other are loaded one before the other, and which
 * comes first is decided by who else imports them: by the bundle's entry, not
 * by either of the two. A constant worked out of the other's constant is then
 * made before that one is there. Nothing says so: the types are right, and in
 * the bundle, where a top-level `const` is a `var`, `3 * undefined` is `NaN`
 * and goes on as one. A function is there from the start, so calling one of
 * the other file is fine, unless what it reads is not.
 *
 * The way out is always the same: the value goes to a file that imports
 * nothing of the circle, and both read it there.
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  type Source,
  shippedSources,
  staticImports,
  treeOf,
} from "./sourceImports.testKit.js";

/** A name another file gives: where it is imported from, and as what (`*`: all of it). */
interface Imported {
  readonly from: string;
  readonly name: string;
}

interface Read extends Imported {
  /** The file that reads it while it is loaded. */
  readonly by: string;
  readonly line: number;
}

/** What a file declares and imports, as far as its load is concerned. */
interface Module {
  readonly tree: ts.SourceFile;
  readonly imports: ReadonlyMap<string, Imported>;
  readonly functions: ReadonlyMap<string, ts.FunctionLikeDeclaration>;
  /** What it gives on from another file, by the name it gives it; `*`: whole files. */
  readonly passedOn: ReadonlyMap<string, Imported>;
  readonly allOf: readonly string[];
}

/** The files of each circle, by a file of it: those that reach it and are reached from it. */
function circles(
  imports: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const circleOf = new Map<string, ReadonlySet<string>>();
  // Tarjan's: a file's circle is closed once nothing it reaches leads above it.
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const open: string[] = [];
  const visit = (file: string): void => {
    index.set(file, index.size);
    low.set(file, index.get(file)!);
    open.push(file);
    for (const next of imports.get(file) ?? []) {
      if (!index.has(next)) visit(next);
      if (!circleOf.has(next))
        low.set(file, Math.min(low.get(file)!, low.get(next)!));
    }
    if (low.get(file) !== index.get(file)) return;
    const circle = new Set(open.splice(open.indexOf(file)));
    for (const one of circle) circleOf.set(one, circle);
  };
  for (const file of imports.keys()) if (!index.has(file)) visit(file);
  return circleOf;
}

function moduleOf(
  source: Source,
  resolve: (specifier: string) => string | undefined,
): Module {
  const tree = treeOf(source);
  const imports = new Map<string, Imported>();
  const functions = new Map<string, ts.FunctionLikeDeclaration>();
  const passedOn = new Map<string, Imported>();
  const allOf: string[] = [];
  for (const one of tree.statements) {
    if (ts.isFunctionDeclaration(one) && one.name !== undefined)
      functions.set(one.name.text, one);
    if (ts.isVariableStatement(one))
      for (const { name, initializer } of one.declarationList.declarations)
        if (
          ts.isIdentifier(name) &&
          initializer !== undefined &&
          (ts.isArrowFunction(initializer) ||
            ts.isFunctionExpression(initializer))
        )
          functions.set(name.text, initializer);
    const specifier =
      ts.isImportDeclaration(one) || ts.isExportDeclaration(one)
        ? one.moduleSpecifier
        : undefined;
    if (specifier === undefined || !ts.isStringLiteral(specifier)) continue;
    const from = resolve(specifier.text);
    if (from === undefined) continue;
    if (ts.isExportDeclaration(one)) {
      if (one.isTypeOnly) continue;
      if (one.exportClause === undefined) allOf.push(from);
      else if (ts.isNamedExports(one.exportClause))
        for (const { name, propertyName } of one.exportClause.elements)
          passedOn.set(name.text, { from, name: (propertyName ?? name).text });
      continue;
    }
    const clause = (one as ts.ImportDeclaration).importClause;
    if (clause === undefined || clause.isTypeOnly) continue;
    if (clause.name !== undefined)
      imports.set(clause.name.text, { from, name: "default" });
    const bound = clause.namedBindings;
    if (bound === undefined) continue;
    if (ts.isNamespaceImport(bound))
      imports.set(bound.name.text, { from, name: "*" });
    else
      for (const { name, propertyName, isTypeOnly } of bound.elements)
        if (!isTypeOnly)
          imports.set(name.text, { from, name: (propertyName ?? name).text });
  }
  return { tree, imports, functions, passedOn, allOf };
}

/** The methods of a list that call what they are handed at once. */
const AT_ONCE = new Set(
  "map flatMap filter forEach reduce some every find findIndex sort from".split(
    " ",
  ),
);

/** Whether the function `node` runs where it stands: called itself, or handed to a list's method. */
function runsHere(node: ts.Node): boolean {
  let at = node;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  const call = at.parent;
  if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) return false;
  if (call.expression === at) return true;
  return (
    ts.isPropertyAccessExpression(call.expression) &&
    AT_ONCE.has(call.expression.name.text)
  );
}

/** Whether `name` is said as a value: not a property's name, a key or a declaration's. */
function isValue(name: ts.Identifier): boolean {
  const { parent } = name;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === name;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === name;
  return !(
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isClassLike(parent) ||
      ts.isFunctionLike(parent)) &&
    parent.name === name
  );
}

/** Every value of `sources` that is read, while a file is loaded, from a file that imports it back. */
function readsAcrossACircle(sources: readonly Source[]): readonly Read[] {
  const byPath = new Map(sources.map((one) => [one.path, one]));
  const imports = new Map(
    sources.map((one) => [
      one.path,
      staticImports(one, (path) => byPath.has(path)),
    ]),
  );
  const circleOf = circles(
    new Map([...imports].map(([p, m]) => [p, [...m.values()]])),
  );
  const modules = new Map<string, Module>();
  const module = (path: string): Module => {
    const known = modules.get(path);
    if (known !== undefined) return known;
    const made = moduleOf(byPath.get(path)!, (specifier) =>
      imports.get(path)!.get(specifier),
    );
    modules.set(path, made);
    return made;
  };
  /** The file that makes `name`, past those that only give it on. */
  const maker = ({ from, name }: Imported): Imported => {
    const seen = new Set<string>();
    const look = (at: Imported): Imported | undefined => {
      const key = `${at.from} ${at.name}`;
      if (seen.has(key)) return undefined;
      seen.add(key);
      const { passedOn, allOf, imports: own, tree } = module(at.from);
      const on = passedOn.get(at.name) ?? own.get(at.name);
      if (on !== undefined) return look(on);
      if (declares(tree, at.name)) return at;
      for (const whole of allOf) {
        const found = look({ from: whole, name: at.name });
        if (found !== undefined) return found;
      }
      return undefined;
    };
    return look({ from, name }) ?? { from, name };
  };

  const found: Read[] = [];
  for (const [path, circle] of circleOf) {
    if (circle.size < 2) continue;
    const said = new Set<string>();
    const ran = new Set<ts.Node>();
    /** What running `node`, of the file `home`, reads: told as `path`'s, at `line`. */
    const run = (node: ts.Node, home: string, line?: number): void => {
      const { tree, imports: names, functions } = module(home);
      const read = (wanted: Imported, at: ts.Node, called: boolean): void => {
        if (!circle.has(wanted.from)) return;
        const made = maker(wanted);
        if (!circle.has(made.from)) return;
        const where =
          line ?? tree.getLineAndCharacterOfPosition(at.getStart()).line + 1;
        const body = module(made.from).functions.get(made.name);
        if (called && body !== undefined && !ran.has(body)) {
          ran.add(body);
          run(body, made.from, where);
        }
        if (
          made.from === path ||
          (body !== undefined && ts.isFunctionDeclaration(body))
        )
          return;
        const key = `${made.from} ${made.name}`;
        if (said.has(key)) return;
        said.add(key);
        found.push({ ...made, by: path, line: where });
      };
      const walk = (at: ts.Node): void => {
        if (
          (ts.isTypeNode(at) && !ts.isExpressionWithTypeArguments(at)) ||
          ts.isInterfaceDeclaration(at) ||
          ts.isTypeAliasDeclaration(at) ||
          ts.isImportDeclaration(at) ||
          ts.isExportDeclaration(at)
        )
          return;
        if (at !== node && ts.isFunctionLike(at) && !runsHere(at)) return;
        if (
          ts.isPropertyDeclaration(at) &&
          at.modifiers?.some(
            (one) => one.kind === ts.SyntaxKind.StaticKeyword,
          ) !== true
        )
          return;
        if (
          ts.isHeritageClause(at) &&
          at.token !== ts.SyntaxKind.ExtendsKeyword
        )
          return;
        if (ts.isIdentifier(at) && isValue(at)) {
          const called =
            (ts.isCallExpression(at.parent) || ts.isNewExpression(at.parent)) &&
            at.parent.expression === at;
          const known = names.get(at.text);
          if (known?.name === "*") {
            if (ts.isPropertyAccessExpression(at.parent))
              read(
                { from: known.from, name: at.parent.name.text },
                at,
                ts.isCallExpression(at.parent.parent) &&
                  at.parent.parent.expression === at.parent,
              );
          } else if (known !== undefined) read(known, at, called);
          else if (home !== path && declares(tree, at.text))
            read({ from: home, name: at.text }, at, called);
          else if (called) {
            const body = functions.get(at.text);
            if (body !== undefined && !ran.has(body)) {
              ran.add(body);
              run(body, home, line);
            }
          }
        }
        ts.forEachChild(at, walk);
      };
      walk(node);
    };
    run(module(path).tree, path);
  }
  return found;
}

/** The names `tree` declares at its top level. */
const declared = new WeakMap<ts.SourceFile, ReadonlySet<string>>();
function declares(tree: ts.SourceFile, name: string): boolean {
  let names = declared.get(tree);
  if (names === undefined) {
    names = new Set(
      tree.statements.flatMap((one) =>
        ts.isVariableStatement(one)
          ? one.declarationList.declarations.flatMap((each) =>
              ts.isIdentifier(each.name) ? [each.name.text] : [],
            )
          : (ts.isFunctionDeclaration(one) ||
                ts.isClassDeclaration(one) ||
                ts.isEnumDeclaration(one)) &&
              one.name !== undefined
            ? [one.name.text]
            : [],
      ),
    );
    declared.set(tree, names);
  }
  return names.has(name);
}

/** What is said of one: the two files, and the way out. */
function said({ by, line, from, name }: Read): string {
  return `${by}:${String(line)} reads ${name} of ${from} while it is loaded, and ${from} imports ${by} back (itself or through others): loaded first, ${by} finds it undefined. Move ${name} to a file that imports nothing of the circle, and read it there from both.`;
}

describe("what a file reads while it is loaded", () => {
  it("is never of a file that imports it back", () => {
    const sources = shippedSources();
    expect(sources.length).toBeGreaterThan(500);
    expect(readsAcrossACircle(sources).map(said)).toEqual([]);
  });

  const service = {
    path: "a/service.ts",
    text: `import { Tasks } from "./tasks.js";
export const SWEEP_MS = 30_000;
export function start() { return new Tasks(); }`,
  };
  const reads = (...sources: readonly Source[]) =>
    readsAcrossACircle(sources).map(
      ({ by, line, from, name }) => `${by}:${String(line)} ${name} of ${from}`,
    );

  it("is found where a constant is worked out of one of the file that imports it", () => {
    const tasks = {
      path: "a/tasks.ts",
      text: `import { type Ports, SWEEP_MS } from "./service.js";
export const GAP_MAX_MS = 3 * SWEEP_MS;
export class Tasks {}`,
    };
    expect(reads(service, tasks)).toEqual([
      "a/tasks.ts:2 SWEEP_MS of a/service.ts",
    ]);
    expect(readsAcrossACircle([service, tasks]).map(said)[0]).toContain(
      "Move SWEEP_MS to a file that imports nothing of the circle",
    );
  });

  it("is found through a file between, a function called on the way, a base class and a list's method", () => {
    expect(
      reads(
        service,
        {
          path: "a/index.ts",
          text: `export * from "./service.js";`,
        },
        {
          path: "a/tasks.ts",
          text: `import { SWEEP_MS } from "./index.js";
const times = (n: number) => n * SWEEP_MS;
export const GAP_MAX_MS = times(3);
export class Tasks {}`,
        },
      ),
    ).toEqual(["a/tasks.ts:2 SWEEP_MS of a/service.ts"]);
    expect(
      reads(
        {
          path: "a/base.ts",
          text: `import "./part.js";
const KINDS = ["a"];
export class Base {}
export function kinds() { return KINDS; }`,
        },
        {
          path: "a/part.ts",
          text: `import { Base, kinds } from "./base.js";
class Part extends Base {}
export const ALL = kinds();
export const EACH = [1].map(() => Base);`,
        },
      ),
    ).toEqual([
      "a/part.ts:2 Base of a/base.ts",
      "a/part.ts:3 KINDS of a/base.ts",
    ]);
  });

  it("is let be where it is read later, is a function, or the other imports only its types", () => {
    expect(
      reads(service, {
        path: "a/tasks.ts",
        text: `import { SWEEP_MS, start } from "./service.js";
export const later = () => SWEEP_MS;
export const begin = start;
export class Tasks { readonly every = SWEEP_MS; }`,
      }),
    ).toEqual([]);
    expect(
      reads(
        {
          path: "a/service.ts",
          text: `import type { Tasks } from "./tasks.js";
import { type GAP_MAX_MS, type Tasks as Other } from "./tasks.js";
export const SWEEP_MS = 30_000;`,
        },
        {
          path: "a/tasks.ts",
          text: `import { SWEEP_MS } from "./service.js";
export const GAP_MAX_MS = 3 * SWEEP_MS;`,
        },
      ),
    ).toEqual([]);
  });
});
