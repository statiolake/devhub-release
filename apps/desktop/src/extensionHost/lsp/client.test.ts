/** The LSP client against a server over stdio: a fake one (`fixtures/fakeServer.mjs`), and pyright where it is installed. */

import { anExtension, aWorkspaceId } from "../../model/ids.testKit.js";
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
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
  type RpcNotifications,
} from "../../ipc/extensionHost.js";
import { LspClient, type LspClientOptions } from "./client.js";
import { rootOf } from "./roots.js";
import { pathToUri } from "./convert.js";
import { absolutePath, FALLBACK_PATH, resolveProgram } from "./program.js";
import { INITIALIZE_LATE_MS, NEVER_CONGESTED } from "./server.js";
import { WriteGate } from "./writeGate.js";
import { shellProgram } from "../../model/scratch.testKit.js";
import { channelPair } from "../../ipc/extensionHost.testKit.js";
import type { LspServerStatus } from "../../ipc/extensionHost.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const anOpening = (
  path: string,
  text: string,
  over: Partial<RpcNotifications["doc/open"]> = {},
): RpcNotifications["doc/open"] => ({
  doc: 1,
  file: { on: "machine", path },
  language: "rust",
  version: 1,
  text,
  eol: "\n",
  ...over,
});

const retyped = (
  version: number,
  text: string,
): RpcNotifications["doc/change"] => ({ doc: 1, version, changes: [{ text }] });

const ask = <F extends RequestFeature>(
  page: RpcPeer,
  feature: F,
  at: RequestAt<F>,
  over: { readonly doc?: number; readonly server?: string } = {},
) =>
  page.request("lsp/request", {
    doc: 1,
    server: "fake",
    feature,
    at,
    token: ++tokens,
    ...over,
  });
let tokens = 0;

const first = async (page: RpcPeer) =>
  (await page.request("lsp/servers", null)).servers[0];

const instance = async (page: RpcPeer) =>
  (await page.request("lsp/info", null)).instances[0];

const last = <M extends Heard["method"]>(heard: readonly Heard[], method: M) =>
  heard.filter((h) => h.method === method).at(-1)?.params as
    | RpcNotifications[M]
    | undefined;

const told = (heard: readonly Heard[], method: Heard["method"]) =>
  expect.poll(() => heard.some((h) => h.method === method), SLOW).toBe(true);

const stands = (heard: readonly Heard[], state: LspStanding["state"]) =>
  expect.poll(() => standing(heard, 1, "fake")?.state, SLOW).toBe(state);

const FAKE = fileURLToPath(new URL("fixtures/fakeServer.mjs", import.meta.url));

let dirs: string[] = [];
let clients: LspClient[] = [];

