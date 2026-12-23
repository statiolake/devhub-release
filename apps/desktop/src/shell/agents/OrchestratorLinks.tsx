/**
 * The links the board draws: a chip for a URL or a `devhub:` link, words
 * with every URL in them a chip, and what a press and a right-click on an
 * Issue or a pull request do.
 */

import { parseGitHubItemUrl } from "../../model/github";
import type { LinkTarget } from "../../ipc/links";
import { findUrls } from "../../model/urlText";
import type { ReactNode } from "react";
import { linksBesides } from "./taskItems";
import type { ItemRowMenu } from "./ItemRow";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import { linkMenuHandlers, urlMenu } from "../conversation/linkMenu";
import { useBoardTitles } from "./orchestratorTitles";
import { isDevhubLink } from "../../model/devhubLink";
import { DevhubLink } from "../conversation/DevhubLink";

/**
 * Words with every URL in them a link chip (`findUrls`, the conversation's
 * own detector): a gate's note, a met gate's record — 「Waiting forの対象とか
 * url にできるのはして」 — and a task's title where it is words, not inside
 * a button (its node, a popover's row: the press is the button's).
 */
export function LinkedWords({
  text,
  target,
}: {
  readonly text: string;
  /** Where they open: the task's Workspace (`taskLinkTarget`). */
  readonly target?: LinkTarget | undefined;
}) {
  const spans = findUrls(text);
  if (spans.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start > at) parts.push(text.slice(at, span.start));
    parts.push(
      <LinkChip
        key={`${String(span.start)}`}
        link={span.href}
        label={span.text}
        target={target}
      />,
    );
    at = span.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

/** A gate's targets that open, as chips (`PlanNodeWire.urls`). */
export function TargetChips({
  urls,
  target,
  except,
}: {
  readonly urls: readonly string[] | undefined;
  /** The task's Workspace, where they open (`taskLinkTarget`). */
  readonly target: LinkTarget | undefined;
  /** Items shown already, as rows of the task's (`taskItems`). */
  readonly except?: ReadonlySet<string>;
}) {
  const shown =
    urls === undefined ? [] : linksBesides(urls, except ?? new Set<string>());
  if (shown.length === 0) return null;
  return (
    <>
      {" "}
      {shown.map((url) => (
        <LinkChip key={url} link={url} label={undefined} target={target} />
      ))}
    </>
  );
}

/** A row's click, Enter and right-click menu: the item in DevHub's browser. */
export function useItemMenus(
  target?: LinkTarget,
): (url: string) => ItemRowMenu {
  const reportFailure = useAgentsPart("reportFailure");
  const bridge = shellBridge();
  return (url) => ({
    open: () => {
      void bridge.openLink(url, target).catch(reportFailure);
    },
    ...linkMenuHandlers(
      () =>
        urlMenu(url, {
          openLink: (link, where) => bridge.openLink(link, target, where),
          copyText: (text) => bridge.copyText(text),
        }),
      (request) => bridge.showContextMenu(request),
      reportFailure,
    ),
  });
}

/** A link of a task or a question: a `devhub:` chip, or a URL with its label. */
export function LinkChip({
  link,
  label: given,
  target,
}: {
  readonly link: string;
  readonly label: string | undefined;
  /** Its task's Workspace, whose browser it opens in (`taskLinkTarget`). */
  readonly target?: LinkTarget | undefined;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const read = useBoardTitles().item(link)?.title;
  if (isDevhubLink(link)) return <DevhubLink href={link} />;
  const label = given ?? read;
  const bridge = shellBridge();
  // The conversation's link menu: the two browsers, Copy Link (`linkMenu.ts`).
  const menu = linkMenuHandlers(
    () =>
      urlMenu(link, {
        openLink: (url, where) => bridge.openLink(url, target, where),
        copyText: (text) => bridge.copyText(text),
      }),
    (request) => bridge.showContextMenu(request),
    reportFailure,
  );
  return (
    <a
      href={link}
      className="orchestrator-link"
      // One name on the link: its label, else its reference; the other,
      // with the URL, on hover.
      title={label === undefined ? link : `${linkLabel(link)} — ${link}`}
      onClick={(event) => {
        event.preventDefault();
        void bridge.openLink(link, target).catch(reportFailure);
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      {label ?? linkLabel(link)}
    </a>
  );
}

function linkLabel(link: string): string {
  const item = parseGitHubItemUrl(link);
  if (item !== undefined)
    return `${item.kind === "pull" ? "PR" : "Issue"} ${item.repository}#${String(item.number)}`;
  try {
    return new URL(link).hostname;
  } catch {
    return link;
  }
}
