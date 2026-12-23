/**
 * Where DevHub's words for the person are written, and how a parenthesis in
 * them is read (`docs/ui-glossary.md`, "括弧"). The tests that hold a rule
 * over those words read the same files through this.
 *
 * There is no one catalogue of those sentences: they are written where
 * they are raised. What is read is every string and every text of a
 * component in the code that draws the UI or raises a notice. What is
 * written for an Agent or for the CLI (the charter, the skill, a member's
 * messages, `devhub --tell`'s usage) is another reader's and is not read.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { isTestSupport } from "../model/testSupport.testKit";

/** Where a sentence the person reads is written. */
const SAID = [
  "shell",
  "settings",
  "taskManager",
  "tokenManager",
  "pageOverlay",
  "web",
  "editor/page",
  "model",
  "main/shell",
];

/**
 * Written for an Agent to read, though it lies beside what the UI says: a
 * file named for that (`agentLoopForAgents.ts`), and these.
 */
const FOR_AGENTS = [
  "model/injectedTexts.ts",
  "model/orchestratorPermissions.ts",
  // `devhub --tell`'s refusals for a Workspace not found.
  "model/workspaceNames.ts",
  "model/ruleCards.ts",
  // The verbs of `devhub --tell`: its `--help`.
  "model/verbCards.ts",
  // What the `devhub` command is answered, printed where it was typed: no page
  // shows it, so it may name a command.
  "main/shell/cliRequests.ts",
];

function forAgents(file: string): boolean {
  return file.endsWith("ForAgents.ts") || FOR_AGENTS.includes(file);
}

/**
 * What a setting's declaration (`model/configTables/`) says for the key
 * reference alone (`configReference.ts`), beside the words of its row, which
 * the settings window shows.
 */
