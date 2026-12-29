// @vitest-environment jsdom
/**
 * The page's client of the extension hosts (`hosts.ts`) over a fake
 * channel, with a fake host at its far end that keeps each document as the
 * page sent it: real models' edits, undos and line ends reach it in order,
 * and its copy is the buffer's text after each.
 */

import { nextMoment } from "../../model/waiting.testKit";
import type { PartRole } from "../../../../../packages/extension-api/devhub";
import type {
  FeatureAnswer,
  Feature,
  RequestFeature,
} from "../../model/languageRequests";
import type { Range } from "../core/types";
import { beforeAll, describe, expect, it } from "vitest";
import {
  RPC_ERRORS,
  RpcError,
  RpcPeer,
  type DocChange,
  type DocOpen,
  type LspTriggers,
  type LspRequest,
  type LspServerInfo,
  type RpcChannel,
  type RpcMessage,
} from "../../ipc/extensionHost";
import { MonacoBuffer, createModel } from "../monaco/buffer";
import { monacoUnderJsdom } from "../monaco/jsdom.testKit";
import { monaco } from "../monaco/load";
import { PageHosts, type HostDocument } from "./hosts";
import { hoverSections } from "../../model/languageRequests";
import { serversUnsaid, type HostsStatus } from "./hostStanding";
import type { Notice } from "../../model/notice";

beforeAll(monacoUnderJsdom);

/** Two channels, each the other's far end; messages cross a microtask later. */
function pair(): [RpcChannel, RpcChannel] {
  type Side = {
    onMessage?: (message: unknown) => void;
    onClose?: () => void;
    closed: boolean;
  };
  const sides: [Side, Side] = [{ closed: false }, { closed: false }];
  const channel = (me: Side, other: Side): RpcChannel => ({
    post(message: RpcMessage) {
      const copy = JSON.parse(JSON.stringify(message)) as unknown;
      queueMicrotask(() => {
        if (!other.closed) other.onMessage?.(copy);
      });
    },
    listen(onMessage, onClose) {
      me.onMessage = onMessage;
      me.onClose = onClose;
    },
    close() {
      for (const side of [me, other]) {
        if (side.closed) continue;
        side.closed = true;
        queueMicrotask(() => side.onClose?.());
      }
    },
  });
  return [channel(sides[0], sides[1]), channel(sides[1], sides[0])];
}

/** Apply a change to a text the way a server does: in order, each on the last's result. */
function applied(text: string, eol: string, change: DocChange): string {
  let now = text;
  for (const one of change.changes) {
    if (one.range === undefined) {
      now = one.text;
      continue;
    }
    const offset = (lineNumber: number, column: number) => {
      const lines = now.split(eol);
      let at = 0;
      for (let i = 0; i < lineNumber - 1; i += 1)
        at += lines[i].length + eol.length;
      return at + column - 1;
    };
    const r: Range = one.range;
    now =
      now.slice(0, offset(r.startLineNumber, r.startColumn)) +
      one.text +
      now.slice(offset(r.endLineNumber, r.endColumn));
  }
  return now;
}

class FakeHost {
  readonly rpc: RpcPeer;
  readonly docs = new Map<
    number,
    { open: DocOpen; text: string; version: number }
  >();
  readonly log: string[] = [];
  readonly requests: LspRequest[] = [];
  readonly cancelled: number[] = [];
  /** The inline completion events it was told. */
  readonly inline: unknown[] = [];
  /** What the page told it of the LSP trace (`lsp/trace/level`), in order. */
  readonly traceLevels: unknown[] = [];
  answer: (request: LspRequest) => unknown = () => null;
  /** Set: `lsp/servers` fails with these words, as a host whose configuration failed. */
  refuse: string | undefined;

  constructor(
    channel: RpcChannel,
    public servers: LspServerInfo[],
  ) {
    this.rpc = new RpcPeer(channel, {
      name: "the page",
      anomaly: (text) => {
        throw new Error(text);
      },
    });
    this.rpc.handle("lsp/servers", () => {
      if (this.refuse !== undefined) throw new Error(this.refuse);
      return { servers: this.servers };
    });
    this.rpc.handle(
      "lsp/request",
      async <F extends RequestFeature>(request: LspRequest<F>) => {
        this.requests.push(request as LspRequest);
        return (await this.answer(request as LspRequest)) as FeatureAnswer<F>;
      },
    );
    this.rpc.on("lsp/cancel", ({ token }) => this.cancelled.push(token));
    this.rpc.on("lsp/trace/level", (level) => this.traceLevels.push(level));
    this.rpc.on("lsp/inline", (event) => this.inline.push(event));
    this.rpc.on("doc/open", (open) => {
      expect(this.docs.has(open.doc)).toBe(false);
      this.docs.set(open.doc, { open, text: open.text, version: open.version });
      this.stand(open.doc, open.withheld ?? []);
      this.log.push(
        `open ${String(open.doc)} ${open.language} v${String(open.version)}`,
      );
    });
    this.rpc.on("doc/change", (change) => {
      const doc = this.docs.get(change.doc);
      if (doc === undefined) throw new Error("a change to no document");
      expect(change.version).toBeGreaterThan(doc.version);
      doc.text = applied(doc.text, doc.open.eol, change);
      doc.version = change.version;
    });
    this.rpc.on("doc/save", ({ doc }) => this.log.push(`save ${String(doc)}`));
    this.rpc.on("doc/withheld", ({ doc, withheld }) => {
      this.log.push(`withheld ${String(doc)} [${withheld.join(",")}]`);
      this.stand(doc, withheld);
    });
    this.rpc.on("doc/close", ({ doc }) => {
      expect(this.docs.delete(doc)).toBe(true);
      this.log.push(`close ${String(doc)}`);
    });
  }

