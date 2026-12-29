/**
 * The UI parts of an extension's web frame (`docs/extensions.md`, "The UI
 * parts"): `out/frame-parts/`, served by `main/shell/framesProtocol.ts` on
 * every frame's own origin under `/.devhub/`.
 *
 * - `parts.css`: the rules of the public parts, taken out of DevHub's own
 *   sheets (`src/frameParts/parts.css`) and given their public names
 *   (`src/frameParts/names.ts`), with the tokens they read and the public
 *   ones;
 * - `parts.js`: the keys, the menus and the elements (`src/frameParts/parts.ts`),
 *   whose HTML is DevHub's components' own, drawn here (`templates.tsx`);
 * - what `parts.css` loads (the icon font, the spinner).
 *
 * Nothing is copied by hand, and nothing is let through half done: a name
 * of DevHub's left in either file, a token read and not declared, a public
 * name with no rule, each fails the build and says which.
 */

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";
import { build as vite } from "vite";
import { layout, PAGE_TARGET } from "./targets.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = join(root, "src", "frameParts");

function fail(what) {
  throw new Error(`frame parts: ${what}`);
}

/** Runs a module here, bundled (`packages: "external"`: but for what it takes from packages), and gives what it exports. */
async function load(entry, packages = "external") {
  const out = join(root, "node_modules", ".cache", "frame-parts");
  mkdirSync(out, { recursive: true });
  // Under this package, so that what stays a package is found.
  const dir = mkdtempSync(join(out, "module-"));
  try {
    const outfile = join(dir, "module.mjs");
    await esbuild({
      ...entry,
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      jsx: "automatic",
      packages,
      logLevel: "warning",
      define: { "process.env.NODE_ENV": '"production"' },
      loader: { ".css": "empty" },
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CLASS = /\.(-?[a-zA-Z_][\w-]*)/gu;

/** A selector's own text, its strings and attributes out of the way. */
function bare(selector) {
  return selector.replace(/\[[^\]]*\]/gu, "");
}

function classesOf(selector) {
  return [...bare(selector).matchAll(CLASS)].map((one) => one[1]);
}

const renameTokens = (text) =>
  text.replace(/(^|[^\w-])--(?!dh-)([a-z])/gu, "$1--dh-$2");
const READ = /var\(\s*(--[\w-]+)\s*(,)?/gu;

/** The public sheet out of DevHub's: a PostCSS plugin of the build. */
function publicSheet({ PART_CLASSES, PART_HOOKS, PART_TOKENS }, icons) {
  const seen = new Set();
  const publicSelector = (selector) =>
    selector.replace(
      /(\[[^\]]*\])|\.(-?[a-zA-Z_][\w-]*)/gu,
      (all, attribute, name) =>
        attribute === undefined ? `.dh-${PART_CLASSES[name]}` : all,
    );
  return {
    postcssPlugin: "devhub-frame-parts",
    OnceExit(sheet, { Declaration, Rule }) {
      sheet.walkComments((comment) => comment.remove());
      const keyframes = (node) =>
        node.parent?.type === "atrule" && /keyframes$/u.test(node.parent.name);
      // The public parts' rules, and the elements' own (a link, a field's
      // type, the scrollbar). What a sheet of DevHub's says of the document
      // (`html`, `body`) is of its windows; a frame's is `frame.css`'s.
      sheet.walkRules((rule) => {
        if (keyframes(rule)) return;
        const own = rule.source?.input.file?.endsWith("frameParts/frame.css");
        const kept = rule.selectors.filter(
          (selector) =>
            classesOf(selector).every((name) => name in PART_CLASSES) &&
            (own ||
              !/#|(?:^|[\s>+~,(])(?:html|body)\b(?!\.is-resizing)/u.test(
                bare(selector),
              )),
        );
        if (kept.length === 0) {
          rule.remove();
          return;
        }
        for (const selector of kept)
          for (const name of classesOf(selector)) seen.add(name);
        rule.selectors = kept.map(publicSelector);
      });
      const unruled = Object.keys(PART_CLASSES).filter(
        (name) => !seen.has(name) && !PART_HOOKS.includes(name),
      );
      if (unruled.length > 0) fail(`no rule for ${unruled.join(", ")}`);

      // Only the tokens somebody reads: the public ones, the kept rules',
      // and what those are made of.
      const declared = new Map();
      sheet.walkDecls(/^--/u, (one) => {
        declared.set(one.prop, [...(declared.get(one.prop) ?? []), one]);
      });
      const wanted = new Set();
      const want = (value) => {
        for (const [, name, fallback] of value.matchAll(READ)) {
          if (wanted.has(name)) continue;
          wanted.add(name);
          const all = declared.get(name);
          if (all === undefined) {
            if (fallback === undefined)
              fail(`${name} is read and never declared`);
            continue;
          }
          for (const one of all) want(one.value);
        }
      };
      for (const name of PART_TOKENS) {
        if (!declared.has(`--${name}`)) fail(`no token --${name}`);
        want(`var(--${name})`);
      }
      sheet.walkDecls((one) => {
        if (!one.prop.startsWith("--")) want(one.value);
      });
      for (const [name, all] of declared)
        if (!wanted.has(name)) for (const one of all) one.remove();

      // The keyframes somebody plays, under public names too.
      const played = new Map();
      sheet.walkAtRules(/keyframes$/u, (one) => {
        played.set(
          one.params,
          `dh-${one.params.replace(/^(?:mac|picker)-/u, "")}`,
        );
      });
      const used = new Set();
      sheet.walkDecls(/^(?:animation|animation-name)$/u, (one) => {
        one.value = one.value.replace(/(?<![\w-])[a-z][\w-]*/gu, (word) => {
          const name = played.get(word);
          if (name === undefined) return word;
          used.add(word);
          return name;
        });
      });
      sheet.walkAtRules(/keyframes$/u, (one) => {
        if (used.has(one.params)) one.params = played.get(one.params);
        else one.remove();
      });

      sheet.walkAtRules("position-try", (one) => {
        one.params = renameTokens(one.params);
      });
      sheet.walkDecls((one) => {
        one.prop = renameTokens(one.prop);
        if (!one.value.includes("url(")) one.value = renameTokens(one.value);
      });
      // What nothing is left in.
      let emptied = true;
      while (emptied) {
        emptied = false;
        sheet.walk((node) => {
          if (node.nodes?.length === 0) {
            node.remove();
            emptied = true;
          }
        });
      }
      // Every icon there is, by its name.
      for (const [name, code] of icons)
        sheet.append(
          new Rule({
            selector: `.dh-icon-${name}::before`,
            nodes: [new Declaration({ prop: "content", value: `"\\${code}"` })],
          }),
        );
    },
  };
}

/** The drawn parts under public names; a class with none fails the build. */
function publicHtml(html, PART_CLASSES) {
  return html.replace(/class="([^"]*)"/gu, (_, names) => {
    const said = names
      .split(/\s+/u)
      // The type a DevHub window sets on its root, which a frame's has.
      .filter((name) => name !== "" && name !== "mac")
      .map((name) =>
        name in PART_CLASSES
          ? `dh-${PART_CLASSES[name]}`
          : fail(`a component draws .${name}, which is not public`),
      );
    return `class="${said.join(" ")}"`;
  });
}

