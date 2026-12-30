/**
 * A task (`%12`) or an escalation (`!12`) written in DevHub's notation, drawn
 * as a link to where `devhub:task/12` and `devhub:escalation/12` go
 * (docs/orchestrator.md, "Links"). Unlike a `devhub:` chip, the author's own
 * text stays, with the title on hover.
 *
 * A button with a link's role, so Enter and Space follow it from the keyboard.
 */

import type { BoardRef } from "../../model/archive";
import type { ReactNode } from "react";
import { resolveDevhubLink, linkTargetName } from "../../model/devhubLink";
import { linkHandlers, useDevhubLinks } from "./DevhubLink";

export function RefLink({
  to,
  children,
}: {
  readonly to: BoardRef;
  readonly children: ReactNode;
}) {
  const links = useDevhubLinks();
  if (links === undefined) return <>{children}</>;
  const resolved = resolveDevhubLink(to, links.places);
  if (resolved.kind === "refused") return <>{children}</>;
  const { onPress, ...menu } = linkHandlers(resolved.value, links);
  return (
    <button
      type="button"
      role="link"
      className="conversation-ref-link"
      data-kind={to.kind}
      title={linkTargetName(resolved.value)}
      onClick={onPress}
      {...menu}
    >
      {children}
    </button>
  );
}
