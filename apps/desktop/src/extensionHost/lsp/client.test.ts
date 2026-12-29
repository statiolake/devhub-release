/**
 * The LSP client against a fake server over stdio (`fixtures/fakeServer.mjs`):
 * initialize, sync in order, a request cancelled, a crash and restart, the
 * rule's limit, paths mapped through a container's mounts, the idle stop,
 * server → client requests, `:lsp`'s requests, and a program not found.
 */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import type { WorkspaceId } from "../../model/ids.js";
import { aHostedServer } from "../../model/hostedServer.testKit.js";
import type { HostedServer } from "../../model/hostedServer.js";
import { lacksProgram, needs } from "../../model/needs.testKit.js";
import type { LspStanding } from "../../model/languageServerStanding.js";
import {
  isFileOperation,
  type RequestAt,
  type RequestFeature,
} from "../../model/languageRequests.js";
import type { JsonValue } from "../../model/jsonValue.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  RpcPeer,
  type HostConfiguration,
  type LspApplyEdit,
  type LspDocStanding,
  type ProgramRefused,
  type LspServerFailure,
  type RpcChannel,
  type RpcMessage,
  type RpcNotifications,
} from "../../ipc/extensionHost.js";
import { LspClient, type LspClientOptions } from "./client.js";
import { rootOf } from "./roots.js";
import { pathToUri } from "./convert.js";
import { absolutePath, FALLBACK_PATH, resolveProgram } from "./program.js";
import {
  INITIALIZE_LATE_MS,
  NEVER_CONGESTED,
  type Outbound,
} from "./server.js";
import { WriteGate } from "./writeGate.js";

const FAKE = fileURLToPath(new URL("fixtures/fakeServer.mjs", import.meta.url));

/** Two ends of a port, each message through JSON as on every port of the mesh. */
function pair(): { a: RpcChannel; b: RpcChannel } {
  interface End {
    onMessage?: (message: unknown) => void;
    onClose?: () => void;
    open: boolean;
  }
  const ends: [End, End] = [{ open: true }, { open: true }];
  const end = (one: End): void => {
    if (!one.open) return;
    one.open = false;
    one.onClose?.();
  };
  const channel = (self: End, other: End): RpcChannel => ({
    post: (message: RpcMessage) => {
      const copy = JSON.parse(JSON.stringify(message)) as unknown;
      queueMicrotask(() => {
        if (other.open) other.onMessage?.(copy);
      });
    },
    listen: (onMessage, onClose) => {
      self.onMessage = onMessage;
      self.onClose = onClose;
    },
    close: () => {
      end(self);
      end(other);
    },
  });
  return { a: channel(ends[0], ends[1]), b: channel(ends[1], ends[0]) };
}

let dirs: string[] = [];
let clients: LspClient[] = [];

afterEach(() => {
  for (const client of clients) client.dispose();
  clients = [];
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "devhub-lsp-")));
  dirs.push(dir);
  return dir;
}

function fakeConfig(
  record: string,
  extra: Partial<HostedServer> = {},
): HostedServer {
  return aHostedServer({
    name: "fake",
    source: { kind: "settings" },
    command: [process.execPath, FAKE, record],
    languages: ["rust"],
    rootMarkers: ["Cargo.toml"],
    settings: { fake: { answer: 42 } },
    ...extra,
  });
}

interface Heard {
  readonly method: keyof RpcNotifications;
  readonly params: unknown;
}

function setup(
  configuration: HostConfiguration,
  options: {
    env?: NodeJS.ProcessEnv;
    outbound?: Outbound;
    checkProgram?: LspClientOptions["checkProgram"];
  } = {},
) {
  const logs: string[] = [];
  const failing: (readonly LspServerFailure[])[] = [];
  const wanted: (readonly string[])[] = [];
  const client = new LspClient({
    configuration: Promise.resolve(configuration),
    outbound: options.outbound ?? NEVER_CONGESTED,
    now: () => 0,
    env: options.env ?? process.env,
    log: (level, text) => logs.push(`${level}: ${text}`),
    checkProgram: options.checkProgram ?? (async () => undefined),
    failing: (failures) => failing.push(failures),
    wanted: (servers) => wanted.push(servers),
  });
  clients.push(client);
  const { a, b } = pair();
  const anomalies: string[] = [];
  const host = new RpcPeer(a, {
    name: "host",
    anomaly: (text) => anomalies.push(text),
  });
  client.attachPage(host);
  const page = new RpcPeer(b, {
    name: "page",
    anomaly: (text) => anomalies.push(text),
  });
  const heard: Heard[] = [];
  for (const method of [
    "lsp/serversChanged",
    "lsp/provides",
    "lsp/diagnostics",
    "lsp/message",
    "lsp/progress",
    "lsp/standing",
  ] as const) {
    page.on(method, (params) => heard.push({ method, params }));
  }
  // The page's edit applier: each edit kept, applied.
  const edits: LspApplyEdit[] = [];
  page.handle("lsp/applyEdit", (edit) => {
    edits.push(edit);
    return { applied: true };
  });
  return { client, page, heard, logs, anomalies, edits, failing, wanted };
}

/** Main's answer that a program may not run, no folder's trust being why. */
const refusal = (why: string): ProgramRefused => ({
  kind: "refused",
  reason: why,
});

/** How server `name` stands for document `doc`, as the page was last told (`lsp/standing`). */
function standing(
  heard: readonly Heard[],
  doc: number,
  name: string,
): LspStanding | undefined {
  const told = heard
    .filter((h) => h.method === "lsp/standing")
    .map((h) => h.params as LspDocStanding)
    .filter((one) => one.doc === doc)
    .at(-1);
  return told?.servers.find((one) => one.name === name);
}

/**
 * A message the fake server recorded: JSON read back, its params walked by
 * the assertions as the server sent them.
 */
interface Recorded {
  readonly method?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON the assertions walk freely
  readonly params?: any;
}

function recorded(file: string): Recorded[] {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Recorded);
  } catch {
    return [];
  }
}

function project(): { dir: string; file: string; record: string } {
  const dir = scratch();
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "Cargo.toml"), "");
  return {
    dir,
    file: join(dir, "src", "main.rs"),
    record: join(dir, "record.jsonl"),
  };
}

/** A server starts and answers by the clock of a loaded machine (the full suite), not vitest's 1 s. */
const SLOW = { timeout: 20_000 };