afterEach(() => {
  for (const client of clients) client.dispose();
  clients = [];
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

function scratch(): string {
  const dir = makeTempDir("devhub-lsp-");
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

type Given = Pick<HostConfiguration, "folder" | "servers"> &
  Partial<HostConfiguration>;

/** The client of a host whose Workspace mounts nothing and sets nothing, unless `given` says so. */
function clientOf(given: Given, options: Partial<LspClientOptions> = {}) {
  const failing: (readonly LspServerFailure[])[] = [];
  const wanted: (readonly string[])[] = [];
  const client = new LspClient({
    configuration: Promise.resolve({
      mounts: null,
      workspaceSettings: {},
      ...given,
    }),
    outbound: NEVER_CONGESTED,
    now: () => 0,
    env: process.env,
    log: () => undefined,
    checkProgram: async () => undefined,
    failing: (failures) => failing.push(failures),
    wanted: (servers) => wanted.push(servers),
    ...options,
  });
  clients.push(client);
  return { client, failing, wanted };
}

/** A page of `client`, applying every edit it is given; `workspace` as the UI host is told it. */
function pageOn(client: LspClient, workspaceId?: WorkspaceId) {
  const [a, b] = channelPair();
  client.attachPage(quiet(a, "host"), workspaceId);
  const page = quiet(b, "page");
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
  const edits: LspApplyEdit[] = [];
  page.handle("lsp/applyEdit", (edit) => {
    edits.push(edit);
    return { applied: true };
  });
  return { page, heard, edits };
}

const quiet = (channel: RpcChannel, name: string) =>
  new RpcPeer(channel, { name, anomaly: () => undefined });

function setup(given: Given, options: Partial<LspClientOptions> = {}) {
  const made = clientOf(given, options);
  return { ...made, ...pageOn(made.client) };
}

const refusal = (why: string): ProgramRefused => ({
  kind: "refused",
  reason: why,
});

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

const sent = (record: string, method: string) =>
  recorded(record)
    .filter((m) => m.method === method)
    .map((m): Recorded["params"] => m.params);

const methods = (record: string) => recorded(record).map((m) => m.method);

/** The broker's end of its port to `client`; no part of it says how a server is launched. */
function brokerOf(client: LspClient): RpcPeer {
  const [a, b] = channelPair();
  client.attachBroker(quiet(a, "host"));
  const broker = quiet(b, "broker");
  broker.handle("lsp/part/launch", () => null);
  return broker;
}

const hooksOf = (
  over: Partial<RpcNotifications["lsp/part/hooks"]>,
): RpcNotifications["lsp/part/hooks"] => ({
  repository: anExtension("o/ext"),
  server: "fake",
  notifications: [],
  requests: [],
  send: [],
  receive: [],
  status: null,
  ignored: {},
  ...over,
});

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
    });
    expect((await page.request("lsp/servers", null)).servers).toEqual([
      { name: "fake", languages: ["rust"], from: "settings", state: "idle" },
    ]);
    page.notify("doc/open", anOpening(file, "fn main() {}\n"));
    await told(heard, "lsp/provides");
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
    page.notify("doc/change", retyped(3, "fn other() {}\n"));
    page.notify("doc/save", { doc: 1 });
    await expect
      .poll(() => methods(record).filter((m) => m !== undefined), SLOW)
      .toEqual([
        "initialize",
        "initialized",
        "workspace/didChangeConfiguration",
        "textDocument/didOpen",
        "textDocument/didChange",
        "textDocument/didChange",
        "textDocument/didSave",
      ]);
    const messages = recorded(record).filter((m) => m.method !== undefined);
    // The answer is recorded when the server reads it, which may be after its
    // last notification above.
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
    // The `window/logMessage` before it is the trace's.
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
      .poll(() => last(heard, "lsp/provides"), SLOW)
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
      .poll(() => last(heard, "lsp/diagnostics"), SLOW)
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
    expect((await first(page)).state).toBe("running");
    const hover = await ask(page, "hover", {
      pos: { lineNumber: 1, column: 4 },
    });
    expect(hover).toEqual({ markdown: "hover at 0:3" });
    // Its `weird` token is dropped: `function` is 12, `variable` 8, `readonly`
    // bit 0.
    expect(await ask(page, "semanticTokens", {})).toEqual({
      kind: "whole",
      resultId: expect.any(String) as string,
      data: [0, 0, 7, 12, 0, 0, 10, 1, 8, 1],
    });
    expect(
      last(heard, "lsp/provides")?.servers[0]?.triggers?.signatureHelp,
    ).toEqual(["(", ","]);
    expect(
      await ask(page, "signatureHelp", {
        pos: { lineNumber: 1, column: 6 },
        trigger: ",",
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
    const completion = await ask(page, "completion", {
      pos: { lineNumber: 1, column: 6 },
      trigger: ".",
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
    });
    page.notify("doc/open", anOpening(file, "SLOW\n", { doc: 7 }));
    await told(heard, "lsp/provides");
    const answer = page.request("lsp/request", {
      doc: 7,
      server: "fake",
      feature: "hover",
      at: { pos: { lineNumber: 1, column: 1 } },
      token: 9,
    });
    await expect
      .poll(() => sent(record, "textDocument/hover").length > 0, SLOW)
      .toBe(true);
    page.notify("lsp/cancel", { token: 9 });
    await expect(answer).rejects.toMatchObject({ code: -32800 });
    const hoverId = (
      recorded(record).find((m) => m.method === "textDocument/hover") as {
        id: number;
      }
    ).id;
    expect(sent(record, "$/cancelRequest")[0]).toEqual({
      id: hoverId,
    });
  });

  it("starts a server that crashed again, its documents reopened as they are now, then leaves it failed past the rule", async () => {
    const { dir, file, record } = project();
    const { page, heard } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
    });
    page.notify("doc/open", anOpening(file, "one\n"));
    await told(heard, "lsp/provides");
    let version = 1;
    const opens = () => sent(record, "textDocument/didOpen");
    for (let crash = 1; crash <= 5; crash++) {
      page.notify("doc/change", retyped(++version, `CRASH ${crash}\n`));
      await expect.poll(() => opens().length, SLOW).toBe(crash + 1);
      expect(opens().at(-1)!.textDocument).toMatchObject({
        version,
        text: `CRASH ${crash}\n`,
      });
    }
    const info = await page.request("lsp/info", null);
    expect(info.instances[0]).toMatchObject({ restarts: 5 });
    // The sixth in the window is past the rule.
    page.notify("doc/change", retyped(++version, "CRASH 6\n"));
    await expect
      .poll(async () => await first(page), SLOW)
      .toMatchObject({
        state: "failed",
        message: expect.stringContaining("fake: crashing as asked") as unknown,
      });
    expect(last(heard, "lsp/provides")).toEqual({
      doc: 1,
      servers: [],
    });
    await page.request("lsp/restart", { server: "fake" });
    await expect
      .poll(async () => (await first(page))?.state, SLOW)
      .toBe("running");
  });

  it("answers a rename with the page's version, and gives a server's applyEdit to the page in the core's shape", async () => {
    const { dir, file, record } = project();
    const { page, heard, edits } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
    });
    page.notify("doc/open", anOpening(file, "main x\n", { version: 7 }));
    await told(heard, "lsp/provides");
    const line = (from: number, to: number) => ({
      startLineNumber: 1,
      startColumn: from,
      endLineNumber: 1,
      endColumn: to,
    });
    expect(
      await ask(page, "rename", {
        pos: { lineNumber: 1, column: 1 },
        newName: "start",
      }),
    ).toEqual([
      {
        kind: "edit",
        file: { on: "machine", path: file },
        version: 7,
        edits: [{ range: line(1, 5), text: "start" }],
      },
    ]);
    page.notify("doc/change", retyped(8, "APPLY\n"));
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
            kind: "edit",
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
    });
    page.notify("doc/open", anOpening(file, "main x\n", { version: 7 }));
    await told(heard, "lsp/provides");
    const renamed = ask(page, "rename", {
      pos: { lineNumber: 1, column: 1 },
      newName: "unversioned",
    });
    page.notify("doc/change", retyped(8, "// typed\nmain x\n"));
    expect(await renamed).toMatchObject([
      { file: { on: "machine", path: file }, version: 7 },
    ]);
  });

  it("answers references, symbols, formatting and code actions, and a command runs while the server's own edit is applied", async () => {
    const { dir, file, record } = project();
    const { page, heard, edits } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
    });
    page.notify("doc/open", anOpening(file, "main x\nfn run\n"));
    await told(heard, "lsp/provides");
    const references = await ask(page, "references", {
      pos: { lineNumber: 1, column: 1 },
    });
    expect(references.map((one) => one.range.startLineNumber)).toEqual([1, 2]);
    expect(references[0].file).toEqual({ on: "machine", path: file });
    const symbols = await ask(page, "documentSymbol", {});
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
    const actions = await ask(page, "codeAction", { range });
    expect(actions[0]).toMatchObject({ title: "Fix it", preferred: true });
    expect(actions[0].edit).toMatchObject([{ edits: [{ text: "fixed" }] }]);
    const fmt = await ask(page, "rangeFormatting", {
      range,
      indentSize: 2,
      insertSpaces: false,
    });
    expect(fmt[0].text).toBe("fmt tabSize=2 insertSpaces=false\n");
    const whole = await ask(page, "formatting", {
      indentSize: 8,
      insertSpaces: true,
    });
    expect(whole[0].text).toBe("fmt tabSize=8 insertSpaces=true\n");
    expect(
      await ask(page, "executeCommand", {
        server: "fake",
        command: actions[0].command!,
      }),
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
      },
      { env: { ...process.env, FAKE_DEFINITION_URI: pathToUri(outside) } },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    page.notify("doc/open", anOpening("/elsewhere/a.rs", "y\n", { doc: 2 }));
    await told(heard, "lsp/provides");
    // The server records the didOpen when it reads it, which may be after the
    // page heard what it provides.
    await expect
      .poll(
        () =>
          sent(container.record, "textDocument/didOpen")[0].textDocument
            .uri as unknown,
        SLOW,
      )
      .toBe(pathToUri(container.file));
    expect(recorded(container.record)[0]!.params.rootUri).toBe(
      pathToUri(container.dir),
    );
    await expect
      .poll(() => standing(heard, 2, "fake"), SLOW)
      .toEqual({
        name: "fake",
        state: "none",
        reason:
          "/elsewhere/a.rs はコンテナのどのマウントにもないため、コンテナの言語サーバーには渡せません",
      });
    // The fake server's own `configured …` message alone.
    expect(
      heard
        .filter((h) => h.method === "lsp/message")
        .every((h) =>
          (h.params as { text: string }).text.startsWith("configured "),
        ),
    ).toBe(true);
    expect(
      await ask(page, "definition", { pos: { lineNumber: 1, column: 1 } }),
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

  it("stops its servers when the Workspace is inactive, keeps the documents, and gives them again with diagnostics when it is active", async () => {
    const { dir, file, record } = project();
    const { client, page, heard } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
    });
    page.notify("doc/open", anOpening(file, "x\n"));
    const diagnostics = () =>
      heard.filter(
        (h) =>
          h.method === "lsp/diagnostics" &&
          (h.params as { diagnostics: unknown[] }).diagnostics.length > 0,
      ).length;
    await expect.poll(diagnostics, SLOW).toBe(1);
    client.suspend();
    await expect
      .poll(
        () => methods(record).filter((m) => m === "shutdown" || m === "exit"),
        SLOW,
      )
      .toEqual(["shutdown", "exit"]);
    await expect
      .poll(async () => (await first(page))?.state, SLOW)
      .toBe("idle");
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toMatchObject({
        state: "stopped",
        reason:
          "ワークスペースが非アクティブなので止めています。アクティブになると起動し直します",
      });
    client.resume();
    await expect.poll(() => sent(record, "initialize").length, SLOW).toBe(2);
    await expect
      .poll(
        () =>
          sent(record, "textDocument/didOpen").map(
            (params) => params.textDocument.text as string,
          ),
        SLOW,
      )
      .toEqual(["x\n", "x\n"]);
    await expect.poll(diagnostics, SLOW).toBe(2);
    await stands(heard, "running");
  });

  it("starts no server on a change of the settings while the Workspace is inactive, and one process once it is active", async () => {
    const { dir, file, record } = project();
    const { client, page } = setup({
      folder: dir,
      servers: [fakeConfig(record)],
    });
    page.notify("doc/open", anOpening(file, "x\n"));
    const state = async () => (await first(page))?.state;
    const started = () => sent(record, "initialize").length;
    await expect.poll(state, SLOW).toBe("running");
    client.suspend();
    await expect.poll(state, SLOW).toBe("idle");
    client.setWorkspaceSettings({ fake: { a: 1 } }, true);
    await page.request("lsp/restart", { server: null });
    expect(await state()).toBe("idle");
    client.resume();
    await expect.poll(state, SLOW).toBe("running");
    expect(started()).toBe(2);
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
    });
    page.notify("doc/open", anOpening(file, "x\n"));
    const state = async () => await first(page);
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
    });
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect
      .poll(async () => (await first(page))?.state, SLOW)
      .toBe("running");
    expect(await page.request("lsp/stop", { server: null })).toEqual({
      servers: ["fake"],
    });
    expect((await page.request("lsp/info", null)).instances).toEqual([]);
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
    expect(await page.request("lsp/restart", { server: "fake" })).toEqual({
      servers: ["fake"],
    });
    await stands(heard, "running");
  });

  it("fails a server whose program is not on PATH, naming the directories searched", async () => {
    const { dir, file } = project();
    const { page, heard, failing } = setup(
      {
        folder: dir,
        servers: [fakeConfig("", { command: ["no-such-language-server"] })],
      },
      { env: { PATH: "/nowhere/a:/nowhere/b" } },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect
      .poll(async () => await first(page), SLOW)
      .toEqual({
        name: "fake",
        languages: ["rust"],
        from: "settings",
        state: "failed",
        message:
          "fake: プログラム no-such-language-server が PATH にありません（探した場所: /nowhere/a, /nowhere/b）",
      });
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toMatchObject({
        state: "failed",
        reason:
          "fake: プログラム no-such-language-server が PATH にありません（探した場所: /nowhere/a, /nowhere/b）",
      });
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
    await stands(heard, "failed");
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
      },
      { checkProgram: async () => refusal("it is another's program") },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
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
      },
      {
        env: { ...process.env, ...env },
        checkProgram: async ({ root }) => {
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
      made.page.notify("doc/open", anOpening(path, "x\n", { doc }));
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
    await stands(heard, "running");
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
    await stands(heard, "running");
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
      { folder: dir, servers: [fakeConfig(record)] },
      { env: { ...process.env, FAKE_DEFINITION_URI: pathToUri(innerFile) } },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    await stands(heard, "running");
    await ask(page, "definition", { pos: { lineNumber: 1, column: 1 } });
    page.notify("doc/open", anOpening(innerFile, "x\n", { doc: 2 }));
    await expect
      .poll(() => standing(heard, 2, "fake"), SLOW)
      .toMatchObject({ state: "running", root: inner });
  });

  /** A main that answers each question of a program when the test does. */
  function heldMain() {
    const answers: ((refused: ProgramRefused | undefined) => void)[] = [];
    const checkProgram = () =>
      new Promise<ProgramRefused | undefined>((resolve) => {
        answers.push(resolve);
      });
    return { answers, checkProgram };
  }

  it("asks again, once spawned, when trust changed while it was asked", async () => {
    const { dir, file, record } = project();
    const { answers, checkProgram } = heldMain();
    const { page, client } = setup(
      { folder: dir, servers: [fakeConfig(record)] },
      { checkProgram },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect.poll(() => answers.length, SLOW).toBe(1);
    client.recheck();
    answers[0]!(undefined);
    await expect.poll(() => answers.length, SLOW).toBe(2);
    answers[1]!(refusal("its repository's trust was taken back"));
    await expect
      .poll(async () => (await instance(page))?.message, SLOW)
      .toBe(
        "fake を停止しました: its repository's trust was taken back (:lsp restart で起動し直すと、もう一度確かめます)",
      );
  });

  it("asks again when it was refused under a trust that changed while it was asked", async () => {
    const { dir, file, record } = project();
    const { answers, checkProgram } = heldMain();
    const { page, client } = setup(
      { folder: dir, servers: [fakeConfig(record)] },
      { checkProgram },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect.poll(() => answers.length, SLOW).toBe(1);
    client.recheck();
    answers[0]!(
      refusal("which folders are trusted changed each time it was judged"),
    );
    await expect.poll(() => answers.length, SLOW).toBe(2);
    answers[1]!(undefined);
    await expect
      .poll(async () => (await instance(page))?.state, SLOW)
      .toBe("running");
  });

  it("looks for a bare name in PATH's absolute folders only, and fails a relative program", async () => {
    const { dir, file } = project();
    mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
    for (const where of [dir, join(dir, "node_modules", ".bin")]) {
      shellProgram(join(where, "planted"), "exit 0");
    }
    expect(
      resolveProgram("planted", { PATH: `.:./node_modules/.bin:/nowhere/a` }),
    ).toEqual({ kind: "missing", searched: ["/nowhere/a"] });
    const asked: (readonly string[])[] = [];
    const { page } = setup(
      {
        folder: dir,
        servers: [fakeConfig("", { command: ["./node_modules/.bin/planted"] })],
      },
      {
        checkProgram: async ({ argv }) => {
          asked.push(argv);
          return undefined;
        },
      },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect
      .poll(async () => (await instance(page))?.message, SLOW)
      .toBe(
        "fake: プログラムが相対パスで指定されています。絶対パスか PATH 上の名前で指定してください（./node_modules/.bin/planted が指すプログラムは、言語サーバーが起動する場所によって変わります）",
      );
    expect(asked).toEqual([]);
  });

  /** The fake server started by a shell that writes down its `PATH`. */
  function tellingItsPath(dir: string, record: string) {
    const seen = join(dir, "path.txt");
    return {
      command: [
        "/bin/sh",
        "-c",
        `printf %s "$PATH" > "${seen}"; exec "${process.execPath}" "${FAKE}" "${record}"`,
      ],
      path: () => (existsSync(seen) ? readFileSync(seen, "utf8") : ""),
    };
  }

  it("gives a server a PATH of absolute folders only, so its own #!/usr/bin/env finds nothing in the folder", async () => {
    const { dir, file, record } = project();
    const { command, path } = tellingItsPath(dir, record);
    const { page } = setup(
      {
        folder: dir,
        servers: [
          fakeConfig(record, {
            command,
          }),
        ],
      },
      { env: { PATH: ".:./node_modules/.bin:/usr/bin:/bin" } },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect.poll(path, SLOW).toBe("/usr/bin:/bin");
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
    const { command, path } = tellingItsPath(dir, record);
    const { page } = setup(
      {
        folder: dir,
        servers: [
          fakeConfig(record, {
            command,
            // The server's own env (a part's ${node}'s, or its
            // resolveLaunch's) sets PATH over the host's.
            env: { PATH: "./node_modules/.bin:/opt/tool/bin" },
          }),
        ],
      },
      { env: { PATH: "/usr/bin:/bin" } },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect.poll(path, SLOW).toBe("/opt/tool/bin");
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
        workspaceSettings: { ruff: { path: ["/nowhere/ruff"] } },
      },
      {
        checkProgram: async ({ server, argv, programs }) => {
          expect(server).toBe("fake");
          asked.push({ argv, programs });
          return refuse;
        },
      },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect
      .poll(async () => (await instance(page))?.message, SLOW)
      .toBe(
        "fake を起動しません: it is in an untrusted work tree (:lsp restart で起動し直すと、もう一度確かめます)",
      );
    const node = resolveProgram("node", process.env);
    expect(asked[0]).toEqual({
      argv: [node.kind === "found" ? node.path : "", FAKE, record],
      programs: [{ key: "ruff.path", value: "/nowhere/ruff" }],
    });
    expect(recorded(record)).toEqual([]);
    refuse = undefined;
    await page.request("lsp/restart", { server: "fake" });
    await expect
      .poll(async () => (await instance(page))?.state, SLOW)
      .toBe("running");
    refuse = refusal("its repository's trust was taken back");
    client.recheck();
    await expect
      .poll(async () => (await instance(page))?.message, SLOW)
      .toBe(
        "fake を停止しました: its repository's trust was taken back (:lsp restart で起動し直すと、もう一度確かめます)",
      );
  });

  it("stops reading a server while the host's way out is full, and reads on once it drains", async () => {
    const { dir, file, record } = project();
    const gate = new WriteGate();
    const { page, heard } = setup(
      { folder: dir, servers: [fakeConfig(record)] },
      { outbound: gate },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    const shown = () => last(heard, "lsp/diagnostics")?.diagnostics[0]?.message;
    await expect.poll(shown, SLOW).toBe("version 1");
    gate.full();
    // The chunk in hand when it filled, or the first after, is read; a later
    // one waits for the drain.
    const change = async (version: number) => {
      page.notify("doc/change", retyped(version, `${String(version)}\n`));
      await expect
        .poll(() => sent(record, "textDocument/didChange").length, SLOW)
        .toBe(version - 1);
      await new Promise((resolve) => setTimeout(resolve, 200));
    };
    await change(2);
    await change(3);
    expect(["version 1", "version 2"]).toContain(shown());
    gate.drained();
    await expect.poll(shown, SLOW).toBe("version 3");
  });

  it("gives a part its own server: messages both ways, and its middleware on DevHub's traffic", async () => {
    const { dir, file, record } = project();
    const { client, page, heard } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          source: { kind: "part", repository: anExtension("o/ext") },
          rootMarkers: [],
        }),
        fakeConfig(record, { name: "theirs", languages: ["python"] }),
      ],
    });
    const broker = brokerOf(client);
    const message = (method: string, params: JsonValue) => ({
      repository: anExtension("o/ext"),
      server: "fake",
      method,
      params,
    });
    await expect(
      broker.request("lsp/part/request", message("fake/echo", { a: 1 })),
    ).rejects.toThrow("fake is not running");
    await expect(
      broker.request("lsp/part/request", {
        ...message("fake/echo", {}),
        repository: anExtension("o/other"),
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
    broker.notify(
      "lsp/part/hooks",
      hooksOf({
        notifications: ["fake/pong", "fake/answered"],
        requests: ["fake/ask"],
        send: ["textDocument/didOpen", "textDocument/didChange", "initialize"],
        receive: ["textDocument/publishDiagnostics", "textDocument/hover"],
      }),
    );
    page.notify("doc/open", anOpening(file, "x\n"));
    await told(heard, "lsp/provides");
    await expect
      .poll(
        () => sent(record, "textDocument/didOpen")[0]?.textDocument.text,
        SLOW,
      )
      .toBe("hooked\n");
    await expect
      .poll(() => last(heard, "lsp/diagnostics")?.diagnostics, SLOW)
      .toEqual([]);
    expect(hooked).not.toContain("send initialize");
    expect(
      await broker.request("lsp/part/request", message("fake/echo", { a: 1 })),
    ).toEqual({ echo: { a: 1 } });
    broker.notify("lsp/part/notify", message("fake/ping", { n: 2 }));
    await expect
      .poll(() => notified, SLOW)
      .toEqual([
        message("fake/pong", { n: 2 }),
        message("fake/answered", {
          answer: { asked: "fake/ask", with: { n: 2 } },
        }),
      ]);
    await ask(page, "hover", { pos: { lineNumber: 1, column: 1 } });
    expect(hooked).toContain("receive textDocument/hover");
    // The hook fails: the change is sent as it was.
    page.notify("doc/change", retyped(2, "z\n"));
    await expect
      .poll(() => sent(record, "textDocument/didChange").length, SLOW)
      .toBe(1);
    expect(hooked).toContain("send textDocument/didChange");
    broker.notify("lsp/part/hooks", hooksOf({}));
    const before = hooked.length;
    page.notify("doc/change", retyped(3, "y\n"));
    await expect
      .poll(() => last(heard, "lsp/diagnostics")?.diagnostics[0]?.message, SLOW)
      .toBe("version 3");
    expect(hooked.length).toBe(before);
    broker.notify(
      "lsp/part/hooks",
      hooksOf({
        requests: ["fake/ask"],
        ignored: { "fake/pong": "a test's reason" },
      }),
    );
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
      });
      page.notify("doc/open", anOpening(file, text, { language: "python" }));
      await expect
        .poll(() => last(heard, "lsp/diagnostics")?.diagnostics, {
          timeout: 30_000,
          interval: 200,
        })
        .toEqual([
          expect.objectContaining({
            severity: "error",
            range: expect.objectContaining({ startLineNumber: 4 }) as unknown,
          }),
        ]);
      const hover = (await ask(
        page,
        "hover",
        { pos: { lineNumber: 1, column: 6 } },
        { server: "pyright" },
      )) as { markdown: string };
      expect(hover.markdown).toContain("greet");
      // Pyright gives no range.
      expect(
        last(heard, "lsp/provides")?.servers[0]?.triggers?.completion,
      ).toContain(".");
      const completion = await ask(
        page,
        "completion",
        { pos: { lineNumber: 4, column: 12 } },
        { server: "pyright" },
      );
      expect(completion.items).toContainEqual(
        expect.objectContaining({ label: "greet", insertText: "greet" }),
      );
      const help = await ask(
        page,
        "signatureHelp",
        { pos: { lineNumber: 4, column: 16 }, trigger: "(" },
        { server: "pyright" },
      );
      expect(help?.signatures[0]?.label).toBe("(name: str) -> str");
      expect(help?.activeParameter).toBe(0);
      expect(last(heard, "lsp/provides")?.servers[0]?.features).not.toContain(
        "semanticTokens",
      );
      const definition = await ask(
        page,
        "definition",
        { pos: { lineNumber: 4, column: 10 } },
        { server: "pyright" },
      );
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
      const renamed = await ask(
        page,
        "rename",
        { pos: { lineNumber: 1, column: 6 }, newName: "hello" },
        { server: "pyright" },
      );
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
          source: { kind: "part", repository: anExtension("o/ext") },
          rootMarkers: [],
        }),
      ],
    });
    const broker = brokerOf(client);
    const told: unknown[] = [];
    broker.on("lsp/part/notification", (one) => told.push(one));
    page.notify("doc/open", anOpening(file, "let x = \n", { version: 3 }));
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
    const answer = (await ask(page, "inlineCompletion", {
      pos: { lineNumber: 1, column: 9 },
      invoked: false,
      indentSize: 4,
      insertSpaces: true,
    })) as { items: { insertText: string; source: JsonValue }[] };
    expect(answer.items.map((one) => one.insertText)).toEqual([
      "42; // v3 tab 4",
    ]);
    const item = answer.items[0]!.source;
    page.notify("lsp/inline", {
      doc: 1,
      server: "fake",
      kind: "shown",
      item,
    });
    broker.notify(
      "lsp/part/hooks",
      hooksOf({
        notifications: [
          "devhub/inlineCompletion/didShow",
          "devhub/inlineCompletion/didPartiallyAccept",
        ],
      }),
    );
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
          repository: anExtension("o/ext"),
          server: "fake",
          method: "devhub/inlineCompletion/didShow",
          params: { item },
        },
        {
          repository: anExtension("o/ext"),
          server: "fake",
          method: "devhub/inlineCompletion/didPartiallyAccept",
          params: { item, acceptedLength: 3 },
        },
      ]);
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
          source: { kind: "part", repository: anExtension("o/ext") },
          rootMarkers: [],
        }),
      ],
    });
    const broker = brokerOf(client);
    page.notify("doc/open", anOpening(file, "let x = \n"));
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
    const hooks = (status: LspServerStatus | null) => {
      broker.notify("lsp/part/hooks", hooksOf({ status }));
    };
    const signedOut: LspServerStatus = {
      text: "Not signed in",
      tone: "warning",
      detail: "You are not signed into GitHub.",
      serving: false,
    };
    hooks(signedOut);
    const lastStatus = () =>
      last(heard, "lsp/serversChanged")?.servers[0]?.status;
    await expect.poll(lastStatus, SLOW).toEqual(signedOut);
    await expect.poll(() => provided().at(-1), SLOW).toEqual([]);
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toMatchObject({
        state: "off",
        reason:
          "拡張機能が止めています: Not signed in (You are not signed into GitHub.)",
      });
    hooks(null);
    await expect.poll(lastStatus, SLOW).toBeUndefined();
    await expect
      .poll(() => provided().at(-1)?.includes("inlineCompletion"), SLOW)
      .toBe(true);
    const before = provided().length;
    hooks({ text: "Busy", tone: "info", serving: true });
    await expect.poll(lastStatus, SLOW).toEqual({
      text: "Busy",
      tone: "info",
      serving: true,
    });
    expect(provided()).toHaveLength(before);
    broker.close();
    await expect.poll(lastStatus, SLOW).toBeUndefined();
  }, 30_000);
});

