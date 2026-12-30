/**
 * A `ui` part's bundle as a module its Worker can import (`docs/extensions.md`,
 * "The `ui` part runner").
 *
 * Pure: no DOM, no Node.
 */

import {
  isApiSpecifier,
  notProvided,
} from "../extensionHost/parts/provided.js";

export const ONE_BUNDLED_FILE =
  "a ui part is one bundled file with only @devhub/api external";

/** Where `require` is on the Worker's global, for a CommonJS part. */
export const PART_REQUIRE = Symbol.for("devhub.api.require");

/**
 * A string literal right after `from`, `import` or `import(`: a module
 * specifier in a bundle's own statements.
 */
const SPECIFIER =
  /(?<=(?:^|[^\w$.])(?:from|import)\s*(?:\(\s*)?)(["'])([^"'\n\\]+)\1/gu;

export function apiSpecifiers(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(SPECIFIER)) {
    const specifier = match[2] ?? "";
    if (isApiSpecifier(specifier)) found.add(specifier);
  }
  return [...found];
}

export function rewriteApiImports(
  source: string,
  provided: Readonly<Record<string, object>>,
  url: (specifier: string) => string,
): string {
  return source.replace(
    SPECIFIER,
    (whole, quote: string, specifier: string) => {
      if (!isApiSpecifier(specifier)) return whole;
      if (!(specifier in provided)) throw notProvided(specifier, provided);
      return `${quote}${url(specifier)}${quote}`;
    },
  );
}

export function wrapCommonJs(source: string, main: string): string {
  const slash = main.lastIndexOf("/");
  const directory = slash < 0 ? "." : main.slice(0, slash);
  return [
    `const require = globalThis[Symbol.for(${JSON.stringify(PART_REQUIRE.description)})];`,
    "const module = { exports: {} };",
    "(function (exports, require, module, __filename, __dirname) {",
    source,
    `}).call(module.exports, module.exports, require, module, ${JSON.stringify(main)}, ${JSON.stringify(directory)});`,
    "export default module.exports;",
  ].join("\n");
}

export function partRequire(
  provided: Readonly<Record<string, object>>,
): (specifier: string) => object {
  return (specifier) => {
    if (!isApiSpecifier(specifier)) {
      throw new Error(`${ONE_BUNDLED_FILE}, so it cannot require ${specifier}`);
    }
    const module = provided[specifier];
    if (module === undefined) throw notProvided(specifier, provided);
    return module;
  };
}