function mapStrings(value, how) {
  if (typeof value === "string") return how(value);
  return Object.fromEntries(
    Object.entries(value).map(([key, one]) => [key, mapStrings(one, how)]),
  );
}

/** DevHub's modules in the frame's script: their class and token names, public. */
function publicNames(PART_CLASSES) {
  return {
    name: "devhub-public-names",
    setup(build) {
      build.onLoad(
        { filter: /\/src\/(?:frameParts|shell)\/.*\.tsx?$/ },
        ({ path }) => ({
          contents: readFileSync(path, "utf8")
            .replace(/\b(?:mac|is-resizing)-[\w-]+/gu, (name) =>
              name in PART_CLASSES ? `dh-${PART_CLASSES[name]}` : name,
            )
            .replace(/(["'`])--(?!dh-)([a-z])/gu, "$1--dh-$2"),
          loader: path.endsWith("x") ? "tsx" : "ts",
        }),
      );
      // `react` is what the modules' hooks use, none of which is taken.
      build.onResolve({ filter: /^react$/ }, () => ({
        path: "react",
        namespace: "unused",
        sideEffects: false,
      }));
      build.onLoad({ filter: /.*/, namespace: "unused" }, () => ({
        contents: "module.exports = {}",
      }));
    },
  };
}

/** Build the parts into `outDir`; resolves with `outDir`. */
export async function buildFrameParts(outDir) {
  const names = await load({ entryPoints: [join(source, "names.ts")] });
  const { templates } = await load({
    entryPoints: [join(source, "templates.tsx")],
  });
  // VS Code's icons, as Monaco has them: naming them is what fills the table.
  const { getCodiconFontCharacters } = await load(
    {
      stdin: {
        contents: `import "monaco-editor/base/common/codicons.js";
export { getCodiconFontCharacters } from "monaco-editor/base/common/codiconsUtil.js";`,
        resolveDir: root,
      },
    },
    "bundle",
  );
  const icons = Object.entries(getCodiconFontCharacters()).map(
    ([name, code]) => [name, code.toString(16)],
  );
  await vite({
    configFile: false,
    root: source,
    base: "./",
    logLevel: "warn",
    css: { postcss: { plugins: [publicSheet(names, icons)] } },
    build: {
      outDir,
      emptyOutDir: true,
      target: PAGE_TARGET,
      cssTarget: PAGE_TARGET,
      assetsDir: "",
      rollupOptions: {
        input: join(source, "parts.css"),
        output: { assetFileNames: "[name][extname]" },
      },
    },
  });
  await esbuild({
    entryPoints: [join(source, "parts.ts")],
    outfile: join(outDir, "parts.js"),
    bundle: true,
    minify: true,
    format: "esm",
    platform: "browser",
    target: PAGE_TARGET,
    legalComments: "none",
    logLevel: "warning",
    define: {
      __DEVHUB_PART_TEMPLATES__: JSON.stringify(
        mapStrings(templates(), (one) => publicHtml(one, names.PART_CLASSES)),
      ),
    },
    plugins: [publicNames(names.PART_CLASSES)],
  });
  for (const file of ["parts.css", "parts.js"]) {
    const text = readFileSync(join(outDir, file), "utf8");
    const left = [
      ...text.matchAll(/(?<![\w-])(?:mac-[\w-]+|--(?!dh-)[a-z][\w-]*)/gu),
    ].map((one) => one[0]);
    if (left.length > 0)
      fail(`${file} still has ${[...new Set(left)].join(", ")}`);
  }
  return outDir;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const out = await buildFrameParts(join(root, layout.built.frameParts));
  console.log(`frame parts: ${readdirSync(out).join(", ")}`);
}
