/**
 * `devhub:` links: a place inside DevHub, written the way a URL is.
 *
 * The orchestrator (and any agent) links to an agent, a workspace, a file, a
 * task, an escalation, the Orchestrator screen or a session the same way it links to
 * a web page — in an escalation's `--link`, in a Markdown body, in a chat
 * answer — and DevHub draws it as a chip that goes there. This module is the
 * one place the syntax is read and written; the CLI checks a link against
 * what is open (`main/cli/tell/verbs/link.ts`), and the pages resolve one
 * against the snapshot they draw (`resolveDevhubLink`).
 *
 * The syntax is `DEVHUB_LINK_FORMS`, every segment percent-encoded as a URI
 * component (`/` in a file path excepted).
 *
 * A file's path is written without its leading `/` (the one after `file` is
 * it): `/Users/me/app/src/a b.ts` at line 12 is
 * `devhub:file/Users/me/app/src/a%20b.ts:12`. A `:` in the path is `%3A`,
 * so a trailing `:12` or `:12:3` is always the position. `?` and `#` are not
 * part of any link and must be encoded too.
 *
 * Pure: no DOM, no Node. See `docs/orchestrator.md` (devhub: links).
 */

import { onOneLine } from "./cutText.js";
import { hasControlCharacter } from "./controlCharacters.js";
import { isSessionId, type SessionId } from "./ids.js";
import { ID_PREFIX_MIN, isIdOrPrefix, onlyNamed, shortId } from "./idNames.js";
import { readRaised, escalationRef } from "./raised.js";
import type { Sent } from "./sent.js";
import type { AgentSnapshot, WorkspaceSnapshot } from "./appModel.js";
import type { DrawnAgent } from "./drawnAgent.js";
import type { Escalation } from "./escalations.js";
import type { Task } from "./tasks.js";
import {
  parseTaskId,
  taskMark,
  type TaskId,
  type EscalationId,
} from "./orchestrationIds.js";
import { Refusal } from "./refusal.js";
import { nearestHolding } from "./pathWithin.js";
import { baseName, stripSlashes } from "./pathNames.js";
import { onThisMac } from "./location.js";
import type { EditorFileAt } from "./editorFileAt.js";
import { ORCHESTRATOR_NAME } from "./windowTitles.js";

export const DEVHUB_SCHEME = "devhub:";

export type DevhubLink =
  | { readonly kind: "agent"; readonly agent: string }
  | { readonly kind: "workspace"; readonly workspace: string }
  | ({ readonly kind: "file" } & Omit<EditorFileAt, "end">)
  | { readonly kind: "task"; readonly id: TaskId }
  | { readonly kind: "escalation"; readonly id: EscalationId }
  | { readonly kind: "orchestrator" }
  | { readonly kind: "session"; readonly session: SessionId };

export type DevhubLinkKind = DevhubLink["kind"];

/** Whether what `link` names is of the board, and is in the archive once it is closed. */
export const isArchived = (
  link: DevhubLink,
): link is Extract<DevhubLink, { kind: "task" | "escalation" }> =>
  link.kind === "task" || link.kind === "escalation";

export type DevhubLinkParse =
  | { readonly ok: true; readonly link: DevhubLink }
  | { readonly ok: false; readonly problem: string };

/** How each kind is written. */
const FORMS: Readonly<Record<DevhubLinkKind, string>> = {
  agent: `devhub:agent/<エージェントの id か、${String(ID_PREFIX_MIN)} 文字以上の一意な先頭>`,
  workspace: "devhub:workspace/<ワークスペースの id か名前>",
  file: "devhub:file/<先頭の / を除いた絶対パス>[:行[:列]]",
  task: "devhub:task/<id>",
  escalation: "devhub:escalation/<id>",
  orchestrator: "devhub:orchestrator",
  session: "devhub:session/<セッション id>",
};

/** What is valid, one form a line: for a refusal to list. */
export const DEVHUB_LINK_FORMS: readonly string[] = Object.values(FORMS);

const DEVHUB_LINK_KINDS = Object.keys(FORMS) as readonly DevhubLinkKind[];

