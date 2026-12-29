/**
 * A `devhub:` link, drawn: a compact chip that names the place it leads to,
 * live, and goes there inside DevHub.
 *
 * The syntax and the resolving are `model/devhubLink.ts`'s. What the page
 * supplies is `DevhubLinkActs` — the places open now (from its snapshot and the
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
 * archive), quiet and going nowhere: there is
 * nothing open to go to. A link that does not parse, or names nothing at
 * all — or a page with no provider — is the author's text, as text, with a
 * quiet Not found.
 */

import { escalationRef } from "../../model/raised";
import { whileAsked } from "../useReading";
import type { WorkspaceId, SessionId } from "../../model/ids.js";
import { taskMark } from "../../model/orchestrationIds";
import { shortId } from "../../model/idNames.js";
import { closedRef, type BoardRef, type ClosedKind } from "../../model/archive";
import { expandDateTemplate } from "../../model/dateTemplate";
import { recordedTime } from "../../model/clockTime";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { baseName } from "../../model/pathNames";
import {
  formatDevhubLink,
  linkToTarget,
  parseDevhubLink,
  positionSuffix,
  resolveDevhubLink,
  type LinkPlaces,
  type ResolvedLink,
  linkTargetName,
  isArchived,
} from "../../model/devhubLink";
import { onThisMac } from "../../model/location";
import type { ClosedLink } from "../../model/archive";
import { PLACE_KIND_LABEL, PlaceChip } from "../components/PlaceChip";
import { createPublishedContext } from "../model/publishedValue";
import { devhubMenu, linkMenuHandlers, type ShowMenu } from "./linkMenu";
import type { BrowserOpener } from "../../model/fileOpeners";
import { ORCHESTRATOR_NAME } from "../../model/windowTitles.js";
import type { LinkNavigationPorts } from "../../ipc/devhubLinkNavigation.js";

export interface DevhubLinkActs {
  readonly places: LinkPlaces;
  /** Go there, as an explicit move. Rejects with what went wrong. */
  readonly navigate: (target: ResolvedLink) => Promise<void>;
  /** The open agent running `session`, or `null` (asked of main). */
  readonly sessionAgent: LinkNavigationPorts["sessionAgent"];
  /** Task or escalation `id` closed, as main keeps it, or `null` (`ClosedLink`). */
  readonly closed: (kind: ClosedKind, id: number) => Promise<ClosedLink | null>;
  readonly reportFailure: (error: unknown) => void;
  /** Copy Link / Copy Markdown Link, through main, with its notice. */
  readonly copyLink: (link: string, markdown: boolean) => Promise<void>;
  /** A native menu at `at`, resolved to the id chosen (`linkMenu.ts`). */
  readonly showContextMenu: ShowMenu;
  /**
   * A `devhub:file` link's HTML file in a browser (`model/fileOpeners.ts`),
   * in the browser of `workspaceId`, the Workspace that holds it. Absent
   * where there is no browser to ask; offered only for a Workspace on this
   * Mac (`onThisMac`).
   */
  readonly openFileIn?: (
    path: string,
    where: BrowserOpener,
    workspaceId: WorkspaceId,
  ) => Promise<void>;
}

/**
 * A published value (`publishedValue.tsx`): it changes with every app
 * snapshot, and a transcript holds many links.
 */
const Links = createPublishedContext<DevhubLinkActs>();

export const DevhubLinksProvider = Links.Provider;

export const useDevhubLinks: () => DevhubLinkActs | undefined = Links.useValue;

/** The text an unusable link is left as, with the quiet mark. */
function Missing({
  children,
  href,
}: {
  readonly children?: ReactNode;
  readonly href: string;
}) {
  return (
    <span className="mac-place-missing" data-href={href}>
      <span className="mac-place-missing-text">{children ?? href}</span>
      <span className="mac-place-missing-mark">見つかりません</span>
    </span>
  );
}

/**
 * How a link to `target` is followed: its press goes there; its right-click
 * (or Shift+F10, ⌘C on it focused) offers Open, Copy Link and Copy Markdown
 * Link — the Sidebar row menu's words (`linkMenu.ts`).
 */
