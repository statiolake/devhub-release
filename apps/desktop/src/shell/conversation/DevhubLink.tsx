/**
 * A `devhub:` link, drawn: a compact chip that names the place it leads to,
 * live, and goes there inside DevHub (docs/orchestrator.md,
 * "Links: `devhub:`").
 *
 * The syntax and the resolving are `model/devhubLink.ts`'s.
 *
 * It is a button, never an `<a href>`: there is nothing a browser could do with
 * it.
 */

import { escalationRef } from "../../model/raised";
import { whileAsked } from "../useReading";
import type { AgentId, WorkspaceId, SessionId } from "../../model/ids.js";
import { taskMark } from "../../model/orchestrationNumbers";
import { type BoardRef, type ClosedLink, closedRef } from "../../model/archive";
import { expandDateTemplate } from "../../model/dateTemplate";
import { recordedTime } from "../../model/clockTime";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import {
  formatDevhubLink,
  linkToTarget,
  parseDevhubLink,
  resolveDevhubLink,
  type LinkPlaces,
  type ResolvedLink,
  linkTargetName,
  isArchived,
} from "../../model/devhubLink";
import { onThisMac } from "../../model/location";
import { PLACE_KIND_LABEL, PlaceChip } from "../components/PlaceChip";
import { createPublishedContext } from "../model/publishedValue";
import { devhubMenu, linkMenuHandlers, type ShowMenu } from "./linkMenu";
import type { BrowserOpener } from "../../model/fileOpeners";
import type { LinkNavigationPorts } from "../../ipc/devhubLinkNavigation.js";

export interface DevhubLinkActs {
  readonly places: LinkPlaces;
  /** Go there, as an explicit move. Rejects with what went wrong. */
  readonly navigate: (target: ResolvedLink) => Promise<void>;
  readonly sessionAgent: LinkNavigationPorts["sessionAgent"];
  /** The open agent that `name`, one it had before a resume or a reopen, names still, or `null` (asked of main). */
  readonly agentNow: (name: string) => Promise<AgentId | null>;
  /** A task or an escalation closed, as main keeps it, or `null` (`ClosedLink`). */
  readonly closed: (ref: BoardRef) => Promise<ClosedLink | null>;
  readonly reportFailure: (error: unknown) => void;
  /** Copy Link / Copy Markdown Link, through main, with its notice. */
  readonly copyLink: (link: string, markdown: boolean) => Promise<void>;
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
 * How a link to `target` is followed: its press goes there; its right-click (or
 * Shift+F10, ⌘C on it focused) offers `devhubMenu`'s items.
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
      case "task":
        return (
          <>
            <span className="mac-place-chip-sub">
              {taskMark(target.task.number)}
            </span>
            <span className="mac-place-chip-name">{target.task.title}</span>
          </>
        );
      case "escalation":
        return (
          <>
            <span className="mac-place-chip-sub">
              {escalationRef(target.escalation.number)}
            </span>
            <span className="mac-place-chip-name">
              {target.escalation.title}
            </span>
          </>
        );
      default:
        return (
          <span className="mac-place-chip-name">{linkTargetName(target)}</span>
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
  sessionId: session,
  links,
  children,
  href,
}: {
  readonly sessionId: SessionId;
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
  if (resolved.kind === "refused")
    return <Missing href={href}>{children}</Missing>;
  return <Chip target={resolved.value} links={links} />;
}

/** A link to an agent by an id no open one has: the agent it is now, once main has said which, else Not found. */
function MovedAgentChip({
  name,
  links,
  children,
  href,
}: {
  readonly name: string;
  readonly links: DevhubLinkActs;
  readonly children?: ReactNode;
  readonly href: string;
}) {
  const [now, setNow] = useState<AgentId | null>(null);
  useEffect(
    () =>
      whileAsked(links.agentNow(name), setNow, {
        draw: () => {
          setNow(null);
        },
      }),
    [links, name],
  );
  const resolved =
    now === null
      ? undefined
      : resolveDevhubLink({ kind: "agent", agent: now }, links.places);
  return resolved?.kind === "ok" ? (
    <Chip target={resolved.value} links={links} />
  ) : (
    <Missing href={href}>{children}</Missing>
  );
}

/**
 * A link to a task or escalation not open: what it was, once main has said
 * (the archive) — its number, title, and how and when it closed —, else
 * Not found. Nothing to go to: it is read only.
 */
function ClosedChip({
  to,
  links,
  children,
  href,
}: {
  readonly to: BoardRef;
  readonly links: DevhubLinkActs;
  readonly children?: ReactNode;
  readonly href: string;
}) {
  const { kind, number } = to;
  const [closed, setClosed] = useState<ClosedLink | null | undefined>(
    undefined,
  );
  useEffect(
    () =>
      whileAsked(links.closed({ kind, number } as BoardRef), setClosed, {
        draw: () => {
          setClosed(null);
        },
      }),
    [links, kind, number],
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
      title={`${ref} は閉じています（${closed.how}, ${recordedTime(closed.at)}）${closed.kind === "escalation" ? `: ${taskMark(closed.taskNumber)} のもの` : ""}`}
    >
      <span className="mac-place-chip-sub">{ref}</span>
      <span className="mac-place-chip-name">{closed.title}</span>
      <span className="mac-place-chip-sub">閉じた · {when}</span>
    </PlaceChip>
  );
}

export function DevhubLink({
  href,
  children,
}: {
  readonly href: string;
  readonly children?: ReactNode;
}) {
  const links = useDevhubLinks();
  const parsed = parseDevhubLink(href);
  if (links === undefined || parsed.kind === "refused")
    return <Missing href={href}>{children}</Missing>;
  if (parsed.value.kind === "session")
    return (
      <SessionChip sessionId={parsed.value.session} links={links} href={href}>
        {children}
      </SessionChip>
    );
  const resolved = resolveDevhubLink(parsed.value, links.places);
  if (resolved.kind === "ok")
    return <Chip target={resolved.value} links={links} />;
  const link = parsed.value;
  if (isArchived(link))
    return (
      <ClosedChip to={link} links={links} href={href}>
        {children}
      </ClosedChip>
    );
  if (link.kind === "agent")
    return (
      <MovedAgentChip name={link.agent} links={links} href={href}>
        {children}
      </MovedAgentChip>
    );
  return <Missing href={href}>{children}</Missing>;
}