describe("the UI host's servers", () => {
  function uiHost(servers: HostedServer[], folders: Record<string, string>) {
    const { client } = clientOf(
      { folder: null, servers },
      { folderOf: async (workspaceId) => folders[workspaceId] ?? null },
    );
    brokerOf(client);
    return {
      client,
      pageOf: (workspace: string) => pageOn(client, aWorkspaceId(workspace)),
    };
  }

  /** A server a part of an extension gives every Workspace, for documents of every language. */
  const ghost = (record: string, over: Partial<HostedServer> = {}) =>
    fakeConfig(record, {
      name: "ghost",
      source: { kind: "part", repository: anExtension("o/copilot") },
      languages: ["*"],
      rootMarkers: [],
      settings: {},
      ...over,
    });

  const open = (page: RpcPeer, doc: number, path: string, language: string) =>
    page.notify("doc/open", anOpening(path, "hello\n", { doc, language }));

  it("runs one server for every page, the paths unchanged, each Workspace's folder told, one document per path", async () => {
    const dir = scratch();
    const record = join(dir, "record.jsonl");
    const local = join(dir, "local");
    mkdirSync(local);
    const { pageOf } = uiHost(
      [
        ghost(record, {
          env: { FAKE_FOLDERS: "1" },
        }),
      ],
      { w1: local, w2: "/home/someone/on-ssh" },
    );
    const one = pageOf("w1");
    const two = pageOf("w2");
    open(one.page, 1, join(local, "a.py"), "python");
    await expect
      .poll(() => sent(record, "textDocument/didOpen").length > 0, SLOW)
      .toBe(true);
    open(two.page, 1, "/home/someone/on-ssh/b.rs", "rust");
    open(two.page, 2, join(local, "a.py"), "python");
    await expect
      .poll(
        () => sent(record, "workspace/didChangeWorkspaceFolders").length,
        SLOW,
      )
      .toBe(1);
    await expect
      .poll(() => standing(two.heard, 2, "ghost")?.reason, SLOW)
      .toContain("別のワークスペースのエディタでも");
    expect(standing(two.heard, 2, "ghost")?.state).toBe("none");
    expect(standing(one.heard, 1, "ghost")?.state).toBe("running");
    expect(sent(record, "initialize")).toHaveLength(1);
    const init = sent(record, "initialize")[0];
    expect(init.rootUri).toBe(pathToUri(local));
    expect(init.workspaceFolders).toEqual([
      { uri: pathToUri(local), name: "local" },
    ]);
    expect(
      sent(record, "textDocument/didOpen").map(
        (params) => params.textDocument.uri,
      ),
    ).toEqual([
      pathToUri(join(local, "a.py")),
      pathToUri("/home/someone/on-ssh/b.rs"),
    ]);
    expect(sent(record, "workspace/didChangeWorkspaceFolders")[0]).toEqual({
      event: {
        added: [{ uri: pathToUri("/home/someone/on-ssh"), name: "on-ssh" }],
        removed: [],
      },
    });
    // The SSH Workspace's page lets go: its folder is removed.
    two.page.notify("doc/close", { doc: 1 });
    await expect
      .poll(
        () => sent(record, "workspace/didChangeWorkspaceFolders").length,
        SLOW,
      )
      .toBe(2);
    expect(
      sent(record, "workspace/didChangeWorkspaceFolders").at(-1).event.removed,
    ).toEqual([{ uri: pathToUri("/home/someone/on-ssh"), name: "on-ssh" }]);
  }, 30_000);

  it("tells a server that was still starting the folder added meanwhile, once it runs", async () => {
    const dir = scratch();
    const record = join(dir, "record.jsonl");
    const answers = join(dir, "answers");
    const local = join(dir, "local");
    mkdirSync(local);
    const { pageOf } = uiHost(
      [
        ghost(record, {
          env: { FAKE_FOLDERS: "1", FAKE_INITIALIZE_WAITS_FOR: answers },
        }),
      ],
      { w1: local, w2: "/home/user/on-ssh" },
    );
    open(pageOf("w1").page, 1, join(local, "a.py"), "python");
    await expect.poll(() => methods(record), SLOW).toContain("initialize");
    const two = pageOf("w2").page;
    open(two, 1, "/home/user/on-ssh/b.rs", "rust");
    // Answered after the open before it was taken.
    await two.request("lsp/trace/read", null);
    writeFileSync(answers, "");
    await expect
      .poll(() => methods(record), SLOW)
      .toContain("workspace/didChangeWorkspaceFolders");
    expect(
      sent(record, "workspace/didChangeWorkspaceFolders")[0].event,
    ).toEqual({
      added: [{ uri: pathToUri("/home/user/on-ssh"), name: "on-ssh" }],
      removed: [],
    });
  }, 30_000);

  it("takes its servers again live: a new one is given the documents already open, a gone one stops", async () => {
    const dir = scratch();
    const first = join(dir, "first.jsonl");
    const late = join(dir, "late.jsonl");
    const { client, pageOf } = uiHost([ghost(first)], { w1: dir });
    const one = pageOf("w1");
    open(one.page, 1, join(dir, "a.py"), "python");
    await expect
      .poll(() => sent(first, "textDocument/didOpen").length > 0, SLOW)
      .toBe(true);
    client.reconfigure([
      ghost(late, {
        name: "late",
        source: { kind: "part", repository: anExtension("o/other") },
        languages: ["python"],
      }),
    ]);
    await expect
      .poll(
        () =>
          sent(late, "textDocument/didOpen").map(
            (params) => params.textDocument.uri,
          ),
        SLOW,
      )
      .toEqual([pathToUri(join(dir, "a.py"))]);
    await expect
      .poll(() => sent(first, "shutdown").length > 0, SLOW)
      .toBe(true);
    await expect
      .poll(
        () => last(one.heard, "lsp/serversChanged")?.servers.map((s) => s.name),
        SLOW,
      )
      .toEqual(["late"]);
  }, 30_000);
});

