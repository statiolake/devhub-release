/**
 * macOS's filesystem is case-insensitive (and case-preserving); Linux's is
 * not. CI is off, so a path that only works on one of them shows up on the
 * Mac, late. This repo scan fails on Linux for the three ways that breaks:
 *
 *  1. two tracked paths that differ only in case (Linux keeps both, macOS can
 *     hold one — a checkout silently drops a file);
 *  2. a relative import/export/require/`import()`/`new URL()`/`?worker`,
 *     CSS `@import`/`url()` or HTML `src`/`href` whose spelling differs in
 *     case from the file on disk (resolves on macOS, not on Linux);
 *  3. (a consequence of 1) a case-only rename done as a plain edit.
 *
 * Fix a collision by deleting or renaming one of the files. Fix a case-only
 * rename with a two-step move, since `git mv A a` is a no-op on macOS:
 *   git mv -f Foo.ts foo.tmp && git mv -f foo.tmp foo.ts
 * Fix a specifier by spelling it exactly as the file is named.
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));

/** Tracked paths that collide when case is ignored, grouped. */
export function caseCollisions(paths: readonly string[]): string[][] {
  const groups = new Map<string, Set<string>>();
  const add = (key: string, path: string) => {
    const set = groups.get(key) ?? new Set<string>();
    set.add(path);
    groups.set(key, set);
  };
  for (const path of paths) {
    add(path.toLowerCase(), path);
    // A directory spelled two ways merges into one on macOS.
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      add(dir.toLowerCase(), dir);
    }
  }
  return [...groups.values()]
    .filter((set) => set.size > 1)
    .map((set) => [...set].sort());
}

const MODULE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;

/**
 * Module files whose names differ only in case once the extension is dropped
 * (`Float.tsx` next to `float.ts`). Both are legal on Linux, but on macOS
 * `import "./Float"` probes `Float.ts` first, finds `float.ts`, and imports
 * the wrong module.
 */
export function stemCollisions(paths: readonly string[]): string[][] {
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    if (!MODULE_EXT.test(path)) continue;
    const key = path.replace(MODULE_EXT, "").toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), path]);
  }
  return [...groups.values()]
    .filter((g) => new Set(g.map((p) => p.replace(MODULE_EXT, ""))).size > 1)
    .map((g) => g.sort());
}

