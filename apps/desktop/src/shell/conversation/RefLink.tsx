/**
 * A task (`%12`) or an escalation (`!12`) written in DevHub's notation, drawn
 * as a link to it: on the Orchestrator screen, the task's popover over the
 * diagram, or the escalation's task page — where `devhub:task/12` and
 * `devhub:escalation/12` go (`ipc/devhubLinkNavigation.ts`).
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

import type { ClosedKind } from "../../model/archive";
import type { ReactNode } from "react";
import {
  resolveDevhubLink,
  linkTargetName,
  type DevhubLink,
} from "../../model/devhubLink";
import { linkHandlers, useDevhubLinks } from "./DevhubLink";

export function RefLink({
  to,
  children,
}: {
  readonly to: Extract<DevhubLink, { kind: ClosedKind }>;
  readonly children: ReactNode;
}) {
  const links = useDevhubLinks();
  if (links === undefined) return <>{children}</>;
  const resolved = resolveDevhubLink(to, links.places);
  if (!resolved.found) return <>{children}</>;
  const { onPress, ...menu } = linkHandlers(resolved.target, links);
  return (
    <button
      type="button"
      role="link"
      className="conversation-ref-link"
      data-kind={to.kind}
      title={linkTargetName(resolved.target)}
      onClick={onPress}
      {...menu}
    >
      {children}
    </button>
  );
}
