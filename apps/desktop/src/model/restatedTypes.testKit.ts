/**
 * Which object types a source writes out that an exported type of another
 * name already is: the reading behind `restatedTypes.guard.test.ts`.
 *
 * It reads the sources as they are written, with each name followed to its
 * declaration through the imports, and asks no type checker, which takes ten
 * seconds and more over the whole app. What only a checker can work out (a
 * field's type inferred, or computed by a mapped type) is compared by its words.
 */

import ts from "typescript";
import { fileNamed, type Source, treeOf } from "./sourceImports.testKit.js";

export interface Restated {
  /** `path: name` of what is declared so, or of what holds it where it is written inline. */
  readonly at: string;
  readonly line: number;
  readonly fields: string;
  /**
   * What is the same: a type that could be named there (an exported one, or
   * its own module's), or, `unnamed`, where it is written out as well.
   */
  readonly owner: {
    readonly name: string;
    readonly path: string;
    readonly unnamed?: true;
  };
}

type Declared = ts.InterfaceDeclaration | ts.TypeAliasDeclaration;
type Fields = ReadonlyMap<string, string>;

interface Module {
  readonly path: string;
  readonly tree: ts.SourceFile;
  readonly declared: ReadonlyMap<string, Declared>;
  /** What a name here is that another module declares: an import, or an export passed on. */
  readonly elsewhere: ReadonlyMap<
    string,
    readonly [path: string, name: string]
  >;
}

/** A name that is only another way to write what it is given: it makes no other type. */
const SAME_THING = new Set(["Readonly", "Partial", "Required"]);
const ONE_NAME: Readonly<Record<string, string>> = {
  ReadonlyArray: "Array",
  ReadonlyMap: "Map",
  ReadonlySet: "Set",
};

const isExported = (node: Declared): boolean =>
  node.modifiers?.some((one) => one.kind === ts.SyntaxKind.ExportKeyword) ===
  true;

function moduleOf(source: Source, has: (path: string) => boolean): Module {
  const tree = treeOf(source);
  const declared = new Map<string, Declared>();
  const elsewhere = new Map<string, readonly [string, string]>();
  for (const node of tree.statements) {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node))
      declared.set(node.name.text, node);
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node))
      continue;
    if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier))
      continue;
    const path = fileNamed(source.path, node.moduleSpecifier.text, has);
    const names = ts.isImportDeclaration(node)
      ? node.importClause?.namedBindings
      : node.exportClause;
    if (names === undefined || !("elements" in names)) continue;
    for (const { name, propertyName } of names.elements)
      elsewhere.set(name.text, [
        path ?? node.moduleSpecifier.text,
        (propertyName ?? name).text,
      ]);
  }
  return { path: source.path, tree, declared, elsewhere };
}

class Reading {
  readonly #modules: ReadonlyMap<string, Module>;
  /** The declarations being followed: one that comes back to itself is known by its name. */
  readonly #following = new Set<Declared>();

