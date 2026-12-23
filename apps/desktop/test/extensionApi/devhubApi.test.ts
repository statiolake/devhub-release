/**
 * `@devhub/api` (`packages/extension-api`) as an extension sees it: the d.ts
 * compiles on its own with no Node or DOM types (a `ui` part is a Worker, a
 * later part kind WASM), the sample extension compiles against it resolved
 * through the package's `exports` as esbuild and Node would, misuse does
 * not compile, and every member of the API is a message in
 * `API_MEMBERS` (`src/model/extensions/apiMembers.ts`).
 */

import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  API_MEMBERS,
  EXTENSION_API_VERSION,
} from "../../src/model/extensions/apiMembers";

const PACKAGE = fileURLToPath(
  new URL("../../../../packages/extension-api/", import.meta.url),
);
const TYPES_NODE = fileURLToPath(
  new URL("../../node_modules/@types/node/", import.meta.url),
);
const DTS = join(PACKAGE, "devhub.d.ts");

const STRICT: ts.CompilerOptions = {
  strict: true,
  noEmit: true,
  skipLibCheck: false,
  target: ts.ScriptTarget.ES2022,
  lib: ["lib.es2022.d.ts"],
  types: [],
  noUnusedLocals: true,
};

const BUNDLER: ts.CompilerOptions = {
  ...STRICT,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
};

const NODENEXT: ts.CompilerOptions = {
  ...STRICT,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
};

