/**
 * A task (`%12`) or an escalation (`!12`) written in DevHub's notation, drawn
 * as a link to it: on the Orchestrator screen, the task's popover over the
 * diagram, or the escalation's task page — where `devhub:task/12` and
 * `devhub:escalation/12` go (`model/devhubLinkNavigation.ts`).
 *
 * Unlike a `devhub:` chip, the author's own text stays: `%12` reads as it
 * was written, with the title on hover. A number the page does not know —
 * no such task or escalation open, or a page with no `devhub:` links — is
 * plain text: a reference to nothing is not a link.
 *
 * A button with a link's role, so Enter and Space follow it from the
 * keyboard; right-click (Shift+F10) offers Open and Copy Link
 * (`linkMenu.ts`).
 */

import type { ReactNode } from "react";
import {
  formatDevhubLink,
  resolveDevhubLink,
  targetName,
  type DevhubLink,
} from "../../model/devhubLink";
import { useDevhubLinks } from "./DevhubLink";
import { devhubMenu, linkMenuHandlers } from "./linkMenu";

export function RefLink({
  kind,
  id,
  children,
}: {
  readonly kind: "task" | "escalation";
  readonly id: number;
  readonly children: ReactNode;
}) {
  const links = useDevhubLinks();
  if (links === undefined) return <>{children}</>;
  const link: DevhubLink = { kind, id };
  const resolved = resolveDevhubLink(link, links.places);
  if (!resolved.found) return <>{children}</>;
  const open = () => links.navigate(resolved.target);
  const menu = linkMenuHandlers(
    () =>
      devhubMenu(formatDevhubLink(link), { open, copyLink: links.copyLink }),
    links.showContextMenu,
    links.reportFailure,
  );
  return (
    <button
      type="button"
      role="link"
      className="conversation-ref-link"
      data-kind={kind}
      title={targetName(resolved.target)}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void open().catch(links.reportFailure);
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      {children}
    </button>
  );
}
