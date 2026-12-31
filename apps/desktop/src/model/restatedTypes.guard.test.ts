/**
 * One thing is held as one type wherever it is worked on: a type written out
 * again beside the one it has (inline, or under a second name) goes its own
 * way when a field is added to the other, and nothing says so.
 *
 * What is caught is an object type with the same fields of the same types as
 * an exported one, or as one of its own module: whatever their order, and
 * whether a field may be written, left out, `undefined` or `null`
 * (`restatedTypes.testKit.ts`); and one written out inline twice, with no
 * name anywhere. Not caught: one that lacks a field or has one more, a
 * class's fields, a component's own props, a type with parameters, and fields
 * alike that say too little to be the same thing (a kind and one thing, two
 * plain fields).
 */

import { describe, expect, it } from "vitest";
import { restatedTypes, type Restated } from "./restatedTypes.testKit.js";
import { shippedSources } from "./sourceImports.testKit.js";

/** Types that only look alike, by `path: name = the other's name`, each with what it is that the other is not. */
const ONLY_ALIKE: Readonly<Record<string, string>> = {
  "browserScript/protocol.ts: LocatorOperations.waitFor = PageOperations.loadState":
    "what an element is waited to be; the other what a page's loading is",
  "browserScript/worker.ts: Waiting = WaitingCall":
    "a script's operation, answered over its own port; the other an engine's or main's call",
  "model/browserContainer.ts: BrowserContainer.of = GroupRosterAgent":
    "an Agent, and a session's name among its own; the other an Agent and what it is called",
  "editor/session/buffers.ts: editBuffer.args = ShownBuffer":
    "a buffer to show, in the current window when none is named",
  "ipc/extensionBroker.ts: BrokerMethods.lsp/part/asked = BrokerMethods.lsp/part/request":
    "a server's request of its part; the other the part's of its server",
  "ipc/extensionBroker.ts: BrokerMethods.part/runUi = BrokerMethods.broker/retry":
    "each call says its own; they are asked by different sides",
  "ipc/extensionHost.ts: RpcMethods.lsp/stop = RpcMethods.lsp/restart":
    "two calls, each with its own row in the table",
  "main/browser/browserComments.ts: CommentTarget = GroupRosterAgent":
    "whom a page's comments go to; a roster lists the Agents a group may have",
  "main/browser/workspaceBrowser.ts: WorkspaceBrowserImpl.allowFilesAs.agent = FileApproval.agent":
    "the Agent of the approval, the same thing: `FileApproval` is to be named there",
  "main/browser/workspaceBrowser.ts: WorkspaceBrowserImpl.sendFilesAs.agent = FileApproval.agent":
    "the Agent of the approval, the same thing: `FileApproval` is to be named there",
  "main/runtime/dockerJson.ts: dockerRefusal.result = ProgramSaid":
    "the extension library's own, which takes nothing from DevHub",
  "main/shell/loginEnvironment.ts: printerCommand = Line":
    "a shell's script and its flags; the other is a command of DevHub's, which a key runs",
  "main/storage/stateStore.ts: JsonStateStore.loaded = readInside":
    "DevHub's own state as last read; the other a file a page asked for",
  "shell/pageHost/PageHostPages.tsx: ExtensionPageFrame = ExtensionCommand":
    "an extension's page and its id on the port; the other a command of one",
  "model/intents.ts: AgentProfileResolution = AgentCloseResult":
    "a profile that was not found; the other an Agent that did not close",
  "model/intents.ts: WorkspaceCloseResult = Close":
    "how one close ended; the other how a Workspace stands, which keeps the failure",
  "model/keybindings.ts: boundLines.rows = boundLines":
    "the rows while their keys are gathered",
  "model/nameAt.ts: nameAt = DictationAnchor":
    "a name and where it is; a dictation's `text` is the whole field's",
  "model/tomlDocument.ts: Edit = DictationAnchor":
    "what is written in place of a span; a dictation's `text` is the whole field's",
  "model/tokenTranscripts.ts: codexCounts.said = ResultUsage":
    "Codex's counts, whose input includes what was cached; Claude's leaves it out",
  "model/troubles.ts: TroubleMove = ScreenRelease":
    "a trouble taken off its task; the other let a report through its check",
  "shell/components/tabStrip/TabStrip.tsx: StripTab.broadcast = PickerPreview.tabs.pages":
    "a mark on a tab and its sentence; the other a page of a tab, listed",
  "shell/conversation/render/renderService.ts: Lane.waiting = WaitingCall":
    "a drawing asked of the render worker; the other an engine's or main's call",
  "shell/tooltip/TooltipApp.tsx: MeterAct = SpecialAction":
    "what the person does about a key; the other is what main carries out for a report",
  "shell/window/ShellDocument.tsx: LaidRegion.LaidRegion = RegionInstanceWire":
    "any region's, most of them of no Workspace and no instance",
  "shell/window/paneScene.ts: Cuts = Edges":
    "how deep a box is cut at each side, not where its sides are",
};