describe("roots and features a server's settings choose", () => {
  it("a glob marker matches a directory's entries, the nearest first", () => {
    const dir = makeTempDir("lsp-root-glob-");
    mkdirSync(join(dir, "app", "src"), { recursive: true });
    writeFileSync(join(dir, "All.sln"), "");
    writeFileSync(join(dir, "app", "App.csproj"), "");
    const file = join(dir, "app", "src", "Program.cs");
    expect(rootOf(file, ["*.csproj", "*.sln", ".git"])).toBe(join(dir, "app"));
    expect(rootOf(file, ["*.sln"])).toBe(dir);
    expect(rootOf(file, ["{All,Other}.sln"])).toBe(dir);
    expect(rootOf(file, ["?pp.csproj"])).toBe(join(dir, "app"));
    expect(rootOf(file, ["*.fsproj"])).toBeUndefined();
    expect(rootOf(file, ["*.csp"])).toBeUndefined();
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
    });
    const open = (doc: number, path: string) => {
      page.notify(
        "doc/open",
        anOpening(path, "export {};\n", { doc, language: "typescript" }),
      );
    };
    open(1, join(dir, "plain", "a.ts"));
    open(2, join(dir, "deno", "b.ts"));
    await expect
      .poll(() => sent(record, "textDocument/didOpen").length, SLOW)
      .toBe(1);
    expect(sent(record, "initialize").map((params) => params.rootUri)).toEqual([
      pathToUri(join(dir, "deno")),
    ]);
    expect(sent(record, "textDocument/didOpen")[0].textDocument.uri).toBe(
      pathToUri(join(dir, "deno", "b.ts")),
    );
    const info = await page.request("lsp/info", null);
    expect(info.instances.map((one) => one.root)).toEqual([join(dir, "deno")]);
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
    });
    page.notify("doc/open", anOpening(file, "fn main() {}\n"));
    await expect
      .poll(() => last(heard, "lsp/provides")?.servers[0]?.features, SLOW)
      .toEqual(expect.arrayContaining(["completion", "definition"]));
    const provides = last(heard, "lsp/provides")!;
    for (const off of ["hover", "semanticTokens", "signatureHelp"])
      expect(provides.servers[0]!.features).not.toContain(off);
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toMatchObject({
        state: "running",
        reason: "disable: semanticTokens, hover, signatureHelp, inlayHint",
      });
    expect(provides.servers[0]!.triggers).toEqual({ completion: ["."] });
    const init = sent(record, "initialize")[0];
    for (const off of ["semanticTokens", "hover", "signatureHelp", "inlayHint"])
      expect(init.capabilities.textDocument).not.toHaveProperty(off);
    expect(init.capabilities.textDocument.completion).toBeDefined();
    await expect(
      ask(page, "hover", { pos: { lineNumber: 1, column: 4 } }),
    ).rejects.toThrow(/hover is switched off/u);
    expect(sent(record, "textDocument/hover").length > 0).toBe(false);
  }, 30_000);
});

