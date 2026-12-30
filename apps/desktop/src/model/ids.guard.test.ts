/**
 * An id of DevHub's has one type (`AgentId`, `TaskId`, ...), and a plain
 * string or number becomes one where it comes in, by the reader beside that
 * type: declared as a plain one further in, or cast to it, it could be any
 * other id or a word a person typed, and nothing would say so.
 *
 * Read from the source alone, by the names ids go by: a word that may name
 * one (`agent`, `named`) is no id, and is called neither.
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  type Source,
  shippedSources,
  treeOf,
} from "./sourceImports.testKit.js";

/** Other names an id goes by than its type's own (`agentId`). */
const ALSO_CALLED: Readonly<Record<string, string>> = {
  profileId: "AgentProfileId",
  paneId: "PageId",
  injectionId: "PendingId",
};

/**
 * Where one stands plain, or is cast, for what is written there is not an id
 * of DevHub's yet, or not in TypeScript any more.
 */
const EDGES: Readonly<Record<string, string>> = {
  // A record as an earlier DevHub kept it, read by its migration.
  "model/tasksStorage/old/versions1to5.ts: requestId": "a kept record's",
  // Chromium's protocol calls a frame's session so, in the messages themselves.
  "main/browser/cdpEndpoint.ts: sessionId": "Chromium's",
  // What the codex CLI's own protocol says, generated from it.
  "main/agent/conversation/codex/protocol/FuzzyFileSearchSessionCompletedNotification.ts: sessionId":
    "codex's",
  "main/agent/conversation/codex/protocol/FuzzyFileSearchSessionUpdatedNotification.ts: sessionId":
    "codex's",
  "main/agent/conversation/codex/protocol/v2/Thread.ts: sessionId": "codex's",
  "main/agent/conversation/codex/protocol/v2/ThreadAttachmentUpdatedNotification.ts: attachmentId":
    "codex's",
  // The readers of a call are typed one by one, their list as a whole here:
  // the first is `agent`, which reads an Agent's id.
  "ipc/conversation.ts: as AgentId": "read by the call's first reader",
  // What gives a number its id gives back what is no number, to be set aside:
  // here the number was read.
  "model/tasksStorage/old/ended.ts: as TaskId": "the id just given",
  // The place in a script's `printf` the shell puts the session in.
  "main/agent/conversation/opencode/launch.ts: as SessionId": "the shell's",
  // The number a record of version 1 named its task by.
  "model/tasksStorage/old/beforeTasks.ts: taskId": "a kept record's",
};

const DECLARED =
  /\btype (\w+Id) =\s*(?:Brand<(?:string|number), "\w+">|\w+Id \| \w+Id);/gu;

/** Every id type, by the file that declares it: the one that makes them. */
function idTypes(sources: readonly Source[]): ReadonlyMap<string, string> {
  return new Map(
    sources.flatMap(({ path, text }) =>
      [...text.matchAll(DECLARED)].map(([, type]) => [type!, path] as const),
    ),
  );
}

const nameOf = (type: string) => type[0]!.toLowerCase() + type.slice(1);

/** The types a value of the written one is, or holds: a list's, a map's, a call's answer. */
function held(type: ts.TypeNode | undefined): readonly string[] {
  if (type === undefined) return [];
  if (ts.isUnionTypeNode(type)) return type.types.flatMap(held);
  if (ts.isArrayTypeNode(type)) return held(type.elementType);
  if (
    ts.isTypeOperatorNode(type) ||
    ts.isParenthesizedTypeNode(type) ||
    ts.isFunctionTypeNode(type)
  )
    return held(type.type);
  if (ts.isTupleTypeNode(type)) return type.elements.flatMap(held);
  if (ts.isNamedTupleMember(type)) return held(type.type);
  if (ts.isTypeReferenceNode(type) && type.typeArguments !== undefined)
    return type.typeArguments.flatMap(held);
  return [type.getText()];
}