function diagnostics(
  files: readonly string[],
  options: ts.CompilerOptions,
): string[] {
  const program = ts.createProgram(files, options);
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where = d.file
      ? `${d.file.fileName}:${d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1}`
      : "";
    return `${where} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

/** An extension's checkout: its sources, `@devhub/api` and `@types/node` in its node_modules. */
let extension: string;

beforeAll(() => {
  extension = mkdtempSync(join(tmpdir(), "devhub-api-"));
  mkdirSync(join(extension, "node_modules/@devhub"), { recursive: true });
  mkdirSync(join(extension, "node_modules/@types"), { recursive: true });
  symlinkSync(PACKAGE, join(extension, "node_modules/@devhub/api"), "dir");
  symlinkSync(TYPES_NODE, join(extension, "node_modules/@types/node"), "dir");
  cpSync(join(PACKAGE, "test/sample/src"), join(extension, "src"), {
    recursive: true,
  });
  writeFileSync(
    join(extension, "package.json"),
    JSON.stringify({ name: "sample", type: "module", private: true }),
  );
});

afterAll(() => {
  rmSync(extension, { recursive: true, force: true });
});

const src = (name: string) => join(extension, "src", name);

/** A part whose `activate` is `body`, written into the extension. */
function snippet(body: string): string {
  const file = src(`snippet-${Math.random().toString(36).slice(2)}.ts`);
  writeFileSync(
    file,
    `import type { ExtensionContext, PageNode } from "@devhub/api";\n` +
      `export function activate(ctx: ExtensionContext) {\n${body}\n}\n` +
      `export type Unused = PageNode;\n`,
  );
  return file;
}

// Each compile is a TypeScript program of its own: seconds on a loaded machine.
describe("@devhub/api", { timeout: 60_000 }, () => {
  it("compiles alone, with no Node or DOM types", () => {
    expect(diagnostics([DTS], STRICT)).toEqual([]);
  });

  it.each([
    ["bundler", BUNDLER],
    ["nodenext", NODENEXT],
  ])(
    "has std modules that compile alone, with no Node or DOM types, resolved as %s",
    (_name, options) => {
      const modules = readdirSync(join(PACKAGE, "std"));
      expect(modules.sort()).toEqual([
        "docker",
        "exec",
        "log",
        "pages",
        "watch",
      ]);
      expect(
        diagnostics(
          modules.map((module) => join(PACKAGE, "std", module, "index.ts")),
          { ...options, noUnusedParameters: true },
        ),
      ).toEqual([]);
    },
  );

  it.each([
    ["bundler", BUNDLER],
    ["nodenext", NODENEXT],
  ])("compiles the sample extension resolved as %s", (_name, options) => {
    // The ui and toolchain parts use no Node types, std included; the
    // machine part does.
    expect(diagnostics([src("ui.ts"), src("toolchain.ts")], options)).toEqual(
      [],
    );
    expect(
      diagnostics([src("machine.ts")], { ...options, types: ["node"] }),
    ).toEqual([]);
  });

  it.each([
    ["a notification kind", `ctx.ui.notify("debug", "x");`],
    ["a member that is not there", `ctx.fs.readFile("/x");`],
    ["a page in a machine's place", `ctx.place.role === "page";`],
    ["a function across parts", `void ctx.part("machine").call("x", () => 1);`],
    [
      "a colour for a role",
      `ctx.workspace?.editor.decorations("n").set("f", [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, role: "#ff0000" }]);`,
    ],
    [
      "a page node of an unknown type",
      `const n: PageNode = { type: "webview", html: "<p>" };`,
    ],
    [
      "a sync storage read",
      `const v: number | undefined = ctx.storage.get<number>("k");`,
    ],
  ])("refuses %s", (_what, body) => {
    const found = diagnostics([snippet(body)], BUNDLER);
    expect(found.length).toBeGreaterThan(0);
    expect(found.join("\n")).not.toMatch(/Cannot find module/u);
  });

  it("takes the same harness with a body that is right", () => {
    expect(
      diagnostics(
        [
          snippet(
            `ctx.ui.notify("info", "x"); void ctx.storage.get<number>("k");`,
          ),
        ],
        BUNDLER,
      ),
    ).toEqual([]);
  });

  it("is the API version the manifest checks", () => {
    expect(readFileSync(DTS, "utf8")).toContain(
      `export declare const apiVersion: ${EXTENSION_API_VERSION};`,
    );
    const pkg = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8"));
    expect(pkg.name).toBe("@devhub/api");
    expect(Number(pkg.version.split(".")[0])).toBe(EXTENSION_API_VERSION);
  });

  it("has a message in API_MEMBERS for every member, and no other", () => {
    expect(members()).toEqual(Object.keys(API_MEMBERS).sort());
  });
});

/**
 * The paths of every callable member: `ExtensionContext`'s, and those of
 * the handles it gives out, each under its own prefix.
 */
function members(): string[] {
  const program = ts.createProgram([DTS], STRICT);
  const checker = program.getTypeChecker();
  const file = program.getSourceFile(DTS)!;
  const module = checker.getSymbolAtLocation(file)!;
  const exported = new Map(
    checker.getExportsOfModule(module).map((s) => [s.name, s]),
  );
  const roots: Record<string, string> = {
    ExtensionContext: "",
    Workspace: "workspace.",
    Page: "page.",
    PartHandle: "part.",
    Decorations: "decorations.",
    Diagnostics: "diagnostics.",
    ListBuffer: "listBuffer.",
    FrameHandle: "frame.",
  };
  const paths: string[] = [];
  const walk = (type: ts.Type, prefix: string) => {
    for (const property of checker.getPropertiesOfType(type)) {
      const declaration =
        property.valueDeclaration ?? property.declarations![0]!;
      const propertyType = checker.getNonNullableType(
        checker.getTypeOfSymbolAtLocation(property, declaration),
      );
      const path = `${prefix}${property.name}`;
      if (propertyType.getCallSignatures().length > 0) {
        paths.push(path);
        continue;
      }
      const name = propertyType.getSymbol()?.name;
      if (name !== undefined && name in roots) continue; // walked as its own root
      if (propertyType.flags & ts.TypeFlags.Object)
        walk(propertyType, `${path}.`);
    }
  };
  for (const [name, prefix] of Object.entries(roots)) {
    const symbol = exported.get(name);
    if (!symbol) throw new Error(`devhub.d.ts exports no ${name}`);
    walk(checker.getDeclaredTypeOfSymbol(symbol), prefix);
  }
  return paths.sort();
}
