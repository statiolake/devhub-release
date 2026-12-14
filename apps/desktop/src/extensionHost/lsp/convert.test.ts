/**
 * The client's conversions against the shapes servers send, its framing,
 * its text copy and its back-pressure gate.
 */

import { Buffer } from "node:buffer";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { LspConnection } from "./connection.js";
import {
  answerOf,
  featuresOf,
  featuresOfRegistration,
  triggersOf,
  triggersOfRegistration,
  pathsOf,
  pathToUri,
  requestParams,
  snippetText,
  CLIENT_CAPABILITIES,
  diagnosticsOf,
  type SemanticLegend,
} from "./convert.js";
import { DocText } from "./docText.js";
import { globRegex, section } from "./server.js";
import { WriteGate } from "./writeGate.js";

const identity = pathsOf(null);
const container = pathsOf([
  { type: "bind", source: "/Users/me/proj", destination: "/workspaces/proj" },
]);
const R = {
  start: { line: 1, character: 2 },
  end: { line: 1, character: 5 },
};
const DR = {
  startLineNumber: 2,
  startColumn: 3,
  endLineNumber: 2,
  endColumn: 6,
};

function answer(
  feature: Parameters<typeof answerOf>[0],
  result: unknown,
  paths = identity,
  legend?: SemanticLegend,
) {
  const text = new DocText("let name = 1;\nfoo bar\n");
  return answerOf(
    feature,
    result,
    paths,
    (range) => text.textIn(range),
    (pos) => text.wordAt(pos),
    { pos: { lineNumber: 1, column: 6 } },
    legend,
  );
}

describe("semantic tokens (LS12)", () => {
  // The server's legend: `weird` is not DevHub's; `static` is a modifier it has.
  const legend: SemanticLegend = {
    tokenTypes: ["function", "weird", "variable"],
    tokenModifiers: ["declaration", "nope", "readonly"],
  };
  it("are re-encoded in DevHub's legend, dropping what it lacks without moving the rest", () => {
    // line 0: function@0 (declaration, nope), weird@5, variable@9 (readonly);
    // line 2: variable@4.
    const data = [
      0, 0, 4, 0, 0b011, 0, 5, 3, 1, 0, 0, 4, 2, 2, 0b100, 2, 4, 1, 2, 0,
    ];
    expect(answer("semanticTokensRange", { data }, identity, legend)).toEqual({
      data: [
        // function: type 12 in DevHub's; declaration is bit 2.
        0,
        0,
        4,
        12,
        1 << 2,
        // variable (8), readonly is bit 0; `weird` dropped, so 9 - 0.
        0,
        9,
        2,
        8,
        1,
        2,
        4,
        1,
        8,
        0,
      ],
    });
  });
  it("are provided whole and by range, each as the server offers it", () => {
    expect(
      featuresOf({ semanticTokensProvider: { legend, full: { delta: true } } }),
    ).toContain("semanticTokens");
    expect(
      featuresOf({ semanticTokensProvider: { legend, full: { delta: true } } }),
    ).not.toContain("semanticTokensRange");
    expect(
      featuresOf({ semanticTokensProvider: { legend, range: true } }),
    ).not.toContain("semanticTokens");
    expect(
      featuresOf({ semanticTokensProvider: { legend, range: true } }),
    ).toContain("semanticTokensRange");
    expect(
      featuresOfRegistration("textDocument/semanticTokens", {
        legend,
        range: true,
      }),
    ).toEqual(["semanticTokensRange"]);
    expect(
      featuresOfRegistration("textDocument/semanticTokens", {
        legend,
        full: true,
        range: {},
      }),
    ).toEqual(["semanticTokens", "semanticTokensRange"]);
  });
  it("of the whole document are the store's, not a plain answer", () => {
    expect(() =>
      answer("semanticTokens", { data: [] }, identity, legend),
    ).toThrow(/SemanticTokenStore/u);
  });
  it("are none for a null answer, and refused without a legend", () => {
    expect(answer("semanticTokensRange", null, identity, legend)).toEqual({
      data: [],
    });
    expect(() => answer("semanticTokensRange", { data: [] })).toThrow(
      /legend/u,
    );
    expect(() =>
      answer("semanticTokensRange", { data: [1, 2] }, identity, legend),
    ).toThrow(/not LSP/u);
  });
});

