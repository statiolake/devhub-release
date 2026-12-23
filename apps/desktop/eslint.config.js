import eslint from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // Build output. The VS Code submodule is not linted at all: DevHub
    // consumes it. Nor are the vendored Codex protocol types: they are
    // upstream's generated code, kept diffable against upstream.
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
    ignores: ["**/*.test.ts"],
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
    // The ambient declarations VS Code's own sources are compiled against are
    // reached the only way ambient globals can be: by reference.
    files: ["**/*.d.ts"],
    rules: { "@typescript-eslint/triple-slash-reference": "off" },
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