/** Codex's protocol, generated from it: its types are as many as it has messages. */
const GENERATED = "main/agent/conversation/codex/protocol/";

const pairOf = ({ at, owner }: Restated): string => `${at} = ${owner.name}`;

/** What whoever wrote it reads: where, whose it is, and what to do. */
const said = (one: Restated): string =>
  `${one.at.replace(": ", `:${String(one.line)}: `)} writes out ${one.fields}, which ${
    one.owner.unnamed
      ? `${one.owner.name} in src/${one.owner.path} writes out too. If it is the same thing, declare it once and name it in both. `
      : `is the type ${one.owner.name} of src/${one.owner.path}. If it is the same thing, name that type there (a part of it with Pick or Omit, more with extends or &). `
  }` +
  `If it only looks the same, add ${JSON.stringify(pairOf(one))} to ONLY_ALIKE in src/model/restatedTypes.guard.test.ts, with what it is that the other is not.`;

describe("an object type", () => {
  const found = restatedTypes(
    shippedSources().filter(({ path }) => !path.startsWith(GENERATED)),
  );

  it("is written out once, and named wherever else the same thing is held", () => {
    expect(
      found.filter((one) => !(pairOf(one) in ONLY_ALIKE)).map(said),
    ).toEqual([]);
  });

  it("is listed as only alike while it is", () => {
    const pairs = new Set(found.map(pairOf));
    expect(Object.keys(ONLY_ALIKE).filter((pair) => !pairs.has(pair))).toEqual(
      [],
    );
  });
});

describe("a type written out again", () => {
  const OWNER = {
    path: "owner.ts",
    text: [
      "export type AgentId = string & { brand: 1 };",
      "interface Named { readonly name: string }",
      "export interface Held extends Named { readonly id: AgentId; readonly tags?: readonly string[] }",
    ].join("\n"),
  };
  const pairs = (text: string) =>
    restatedTypes([OWNER, { path: "use.ts", text }]).map(pairOf);
  const IMPORT = 'import type { AgentId as Id, Held } from "./owner.js";\n';

  it.each([
    [
      "in a parameter, in another order, its fields to be written",
      "function f(one: { tags: string[]; id: Id; name: string }) {}",
      "f.one",
    ],
    [
      "in a list held in a class",
      "class C { #all = new Map<string, { id: Id; name: string; tags?: string[] | undefined }[]>(); }",
      "C.#all",
    ],
    [
      "in a cast",
      "const a = JSON.parse(b) as { id: Id; name: string; tags: string[] | null };",
      "a",
    ],
    [
      "under a second name",
      "interface Kept { id: Id; name: string; tags?: readonly string[] }",
      "Kept",
    ],
    [
      "as a part of another with the rest",
      "type Kept = Pick<Held, 'id'> & { name: string; tags?: string[] };",
      undefined,
    ],
    [
      "as a type made from it",
      "interface Kept extends Held { tags: readonly string[] }",
      undefined,
    ],
    ["named", "function f(one: Held, two: Omit<Held, 'id'>) {}", undefined],
    [
      "beside the rest of a literal it is in",
      "function f(one: { id: Id; name: string } & { tags: string[] }) {}",
      "f.one",
    ],
    [
      "with an id of another type",
      "function f(one: { id: string; name: string; tags: string[] }) {}",
      undefined,
    ],
    [
      "as a kind and one thing",
      'type A = { kind: "a"; id: Id }; type B = { kind: "a"; id: Id };',
      undefined,
    ],
  ])("%s", (_, text, at) => {
    expect(pairs(IMPORT + text)).toEqual(
      at === undefined ? [] : [`use.ts: ${at} = Held`],
    );
  });

  it.each([
    [
      "in a parameter and in a result",
      "function f(one: { id: Id; at: number }): { readonly at: number; readonly id: Id } {}",
      ["use.ts: f = f.one"],
    ],
    [
      "in the props of two components",
      "const A = ({ id }: { id: Id; at: number }) => id; const B = ({ at }: { id: Id; at: number }) => at;",
      [],
    ],
  ])("under no name, %s", (_, text, said) => {
    expect(pairs(IMPORT + text)).toEqual(said);
  });
});