describe("answers", () => {
  it("are locations from a Location, a list and LocationLinks, mapped out of a container", () => {
    const uri = pathToUri("/workspaces/proj/src/a.rs");
    expect(answer("definition", { uri, range: R }, container)).toEqual([
      { file: { on: "machine", path: "/Users/me/proj/src/a.rs" }, range: DR },
    ]);
    expect(
      answer(
        "definition",
        [
          {
            targetUri: pathToUri("/usr/lib/x.rs"),
            targetRange: {
              start: { line: 0, character: 0 },
              end: { line: 9, character: 0 },
            },
            targetSelectionRange: R,
          },
        ],
        container,
      ),
    ).toEqual([
      { file: { on: "toolchain", path: "/usr/lib/x.rs" }, range: DR },
    ]);
    expect(answer("references", null)).toEqual([]);
  });

  it("are hovers from MarkupContent, a MarkedString and a list of them", () => {
    expect(
      answer("hover", {
        contents: { kind: "markdown", value: "**b**" },
        range: R,
      }),
    ).toEqual({
      markdown: "**b**",
      range: DR,
    });
    expect(
      answer("hover", { contents: { kind: "plaintext", value: "a*b" } }),
    ).toEqual({
      markdown: "a\\*b",
    });
    expect(
      answer("hover", {
        contents: [{ language: "rust", value: "fn f()" }, "doc"],
      }),
    ).toEqual({ markdown: "```rust\nfn f()\n```\n\n---\n\ndoc" });
    expect(answer("hover", null)).toBeNull();
  });

  it("are completions from a list or a bare array, the text edit's text inserted, the item as sent kept", () => {
    const push = {
      label: "push",
      kind: 2,
      detail: "fn",
      documentation: { kind: "markdown", value: "Adds" },
      textEdit: { range: R, newText: "push()" },
      sortText: "a",
    };
    expect(
      answer("completion", {
        isIncomplete: true,
        items: [push],
      }),
    ).toEqual({
      incomplete: true,
      items: [
        {
          label: "push",
          kind: "method",
          detail: "fn",
          documentation: "Adds",
          insertText: "push()",
          range: DR,
          sortText: "a",
          source: push,
        },
      ],
    });
    expect(answer("completion", [{ label: "x", insertText: "xx" }])).toEqual({
      incomplete: false,
      items: [
        {
          label: "x",
          insertText: "xx",
          source: { label: "x", insertText: "xx" },
        },
      ],
    });
  });

  it("takes a snippet a server sends anyway as its plain text", () => {
    const [item] = (
      answer("completion", [
        {
          label: "push",
          insertTextFormat: 2,
          textEdit: { range: R, newText: "push(${1:value})$0" },
        },
        // Plain text keeps its dollars.
        { label: "$x", insertText: "$x" },
      ]) as { items: { insertText: string }[] }
    ).items;
    expect(item.insertText).toBe("push(value)");
    expect(
      (
        answer("completion", [{ label: "$x", insertText: "$x" }]) as {
          items: { insertText: string }[];
        }
      ).items[0].insertText,
    ).toBe("$x");
  });

  it("resolves an item: asked with the item as sent, answered as one item", () => {
    const sent = { label: "Vec", data: { id: 7 } };
    expect(
      requestParams(
        "completionResolve",
        "file:///a",
        { server: "ra", item: sent },
        [],
      ),
    ).toEqual(sent);
    expect(() =>
      requestParams("completionResolve", "file:///a", { server: "ra" }, []),
    ).toThrow("completionResolve was asked without an item");
    const resolved = {
      ...sent,
      documentation: "A vector",
      additionalTextEdits: [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
          },
          newText: "use std::vec::Vec;\n",
        },
      ],
    };
    expect(answer("completionResolve", resolved)).toEqual({
      label: "Vec",
      documentation: "A vector",
      insertText: "Vec",
      additionalTextEdits: [
        {
          range: {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 1,
          },
          text: "use std::vec::Vec;\n",
        },
      ],
      source: resolved,
    });
    expect([
      ...featuresOf({ completionProvider: { resolveProvider: true } }),
    ]).toEqual(expect.arrayContaining(["completion", "completionResolve"]));
    expect([...featuresOf({ completionProvider: {} })]).not.toContain(
      "completionResolve",
    );
    expect(
      featuresOfRegistration("textDocument/completion", {
        resolveProvider: true,
      }),
    ).toEqual(["completion", "completionResolve"]);
    expect(featuresOfRegistration("textDocument/completion", {})).toEqual([
      "completion",
    ]);
    // What may come only with the resolve, and no snippets asked for.
    expect(
      CLIENT_CAPABILITIES.textDocument?.completion?.completionItem,
    ).toMatchObject({
      snippetSupport: false,
      resolveSupport: {
        properties: ["documentation", "detail", "additionalTextEdits"],
      },
    });
  });

  it("are symbols from DocumentSymbols and SymbolInformation", () => {
    expect(
      answer("documentSymbol", [
        {
          name: "S",
          kind: 23,
          range: R,
          selectionRange: R,
          children: [
            {
              name: "f",
              kind: 12,
              detail: "fn()",
              range: R,
              selectionRange: R,
            },
          ],
        },
      ]),
    ).toEqual([
      {
        name: "S",
        kind: "struct",
        range: DR,
        selectionRange: DR,
        children: [
          {
            name: "f",
            detail: "fn()",
            kind: "function",
            range: DR,
            selectionRange: DR,
          },
        ],
      },
    ]);
    expect(
      answer("documentSymbol", [
        { name: "g", kind: 12, location: { uri: "file:///a", range: R } },
      ]),
    ).toEqual([{ name: "g", kind: "function", range: DR, selectionRange: DR }]);
  });

  it("are code actions from Commands and CodeActions with edits", () => {
    const uri = pathToUri("/workspaces/proj/a.rs");
    expect(
      answer(
        "codeAction",
        [
          { title: "Run", command: "run", arguments: [1] },
          {
            title: "Fix",
            kind: "quickfix",
            isPreferred: true,
            edit: {
              documentChanges: [
                {
                  textDocument: { uri, version: 4 },
                  edits: [{ range: R, newText: "x" }],
                },
              ],
            },
          },
          { title: "No", disabled: { reason: "not here" } },
        ],
        container,
      ),
    ).toEqual([
      {
        title: "Run",
        command: { title: "Run", command: "run", arguments: [1] },
      },
      {
        title: "Fix",
        kind: "quickfix",
        preferred: true,
        edit: [
          {
            file: { on: "machine", path: "/Users/me/proj/a.rs" },
            version: 4,
            edits: [{ range: DR, text: "x" }],
          },
        ],
      },
      { title: "No", disabled: "not here" },
    ]);
  });

  it("are a workspace edit's file operations, in order, with their options", () => {
    const a = pathToUri("/workspaces/proj/a.rs");
    const b = pathToUri("/workspaces/proj/b.rs");
    expect(
      answer(
        "rename",
        {
          documentChanges: [
            { kind: "create", uri: a, options: { ignoreIfExists: true } },
            {
              textDocument: { uri: a, version: null },
              edits: [{ range: R, newText: "x" }],
            },
            {
              kind: "rename",
              oldUri: a,
              newUri: b,
              options: { overwrite: false },
            },
            { kind: "delete", uri: b, options: { recursive: true, other: 1 } },
          ],
        },
        container,
      ),
    ).toEqual([
      {
        kind: "create",
        file: { on: "machine", path: "/Users/me/proj/a.rs" },
        ignoreIfExists: true,
      },
      {
        file: { on: "machine", path: "/Users/me/proj/a.rs" },
        edits: [{ range: DR, text: "x" }],
      },
      {
        kind: "rename",
        from: { on: "machine", path: "/Users/me/proj/a.rs" },
        to: { on: "machine", path: "/Users/me/proj/b.rs" },
        overwrite: false,
      },
      {
        kind: "delete",
        file: { on: "machine", path: "/Users/me/proj/b.rs" },
        recursive: true,
      },
    ]);
    expect(() =>
      answer("rename", {
        documentChanges: [{ kind: "move", uri: "file:///a" }],
      }),
    ).toThrow("a file operation that is not LSP's");
    expect(
      answer("rename", {
        changes: { [pathToUri("/a.rs")]: [{ range: R, newText: "y" }] },
      }),
    ).toEqual([
      {
        file: { on: "machine", path: "/a.rs" },
        edits: [{ range: DR, text: "y" }],
      },
    ]);
  });

  it("are prepareRename's placeholder, read from the text when the server gives a range or its default", () => {
    const first = {
      start: { line: 0, character: 4 },
      end: { line: 0, character: 8 },
    };
    const range = {
      startLineNumber: 1,
      startColumn: 5,
      endLineNumber: 1,
      endColumn: 9,
    };
    expect(answer("prepareRename", first)).toEqual({
      range,
      placeholder: "name",
    });
    expect(answer("prepareRename", { range: first, placeholder: "n" })).toEqual(
      {
        range,
        placeholder: "n",
      },
    );
    expect(answer("prepareRename", { defaultBehavior: true })).toEqual({
      range,
      placeholder: "name",
    });
  });

  it("are signature help with the active parameter", () => {
    expect(
      answer("signatureHelp", {
        signatures: [
          {
            label: "f(a, b)",
            documentation: "Doc",
            parameters: [
              { label: [2, 3] },
              { label: "b", documentation: { kind: "markdown", value: "B" } },
            ],
            activeParameter: 1,
          },
        ],
        activeSignature: 0,
      }),
    ).toEqual({
      signatures: [
        {
          label: "f(a, b)",
          documentation: "Doc",
          parameters: [{ label: [2, 3] }, { label: "b", documentation: "B" }],
        },
      ],
      active: 0,
      activeParameter: 1,
    });
  });
});