  /**
   * How its servers stand for document `id` (`lsp/standing`), as a host
   * says it: from each server's state, withheld ones `off`.
   */
  stand(id: number, withheld: readonly string[]): void {
    const doc = this.docs.get(id);
    if (doc === undefined) return;
    this.rpc.notify("lsp/standing", {
      doc: id,
      servers: this.servers
        .filter((one) =>
          one.languages.some((l) => l === "*" || l === doc.open.language),
        )
        .map((one) =>
          withheld.includes(one.name)
            ? {
                name: one.name,
                state: "off" as const,
                reason: `この文書では ${one.enabledBy ?? "?"} が false です`,
              }
            : one.state === "idle"
              ? { name: one.name, state: "none" as const }
              : {
                  name: one.name,
                  state: one.state,
                  ...(one.message === undefined ? {} : { reason: one.message }),
                },
        ),
    });
  }

  /** The id of the open of `path` now. */
  id(path: string): number {
    for (const [id, doc] of this.docs)
      if (doc.open.file.path === path) return id;
    throw new Error(`${path} is not open here`);
  }

  text(path: string): string | undefined {
    for (const doc of this.docs.values())
      if (doc.open.file.path === path) return doc.text;
    return undefined;
  }

  provide(
    path: string,
    server: string,
    features: Feature[],
    triggers?: LspTriggers,
  ): void {
    this.rpc.notify("lsp/provides", {
      doc: this.id(path),
      servers: [
        {
          name: server,
          features,
          ...(triggers === undefined ? {} : { triggers }),
        },
      ],
    });
  }
}

const rust = (name = "rust-analyzer"): LspServerInfo => ({
  name,
  languages: ["rust"],
  state: "running",
});

function setup() {
  const said: string[] = [];
  const reported: Notice[] = [];
  const told: unknown[] = [];
  const messages: string[] = [];
  let reconnects = 0;
  const hosts = new PageHosts({
    reconnect: () => {
      reconnects += 1;
    },
    anomaly: (text) => said.push(text),
    report: (notice) => reported.push(notice),
    changed: () => undefined,
    ui: () => undefined,
    servers: {
      message: ({ server, text }) => messages.push(`${server}: ${text}`),
      ask: ({ actions }) => Promise.resolve(actions.length - 1),
      showDocument: () => Promise.resolve(true),
      applyEdit: () => Promise.resolve({ applied: false, failureReason: "no" }),
    },
    documentChanged: (doc, file, version, changes) =>
      told.push([doc, file.path, version, changes]),
  });
  let generation = 0;
  const attach = (roles: PartRole[] | "ui", servers: LspServerInfo[]) => {
    const [page, far] = pair();
    generation += 1;
    hosts.connect(
      {
        generation,
        peer: roles === "ui" ? { kind: "ui" } : { kind: "host", roles },
      },
      page,
    );
    return new FakeHost(far, servers);
  };
  return {
    hosts,
    attach,
    said,
    reported,
    messages,
    told,
    reconnects: () => reconnects,
  };
}

function doc(
  number: number,
  model: monaco.editor.ITextModel,
  path = `/w/${String(number)}.rs`,
): HostDocument {
  return {
    doc: number,
    file: { on: "machine", path },
    language: model.getLanguageId(),
    source: new MonacoBuffer(number, model),
  };
}

const edit = (
  model: monaco.editor.ITextModel,
  edits: [number, number, number, number, string][],
) =>
  model.pushEditOperations(
    [],
    edits.map(([a, b, c, d, text]) => ({
      range: new monaco.Range(a, b, c, d),
      text,
    })),
    () => null,
  );

/** The status items of the servers, as `name:state`. */
const items = (status: HostsStatus): string =>
  (status.servers?.items ?? [])
    .map((one) => `${one.name}:${one.state}`)
    .join(", ");

