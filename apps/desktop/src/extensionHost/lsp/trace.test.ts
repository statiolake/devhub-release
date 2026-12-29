/** The LSP trace's record (`trace.ts`): recording, pairing, limits, redaction. */

import { fnv1a } from "../../model/fnv1a.js";
import { REDACTED } from "../../model/secretShapes.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LspTraceStream } from "../../ipc/extensionHost.js";
import {
  LspTrace,
  TRACE_CHARS,
  TRACE_ENTRIES,
  TRACE_FLUSH_MS,
  TRACE_ITEMS,
  TRACE_STRING,
  keyHolds,
  redact,
  redactText,
  summaryOf,
  type TraceWatcher,
  jsonSize,
  TRACE_DEPTH,
} from "./trace.js";

function page(): TraceWatcher & {
  readonly heard: (readonly LspTraceStream[])[];
} {
  const heard: (readonly LspTraceStream[])[] = [];
  return {
    closed: false,
    heard,
    notify: (_method, { streams }) => {
      heard.push(streams);
    },
  };
}

/** A trace with one page that wants it, and the ring of `fake` at `/w`. */
function recording(full: readonly string[] = []) {
  const trace = new LspTrace();
  const watcher = page();
  trace.level(watcher, { on: true, full });
  const ring = trace.ring("fake", "/w");
  return { trace, watcher, ring };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("recording", () => {
  it("pairs a request with its response, both ways, with the elapsed time and the document", () => {
    const { ring } = recording();
    const uri = "file:///w/main.go";
    ring.message("out", {
      jsonrpc: "2.0",
      id: 7,
      method: "textDocument/completion",
      params: { textDocument: { uri }, position: { line: 4, character: 2 } },
    });
    ring.message("in", {
      jsonrpc: "2.0",
      id: 7,
      result: { isIncomplete: true, items: [{ label: "a" }, { label: "b" }] },
    });
    // The server asks; DevHub answers.
    ring.message("in", {
      jsonrpc: "2.0",
      id: 1,
      method: "workspace/configuration",
      params: { items: [{ section: "gopls" }] },
    });
    ring.message("out", { jsonrpc: "2.0", id: 1, result: [{}] });
    const [request, response, asked, answered] = ring.entries.slice(-4);
    expect(request).toMatchObject({
      kind: "request",
      dir: "out",
      method: "textDocument/completion",
      id: 7,
      doc: uri,
      summary: "main.go:5:3",
    });
    expect(response).toMatchObject({
      kind: "response",
      dir: "in",
      method: "textDocument/completion",
      id: 7,
      answers: request!.seq,
      doc: uri,
      summary: "2 items, incomplete",
    });
    expect(response!.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(asked).toMatchObject({
      kind: "request",
      dir: "in",
      summary: "gopls",
    });
    expect(answered).toMatchObject({
      kind: "response",
      dir: "out",
      method: "workspace/configuration",
      answers: asked!.seq,
    });
  });

  it("links a cancellation to its request, and an error answer keeps its code", () => {
    const { ring } = recording();
    ring.message("out", {
      jsonrpc: "2.0",
      id: 3,
      method: "textDocument/hover",
      params: {},
    });
    ring.message("out", {
      jsonrpc: "2.0",
      method: "$/cancelRequest",
      params: { id: 3 },
    });
    ring.message("in", {
      jsonrpc: "2.0",
      id: 3,
      error: { code: -32800, message: "Request cancelled" },
    });
    const [request, cancel, error] = ring.entries.slice(-3);
    expect(cancel).toMatchObject({
      kind: "notification",
      cancels: request!.seq,
      summary: "id 3",
    });
    expect(error).toMatchObject({
      kind: "error",
      answers: request!.seq,
      summary: "-32800 cancelled: Request cancelled",
      payload: { code: -32800, message: "Request cancelled" },
    });
  });

  it("says a response to no request in the record, and a message that is not JSON-RPC", () => {
    const { ring } = recording();
    ring.message("in", { jsonrpc: "2.0", id: 99, result: null });
    ring.message("in", {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
    ring.message("in", { jsonrpc: "2.0", what: "nothing" });
    ring.message("in", "a string");
    expect(
      ring.entries.slice(-4).map((one) => [one.kind, one.anomaly]),
    ).toEqual([
      ["response", "no request 99 is in the record"],
      ["error", "it answers a request that could not be read"],
      ["malformed", "neither a request, a notification nor a response"],
      ["malformed", "not a JSON-RPC object"],
    ]);
  });

  it("off, keeps only what the server says to the person, and forgets what waited for an answer", () => {
    const trace = new LspTrace();
    const ring = trace.ring("fake", "/w");
    const watcher = page();
    trace.level(watcher, { on: true, full: [] });
    ring.message("out", {
      jsonrpc: "2.0",
      id: 1,
      method: "textDocument/hover",
      params: {},
    });
    trace.level(watcher, { on: false, full: [] });
    ring.message("out", {
      jsonrpc: "2.0",
      id: 2,
      method: "textDocument/hover",
      params: {},
    });
    ring.message("in", { jsonrpc: "2.0", id: 1, result: null });
    ring.message("in", {
      jsonrpc: "2.0",
      method: "window/logMessage",
      params: { type: 3, message: "indexing done" },
    });
    ring.message("in", {
      jsonrpc: "2.0",
      method: "window/showMessage",
      params: { type: 1, message: "it broke" },
    });
    expect(trace.on).toBe(false);
    expect(
      ring.entries.map(
        (one) => one.method ?? `${String(one.source)}: ${String(one.text)}`,
      ),
    ).toEqual([
      "devhub: recording the conversation (a page wants the LSP trace)",
      "textDocument/hover",
      "devhub: no longer recording the conversation (no page wants the LSP trace)",
      "window/logMessage",
      "window/showMessage",
    ]);
    expect(ring.entries.at(-2)!.summary).toBe("info: indexing done");
    // On again: the answer to a request from before is said as such.
    trace.level(watcher, { on: true, full: [] });
    ring.message("in", { jsonrpc: "2.0", id: 2, result: null });
    expect(ring.entries.at(-1)!.anomaly).toBe("no request 2 is in the record");
  });

  it("keeps stderr as lines, a line split across chunks whole, and the last at the end", () => {
    const { ring } = recording();
    ring.system("stderr", "first li");
    ring.system("stderr", "ne\nsecond\r\nthi");
    expect(ring.entries.slice(-2).map((one) => one.text)).toEqual([
      "first line",
      "second",
    ]);
    ring.system("devhub", "exited with code 2");
    expect(ring.entries.slice(-2).map((one) => [one.source, one.text])).toEqual(
      [
        ["stderr", "thi"],
        ["devhub", "exited with code 2"],
      ],
    );
  });
});

describe("kept whatever the level", () => {
  it("keeps the last initialize in short with recording off: client, root, option keys, server and capabilities, redacted", () => {
    const trace = new LspTrace();
    const ring = trace.ring("copilot", "/w");
    expect(ring.init).toBeUndefined();
    ring.message("out", {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        processId: 1,
        clientInfo: { name: "DevHub", version: "0.1.0" },
        rootUri: "file:///w",
        capabilities: { textDocument: {} },
        initializationOptions: {
          editorInfo: { name: "DevHub" },
          githubToken: "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
        },
      },
    });
    expect(ring.init).toMatchObject({
      client: "DevHub 0.1.0",
      root: "file:///w",
      initOptions: ["editorInfo", "githubToken"],
    });
    expect(ring.init!.capabilities).toBeUndefined();
    ring.message("in", {
      jsonrpc: "2.0",
      id: 0,
      result: {
        serverInfo: {
          name: "GitHub Copilot Language Server",
          version: "1.576.0",
        },
        capabilities: {
          inlineCompletionProvider: {},
          executeCommandProvider: { commands: [] },
          hoverProvider: false,
          textDocumentSync: { change: 2 },
        },
      },
    });
    // Off: no line was kept, the summary was.
    expect(ring.entries).toEqual([]);
    expect(ring.init).toMatchObject({
      server: "GitHub Copilot Language Server 1.576.0",
      capabilities: ["executeCommand", "inlineCompletion", "textDocumentSync"],
    });
    expect(JSON.stringify(ring.init)).not.toContain("ghp_");
    // Read by a page, and sent with what is added.
    expect(trace.read()[0]!.init).toEqual(ring.init);
    // A later response with the same id is no initialize answer.
    ring.message("in", { jsonrpc: "2.0", id: 0, result: { capabilities: {} } });
    expect(ring.init!.capabilities).toHaveLength(3);
    // A start that fails says so.
    ring.message("out", {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {},
    });
    ring.message("in", {
      jsonrpc: "2.0",
      id: 0,
      error: { code: -32603, message: "no" },
    });
    expect(ring.init).toMatchObject({
      client: "?",
      root: "(none)",
      error: "-32603 internal error: no",
    });
  });

  it("keeps the lines kept while off at their own times, before the one that says recording began", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const trace = new LspTrace();
    const ring = trace.ring("fake", "/w");
    ring.message("in", {
      jsonrpc: "2.0",
      method: "window/logMessage",
      params: { type: 2, message: "first" },
    });
    vi.setSystemTime(1_000_277);
    ring.system("anomaly", "something");
    vi.setSystemTime(1_022_446);
    trace.level(page(), { on: true, full: [] });
    expect(ring.entries.map((one) => one.at - 1_000_000)).toEqual([
      0, 277, 22_446,
    ]);
  });
});

describe("an anomaly said again", () => {
  it("is one line at its first time, counting the times and the last, whatever the level", () => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000);
    const trace = new LspTrace();
    const watcher = page();
    const ring = trace.ring("copilot", "/w");
    const unheard =
      "the notification statusNotification, which nothing here hears";
    ring.system("anomaly", unheard);
    vi.setSystemTime(6_000);
    ring.system(
      "anomaly",
      "the notification didChangeStatus/v2, which nothing here hears",
    );
    ring.system("devhub", "between");
    vi.setSystemTime(7_000);
    ring.system("anomaly", unheard);
    vi.setSystemTime(8_000);
    ring.system("anomaly", unheard);
    expect(
      ring.entries.map((one) => [one.seq, one.text, one.repeats, one.lastAt]),
    ).toEqual([
      [1, unheard, 3, 8_000],
      [
        2,
        "the notification didChangeStatus/v2, which nothing here hears",
        undefined,
        undefined,
      ],
      [3, "between", undefined, undefined],
    ]);
    expect(ring.entries[0]!.at).toBe(5_000);
    // To a page that wants it: the counted line again, by its seq.
    trace.level(watcher, { on: true, full: [] });
    vi.advanceTimersByTime(TRACE_FLUSH_MS);
    ring.system("anomaly", unheard);
    vi.advanceTimersByTime(TRACE_FLUSH_MS);
    expect(watcher.heard.at(-1)![0]!.entries).toEqual([
      expect.objectContaining({ seq: 1, repeats: 4 }),
    ]);
    // Once its line is gone (cleared, or let go), the next is a new line.
    trace.clear();
    ring.system("anomaly", unheard);
    expect(ring.entries.map((one) => [one.text, one.repeats])).toEqual([
      [unheard, undefined],
    ]);
  });

  it("counts on a line still in the record only: past the count, it is said afresh", () => {
    const { ring } = recording();
    ring.system("anomaly", "again");
    for (let i = 0; i < TRACE_ENTRIES; i++)
      ring.system("devhub", `line ${String(i)}`);
    ring.system("anomaly", "again");
    expect(ring.entries.at(-1)).toMatchObject({ text: "again" });
    expect(ring.entries.at(-1)!.repeats).toBeUndefined();
  });
});