describe("requests", () => {
  it("take Monaco's positions to LSP's", () => {
    expect(
      requestParams(
        "references",
        "file:///a",
        { pos: { lineNumber: 3, column: 1 } },
        [],
      ),
    ).toEqual({
      textDocument: { uri: "file:///a" },
      position: { line: 2, character: 0 },
      context: { includeDeclaration: true },
    });
    expect(
      requestParams(
        "codeAction",
        "file:///a",
        {
          range: {
            startLineNumber: 2,
            startColumn: 1,
            endLineNumber: 2,
            endColumn: 4,
          },
        },
        [
          { range: R, message: "near" },
          {
            range: {
              start: { line: 8, character: 0 },
              end: { line: 8, character: 1 },
            },
            message: "far",
          },
        ],
      ),
    ).toMatchObject({ context: { diagnostics: [{ message: "near" }] } });
  });

  it("know what a server provides from its capabilities", () => {
    expect(
      [...featuresOf({ hoverProvider: true, renameProvider: true })].sort(),
    ).toEqual(["diagnostics", "hover", "rename"]);
  });

  it("know a server's trigger characters, from its capabilities and a registration (LS10)", () => {
    expect(
      triggersOf({ completionProvider: { triggerCharacters: [".", 1, ""] } }),
    ).toEqual({ completion: ["."] });
    expect(triggersOf({ completionProvider: {} })).toEqual({});
    expect(
      triggersOf({
        signatureHelpProvider: {
          triggerCharacters: ["("],
          retriggerCharacters: [",", "("],
        },
      }),
    ).toEqual({ signatureHelp: ["(", ","] });
    expect(
      triggersOfRegistration("textDocument/completion", {
        triggerCharacters: [":"],
      }),
    ).toEqual({ completion: [":"] });
    expect(
      triggersOfRegistration("textDocument/hover", {
        triggerCharacters: [":"],
      }),
    ).toEqual({});
  });
});

