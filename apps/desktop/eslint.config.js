import { readFileSync } from "node:fs";
import eslint from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

/** The tests, and what is made for them. */
const TESTS = [
  "**/*.{test,testKit,suite,fixture}.{ts,tsx}",
  "test/**/*.{ts,tsx}",
];

/** The files of the Editor's registry: the patterns it is loaded by (`import.meta.glob`, whose words must stand there). */
const REGISTRY_FILES = [
  ...readFileSync(
    `${import.meta.dirname}/src/editor/core/builtins.ts`,
    "utf8",
  ).matchAll(/^\s*"\.\/(.+\/\*\.ts)",$/gmu),
].map(([, pattern]) => `src/editor/core/${pattern}`);

export default tseslint.config(
  {
    // Build output, and the vendored Codex protocol types: upstream's
    // generated code, kept diffable against upstream.
    ignores: ["dist", "out", "src/main/agent/conversation/codex/protocol"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // A thing compared with itself is a name that covers the one that was
    // meant: the test it stands for is not made, and nothing else says so.
    rules: { "no-self-compare": "error" },
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // A leading underscore is how this codebase says "part of the shape,
      // deliberately unused".
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // An act taken only as its question is put up holds none of the keys
    // typed while something was waited for: the question would take them.
    files: ["src/main/**/*.ts"],
    ignores: TESTS,
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "Property[key.name='act'] > CallExpression.value[callee.property.name='act']",
          "CallExpression[callee.property.name=/^(openModal|openWatched|choose)$/] > CallExpression.arguments[callee.property.name='act']",
        ].map((selector) => ({
          selector,
          message:
            "Take the person's act first, before anything is waited for (`const act = questions.act();` at the top of what answers the key or the press), and hand it to the question (docs/window-and-pages.md).",
        })),
      ],
    },
  },
  {
    // The Editor's registry takes every export of these files
    // (`editor/core/builtins.ts`) and refuses what is no entry, state or
    // function as it is made: no Editor opens then, and the types say nothing.
    // What a call makes is told by the registry's test alone.
    files: REGISTRY_FILES,
    ignores: TESTS,
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator:not([init.type=/^(Arrow)?FunctionExpression$/]):not([init.callee.type='Identifier'][init.type='CallExpression'])",
          "ExportNamedDeclaration > TSEnumDeclaration",
          "ExportNamedDeclaration[exportKind='value'] > ExportSpecifier[exportKind='value']",
          "ExportAllDeclaration[exportKind='value']",
          "ExportDefaultDeclaration",
        ].map((selector) => ({
          selector,
          message:
            "A file of the Editor's registry exports its entries (`define…`), state (`defineState`) and functions alone: anything else stops every Editor from opening. Put this in a module of its own beside the folders (`editor/core/brackets.ts`), or leave it unexported.",
        })),
        {
          selector: "Program:not(:has(ExportNamedDeclaration))",
          message:
            "A file of the Editor's registry exports at least one entry (`define…`): a helper's module goes beside the folders.",
        },
      ],
    },
  },
  {
    // A fake cast to the type it stands for goes on answering what the real
    // thing no longer does, and lacks what it has come to do: the test holds
    // and says nothing.
    files: TESTS,
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "TSAsExpression[typeAnnotation.type='TSNeverKeyword']",
          "TSAsExpression > TSAsExpression[typeAnnotation.type='TSUnknownKeyword']",
        ].map((selector) => ({
          selector,
          message:
            'Make it from its type: what the thing\'s own kit makes, or `fakeOf<Type>(…)` (src/model/fake.testKit.ts); a private member is `it["name"]`, and a value that is wrong on purpose `wrong(…)`. Where none can be, disable this on the line and say why.',
        })),
      ],
    },
  },
  {
    // A test that does not run says what it lacks, and the run says it at its
    // end (`src/model/needs.testKit.ts`).
    files: ["src/**/*.{ts,tsx}", "test/**/*.ts"],
    ignores: ["src/model/needs.testKit.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        ...["describe", "it", "test"].flatMap((object) =>
          ["skip", "skipIf", "runIf"].map((property) => ({ object, property })),
        ),
        { object: "context", property: "skip" },
      ].map((one) =>
        typeof one === "string"
          ? one
          : {
              ...one,
              message:
                "Say what is missing and what brings it: `needs(…)` as the test's options, or `skipFor(context, …)` (src/model/needs.testKit.ts).",
            },
      ),
    },
  },
  {
    // Build scripts are ES modules run by Node, so Node's globals — `URL`
    // among them — are what they are written against.
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // The app harness (test/harness/*.mjs), the fake GitHub it is pointed
    // at, the load harness and the app tests on it, and the extension hosts'
    // Electron test (a main process, no page): Node drivers.
    files: [
      "test/harness/**/*.mjs",
      "test/fakeGitHub/**/*.mjs",
      "test/sim/**/*.mjs",
      "test/perf/**/*.mjs",
      "test/app/**/*.mjs",
      "test/extensionHost/**/*.mjs",
    ],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // DevHub's browser under Electron: a Node main process, and the
    // functions it hands Playwright to run in the page.
    files: [
      "test/browser/**/*.mjs",
      "test/editor/**/*.mjs",
      "test/settings/**/*.mjs",
      "test/titleBar/**/*.mjs",
      "test/shellFocus/**/*.mjs",
      "test/latency/**/*.mjs",
    ],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // `.cjs` is CommonJS by extension, so `module` and `require` are globals
    // rather than undefined names.
    files: ["**/*.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: { ...globals.node },
    },
  },
);
