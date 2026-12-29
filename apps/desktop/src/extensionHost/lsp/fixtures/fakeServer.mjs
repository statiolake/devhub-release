// A fake language server for the LSP client's tests (`client.test.ts`):
// LSP over stdio, every message it receives appended to the file named by
// its first argument as one JSON line, and scripted by the documents' text:
//
// - a change whose text holds CRASH makes it exit with code 3;
// - a hover in a document holding SLOW is answered only by a cancel
//   (RequestCancelled);
// - every open and change publishes one diagnostic naming the version;
// - `initialized` logs `window/logMessage` (info: `[certificates] Removed 2
//   expired certificates`), then asks `workspace/configuration` (section
//   `fake`) and says `window/showMessage` with what it was given;
// - a rename renames the document's first word, at the version it has; to
//   the name `unversioned` it answers a `changes` map, which names none, and
//   only once the document has changed again;
// - a change whose text holds APPLY sends `workspace/applyEdit` (a file
//   `made.txt` beside the document created, the change's first line
//   replaced by `applied`) and says the client's answer in
//   `window/showMessage`;
// - references answer two locations (line 1 and line 2 of the document),
//   document symbols a struct holding a method;
// - code actions answer a quick fix with an edit and a command, which
//   `workspace/executeCommand` (`fake.apply`) runs by sending
//   `workspace/applyEdit` (the first line replaced by `commanded`) and
//   answering once the client has;
// - formatting and range formatting answer one edit that inserts
//   `fmt tabSize=<n> insertSpaces=<b>` and the range's first line (0 for
//   the whole document) as a first line: what the client sent is visible;
// - a part's own messages: `fake/echo` answers
//   `{ echo: params }`; `fake/ping` is answered by the notification
//   `fake/pong` with its params, then the request `fake/ask` with them,
//   whose answer it says in `fake/answered`;
// - an inline completion answers `42; // v<version> tab <tabSize>`, with
//   the command `fake.accepted`;
// - with FAKE_FOLDERS=1 in its environment it takes
//   `workspace/didChangeWorkspaceFolders`;
// - with FAKE_INITIALIZE_WAITS_FOR=<file> it answers `initialize` once that
//   file is there;
// - with FAKE_IGNORES_SHUTDOWN=1 it neither answers `shutdown` nor ends at
//   `exit` or the end of its input.
import { Buffer } from "node:buffer";
import { appendFileSync, existsSync } from "node:fs";
import process from "node:process";
import { setInterval, setTimeout } from "node:timers";

const IGNORES_SHUTDOWN = process.env.FAKE_IGNORES_SHUTDOWN === "1";
if (IGNORES_SHUTDOWN) setInterval(() => undefined, 1000);

const record = process.argv[2];
let buffer = Buffer.alloc(0);
let nextId = 1000;
const texts = new Map();
const versions = new Map();
const slow = new Map();
const waiting = new Map();
/** The renames answered at their document's next change, by its URI. */
const renaming = new Map();

function send(message) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function ask(method, params) {
  const id = nextId++;
  send({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

function diagnose(uri, version) {
  send({
    method: "textDocument/publishDiagnostics",
    params: {
      uri,
      diagnostics: [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 1 },
          },
          severity: 2,
          message: `version ${version}`,
          source: "fake",
          code: 7,
        },
      ],
    },
  });
}

/** Answers `initialize`, once it may (FAKE_INITIALIZE_WAITS_FOR). */
function initialize(message) {
  const waitsFor = process.env.FAKE_INITIALIZE_WAITS_FOR;
  if (waitsFor !== undefined && !existsSync(waitsFor)) {
    setTimeout(() => initialize(message), 20);
    return;
  }
  const { id } = message;
  send({
    id,
    result: {
      capabilities: {
        textDocumentSync: {
          openClose: true,
          change: 2,
          save: { includeText: false },
        },
        hoverProvider: true,
        definitionProvider: true,
        renameProvider: { prepareProvider: true },
        completionProvider: { triggerCharacters: ["."] },
        semanticTokensProvider: {
          legend: {
            tokenTypes: ["variable", "weird", "function"],
            tokenModifiers: ["readonly"],
          },
          full: true,
        },
        signatureHelpProvider: {
          triggerCharacters: ["("],
          retriggerCharacters: [","],
        },
        referencesProvider: true,
        documentSymbolProvider: true,
        codeActionProvider: true,
        executeCommandProvider: { commands: ["fake.apply"] },
        documentFormattingProvider: true,
        documentRangeFormattingProvider: true,
        inlineCompletionProvider: {},
        ...(process.env.FAKE_FOLDERS === "1"
          ? {
              workspace: {
                workspaceFolders: { changeNotifications: true },
              },
            }
          : {}),
      },
    },
  });
}

