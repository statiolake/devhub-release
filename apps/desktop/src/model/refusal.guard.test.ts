/**
 * Words written for the person travel in a `Refusal` or a `NamedFailure`
 * (`docs/window-and-pages.md`, "Whose words a failure is"): any other error's
 * message is taken for the program's own and is not drawn, so a sentence in
 * Japanese put in one would be lost on its way to who it was written for.
 *
 * Read from the source alone, so a sentence that comes from a call or a
 * variable (`new Error(why)`) is not seen here: whoever answers a sentence
 * throws it as a `Refusal`.
 *
 * Another's words in one (a program's stderr, an exception of a page's
 * script) come through `programSaid`: read from the source alone too, a file
 * at a time (`quotedRaw`).
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  type Source,
  shippedSources,
  treeOf,
} from "./sourceImports.testKit.js";

const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/u;
/** The errors whose words are for a reader, which extend `Error` themselves. */
const WORDED = new Set(["Refusal", "NamedFailure"]);

function eachIn(node: ts.Node, seen: (node: ts.Node) => void): void {
  seen(node);
  ts.forEachChild(node, (child) => {
    eachIn(child, seen);
  });
}

/** Whether `node` holds a sentence in Japanese; an error made inside it answers for its own. */
function saysJapanese(node: ts.Node): boolean {
  if (ts.isNewExpression(node)) return false;
  if (
    ts.isStringLiteralLike(node) ||
    node.kind === ts.SyntaxKind.TemplateHead ||
    node.kind === ts.SyntaxKind.TemplateMiddle ||
    node.kind === ts.SyntaxKind.TemplateTail
  )
    return JAPANESE.test((node as ts.LiteralLikeNode).text);
  return ts.forEachChild(node, saysJapanese) === true;
}

/**
 * Whether Japanese stands anywhere from `at` to the end of what starts on its
 * line: the first line after it that is not further in, as prettier lays it
 * out. Lines of a template literal are laid out by nobody, so one still open
 * there is taken for Japanese.
 */
function japaneseFrom(text: string, at: number): boolean {
  const start = text.lastIndexOf("\n", at) + 1;
  const indent = /^\s*/u.exec(text.slice(start, at))![0];
  const after = text.slice(at);
  const end = after
    .slice(after.indexOf("\n") + 1)
    .search(new RegExp(`^(?!${indent}\\s)[^\\n]*\\S`, "mu"));
  const said =
    end < 0
      ? after
      : after.slice(0, after.indexOf("\n", after.indexOf("\n") + 1 + end) + 1);
  return JAPANESE.test(said) || said.split("`").length % 2 === 0;
}