const MAX_LINK = 4096;

/**
 * The `devhub:` links a Markdown body makes: `[text](devhub:…)`,
 * `[text](<devhub:…>)` and `<devhub:…>`.
 */
export function devhubLinksIn(markdown: string): readonly string[] {
  const found: string[] = [];
  for (const match of markdown.matchAll(
    /\]\(\s*<?(devhub:[^\s)>]+)>?|<(devhub:[^\s>]+)>/giu,
  ))
    found.push((match[1] ?? match[2])!);
  return found;
}

/** Whether `text` is written as a `devhub:` link at all (valid or not). */
export function isDevhubLink(text: string): boolean {
  return text.slice(0, DEVHUB_SCHEME.length).toLowerCase() === DEVHUB_SCHEME;
}

function decode(segment: string, what: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new LinkProblem(`${what}のパーセントエンコードが正しくありません。`);
  }
}

class LinkProblem extends Refusal {}

const noSuchKind = (kind: string): LinkProblem =>
  new LinkProblem(`devhub:${kind} という種類の devhub: リンクはありません。`);

/** A file as it is typed with the place in it, `path[:line[:column]]`; refused with a line or a column 0. */
export function readFilePosition(typed: string): Omit<EditorFileAt, "end"> {
  const at = /^(.*?):(\d{1,7})(?::(\d{1,7}))?$/su.exec(typed);
  if (at === null) return { path: typed };
  const line = Number(at[2]);
  const column = at[3] === undefined ? undefined : Number(at[3]);
  if (line === 0 || column === 0)
    throw new LinkProblem("行と列は 1 から数えます。");
  return { path: at[1]!, line, ...(column === undefined ? {} : { column }) };
}

/** An id's `#` as it was written: in an address it is `%23`, a bare one begins a fragment. */
const sharp = (id: string): string => id.replace(/^%23/u, "#");

function parseFile(rest: string): DevhubLink {
  const { path: rawPath, ...at } = readFilePosition(rest);
  if (rawPath.startsWith("/"))
    throw new LinkProblem(
      "ファイルのパスは先頭の / を除いて書いてください (devhub:file/Users/…)。",
    );
  const segments = rawPath.split("/").map((one) => decode(one, "パス"));
  const path = `/${segments.join("/")}`;
  if (rawPath === "" || segments.some((one) => one === ""))
    throw new LinkProblem("ファイルのパスに空の区切りがあります。");
  if (segments.some((one) => one === "." || one === ".."))
    throw new LinkProblem("ファイルのパスに . か .. の区切りがあります。");
  if (segments.some((one) => one.includes("/") || hasControlCharacter(one)))
    throw new LinkProblem("ファイルのパスに使えない文字があります。");
  return {
    kind: "file",
    path,
    ...at,
  };
}