describe("the LSP client", () => {
  it("lists its servers idle, starts one at its first document, and syncs in order", async () => {
    const { dir, file, record } = project();
    const { page, heard } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
      mounts: null,
      workspaceSettings: {},
    });
    expect((await page.request("lsp/servers", null)).servers).toEqual([
      { name: "fake", languages: ["rust"], from: "settings", state: "idle" },
    ]);
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "fn main() {}\n",
      eol: "\n",
    });
    // Changes while it starts are in the text it is opened with; these
    // come once it runs.
    await expect
      .poll(() => heard.some((h) => h.method === "lsp/provides"), SLOW)
      .toBe(true);
    page.notify("doc/change", {
      doc: 1,
      version: 2,
      changes: [
        {
          range: {
            startLineNumber: 1,
            startColumn: 4,
            endLineNumber: 1,
            endColumn: 8,
          },
          text: "start",
        },
      ],
    });
    page.notify("doc/change", {
      doc: 1,
      version: 3,
      changes: [{ text: "fn other() {}\n" }],
    });
    page.notify("doc/save", { doc: 1 });
    await expect
      .poll(
        () =>
          recorded(record)
            .map((m) => m.method)
            .filter((m) => m !== undefined),
        SLOW,
      )
      .toEqual([
        "initialize",
        "initialized",
        "workspace/didChangeConfiguration",
        "textDocument/didOpen",
        "textDocument/didChange",
        "textDocument/didChange",
        "textDocument/didSave",
      ]);
    // The answer to its workspace/configuration, wherever it fell.
    const messages = recorded(record).filter((m) => m.method !== undefined);
    // (The answer is recorded when the server reads it, which need not be
    // before its last notification above.)
    await expect
      .poll(() => recorded(record).find((m) => m.method === undefined), SLOW)
      .toMatchObject({ result: [{ answer: 42 }] });
    const init = messages[0]!.params;
    expect(init.rootUri).toBe(pathToUri(dir));
    expect(init.capabilities.general.positionEncodings).toEqual(["utf-16"]);
    expect(
      init.capabilities.textDocument.completion.completionItem.snippetSupport,
    ).toBe(false);
    expect(messages[3]!.params.textDocument).toMatchObject({
      uri: pathToUri(file),
      languageId: "rust",
      version: 1,
    });
    expect(messages[4]!.params).toEqual({
      textDocument: { uri: pathToUri(file), version: 2 },
      contentChanges: [
        {
          range: {
            start: { line: 0, character: 3 },
            end: { line: 0, character: 7 },
          },
          text: "start",
        },
      ],
    });
    expect(messages[5]!.params.textDocument.version).toBe(3);
    // `window/showMessage` is shown, by its level; `window/logMessage` (the
    // fake logs one before) never is: it is the trace's.
    await expect
      .poll(
        () =>
          heard.filter((h) => h.method === "lsp/message").map((h) => h.params),
        SLOW,
      )
      .toEqual([
        {
          server: "fake",
          severity: "info",
          text: 'configured [{"answer":42}]',
        },
      ]);
    await expect
      .poll(
        () => heard.filter((h) => h.method === "lsp/provides").at(-1)?.params,
        SLOW,
      )
      .toEqual({
        doc: 1,
        servers: [
          {
            name: "fake",
            features: expect.arrayContaining([
              "diagnostics",
              "hover",
              "definition",
              "rename",
              "prepareRename",
              "completion",
            ]) as unknown,
            triggers: { completion: ["."], signatureHelp: ["(", ","] },
          },
        ],
      });
    await expect
      .poll(
        () =>
          heard.filter((h) => h.method === "lsp/diagnostics").at(-1)?.params,
        SLOW,
      )
      .toEqual({
        doc: 1,
        server: "fake",
        diagnostics: [
          {
            range: {
              startLineNumber: 1,
              startColumn: 1,
              endLineNumber: 1,
              endColumn: 2,
            },
            severity: "warning",
            message: "version 3",
            source: "fake",
            code: "7",
          },
        ],
      });
    expect((await page.request("lsp/servers", null)).servers[0]!.state).toBe(
      "running",
    );
    const hover = await page.request("lsp/request", {
      doc: 1,
      server: "fake",
      feature: "hover",
      at: { pos: { lineNumber: 1, column: 4 } },
      token: 1,
    });
    expect(hover).toEqual({ markdown: "hover at 0:3" });
    // Semantic tokens: re-encoded in DevHub's legend, the type it
    // lacks dropped (`function` is 12, `variable` 8, `readonly` bit 0).
    expect(
      await page.request("lsp/request", {
        doc: 1,
        server: "fake",
        feature: "semanticTokens",
        at: {},
        token: 21,
      }),
    ).toEqual({
      resultId: expect.any(String) as string,
      data: [0, 0, 7, 12, 0, 0, 10, 1, 8, 1],
    });
    // Signature help: the label, the active parameter, and the
    // trigger characters (`,` is `retriggerCharacters`) in the provides.
    expect(
      (
        heard.filter((h) => h.method === "lsp/provides").at(-1)?.params as
          | { servers: { triggers?: { signatureHelp?: string[] } }[] }
          | undefined
      )?.servers[0]?.triggers?.signatureHelp,
    ).toEqual(["(", ","]);
    expect(
      await page.request("lsp/request", {
        doc: 1,
        server: "fake",
        feature: "signatureHelp",
        at: { pos: { lineNumber: 1, column: 6 }, trigger: "," },
        token: 20,
      }),
    ).toEqual({
      signatures: [
        {
          label: "fake(a: int, b: str)",
          documentation: "The fake.",
          parameters: [{ label: "a: int" }, { label: [10, 16] }],
        },
      ],
      active: 0,
      activeParameter: 1,
    });
    // Completion: the items, each replacing the word before the
    // position, as the host read the opened text.
    const completion = await page.request("lsp/request", {
      doc: 1,
      server: "fake",
      feature: "completion",
      at: { pos: { lineNumber: 1, column: 6 }, trigger: "." },
      token: 2,
    });
    expect(completion).toMatchObject({
      incomplete: false,
      items: [
        {
          label: "fakeOne",
          kind: "function",
          detail: "fakeOne()",
          insertText: "fakeOne",
          range: {
            startLineNumber: 1,
            startColumn: 4,
            endLineNumber: 1,
            endColumn: 6,
          },
        },
        { label: "fakeTwo" },
      ],
    });
    // prepareRename's placeholder, read from the host's copy of the text.
    const info = await page.request("lsp/info", null);
    expect(info.instances).toMatchObject([
      {
        name: "fake",
        root: dir,
        state: "running",
        documents: [file],
        restarts: 0,
      },
    ]);
    // Its process, in its trace whatever the level.
    const { streams } = await page.request("lsp/trace/read", null);
    expect(
      streams
        .find((one) => one.server === "fake")
        ?.entries.some((one) => one.text?.startsWith("started:") === true),
    ).toBe(true);
  });

  it("cancels a request the page let go of", async () => {
    const { dir, file, record } = project();
    const { page, heard } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
      mounts: null,
      workspaceSettings: {},
    });
    page.notify("doc/open", {
      doc: 7,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "SLOW\n",
      eol: "\n",
    });
    await expect
      .poll(() => heard.some((h) => h.method === "lsp/provides"), SLOW)
      .toBe(true);
    const answer = page.request("lsp/request", {
      doc: 7,
      server: "fake",
      feature: "hover",
      at: { pos: { lineNumber: 1, column: 1 } },
      token: 9,
    });
    await expect
      .poll(
        () => recorded(record).some((m) => m.method === "textDocument/hover"),
        SLOW,
      )
      .toBe(true);
    page.notify("lsp/cancel", { token: 9 });
    await expect(answer).rejects.toMatchObject({ code: -32800 });
    const hoverId = (
      recorded(record).find((m) => m.method === "textDocument/hover") as {
        id: number;
      }
    ).id;
    expect(
      recorded(record).find((m) => m.method === "$/cancelRequest")?.params,
    ).toEqual({
      id: hoverId,
    });
  });

  it("starts a server that crashed again, its documents reopened as they are now, then leaves it failed past the rule", async () => {
    const { dir, file, record } = project();
    const { page, heard } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
      mounts: null,
      workspaceSettings: {},
    });
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "one\n",
      eol: "\n",
    });
    await expect
      .poll(() => heard.some((h) => h.method === "lsp/provides"), SLOW)
      .toBe(true);
    let version = 1;
    const opens = () =>
      recorded(record).filter((m) => m.method === "textDocument/didOpen");
    for (let crash = 1; crash <= 5; crash++) {
      page.notify("doc/change", {
        doc: 1,
        version: ++version,
        changes: [{ text: `CRASH ${crash}\n` }],
      });
      await expect.poll(() => opens().length, SLOW).toBe(crash + 1);
      expect(opens().at(-1)!.params.textDocument).toMatchObject({
        version,
        text: `CRASH ${crash}\n`,
      });
    }
    const info = await page.request("lsp/info", null);
    expect(info.instances[0]).toMatchObject({ restarts: 5 });
    // The sixth in the window is past the rule.
    page.notify("doc/change", {
      doc: 1,
      version: ++version,
      changes: [{ text: "CRASH 6\n" }],
    });
    await expect
      .poll(
        async () => (await page.request("lsp/servers", null)).servers[0],
        SLOW,
      )
      .toMatchObject({
        state: "failed",
        message: expect.stringContaining("fake: crashing as asked") as unknown,
      });
    expect(
      heard.filter((h) => h.method === "lsp/provides").at(-1)?.params,
    ).toEqual({
      doc: 1,
      servers: [],
    });
    // `:lsp restart` tries it again.
    await page.request("lsp/restart", { server: "fake" });
    await expect
      .poll(
        async () => (await page.request("lsp/servers", null)).servers[0]?.state,
        SLOW,
      )
      .toBe("running");
  });

  it("answers a rename with the page's version, and gives a server's applyEdit to the page in the core's shape", async () => {
    const { dir, file, record } = project();
    const { page, heard, edits } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
      mounts: null,
      workspaceSettings: {},
    });
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 7,
      text: "main x\n",
      eol: "\n",
    });
    await expect
      .poll(() => heard.some((h) => h.method === "lsp/provides"), SLOW)
      .toBe(true);
    const line = (from: number, to: number) => ({
      startLineNumber: 1,
      startColumn: from,
      endLineNumber: 1,
      endColumn: to,
    });
    expect(
      await page.request("lsp/request", {
        doc: 1,
        server: "fake",
        feature: "rename",
        at: { pos: { lineNumber: 1, column: 1 }, newName: "start" },
        token: 1,
      }),
    ).toEqual([
      {
        file: { on: "machine", path: file },
        version: 7,
        edits: [{ range: line(1, 5), text: "start" }],
      },
    ]);
    page.notify("doc/change", {
      doc: 1,
      version: 8,
      changes: [{ text: "APPLY\n" }],
    });
    await expect
      .poll(
        () =>
          heard.find(
            (h) =>
              h.method === "lsp/message" &&
              String((h.params as { text: string }).text).startsWith("applied"),
          )?.params,
        SLOW,
      )
      .toMatchObject({ text: 'applied {"applied":true}' });
    expect(edits).toEqual([
      {
        server: "fake",
        label: "fake",
        edit: [
          {
            kind: "create",
            file: { on: "machine", path: join(file, "..", "made.txt") },
          },
          {
            file: { on: "machine", path: file },
            version: 8,
            edits: [
              {
                range: {
                  startLineNumber: 1,
                  startColumn: 1,
                  endLineNumber: 2,
                  endColumn: 1,
                },
                text: "applied\n",
              },
            ],
          },
        ],
      },
    ]);
  });

  it("names the version a rename was asked at where the server's answer names none, whatever was typed before it came", async () => {
    const { dir, file, record } = project();
    const { page, heard } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
      mounts: null,
      workspaceSettings: {},
    });
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 7,
      text: "main x\n",
      eol: "\n",
    });
    await expect
      .poll(() => heard.some((h) => h.method === "lsp/provides"), SLOW)
      .toBe(true);
    const renamed = page.request("lsp/request", {
      doc: 1,
      server: "fake",
      feature: "rename",
      at: { pos: { lineNumber: 1, column: 1 }, newName: "unversioned" },
      token: 1,
    });
    page.notify("doc/change", {
      doc: 1,
      version: 8,
      changes: [{ text: "// typed\nmain x\n" }],
    });
    expect(await renamed).toMatchObject([
      { file: { on: "machine", path: file }, version: 7 },
    ]);
  });

  it("answers references, symbols, formatting and code actions, and a command runs while the server's own edit is applied", async () => {
    const { dir, file, record } = project();
    const { page, heard, edits } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
      mounts: null,
      workspaceSettings: {},
    });
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "main x\nfn run\n",
      eol: "\n",
    });
    await expect
      .poll(() => heard.some((h) => h.method === "lsp/provides"), SLOW)
      .toBe(true);
    const ask = <F extends RequestFeature>(
      feature: F,
      at: RequestAt<F>,
      token: number,
    ) =>
      page.request("lsp/request", {
        doc: 1,
        server: "fake",
        feature,
        at,
        token,
      });
    const references = await ask(
      "references",
      { pos: { lineNumber: 1, column: 1 } },
      1,
    );
    expect(references.map((one) => one.range.startLineNumber)).toEqual([1, 2]);
    expect(references[0].file).toEqual({ on: "machine", path: file });
    const symbols = await ask("documentSymbol", {}, 2);
    expect(symbols[0].name).toBe("Fake");
    expect(symbols[0].kind).toBe("struct");
    expect(symbols[0].children?.[0]).toMatchObject({
      name: "run",
      kind: "method",
    });
    const range = {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 5,
    };
    const actions = await ask("codeAction", { range }, 3);
    expect(actions[0]).toMatchObject({ title: "Fix it", preferred: true });
    expect(actions[0].edit).toMatchObject([{ edits: [{ text: "fixed" }] }]);
    // Formatting is sent the page's indent options, as given.
    const fmt = await ask(
      "rangeFormatting",
      { range, tabSize: 2, insertSpaces: false },
      5,
    );
    expect(fmt[0].text).toBe("fmt tabSize=2 insertSpaces=false\n");
    const whole = await ask(
      "formatting",
      { tabSize: 8, insertSpaces: true },
      6,
    );
    expect(whole[0].text).toBe("fmt tabSize=8 insertSpaces=true\n");
    // The command's result waits for the client's answer to the server's own edit.
    expect(
      await ask(
        "executeCommand",
        { server: "fake", command: actions[0].command! },
        4,
      ),
    ).toBeNull();
    expect(edits).toHaveLength(1);
    expect(edits[0].label).toBe("fake command");
  });

  it("maps paths through a container's mounts both ways", async () => {
    const machine = scratch();
    const container = project();
    const file = join(machine, "src", "main.rs");
    const outside = "/usr/lib/rustlib/src/lib.rs";
    const { page, heard } = setup(
      {
        folder: machine,
        servers: [fakeConfig(container.record)],
        mounts: [{ type: "bind", source: machine, destination: container.dir }],
        workspaceSettings: {},
      },
      { env: { ...process.env, FAKE_DEFINITION_URI: pathToUri(outside) } },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    // Not in any mount: not sent, and said.
    page.notify("doc/open", {
      doc: 2,
      file: { on: "machine", path: "/elsewhere/a.rs" },
      language: "rust",
      version: 1,
      text: "y\n",
      eol: "\n",
    });
    await expect
      .poll(() => heard.some((h) => h.method === "lsp/provides"), SLOW)
      .toBe(true);
    // The server records the didOpen when it reads it, which may be after
    // the page heard what it provides: poll.
    await expect
      .poll(
        () =>
          recorded(container.record).find(
            (m) => m.method === "textDocument/didOpen",
          )?.params.textDocument.uri as unknown,
        SLOW,
      )
      .toBe(pathToUri(container.file));
    // Its root is the marker's folder, inside the container.
    expect(recorded(container.record)[0]!.params.rootUri).toBe(
      pathToUri(container.dir),
    );
    // Said as how its servers stand for it, as long as it is open: not a
    // notice at its open, then silence.
    await expect
      .poll(() => standing(heard, 2, "fake"), SLOW)
      .toEqual({
        name: "fake",
        state: "none",
        reason:
          "/elsewhere/a.rs はコンテナのどのマウントにもないため、コンテナの言語サーバーには渡せません",
      });
    // No notice: the fake server's own `configured …` message alone.
    expect(
      heard
        .filter((h) => h.method === "lsp/message")
        .every((h) =>
          (h.params as { text: string }).text.startsWith("configured "),
        ),
    ).toBe(true);
    expect(
      await page.request("lsp/request", {
        doc: 1,
        server: "fake",
        feature: "definition",
        at: { pos: { lineNumber: 1, column: 1 } },
        token: 1,
      }),
    ).toEqual([
      {
        file: { on: "toolchain", path: outside },
        range: {
          startLineNumber: 2,
          startColumn: 3,
          endLineNumber: 2,
          endColumn: 6,
        },
      },
    ]);
  });

  it("stops its servers when the Workspace is inactive, keeps the documents, and gives them again with diagnostics when it is active (decision 16)", async () => {
    const { dir, file, record } = project();
    const { client, page, heard } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
      mounts: null,
      workspaceSettings: {},
    });
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    const diagnostics = () =>
      heard.filter(
        (h) =>
          h.method === "lsp/diagnostics" &&
          (h.params as { diagnostics: unknown[] }).diagnostics.length > 0,
      ).length;
    await expect.poll(diagnostics, SLOW).toBe(1);
    // A document closed does not stop it: only inactivity does.
    client.suspend();
    await expect
      .poll(
        () =>
          recorded(record)
            .map((m) => m.method)
            .filter((m) => m === "shutdown" || m === "exit"),
        SLOW,
      )
      .toEqual(["shutdown", "exit"]);
    await expect
      .poll(
        async () => (await page.request("lsp/servers", null)).servers[0]?.state,
        SLOW,
      )
      .toBe("idle");
    // Its documents are told why it is not serving them.
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toMatchObject({
        state: "stopped",
        reason:
          "ワークスペースが非アクティブなので止めています。アクティブになると起動し直します",
      });
    client.resume();
    await expect
      .poll(
        () => recorded(record).filter((m) => m.method === "initialize").length,
        SLOW,
      )
      .toBe(2);
    await expect
      .poll(
        () =>
          recorded(record)
            .filter((m) => m.method === "textDocument/didOpen")
            .map((m) => m.params.textDocument.text as string),
        SLOW,
      )
      .toEqual(["x\n", "x\n"]);
    await expect.poll(diagnostics, SLOW).toBe(2);
    await expect
      .poll(() => standing(heard, 1, "fake")?.state, SLOW)
      .toBe("running");
  });

  it("starts no server on a change of the settings while the Workspace is inactive, and one process once it is active", async () => {
    const { dir, file, record } = project();
    const { client, page } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
      mounts: null,
      workspaceSettings: {},
    });
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    const state = async () =>
      (await page.request("lsp/servers", null)).servers[0]?.state;
    const started = () =>
      recorded(record).filter((m) => m.method === "initialize").length;
    await expect.poll(state, SLOW).toBe("running");
    client.suspend();
    await expect.poll(state, SLOW).toBe("idle");
    client.setWorkspaceSettings({ fake: { a: 1 } }, true);
    await page.request("lsp/restart", { server: null });
    expect(await state()).toBe("idle");
    client.resume();
    await expect.poll(state, SLOW).toBe("running");
    expect(started()).toBe(2);
    // Two restarts at once wait for one stop, and make one process.
    await Promise.all([
      page.request("lsp/restart", { server: null }),
      page.request("lsp/restart", { server: null }),
    ]);
    await expect.poll(state, SLOW).toBe("running");
    expect(started()).toBe(3);
  });

  it("shows a server that does not come back as failed, with why", async () => {
    const { dir, file, record } = project();
    const node = join(dir, "node");
    symlinkSync(process.execPath, node);
    const { client, page } = setup({
      folder: dir,
      servers: [fakeConfig(record, { command: [node, FAKE, record] })],
      mounts: null,
      workspaceSettings: {},
    });
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    const state = async () =>
      (await page.request("lsp/servers", null)).servers[0];
    await expect.poll(async () => (await state())?.state, SLOW).toBe("running");
    client.suspend();
    await expect.poll(async () => (await state())?.state, SLOW).toBe("idle");
    rmSync(node);
    client.resume();
    await expect.poll(async () => (await state())?.state, SLOW).toBe("failed");
    expect((await state())?.message).toContain(node);
  });

  it("stops a server by name with :lsp stop, and refuses a name it does not have", async () => {
    const { dir, file, record } = project();
    const { page, heard } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
      mounts: null,
      workspaceSettings: {},
    });
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    await expect
      .poll(
        async () => (await page.request("lsp/servers", null)).servers[0]?.state,
        SLOW,
      )
      .toBe("running");
    expect(await page.request("lsp/stop", { server: null })).toEqual({
      servers: ["fake"],
    });
    expect((await page.request("lsp/info", null)).instances).toEqual([]);
    // Its open document is told it was stopped, and how to start it again.
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toEqual({
        name: "fake",
        state: "stopped",
        reason:
          ":lsp stop で止めました。:lsp restart か、この言語の文書を開くと起動し直します",
      });
    await expect(page.request("lsp/stop", { server: "nope" })).rejects.toThrow(
      "no server is named nope here",
    );
    // :lsp restart starts it again for the document it had.
    expect(await page.request("lsp/restart", { server: "fake" })).toEqual({
      servers: ["fake"],
    });
    await expect
      .poll(() => standing(heard, 1, "fake")?.state, SLOW)
      .toBe("running");
  });

  it("fails a server whose program is not on PATH, naming the directories searched", async () => {
    const { dir, file } = project();
    const { page, heard, failing } = setup(
      {
        folder: dir,
        servers: [fakeConfig("", { command: ["no-such-language-server"] })],
        mounts: null,
        workspaceSettings: {},
      },
      { env: { PATH: "/nowhere/a:/nowhere/b" } },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    await expect
      .poll(
        async () => (await page.request("lsp/servers", null)).servers[0],
        SLOW,
      )
      .toEqual({
        name: "fake",
        languages: ["rust"],
        from: "settings",
        state: "failed",
        message:
          "fake: プログラム no-such-language-server が PATH にありません（探した場所: /nowhere/a, /nowhere/b）",
      });
    // And so it stands for the document, with why.
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toMatchObject({
        state: "failed",
        reason:
          "fake: プログラム no-such-language-server が PATH にありません（探した場所: /nowhere/a, /nowhere/b）",
      });
    // Main is told once, and again only when it is let go: a restart that
    // fails the same way changes nothing.
    const failed = [
      {
        server: "fake",
        message:
          "fake: プログラム no-such-language-server が PATH にありません（探した場所: /nowhere/a, /nowhere/b）",
        reason: "プログラム no-such-language-server が PATH にありません",
      },
    ];
    expect(failing).toEqual([failed]);
    await page.request("lsp/restart", { server: "fake" });
    await expect
      .poll(() => standing(heard, 1, "fake")?.state, SLOW)
      .toBe("failed");
    expect(failing).toEqual([failed]);
    await page.request("lsp/stop", { server: "fake" });
    expect(failing).toEqual([failed, []]);
  });

  it("tells main nothing of a server main itself keeps from running, but that its file was opened", async () => {
    const { dir, file } = project();
    const { page, heard, failing, wanted } = setup(
      {
        folder: dir,
        servers: [
          fakeConfig("", { unavailable: "its package is not there" }),
          fakeConfig("", { name: "refused" }),
        ],
        mounts: null,
        workspaceSettings: {},
      },
      { checkProgram: async () => refusal("it is another's program") },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    for (const name of ["fake", "refused"])
      await expect
        .poll(() => standing(heard, 1, name)?.state, SLOW)
        .toBe("failed");
    expect(failing).toEqual([]);
    expect(wanted).toEqual([["fake"]]);
  });

  /** A Workspace and another project beside it, `trusted` folders alone allowed. */
  function besides(env: NodeJS.ProcessEnv = {}) {
    const { dir, file, record } = project();
    const other = project();
    for (const root of [dir, other.dir])
      writeFileSync(join(root, "Marker.toml"), "");
    const asked: string[] = [];
    const trusted = new Set([dir]);
    const made = setup(
      {
        folder: dir,
        servers: [fakeConfig(record, { rootMarkers: ["Marker.toml"] })],
        mounts: null,
        workspaceSettings: {},
      },
      {
        env: { ...process.env, ...env },
        checkProgram: async (_server, root) => {
          asked.push(root);
          return trusted.has(root)
            ? undefined
            : {
                kind: "untrusted",
                reason: `${root} を信頼していないため、起動していません`,
                folder: root,
              };
        },
      },
    );
    const open = (doc: number, path: string) =>
      made.page.notify("doc/open", {
        doc,
        file: { on: "machine", path },
        language: "rust",
        version: 1,
        text: "x\n",
        eol: "\n",
      });
    /** Where the definition asked of document `doc` is: `FAKE_DEFINITION_URI`. */
    const definition = (doc: number, token: number) =>
      made.page.request("lsp/request", {
        doc,
        server: "fake",
        feature: "definition",
        at: { pos: { lineNumber: 1, column: 1 } },
        token,
      });
    return {
      ...made,
      dir,
      file,
      record,
      other,
      asked,
      trusted,
      open,
      definition,
    };
  }

  it("waits, failing nothing, for the trust of the other repository a server would start for, and starts by itself once it has it", async () => {
    const { client, heard, failing, dir, file, other, asked, trusted, open } =
      besides();
    open(1, file);
    open(2, other.file);
    await expect
      .poll(() => standing(heard, 1, "fake")?.state, SLOW)
      .toBe("running");
    await expect
      .poll(() => standing(heard, 2, "fake"), SLOW)
      .toMatchObject({
        state: "untrusted",
        reason: `${other.dir} を信頼していないため、起動していません`,
        folder: other.dir,
      });
    expect(asked).toEqual([dir, other.dir]);
    trusted.add(other.dir);
    client.recheck();
    await expect
      .poll(() => standing(heard, 2, "fake")?.state, SLOW)
      .toBe("running");
    // Taken back: it waits again, stopped.
    trusted.delete(other.dir);
    client.recheck();
    await expect
      .poll(() => standing(heard, 2, "fake")?.state, SLOW)
      .toBe("untrusted");
    expect(standing(heard, 1, "fake")?.state).toBe("running");
    expect(failing.flat()).toEqual([]);
  });

  it("gives a file outside the folder that a server named to that server, and starts none for it", async () => {
    const outside = project();
    const { page, heard, dir, file, asked, open, definition } = besides({
      FAKE_DEFINITION_URI: pathToUri(outside.file),
    });
    writeFileSync(join(outside.dir, "Marker.toml"), "");
    open(1, file);
    await expect
      .poll(() => standing(heard, 1, "fake")?.state, SLOW)
      .toBe("running");
    // Open before anything named it: it waits for its own repository's trust.
    open(2, outside.file);
    await expect
      .poll(() => standing(heard, 2, "fake")?.state, SLOW)
      .toBe("untrusted");
    await definition(1, 1);
    await expect
      .poll(() => standing(heard, 2, "fake"), SLOW)
      .toMatchObject({ state: "running", root: dir });
    // Opened again, it is that server's from the start.
    page.notify("doc/close", { doc: 2 });
    open(3, outside.file);
    await expect
      .poll(() => standing(heard, 3, "fake"), SLOW)
      .toMatchObject({ state: "running", root: dir });
    expect(asked).toEqual([dir, outside.dir]);
    expect(
      (await page.request("lsp/info", null)).instances.map((one) => one.root),
    ).toEqual([dir]);
  });

  it("starts a server of its own for a project inside the folder, though another server named it", async () => {
    const { dir, file, record } = project();
    const inner = join(dir, "inner");
    mkdirSync(inner);
    writeFileSync(join(inner, "Cargo.toml"), "");
    const innerFile = join(inner, "lib.rs");
    const { page, heard } = setup(
      {
        folder: dir,
        servers: [fakeConfig(record)],
        mounts: null,
        workspaceSettings: {},
      },
      { env: { ...process.env, FAKE_DEFINITION_URI: pathToUri(innerFile) } },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    await expect
      .poll(() => standing(heard, 1, "fake")?.state, SLOW)
      .toBe("running");
    await page.request("lsp/request", {
      doc: 1,
      server: "fake",
      feature: "definition",
      at: { pos: { lineNumber: 1, column: 1 } },
      token: 1,
    });
    page.notify("doc/open", {
      doc: 2,
      file: { on: "machine", path: innerFile },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    await expect
      .poll(() => standing(heard, 2, "fake"), SLOW)
      .toMatchObject({ state: "running", root: inner });
  });

  it("asks again, once spawned, when trust changed while it was asked", async () => {
    const { dir, file, record } = project();
    const answers: ((refused: ProgramRefused | undefined) => void)[] = [];
    const { page, client } = setup(
      {
        folder: dir,
        servers: [fakeConfig(record)],
        mounts: null,
        workspaceSettings: {},
      },
      {
        checkProgram: () =>
          new Promise((resolve) => {
            answers.push(resolve);
          }),
      },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    await expect.poll(() => answers.length, SLOW).toBe(1);
    // The change comes while main's answer is on its way.
    client.recheck();
    answers[0]!(undefined);
    await expect.poll(() => answers.length, SLOW).toBe(2);
    answers[1]!(refusal("its repository's trust was taken back"));
    await expect
      .poll(
        async () =>
          (await page.request("lsp/info", null)).instances[0]?.message,
        SLOW,
      )
      .toBe(
        "fake を停止しました: its repository's trust was taken back (:lsp restart で起動し直すと、もう一度確かめます)",
      );
  });

  it("asks again when it was refused under a trust that changed while it was asked", async () => {
    const { dir, file, record } = project();
    const answers: ((refused: ProgramRefused | undefined) => void)[] = [];
    const { page, client } = setup(
      {
        folder: dir,
        servers: [fakeConfig(record)],
        mounts: null,
        workspaceSettings: {},
      },
      {
        checkProgram: () =>
          new Promise((resolve) => {
            answers.push(resolve);
          }),
      },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    await expect.poll(() => answers.length, SLOW).toBe(1);
    client.recheck();
    answers[0]!(
      refusal("which folders are trusted changed each time it was judged"),
    );
    await expect.poll(() => answers.length, SLOW).toBe(2);
    answers[1]!(undefined);
    await expect
      .poll(
        async () => (await page.request("lsp/info", null)).instances[0]?.state,
        SLOW,
      )
      .toBe("running");
  });

  it("looks for a bare name in PATH's absolute folders only, and fails a relative program", async () => {
    const { dir, file } = project();
    mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
    for (const where of [dir, join(dir, "node_modules", ".bin")]) {
      writeFileSync(join(where, "planted"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(where, "planted"), 0o755);
    }
    // The host's cwd is not the folder; these would be found from it.
    expect(
      resolveProgram("planted", { PATH: `.:./node_modules/.bin:/nowhere/a` }),
    ).toEqual({ kind: "missing", searched: ["/nowhere/a"] });
    const asked: (readonly string[])[] = [];
    const { page } = setup(
      {
        folder: dir,
        servers: [fakeConfig("", { command: ["./node_modules/.bin/planted"] })],
        mounts: null,
        workspaceSettings: {},
      },
      {
        checkProgram: async (_server, _root, argv) => {
          asked.push(argv);
          return undefined;
        },
      },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    await expect
      .poll(
        async () =>
          (await page.request("lsp/info", null)).instances[0]?.message,
        SLOW,
      )
      .toBe(
        "fake: プログラムが相対パスで指定されています。絶対パスか PATH 上の名前で指定してください（./node_modules/.bin/planted が指すプログラムは、言語サーバーが起動する場所によって変わります）",
      );
    expect(asked).toEqual([]);
  });

  it("gives a server a PATH of absolute folders only, so its own #!/usr/bin/env finds nothing in the folder", async () => {
    const { dir, file, record } = project();
    const seen = join(dir, "path.txt");
    const { page } = setup(
      {
        folder: dir,
        servers: [
          fakeConfig(record, {
            command: [
              "/bin/sh",
              "-c",
              `printf %s "$PATH" > "${seen}"; exec "${process.execPath}" "${FAKE}" "${record}"`,
            ],
          }),
        ],
        mounts: null,
        workspaceSettings: {},
      },
      { env: { PATH: ".:./node_modules/.bin:/usr/bin:/bin" } },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    await expect
      .poll(() => (existsSync(seen) ? readFileSync(seen, "utf8") : ""), SLOW)
      .toBe("/usr/bin:/bin");
  });

  it("narrows a PATH the wire's env sets too, and falls back to /usr/bin:/bin when none is left", async () => {
    expect(absolutePath({ PATH: ".:./node_modules/.bin" })["PATH"]).toBe(
      FALLBACK_PATH,
    );
    expect(absolutePath({ PATH: "" })["PATH"]).toBe(FALLBACK_PATH);
    expect(absolutePath({})["PATH"]).toBe(FALLBACK_PATH);
    expect(absolutePath({ PATH: "/opt/bin:bin", HOME: "/h" })).toEqual({
      PATH: "/opt/bin",
      HOME: "/h",
    });
    const { dir, file, record } = project();
    const seen = join(dir, "path.txt");
    const { page } = setup(
      {
        folder: dir,
        servers: [
          fakeConfig(record, {
            command: [
              "/bin/sh",
              "-c",
              `printf %s "$PATH" > "${seen}"; exec "${process.execPath}" "${FAKE}" "${record}"`,
            ],
            // The server's own env (a part's ${node}'s, or its
            // resolveLaunch's) sets PATH over the host's.
            env: { PATH: "./node_modules/.bin:/opt/tool/bin" },
          }),
        ],
        mounts: null,
        workspaceSettings: {},
      },
      { env: { PATH: "/usr/bin:/bin" } },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    await expect
      .poll(() => (existsSync(seen) ? readFileSync(seen, "utf8") : ""), SLOW)
      .toBe("/opt/tool/bin");
  });

  it("asks main for the absolute program just before the spawn, does not start one refused, and stops one refused later", async () => {
    const { dir, file, record } = project();
    const asked: { argv: readonly string[]; programs: readonly unknown[] }[] =
      [];
    let refuse: ProgramRefused | undefined = refusal(
      "it is in an untrusted work tree",
    );
    const { page, client } = setup(
      {
        folder: dir,
        servers: [fakeConfig(record, { command: ["node", FAKE, record] })],
        mounts: null,
        workspaceSettings: { ruff: { path: ["/nowhere/ruff"] } },
      },
      {
        checkProgram: async (server, _root, argv, programs) => {
          expect(server).toBe("fake");
          asked.push({ argv, programs });
          return refuse;
        },
      },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    const first = async () =>
      (await page.request("lsp/info", null)).instances[0];
    await expect
      .poll(async () => (await first())?.message, SLOW)
      .toBe(
        "fake を起動しません: it is in an untrusted work tree (:lsp restart で起動し直すと、もう一度確かめます)",
      );
    // The name as found on PATH, an absolute path: the path spawned.
    const node = resolveProgram("node", process.env);
    expect(asked[0]).toEqual({
      argv: [node.kind === "found" ? node.path : "", FAKE, record],
      programs: [{ key: "ruff.path", value: "/nowhere/ruff" }],
    });
    expect(recorded(record)).toEqual([]);
    refuse = undefined;
    await page.request("lsp/restart", { server: "fake" });
    await expect.poll(async () => (await first())?.state, SLOW).toBe("running");
    refuse = refusal("its repository's trust was taken back");
    client.recheck();
    await expect
      .poll(async () => (await first())?.message, SLOW)
      .toBe(
        "fake を停止しました: its repository's trust was taken back (:lsp restart で起動し直すと、もう一度確かめます)",
      );
  });

  it("stops reading a server while the host's way out is full, and reads on once it drains", async () => {
    const { dir, file, record } = project();
    const gate = new WriteGate();
    const { page, heard } = setup(
      {
        folder: dir,
        servers: [fakeConfig(record)],
        mounts: null,
        workspaceSettings: {},
      },
      { outbound: gate },
    );
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    const last = () =>
      (
        heard.filter((h) => h.method === "lsp/diagnostics").at(-1)?.params as
          | { diagnostics: { message: string }[] }
          | undefined
      )?.diagnostics[0]?.message;
    await expect.poll(last, SLOW).toBe("version 1");
    gate.full();
    // The chunk in hand when it filled, or the first after, is read (the
    // reader pauses after a chunk); a later one waits for the drain.
    const change = async (version: number) => {
      page.notify("doc/change", {
        doc: 1,
        version,
        changes: [{ text: `${String(version)}\n` }],
      });
      await expect
        .poll(
          () =>
            recorded(record).filter(
              (m) => m.method === "textDocument/didChange",
            ).length,
          SLOW,
        )
        .toBe(version - 1);
      await new Promise((resolve) => setTimeout(resolve, 200));
    };
    await change(2);
    await change(3);
    expect(["version 1", "version 2"]).toContain(last());
    gate.drained();
    await expect.poll(last, SLOW).toBe("version 3");
  });

  it("gives a part its own server: messages both ways, and its middleware on DevHub's traffic (decision 14)", async () => {
    const { dir, file, record } = project();
    const { client, page, heard } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          source: { kind: "part", extension: "o/ext" },
          rootMarkers: [],
          rootRequired: false,
          disable: [],
        }),
        fakeConfig(record, { name: "theirs", languages: ["python"] }),
      ],
      mounts: null,
      workspaceSettings: {},
    });
    const { a, b } = pair();
    client.attachBroker(new RpcPeer(a, { name: "host", anomaly: () => {} }));
    const broker = new RpcPeer(b, { name: "broker", anomaly: () => {} });
    broker.handle("lsp/part/launch", () => null);
    const message = (method: string, params: JsonValue) => ({
      extension: "o/ext",
      server: "fake",
      method,
      params,
    });
    // Not running yet: refused with its state.
    await expect(
      broker.request("lsp/part/request", message("fake/echo", { a: 1 })),
    ).rejects.toThrow("fake is not running");
    // Another extension's server, and the settings' one, are not reached.
    await expect(
      broker.request("lsp/part/request", {
        ...message("fake/echo", {}),
        extension: "o/other",
      }),
    ).rejects.toThrow("o/other declares no server fake here");
    await expect(
      broker.request("lsp/part/request", {
        ...message("fake/echo", {}),
        server: "theirs",
      }),
    ).rejects.toThrow("declares no server theirs");
    const notified: unknown[] = [];
    broker.on("lsp/part/notification", (one) => notified.push(one));
    const hooked: string[] = [];
    broker.handle("lsp/part/asked", ({ method, params }) => ({
      asked: method,
      with: params,
    }));
    broker.handle("lsp/part/hook", ({ hook, method, params }) => {
      hooked.push(`${hook} ${method}`);
      if (hook === "send" && method === "textDocument/didOpen")
        return {
          ...(params as { textDocument: object }),
          textDocument: {
            ...(params as { textDocument: object }).textDocument,
            text: "hooked\n",
          },
        };
      if (hook === "receive" && method === "textDocument/publishDiagnostics")
        return { ...(params as object), diagnostics: [] };
      if (hook === "send" && method === "textDocument/didChange")
        throw new Error("the part's hook broke");
      return params;
    });
    broker.notify("lsp/part/hooks", {
      extension: "o/ext",
      server: "fake",
      notifications: ["fake/pong", "fake/answered"],
      requests: ["fake/ask"],
      send: ["textDocument/didOpen", "textDocument/didChange", "initialize"],
      receive: ["textDocument/publishDiagnostics", "textDocument/hover"],
      status: null,
      ignored: {},
    });
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
    await expect
      .poll(() => heard.some((h) => h.method === "lsp/provides"), SLOW)
      .toBe(true);
    // `send`: the server was given the hooked text; `initialize` takes no hook.
    await expect
      .poll(
        () =>
          recorded(record).find((m) => m.method === "textDocument/didOpen")
            ?.params.textDocument.text,
        SLOW,
      )
      .toBe("hooked\n");
    // `receive`: DevHub read the diagnostics the hook returned, none.
    await expect
      .poll(
        () =>
          (
            heard.filter((h) => h.method === "lsp/diagnostics").at(-1)
              ?.params as { diagnostics: unknown[] } | undefined
          )?.diagnostics,
        SLOW,
      )
      .toEqual([]);
    expect(hooked).not.toContain("send initialize");
    // A request to it as given, and its answer as it came.
    expect(
      await broker.request("lsp/part/request", message("fake/echo", { a: 1 })),
    ).toEqual({ echo: { a: 1 } });
    // A notification to it; its notification and its request come back.
    broker.notify("lsp/part/notify", message("fake/ping", { n: 2 }));
    await expect
      .poll(() => notified, SLOW)
      .toEqual([
        message("fake/pong", { n: 2 }),
        message("fake/answered", {
          answer: { asked: "fake/ask", with: { n: 2 } },
        }),
      ]);
    // A hooked request's result.
    await page.request("lsp/request", {
      doc: 1,
      server: "fake",
      feature: "hover",
      at: { pos: { lineNumber: 1, column: 1 } },
      token: 1,
    });
    expect(hooked).toContain("receive textDocument/hover");
    // A failing `send` hook on DevHub's notification: sent unhooked, so the
    // server's copy keeps up.
    page.notify("doc/change", {
      doc: 1,
      version: 2,
      changes: [{ text: "z\n" }],
    });
    await expect
      .poll(
        () =>
          recorded(record).filter((m) => m.method === "textDocument/didChange")
            .length,
        SLOW,
      )
      .toBe(1);
    expect(hooked).toContain("send textDocument/didChange");
    // The set taken away: the hooks are not asked any more.
    broker.notify("lsp/part/hooks", {
      extension: "o/ext",
      server: "fake",
      notifications: [],
      requests: [],
      send: [],
      receive: [],
      status: null,
      ignored: {},
    });
    const before = hooked.length;
    page.notify("doc/change", {
      doc: 1,
      version: 3,
      changes: [{ text: "y\n" }],
    });
    await expect
      .poll(
        () =>
          (
            heard.filter((h) => h.method === "lsp/diagnostics").at(-1)
              ?.params as { diagnostics: { message: string }[] } | undefined
          )?.diagnostics[0]?.message,
        SLOW,
      )
      .toBe("version 3");
    expect(hooked.length).toBe(before);
    // A notification the part declares it does not hear, with why: heard,
    // no anomaly, and `:lsp info` says it; one neither heard nor declared
    // is an anomaly still.
    broker.notify("lsp/part/hooks", {
      extension: "o/ext",
      server: "fake",
      notifications: [],
      requests: ["fake/ask"],
      send: [],
      receive: [],
      status: null,
      ignored: { "fake/pong": "a test's reason" },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    broker.notify("lsp/part/notify", message("fake/ping", { n: 3 }));
    const anomalies = async () =>
      (await page.request("lsp/trace/read", null)).streams
        .filter((one) => one.server === "fake")
        .flatMap((one) => one.entries)
        .filter((one) => one.source === "anomaly")
        .map((one) => one.text);
    await expect
      .poll(anomalies, SLOW)
      .toContain("the notification fake/answered, which nothing here hears");
    expect(
      (await anomalies()).filter((one) => one?.includes("fake/pong") === true),
    ).toEqual([]);
    const info = await page.request("lsp/info", null);
    expect(info.servers.find((one) => one.name === "fake")?.ignored).toEqual([
      { method: "fake/pong", reason: "a test's reason" },
    ]);
  });

  // A real server where this machine has one (pyright here); the fake
  // server above is what every machine runs.
  it(
    "drives a real server: pyright's diagnostics, hover, completion and rename",
    {
      timeout: 60_000,
      ...needs(
        lacksProgram("pyright-langserver", "`npm install --global pyright`"),
      ),
    },
    async () => {
      const dir = scratch();
      writeFileSync(join(dir, "pyproject.toml"), "");
      const file = join(dir, "main.py");
      const text =
        'def greet(name: str) -> str:\n    return name\n\nx: int = greet("a")\n';
      writeFileSync(file, text);
      const { page, heard } = setup({
        folder: dir,
        servers: [
          aHostedServer({
            name: "pyright",
            source: { kind: "settings" },
            command: ["pyright-langserver", "--stdio"],
            languages: ["python"],
            rootMarkers: ["pyproject.toml"],
          }),
        ],
        mounts: null,
        workspaceSettings: {},
      });
      page.notify("doc/open", {
        doc: 1,
        file: { on: "machine", path: file },
        language: "python",
        version: 1,
        text,
        eol: "\n",
      });
      await expect
        .poll(
          () =>
            (
              heard.filter((h) => h.method === "lsp/diagnostics").at(-1)
                ?.params as
                | {
                    diagnostics: {
                      severity: string;
                      range: { startLineNumber: number };
                    }[];
                  }
                | undefined
            )?.diagnostics,
          { timeout: 30_000, interval: 200 },
        )
        .toEqual([
          expect.objectContaining({
            severity: "error",
            range: expect.objectContaining({ startLineNumber: 4 }) as unknown,
          }),
        ]);
      const hover = (await page.request("lsp/request", {
        doc: 1,
        server: "pyright",
        feature: "hover",
        at: { pos: { lineNumber: 1, column: 6 } },
        token: 1,
      })) as { markdown: string };
      expect(hover.markdown).toContain("greet");
      // Completion: pyright's trigger characters, and `greet` among
      // the items after `gr`. Pyright gives no range: the page replaces the
      // word before the cursor (`page/completion.ts`).
      expect(
        (
          heard.filter((h) => h.method === "lsp/provides").at(-1)?.params as
            | { servers: { triggers?: { completion?: string[] } }[] }
            | undefined
        )?.servers[0]?.triggers?.completion,
      ).toContain(".");
      const completion = await page.request("lsp/request", {
        doc: 1,
        server: "pyright",
        feature: "completion",
        at: { pos: { lineNumber: 4, column: 12 } },
        token: 3,
      });
      expect(completion.items).toContainEqual(
        expect.objectContaining({ label: "greet", insertText: "greet" }),
      );
      // Signature help: just after `greet(`.
      const help = await page.request("lsp/request", {
        doc: 1,
        server: "pyright",
        feature: "signatureHelp",
        at: { pos: { lineNumber: 4, column: 16 }, trigger: "(" },
        token: 4,
      });
      expect(help?.signatures[0]?.label).toBe("(name: str) -> str");
      expect(help?.activeParameter).toBe(0);
      // Semantic tokens: pyright has none, and says so.
      expect(
        (
          heard.filter((h) => h.method === "lsp/provides").at(-1)?.params as
            | { servers: { features: string[] }[] }
            | undefined
        )?.servers[0]?.features,
      ).not.toContain("semanticTokens");
      const definition = await page.request("lsp/request", {
        doc: 1,
        server: "pyright",
        feature: "definition",
        at: { pos: { lineNumber: 4, column: 10 } },
        token: 2,
      });
      expect(definition).toEqual([
        {
          file: { on: "machine", path: file },
          range: {
            startLineNumber: 1,
            startColumn: 5,
            endLineNumber: 1,
            endColumn: 10,
          },
        },
      ]);
      // A rename (the applier takes it): every use of `greet` in this
      // file, at the page's version.
      const renamed = await page.request("lsp/request", {
        doc: 1,
        server: "pyright",
        feature: "rename",
        at: { pos: { lineNumber: 1, column: 6 }, newName: "hello" },
        token: 4,
      });
      expect(renamed).toHaveLength(1);
      const step = renamed[0]!;
      if (isFileOperation(step)) throw new Error("a file operation");
      expect(step.file).toEqual({ on: "machine", path: file });
      expect(step.edits.length).toBeGreaterThanOrEqual(2);
      expect(step.edits.every((e) => e.text === "hello")).toBe(true);
    },
  );
});

describe("inline completions", () => {
  it("asks a server with the version and indent, and tells its parts what the page did with an item", async () => {
    const { dir, file, record } = project();
    const { client, page, heard } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          source: { kind: "part", extension: "o/ext" },
          rootMarkers: [],
          rootRequired: false,
          disable: [],
        }),
      ],
      mounts: null,
      workspaceSettings: {},
    });
    const { a, b } = pair();
    client.attachBroker(new RpcPeer(a, { name: "host", anomaly: () => {} }));
    const broker = new RpcPeer(b, { name: "broker", anomaly: () => {} });
    broker.handle("lsp/part/launch", () => null);
    const told: unknown[] = [];
    broker.on("lsp/part/notification", (one) => told.push(one));
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 3,
      text: "let x = \n",
      eol: "\n",
    });
    await expect
      .poll(
        () =>
          heard.some(
            (h) =>
              h.method === "lsp/provides" &&
              JSON.stringify(h.params).includes("inlineCompletion"),
          ),
        SLOW,
      )
      .toBe(true);
    const answer = (await page.request("lsp/request", {
      doc: 1,
      server: "fake",
      feature: "inlineCompletion",
      at: {
        pos: { lineNumber: 1, column: 9 },
        invoked: false,
        tabSize: 4,
        insertSpaces: true,
      },
      token: 1,
    })) as { items: { insertText: string; source: JsonValue }[] };
    expect(answer.items.map((one) => one.insertText)).toEqual([
      "42; // v3 tab 4",
    ]);
    const item = answer.items[0]!.source;
    // No part listens: nothing is told.
    page.notify("lsp/inline", {
      doc: 1,
      server: "fake",
      kind: "shown",
      item,
    });
    broker.notify("lsp/part/hooks", {
      extension: "o/ext",
      server: "fake",
      notifications: [
        "devhub/inlineCompletion/didShow",
        "devhub/inlineCompletion/didPartiallyAccept",
      ],
      requests: [],
      send: [],
      receive: [],
      status: null,
      ignored: {},
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(told).toEqual([]);
    page.notify("lsp/inline", {
      doc: 1,
      server: "fake",
      kind: "shown",
      item,
    });
    page.notify("lsp/inline", {
      doc: 1,
      server: "fake",
      kind: "partiallyAccepted",
      item,
      acceptedLength: 3,
    });
    await expect
      .poll(() => told, SLOW)
      .toEqual([
        {
          extension: "o/ext",
          server: "fake",
          method: "devhub/inlineCompletion/didShow",
          params: { item },
        },
        {
          extension: "o/ext",
          server: "fake",
          method: "devhub/inlineCompletion/didPartiallyAccept",
          params: { item, acceptedLength: 3 },
        },
      ]);
    // The server itself is told nothing of it.
    expect(
      recorded(record).filter((m) => m.method?.startsWith("devhub/")),
    ).toEqual([]);
  }, 30_000);
});

describe("a part's word on its server", () => {
  it("is in the servers the pages hear, and withholds the server's features while it does not serve", async () => {
    const { dir, file, record } = project();
    const { client, page, heard } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          source: { kind: "part", extension: "o/ext" },
          rootMarkers: [],
        }),
      ],
      mounts: null,
      workspaceSettings: {},
    });
    const { a, b } = pair();
    client.attachBroker(new RpcPeer(a, { name: "host", anomaly: () => {} }));
    const broker = new RpcPeer(b, { name: "broker", anomaly: () => {} });
    // A part's server asks its launch before each start.
    broker.handle("lsp/part/launch", () => null);
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "let x = \n",
      eol: "\n",
    });
    const provided = (): string[][] =>
      heard
        .filter((h) => h.method === "lsp/provides")
        .map((h) =>
          (h.params as { servers: { features: string[] }[] }).servers.flatMap(
            (one) => one.features,
          ),
        );
    await expect
      .poll(() => provided().at(-1)?.includes("inlineCompletion"), SLOW)
      .toBe(true);
    const hooks = (status: unknown) => {
      broker.notify("lsp/part/hooks", {
        extension: "o/ext",
        server: "fake",
        notifications: [],
        requests: [],
        send: [],
        receive: [],
        status: status as never,
        ignored: {},
      });
    };
    const signedOut = {
      text: "Not signed in",
      tone: "warning",
      detail: "You are not signed into GitHub.",
      serving: false,
    };
    hooks(signedOut);
    const lastStatus = () =>
      (
        heard.filter((h) => h.method === "lsp/serversChanged").at(-1)
          ?.params as { servers: { status?: unknown }[] } | undefined
      )?.servers[0]?.status;
    await expect.poll(lastStatus, SLOW).toEqual(signedOut);
    // Withheld: its document is told it provides nothing, and why.
    await expect.poll(() => provided().at(-1), SLOW).toEqual([]);
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toMatchObject({
        state: "off",
        reason:
          "拡張機能が止めています: Not signed in (You are not signed into GitHub.)",
      });
    // Serving again, with nothing to say: its features are back.
    hooks(null);
    await expect.poll(lastStatus, SLOW).toBeUndefined();
    await expect
      .poll(() => provided().at(-1)?.includes("inlineCompletion"), SLOW)
      .toBe(true);
    // A status that serves changes no feature.
    const before = provided().length;
    hooks({ text: "Busy", tone: "info", serving: true });
    await expect.poll(lastStatus, SLOW).toEqual({
      text: "Busy",
      tone: "info",
      serving: true,
    });
    expect(provided()).toHaveLength(before);
    // The broker gone: what a part said goes with it.
    broker.close();
    await expect.poll(lastStatus, SLOW).toBeUndefined();
  }, 30_000);
});