const REFERENCE_WORDS =
  /^ +(?:note|means):\s*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`),$/gmu;

export const JAPANESE = /[぀-ヿ一-鿿]/u;

export interface SaidFile {
  /** From `src`, with `/`. */
  readonly file: string;
  /**
   * Its text, with what is another reader's blanked: every offset is the
   * file's own.
   */
  readonly source: string;
  /** The tree its text was read by already, where it was: the same offsets. */
  readonly tree?: ts.SourceFile;
  /** Its text with nothing blanked, where `source` has something blanked. */
  readonly whole?: string;
}

/** Every file under `src` (the source's root) that holds words for the person. */
export function saidFiles(src: string): SaidFile[] {
  const files: SaidFile[] = [];
  for (const dir of SAID)
    for (const name of readdirSync(join(src, dir), {
      recursive: true,
      encoding: "utf8",
    })) {
      const file = `${dir}/${name.split("\\").join("/")}`;
      if (!/\.tsx?$/u.test(name) || isTestSupport(name) || forAgents(file))
        continue;
      const source = readFileSync(join(src, file), "utf8");
      files.push({
        file,
        ...(file.startsWith("model/configTables/")
          ? {
              source: source.replace(REFERENCE_WORDS, (words) =>
                words.replace(/[^\n]/gu, " "),
              ),
              whole: source,
            }
          : { source }),
      });
    }
  return files;
}

/**
 * Where every sentence is held to the parentheses rule: the code that draws
 * the UI, the rows of the settings window, the commands' descriptions and
 * the grants' words.
 */
const DRAWN = [
  "shell/",
  "settings/",
  "taskManager/",
  "tokenManager/",
  "pageOverlay/",
  "web/",
  "editor/page/",
  "model/configTables/",
  "model/editorSettings.ts",
  "model/paneCommands.ts",
  "model/grants.ts",
];

/**
 * Where a sentence is the person's by how it is made, and is held to the
 * rule for that: the rest of `model`, `main` and `ipc` say most of their
 * words to an Agent, the CLI or a log, which stay as they are.
 */
const MADE = ["model", "main", "ipc"];

/** What the Orchestrator's own code says to the person alone: a stopped member's report. */
const REPORTS = ["main/orchestrator/memberStops.ts"];

/** Made with the same names (`summary`), for the Orchestrator to read. */
const MADE_FOR_AGENTS = ["main/orchestrator/eventWords.ts"];

/** A failure of a conversation: its words are drawn in the conversation. */
const DRAWN_FAILURE =
  /^(?:Conversation(?:Failure|Refused|Stopped)|SessionNotResumable)$/u;

/**
 * Whether the text at `node` is made where the person reads it: a
 * notice's `summary` or `detail`, a failure's `shown`, a question's
 * `title`, `question` and its rows' names, a conversation's failure.
 * A sentence made elsewhere and handed to one of these is not told.
 */
function forThePerson(node: ts.Node): boolean {
  for (let at: ts.Node | undefined = node; at; at = at.parent) {
    if (ts.isFunctionLike(at)) return false;
    if (ts.isNewExpression(at) && DRAWN_FAILURE.test(at.expression.getText()))
      return true;
    if (
      !ts.isPropertyAssignment(at) ||
      !ts.isObjectLiteralExpression(at.parent)
    )
      continue;
    const name = at.name.getText();
    const beside = (other: string) =>
      (at.parent as ts.ObjectLiteralExpression).properties.some(
        (one) => one.name?.getText() === other,
      );
    if (name === "shown") return true;
    if ((name === "summary" || name === "detail") && beside("summary"))
      return true;
    if ((name === "title" || name === "question") && beside("rows"))
      return true;
    if (
      (name === "label" || name === "detail" || name === "unavailable") &&
      beside("english")
    )
      return true;
  }
  return false;
}

/**
 * Whether `source` could make something for the person (`forThePerson`):
 * it sets one of the properties such a text is under, beside the one that
 * tells it, or makes a conversation's failure.
 */
export function mayBeForThePerson(source: string): boolean {
  return (
    /\b(?:shown|summary)\s*:/u.test(source) ||
    (/\brows\b/u.test(source) && /\b(?:title|question)\s*:/u.test(source)) ||
    (/\benglish\b/u.test(source) &&
      /\b(?:label|detail|unavailable)\s*:/u.test(source)) ||
    /\bnew\s+(?:Conversation(?:Failure|Refused|Stopped)|SessionNotResumable)\b/u.test(
      source,
    )
  );
}

/**
 * `source` with the parentheses of every text not made for the person
 * (`forThePerson`), of either width, taken out of the rule's sight, each
 * offset kept.
 */
export function madeForThePerson(source: string, file: string): string {
  return masked(source, file).source;
}

/** `madeForThePerson`, with the tree it was read by: the offsets are one. */
function masked(
  source: string,
  file: string,
): { readonly source: string; readonly tree: ts.SourceFile } {
  const tree = parsed(source, file, true);
  /** Where a parenthesis is taken out of sight. */
  const blank: number[] = [];
  const holds = holdsParenthesis(source);
  const visit = (node: ts.Node): void => {
    if (!holds(node)) return;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const here: number[] = [];
      for (let i = node.getStart(tree); i < node.getEnd(); i++)
        if ("()（）".includes(source.charAt(i))) here.push(i);
      // Who it is for is asked only of a text that has one.
      if (here.length > 0 && !forThePerson(node)) blank.push(...here);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  let out = "";
  let from = 0;
  for (const at of blank) {
    out += `${source.slice(from, at)} `;
    from = at + 1;
  }
  return { source: out + source.slice(from), tree };
}

/** Text that is not the UI's, though it is made beside it. */
const NOT_SHOWN = [
  // The trace as a text file, in English.
  "editor/page/lspTrace/transcript.ts",
];

/**
 * A sentence made of nothing but values and parentheses (`BARE`), as it
 * may stand in a source text: a parenthesis with only space around it
 * between the two ends of one piece of text. A string's ends are its
 * quotes, a template's a backquote or a value, an element's text a tag or
 * a value.
 */
const P = "[\\s()（）]*[()（）][\\s()（）]*";
const MAY_BE_BARE = new RegExp(`"${P}"|'${P}'|[\x60}]${P}(?:\x60|\\$\\{)`, "u");
const MAY_BE_BARE_ELEMENT = new RegExp(`[>}]${P}[<{]`, "u");

/**
 * Whether the text of `file` could hold a misplaced parenthesis: a
 * sentence that has one holds Japanese or is bare, so a text with neither
 * is not parsed.
 */
export function mayMisplace(source: string, file: string): boolean {
  return (
    JAPANESE.test(source) ||
    MAY_BE_BARE.test(source) ||
    (file.endsWith("x") && MAY_BE_BARE_ELEMENT.test(source))
  );
}

/**
 * The files whose parentheses are held to the rule, those that could break
 * it: of what the pages draw, every text of theirs the person's.
 */
export function drawnSentenceFiles(src: string): SaidFile[] {
  const reports = REPORTS.map((file) => ({
    file,
    source: readFileSync(join(src, file), "utf8"),
  }));
  // The key reference's words are held to this rule too.
  return [
    ...saidFiles(src).map(({ file, source, whole = source }) => ({
      file,
      source: whole,
    })),
    ...reports,
  ].filter(
    ({ file, source }) =>
      (REPORTS.includes(file) || DRAWN.some((dir) => file.startsWith(dir))) &&
      !NOT_SHOWN.includes(file) &&
      mayMisplace(source, file),
  );
}

/** Those made elsewhere (`MADE`), only their texts for the person in sight. */
export function madeSentenceFiles(src: string): SaidFile[] {
  const made: SaidFile[] = [];
  for (const dir of MADE)
    for (const name of readdirSync(join(src, dir), {
      recursive: true,
      encoding: "utf8",
    })) {
      const file = `${dir}/${name.split("\\").join("/")}`;
      if (
        !/\.tsx?$/u.test(name) ||
        isTestSupport(name) ||
        DRAWN.some((drawn) => file.startsWith(drawn)) ||
        forAgents(file) ||
        MADE_FOR_AGENTS.includes(file)
      )
        continue;
      const source = readFileSync(join(src, file), "utf8");
      if (mayBeForThePerson(source) && mayMisplace(source, file))
        made.push({ file, ...masked(source, file) });
    }
  return made;
}

/**
 * Whether `source` has a parenthesis, of either width, in what `node` spans:
 * without one nothing in it can break the rule, so a walk goes no deeper.
 */
function holdsParenthesis(source: string): (node: ts.Node) => boolean {
  const at = Array.from(source.matchAll(/[()（）]/gu), ({ index }) => index);
  /** The first of `at` not before the node last asked of: a walk goes on in order. */
  let next = 0;
  return (node) => {
    while (next > 0 && at[next - 1]! >= node.pos) next--;
    while (next < at.length && at[next]! < node.pos) next++;
    return next < at.length && at[next]! < node.end;
  };
}

/** `source` as a tree; with `parents`, each node knowing what it is in. */
function parsed(source: string, file: string, parents = false): ts.SourceFile {
  return ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    parents,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/** One character to change: `length` characters at `at` become `to`. */
export interface Misplaced {
  readonly at: number;
  readonly length: number;
  readonly to: string;
  /** The sentence it stands in, its substitutions as `…`. */
  readonly said: string;
}

/** A run of source text that is part of one sentence. */
interface Piece {
  readonly start: number;
  readonly text: string;
}

/** Stands where a sentence has a value put in (`${…}`, `{…}`, `+ x +`). */
const VALUE = "\uFFFC";

/**
 * A word only an English sentence has: such a sentence stays English though
 * it quotes a Japanese word (a label, a state's name).
 */
const ENGLISH =
  /(?<![A-Za-z_-])(?:the|is|are|of|and|it|its|this)(?![A-Za-z_-])/u;

/**
 * A sentence with no word of its own, `${label} (${keys})`: what is put in
 * is the UI's, so it is a Japanese sentence.
 */
const BARE = /^[\s\uFFFC()（）]*\uFFFC[\s\uFFFC()（）]*$/u;

/** What a half-width parenthesis directly follows where it is a call's. */
const CALLED = /[A-Za-z0-9_.$\]]/u;

/**
 * The parentheses of one sentence that are not as the glossary has them.
 *
 * A sentence is one that holds Japanese and no word of `ENGLISH`, or one
 * that is `BARE`. In it a parenthesis is full-width,
 * with no space outside it, unless it is code: an opening one directly
 * after a half-width letter, digit, `_`, `.`, `$` or `]` (a call, `fn(x)`;
 * a Markdown link, `[x](y)`), or
 * one between a pair of backquotes written in the sentence; and the closing
 * one of a pair is what its opening one is.
 */
function misplacedIn(pieces: readonly Piece[]): Misplaced[] {
  const whole = pieces.map((piece) => piece.text).join(VALUE);
  if (!/[()（）]/u.test(whole)) return [];
  if (!(JAPANESE.test(whole) ? !ENGLISH.test(whole) : BARE.test(whole)))
    return [];
  /** The source offset of each character of `whole`; none for a value. */
  const offsets: (number | undefined)[] = [];
  pieces.forEach((piece, index) => {
    if (index > 0) offsets.push(undefined);
    for (let i = 0; i < piece.text.length; i++) offsets.push(piece.start + i);
  });
  const said = whole.replaceAll(VALUE, "…").replace(/\s+/gu, " ").trim();
  const now = [...whole];
  const found: Misplaced[] = [];
  const change = (index: number, to: string) => {
    const at = offsets[index];
    if (at === undefined) return;
    now[index] = to;
    found.push({ at, length: 1, to, said });
  };
  /** Whether each parenthesis still open is a call's. */
  const open: boolean[] = [];
  let quoted = false;
  for (let index = 0; index < whole.length; index++) {
    const char = whole[index];
    if (char === "`") quoted = !quoted;
    else if (quoted) continue;
    else if (char === "(") {
      const code = CALLED.test(whole[index - 1] ?? "");
      open.push(code);
      if (!code) change(index, "（");
    } else if (char === "（") open.push(false);
    else if (char === ")") {
      if (open.pop() !== true) change(index, "）");
    } else if (char === "）") open.pop();
  }
  for (let index = 0; index < now.length; index++) {
    if (now[index] !== " ") continue;
    const before = now[index - 1];
    const after = now[index + 1];
    if (
      (after === "（" && (before === undefined || !/\s/u.test(before))) ||
      (before === "）" && after !== undefined && !/\s/u.test(after))
    ) {
      const at = offsets[index];
      if (at !== undefined) found.push({ at, length: 1, to: "", said });
    }
  }
  return found;
}