describe("inline completions (CP1)", () => {
  it("are asked with the version, how they were asked, and the buffer's indent", () => {
    const at = {
      pos: { lineNumber: 3, column: 5 },
      invoked: false,
      tabSize: 2,
      insertSpaces: true,
    };
    expect(requestParams("inlineCompletion", "file:///a", at, [], 7)).toEqual({
      textDocument: { uri: "file:///a", version: 7 },
      position: { line: 2, character: 4 },
      context: { triggerKind: 2 },
      formattingOptions: { tabSize: 2, insertSpaces: true },
    });
    expect(
      requestParams(
        "inlineCompletion",
        "file:///a",
        { ...at, invoked: true },
        [],
        7,
      ),
    ).toMatchObject({ context: { triggerKind: 1 } });
    expect(() =>
      requestParams(
        "inlineCompletion",
        "file:///a",
        { pos: at.pos, invoked: false },
        [],
        7,
      ),
    ).toThrow("inlineCompletion was asked without its indent options");
    expect([...featuresOf({ inlineCompletionProvider: {} })]).toContain(
      "inlineCompletion",
    );
  });

  it("answer each item's text, range and command, and the item as sent", () => {
    const item = {
      insertText: "42;",
      range: R,
      command: { title: "", command: "accepted", arguments: [{ id: 1 }] },
    };
    expect(answer("inlineCompletion", { items: [item] })).toEqual({
      items: [
        {
          insertText: "42;",
          range: DR,
          command: { title: "", command: "accepted", arguments: [{ id: 1 }] },
          source: item,
        },
      ],
    });
    expect(answer("inlineCompletion", [{ insertText: "x" }])).toEqual({
      items: [{ insertText: "x", source: { insertText: "x" } }],
    });
    expect(answer("inlineCompletion", null)).toEqual({ items: [] });
    // A snippet, which DevHub asks for none of, is its plain text.
    expect(
      answer("inlineCompletion", [
        { insertText: { kind: "snippet", value: "f(${1:x})$0" } },
      ]),
    ).toMatchObject({ items: [{ insertText: "f(x)" }] });
    expect(() =>
      answer("inlineCompletion", [{ insertText: { kind: "other" } }]),
    ).toThrow("neither a string nor a snippet");
  });
});