describe("the UI host's servers", () => {
  /** A client as the UI host has it: DevHub's servers, fed by every page, each page's folder asked. */
  function uiHost(servers: HostedServer[], folders: Record<string, string>) {
    const logs: string[] = [];
    const client = new LspClient({
      configuration: Promise.resolve({
        folder: null,
        servers,
        mounts: null,
        workspaceSettings: {},
      }),
      outbound: NEVER_CONGESTED,
      now: () => 0,
      env: process.env,
      log: (level, text) => logs.push(`${level}: ${text}`),
      folderOf: (workspace) => Promise.resolve(folders[workspace] ?? null),
      checkProgram: async () => undefined,
      failing: () => undefined,
      wanted: () => undefined,
    });
    clients.push(client);
    // The broker in the UI host's own process: no part resolves a launch.
    const ends = pair();
    client.attachBroker(
      new RpcPeer(ends.a, { name: "host", anomaly: () => {} }),
    );
    new RpcPeer(ends.b, { name: "broker", anomaly: () => {} }).handle(
      "lsp/part/launch",
      () => null,
    );
    const pageOf = (workspace: WorkspaceId) => {
      const { a, b } = pair();
      client.attachPage(
        new RpcPeer(a, { name: "host", anomaly: () => {} }),
        workspace,
      );
      const page = new RpcPeer(b, { name: workspace, anomaly: () => {} });
      const heard: Heard[] = [];
      for (const method of [
        "lsp/serversChanged",
        "lsp/message",
        "lsp/standing",
      ] as const)
        page.on(method, (params) => heard.push({ method, params }));
      return { page, heard };
    };
    return { client, logs, pageOf };
  }

  const open = (page: RpcPeer, doc: number, path: string, language: string) =>
    page.notify("doc/open", {
      doc,
      file: { on: "machine", path },
      language,
      version: 1,
      text: "hello\n",
      eol: "\n",
    });

  it("runs one server for every page, the paths unchanged, each Workspace's folder told, one document per path", async () => {
    const dir = scratch();
    const record = join(dir, "record.jsonl");
    const local = join(dir, "local");
    mkdirSync(local);
    const { pageOf } = uiHost(
      [
        fakeConfig(record, {
          name: "ghost",
          source: { kind: "part", extension: "o/copilot" },
          languages: ["*"],
          rootMarkers: [],
          rootRequired: false,
          disable: [],
          settings: {},
          env: { FAKE_FOLDERS: "1" },
        }),
      ],
      { w1: local, w2: "/home/someone/on-ssh" },
    );
    const one = pageOf(aWorkspaceId("w1"));
    const two = pageOf(aWorkspaceId("w2"));
    open(one.page, 1, join(local, "a.py"), "python");
    await expect
      .poll(
        () => recorded(record).some((m) => m.method === "textDocument/didOpen"),
        SLOW,
      )
      .toBe(true);
    // An SSH Workspace's path, which this machine does not have, as it is.
    open(two.page, 1, "/home/someone/on-ssh/b.rs", "rust");
    // The same path from the other Workspace: refused, and said.
    open(two.page, 2, join(local, "a.py"), "python");
    await expect
      .poll(
        () =>
          recorded(record).filter(
            (m) => m.method === "workspace/didChangeWorkspaceFolders",
          ).length,
        SLOW,
      )
      .toBe(1);
    // Said as how the server stands for that document, while it is open.
    await expect
      .poll(() => standing(two.heard, 2, "ghost")?.reason, SLOW)
      .toContain("別のワークスペースのエディタでも");
    expect(standing(two.heard, 2, "ghost")?.state).toBe("none");
    // The server serves the first page's document.
    expect(standing(one.heard, 1, "ghost")?.state).toBe("running");
    const messages = recorded(record).filter((m) => m.method !== undefined);
    expect(messages.filter((m) => m.method === "initialize")).toHaveLength(1);
    const init = messages.find((m) => m.method === "initialize")!.params;
    expect(init.rootUri).toBe(pathToUri(local));
    expect(init.workspaceFolders).toEqual([
      { uri: pathToUri(local), name: "local" },
    ]);
    expect(
      messages
        .filter((m) => m.method === "textDocument/didOpen")
        .map((m) => m.params.textDocument.uri),
    ).toEqual([
      pathToUri(join(local, "a.py")),
      pathToUri("/home/someone/on-ssh/b.rs"),
    ]);
    expect(
      messages.find((m) => m.method === "workspace/didChangeWorkspaceFolders")!
        .params,
    ).toEqual({
      event: {
        added: [{ uri: pathToUri("/home/someone/on-ssh"), name: "on-ssh" }],
        removed: [],
      },
    });
    // The SSH Workspace's page lets go: its folder is removed.
    two.page.notify("doc/close", { doc: 1 });
    await expect
      .poll(
        () =>
          recorded(record).filter(
            (m) => m.method === "workspace/didChangeWorkspaceFolders",
          ).length,
        SLOW,
      )
      .toBe(2);
    expect(
      recorded(record)
        .filter((m) => m.method === "workspace/didChangeWorkspaceFolders")
        .at(-1)!.params.event.removed,
    ).toEqual([{ uri: pathToUri("/home/someone/on-ssh"), name: "on-ssh" }]);
  }, 30_000);

  it("takes its servers again live: a new one is given the documents already open, a gone one stops", async () => {
    const dir = scratch();
    const first = join(dir, "first.jsonl");
    const late = join(dir, "late.jsonl");
    const ghost = fakeConfig(first, {
      name: "ghost",
      source: { kind: "part", extension: "o/copilot" },
      languages: ["*"],
      rootMarkers: [],
      rootRequired: false,
      disable: [],
      settings: {},
    });
    const { client, pageOf } = uiHost([ghost], { w1: dir });
    const one = pageOf(aWorkspaceId("w1"));
    open(one.page, 1, join(dir, "a.py"), "python");
    await expect
      .poll(
        () => recorded(first).some((m) => m.method === "textDocument/didOpen"),
        SLOW,
      )
      .toBe(true);
    const second = fakeConfig(late, {
      name: "late",
      source: { kind: "part", extension: "o/other" },
      languages: ["python"],
      rootMarkers: [],
      rootRequired: false,
      disable: [],
      settings: {},
    });
    client.reconfigure([second]);
    await expect
      .poll(
        () =>
          recorded(late)
            .filter((m) => m.method === "textDocument/didOpen")
            .map((m) => m.params.textDocument.uri),
        SLOW,
      )
      .toEqual([pathToUri(join(dir, "a.py"))]);
    await expect
      .poll(() => recorded(first).some((m) => m.method === "shutdown"), SLOW)
      .toBe(true);
    await expect
      .poll(
        () =>
          one.heard
            .filter((h) => h.method === "lsp/serversChanged")
            .map((h) =>
              (h.params as { servers: { name: string }[] }).servers.map(
                (s) => s.name,
              ),
            )
            .at(-1),
        SLOW,
      )
      .toEqual(["late"]);
  }, 30_000);
});