describe("documents", () => {
  it("opens a buffer in the host whose servers take its language, and follows its changes in order", async () => {
    const { hosts, attach, said } = setup();
    const host = attach(["machine", "toolchain"], [rust()]);
    const ui = attach("ui", []);
    await nextMoment();
    const model = createModel("fn main() {\n    one();\n}\n", {
      language: "rust",
    } as never);
    monaco.editor.setModelLanguage(model, "rust");
    const plain = createModel("text\n");
    hosts.documents([doc(1, model), doc(2, plain, "/w/a.txt")]);
    await nextMoment();
    expect(host.log).toEqual(["open 1 rust v1"]);
    expect(ui.log).toEqual([]);
    // Several edits in one batch, then one after another, an undo, a redo.
    edit(model, [
      [2, 5, 2, 8, "two"],
      [1, 4, 1, 8, "start"],
      [3, 2, 3, 2, "\n// end"],
    ]);
    edit(model, [[1, 1, 1, 1, "pub "]]);
    model.undo();
    model.redo();
    edit(model, [[2, 1, 3, 1, ""]]);
    await nextMoment();
    expect(host.text("/w/1.rs")).toBe(model.getValue());
    // Line ends changed: the whole text again.
    model.setEOL(monaco.editor.EndOfLineSequence.CRLF);
    edit(model, [[1, 1, 1, 1, "x"]]);
    await nextMoment();
    expect(host.text("/w/1.rs")?.replace(/\r\n/g, "\n")).toBe(
      model.getValue().replace(/\r\n/g, "\n"),
    );
    expect(host.text("/w/1.rs")).toBe(model.getValue());
    expect(hosts.version(1)).toBe(host.docs.get(host.id("/w/1.rs"))?.version);
    expect(said).toEqual([]);
  });

  it("sends a container file to the toolchain's host alone, never the machine's", async () => {
    const { hosts, attach } = setup();
    const machine = attach(["machine"], [rust()]);
    const toolchain = attach(["toolchain"], [rust()]);
    await nextMoment();
    const model = createModel("fn x() {}\n", { language: "rust" } as never);
    monaco.editor.setModelLanguage(model, "rust");
    hosts.documents([
      { ...doc(1, model), file: { on: "toolchain", path: "/usr/lib/x.rs" } },
    ]);
    await nextMoment();
    expect(machine.log).toEqual([]);
    expect(toolchain.log).toEqual(["open 1 rust v1"]);
    expect(
      toolchain.docs.get(toolchain.id("/usr/lib/x.rs"))?.open.file,
    ).toEqual({ on: "toolchain", path: "/usr/lib/x.rs" });
  });

  it("tells each change with its version, a new model's whole text over the old text's extent", () => {
    const { hosts, told } = setup();
    const model = createModel("ab\ncd");
    const first = doc(1, model);
    hosts.documents([first]);
    edit(model, [[1, 1, 1, 1, "x"]]);
    const reread = createModel("new");
    hosts.documents([{ ...first, source: new MonacoBuffer(1, reread) }]);
    expect(told).toEqual([
      [
        1,
        "/w/1.rs",
        2,
        [
          {
            text: "x",
            range: {
              startLineNumber: 1,
              startColumn: 1,
              endLineNumber: 1,
              endColumn: 1,
            },
          },
        ],
      ],
      [
        1,
        "/w/1.rs",
        3,
        [
          {
            text: "new",
            range: {
              startLineNumber: 1,
              startColumn: 1,
              endLineNumber: 2,
              endColumn: 3,
            },
          },
        ],
      ],
    ]);
    expect(hosts.version(1)).toBe(3);
  });

  it("closes a buffer that goes, reopens one whose language or name changes, sends a new model whole", async () => {
    const { hosts, attach } = setup();
    const host = attach(
      ["machine", "toolchain"],
      [rust(), { name: "pyright", languages: ["python"], state: "running" }],
    );
    await nextMoment();
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    const first = doc(1, model);
    hosts.documents([first]);
    hosts.saved(1);
    // The same again: nothing.
    hosts.documents([first]);
    // A file read again: a new model, its whole text.
    const reread = createModel("b\nc\n");
    monaco.editor.setModelLanguage(reread, "rust");
    hosts.documents([{ ...first, source: new MonacoBuffer(1, reread) }]);
    edit(model, [[1, 1, 1, 1, "ignored "]]);
    edit(reread, [[1, 1, 1, 1, "x"]]);
    await nextMoment();
    expect(host.text("/w/1.rs")).toBe("xb\nc\n");
    // `:setbuffer editor.language python`, then `:file` elsewhere.
    monaco.editor.setModelLanguage(reread, "python");
    hosts.documents([doc(1, reread)]);
    hosts.documents([doc(1, reread, "/w/other.py")]);
    await nextMoment();
    expect(host.text("/w/other.py")).toBe("xb\nc\n");
    hosts.documents([]);
    await nextMoment();
    expect(host.log).toEqual([
      "open 1 rust v1",
      "save 1",
      "close 1",
      "open 2 python v4",
      "close 2",
      "open 3 python v5",
      "close 3",
    ]);
  });

  it("reopens every document in a host started again, and asks for it again after a drop", async () => {
    const { hosts, attach, reconnects } = setup();
    const before = attach(["machine", "toolchain"], [rust()]);
    await nextMoment();
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    const one = doc(1, model);
    hosts.documents([one]);
    await nextMoment();
    before.provide("/w/1.rs", "rust-analyzer", ["hover"]);
    await nextMoment();
    expect(hosts.provides(1, "hover")).toBe(true);
    // The link drops: main says so, and the next request asks for it again.
    before.rpc.close();
    hosts.state({ roles: ["machine", "toolchain"], state: "disconnected" });
    await nextMoment();
    expect(hosts.provides(1, "hover")).toBe(false);
    expect(hosts.standing.status("rust", 1).hosts?.label).toBe("ホスト切断");
    edit(model, [[1, 1, 1, 1, "z"]]);
    hosts.documents([one, doc(2, createModel("other"))]);
    hosts.documents([one, doc(2, createModel("other again"))]);
    expect(reconnects()).toBe(1);
    const after = attach(["machine", "toolchain"], [rust()]);
    hosts.state({ roles: ["machine", "toolchain"], state: "running" });
    await nextMoment();
    expect(after.text("/w/1.rs")).toBe("za\n");
    expect(after.log[0]).toMatch(/^open 1 rust v\d+$/u);
    expect(hosts.standing.status("rust", 1).hosts).toBeUndefined();
  });

  it("drops an end older than the one it has", async () => {
    const { hosts } = setup();
    const [newer, newerFar] = pair();
    const [older, olderFar] = pair();
    hosts.connect({ generation: 5, peer: { kind: "ui" } }, newer);
    const ui = new FakeHost(newerFar, [rust("copilot")]);
    let closed = false;
    olderFar.listen(
      () => undefined,
      () => (closed = true),
    );
    hosts.connect({ generation: 4, peer: { kind: "ui" } }, older);
    await nextMoment();
    expect(closed).toBe(true);
    expect(hosts.standing.view(1, "rust").rows.map((one) => one.name)).toEqual([
      "copilot",
    ]);
    void ui;
  });
});