const EXTENSIONS = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".json",
  ".css",
];
// TypeScript ESM spells the compiled name: `./a.js` is `a.ts` on disk.
const JS_TO_TS: Record<string, string[]> = {
  ".js": [".ts", ".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

function candidates(base: string): string[] {
  const out = EXTENSIONS.map((ext) => base + ext);
  for (const [js, tss] of Object.entries(JS_TO_TS)) {
    if (base.endsWith(js)) {
      for (const ts of tss) out.push(base.slice(0, -js.length) + ts);
    }
  }
  for (const ext of EXTENSIONS.slice(1)) out.push(`${base}/index${ext}`);
  return out;
}

/**
 * Walk `path` (absolute) segment by segment. Returns "exact" if it exists
 * with this spelling, "case" with the real spelling if it exists only under
 * different case, or null if it does not exist at all.
 */
type DirCache = Map<string, string[] | null>;

/** What a specifier's path is on disk: another spelling, or nothing to say. */
type SpecifierCache = Map<string, string | undefined>;

function lookup(
  cache: DirCache,
  root: string,
  rel: string,
): { kind: "exact" } | { kind: "case"; real: string } | null {
  let dir = root;
  const real: string[] = [];
  let differs = false;
  for (const part of rel.split("/").filter((p) => p !== "" && p !== ".")) {
    let names = cache.get(dir);
    if (names === undefined) {
      try {
        names = readdirSync(dir);
      } catch {
        names = null;
      }
      cache.set(dir, names);
    }
    if (names === null) return null;
    if (names.includes(part)) {
      real.push(part);
      dir = join(dir, part);
      continue;
    }
    const lower = part.toLowerCase();
    const hit = names.find((n) => n.toLowerCase() === lower);
    if (hit === undefined) return null;
    differs = true;
    real.push(hit);
    dir = join(dir, hit);
  }
  return differs ? { kind: "case", real: real.join("/") } : { kind: "exact" };
}

export type SpecifierFinding = {
  file: string;
  specifier: string;
  real: string;
};

const SCRIPT_PATTERNS: RegExp[] = [
  // import x from "./a"; export * from "./a"; import "./a"
  /\b(?:from|import)\s*(["'`])(\.{1,2}\/[^"'`\n]*)\1/g,
  // import("./a"); require("./a"); import.meta.glob("./a")
  /\b(?:import|require|glob|resolve)\s*\(\s*(["'`])(\.{1,2}\/[^"'`\n]*)\1/g,
  // new URL("./a", import.meta.url); new Worker(new URL(...))
  /\bURL\s*\(\s*(["'`])(\.{1,2}\/[^"'`\n]*)\1/g,
];
const CSS_PATTERNS: RegExp[] = [
  /@import\s+(?:url\(\s*)?(["'])([^"'\n]+)\1/g,
  /url\(\s*(["']?)([^"')\s]+)\1\s*\)/g,
];
const HTML_PATTERNS: RegExp[] = [/\b(?:src|href)\s*=\s*(["'])([^"'\n]+)\1/g];

function isLocal(spec: string, rooted: boolean): boolean {
  if (/^[a-z][a-z0-9+.-]*:/i.test(spec) || spec.startsWith("//")) return false;
  if (spec.startsWith("#")) return false;
  return rooted || !spec.startsWith("/");
}

/** The real spelling of `base` where only the case is another's. */
function misspelt(
  cache: DirCache,
  root: string,
  base: string,
): string | undefined {
  let wrong: string | undefined;
  for (const cand of candidates(base)) {
    const hit = lookup(cache, root, cand);
    if (hit?.kind === "exact") return undefined;
    if (hit?.kind === "case") wrong ??= hit.real;
  }
  return wrong;
}

/** Every relative specifier in `file` (repo-relative) whose case is wrong. */
export function checkFile(
  root: string,
  file: string,
  cache: DirCache = new Map(),
  known: SpecifierCache = new Map(),
): SpecifierFinding[] {
  const ext = posix.extname(file);
  let patterns: RegExp[];
  if (
    [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"].includes(ext)
  )
    patterns = SCRIPT_PATTERNS;
  else if (ext === ".css") patterns = CSS_PATTERNS;
  else if (ext === ".html") patterns = HTML_PATTERNS;
  else return [];
  let text: string;
  try {
    text = readFileSync(join(root, file), "utf8");
  } catch {
    return [];
  }
  const out: SpecifierFinding[] = [];
  for (const pattern of patterns) {
    for (const m of text.matchAll(pattern)) {
      const raw = m[2] ?? "";
      // `./x?worker`, `./x?url`, `./x#frag`
      const spec = raw.replace(/[?#].*$/, "");
      if (spec === "" || !isLocal(spec, ext === ".html")) continue;
      // HTML `/src/x.tsx` is rooted at the html file's directory (vite root).
      const base = spec.startsWith("/")
        ? posix.normalize(posix.join(posix.dirname(file), spec.slice(1)))
        : posix.normalize(posix.join(posix.dirname(file), spec));
      if (base.startsWith("..")) continue;
      if (!known.has(base)) known.set(base, misspelt(cache, root, base));
      const wrong = known.get(base);
      if (wrong !== undefined) out.push({ file, specifier: raw, real: wrong });
    }
  }
  return out;
}

function tracked(): string[] {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((p) => p !== "" && existsSync(join(REPO, p)));
}

describe("case-insensitive filesystems (macOS)", () => {
  const files = tracked();

  it("tracks no two paths that differ only in case", () => {
    const groups = caseCollisions(files);
    expect(
      groups,
      `These tracked paths collide on a case-insensitive filesystem (macOS keeps only one):\n${groups
        .map((g) => `  ${g.join("  <->  ")}`)
        .join(
          "\n",
        )}\nDelete or rename one. For a case-only rename use a two-step move: git mv -f Foo.ts foo.tmp && git mv -f foo.tmp foo.ts`,
    ).toEqual([]);
  });

  it("has no module files whose names differ only in case and extension", () => {
    const groups = stemCollisions(files);
    expect(
      groups,
      `These module files share a name apart from case (Foo.tsx / foo.ts); macOS resolves an import of one to the other:\n${groups
        .map((g) => `  ${g.join("  <->  ")}`)
        .join("\n")}\nRename one to a different name (git mv).`,
    ).toEqual([]);
  });

  it("spells every relative specifier exactly as the file on disk", () => {
    const findings = (() => {
      const cache: DirCache = new Map();
      const known: SpecifierCache = new Map();
      return files.flatMap((f) => checkFile(REPO, f, cache, known));
    })();
    expect(
      findings,
      `These specifiers differ in case from the real file (they resolve on macOS, not on Linux):\n${findings
        .map((f) => `  ${f.file}: "${f.specifier}" -> real path ${f.real}`)
        .join(
          "\n",
        )}\nChange the specifier to match the file name exactly (or, if the file is misnamed, rename it with: git mv -f Old.ts old.tmp && git mv -f old.tmp new.ts).`,
    ).toEqual([]);
  });

  describe("the scan itself", () => {
    it("finds collisions and wrong-case specifiers", () => {
      expect(caseCollisions(["a/Foo.ts", "a/foo.ts", "b/x.ts"])).toEqual([
        ["a/Foo.ts", "a/foo.ts"],
      ]);
      expect(stemCollisions(["a/Float.tsx", "a/float.ts", "a/x.ts"])).toEqual([
        ["a/Float.tsx", "a/float.ts"],
      ]);
      expect(caseCollisions(["A/x.ts", "a/y.ts"])).toEqual([["A", "a"]]);
      const dir = mkdtempSync(join(tmpdir(), "case-"));
      try {
        mkdirSync(join(dir, "src/Sub"), { recursive: true });
        writeFileSync(join(dir, "src/Sub/Thing.ts"), "export {};\n");
        writeFileSync(join(dir, "src/Sub/styles.css"), "");
        writeFileSync(
          join(dir, "src/a.ts"),
          [
            'import "./sub/Thing";',
            'import { x } from "./Sub/thing";',
            'import ok from "./Sub/Thing";',
            'const w = new URL("./Sub/STYLES.css", import.meta.url);',
            'import("./Sub/Thing.js");',
            'import "./missing";',
          ].join("\n"),
        );
        const found = checkFile(dir, "src/a.ts").map((f) => f.specifier);
        expect(found).toEqual([
          "./sub/Thing",
          "./Sub/thing",
          "./Sub/STYLES.css",
        ]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