describe("roots and features a server's settings choose", () => {
  it("a glob marker matches a directory's entries, the nearest first", () => {
    // Under the checkout's `.test-scratch/`, not the system's temp directory:
    // a glob that matches nothing walks up to `/` and lists every directory
    // on the way, and a shared `/tmp` can hold hundreds of thousands of
    // entries (other runs' leftovers), each listing then taking a second.
    // (`model/scratch.testKit.ts`'s place; the host's tests import nothing
    // outside it, `purity.test.ts`).
    const scratchRoot = fileURLToPath(
      new URL("../../../.test-scratch/", import.meta.url),
    );
    mkdirSync(scratchRoot, { recursive: true });
    const dir = realpathSync(mkdtempSync(join(scratchRoot, "lsp-root-glob-")));
    dirs.push(dir);
    mkdirSync(join(dir, "app", "src"), { recursive: true });
    writeFileSync(join(dir, "All.sln"), "");
    writeFileSync(join(dir, "app", "App.csproj"), "");
    const file = join(dir, "app", "src", "Program.cs");
    expect(rootOf(file, ["*.csproj", "*.sln", ".git"])).toBe(join(dir, "app"));
    expect(rootOf(file, ["*.sln"])).toBe(dir);
    expect(rootOf(file, ["{All,Other}.sln"])).toBe(dir);
    expect(rootOf(file, ["?pp.csproj"])).toBe(join(dir, "app"));
    expect(rootOf(file, ["*.fsproj"])).toBeUndefined();
    // a name is matched whole, and a glob is no path
    expect(rootOf(file, ["*.csp"])).toBeUndefined();
    // a directory that is not there holds none
    expect(rootOf(join(dir, "gone", "x", "a.cs"), ["*.sln"])).toBe(dir);
  });

  it("root_required: a file under no marker gets no server, not one at the Workspace's folder", async () => {
    const dir = scratch();
    const record = join(dir, "record.jsonl");
    mkdirSync(join(dir, "plain"));
    mkdirSync(join(dir, "deno"));
    writeFileSync(join(dir, "deno", "deno.json"), "{}");
    const { page, heard } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          languages: ["typescript"],
          rootMarkers: ["deno.json"],
          rootRequired: true,
        }),
      ],
      mounts: null,
      workspaceSettings: {},
    });
    const open = (doc: number, path: string) => {
      page.notify("doc/open", {
        doc,
        file: { on: "machine", path },
        language: "typescript",
        version: 1,
        text: "export {};\n",
        eol: "\n",
      });
    };
    open(1, join(dir, "plain", "a.ts"));
    open(2, join(dir, "deno", "b.ts"));
    await expect
      .poll(
        () =>
          recorded(record).filter((m) => m.method === "textDocument/didOpen")
            .length,
        SLOW,
      )
      .toBe(1);
    const messages = recorded(record);
    expect(
      messages
        .filter((m) => m.method === "initialize")
        .map((m) => m.params.rootUri),
    ).toEqual([pathToUri(join(dir, "deno"))]);
    expect(
      messages.find((m) => m.method === "textDocument/didOpen")!.params
        .textDocument.uri,
    ).toBe(pathToUri(join(dir, "deno", "b.ts")));
    const info = await page.request("lsp/info", null);
    expect(info.instances.map((one) => one.root)).toEqual([join(dir, "deno")]);
    // Each document is told how it stands: the plain one with why not.
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toEqual({
        name: "fake",
        state: "none",
        reason: `root_required: deno.json のどれも ${join(dir, "plain")} とその上のフォルダにありません`,
      });
    await expect
      .poll(() => standing(heard, 2, "fake"), SLOW)
      .toMatchObject({
        state: "running",
        root: join(dir, "deno"),
        documents: 1,
      });
    // the plain file's provides name no server
    expect(
      heard
        .filter((h) => h.method === "lsp/provides")
        .map((h) => h.params as { doc: number; servers: unknown[] })
        .filter((p) => p.doc === 1 && p.servers.length > 0),
    ).toEqual([]);
  }, 30_000);

  it("disable: the capabilities are not advertised, the features not provided nor asked", async () => {
    const { dir, file, record } = project();
    const { page, heard } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          disable: ["semanticTokens", "hover", "signatureHelp", "inlayHint"],
        }),
      ],
      mounts: null,
      workspaceSettings: {},
    });
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "fn main() {}\n",
      eol: "\n",
    });
    await expect
      .poll(
        () =>
          (
            heard.filter((h) => h.method === "lsp/provides").at(-1)?.params as
              | { servers: { features: string[] }[] }
              | undefined
          )?.servers[0]?.features,
        SLOW,
      )
      .toEqual(expect.arrayContaining(["completion", "definition"]));
    const provides = heard.filter((h) => h.method === "lsp/provides").at(-1)!
      .params as {
      servers: { features: string[]; triggers: Record<string, string[]> }[];
    };
    for (const off of ["hover", "semanticTokens", "signatureHelp"])
      expect(provides.servers[0]!.features).not.toContain(off);
    // Running, and what it has switched off said beside it.
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toMatchObject({
        state: "running",
        reason: "disable: semanticTokens, hover, signatureHelp, inlayHint",
      });
    expect(provides.servers[0]!.triggers).toEqual({ completion: ["."] });
    const init = recorded(record).find(
      (m) => m.method === "initialize",
    )!.params;
    for (const off of ["semanticTokens", "hover", "signatureHelp", "inlayHint"])
      expect(init.capabilities.textDocument).not.toHaveProperty(off);
    expect(init.capabilities.textDocument.completion).toBeDefined();
    await expect(
      page.request("lsp/request", {
        doc: 1,
        server: "fake",
        feature: "hover",
        at: { pos: { lineNumber: 1, column: 4 } },
        token: 1,
      }),
    ).rejects.toThrow(/hover is switched off/u);
    expect(
      recorded(record).some((m) => m.method === "textDocument/hover"),
    ).toBe(false);
  }, 30_000);
});

