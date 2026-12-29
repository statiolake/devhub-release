/**
 * How a part's `.js` is read: decided inside the extension's own directory,
 * never above it (`runner.ts` explains why). One rule for a `machine` or
 * `toolchain` part's process (`runner.ts`'s load hook) and for a `ui` part,
 * whose bundle main reads and hands to the UI part runner
 * (`main/extensions/uiRunner.ts`).
 */

import { joinPath, selfAndAncestors } from "../../model/pathNames.js";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { compileFunction } from "node:vm";

/** Whether a script is an ES module by its syntax: CommonJS does not parse it. */
export function hasModuleSyntax(source: string): boolean {
  try {
    compileFunction(source, [
      "exports",
      "require",
      "module",
      "__filename",
      "__dirname",
    ]);
    return false;
  } catch {
    return true;
  }
}

/** The extension's own `package.json` nearest `file`, inside `directory`. */
function ownPackageJson(file: string, directory: string): string | undefined {
  for (const at of selfAndAncestors(dirname(file))) {
    const own = joinPath(at, "package.json");
    if (existsSync(own)) return own;
    if (at === directory) return undefined;
  }
  return undefined;
}

/**
 * The format of a part's `.js` file inside `directory`: `undefined` when a
 * `package.json` of the extension's own says (Node then reads it).
 */
export function ownFormat(
  file: string,
  directory: string,
): ModuleFormat | undefined {
  if (ownPackageJson(file, directory) !== undefined) return undefined;
  return hasModuleSyntax(readFileSync(file, "utf8")) ? "module" : "commonjs";
}

/** What a JavaScript file is loaded as. */
export type ModuleFormat = "module" | "commonjs";

/**
 * The format of `source`, the part's `.js` file inside `directory`, as Node
 * reads it: its own `package.json`'s `type` (`commonjs` when it has none),
 * else its syntax.
 */
export function partFormat(
  file: string,
  directory: string,
  source: string,
): ModuleFormat {
  const packageJson = ownPackageJson(file, directory);
  if (packageJson === undefined) {
    return hasModuleSyntax(source) ? "module" : "commonjs";
  }
  const type = (
    JSON.parse(readFileSync(packageJson, "utf8")) as { type?: unknown }
  ).type;
  return type === "module" ? "module" : "commonjs";
}