export function linkHandlers(target: ResolvedLink, links: DevhubLinkActs) {
  const open = () => links.navigate(target);
  const { openFileIn } = links;
  const { onContextMenu, onKeyDown } = linkMenuHandlers(
    () =>
      devhubMenu(formatDevhubLink(linkToTarget(target)), {
        open,
        copyLink: links.copyLink,
        ...(target.kind !== "file"
          ? {}
          : {
              file: target.path,
              ...(openFileIn === undefined || !onThisMac(target.workspace)
                ? {}
                : {
                    openIn: (file: string, where: BrowserOpener) =>
                      openFileIn(file, where, target.workspace.id),
                  }),
            }),
      }),
    links,
  );
  return {
    onPress: (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      void open().catch(links.reportFailure);
    },
    onContextMenu,
    onKeyDown,
  };
}

function Chip({
  target,
  links,
}: {
  readonly target: ResolvedLink;
  readonly links: DevhubLinkActs;
}) {
  const label = (() => {
    switch (target.kind) {
      case "agent":
        return <span className="mac-place-chip-name">{target.agent.name}</span>;
      case "workspace":
        return (
          <span className="mac-place-chip-name">{target.workspace.label}</span>
        );
      case "file":
        return (
          <span className="mac-place-chip-name">
            {baseName(target.path)}
            {positionSuffix(target.line, target.column)}
          </span>
        );
      case "task":
        return (
          <>
            <span className="mac-place-chip-sub">
              %{String(target.task.id)}
            </span>
            <span className="mac-place-chip-name">{target.task.title}</span>
          </>
        );
      case "escalation":
        return (
          <>
            <span className="mac-place-chip-sub">
              {escalationRef(target.escalation.id)}
            </span>
            <span className="mac-place-chip-name">
              {target.escalation.title}
            </span>
          </>
        );
      case "orchestrator":
        return <span className="mac-place-chip-name">{ORCHESTRATOR_NAME}</span>;
      case "session":
        return (
          <span className="mac-place-chip-name">{shortId(target.session)}</span>
        );
    }
  })();
  return (
    <PlaceChip
      kind={target.kind}
      status={target.kind === "agent" ? target.agent.drawn.status : undefined}
      label={`${PLACE_KIND_LABEL[target.kind]} ${linkTargetName(target)}`}
      {...linkHandlers(target, links)}
    >
      {label}
    </PlaceChip>
  );
}

/** A session link: the agent that runs it, once main has said which. */
function SessionChip({
  session,
  links,
  children,
  href,
}: {
  readonly session: SessionId;
  readonly links: DevhubLinkActs;
  readonly children?: ReactNode;
  readonly href: string;
}) {
  const [agentId, setAgentId] = useState<string | null | undefined>(undefined);
  useEffect(
    () =>
      whileAsked(links.sessionAgent(session), setAgentId, {
        draw: () => {
          setAgentId(null);
        },
      }),
    [links, session],
  );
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

/**
 * A link to a task or escalation not open: what it was, once main has said
 * (the archive) — its number, title, and how and when it closed —, else
 * Not found. Nothing to go to: it is read only.
 */
function ClosedChip({
  to: { kind, id },
  links,
  children,
  href,
}: {
  readonly to: BoardRef;
  readonly links: DevhubLinkActs;
  readonly children?: ReactNode;
  readonly href: string;
}) {
  const [closed, setClosed] = useState<ClosedLink | null | undefined>(
    undefined,
  );
  useEffect(
    () =>
      whileAsked(links.closed(kind, id), setClosed, {
        draw: () => {
          setClosed(null);
        },
      }),
    [links, kind, id],
  );
  if (closed === undefined || closed === null)
    return <Missing href={href}>{children}</Missing>;
  const ref = closedRef(closed);
  const when = `${closed.how} ${expandDateTemplate("YYYY-MM-DD", new Date(closed.at))}`;
  return (
    <PlaceChip
      kind={kind}
      closed
      href={href}
      title={`${ref} は閉じています（${closed.how}, ${recordedTime(closed.at)}）${closed.kind === "escalation" ? `: ${taskMark(closed.taskId)} のもの` : ""}`}
    >
      <span className="mac-place-chip-sub">{ref}</span>
      <span className="mac-place-chip-name">{closed.title}</span>
      <span className="mac-place-chip-sub">閉じた · {when}</span>
    </PlaceChip>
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
  if (isArchived(link))
    return (
      <ClosedChip to={link} links={links} href={href}>
        {children}
      </ClosedChip>
    );
  return <Missing href={href}>{children}</Missing>;
}