describe("the settings tree (decisions 23 and 24)", () => {
  const open = (page: RpcPeer, file: string): void =>
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "fn main() {}\n",
      eol: "\n",
    });

  it("answers workspace/configuration and initializationOptions from them, over the server's own defaults, and tells a change", async () => {
    const { dir, file, record } = project();
    const { client, page } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          // The part's initializationOptions: the section's lowest layer.
          initOptions: { mine: true, check: { command: "check" } },
          initOptionsSection: "rust-analyzer",
        }),
      ],
      mounts: null,
      workspaceSettings: {
        fake: { answer: 1, fromWorkspace: true },
        "rust-analyzer": { check: { command: "clippy" } },
      },
    });
    open(page, file);
    await expect
      .poll(() => recorded(record).find((m) => m.method === undefined), SLOW)
      .toMatchObject({ result: [{ answer: 1, fromWorkspace: true }] });
    const init = recorded(record).find((m) => m.method === "initialize");
    expect(init?.params.initializationOptions).toEqual({
      check: { command: "clippy" },
      mine: true,
    });
    const told = (): unknown[] =>
      recorded(record)
        .filter((m) => m.method === "workspace/didChangeConfiguration")
        .map((m) => m.params.settings);
    expect(told()[0]).toEqual({
      fake: { answer: 1, fromWorkspace: true },
      "rust-analyzer": { check: { command: "clippy" } },
    });
    client.setWorkspaceSettings({ fake: { fromWorkspace: "again" } });
    await expect.poll(() => told().length, SLOW).toBe(2);
    // The server's own default is under: there again once the tree says none.
    expect(told()[1]).toEqual({
      fake: { answer: 42, fromWorkspace: "again" },
    });
    // A value taken only on trust gone: the server is started again on the
    // tree (a new process, initialized from it), not only told it.
    const initialized = (): unknown[] =>
      recorded(record)
        .filter((m) => m.method === "initialize")
        .map((m) => m.params.initializationOptions);
    client.setWorkspaceSettings({ "rust-analyzer": { check: {} } }, true);
    await expect.poll(() => initialized().length, SLOW).toBe(2);
    expect(initialized()[1]).toEqual({
      check: { command: "check" },
      mine: true,
    });
    // The new process is told the tree as the first one was.
    await expect.poll(() => told().length, SLOW).toBe(3);
    expect(told()[2]).toEqual({
      fake: { answer: 42 },
      "rust-analyzer": { check: {} },
    });
  });

  it("runs the ruff ruff.path names, answers python.defaultInterpreterPath as python.pythonPath, and fails on a ruff.path that is not there", async () => {
    const { dir, file, record } = project();
    mkdirSync(join(dir, ".venv", "bin"), { recursive: true });
    const ruff = join(dir, ".venv", "bin", "ruff");
    writeFileSync(
      ruff,
      `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "${record}"\n`,
    );
    chmodSync(ruff, 0o755);
    const settings = {
      ruff: { path: ["${workspaceFolder}/nope/ruff", ".venv/bin/ruff"] },
      python: { defaultInterpreterPath: "${workspaceFolder}/.venv/bin/python" },
    };
    const { page, heard } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          command: ["ruff", "server"],
          settings: {},
        }),
      ],
      mounts: null,
      workspaceSettings: settings,
    });
    open(page, file);
    // Sent after `initialized`, so waited for itself.
    await expect
      .poll(
        () =>
          recorded(record).some(
            (m) => m.method === "workspace/didChangeConfiguration",
          ),
        SLOW,
      )
      .toBe(true);
    const told = recorded(record).find(
      (m) => m.method === "workspace/didChangeConfiguration",
    );
    expect(told?.params.settings.python).toEqual({
      // Each program a server is given is the absolute path main judged.
      defaultInterpreterPath: join(dir, ".venv/bin/python"),
      pythonPath: join(dir, ".venv/bin/python"),
    });
    const info = await page.request("lsp/info", null);
    expect(info.instances[0]?.command[0]).toBe(ruff);
    expect(info.instances[0]?.state).toBe("running");
    expect(heard).toBeDefined();
    const missing = project();
    const failed = setup({
      folder: missing.dir,
      servers: [fakeConfig(missing.record, { command: ["ruff"] })],
      mounts: null,
      workspaceSettings: { ruff: { path: ["/nowhere/ruff"] } },
    });
    open(failed.page, missing.file);
    await expect
      .poll(
        async () =>
          (await failed.page.request("lsp/info", null)).instances[0]?.message,
        SLOW,
      )
      .toBe(
        "fake: 設定 ruff.path のプログラムがありません（探した場所: /nowhere/ruff）",
      );
  });

  it("starts a part's server as its part's resolveLaunch says, and fails it when the hook fails", async () => {
    const { dir, file, record } = project();
    const { client, page } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          source: { kind: "part", extension: "o/ext" },
          command: ["not-a-program-anywhere", "--stdio"],
          rootMarkers: [],
        }),
      ],
      mounts: null,
      workspaceSettings: { fake: { venv: ".venv" } },
    });
    const { a, b } = pair();
    client.attachBroker(new RpcPeer(a, { name: "host", anomaly: () => {} }));
    const broker = new RpcPeer(b, { name: "broker", anomaly: () => {} });
    const asked: unknown[] = [];
    let fail = false;
    broker.handle("lsp/part/launch", (params) => {
      asked.push(params);
      if (fail) throw new Error("no venv here");
      return {
        command: [process.execPath, FAKE, record],
        env: { FROM_HOOK: "1" },
      };
    });
    // No hook set was pushed first: the launch is asked at every start anyway.
    open(page, file);
    await expect
      .poll(
        async () => (await page.request("lsp/info", null)).instances[0]?.state,
        SLOW,
      )
      .toBe("running");
    expect(asked[0]).toEqual({
      extension: "o/ext",
      server: "fake",
      launch: {
        command: ["not-a-program-anywhere", "--stdio"],
        env: {},
        root: dir,
        settings: { fake: { answer: 42, venv: ".venv" } },
      },
    });
    const info = await page.request("lsp/info", null);
    expect(info.instances[0]?.command).toEqual([
      process.execPath,
      FAKE,
      record,
    ]);
    fail = true;
    await page.request("lsp/restart", { server: "fake" });
    await expect
      .poll(
        async () =>
          (await page.request("lsp/info", null)).instances[0]?.message,
        SLOW,
      )
      .toBe(
        "fake: 拡張機能のパートが起動のしかたを決められませんでした: no venv here",
      );
  });
});