describe("diagnostics", () => {
  it("keeps the Unnecessary and Deprecated tags, and says it reads them", () => {
    const range = {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 3 },
    };
    expect(
      diagnosticsOf([
        { range, severity: 4, message: "unused", tags: [1] },
        { range, severity: 2, message: "old", tags: [2, 7] },
        { range, severity: 1, message: "plain" },
      ]).map((one) => [one.message, one.severity, one.tags]),
    ).toEqual([
      ["unused", "hint", ["unnecessary"]],
      ["old", "warning", ["deprecated"]],
      ["plain", "error", undefined],
    ]);
    expect(
      CLIENT_CAPABILITIES.textDocument?.publishDiagnostics?.tagSupport,
    ).toEqual({ valueSet: [1, 2] });
  });
});

describe("snippetText", () => {
  it.each([
    ["plain", "plain"],
    ["$1", ""],
    ["${1}x$0", "x"],
    ["f(${1:a}, ${2:b})$0", "f(a, b)"],
    ["${1:outer ${2:inner}}", "outer inner"],
    ["${1|one,two|}", "one"],
    ["${1|a\\,b,c|}", "a,b"],
    ["$TM_FILENAME", "TM_FILENAME"],
    ["${TM_FILENAME:file}", "file"],
    ["${TM_FILENAME/(.*)/$1/g}", "TM_FILENAME"],
    ["\\$1 \\} \\\\", "$1 } \\"],
    ["a $ b", "a $ b"],
    ["${unclosed", "${unclosed"],
    ["${1:x", "${1:x"],
    ["}", "}"],
    ["line\n\t${1:x}", "line\n\tx"],
  ])("%j is %j", (snippet, text) => {
    expect(snippetText(snippet)).toBe(text);
  });
});