describe("features", () => {
  async function two() {
    const t = setup();
    const toolchain = t.attach(["machine", "toolchain"], [rust()]);
    const ui = t.attach("ui", [
      { name: "copilot", languages: ["*"], state: "running" },
    ]);
    await nextMoment();
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    t.hosts.documents([doc(1, model)]);
    await nextMoment();
    toolchain.provide("/w/1.rs", "rust-analyzer", [
      "definition",
      "hover",
      "formatting",
      "diagnostics",
    ]);
    ui.provide("/w/1.rs", "copilot", [
      "definition",
      "hover",
      "formatting",
      "inlineCompletion",
    ]);
    await nextMoment();
    return { ...t, toolchain, ui };
  }
  const at = (line: number, column: number) => ({
    startLineNumber: line,
    startColumn: column,
    endLineNumber: line,
    endColumn: column,
  });

  it("joins the trigger characters of the servers that provide the feature", async () => {
    const { hosts, toolchain, ui } = await two();
    expect(hosts.triggerCharacters(1, "completion")).toEqual([]);
    toolchain.provide("/w/1.rs", "rust-analyzer", ["completion"], {
      completion: [".", ":"],
    });
    ui.provide("/w/1.rs", "copilot", ["completion"], {
      completion: [":", "@"],
    });
    await nextMoment();
    expect(hosts.triggerCharacters(1, "completion")).toEqual([".", ":", "@"]);
    // A server that no longer provides it: its characters go with it.
    ui.provide("/w/1.rs", "copilot", ["hover"], { completion: ["@"] });
    await nextMoment();
    expect(hosts.triggerCharacters(1, "completion")).toEqual([".", ":"]);
  });

  it("merges both providers, the Workspace's host first", async () => {
    const { hosts, toolchain, ui } = await two();
    expect(hosts.provides(1, "inlineCompletion")).toBe(true);
    expect(hosts.provides(1, "references")).toBe(false);
    toolchain.answer = () => [
      { file: { on: "machine", path: "/a" }, range: at(1, 1) },
    ];
    ui.answer = () => [
      { file: { on: "machine", path: "/b" }, range: at(2, 1) },
    ];
    const jump = hosts.request(1, "definition", {
      pos: { lineNumber: 1, column: 1 },
    });
    expect(jump.server).toBe("rust-analyzer, copilot");
    expect(jump.what).toBe("定義");
    expect((await jump.settled).map((one) => one.file.path)).toEqual([
      "/a",
      "/b",
    ]);
    toolchain.answer = () => ({ markdown: "one" });
    ui.answer = () => null;
    expect(
      await hosts.request(1, "hover", { pos: { lineNumber: 1, column: 1 } })
        .settled,
    ).toEqual({ markdown: "one" });
    ui.answer = () => ({ markdown: "two" });
    expect(
      (
        await hosts.request(1, "hover", { pos: { lineNumber: 1, column: 1 } })
          .settled
      )?.markdown,
    ).toBe(hoverSections(["one", "two"]));
    // Formatting asks only the first.
    toolchain.answer = () => [];
    const format = hosts.request(1, "formatting", {
      tabSize: 2,
      insertSpaces: true,
    });
    expect(format.server).toBe("rust-analyzer");
    await format.settled;
    expect(ui.requests.map((one) => one.feature)).toEqual([
      "definition",
      "hover",
      "hover",
    ]);
  });

  it("tags each code action with its server, and sends a command back to that server only", async () => {
    const { hosts, toolchain, ui } = await two();
    toolchain.provide("/w/1.rs", "rust-analyzer", [
      "codeAction",
      "executeCommand",
    ]);
    ui.provide("/w/1.rs", "copilot", ["codeAction", "executeCommand"]);
    await nextMoment();
    toolchain.answer = () => [{ title: "Fix" }];
    ui.answer = () => [
      { title: "Ask", command: { title: "Ask", command: "c" } },
    ];
    const actions = await hosts.request(1, "codeAction", { range: at(1, 1) })
      .settled;
    expect(actions.map((one) => [one.title, one.server])).toEqual([
      ["Fix", "rust-analyzer"],
      ["Ask", "copilot"],
    ]);
    ui.answer = () => null;
    const ran = hosts.request(1, "executeCommand", {
      server: "copilot",
      command: { title: "Ask", command: "c" },
    });
    expect(ran.server).toBe("copilot");
    await ran.settled;
    expect(toolchain.requests.map((one) => one.feature)).toEqual([
      "codeAction",
    ]);
    expect(ui.requests.map((one) => one.feature)).toEqual([
      "codeAction",
      "executeCommand",
    ]);
    expect(() =>
      hosts.request(1, "executeCommand", {
        server: "gone",
        command: { title: "x", command: "c" },
      }),
    ).toThrow("gone does not serve");
  });

  it("marks the items of a server that resolves them, and resolves an item with that server only", async () => {
    const { hosts, toolchain, ui } = await two();
    toolchain.provide("/w/1.rs", "rust-analyzer", [
      "completion",
      "completionResolve",
    ]);
    ui.provide("/w/1.rs", "copilot", ["completion"]);
    await nextMoment();
    toolchain.answer = () => ({
      incomplete: false,
      items: [{ label: "foo", insertText: "foo", source: { label: "foo" } }],
    });
    ui.answer = () => ({
      incomplete: false,
      items: [{ label: "bar", insertText: "bar", source: { label: "bar" } }],
    });
    const list = await hosts.request(1, "completion", {
      pos: { lineNumber: 1, column: 2 },
    }).settled;
    expect(list.items.map((one) => [one.label, one.resolveBy])).toEqual([
      ["foo", "rust-analyzer"],
      ["bar", undefined],
    ]);
    toolchain.answer = () => ({
      label: "foo",
      insertText: "foo",
      documentation: "The foo.",
      source: { label: "foo" },
    });
    const resolved = hosts.request(1, "completionResolve", {
      server: "rust-analyzer",
      item: { label: "foo" },
    });
    expect(resolved.server).toBe("rust-analyzer");
    expect((await resolved.settled).documentation).toBe("The foo.");
    expect(ui.requests.map((one) => one.feature)).toEqual(["completion"]);
  });

  it("joins every server's ghost text, each item naming its server, and tells an item's events to its host", async () => {
    const { hosts, toolchain, ui } = await two();
    toolchain.provide("/w/1.rs", "rust-analyzer", ["inlineCompletion"]);
    ui.provide("/w/1.rs", "copilot", ["inlineCompletion"]);
    await nextMoment();
    toolchain.answer = () => ({ items: [{ insertText: "a", source: 1 }] });
    ui.answer = () => ({ items: [{ insertText: "b", source: 2 }] });
    const answer = await hosts.request(1, "inlineCompletion", {
      pos: { lineNumber: 1, column: 1 },
      invoked: false,
      tabSize: 4,
      insertSpaces: true,
    }).settled;
    expect(answer.items.map((one) => [one.insertText, one.server])).toEqual([
      ["a", "rust-analyzer"],
      ["b", "copilot"],
    ]);
    hosts.inlineEvent(1, "copilot", {
      kind: "partiallyAccepted",
      item: 2,
      acceptedLength: 1,
    });
    // A server that no longer serves the buffer: nobody to tell.
    hosts.inlineEvent(1, "gone", { kind: "shown", item: 3 });
    await nextMoment();
    expect(ui.inline).toEqual([
      {
        doc: ui.id("/w/1.rs"),
        server: "copilot",
        kind: "partiallyAccepted",
        item: 2,
        acceptedLength: 1,
      },
    ]);
    expect(toolchain.inline).toEqual([]);
  });

  it("fails only when every server does, and cancels each", async () => {
    const { hosts, toolchain, ui } = await two();
    toolchain.answer = () => {
      throw new Error("no index yet");
    };
    ui.answer = () => [];
    expect(
      await hosts.request(1, "definition", {
        pos: { lineNumber: 1, column: 1 },
      }).settled,
    ).toEqual([]);
    ui.answer = () => {
      throw new Error("offline");
    };
    await expect(
      hosts.request(1, "definition", { pos: { lineNumber: 1, column: 1 } })
        .settled,
    ).rejects.toThrow("no index yet");
    ui.answer = () => new Promise(() => undefined);
    toolchain.answer = () => new Promise(() => undefined);
    const waiting = hosts.request(1, "hover", {
      pos: { lineNumber: 1, column: 1 },
    });
    await nextMoment();
    waiting.cancel();
    await expect(waiting.settled).rejects.toThrow("cancelled");
    await nextMoment();
    const tokens = [toolchain, ui].map((host) => host.requests.at(-1)?.token);
    expect([...toolchain.cancelled, ...ui.cancelled]).toEqual(tokens);
  });

  it("keeps each server's diagnostics, sorted, until the document closes", async () => {
    const { hosts, toolchain, ui } = await two();
    toolchain.rpc.notify("lsp/diagnostics", {
      doc: toolchain.id("/w/1.rs"),
      server: "rust-analyzer",
      diagnostics: [
        { range: at(3, 1), severity: "warning", message: "later" },
        { range: at(1, 2), severity: "error", message: "first" },
      ],
    });
    ui.rpc.notify("lsp/diagnostics", {
      doc: ui.id("/w/1.rs"),
      server: "copilot",
      diagnostics: [{ range: at(2, 1), severity: "hint", message: "middle" }],
    });
    await nextMoment();
    expect(hosts.diagnostics(1).map((one) => one.message)).toEqual([
      "first",
      "middle",
      "later",
    ]);
    hosts.documents([]);
    expect(hosts.diagnostics(1)).toEqual([]);
  });

  it("shows the servers of a buffer's language and how each stands for it", async () => {
    const { hosts, attach } = setup();
    attach(
      ["machine", "toolchain"],
      [
        rust(),
        {
          name: "clippy-ls",
          languages: ["rust"],
          state: "failed",
          message: "not found",
        },
        {
          name: "pyright",
          languages: ["python"],
          state: "idle",
          ignored: [{ method: "pyright/beginProgress", reason: "a reason" }],
        },
      ],
    );
    await nextMoment();
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    hosts.documents([doc(1, model)]);
    await nextMoment();
    const status = hosts.standing.status("rust", 1);
    // One item a server: its name and its state's icon; the words are its tooltip's.
    expect(items(status)).toBe("rust-analyzer:serving, clippy-ls:error");
    expect(status.servers?.items[1]?.command).toBeUndefined();
    expect(status.servers?.detail).toContain(
      "clippy-ls（失敗、machine+toolchain）: not found",
    );
    // A server of another language is in `:lsp info`, not in the item.
    expect(status.servers?.detail).not.toContain("pyright");
    expect(hosts.standing.view(1, "rust").rows).toContainEqual({
      name: "pyright",
      host: "machine+toolchain",
      state: "none",
      reason: "rust 用ではありません（対応: python）",
      forLanguage: false,
      // What its part does not hear goes with it, whatever its standing.
      ignored: [{ method: "pyright/beginProgress", reason: "a reason" }],
    });
    expect(hosts.standing.status("go", 2)).toEqual({ addable: "gopls" });
    // One DevHub has no table for is not said: there is no next step.
    expect(hosts.standing.status("plaintext", 2)).toEqual({});
  });

  it("warns of a server that has been starting for very long, and not of one that starts", async () => {
    const { hosts, attach } = setup();
    const machine = attach(["machine", "toolchain"], [rust()]);
    await nextMoment();
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    hosts.documents([doc(1, model)]);
    await nextMoment();
    const say = async (more: object) => {
      machine.rpc.notify("lsp/standing", {
        doc: machine.id("/w/1.rs"),
        servers: [{ name: "rust-analyzer", state: "starting", ...more }],
      });
      await nextMoment();
      return hosts.standing.status("rust", 1);
    };
    expect(items(await say({}))).toBe("rust-analyzer:busy");
    expect(hosts.standing.away(1)?.coming).toHaveLength(1);
    const late = await say({ late: true, reason: "what to do" });
    // One that may never come is not said to be on its way.
    expect(hosts.standing.away(1)).toMatchObject({
      coming: [],
      down: [expect.any(String)],
    });
    expect(items(late)).toBe("rust-analyzer:warning");
    expect(late.servers?.detail).toContain("起動中");
    expect(late.servers?.detail).toContain("what to do");
  });

  it("says a server that waits for the folder's trust quietly, and to whoever asks for it", async () => {
    const { hosts, attach } = setup();
    const machine = attach(["machine", "toolchain"], [rust()]);
    await nextMoment();
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    hosts.documents([doc(1, model)]);
    await nextMoment();
    machine.rpc.notify("lsp/standing", {
      doc: machine.id("/w/1.rs"),
      servers: [
        { name: "rust-analyzer", state: "untrusted", reason: "信頼していない" },
      ],
    });
    await nextMoment();
    expect(items(hosts.standing.status("rust", 1))).toBe("rust-analyzer:off");
    expect(hosts.standing.away(1)).toEqual({
      coming: [],
      down: [],
      untrusted: ["rust-analyzer"],
    });
  });

  it("says a part's word on its server beside its name, in its tone", async () => {
    const { hosts, attach } = setup();
    const ui = attach("ui", [
      {
        name: "copilot",
        languages: ["*"],
        state: "running",
        status: {
          text: "Not signed in",
          tone: "error",
          detail: "You are not signed into GitHub.",
          serving: false,
        },
      },
    ]);
    const machine = attach(["machine", "toolchain"], [rust()]);
    await nextMoment();
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    hosts.documents([doc(1, model)]);
    await nextMoment();
    // Its host says it withholds the document, with its extension's word.
    machine.rpc.notify("lsp/standing", {
      doc: machine.id("/w/1.rs"),
      servers: [{ name: "rust-analyzer", state: "running" }],
    });
    ui.rpc.notify("lsp/standing", {
      doc: ui.id("/w/1.rs"),
      servers: [
        {
          name: "copilot",
          state: "off",
          reason:
            "拡張機能が止めています: Not signed in (You are not signed into GitHub.)",
        },
      ],
    });
    await nextMoment();
    const status = hosts.standing.status("rust", 1);
    expect(items(status)).toBe("rust-analyzer:serving, copilot:error");
    expect(status.servers?.detail).toContain(
      "copilot（オフ、ui）: 拡張機能が止めています: Not signed in (You are not signed into GitHub.)",
    );
  });
});