describe("limits", () => {
  it("cuts a long string and a long array, saying so and the payload's whole size", () => {
    const { ring } = recording();
    const text = "x".repeat(TRACE_STRING + 10);
    const items = Array.from({ length: TRACE_ITEMS + 5 }, (_, i) => ({
      label: String(i),
    }));
    ring.message("out", {
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: {
        textDocument: {
          uri: "file:///w/a.txt",
          languageId: "plaintext",
          version: 1,
          text,
        },
      },
    });
    ring.message("out", {
      jsonrpc: "2.0",
      id: 1,
      method: "textDocument/completion",
      params: {},
    });
    ring.message("in", { jsonrpc: "2.0", id: 1, result: items });
    const [open, , answer] = ring.entries.slice(-3);
    const kept = (open!.payload as { textDocument: { text: string } })
      .textDocument.text;
    expect(kept).toBe(
      `${"x".repeat(TRACE_STRING)}…[${String(text.length)} characters in all]`,
    );
    expect(open).toMatchObject({ cut: true });
    expect(open!.size).toBeGreaterThan(text.length);
    // The summary is the whole text's: its length and fingerprint.
    expect(open!.summary).toBe(
      `a.txt v1 plaintext, ${String(text.length)} chars, fnv1a ${fnv1a(text)}`,
    );
    expect(answer!.summary).toBe(`${String(items.length)} items`);
    const list = answer!.payload as unknown[];
    expect(list).toHaveLength(TRACE_ITEMS + 1);
    expect(list.at(-1)).toBe("…[5 more items]");
  });

  it("keeps a method asked for whole, still redacted", () => {
    const { ring } = recording(["textDocument/didOpen"]);
    const text = `${"y".repeat(TRACE_STRING * 2)} password=hunter2`;
    ring.message("out", {
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri: "file:///w/a", text } },
    });
    const kept = (
      ring.entries.at(-1)!.payload as { textDocument: { text: string } }
    ).textDocument.text;
    expect(kept).toBe(`${"y".repeat(TRACE_STRING * 2)} password=${REDACTED}`);
    expect(ring.entries.at(-1)!.cut).toBeUndefined();
  });

  it("cuts what is nested deeper than a reader of it can go, asked for whole too", () => {
    let deep: unknown = "end";
    for (let i = 0; i < 100_000; i++) deep = [deep];
    for (const whole of [false, true]) {
      const { value, cut } = redact(deep, whole);
      expect(cut).toBe(true);
      expect(JSON.stringify(value)).toContain(
        `deeper than ${String(TRACE_DEPTH)} levels`,
      );
    }
    expect(jsonSize(deep)).toBe(200_005);
  });

  it("lets the oldest go past the count, and past the characters", () => {
    const { ring } = recording();
    for (let i = 0; i < TRACE_ENTRIES + 5; i++)
      ring.system("devhub", String(i));
    expect(ring.entries).toHaveLength(TRACE_ENTRIES);
    expect(ring.entries.at(-1)!.text).toBe(String(TRACE_ENTRIES + 4));
    ring.clear();
    expect(ring.entries).toHaveLength(0);
    const big = "z".repeat(TRACE_STRING);
    const each = Math.ceil(TRACE_CHARS / TRACE_STRING) + 10;
    for (let i = 0; i < each; i++) ring.system("devhub", big);
    expect(ring.chars).toBeLessThanOrEqual(TRACE_CHARS);
    expect(ring.entries.length).toBeLessThan(each);
    // Full but for less than one more line.
    expect(ring.chars).toBeGreaterThan(TRACE_CHARS - 2 * TRACE_STRING);
  });
});