describe("the pieces", () => {
  it("frame and read messages however the chunks fall", async () => {
    const frame = (message: unknown): Buffer => {
      const body = Buffer.from(JSON.stringify(message));
      return Buffer.concat([
        Buffer.from(`Content-Length: ${String(body.length)}\r\n\r\n`),
        body,
      ]);
    };
    const input = new PassThrough();
    const heard: unknown[] = [];
    const said: string[] = [];
    const connection = new LspConnection({
      input,
      output: new PassThrough(),
      anomaly: (line) => said.push(line),
      unhandled: () => undefined,
      notLsp: (why) => said.push(`not LSP: ${why}`),
    });
    connection.onNotification("a", (params) => heard.push(params));
    const bytes = Buffer.concat([
      frame({ jsonrpc: "2.0", method: "a", params: { a: "é" } }),
      frame({ jsonrpc: "2.0", method: "a", params: { b: 2 } }),
    ]);
    for (let i = 0; i < bytes.length; i += 3)
      input.write(bytes.subarray(i, i + 3));
    await vi.waitFor(() => expect(heard).toEqual([{ a: "é" }, { b: 2 }]));
    expect(said).toEqual([]);
    input.write("X: 1\r\n\r\n");
    await vi.waitFor(() =>
      expect(said.join("\n")).toContain(
        "not LSP: Header must provide a Content-Length property",
      ),
    );
    connection.end("ended");
  });

  it("keep a document's text through changes, CRLF included", () => {
    const text = new DocText("ab\r\ncd\nef");
    text.apply([
      {
        range: {
          startLineNumber: 2,
          startColumn: 2,
          endLineNumber: 3,
          endColumn: 2,
        },
        text: "X",
      },
    ]);
    expect(text.text).toBe("ab\r\ncXf");
    expect(text.wordAt({ lineNumber: 2, column: 2 })).toEqual({
      range: {
        startLineNumber: 2,
        startColumn: 1,
        endLineNumber: 2,
        endColumn: 4,
      },
      text: "cXf",
    });
  });

  it("answer workspace/configuration by section", () => {
    const settings = { a: { b: { c: 1 } } };
    expect(section(settings, "a.b")).toEqual({ c: 1 });
    expect(section(settings, undefined)).toEqual(settings);
    expect(section(settings, "x.y")).toBeNull();
  });

  it("match LSP's globs", () => {
    expect(globRegex("**/*.{rs,toml}").test("src/a/b.rs")).toBe(true);
    expect(globRegex("**/*.{rs,toml}").test("Cargo.toml")).toBe(true);
    expect(globRegex("*.rs").test("src/b.rs")).toBe(false);
  });

  it("hold the servers' readers while the way out is full", () => {
    const gate = new WriteGate();
    const resumed: number[] = [];
    gate.onDrain(() => resumed.push(1));
    expect(resumed).toEqual([1]);
    gate.full();
    expect(gate.congested).toBe(true);
    gate.onDrain(() => resumed.push(2));
    expect(resumed).toEqual([1]);
    gate.drained();
    expect(resumed).toEqual([1, 2]);
    expect(gate.congested).toBe(false);
  });
});