describe("a server's word in the status bar", () => {
  it("is its own item, its part's word and detail in the tooltip, a press running the command its part declared (statusCommand)", async () => {
    const { hosts, attach } = setup();
    const ui = attach("ui", [
      {
        name: "copilot",
        languages: ["*"],
        state: "running",
        statusCommand: "ext:octo/copilot.devhub:dashboard",
        status: {
          text: "ready",
          tone: "info",
          detail: "Plan: individual\nCode completions: 12% used",
          serving: true,
        },
      },
    ]);
    const machine = attach(["machine", "toolchain"], [rust()]);
    await nextMoment();
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    hosts.documents([doc(1, model)]);
    await nextMoment();
    machine.rpc.notify("lsp/standing", {
      doc: machine.id("/w/1.rs"),
      servers: [{ name: "rust-analyzer", state: "running" }],
    });
    ui.rpc.notify("lsp/standing", {
      doc: ui.id("/w/1.rs"),
      servers: [{ name: "copilot", state: "running" }],
    });
    await nextMoment();
    const status = hosts.standing.status("rust", 1);
    expect(
      status.servers?.items.map(({ name, state, command }) => ({
        name,
        state,
        command,
      })),
    ).toEqual([
      { name: "rust-analyzer", state: "serving", command: undefined },
      {
        name: "copilot",
        state: "serving",
        command: "ext:octo/copilot.devhub:dashboard",
      },
    ]);
    expect(status.servers?.detail).toContain(
      "copilot（実行中、ui）: ready\nPlan: individual\nCode completions: 12% used",
    );
  });

  it("names the page a press opens over it, its part's extension's (statusPage)", async () => {
    const { hosts, attach } = setup();
    const ui = attach("ui", [
      {
        name: "copilot",
        languages: ["*"],
        state: "running",
        statusPage: "octo/copilot.devhub",
      },
    ]);
    await nextMoment();
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    hosts.documents([doc(1, model)]);
    await nextMoment();
    ui.rpc.notify("lsp/standing", {
      doc: ui.id("/w/1.rs"),
      servers: [{ name: "copilot", state: "running" }],
    });
    await nextMoment();
    const item = hosts.standing.status("rust", 1).servers?.items[0];
    expect(item?.page).toBe("octo/copilot.devhub");
    expect(item?.command).toBeUndefined();
  });
});