describe("redaction, by one rule", () => {
  it("replaces values under keys that name a secret, and every value of an environment", () => {
    expect(
      redact({
        accessToken: "a",
        github_token: "b",
        password: "c",
        Authorization: "d",
        userCode: "ABCD-1234",
        deviceCode: "e",
        apiKey: "f",
        client_secret: "g",
        nested: { refreshToken: { deep: "h" }, kept: "fine" },
        env: { GH_TOKEN: "i", PATH: "/bin" },
        environment: "j",
        // LSP's progress tokens are ids.
        token: "rustAnalyzer/Indexing",
        workDoneToken: 3,
        partialResultToken: "p",
        tokenTypes: ["namespace"],
      }).value,
    ).toEqual({
      accessToken: REDACTED,
      github_token: REDACTED,
      password: REDACTED,
      Authorization: REDACTED,
      userCode: REDACTED,
      deviceCode: REDACTED,
      apiKey: REDACTED,
      client_secret: REDACTED,
      nested: { refreshToken: REDACTED, kept: "fine" },
      env: { GH_TOKEN: REDACTED, PATH: REDACTED },
      environment: REDACTED,
      token: "rustAnalyzer/Indexing",
      workDoneToken: 3,
      partialResultToken: "p",
      tokenTypes: ["namespace"],
    });
    for (const kept of ["semanticTokens", "signatureHelp", "activeSignature"])
      expect(keyHolds(kept)).toBeUndefined();
    for (const cut of [
      "licenceKey",
      "pwd",
      "auth",
      "Private Key",
      "device.code",
      "pass word",
    ])
      expect(keyHolds(cut)).toBe("secret");
    expect(keyHolds("x-api-key")).toBe("secret");
  });

  it("replaces strings shaped as credentials, wherever they are", () => {
    expect(redactText("run --token=s3cr3t --x GITHUB_TOKEN=abc")).toBe(
      `run --token=${REDACTED} --x GITHUB_TOKEN=${REDACTED}`,
    );
  });

  it("replaces a secret known by value, a secret across a cut whole, and in summaries and stderr", () => {
    const trace = new LspTrace((text) =>
      text.replaceAll("s3cret-value", REDACTED),
    );
    trace.level(page(), { on: true, full: [] });
    const ring = trace.ring("copilot", "/w");
    ring.message("in", {
      jsonrpc: "2.0",
      method: "window/logMessage",
      params: { type: 4, message: "signed in with s3cret-value" },
    });
    expect(ring.entries.at(-1)!.summary).toBe(
      `log: signed in with ${REDACTED}`,
    );
    expect(JSON.stringify(ring.entries.at(-1)!.payload)).not.toContain(
      "s3cret",
    );
    ring.system("stderr", "token s3cret-value\n");
    expect(ring.entries.at(-1)!.text).toBe(`token ${REDACTED}`);
    // A credential that starts just before the cut is not kept in part.
    const across = `${"a".repeat(TRACE_STRING - 6)} ghp_${"k".repeat(30)}`;
    const kept = redact({ message: across }).value as { message: string };
    expect(kept.message).not.toContain("kkkk");
  });

  it("never reads a secret into a summary: the Copilot sign-in exchange", () => {
    const { ring } = recording();
    ring.message("out", {
      jsonrpc: "2.0",
      id: 5,
      method: "signInInitiate",
      params: {},
    });
    ring.message("in", {
      jsonrpc: "2.0",
      id: 5,
      result: {
        status: "PromptUserDeviceFlow",
        userCode: "WXYZ-9876",
        verificationUri: "https://github.com/login/device",
        expiresIn: 899,
        interval: 5,
      },
    });
    ring.message("out", {
      jsonrpc: "2.0",
      id: 6,
      method: "signInWithGithubToken",
      params: { githubToken: "gho_abcdefghijklmnopqrstuvwxyz", user: "me" },
    });
    const all = JSON.stringify(ring.entries);
    expect(all).not.toContain("WXYZ-9876");
    expect(all).not.toContain("gho_abcdefghijklmnopqrstuvwxyz");
    expect(all).toContain("https://github.com/login/device");
  });
});

