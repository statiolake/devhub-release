/**
 * The language servers DevHub can write a table for: what Settings offers
 * ready to add, and which languages the Editor says have none. Not
 * definitions a host runs: a server runs only once it is in the person's
 * `[editor.language_servers]`, which they add with one press
 * (`docs/language-servers.md`, "Adding a server").
 *
 * Each is a mason-registry package, so DevHub brings the program wherever
 * the Workspace is; `command` is its bin and the arguments that make it
 * speak over stdio.
 */

import type { LanguageServerConfig } from "./configTables/editor.js";

export interface KnownLanguageServer {
  /** The table's name, and the package's. */
  readonly name: string;
  readonly command: readonly string[];
  /** The Editor's language ids. */
  readonly languages: readonly string[];
  readonly root_markers: readonly string[];
  /** What the place must have for it besides the package. */
  readonly needs?: string;
}

export const KNOWN_LANGUAGE_SERVERS: readonly KnownLanguageServer[] = [
  {
    name: "typescript-language-server",
    command: ["typescript-language-server", "--stdio"],
    languages: ["typescript", "javascript"],
    root_markers: ["tsconfig.json", "jsconfig.json", "package.json", ".git"],
  },
  {
    name: "pyright",
    command: ["pyright-langserver", "--stdio"],
    languages: ["python"],
    root_markers: [
      "pyrightconfig.json",
      "pyproject.toml",
      "setup.py",
      "requirements.txt",
      ".git",
    ],
  },
  {
    name: "rust-analyzer",
    command: ["rust-analyzer"],
    languages: ["rust"],
    root_markers: ["Cargo.toml", ".git"],
    needs: "ワークスペースの場所に Rust（cargo）が要る。",
  },
  {
    name: "gopls",
    command: ["gopls"],
    languages: ["go"],
    root_markers: ["go.work", "go.mod", ".git"],
    needs: "ワークスペースの場所に Go が要る（そこでビルドする）。",
  },
  {
    name: "clangd",
    command: ["clangd"],
    languages: ["c", "cpp"],
    root_markers: [".clangd", "compile_commands.json", ".git"],
  },
  {
    name: "lua-language-server",
    command: ["lua-language-server"],
    languages: ["lua"],
    root_markers: [".luarc.json", ".luarc.jsonc", ".git"],
  },
  {
    name: "bash-language-server",
    command: ["bash-language-server", "start"],
    languages: ["shell"],
    root_markers: [".git"],
  },
  {
    name: "yaml-language-server",
    command: ["yaml-language-server", "--stdio"],
    languages: ["yaml"],
    root_markers: [".git"],
  },
  {
    name: "json-lsp",
    command: ["vscode-json-language-server", "--stdio"],
    languages: ["json", "jsonc"],
    root_markers: [".git"],
  },
  {
    name: "css-lsp",
    command: ["vscode-css-language-server", "--stdio"],
    languages: ["css", "scss", "less"],
    root_markers: ["package.json", ".git"],
  },
  {
    name: "html-lsp",
    command: ["vscode-html-language-server", "--stdio"],
    languages: ["html"],
    root_markers: ["package.json", ".git"],
  },
];

/** The one DevHub can add for `language`. */
export function knownServerFor(
  language: string,
): KnownLanguageServer | undefined {
  return KNOWN_LANGUAGE_SERVERS.find((one) => one.languages.includes(language));
}

/** `known` as its table in settings.toml. */
export function serverTable(known: KnownLanguageServer): LanguageServerConfig {
  return {
    package: known.name,
    command: [...known.command],
    languages: [...known.languages],
    root_markers: [...known.root_markers],
    root_required: false,
    disable: [],
  };
}