describe("a server's gate (enabledBy)", () => {
  it("withholds a document from a server whose gate is off for it, at the open and whenever the gate turns, and says so in the status", async () => {
    const { hosts, attach } = setup();
    const copilot: LspServerInfo = {
      name: "copilot",
      languages: ["*"],
      enabledBy: "copilot.enabled",
      state: "running",
    };
    const ui = attach("ui", [copilot]);
    const machine = attach(["machine", "toolchain"], [rust()]);
    await nextMoment();
    const model = createModel("fn x() {}\n", { language: "rust" } as never);
    monaco.editor.setModelLanguage(model, "rust");
    // Where the gate is off for the buffer, as the page's resolver says it.
    let off: string | undefined = "rust、editor-settings.toml";
    const asked: string[] = [];
    const gated = (): HostDocument => ({
      ...doc(1, model),
      offBy: (key) => {
        asked.push(key);
        return off;
      },
    });
    hosts.documents([gated()]);
    await nextMoment();
    expect(ui.docs.get(ui.id("/w/1.rs"))?.open.withheld).toEqual(["copilot"]);
    // A server with no gate is never withheld, nor is its gate asked.
    expect(machine.docs.get(machine.id("/w/1.rs"))?.open.withheld).toBe(
      undefined,
    );
    expect(new Set(asked)).toEqual(new Set(["copilot.enabled"]));
    const status = hosts.standing.status("rust", 1);
    expect(items(status)).toBe("rust-analyzer:serving, copilot:off");
    expect(status.servers?.detail).toContain(
      "copilot（オフ、ui）: この文書では copilot.enabled が false です（rust、editor-settings.toml）",
    );
    // Unchanged: nothing sent again.
    hosts.documents([gated()]);
    await nextMoment();
    expect(ui.log).toEqual(["open 1 rust v1"]);
    // On (`:setbuffer copilot.enabled true`): freed; off again: withheld.
    off = undefined;
    hosts.documents([gated()]);
    await nextMoment();
    expect(items(hosts.standing.status("rust", 1))).toBe(
      "rust-analyzer:serving, copilot:serving",
    );
    off = "このバッファ";
    hosts.documents([gated()]);
    await nextMoment();
    expect(ui.log).toEqual([
      "open 1 rust v1",
      "withheld 1 []",
      "withheld 1 [copilot]",
    ]);
    expect(machine.log).toEqual(["open 1 rust v1"]);
  });
});

