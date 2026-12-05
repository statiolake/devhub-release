/**
 * A `ui` part's bundle made a module its Worker imports (XT4): the
 * `@devhub/api` specifiers rewritten, CommonJS wrapped. Imported here from
 * `data:` URLs, as the Worker imports from `blob:` ones.
 */

import { afterEach, describe, expect, it } from "vitest";
import { PROVIDED_REGISTRY } from "../extensionHost/parts/provided.js";
import {
  apiSpecifiers,
  PART_REQUIRE,
  partRequire,
  rewriteApiImports,
  wrapCommonJs,
} from "./moduleSource.js";

const api = { apiVersion: 2, PermissionError: class extends Error {} };
const log = { logger: () => "a logger" };
const PROVIDED = { "@devhub/api": api, "@devhub/api/std/log": log };

const global = globalThis as Record<symbol, unknown>;

function dataUrl(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`;
}

afterEach(() => {
  delete global[PROVIDED_REGISTRY];
  delete global[PART_REQUIRE];
});

describe("an ES module part", () => {
  it("finds its @devhub/api imports, minified or not, and nothing in a call", () => {
    const source = [
      'import { apiVersion } from "@devhub/api";',
      "import{logger as l}from'@devhub/api/std/log';",
      'export * from "@devhub/api/std/pages";',
      'const later = () => import("@devhub/api/std/exec");',
      'x.import("@devhub/api/nope"); const s = "@devhub/api/also-not";',
    ].join("\n");
    expect(apiSpecifiers(source)).toEqual([
      "@devhub/api",
      "@devhub/api/std/log",
      "@devhub/api/std/pages",
      "@devhub/api/std/exec",
    ]);
  });

  it("imports DevHub's modules where it named @devhub/api", async () => {
    global[PROVIDED_REGISTRY] = PROVIDED;
    const { providedSource } = await import(
      "../extensionHost/parts/provided.js"
    );
    const source = [
      'import { apiVersion } from "@devhub/api";',
      'import { logger } from "@devhub/api/std/log";',
      "export const activate = () => `${apiVersion} ${logger()}`;",
    ].join("\n");
    const rewritten = rewriteApiImports(source, PROVIDED, (specifier) =>
      dataUrl(providedSource(specifier, PROVIDED)),
    );
    const part = (await import(dataUrl(rewritten))) as {
      activate: () => string;
    };
    expect(part.activate()).toBe("2 a logger");
  });

  it("refuses a module this place does not provide, by name", () => {
    expect(() =>
      rewriteApiImports(
        'import { watchFolder } from "@devhub/api/std/watch";',
        PROVIDED,
        () => "x",
      ),
    ).toThrow(
      "@devhub/api/std/watch is not in this DevHub's @devhub/api: it provides @devhub/api, @devhub/api/std/log",
    );
  });
});

describe("a CommonJS part", () => {
  it("runs with exports, module and a require of @devhub/api alone", async () => {
    global[PART_REQUIRE] = partRequire(PROVIDED);
    const source = [
      '"use strict";',
      'const { apiVersion } = require("@devhub/api");',
      "exports.activate = () => `${apiVersion} ${__filename} ${__dirname}`;",
      "exports.self = this === module.exports;",
    ].join("\n");
    const namespace = (await import(
      dataUrl(wrapCommonJs(source, "/ext/dist/ui.js"))
    )) as { default: { activate: () => string; self: boolean } };
    expect(namespace.default.activate()).toBe("2 /ext/dist/ui.js /ext/dist");
    expect(namespace.default.self).toBe(true);
  });

  it("is refused anything but @devhub/api", () => {
    const require = partRequire(PROVIDED);
    expect(() => require("node:fs")).toThrow(
      "a ui part is one bundled file with only @devhub/api external, so it cannot require node:fs",
    );
    expect(() => require("@devhub/api/std/watch")).toThrow(
      /std\/watch is not in this DevHub's @devhub\/api/u,
    );
  });
});