describe("a server's gate (enabledBy): the documents withheld from it", () => {
  it("is never given a document withheld at its open, is given it once freed, and closes it when withheld again", async () => {
    const { dir, file, record } = project();
    const { page, heard } = setup({
      folder: dir,
      servers: [fakeConfig(record, { enabledBy: "fake.enabled" })],
      mounts: null,
      workspaceSettings: {},
    });
    expect((await page.request("lsp/servers", null)).servers).toEqual([
      {
        name: "fake",
        languages: ["rust"],
        from: "settings",
        enabledBy: "fake.enabled",
        state: "idle",
      },
    ]);
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "fn main() {}\n",
      eol: "\n",
      withheld: ["fake"],
    });
    const hover = () =>
      page.request("lsp/request", {
        doc: 1,
        server: "fake",
        feature: "hover",
        at: { pos: { lineNumber: 1, column: 4 } },
        token: 1,
      });
    // Withheld: not started for it, asked nothing, and said.
    await expect(hover()).rejects.toThrow(/fake does not serve/u);
    expect(recorded(record)).toEqual([]);
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toEqual({
        name: "fake",
        state: "off",
        reason: "この文書では fake.enabled が false です",
      });
    expect((await page.request("lsp/servers", null)).servers[0]?.state).toBe(
      "idle",
    );

    // Freed: started, given it, and it provides.
    page.notify("doc/withheld", { doc: 1, withheld: [] });
    await expect
      .poll(
        () =>
          (
            heard.filter((h) => h.method === "lsp/provides").at(-1)?.params as
              | { servers: { name: string }[] }
              | undefined
          )?.servers.map((one) => one.name),
        SLOW,
      )
      .toEqual(["fake"]);
    expect(await hover()).toEqual({ markdown: "hover at 0:3" });

    // Withheld again: didClose, its features gone, asked nothing more.
    page.notify("doc/withheld", { doc: 1, withheld: ["fake"] });
    await expect
      .poll(
        () =>
          recorded(record)
            .map((m) => m.method)
            .filter((m) => m?.startsWith("textDocument/did") === true),
        SLOW,
      )
      .toEqual(["textDocument/didOpen", "textDocument/didClose"]);
    await expect
      .poll(
        () => heard.filter((h) => h.method === "lsp/provides").at(-1)?.params,
        SLOW,
      )
      .toEqual({ doc: 1, servers: [] });
    await expect(hover()).rejects.toThrow(/fake does not serve/u);
    page.notify("doc/change", {
      doc: 1,
      version: 2,
      changes: [{ text: "fn other() {}\n" }],
    });
    // Freed once more: opened at the text it has now.
    page.notify("doc/withheld", { doc: 1, withheld: [] });
    await expect
      .poll(
        () =>
          recorded(record).filter((m) => m.method === "textDocument/didOpen")
            .length,
        SLOW,
      )
      .toBe(2);
    const reopened = recorded(record)
      .filter((m) => m.method === "textDocument/didOpen")
      .at(-1)!.params.textDocument;
    expect(reopened).toMatchObject({ version: 2, text: "fn other() {}\n" });
    expect(
      recorded(record).some((m) => m.method === "textDocument/didChange"),
    ).toBe(false);
  });
});