/** `roots` and every class of `sources` that extends one of them, but `not` and what extends those. */
function classesFrom(
  sources: readonly Source[],
  roots: readonly string[],
  not: ReadonlySet<string> = new Set(),
): ReadonlySet<string> {
  const extending = new Map<string, string>();
  for (const { text } of sources)
    for (const [, name, base] of text.matchAll(
      /\bclass\s+(\w+)(?:<[^{]*?>)?\s+extends\s+([\w.]+)/gu,
    ))
      extending.set(name!, base!);
  const found = new Set(roots);
  for (let before = -1; before !== found.size; ) {
    before = found.size;
    for (const [name, base] of extending)
      if (found.has(base) && !not.has(name)) found.add(name);
  }
  return found;
}

/**
 * Every plain error of `sources` made with a sentence in Japanese, by where
 * it is. Only a file whose words may hold one is parsed: parsing all of them
 * takes longer than a test has.
 */
function plainErrorsInJapanese(sources: readonly Source[]): string[] {
  const plain = classesFrom(
    sources,
    ["Error", "TypeError", "RangeError", "AggregateError"],
    WORDED,
  );
  const makes = new RegExp(
    `\\bnew\\s+(?:${[...plain].join("|")})\\b|\\bsuper\\s*\\(`,
    "gu",
  );
  const found: string[] = [];
  for (const source of sources) {
    const { path, text } = source;
    if (
      ![...text.matchAll(makes)].some(({ index }) => japaneseFrom(text, index))
    )
      continue;
    const tree = treeOf(source);
    eachIn(tree, (node) => {
      const made =
        ts.isNewExpression(node) && plain.has(node.expression.getText())
          ? node.arguments
          : ts.isCallExpression(node) &&
              node.expression.kind === ts.SyntaxKind.SuperKeyword &&
              plain.has(enclosingClass(node)?.name?.text ?? "")
            ? node.arguments
            : undefined;
      if (made?.some(saysJapanese) === true) {
        const { line } = tree.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${path}:${String(line + 1)}`);
      }
    });
  }
  return found;
}

function enclosingClass(node: ts.Node): ts.ClassLikeDeclaration | undefined {
  let at: ts.Node | undefined = node;
  while (at !== undefined && !ts.isClassLike(at)) at = at.parent;
  return at;
}

/** What holds another's words as they came: a program's stderr, an exception of a page's script. */
const RAW = new Set(["stderr", "stderrTail", "exceptionDetails", "errorText"]);
/** What gives such words back as they are, or a part of them. */
const PASSES = new Set(["saidWhy", "withoutLinks", "String", "stringify"]);
/** What words a failure, beside the classes themselves. */
const WORDS = new Set([
  "portFailure",
  "withReason",
  "withDetail",
  "withSummary",
  "namedFailureAt",
  "bothRead",
  "reasonIn",
  "operationFailed",
]);
/** Where a reason is kept before it is thrown. */
const REASONS = new Set(["reason", "shown", "message", "technical", "detail"]);

/**
 * Every failure of DevHub's own in `sources` that quotes another's words as
 * they came, by where it is. Followed inside a file: through its variables
 * and what its functions return, not from one file to another.
 */
function quotedRaw(sources: readonly Source[]): string[] {
  const own = classesFrom(sources, [...WORDED]);
  const names = new RegExp(`\\b(?:${[...RAW].join("|")})\\b`, "u");
  const found: string[] = [];
  for (const source of sources) {
    if (!names.test(source.text)) continue;
    const tree = treeOf(source);
    /** Declarations found to hold raw words, and functions to return them. */
    const held = new Set<ts.Node>();
    const returning = new Set<string>();

    const declared = (name: ts.Identifier): ts.Node | undefined => {
      for (let at: ts.Node = name; ; at = at.parent) {
        const here = scopes.get(at)?.get(name.text);
        if (here !== undefined) return here;
        if (at.parent === undefined) return undefined;
      }
    };
    const raw = (node: ts.Node | undefined): boolean => {
      if (node === undefined) return false;
      if (ts.isIdentifier(node)) {
        const by = declared(node);
        return by === undefined ? RAW.has(node.text) : held.has(by);
      }
      if (ts.isPropertyAccessExpression(node))
        return RAW.has(node.name.text) || raw(node.expression);
      if (ts.isCallExpression(node)) {
        const called = node.expression;
        const name = ts.isPropertyAccessExpression(called)
          ? called.name.text
          : called.getText();
        if (PASSES.has(name)) return node.arguments.some(raw);
        // `lines.map((line) => programSaid(line))`: cut one by one.
        const [each] = node.arguments;
        if (
          name === "map" &&
          each !== undefined &&
          ts.isArrowFunction(each) &&
          /^program(?:Said|Why)\(/u.test(each.body.getText())
        )
          return false;
        // A method of the words themselves: `.trim()`, `.split("\n")`.
        if (ts.isPropertyAccessExpression(called) && raw(called.expression))
          return !/^(?:test|includes|startsWith|endsWith|indexOf|some)$/u.test(
            name,
          );
        return returning.has(name);
      }
      if (ts.isConditionalExpression(node))
        return raw(node.whenTrue) || raw(node.whenFalse);
      if (ts.isBinaryExpression(node))
        return (
          [
            ts.SyntaxKind.PlusToken,
            ts.SyntaxKind.BarBarToken,
            ts.SyntaxKind.QuestionQuestionToken,
          ].includes(node.operatorToken.kind) &&
          (raw(node.left) || raw(node.right))
        );
      if (ts.isTemplateExpression(node))
        return node.templateSpans.some(({ expression }) => raw(expression));
      if (ts.isObjectLiteralExpression(node))
        return node.properties.some(
          (one) => ts.isPropertyAssignment(one) && worded(one),
        );
      if (ts.isArrayLiteralExpression(node)) return node.elements.some(raw);
      if (
        ts.isParenthesizedExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isAsExpression(node) ||
        ts.isAwaitExpression(node) ||
        ts.isSpreadElement(node) ||
        ts.isElementAccessExpression(node)
      )
        return raw(node.expression);
      return false;
    };
    /** A field that is words; another keeps what was said, as data. */
    const worded = (one: ts.PropertyAssignment): boolean =>
      !RAW.has(one.name.getText()) && raw(one.initializer);

    const scopes = new Map<ts.Node, Map<string, ts.Node>>();
    const declarations: (
      | ts.VariableDeclaration
      | ts.ParameterDeclaration
      | ts.BindingElement
    )[] = [];
    eachIn(tree, (node) => {
      if (
        !(
          ts.isVariableDeclaration(node) ||
          ts.isParameter(node) ||
          ts.isBindingElement(node)
        ) ||
        !ts.isIdentifier(node.name)
      )
        return;
      declarations.push(node);
      let scope: ts.Node = node.parent;
      while (
        !ts.isBlock(scope) &&
        !ts.isFunctionLike(scope) &&
        !ts.isSourceFile(scope) &&
        !ts.isCaseClause(scope)
      )
        scope = scope.parent;
      const names = scopes.get(scope) ?? new Map<string, ts.Node>();
      names.set(node.name.text, node);
      scopes.set(scope, names);
    });
    for (let before = -1; before !== held.size + returning.size; ) {
      before = held.size + returning.size;
      for (const one of declarations) {
        const taken =
          ts.isBindingElement(one) && one.propertyName !== undefined
            ? one.propertyName.getText()
            : one.name.getText();
        const given = ts.isVariableDeclaration(one) ? one.initializer : null;
        if (given ? raw(given) : RAW.has(taken)) held.add(one);
      }
      eachIn(tree, (node) => {
        if (!ts.isReturnStatement(node) || !raw(node.expression)) return;
        let of: ts.Node = node;
        while (!ts.isFunctionLike(of)) of = of.parent;
        if (ts.isFunctionDeclaration(of) || ts.isMethodDeclaration(of))
          returning.add(of.name?.getText() ?? "");
      });
    }
    eachIn(tree, (node) => {
      const quotes =
        ts.isNewExpression(node) && own.has(node.expression.getText())
          ? node.arguments?.some(raw)
          : ts.isCallExpression(node) &&
              (WORDS.has(node.expression.getText()) ||
                (node.expression.kind === ts.SyntaxKind.SuperKeyword &&
                  own.has(enclosingClass(node)?.name?.text ?? "")))
            ? node.arguments.some(raw)
            : ts.isPropertyAssignment(node) &&
              REASONS.has(node.name.getText()) &&
              worded(node);
      if (quotes !== true) return;
      const { line } = tree.getLineAndCharacterOfPosition(node.getStart());
      found.push(`${source.path}:${String(line + 1)}`);
    });
  }
  return found;
}

describe("another's words in a failure of DevHub's own", () => {
  it("come through `programSaid`", () => {
    expect(quotedRaw(shippedSources())).toEqual([]);
  }, 30_000);

  it("are found however they get there, and not where they were cut", () => {
    const refused = [
      "throw new Refusal(`no: ${answer.stderr}`);",
      'throw new Late("no", answer.stderr.toString("utf8").trim() || "x");',
      "const said = saidWhy(answer.stderr); throw new Refusal(said);",
      "const { stderr: said } = answer; withDetail(wire, said);",
      "function f(stderr) { return stderr.trim(); } bothRead(`${f(x)}`);",
      'const why = { kind: "failed", reason: `no: ${answer.stderr}` };',
      "portFailure(code, { reason: { message: result.exceptionDetails.text } });",
    ];
    const kept = [
      "throw new Refusal(`no: ${programSaid(answer.stderr)}`);",
      "const said = programWhy(answer.stderr); throw new Refusal(said);",
      "throw new Refused({ sentence: programWhy(stderr), stderr: x.stderr });",
      'throw new Refusal(answer.stderr.includes("x") ? "a" : "b");',
      "const said = stderr.split(x).map((one) => programSaid(one)); bothRead(said.join());",
      "throw new Refusal(refusalFor(answer.stderr));",
      // Any other error's words are cut as they are read (`failureText`).
      "throw new Error(answer.stderr);",
    ];
    const classes =
      "class Late extends Refusal {}\nclass Refused extends Late {}\n";
    const of = (text: string) =>
      quotedRaw([{ path: "a.ts", text: classes + text }]).length > 0;
    for (const text of refused) expect(of(text), text).toBe(true);
    for (const text of kept) expect(of(text), text).toBe(false);
  });
});

describe("words written for the person", () => {
  it("are never a plain error's message", () => {
    const sources = shippedSources();
    expect(sources.length).toBeGreaterThan(500);
    expect(plainErrorsInJapanese(sources)).toEqual([]);
  });

  it("are found in an `Error`, in a class of its own that extends one, and not in a refusal", () => {
    expect(
      plainErrorsInJapanese([
        {
          path: "a.ts",
          text: [
            "class Refusal extends Error {}",
            "class Late extends Error { constructor() { super(`${1} 秒`); } }",
            "class Declined extends Refusal {}",
            'throw new Error("できません。");',
            'throw new Error("cannot");',
            'throw new Late("遅い");',
            'throw new Declined("できません。");',
            'throw new Refusal("できません。");',
            "throw new Error(",
            "  late",
            '    ? "遅い"',
            '    : "late",',
            ");",
          ].join("\n"),
        },
      ]),
    ).toEqual(["a.ts:2", "a.ts:4", "a.ts:6", "a.ts:9"]);
  });
});
