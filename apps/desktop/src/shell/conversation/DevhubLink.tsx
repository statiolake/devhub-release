/**
 * A `devhub:` link, drawn: a compact chip that names the place it leads to,
 * live, and goes there inside DevHub.
 *
 * The syntax and the resolving are `model/devhubLink.ts`'s. What the page
 * supplies is `DevhubLinks` — the places open now (from its snapshot and the
 * board) and how to go to one — through `DevhubLinksProvider`; the Agents
 * page's is `shell/agents/devhubLinks.tsx`. The chip draws the place's
 * current name: an agent's display name and status mark, a workspace's name,
 * a file's basename and `:line`, a task's or an escalation's number and title. What the
 * author wrote as the link's text is not drawn — the place's own name is the
 * one that stays true.
 *
 * It is a button, never an `<a href>`: there is nothing a browser could do
 * with it, and a click goes where `navigate` says (`select_context` with
 * `reason: "explicit"`, the open-file routing, the board), never to the
 * system. A link to a task or an escalation that closed is what it was —
 * its number, its title, how and when it closed — read from main (the
 * archive, statiolake/project-items#207), quiet and going nowhere: there is
 * nothing open to go to. A link that does not parse, or names nothing at
 * all — or a page with no provider — is the author's text, as text, with a
 * quiet Not found.
 */

import { useEffect, useState, type ReactNode } from "react";
import {
  baseName,
  formatDevhubLink,
  linkToTarget,
  parseDevhubLink,
  positionSuffix,
  resolveDevhubLink,
  type LinkPlaces,
  type ResolvedLink,
} from "../../model/devhubLink";
import type { AgentStatus } from "../../ipc/appShell";
import type { ClosedLinkWire } from "../../ipc/contract";
import { StatusMark } from "../components/sidebar/StatusMark";
import { createPublishedContext } from "../model/publishedValue";
import { devhubMenu, linkMenuHandlers, type ShowMenu } from "./linkMenu";
import type { BrowserOpener } from "../../model/fileOpeners";

export interface DevhubLinks {
  readonly places: LinkPlaces;
  /** Go there, as an explicit move. Rejects with what went wrong. */
  readonly navigate: (target: ResolvedLink) => Promise<void>;
  /** The open agent running `session`, or `null` (asked of main). */
  readonly sessionAgent: (session: string) => Promise<string | null>;
  /** Task or escalation `id` closed, as main keeps it, or `null` (`ClosedLinkWire`). */
  readonly closed: (
    kind: "task" | "escalation",
    id: number,
  ) => Promise<ClosedLinkWire | null>;
  readonly reportFailure: (error: unknown) => void;
  /** Copy Link / Copy Markdown Link, through main, with its notice. */
  readonly copyLink: (link: string, markdown: boolean) => Promise<void>;
  /** A native menu at `at`, resolved to the id chosen (`linkMenu.ts`). */
  readonly showContextMenu: ShowMenu;
  /**
   * A `devhub:file` link's HTML file in a browser (`model/fileOpeners.ts`),
   * in the browser of `workspaceId`, the Workspace that holds it. Absent
   * where there is no browser to ask; offered only for a Workspace on this
   * Mac (`LinkableWorkspace.local`).
   */
  readonly openFileIn?: (
    path: string,
    where: BrowserOpener,
    workspaceId: string,
  ) => Promise<void>;
}

/**
 * A published value (`publishedValue.tsx`): it changes with every app
 * snapshot, and a transcript holds many links.
 */
const Links = createPublishedContext<DevhubLinks>();

export const DevhubLinksProvider = Links.Provider;

export const useDevhubLinks: () => DevhubLinks | undefined = Links.useValue;

const KIND_LABEL: Record<ResolvedLink["kind"], string> = {
  agent: "エージェント",
  workspace: "ワークスペース",
  file: "ファイル",
  task: "タスク",
  escalation: "エスカレーション",
  orchestrator: "Orchestrator",
  session: "セッション",
};