describe("the settings tree", () => {
  it("answers workspace/configuration and initializationOptions from them, over the server's own defaults, and tells a change", async () => {
    const { dir, file, record } = project();
    const { client, page } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          initOptions: { mine: true, check: { command: "check" } },
          initOptionsSection: "rust-analyzer",
        }),
      ],
      workspaceSettings: {
        fake: { answer: 1, fromWorkspace: true },
        "rust-analyzer": { check: { command: "clippy" } },
      },
    });
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect
      .poll(() => recorded(record).find((m) => m.method === undefined), SLOW)
      .toMatchObject({ result: [{ answer: 1, fromWorkspace: true }] });
    expect(sent(record, "initialize")[0].initializationOptions).toEqual({
      check: { command: "clippy" },
      mine: true,
    });
    const told = (): unknown[] =>
      sent(record, "workspace/didChangeConfiguration").map(
        (params) => params.settings,
      );
    expect(told()[0]).toEqual({
      fake: { answer: 1, fromWorkspace: true },
      "rust-analyzer": { check: { command: "clippy" } },
    });
    client.setWorkspaceSettings({ fake: { fromWorkspace: "again" } });
    await expect.poll(() => told().length, SLOW).toBe(2);
    expect(told()[1]).toEqual({
      fake: { answer: 42, fromWorkspace: "again" },
    });
    const initialized = (): unknown[] =>
      sent(record, "initialize").map((params) => params.initializationOptions);
    client.setWorkspaceSettings({ "rust-analyzer": { check: {} } }, true);
    await expect.poll(() => initialized().length, SLOW).toBe(2);
    expect(initialized()[1]).toEqual({
      check: { command: "check" },
      mine: true,
    });
    await expect.poll(() => told().length, SLOW).toBe(3);
    expect(told()[2]).toEqual({
      fake: { answer: 42 },
      "rust-analyzer": { check: {} },
    });
  });

  it("runs the ruff ruff.path names, answers python.defaultInterpreterPath as python.pythonPath, and fails on a ruff.path that is not there", async () => {
    const { dir, file, record } = project();
    mkdirSync(join(dir, ".venv", "bin"), { recursive: true });
    const ruff = shellProgram(
      join(dir, ".venv", "bin", "ruff"),
      `exec "${process.execPath}" "${FAKE}" "${record}"`,
    );
    const settings = {
      ruff: { path: ["${workspaceFolder}/nope/ruff", ".venv/bin/ruff"] },
      python: { defaultInterpreterPath: "${workspaceFolder}/.venv/bin/python" },
    };
    const { page } = setup({
      folder: dir,
      servers: [
        fakeConfig(record, {
          command: ["ruff", "server"],
          settings: {},
        }),
      ],
      workspaceSettings: settings,
    });
    page.notify("doc/open", anOpening(file, "x\n"));
    // Sent after `initialized`, so waited for itself.
    await expect
      .poll(
        () => sent(record, "workspace/didChangeConfiguration").length > 0,
        SLOW,
      )
      .toBe(true);
    const [told] = sent(record, "workspace/didChangeConfiguration");
    expect(told.settings.python).toEqual({
      defaultInterpreterPath: join(dir, ".venv/bin/python"),
      pythonPath: join(dir, ".venv/bin/python"),
    });
    expect(await instance(page)).toMatchObject({
      command: [ruff, "server"],
      state: "running",
    });
    const missing = project();
    const failed = setup({
      folder: missing.dir,
      servers: [fakeConfig(missing.record, { command: ["ruff"] })],
      workspaceSettings: { ruff: { path: ["/nowhere/ruff"] } },
    });
    failed.page.notify("doc/open", anOpening(missing.file, "x\n"));
    await expect
      .poll(async () => (await instance(failed.page))?.message, SLOW)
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
          source: { kind: "part", repository: anExtension("o/ext") },
          command: ["not-a-program-anywhere", "--stdio"],
          rootMarkers: [],
        }),
      ],
      workspaceSettings: { fake: { venv: ".venv" } },
    });
    const broker = brokerOf(client);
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
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect
      .poll(async () => (await instance(page))?.state, SLOW)
      .toBe("running");
    expect(asked[0]).toEqual({
      repository: anExtension("o/ext"),
      server: "fake",
      launch: {
        command: ["not-a-program-anywhere", "--stdio"],
        env: {},
        root: dir,
        settings: { fake: { answer: 42, venv: ".venv" } },
      },
    });
    expect((await instance(page))?.command).toEqual([
      process.execPath,
      FAKE,
      record,
    ]);
    fail = true;
    await page.request("lsp/restart", { server: "fake" });
    await expect
      .poll(async () => (await instance(page))?.message, SLOW)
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
    page.notify(
      "doc/open",
      anOpening(file, "fn main() {}\n", { withheld: ["fake"] }),
    );
    const hover = () =>
      ask(page, "hover", { pos: { lineNumber: 1, column: 4 } });
    await expect(hover()).rejects.toThrow(/fake does not serve/u);
    expect(recorded(record)).toEqual([]);
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toEqual({
        name: "fake",
        state: "off",
        reason: "この文書では fake.enabled が false です",
      });
    expect((await first(page))?.state).toBe("idle");

    page.notify("doc/withheld", { doc: 1, withheld: [] });
    await expect
      .poll(
        () => last(heard, "lsp/provides")?.servers.map((one) => one.name),
        SLOW,
      )
      .toEqual(["fake"]);
    expect(await hover()).toEqual({ markdown: "hover at 0:3" });

    page.notify("doc/withheld", { doc: 1, withheld: ["fake"] });
    await expect
      .poll(
        () =>
          methods(record).filter(
            (m) => m?.startsWith("textDocument/did") === true,
          ),
        SLOW,
      )
      .toEqual(["textDocument/didOpen", "textDocument/didClose"]);
    await expect
      .poll(() => last(heard, "lsp/provides"), SLOW)
      .toEqual({ doc: 1, servers: [] });
    await expect(hover()).rejects.toThrow(/fake does not serve/u);
    page.notify("doc/change", retyped(2, "fn other() {}\n"));
    page.notify("doc/withheld", { doc: 1, withheld: [] });
    await expect
      .poll(() => sent(record, "textDocument/didOpen").length, SLOW)
      .toBe(2);
    const reopened = sent(record, "textDocument/didOpen").at(-1).textDocument;
    expect(reopened).toMatchObject({ version: 2, text: "fn other() {}\n" });
    expect(sent(record, "textDocument/didChange").length > 0).toBe(false);
  });
});