describe("summaries", () => {
  it("say what each message is in one line", () => {
    expect(
      summaryOf("notification", "textDocument/publishDiagnostics", {
        uri: "file:///w/src/main.go",
        version: 3,
        diagnostics: [{ severity: 1 }, { severity: 1 }, { severity: 2 }],
      }),
    ).toBe("main.go v3: 2 error, 1 warning");
    expect(
      summaryOf("notification", "textDocument/didChange", {
        textDocument: { uri: "file:///w/a.ts", version: 4 },
        contentChanges: [
          { range: {}, text: "ab" },
          { range: {}, text: "c" },
        ],
      }),
    ).toBe("a.ts v4, 2 changes, 3 chars inserted");
    expect(
      summaryOf("response", "initialize", {
        serverInfo: { name: "gopls", version: "v0.20.0" },
        capabilities: { hoverProvider: true, completionProvider: {} },
      }),
    ).toBe("gopls v0.20.0, 2 capabilities");
    expect(
      summaryOf("response", "initialize", {
        capabilities: { hoverProvider: true },
      }),
    ).toBe("1 capability");
    expect(
      summaryOf("notification", "$/progress", {
        token: "t1",
        value: { kind: "begin", title: "Indexing", percentage: 40 },
      }),
    ).toBe('t1 begin "Indexing" 40%');
    expect(summaryOf("response", "textDocument/hover", null)).toBe("null");
    expect(
      summaryOf("response", "textDocument/semanticTokens/full", {
        data: new Array(50).fill(0),
      }),
    ).toBe("10 tokens");
  });
});

describe("to the pages", () => {
  it("sends what was added every 100 ms to the pages that want it, and the methods asked whole are every page's", () => {
    vi.useFakeTimers();
    const trace = new LspTrace();
    const one = page();
    const other = page();
    trace.level(one, { on: true, full: ["a"] });
    trace.level(other, { on: false, full: ["b"] });
    expect([...trace.full]).toEqual(["a"]);
    const ring = trace.ring("fake", "/w");
    ring.system("devhub", "hello");
    expect(one.heard).toEqual([]);
    vi.advanceTimersByTime(TRACE_FLUSH_MS);
    expect(one.heard).toHaveLength(1);
    expect(one.heard[0]![0]).toMatchObject({ server: "fake", root: "/w" });
    expect(one.heard[0]![0]!.entries.map((entry) => entry.text)).toEqual([
      "hello",
    ]);
    expect(other.heard).toEqual([]);
    expect(trace.read()).toEqual([
      { server: "fake", root: "/w", entries: ring.entries },
    ]);
    trace.forget(one);
    expect(trace.on).toBe(false);
    trace.clear();
    expect(trace.read()[0]!.entries).toEqual([]);
  });
});