describe("messages that cross a close", () => {
  it("drops a server's last diagnostics after the close, and a late provides of an earlier open", async () => {
    const { hosts, attach, said } = setup();
    const host = attach(
      ["machine", "toolchain"],
      [rust(), { name: "pyright", languages: ["python"], state: "running" }],
    );
    await nextMoment();
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    hosts.documents([doc(1, model)]);
    await nextMoment();
    const first = host.id("/w/1.rs");
    // `:setbuffer editor.language python`: closed and opened again, in one tick.
    monaco.editor.setModelLanguage(model, "python");
    hosts.documents([doc(1, model)]);
    // The old open's answers, sent before the host saw the close.
    host.rpc.notify("lsp/provides", {
      doc: first,
      servers: [{ name: "rust-analyzer", features: ["hover"] }],
    });
    host.rpc.notify("lsp/diagnostics", {
      doc: first,
      server: "rust-analyzer",
      diagnostics: [
        {
          range: {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 2,
          },
          severity: "error",
          message: "old",
        },
      ],
    });
    await nextMoment();
    expect(hosts.provides(1, "hover")).toBe(false);
    expect(hosts.diagnostics(1)).toEqual([]);
    // The buffer goes; the server's last, empty diagnostics cross the close.
    const second = host.id("/w/1.rs");
    hosts.documents([]);
    host.rpc.notify("lsp/diagnostics", {
      doc: second,
      server: "pyright",
      diagnostics: [],
    });
    await nextMoment();
    expect(said).toEqual([]);
    // An id never given out is an anomaly.
    host.rpc.notify("lsp/diagnostics", {
      doc: 99,
      server: "pyright",
      diagnostics: [],
    });
    await nextMoment();
    expect(said).toEqual([
      "the machine+toolchain host of このワークスペース named document 99, which the page never opened there",
    ]);
  });
});

describe("a host that will not say its servers", () => {
  it("is said whole, in Japanese, once; its own words are only technical; :lsp info says it while it holds", async () => {
    const { hosts, attach, said, reported } = setup();
    const host = attach(["machine", "toolchain"], [rust()]);
    host.refuse = "このワークスペースはもう開いていません。";
    await nextMoment();
    await nextMoment();
    expect(said).toEqual([]);
    expect(reported).toEqual([
      {
        summary: "このワークスペースでは言語サーバーが動いていません。",
        detail:
          "拡張機能のホストが DevHub から言語サーバーの設定を受け取れなかったため、補完や定義へのジャンプは使えません。DevHub を再起動すると、ホストを起動し直してもう一度用意します。",
        technical:
          "the machine+toolchain host of このワークスペース: lsp/servers failed: このワークスペースはもう開いていません。",
      },
    ]);
    expect(hosts.standing.view(1, "rust").problems).toEqual([
      "machine+toolchain: このワークスペースでは言語サーバーが動いていません。",
    ]);
  });

  it("says a host that never answered by how long it was waited for", () => {
    const notice = serversUnsaid(
      "the toolchain host of このワークスペース",
      new RpcError({
        code: RPC_ERRORS.timedOut,
        message: "did not answer lsp/servers in 660000 ms",
      }),
    );
    expect(notice.detail).toBe(
      "拡張機能のホストが 11 分待っても言語サーバーを知らせなかったため、補完や定義へのジャンプは使えません。DevHub を再起動すると、ホストを起動し直してもう一度用意します。",
    );
    expect(notice.technical).toBe(
      "the toolchain host of このワークスペース: lsp/servers failed: did not answer lsp/servers in 660000 ms",
    );
  });
});