describe("how each server stands for a document (lsp/standing)", () => {
  const openRust = (page: RpcPeer, file: string) => {
    page.notify("doc/open", {
      doc: 1,
      file: { on: "machine", path: file },
      language: "rust",
      version: 1,
      text: "x\n",
      eol: "\n",
    });
  };

  it("says a server whose package is being installed, and starts it once main sends it installed", async () => {
    const { dir, file, record } = project();
    const { client, page, heard } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          installing:
            "DevHub is installing the package rust-analyzer (since 10:00:00); the server starts once it is installed",
        }),
      ],
      mounts: null,
      workspaceSettings: {},
    });
    openRust(page, file);
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toEqual({
        name: "fake",
        state: "installing",
        reason:
          "DevHub is installing the package rust-analyzer (since 10:00:00); the server starts once it is installed",
      });
    expect(recorded(record)).toEqual([]);
    client.reconfigure([fakeConfig(record)]);
    await expect
      .poll(() => standing(heard, 1, "fake")?.state, SLOW)
      .toBe("running");
  });

  it("starts no server while the folder is not trusted, saying so, and each for the open documents once it is, until it is not", async () => {
    const { dir, file, record } = project();
    const untrusted = "フォルダを信頼していないため、起動していません";
    const { client, page, heard, wanted, failing } = setup({
      folder: dir,
      servers: [fakeConfig(record, { untrusted })],
      mounts: null,
      workspaceSettings: {},
    });
    openRust(page, file);
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toEqual({ name: "fake", state: "untrusted", reason: untrusted });
    expect(wanted).toEqual([["fake"]]);
    expect(recorded(record)).toEqual([]);
    // Trusted: started for the document that is open, nobody opening it again.
    client.reconfigure([fakeConfig(record)]);
    await expect
      .poll(() => standing(heard, 1, "fake")?.state, SLOW)
      .toBe("running");
    // Not any more: stopped, and wanted by the document again.
    client.reconfigure([fakeConfig(record, { untrusted })]);
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toEqual({ name: "fake", state: "untrusted", reason: untrusted });
    expect(wanted).toEqual([["fake"], ["fake"]]);
    expect(failing.flat()).toEqual([]);
  });

  it("kills a server on its way out too when the host ends", async () => {
    const { dir, file, record } = project();
    // No wait of the client's runs out: only its death ends the stop.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { client, page, heard } = setup(
        {
          folder: dir,
          servers: [fakeConfig(record)],
          mounts: null,
          workspaceSettings: {},
        },
        { env: { ...process.env, FAKE_IGNORES_SHUTDOWN: "1" } },
      );
      openRust(page, file);
      await expect
        .poll(() => standing(heard, 1, "fake")?.state, SLOW)
        .toBe("running");
      const stopped = page.request("lsp/stop", { server: "fake" });
      await expect
        .poll(() => recorded(record).map((one) => one.method), SLOW)
        .toContain("shutdown");
      client.dispose();
      await stopped;
    } finally {
      vi.useRealTimers();
    }
  });

  it("says a server main could not make (its package, its folder not trusted) failed, with why", async () => {
    const { dir, file, record } = project();
    const { page, heard } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          unavailable:
            "the language server package gopls: go was not found on PATH (searched /usr/bin, /bin)",
        }),
      ],
      mounts: null,
      workspaceSettings: {},
    });
    openRust(page, file);
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toMatchObject({
        state: "failed",
        reason: expect.stringContaining(
          "go was not found on PATH (searched /usr/bin, /bin)",
        ) as unknown,
      });
  });

  it("says a server that has not answered for long is still starting, and what to do, without ending it", async () => {
    const { dir, file, record } = project();
    const answers = join(dir, "answers");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { page, heard } = setup(
        {
          folder: dir,
          servers: [fakeConfig(record)],
          mounts: null,
          workspaceSettings: {},
        },
        { env: { ...process.env, FAKE_INITIALIZE_WAITS_FOR: answers } },
      );
      openRust(page, file);
      await expect
        .poll(() => recorded(record).map((one) => one.method), SLOW)
        .toContain("initialize");
      expect(standing(heard, 1, "fake")).toMatchObject({ state: "starting" });
      expect(standing(heard, 1, "fake")?.late).toBeUndefined();

      vi.advanceTimersByTime(INITIALIZE_LATE_MS);
      await expect
        .poll(() => standing(heard, 1, "fake")?.late, SLOW)
        .toBe(true);
      const late = standing(heard, 1, "fake");
      expect(late).toMatchObject({
        state: "starting",
        reason: expect.stringContaining(":lsp restart fake") as unknown,
        pid: expect.any(Number) as unknown,
      });
      const trace = await page.request("lsp/trace/read", null);
      expect(JSON.stringify(trace)).toContain("has not answered initialize");

      // It was only slow: it serves once it answers, and nothing is said of it.
      writeFileSync(answers, "");
      await expect
        .poll(() => standing(heard, 1, "fake")?.state, SLOW)
        .toBe("running");
      expect(standing(heard, 1, "fake")).toMatchObject({
        pid: late?.pid,
        restarts: 0,
      });
      expect(standing(heard, 1, "fake")?.late).toBeUndefined();
      expect(standing(heard, 1, "fake")?.reason).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says a program main refuses failed, with main's refusal", async () => {
    const { dir, file, record } = project();
    const { page, heard } = setup(
      {
        folder: dir,
        servers: [fakeConfig(record)],
        mounts: null,
        workspaceSettings: {},
      },
      {
        checkProgram: () =>
          Promise.resolve(
            refusal("the program is in a repository that is not trusted"),
          ),
      },
    );
    openRust(page, file);
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toMatchObject({
        state: "failed",
        reason: expect.stringContaining(
          "in a repository that is not trusted",
        ) as unknown,
      });
  });

  it("tells the pages what keeps servers away, with its servers, as long as it holds", async () => {
    const { dir, record } = project();
    const { client, page, heard } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
      mounts: null,
      workspaceSettings: {},
      problems: [
        "settings.toml: [editor.language_servers.gopls] は拒否されました",
      ],
    });
    expect((await page.request("lsp/servers", null)).problems).toEqual([
      "settings.toml: [editor.language_servers.gopls] は拒否されました",
    ]);
    client.reconfigure([fakeConfig(record)]);
    await expect
      .poll(
        () =>
          (
            heard.filter((h) => h.method === "lsp/serversChanged").at(-1)
              ?.params as { problems?: unknown } | undefined
          )?.problems,
        SLOW,
      )
      .toBeUndefined();
    expect(
      heard.filter((h) => h.method === "lsp/serversChanged").length,
    ).toBeGreaterThan(0);
  });
});