/** What is cast by a cast to `type`: what it holds, a record's members too. */
function castTo(type: ts.TypeNode): readonly string[] {
  const all: string[] = [...held(type)];
  const seen = (node: ts.Node): void => {
    if (ts.isTypeLiteralNode(node))
      for (const member of node.members)
        if (ts.isPropertySignature(member) && member.type !== undefined)
          all.push(...castTo(member.type));
    ts.forEachChild(node, seen);
  };
  seen(type);
  return all;
}

const isPlain = (type: ts.TypeNode | undefined): boolean =>
  held(type).some((one) => one === "string" || one === "number");

/** Each `path: name` an id is declared plain at, and `path: as Type` it is cast at. */
function plainIds(
  sources: readonly Source[],
  types: ReadonlyMap<string, string>,
): readonly string[] {
  const names = new Set([
    ...[...types.keys()].map(nameOf),
    ...Object.keys(ALSO_CALLED),
  ]);
  const said = new RegExp(
    `\\b(?:${[...names].join("|")})s?\\b|\\bas [^;]*?\\b(?:${[...types.keys()].join("|")})\\b`,
    "u",
  );
  const found = new Set<string>();
  for (const source of sources) {
    if (!said.test(source.text)) continue;
    const seen = (node: ts.Node): void => {
      if (
        (ts.isPropertySignature(node) ||
          ts.isPropertyDeclaration(node) ||
          ts.isParameter(node) ||
          ts.isVariableDeclaration(node) ||
          ts.isMethodSignature(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isGetAccessor(node) ||
          ts.isNamedTupleMember(node)) &&
        isPlain(node.type)
      ) {
        const name = node.name.getText().replace(/^#/u, "");
        if (names.has(name) || names.has(name.replace(/s$/u, "")))
          found.add(`${source.path}: ${name}`);
      }
      if (ts.isAsExpression(node))
        for (const type of castTo(node.type)) {
          const maker = types.get(type);
          if (maker !== undefined && maker !== source.path)
            found.add(`${source.path}: as ${type}`);
        }
      ts.forEachChild(node, seen);
    };
    seen(treeOf(source));
  }
  return [...found].sort();
}

describe("an id of DevHub's", () => {
  const sources = shippedSources();
  const types = idTypes(sources);

  it("has a type, whatever else its name is", () => {
    expect([...types.keys()]).toEqual(
      expect.arrayContaining(Object.values(ALSO_CALLED)),
    );
    expect([...types.keys()]).toEqual(
      expect.arrayContaining(["AgentId", "TaskId", "PtyId", "PageId"]),
    );
  });

  it("is a plain string, or cast to its type, at the listed edges alone", () => {
    expect(plainIds(sources, types)).toEqual(Object.keys(EDGES).sort());
  });

  it("of a machine or a toolchain is asked for this one by isThisMachine", () => {
    // `isThisMachine` takes both: a comparison by hand is a second answer.
    const compared = sources
      .filter(({ text }) =>
        /[!=]==\s*THIS_MACHINE\b|\bTHIS_MACHINE\s*[!=]==/u.test(text),
      )
      .map(({ path }) => path);
    expect(compared).toEqual([types.get("MachineId")]);
  });

  it("is found where it is declared or cast", () => {
    const made = [
      {
        path: "ids.ts",
        text: 'export type AgentId = Brand<string, "AgentId">;\nconst made = (raw: string) => raw as AgentId;',
      },
      {
        path: "use.ts",
        text: "interface Held { readonly agentId?: string; agentIds: readonly string[]; agent: string }\nfunction f(profileId: string | undefined, by: Map<string, number>) { return by as Map<AgentId, number>; }",
      },
      {
        path: "deep.ts",
        text: "const a = JSON.parse(b) as { readonly ids: readonly AgentId[] };\nconst c = d as Map<string, [AgentId, number]>;",
      },
      {
        path: "right.ts",
        text: "interface Held { readonly agentId: AgentId }",
      },
    ];
    expect(plainIds(made, idTypes(made))).toEqual([
      "deep.ts: as AgentId",
      "use.ts: agentId",
      "use.ts: agentIds",
      "use.ts: as AgentId",
      "use.ts: profileId",
    ]);
  });
});
