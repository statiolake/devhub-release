/**
 * A section of a document that anything names is there: what a comment or
 * another document cites by its words (`docs/<name>.md`, "<section>", or in
 * 「」), and what one links to by its anchor. A heading that is renamed takes
 * those that name it with it. By words is the heading's, or the beginning of
 * it, or those in bold a part of a section is named by.
 *
 * Decision records are not read for it: one says what was so when it was
 * written, and is not written over.
 */

import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import { textAt, trackedFiles } from "./documents.testKit.js";

const files = trackedFiles();

/** What may name a section: the sources, the scripts and the documents. */
const readers = files.filter(
  (path) =>
    /\.(?:tsx?|mjs|cjs|css|go|py|sh|md)$/u.test(path) &&
    !path.startsWith("docs/decisions/"),
);

/** Words as they are compared: no code marks, one space, one case. */
const plain = (words: string) =>
  words.replaceAll("`", "").replace(/\s+/gu, " ").trim().toLowerCase();

interface Sections {
  /** By words, without a number before them. */
  readonly named: readonly string[];
  /** GitHub's anchors. */
  readonly anchors: ReadonlySet<string>;
}

function sectionsOf(text: string): Sections {
  const prose = text.replace(/^[ \t]*(```|~~~)[^]*?^[ \t]*\1.*$/gmu, "");
  const headings = [...prose.matchAll(/^#{1,6} (.*)$/gmu)].map(
    ([, heading]) => heading!,
  );
  const anchors = new Set<string>();
  for (const heading of headings) {
    const slug = heading
      .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s/gu, "-");
    let anchor = slug;
    for (let again = 1; anchors.has(anchor); again += 1)
      anchor = `${slug}-${String(again)}`;
    anchors.add(anchor);
  }
  return {
    named: [
      ...headings,
      ...[...prose.matchAll(/\*\*([^*]+)\*\*/gu)].map(([, words]) => words!),
    ].map((words) => plain(words).replace(/^\d+\. /u, "")),
    anchors,
  };
}

const documents = new Map<string, Sections | undefined>();
function documentAt(path: string): Sections | undefined {
  if (!documents.has(path))
    documents.set(
      path,
      files.includes(path) ? sectionsOf(textAt(path)) : undefined,
    );
  return documents.get(path);
}

const QUOTED = `(?:"[^"]{2,120}"|「[^」]{2,60}」)`;
const CITED = new RegExp(
  `(docs/[\\w/-]+\\.md)\`?(?:,?\\s\\(?|(?=「))(${QUOTED}(?:(?:,(?:\\s(?:and|or))?\\s|\\s(?:and|or)\\s|、|と)${QUOTED})*)`,
  "gu",
);

interface Citation {
  readonly line: number;
  readonly document: string;
  readonly words: string;
}

/** Every section `text` cites by its words, a comment's own marks left out. */
function citations(text: string): readonly Citation[] {
  const said = text.replace(
    /\n[ \t]*(?:\*(?!\/)|\/\/+|#(?= )|>)?[ \t]*/gu,
    "\n",
  );
  return [...said.matchAll(CITED)].flatMap((match) =>
    [...match[2]!.matchAll(/"([^"]+)"|「([^」]+)」/gu)].map(
      ([, quoted, bracketed]) => ({
        line: said.slice(0, match.index).split("\n").length,
        document: match[1]!,
        // A sentence's own mark may stand inside the quotes.
        words: plain(quoted ?? bracketed!).replace(/[.,]+$/u, ""),
      }),
    ),
  );
}

/** Whether `words` name a section: a heading may go on after them, a word may not. */
const names = ({ named }: Sections, words: string) =>
  named.some(
    (one) =>
      one.startsWith(words) && !/^[\p{L}\p{N}]/u.test(one.slice(words.length)),
  );

describe("a section of a document", () => {
  it("is there wherever its words are cited", () => {
    let cited = 0;
    const missing = readers.flatMap((path) =>
      citations(textAt(path)).flatMap(({ line, document, words }) => {
        cited += 1;
        const sections = documentAt(document);
        return sections !== undefined && names(sections, words)
          ? []
          : [`${path}:${String(line)}: ${document} has no "${words}"`];
      }),
    );
    expect(missing).toEqual([]);
    // The citations are found at all.
    expect(cited).toBeGreaterThan(900);
  });

  it("is there wherever its anchor is linked to", () => {
    const missing = readers.flatMap((path) => {
      const links = path.endsWith(".md")
        ? /\]\(((?:[\w./-]+\.md)?)#([^\s)]+)\)/gu
        : /\b(docs\/[\w/-]+\.md)#([^\s"'`)>]+)/gu;
      return [...textAt(path).matchAll(links)].flatMap(
        ([link, document, anchor]) => {
          const to = !path.endsWith(".md")
            ? document!
            : document === ""
              ? path
              : posix.join(posix.dirname(path), document!);
          return documentAt(to)?.anchors.has(anchor!) === true
            ? []
            : [`${path}: ${link}`];
        },
      );
    });
    expect(missing).toEqual([]);
  });

  // The document is put in, so that these lines cite none themselves.
  const at = ["docs", "a.md"].join("/");
  it.each<readonly [string, string, readonly string[]]>([
    ["a comment", ` * (\`${at}\`, "The\n   * loop").`, ["the loop"]],
    ["two", `// ${at} "Lanes" and "Two of\n// them"`, ["lanes", "two of them"]],
    ["Japanese", `${at}「レーン」と「工程」`, ["レーン", "工程"]],
    ["brackets", `see \`${at}\` ("Lanes", "Gates")`, ["lanes", "gates"]],
    ["no citation", `docs: "${at}", keys: ["Lanes"]`, []],
  ])("is read out of %s", (_, text, words) => {
    expect(citations(text).map((one) => one.words)).toEqual(words);
  });
});