function Glyph({ kind }: { readonly kind: ResolvedLink["kind"] }) {
  const path = (() => {
    switch (kind) {
      // A head and shoulders.
      case "agent":
      case "session":
        return (
          <>
            <circle cx="8" cy="5.5" r="2.5" />
            <path d="M3.5 13.5c.6-2.6 2.4-4 4.5-4s3.9 1.4 4.5 4" />
          </>
        );
      // A folder.
      case "workspace":
        return <path d="M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z" />;
      // A page with a folded corner.
      case "file":
        return (
          <>
            <path d="M4 2.5h5l3 3v8H4z" />
            <path d="M9 2.5v3h3" />
          </>
        );
      // A checkbox.
      case "task":
        return (
          <>
            <rect x="3" y="3" width="10" height="10" rx="2" />
            <path d="M5.5 8.2 7.3 10l3.4-4" />
          </>
        );
      // A flag.
      case "escalation":
        return (
          <>
            <path d="M4 13.5v-11" />
            <path d="M4 3h7.5l-1.8 2.6L11.5 8.2H4" />
          </>
        );
      // Three linked nodes.
      case "orchestrator":
        return (
          <>
            <circle cx="8" cy="4" r="1.6" />
            <circle cx="4" cy="12" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <path d="M7.2 5.4 4.8 10.6M8.8 5.4l2.4 5.2" />
          </>
        );
    }
  })();
  return (
    <svg
      className="devhub-link-glyph"
      viewBox="0 0 16 16"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {path}
    </svg>
  );
}

/** The text an unusable link is left as, with the quiet mark. */
function Missing({
  children,
  href,
}: {
  readonly children?: ReactNode;
  readonly href: string;
}) {
  return (
    <span className="devhub-link is-missing" data-href={href}>
      <span className="devhub-link-text">{children ?? href}</span>
      <span className="devhub-link-missing">見つかりません</span>
    </span>
  );
}

function Chip({
  target,
  links,
}: {
  readonly target: ResolvedLink;
  readonly links: DevhubLinks;
}) {
  const label = (() => {
    switch (target.kind) {
      case "agent":
        return (
          <>
            <StatusMark
              status={target.agent.status as AgentStatus}
              unread={undefined}
            />
            <span className="devhub-link-name">{target.agent.displayName}</span>
          </>
        );
      case "workspace":
        return (
          <span className="devhub-link-name">{target.workspace.label}</span>
        );
      case "file":
        return (
          <span className="devhub-link-name">
            {baseName(target.path)}
            {positionSuffix(target.line, target.column)}
          </span>
        );
      case "task":
        return (
          <>
            <span className="devhub-link-sub">%{String(target.task.id)}</span>
            <span className="devhub-link-name">{target.task.title}</span>
          </>
        );
      case "escalation":
        return (
          <>
            <span className="devhub-link-sub">
              !{String(target.escalation.id)}
            </span>
            <span className="devhub-link-name">{target.escalation.title}</span>
          </>
        );
      case "orchestrator":
        return <span className="devhub-link-name">Orchestrator</span>;
      case "session":
        return (
          <span className="devhub-link-name">{target.session.slice(0, 8)}</span>
        );
    }
  })();
  const open = () => links.navigate(target);
  // A right-click (or Shift+F10, ⌘C on it focused): Open, Copy Link, Copy
  // Markdown Link — the Sidebar row menu's words (`linkMenu.ts`).
  const { openFileIn } = links;
  const menu = linkMenuHandlers(
    () =>
      devhubMenu(formatDevhubLink(linkToTarget(target)), {
        open,
        copyLink: links.copyLink,
        ...(target.kind !== "file"
          ? {}
          : {
              file: target.path,
              ...(openFileIn === undefined || !target.workspace.local
                ? {}
                : {
                    openIn: (file: string, where: BrowserOpener) =>
                      openFileIn(file, where, target.workspace.id),
                  }),
            }),
      }),
    links.showContextMenu,
    links.reportFailure,
  );
  return (
    <button
      type="button"
      // A link to a place in DevHub, so it has a link's hand (tokens.css).
      role="link"
      className="devhub-link"
      data-kind={target.kind}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void open().catch(links.reportFailure);
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      <Glyph kind={target.kind} />
      <span className="devhub-link-kind">{KIND_LABEL[target.kind]}</span>
      {label}
    </button>
  );
}