describe("a server's messages and :lsp", () => {
  it("shows a message, a question's answer, its progress in the status item, and :lsp over the hosts", async () => {
    const { hosts, attach, messages } = setup();
    const host = attach(["machine", "toolchain"], [rust()]);
    host.rpc.handle("lsp/stop", ({ server }) => ({
      servers: server === null ? ["rust-analyzer"] : [server],
    }));
    await nextMoment();
    host.rpc.notify("lsp/message", {
      server: "rust-analyzer",
      severity: "info",
      text: "hello",
    });
    expect(
      await host.rpc.request("lsp/ask", {
        server: "rust-analyzer",
        severity: "info",
        text: "Which?",
        actions: ["a", "b"],
      }),
    ).toEqual({ choice: 1 });
    expect(messages).toEqual(["rust-analyzer: hello"]);
    const model = createModel("a\n");
    monaco.editor.setModelLanguage(model, "rust");
    hosts.documents([doc(1, model)]);
    await nextMoment();
    host.rpc.notify("lsp/progress", {
      server: "rust-analyzer",
      token: "t",
      title: "Indexing",
      percentage: 40,
      done: false,
    });
    await nextMoment();
    // At work: its icon turns; the work is its tooltip's.
    expect(items(hosts.standing.status("rust", 1))).toBe("rust-analyzer:busy");
    expect(
      hosts.standing.status("rust", 1).servers?.items[0]?.detail,
    ).toContain("Indexing 40%");
    host.rpc.notify("lsp/progress", {
      server: "rust-analyzer",
      token: "t",
      title: "Indexing",
      done: true,
    });
    await nextMoment();
    expect(items(hosts.standing.status("rust", 1))).toBe(
      "rust-analyzer:serving",
    );
    expect(await hosts.act("lsp/stop", null)).toEqual(["rust-analyzer"]);
    hosts.knowsServer("rust-analyzer");
    expect(hosts.serverNames()).toEqual(["rust-analyzer"]);
    expect(() => {
      hosts.knowsServer("nope");
    }).toThrow("ここに nope という言語サーバーはありません");
    await expect(hosts.act("lsp/stop", "nope")).rejects.toThrow(
      "ここに nope という言語サーバーはありません",
    );
  });

  it("reads each host's trace; one that cannot answer is said, the others' shown", async () => {
    const { hosts, attach } = setup();
    const machine = attach(["machine", "toolchain"], [rust()]);
    attach(["ui"], []);
    const stream = { server: "rust-analyzer", root: "/w", entries: [] };
    machine.rpc.handle("lsp/trace/read", () => ({ streams: [stream] }));
    await nextMoment();
    const failed: unknown[] = [];
    expect(
      await hosts.traceRead(undefined, (failure) => failed.push(failure)),
    ).toEqual([{ host: "machine+toolchain", streams: [stream] }]);
    expect(failed).toHaveLength(1);
  });
});

describe("how the servers stand for a buffer (:lsp info, the status item)", () => {
  it("says what is to come by itself apart from what keeps servers away, and warns of the last alone", async () => {
    const { hosts, attach } = setup();
    // Main says the Workspace's host is starting: no end yet.
    hosts.state({ roles: ["machine", "toolchain"], state: "starting" });
    const model = createModel("package main\n");
    monaco.editor.setModelLanguage(model, "go");
    hosts.documents([doc(1, model, "/w/main.go")]);
    expect(hosts.standing.view(1, "go").waits).toEqual([
      "machine+toolchain: ホストを起動しています。言語サーバーはまだわかりません",
    ]);
    // A buffer whose language no server takes: the language item says why
    // there are none yet (its tooltip), and does not warn.
    expect(hosts.standing.status("go", 1).servers).toEqual({
      items: [],
      detail:
        "machine+toolchain: ホストを起動しています。言語サーバーはまだわかりません",
      problems: false,
    });
    const host = attach(["machine", "toolchain"], []);
    hosts.state({ roles: ["machine", "toolchain"], state: "running" });
    expect(hosts.standing.view(1, "go").waits).toEqual([
      "machine+toolchain: 言語サーバーをまだ知らせていません",
    ]);
    await nextMoment();
    expect(hosts.standing.view(1, "go")).toEqual({
      language: "go",
      rows: [],
      problems: [],
      waits: [],
    });
    expect(hosts.standing.status("go", 1).servers).toBeUndefined();
    // Its servers again, with what keeps others away (a refused settings file).
    host.servers = [
      { name: "gopls", languages: ["go"], from: "settings", state: "idle" },
    ];
    host.rpc.notify("lsp/serversChanged", {
      servers: host.servers,
      problems: ["settings.toml: editor は拒否されました"],
    });
    await nextMoment();
    const view = hosts.standing.view(1, "go");
    expect(view.problems).toEqual([
      "machine+toolchain: settings.toml: editor は拒否されました",
    ]);
    expect(view.rows.map((one) => [one.name, one.from, one.state])).toEqual([
      ["gopls", "settings", "none"],
    ]);
    const status = hosts.standing.status("go", 1);
    expect(items(status)).toBe("gopls:warning");
    expect(status.servers?.problems).toBe(true);
    expect(status.servers?.detail).toContain(
      "machine+toolchain: settings.toml: editor は拒否されました",
    );
  });

  it("says why a buffer the page does not give is served by none, and a host that dropped", async () => {
    const { hosts, attach } = setup();
    attach(["machine", "toolchain"], [rust()]);
    await nextMoment();
    expect(
      hosts.standing.view(
        3,
        "rust",
        "このバッファはファイルではないため、言語サーバーは読めません",
      ).rows,
    ).toEqual([
      {
        name: "rust-analyzer",
        host: "machine+toolchain",
        state: "none",
        reason: "このバッファはファイルではないため、言語サーバーは読めません",
        forLanguage: true,
      },
    ]);
    hosts.state({
      roles: ["machine", "toolchain"],
      state: "down",
      message: "it exited with code 1",
    });
    expect(hosts.standing.view(3, "rust").problems).toEqual([
      "machine+toolchain: ホストは止まっています: it exited with code 1",
    ]);
  });
});