function handle(message) {
  if (record) appendFileSync(record, `${JSON.stringify(message)}\n`);
  const { id, method, params } = message;
  if (method === undefined) {
    waiting.get(id)?.(message.result);
    waiting.delete(id);
    return;
  }
  switch (method) {
    case "initialize":
      initialize(message);
      return;
    case "initialized":
      // A log line, as servers send them at their start: the trace's alone.
      send({
        method: "window/logMessage",
        params: {
          type: 3,
          message: "[certificates] Removed 2 expired certificates",
        },
      });
      void ask("workspace/configuration", {
        items: [{ section: "fake" }],
      }).then((answer) =>
        send({
          method: "window/showMessage",
          params: { type: 3, message: `configured ${JSON.stringify(answer)}` },
        }),
      );
      return;
    case "textDocument/didOpen":
      texts.set(params.textDocument.uri, params.textDocument.text);
      versions.set(params.textDocument.uri, params.textDocument.version);
      diagnose(params.textDocument.uri, params.textDocument.version);
      return;
    case "textDocument/didChange": {
      const text = params.contentChanges.map((change) => change.text).join("");
      if (text.includes("CRASH")) {
        process.stderr.write("fake: crashing as asked\n");
        process.exit(3);
      }
      versions.set(params.textDocument.uri, params.textDocument.version);
      renaming.get(params.textDocument.uri)?.();
      renaming.delete(params.textDocument.uri);
      if (text.includes("APPLY")) {
        const { uri, version } = params.textDocument;
        void ask("workspace/applyEdit", {
          label: "fake",
          edit: {
            documentChanges: [
              { kind: "create", uri: uri.replace(/[^/]*$/u, "made.txt") },
              {
                textDocument: { uri, version },
                edits: [
                  {
                    range: {
                      start: { line: 0, character: 0 },
                      end: { line: 1, character: 0 },
                    },
                    newText: "applied\n",
                  },
                ],
              },
            ],
          },
        }).then((answer) =>
          send({
            method: "window/showMessage",
            params: { type: 3, message: `applied ${JSON.stringify(answer)}` },
          }),
        );
      }
      diagnose(params.textDocument.uri, params.textDocument.version);
      return;
    }
    case "textDocument/hover": {
      const text = texts.get(params.textDocument.uri) ?? "";
      if (text.includes("SLOW")) {
        slow.set(id, true);
        return;
      }
      send({
        id,
        result: {
          contents: {
            kind: "markdown",
            value: `hover at ${params.position.line}:${params.position.character}`,
          },
        },
      });
      return;
    }
    case "textDocument/semanticTokens/full":
      // `fakeOne` a function at 0:0, a type DevHub lacks at 0:8, a readonly variable at 0:10.
      send({
        id,
        result: { data: [0, 0, 7, 2, 0, 0, 8, 2, 1, 0, 0, 2, 1, 0, 1] },
      });
      return;
    case "textDocument/signatureHelp":
      // The second argument active after a comma (the trigger says which).
      send({
        id,
        result: {
          signatures: [
            {
              label: "fake(a: int, b: str)",
              documentation: "The fake.",
              parameters: [{ label: "a: int" }, { label: [10, 16] }],
            },
          ],
          activeSignature: 0,
          activeParameter: params.context?.triggerCharacter === "," ? 1 : 0,
        },
      });
      return;
    case "textDocument/definition":
      send({
        id,
        result: [
          {
            uri: process.env.FAKE_DEFINITION_URI ?? params.textDocument.uri,
            range: {
              start: { line: 1, character: 2 },
              end: { line: 1, character: 5 },
            },
          },
        ],
      });
      return;
    case "textDocument/completion": {
      // The word before the position replaced, as a server's textEdit.
      const { line, character } = params.position;
      const text = (texts.get(params.textDocument.uri) ?? "").split("\n")[line];
      let start = character;
      while (start > 0 && /\w/u.test(text?.[start - 1] ?? "")) start -= 1;
      const range = {
        start: { line, character: start },
        end: { line, character },
      };
      send({
        id,
        result: {
          isIncomplete: false,
          items: ["fakeOne", "fakeTwo"].map((label) => ({
            label,
            kind: 3,
            detail: `${label}()`,
            textEdit: { range, newText: label },
          })),
        },
      });
      return;
    }
    case "textDocument/rename": {
      const { uri } = params.textDocument;
      const word = /^\w*/u.exec(texts.get(uri) ?? "")[0];
      if (params.newName === "unversioned") {
        const range = {
          start: { line: 0, character: 0 },
          end: { line: 0, character: word.length },
        };
        renaming.set(uri, () =>
          send({
            id,
            result: {
              changes: { [uri]: [{ range, newText: params.newName }] },
            },
          }),
        );
        return;
      }
      send({
        id,
        result: {
          documentChanges: [
            {
              textDocument: { uri, version: versions.get(uri) ?? null },
              edits: [
                {
                  range: {
                    start: { line: 0, character: 0 },
                    end: { line: 0, character: word.length },
                  },
                  newText: params.newName,
                },
              ],
            },
          ],
        },
      });
      return;
    }
    case "textDocument/references":
      send({
        id,
        result: [0, 1].map((line) => ({
          uri: params.textDocument.uri,
          range: {
            start: { line, character: 0 },
            end: { line, character: 1 },
          },
        })),
      });
      return;
    case "textDocument/documentSymbol": {
      const at = (line) => ({
        start: { line, character: 0 },
        end: { line, character: 3 },
      });
      send({
        id,
        result: [
          {
            name: "Fake",
            kind: 23,
            range: at(0),
            selectionRange: at(0),
            children: [
              { name: "run", kind: 6, range: at(1), selectionRange: at(1) },
            ],
          },
        ],
      });
      return;
    }
    case "textDocument/codeAction": {
      const { uri } = params.textDocument;
      send({
        id,
        result: [
          {
            title: "Fix it",
            kind: "quickfix",
            isPreferred: true,
            edit: {
              changes: {
                [uri]: [{ range: params.range, newText: "fixed" }],
              },
            },
            command: { title: "Run", command: "fake.apply", arguments: [uri] },
          },
        ],
      });
      return;
    }
    case "workspace/executeCommand": {
      const [uri] = params.arguments ?? [];
      void ask("workspace/applyEdit", {
        label: "fake command",
        edit: {
          documentChanges: [
            {
              textDocument: { uri, version: versions.get(uri) ?? null },
              edits: [
                {
                  range: {
                    start: { line: 0, character: 0 },
                    end: { line: 0, character: 1 },
                  },
                  newText: "commanded",
                },
              ],
            },
          ],
        },
      }).then(() => send({ id, result: null }));
      return;
    }
    case "textDocument/formatting":
    case "textDocument/rangeFormatting": {
      const first = params.range?.start.line ?? 0;
      send({
        id,
        result: [
          {
            range: {
              start: { line: first, character: 0 },
              end: { line: first, character: 0 },
            },
            newText: `fmt tabSize=${params.options.tabSize} insertSpaces=${params.options.insertSpaces}\n`,
          },
        ],
      });
      return;
    }
    case "textDocument/inlineCompletion":
      send({
        id,
        result: {
          items: [
            {
              insertText: `42; // v${params.textDocument.version} tab ${params.formattingOptions.tabSize}`,
              command: { title: "", command: "fake.accepted", arguments: [1] },
            },
          ],
        },
      });
      return;
    case "fake/echo":
      send({ id, result: { echo: params ?? null } });
      return;
    case "fake/ping":
      send({ method: "fake/pong", params });
      void ask("fake/ask", params).then((answer) =>
        send({ method: "fake/answered", params: { answer } }),
      );
      return;
    case "$/cancelRequest":
      if (slow.delete(params.id))
        send({ id: params.id, error: { code: -32800, message: "cancelled" } });
      return;
    case "shutdown":
      if (IGNORES_SHUTDOWN) return;
      send({ id, result: null });
      return;
    case "exit":
      if (IGNORES_SHUTDOWN) return;
      process.exit(0);
      return;
    default:
      if (id !== undefined) send({ id, result: null });
  }
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = Number(
      /Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())[1],
    );
    if (buffer.length < end + 4 + length) return;
    const body = buffer.subarray(end + 4, end + 4 + length).toString();
    buffer = buffer.subarray(end + 4 + length);
    handle(JSON.parse(body));
  }
});
process.stdin.on("end", () => process.exit(0));