/**
 * Every misplaced parenthesis of a file's sentences: each string, each
 * template with its values, each chain of `+`, and the text of each
 * element with what is put between it.
 */
export function misplacedParentheses(
  source: string,
  file: string,
  tree = parsed(source, file),
): Misplaced[] {
  const found: Misplaced[] = [];
  /** The text of a literal between its quotes, where it lies. */
  const inside = (node: ts.Node, head: number, tail: number): Piece => ({
    start: node.getStart(tree) + head,
    text: source.slice(node.getStart(tree) + head, node.getEnd() - tail),
  });
  /** The pieces of what `node` writes, or none where it is a value. */
  const written = (node: ts.Node): Piece[] | undefined => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      return [inside(node, 1, 1)];
    if (ts.isTemplateExpression(node))
      return [
        inside(node.head, 1, 2),
        ...node.templateSpans.map((span) =>
          inside(span.literal, 1, ts.isTemplateTail(span.literal) ? 1 : 2),
        ),
      ];
    return undefined;
  };
  /** A chain of `+`, its leaves in order. */
  const added = (node: ts.Expression): ts.Expression[] =>
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
      ? [...added(node.left), ...added(node.right)]
      : [ts.isParenthesizedExpression(node) ? node.expression : node];
  /**
   * One sentence of several parts. A part that is a value stands as an
   * empty piece, so the sentence has a value there, at its ends too.
   */
  const joined = (parts: readonly (Piece[] | undefined)[]) => {
    found.push(
      ...misplacedIn(parts.flatMap((part) => part ?? [{ start: 0, text: "" }])),
    );
  };
  const taken = new Set<ts.Node>();
  const holds = holdsParenthesis(source);
  const visit = (node: ts.Node): void => {
    if (!holds(node)) return;
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      !taken.has(node)
    ) {
      const leaves = added(node);
      const mark = (one: ts.Node): void => {
        taken.add(one);
        if (
          ts.isBinaryExpression(one) &&
          one.operatorToken.kind === ts.SyntaxKind.PlusToken
        ) {
          mark(one.left);
          mark(one.right);
        }
      };
      mark(node);
      if (leaves.some((leaf) => written(leaf) !== undefined)) {
        for (const leaf of leaves) taken.add(leaf);
        joined(leaves.map(written));
      }
    } else if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      joined(
        node.children.map((child) =>
          ts.isJsxText(child)
            ? [
                {
                  start: child.getFullStart(),
                  text: source.slice(child.getFullStart(), child.getEnd()),
                },
              ]
            : undefined,
        ),
      );
    } else if (!taken.has(node)) {
      const pieces = written(node);
      if (pieces !== undefined) found.push(...misplacedIn(pieces));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}
