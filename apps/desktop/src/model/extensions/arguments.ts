/**
 * A member's arguments as a part sent them, read where they are first
 * looked at: the broker, for what it answers or decides on, and main
 * (`main/extensions/services.ts`) for what the broker only passes on. What
 * the broker has read, main takes as it is.
 */

import { isWhole } from "../jsonValue.js";
import {
  agentIdWritten,
  workspaceIdWritten,
  type AgentId,
  type WorkspaceId,
} from "../ids.js";
import { isRecord } from "../record.js";
import type {
  Decoration,
  Diagnostic,
  Range,
  Role,
  TextEdit,
} from "../../../../../packages/extension-api/devhub.js";
import { everyOf } from "../everyOf.js";
import type { JsonValue } from "../jsonValue.js";
import { SEVERITIES } from "../languageRequests.js";
import {
  API_MEMBERS,
  type ApiMemberName,
  type ListKind,
} from "./apiMembers.js";

type Given = JsonValue | undefined;

/** What each item of a list is. */
interface Items {
  readonly edits: TextEdit;
  readonly decorations: Decoration;
  readonly diagnostics: Diagnostic;
}

const ROLES = everyOf<Role>()([
  "error",
  "warning",
  "info",
  "hint",
  "added",
  "removed",
  "changed",
  "accent",
]);
/** The readers, each throwing what `refused` makes of its sentence. */
export function argumentReaders(refused: (why: string) => Error) {
  const text = (value: Given, what: string): string => {
    if (typeof value !== "string") throw refused(`${what} must be text`);
    return value;
  };
  /** A Workspace by its id; whether it is open is the member's to say. */
  const workspace = (value: Given): WorkspaceId => {
    const id = workspaceIdWritten(text(value, "the Workspace's id"));
    if (id === undefined) throw refused("the Workspace's id must be one word");
    return id;
  };
  /** An Agent by its id; whether it is there is the member's to say. */
  const agent = (value: Given): AgentId => {
    const id = agentIdWritten(text(value, "the Agent's id"));
    if (id === undefined) throw refused("the Agent's id must be one word");
    return id;
  };
  const list = (value: Given, what: string): readonly JsonValue[] => {
    if (!Array.isArray(value)) throw refused(`${what} must be a list`);
    return value;
  };
  const record = (
    value: Given,
    what: string,
  ): Readonly<Record<string, JsonValue>> => {
    if (!isRecord(value)) throw refused(`${what} must be an object`);
    return value as Readonly<Record<string, JsonValue>>;
  };
  const optionalText = (value: Given, what: string): string | undefined =>
    value === undefined ? undefined : text(value, what);
  const oneOf = <W extends string>(
    words: readonly W[],
    value: Given,
    what: string,
  ): W => {
    const word = words.find((one) => one === value);
    if (word === undefined)
      throw refused(`${what} must be one of ${words.join(", ")}`);
    return word;
  };
  const place = (value: Given, what: string): number => {
    if (!isWhole(value, 1))
      throw refused(`${what} must be a whole number of 1 or more`);
    return value;
  };
  const range = (value: Given, what: string): Range => {
    const of = record(value, what);
    return {
      startLineNumber: place(of["startLineNumber"], `${what}.startLineNumber`),
      startColumn: place(of["startColumn"], `${what}.startColumn`),
      endLineNumber: place(of["endLineNumber"], `${what}.endLineNumber`),
      endColumn: place(of["endColumn"], `${what}.endColumn`),
    };
  };
  /** One item of each list: what the API declares of it, and nothing else. */
  const item: {
    readonly [K in ListKind]: (
      of: Readonly<Record<string, JsonValue>>,
      what: string,
    ) => Items[K];
  } = {
    edits: (of, what) => ({
      range: range(of["range"], `${what}.range`),
      text: text(of["text"], `${what}.text`),
    }),
    decorations: (of, what) => {
      const after = optionalText(of["after"], `${what}.after`);
      const hover = optionalText(of["hover"], `${what}.hover`);
      return {
        range: range(of["range"], `${what}.range`),
        role: oneOf(ROLES, of["role"], `${what}.role`),
        ...(after === undefined ? {} : { after }),
        ...(hover === undefined ? {} : { hover }),
      };
    },
    diagnostics: (of, what) => {
      const code = optionalText(of["code"], `${what}.code`);
      return {
        range: range(of["range"], `${what}.range`),
        severity: oneOf(SEVERITIES, of["severity"], `${what}.severity`),
        message: text(of["message"], `${what}.message`),
        ...(code === undefined ? {} : { code }),
      };
    },
  };
  return {
    text,
    workspace,
    agent,
    list,
    /**
     * The list of `kind` that `member` takes, where its row says it is, each
     * item as the API declares it; a wrong one is named by its place in it.
     */
    items: <K extends ListKind>(
      member: ApiMemberName,
      kind: K,
      args: readonly JsonValue[],
    ): readonly Items[K][] =>
      list(args[API_MEMBERS[member].takes.indexOf(kind)], `the ${kind}`).map(
        (one, index) => {
          const what = `${kind}[${String(index)}]`;
          return item[kind](record(one, what), what);
        },
      ),
    record,
    /** A record that may be left out, and then has nothing. */
    options: (value: Given, what = "the options") =>
      value === undefined || value === null ? {} : record(value, what),
    texts: (value: Given, what: string, one: string): readonly string[] =>
      list(value, what).map((item) => text(item, one)),
  };
}