function parseOrThrow(text: string): DevhubLink {
  if (!isDevhubLink(text))
    throw new LinkProblem(
      `${JSON.stringify(text)} は devhub: リンクではありません。`,
    );
  if (text.length > MAX_LINK) throw new LinkProblem("リンクが長すぎます。");
  const body = text.slice(DEVHUB_SCHEME.length);
  if (body.startsWith("/"))
    throw new LinkProblem(
      "devhub: リンクに // は付けません: devhub:agent/<id>。",
    );
  if (/[?#\s]/u.test(body))
    throw new LinkProblem(
      "devhub: リンクにはクエリ、フラグメント、空白を入れません。パーセントエンコードしてください。",
    );
  const slash = body.indexOf("/");
  const kind = (slash < 0 ? body : body.slice(0, slash)).toLowerCase();
  const rest = slash < 0 ? undefined : body.slice(slash + 1);
  if (kind === "orchestrator") {
    if (rest !== undefined && rest !== "")
      throw new LinkProblem("devhub:orchestrator の後には何も付けません。");
    return { kind: "orchestrator" };
  }
  if (rest === undefined || rest === "") {
    if (DEVHUB_LINK_KINDS.some((one) => one === kind))
      throw new LinkProblem(
        `devhub:${kind}/ の / の後に指すものを付けてください。`,
      );
    throw noSuchKind(kind);
  }
  switch (kind) {
    case "agent": {
      const agent = decode(rest, "エージェント");
      if (!isIdOrPrefix(agent))
        throw new LinkProblem(
          `devhub:agent/ にはエージェントの id か、その ${String(ID_PREFIX_MIN)} 文字以上を付けてください。`,
        );
      return { kind: "agent", agent: agent.toLowerCase() };
    }
    case "workspace": {
      const workspace = decode(rest, "ワークスペース");
      if (workspace.trim() === "" || hasControlCharacter(workspace))
        throw new LinkProblem(
          "devhub:workspace/ にはワークスペースの id か名前を付けてください。",
        );
      if (workspace.length > 256)
        throw new LinkProblem("ワークスペースの名前が長すぎます。");
      return { kind: "workspace", workspace };
    }
    case "file":
      return parseFile(rest);
    case "task": {
      const id = parseTaskId(sharp(rest).replace(/^%25/u, "%"));
      if (id === undefined)
        throw new LinkProblem(
          "devhub:task/ にはタスクの id (12) を付けてください。",
        );
      return { kind: "task", id };
    }
    case "escalation": {
      const named = readRaised(sharp(rest), "escalation");
      if (named === undefined)
        throw new LinkProblem(
          "devhub:escalation/ にはエスカレーションの id (12) を付けてください。",
        );
      return { kind: "escalation", id: named.id };
    }
    case "session": {
      const session = decode(rest, "セッション");
      if (!isSessionId(session))
        throw new LinkProblem(
          "devhub:session/ にはセッション id を付けてください。",
        );
      return { kind: "session", session };
    }
    default:
      throw noSuchKind(kind);
  }
}

/** Read a `devhub:` link, or say what is wrong with it. */
export function parseDevhubLink(text: string): DevhubLinkParse {
  try {
    return { ok: true, link: parseOrThrow(text.trim()) };
  } catch (error: unknown) {
    if (error instanceof LinkProblem)
      return { ok: false, problem: error.message };
    throw error;
  }
}

/** The link `parsed` read of `text`; refused where it is none. */
export function linkRead(text: string, parsed: DevhubLinkParse): DevhubLink {
  if (!parsed.ok) throw notALink(text, parsed.problem);
  return parsed.link;
}

/** That `text` is no `devhub:` link, for `problem` (`DevhubLinkParse`). */
export function notALink(text: string, problem: string): Refusal {
  return new Refusal(
    `${text} は devhub: リンクとして読めません: ${problem}`,
    `${text} は devhub: リンクとして読めません。`,
  );
}

/**
 * A link as the system hands it to DevHub from outside — a click in Slack,
 * Notes or a browser (`main/shell/openFromUrl.ts`) — read as the link it is.
 *
 * The canonical spelling has no `//` (`devhub:agent/<id>`), and that is the
 * only spelling `parseDevhubLink` reads: inside DevHub a link is written by
 * DevHub or by `devhub --tell link`. Outside it, a person may have typed
 * `devhub://agent/<id>` — the shape a URL "usually" has, and the one some
 * apps only make clickable — and an app may add a slash at the end. Both are
 * the same place, so here, and only here, the slashes after the scheme and
 * the trailing ones are let go of before it is read; what is not a link
 * after that is refused the way any other is.
 */
export function parseExternalDevhubUrl(url: string): DevhubLinkParse {
  const text = url.trim();
  if (!isDevhubLink(text)) return parseDevhubLink(text);
  let body = text.slice(DEVHUB_SCHEME.length).replace(/^\/+/u, "");
  // A file's path keeps its slashes: `file/` is what follows, and a trailing
  // slash there is a folder, which the link refuses for itself.
  if (!/^file\//iu.test(body)) body = body.replace(/\/+$/u, "");
  return parseDevhubLink(`${DEVHUB_SCHEME}${body}`);
}

/**
 * The link as Markdown, `[name](devhub:…)`: what Copy Markdown Link
 * puts on the clipboard, for a task's body, a note, a chat. The name is the
 * place's own (an agent's display name), with Markdown's brackets and
 * backslash escaped and its whitespace one space, so a name cannot end the
 * link early; an empty one is the link itself.
 */
export function markdownDevhubLink(name: string, link: DevhubLink): string {
  const href = formatDevhubLink(link);
  const text = onOneLine(name).replace(/[\\[\]]/gu, (mark) => `\\${mark}`);
  return `[${text === "" ? href : text}](${href})`;
}

/** A path segment: a URI component, with `:` (the position's mark) encoded too. */
function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/:/gu, "%3A");
}

/** The canonical spelling of a link: what `parseDevhubLink` reads back as `link`. */
export function formatDevhubLink(link: DevhubLink): string {
  switch (link.kind) {
    case "agent":
      return `${DEVHUB_SCHEME}agent/${encodeSegment(link.agent)}`;
    case "workspace":
      return `${DEVHUB_SCHEME}workspace/${encodeSegment(link.workspace)}`;
    case "file": {
      const path = link.path
        .replace(/^\/+/u, "")
        .split("/")
        .map(encodeSegment)
        .join("/");
      return `${DEVHUB_SCHEME}file/${path}${positionSuffix(link.line, link.column)}`;
    }
    case "task":
      return `${DEVHUB_SCHEME}task/${String(link.id)}`;
    case "escalation":
      return `${DEVHUB_SCHEME}escalation/${String(link.id)}`;
    case "orchestrator":
      return `${DEVHUB_SCHEME}orchestrator`;
    case "session":
      return `${DEVHUB_SCHEME}session/${encodeSegment(link.session)}`;
  }
}

/** `:12` or `:12:3`, or nothing. */
export function positionSuffix(line?: number, column?: number): string {
  if (line === undefined) return "";
  return `:${String(line)}${column === undefined ? "" : `:${String(column)}`}`;
}

// --- resolving against what is open -------------------------------------------

/** What a link is resolved against, of a row as a page has it. */
export interface LinkableAgent
  extends Sent<AgentSnapshot, Record<"id" | "name", true>> {
  readonly drawn: Pick<DrawnAgent, "status">;
}

export interface LinkableWorkspace
  extends Sent<
    WorkspaceSnapshot,
    Record<"id" | "label" | "root", true> & {
      readonly location: { readonly kind: true; readonly host: true };
    }
  > {
  readonly agents: readonly LinkableAgent[];
}

export type LinkableTask = Pick<Task, "id" | "title">;

export interface LinkableEscalation
  extends Pick<Escalation, "id" | "taskId" | "title"> {
  /** As the board says it (`EscalationWire.state`). */
  readonly state: string;
}

export interface LinkPlaces {
  readonly workspaces: readonly LinkableWorkspace[];
  readonly tasks: readonly LinkableTask[];
  readonly escalations: readonly LinkableEscalation[];
  /** Whether there is an Orchestrator row to go to. */
  readonly orchestrator: boolean;
}

export type ResolvedLink =
  | {
      readonly kind: "agent";
      readonly agent: LinkableAgent;
      readonly workspace: LinkableWorkspace;
    }
  | { readonly kind: "workspace"; readonly workspace: LinkableWorkspace }
  | (Extract<DevhubLink, { kind: "file" }> & {
      readonly workspace: LinkableWorkspace;
    })
  | { readonly kind: "task"; readonly task: LinkableTask }
  | {
      readonly kind: "escalation";
      readonly escalation: LinkableEscalation;
      /** Its task: where it is read. */
      readonly task: LinkableTask;
    }
  | { readonly kind: "orchestrator" }
  /** Resolved later, by asking main which agent runs it. */
  | { readonly kind: "session"; readonly session: SessionId };

export type LinkResolution =
  | { readonly found: true; readonly target: ResolvedLink }
  /** `reason`: a whole sentence. */
  | { readonly found: false; readonly reason: string };

/**
 * The open Workspace a file belongs to: the one whose root is its nearest
 * ancestor, this Mac's before a host's at the same depth.
 */
export function owningWorkspace<W extends { readonly root: string }>(
  path: string,
  workspaces: readonly W[],
  here: (workspace: W) => boolean,
): W | undefined {
  return nearestHolding(
    path,
    [...workspaces.filter(here), ...workspaces.filter((one) => !here(one))],
    (one) => stripSlashes(one.root),
  );
}

/** Where a link leads in what is open now, or why it leads nowhere. */
export function resolveDevhubLink(
  link: DevhubLink,
  places: LinkPlaces,
): LinkResolution {
  switch (link.kind) {
    case "agent": {
      // A prefix shared by agents of two workspaces names neither.
      const all = places.workspaces.flatMap((workspace) =>
        workspace.agents.map((agent) => ({ id: agent.id, agent, workspace })),
      );
      const one = onlyNamed(all, link.agent, (each) => each.id);
      return one === undefined
        ? { found: false, reason: "このエージェントは開いていません。" }
        : {
            found: true,
            target: {
              kind: "agent",
              agent: one.agent,
              workspace: one.workspace,
            },
          };
    }
    case "workspace": {
      const workspace = onlyNamed(
        places.workspaces,
        link.workspace,
        (one) => one.id,
        (one) => one.label === link.workspace,
      );
      return workspace === undefined
        ? { found: false, reason: "このワークスペースは開いていません。" }
        : { found: true, target: { kind: "workspace", workspace } };
    }
    case "file": {
      const workspace = owningWorkspace(
        link.path,
        places.workspaces,
        onThisMac,
      );
      return workspace === undefined
        ? {
            found: false,
            reason: "このファイルを含むワークスペースが開いていません。",
          }
        : { found: true, target: { ...link, workspace } };
    }
    case "task": {
      const task = places.tasks.find((one) => one.id === link.id);
      return task === undefined
        ? { found: false, reason: "このタスクはありません。" }
        : { found: true, target: { kind: "task", task } };
    }
    case "escalation": {
      const escalation = places.escalations.find((one) => one.id === link.id);
      const task =
        escalation === undefined
          ? undefined
          : places.tasks.find((one) => one.id === escalation.taskId);
      return escalation === undefined || task === undefined
        ? { found: false, reason: "このエスカレーションはありません。" }
        : { found: true, target: { kind: "escalation", escalation, task } };
    }
    case "orchestrator":
      return places.orchestrator
        ? { found: true, target: { kind: "orchestrator" } }
        : { found: false, reason: "Orchestrator がありません。" };
    case "session":
      return { found: true, target: link };
  }
}

/**
 * The canonical link to a place that was found — by its id, whatever the
 * link that found it said (a prefix, a workspace's name): what Copy Link
 * copies, so a copied link goes on naming the same thing.
 */
export function linkToTarget(target: ResolvedLink): DevhubLink {
  switch (target.kind) {
    case "agent":
      return { kind: "agent", agent: target.agent.id };
    case "workspace":
      return { kind: "workspace", workspace: target.workspace.id };
    case "file":
      return {
        kind: "file",
        path: target.path,
        ...(target.line === undefined ? {} : { line: target.line }),
        ...(target.column === undefined ? {} : { column: target.column }),
      };
    case "task":
      return { kind: "task", id: target.task.id };
    case "escalation":
      return { kind: "escalation", id: target.escalation.id };
    case "orchestrator":
      return { kind: "orchestrator" };
    case "session":
      return { kind: "session", session: target.session };
  }
}

/** What a place is called, as its chip names it: a Markdown link's text. */
export function linkTargetName(target: ResolvedLink): string {
  switch (target.kind) {
    case "agent":
      return target.agent.name;
    case "workspace":
      return target.workspace.label;
    case "file":
      return `${baseName(target.path)}${positionSuffix(target.line, target.column)}`;
    case "task":
      return `${taskMark(target.task.id)} ${target.task.title}`;
    case "escalation":
      return `${escalationRef(target.escalation.id)} ${target.escalation.title}`;
    case "orchestrator":
      return ORCHESTRATOR_NAME;
    case "session":
      return shortId(target.session);
  }
}