/** A session link: the agent that runs it, once main has said which. */
function SessionChip({
  session,
  links,
  children,
  href,
}: {
  readonly session: string;
  readonly links: DevhubLinks;
  readonly children?: ReactNode;
  readonly href: string;
}) {
  const [agentId, setAgentId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    links.sessionAgent(session).then(
      (found) => {
        if (live) setAgentId(found);
      },
      () => {
        if (live) setAgentId(null);
      },
    );
    return () => {
      live = false;
    };
  }, [links, session]);
  if (agentId === null) return <Missing href={href}>{children}</Missing>;
  if (agentId === undefined)
    return <Chip target={{ kind: "session", session }} links={links} />;
  const resolved = resolveDevhubLink(
    { kind: "agent", agent: agentId },
    links.places,
  );
  if (!resolved.found) return <Missing href={href}>{children}</Missing>;
  return <Chip target={resolved.target} links={links} />;
}

/** When it closed, as a chip says it: the day (`YYYY-MM-DD`, local). */
function closedDay(at: number): string {
  const day = new Date(at);
  return `${String(day.getFullYear())}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

/**
 * A link to a task or escalation not open: what it was, once main has said
 * (the archive) — its number, title, and how and when it closed —, else
 * Not found. Nothing to go to: it is read only.
 */
function ClosedChip({
  kind,
  id,
  links,
  children,
  href,
}: {
  readonly kind: "task" | "escalation";
  readonly id: number;
  readonly links: DevhubLinks;
  readonly children?: ReactNode;
  readonly href: string;
}) {
  const [closed, setClosed] = useState<ClosedLinkWire | null | undefined>(
    undefined,
  );
  useEffect(() => {
    let live = true;
    links.closed(kind, id).then(
      (found) => {
        if (live) setClosed(found);
      },
      () => {
        if (live) setClosed(null);
      },
    );
    return () => {
      live = false;
    };
  }, [links, kind, id]);
  if (closed === undefined || closed === null)
    return <Missing href={href}>{children}</Missing>;
  const ref = `${kind === "task" ? "%" : "!"}${String(closed.id)}`;
  const when = `${closed.how} ${closedDay(closed.at)}`;
  return (
    <span
      className="devhub-link is-closed"
      data-kind={kind}
      data-href={href}
      title={`${ref} は閉じています (${closed.how}, ${new Date(closed.at).toLocaleString()})${closed.taskId === undefined ? "" : `: %${String(closed.taskId)} のもの`}`}
    >
      <Glyph kind={kind} />
      <span className="devhub-link-kind">{KIND_LABEL[kind]}</span>
      <span className="devhub-link-sub">{ref}</span>
      <span className="devhub-link-name">{closed.title}</span>
      <span className="devhub-link-closed">閉じた · {when}</span>
    </span>
  );
}

/** A `devhub:` link in Markdown: a chip, or its text marked Not found. */
export function DevhubLink({
  href,
  children,
}: {
  readonly href: string;
  readonly children?: ReactNode;
}) {
  const links = useDevhubLinks();
  const parsed = parseDevhubLink(href);
  if (links === undefined || !parsed.ok)
    return <Missing href={href}>{children}</Missing>;
  if (parsed.link.kind === "session")
    return (
      <SessionChip session={parsed.link.session} links={links} href={href}>
        {children}
      </SessionChip>
    );
  const resolved = resolveDevhubLink(parsed.link, links.places);
  if (resolved.found) return <Chip target={resolved.target} links={links} />;
  const link = parsed.link;
  if (link.kind === "task" || link.kind === "escalation")
    return (
      <ClosedChip kind={link.kind} id={link.id} links={links} href={href}>
        {children}
      </ClosedChip>
    );
  return <Missing href={href}>{children}</Missing>;
}
