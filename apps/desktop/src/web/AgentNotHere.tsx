import { useEffect, useState } from "react";
import type { AgentId } from "../model/ids";
import { Waiting } from "../shell/components/shell/SurfaceState";
import { useDevhubLinks } from "../shell/conversation/DevhubLink";
import { whileAsked } from "../shell/useReading";
import type { Router } from "./router";

/**
 * The page of an id no open Agent has (`docs/web-ui.md`): it goes on in this
 * entry's place, so Back leads to where the person came from. Asked again as
 * the places move, for a resume on its way.
 */
export function AgentNotHere({
  agentId,
  router,
}: {
  readonly agentId: AgentId;
  readonly router: Router;
}) {
  const links = useDevhubLinks();
  const [gone, setGone] = useState(false);
  useEffect(
    () =>
      links === undefined
        ? undefined
        : whileAsked(
            links.agentNow(agentId),
            (now) => {
              if (now === null) setGone(true);
              else
                router.navigate(
                  { kind: "agent", agentId: now },
                  { replace: true },
                );
            },
            {
              draw: () => {
                setGone(true);
              },
            },
          ),
    [links, agentId, router],
  );
  return gone ? (
    <p className="web-empty" role="status">
      DevHub には現在エージェント {agentId} がいません。
    </p>
  ) : (
    <Waiting label="エージェントを探しています…" />
  );
}