  constructor(sources: readonly Source[]) {
    const paths = new Set(sources.map(({ path }) => path));
    this.#modules = new Map(
      sources.map((source) => [
        source.path,
        moduleOf(source, (path) => paths.has(path)),
      ]),
    );
  }

  /** The declaration `name` is in `from`, with the module that has it. */
  #declaration(
    from: Module,
    name: string,
  ): readonly [Module, Declared | undefined, string] {
    let at = from;
    let called = name;
    for (;;) {
      const here = at.declared.get(called);
      if (here !== undefined) return [at, here, `${at.path}#${called}`];
      const there = at.elsewhere.get(called);
      const next = there && this.#modules.get(there[0]);
      if (there === undefined) return [at, undefined, called];
      if (next === undefined) return [at, undefined, there.join("#")];
      at = next;
      called = there[1];
    }
  }

  /** A type in one spelling: what is optional, may be missing or may not be written is as what is not. */
  #spelled(at: Module, type: ts.TypeNode | undefined): string {
    if (type === undefined) return "?";
    if (ts.isParenthesizedTypeNode(type)) return this.#spelled(at, type.type);
    if (ts.isTypeOperatorNode(type))
      return type.operator === ts.SyntaxKind.ReadonlyKeyword
        ? this.#spelled(at, type.type)
        : `${ts.tokenToString(type.operator)!} ${this.#spelled(at, type.type)}`;
    if (ts.isArrayTypeNode(type))
      return `Array<${this.#spelled(at, type.elementType)}>`;
    if (ts.isUnionTypeNode(type)) {
      const of = type.types
        .map((one) => this.#spelled(at, one))
        .filter((one) => one !== "undefined" && one !== "null");
      return [...new Set(of)].sort().join("|");
    }
    if (ts.isIntersectionTypeNode(type))
      return type.types
        .map((one) => this.#spelled(at, one))
        .sort()
        .join("&");
    if (ts.isTypeLiteralNode(type)) {
      const fields = this.#fields(at, type);
      return fields === undefined ? this.#words(at, type) : shape(fields);
    }
    if (ts.isFunctionTypeNode(type)) return this.#call(at, type);
    if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
      const { text } = type.typeName;
      const given = type.typeArguments ?? [];
      if (SAME_THING.has(text) && given[0] !== undefined)
        return this.#spelled(at, given[0]);
      const [module, declared, name] = this.#declaration(at, text);
      if (
        declared !== undefined &&
        ts.isTypeAliasDeclaration(declared) &&
        declared.typeParameters === undefined &&
        ts.isTypeReferenceNode(declared.type) &&
        declared.type.typeArguments === undefined
      )
        return this.#spelled(module, declared.type);
      return `${ONE_NAME[name] ?? name}${
        given.length === 0
          ? ""
          : `<${given.map((one) => this.#spelled(at, one)).join()}>`
      }`;
    }
    return this.#words(at, type);
  }

  #words = (at: Module, node: ts.Node): string =>
    node.getText(at.tree).replace(/\s+/gu, " ");

  #call(at: Module, call: ts.SignatureDeclarationBase): string {
    return `(${call.parameters.map((one) => this.#spelled(at, one.type)).join()})=>${this.#spelled(at, call.type)}`;
  }

  #fields(
    at: Module,
    node: ts.TypeLiteralNode | ts.InterfaceDeclaration,
  ): Fields | undefined {
    const fields = new Map<string, string>();
    if (ts.isInterfaceDeclaration(node))
      for (const { types } of node.heritageClauses ?? [])
        for (const { expression, typeArguments } of types) {
          const of =
            ts.isIdentifier(expression) &&
            this.#given(at, expression.text, typeArguments);
          if (!of) return undefined;
          for (const [name, type] of of) fields.set(name, type);
        }
    for (const member of node.members) {
      if (member.name === undefined || ts.isComputedPropertyName(member.name))
        return undefined;
      const name = member.name.getText(at.tree);
      if (ts.isPropertySignature(member))
        fields.set(name, this.#spelled(at, member.type));
      else if (ts.isMethodSignature(member))
        fields.set(name, this.#call(at, member));
      else return undefined;
    }
    return fields;
  }

  /** The fields of `name<…args>` as `at` names it; undefined: it is no plain object. */
  #given(
    at: Module,
    name: string,
    args: readonly ts.TypeNode[] | undefined,
  ): Fields | undefined {
    if (args === undefined) {
      const [module, declared] = this.#declaration(at, name);
      return declared && this.fieldsOf(module, declared);
    }
    const [of, keys] = args;
    const fields = of && this.inType(at, of);
    if (fields === undefined || SAME_THING.has(name)) return fields;
    if ((name !== "Pick" && name !== "Omit") || keys === undefined)
      return undefined;
    const named = (ts.isUnionTypeNode(keys) ? keys.types : [keys]).map((key) =>
      ts.isLiteralTypeNode(key) && ts.isStringLiteral(key.literal)
        ? key.literal.text
        : undefined,
    );
    return named.includes(undefined)
      ? undefined
      : new Map(
          [...fields].filter(
            ([field]) => named.includes(field) === (name === "Pick"),
          ),
        );
  }

  fieldsOf(at: Module, node: Declared): Fields | undefined {
    if (node.typeParameters !== undefined || this.#following.has(node))
      return undefined;
    this.#following.add(node);
    try {
      return ts.isInterfaceDeclaration(node)
        ? this.#fields(at, node)
        : this.inType(at, node.type);
    } finally {
      this.#following.delete(node);
    }
  }

  inType(at: Module, type: ts.TypeNode): Fields | undefined {
    if (ts.isTypeLiteralNode(type)) return this.#fields(at, type);
    if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName))
      return this.#given(at, type.typeName.text, type.typeArguments);
    if (!ts.isIntersectionTypeNode(type)) return undefined;
    const all = type.types.map((one) => this.inType(at, one));
    return all.some((one) => one === undefined)
      ? undefined
      : new Map(all.flatMap((one) => [...one!]));
  }

  /** The declarations the type at `node` is made from: what it extends, picks from or adds to. */
  basesOf(
    at: Module,
    node: ts.Node,
    bases = new Set<Declared>(),
  ): Set<Declared> {
    const from = (name: ts.Node, args?: readonly ts.TypeNode[]): void => {
      if (!ts.isIdentifier(name)) return;
      const [module, declared] = this.#declaration(at, name.text);
      if (declared !== undefined && !bases.has(declared)) {
        bases.add(declared);
        this.basesOf(module, declared, bases);
      }
      if (args?.[0] !== undefined) this.basesOf(at, args[0], bases);
    };
    if (ts.isInterfaceDeclaration(node))
      for (const { types } of node.heritageClauses ?? [])
        for (const one of types) from(one.expression, one.typeArguments);
    else if (ts.isTypeAliasDeclaration(node))
      this.basesOf(at, node.type, bases);
    else if (ts.isTypeReferenceNode(node))
      from(node.typeName, node.typeArguments);
    else if (ts.isIntersectionTypeNode(node))
      for (const one of node.types) this.basesOf(at, one, bases);
    return bases;
  }

  get modules(): Iterable<Module> {
    return this.#modules.values();
  }
}

const shape = (fields: Fields): string =>
  `{${[...fields]
    .map(([name, type]) => `${name}:${type}`)
    .sort()
    .join(";")}}`;

const PLAIN = /^(?:string|number|boolean)$/u;
const LITERAL = /^(?:".*"|\d+|true|false)$/su;

/**
 * Whether fields alike are the same thing alike. A kind and one thing is how
 * every union of kinds names its own (`{ kind: "task", id }`: a link's, a
 * route's, a subject's), and two plain fields fit anything (`{ start, end }`:
 * lines, characters, seconds).
 */
function tells(fields: Fields): boolean {
  const types = [...fields.values()].filter((type) => !LITERAL.test(type));
  return (
    types.length > 1 &&
    !(types.length === 2 && types.every((one) => PLAIN.test(one)))
  );
}

type Inline = ts.TypeLiteralNode | ts.IntersectionTypeNode;

/** Whether `node` is an object type written where it is used, and not the whole of a declared one. */
const isInline = (node: ts.Node): node is Inline =>
  (ts.isTypeLiteralNode(node) ||
    (ts.isIntersectionTypeNode(node) &&
      node.types.some((one) => ts.isTypeLiteralNode(one)))) &&
  !ts.isTypeAliasDeclaration(node.parent);

/** Whether `node` is the props of one component, taken apart where they are written. */
const isProps = (node: ts.Node): boolean =>
  ts.isParameter(node.parent) && ts.isObjectBindingPattern(node.parent.name);

/** What `node` is written in, by the nearest name around it. */
function holderOf(node: ts.Node, tree: ts.SourceFile): string {
  const names: string[] = [];
  for (let up = node.parent; !ts.isSourceFile(up); up = up.parent) {
    const name = "name" in up ? (up.name as ts.Node | undefined) : undefined;
    if (
      name !== undefined &&
      (ts.isIdentifier(name) ||
        ts.isPrivateIdentifier(name) ||
        ts.isStringLiteral(name))
    )
      names.unshift(name.getText(tree).replaceAll('"', ""));
  }
  return names.join(".");
}

export function restatedTypes(sources: readonly Source[]): Restated[] {
  const reading = new Reading(sources);
  interface Written {
    readonly module: Module;
    readonly node: Declared | Inline;
  }
  const written: (Written & {
    readonly key: string;
    readonly fields: string;
  })[] = [];
  const owners = new Map<string, (Written & { readonly node: Declared })[]>();
  for (const module of reading.modules) {
    const seen = (node: ts.Node): void => {
      ts.forEachChild(node, seen);
      const declared =
        ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);
      if (!declared && !isInline(node)) return;
      const fields = declared
        ? reading.fieldsOf(module, node)
        : reading.inType(module, node);
      if (fields === undefined || !tells(fields)) return;
      const key = shape(fields);
      if (declared)
        owners.set(key, [...(owners.get(key) ?? []), { module, node }]);
      // A type that only names another, or a part of one, writes nothing out.
      if (
        !declared ||
        ts.isInterfaceDeclaration(node) ||
        !ts.isTypeReferenceNode(node.type)
      )
        written.push({
          module,
          node,
          key,
          fields: `{ ${[...fields.keys()].join(", ")} }`,
        });
    };
    seen(module.tree);
  }
  const wrote = new Set<ts.Node>(written.map(({ node }) => node));
  const said = new Set<ts.Node>();
  /** Where each object type no declared one is was first written inline. */
  const inline = new Map<string, Restated["owner"]>();
  return written.flatMap(({ module, node, key, fields }) => {
    const bases = reading.basesOf(module, node);
    const { tree, path } = module;
    const name = "name" in node ? node.name.text : undefined;
    said.add(node);
    const owner = (owners.get(key) ?? []).find(
      (one) =>
        one.node !== node &&
        (isExported(one.node) || one.module === module) &&
        // Of two that could each name the other, the second read is said, of the first.
        (name === undefined ||
          !wrote.has(one.node) ||
          said.has(one.node) ||
          !(isExported(node as Declared) || one.module === module)) &&
        !bases.has(one.node) &&
        !reading.basesOf(one.module, one.node).has(node as ts.Node as Declared),
    );
    const at = name ?? holderOf(node, tree);
    const twin = name === undefined && !isProps(node);
    const first = twin ? inline.get(key) : undefined;
    if (owner === undefined && first === undefined) {
      if (twin) inline.set(key, { name: at, path, unnamed: true });
      return [];
    }
    const start = node.getStart(tree);
    return [
      {
        at: `${path}: ${at}`,
        line: tree.getLineAndCharacterOfPosition(start).line + 1,
        fields,
        owner:
          owner === undefined
            ? first!
            : { name: owner.node.name.text, path: owner.module.path },
      },
    ];
  });
}