describe("how each server stands for a document (lsp/standing)", () => {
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
    });
    page.notify("doc/open", anOpening(file, "x\n"));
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
    await stands(heard, "running");
  });

  it("starts no server while the folder is not trusted, saying so, and each for the open documents once it is, until it is not", async () => {
    const { dir, file, record } = project();
    const untrusted = "フォルダを信頼していないため、起動していません";
    const { client, page, heard, wanted, failing } = setup({
      folder: dir,
      servers: [fakeConfig(record, { untrusted })],
    });
    page.notify("doc/open", anOpening(file, "x\n"));
    await expect
      .poll(() => standing(heard, 1, "fake"), SLOW)
      .toEqual({ name: "fake", state: "untrusted", reason: untrusted });
    expect(wanted).toEqual([["fake"]]);
    expect(recorded(record)).toEqual([]);
    client.reconfigure([fakeConfig(record)]);
    await stands(heard, "running");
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
        { folder: dir, servers: [fakeConfig(record)] },
        { env: { ...process.env, FAKE_IGNORES_SHUTDOWN: "1" } },
      );
      page.notify("doc/open", anOpening(file, "x\n"));
      await stands(heard, "running");
      const stopped = page.request("lsp/stop", { server: "fake" });
      await expect.poll(() => methods(record), SLOW).toContain("shutdown");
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
    });
    page.notify("doc/open", anOpening(file, "x\n"));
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
        { folder: dir, servers: [fakeConfig(record)] },
        { env: { ...process.env, FAKE_INITIALIZE_WAITS_FOR: answers } },
      );
      page.notify("doc/open", anOpening(file, "x\n"));
      await expect.poll(() => methods(record), SLOW).toContain("initialize");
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
      await stands(heard, "running");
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
      { folder: dir, servers: [fakeConfig(record)] },
      {
        checkProgram: () =>
          Promise.resolve(
            refusal("the program is in a repository that is not trusted"),
          ),
      },
    );
    page.notify("doc/open", anOpening(file, "x\n"));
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
      problems: [
        "settings.toml: [editor.language_servers.gopls] は拒否されました",
      ],
    });
    expect((await page.request("lsp/servers", null)).problems).toEqual([
      "settings.toml: [editor.language_servers.gopls] は拒否されました",
    ]);
    client.reconfigure([fakeConfig(record)]);
    await expect
      .poll(() => last(heard, "lsp/serversChanged")?.problems, SLOW)
      .toBeUndefined();
    expect(
      heard.filter((h) => h.method === "lsp/serversChanged").length,
    ).toBeGreaterThan(0);
  });
});
