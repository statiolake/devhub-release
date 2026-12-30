import { gateUrls } from "../../model/gateTerms";
import { nodeKey, type NodeKey, type NodeRef } from "../../model/plan";
import { gitHubItemUrl, isItemRead } from "../../model/github";
import type { GraphNode } from "./planGraph";
import { Titled } from "./orchestratorTitles";
import { checkWords, nodeFlags, nodeStateWords, byWords } from "./NodeState";
import { Fragment } from "react";
import type { GateWire, MarkedNode } from "../../ipc/orchestratorBoard";
import { LinkChip, LinkedWords, useItemMenus } from "./OrchestratorLinks";
import { ItemRowsView } from "./ItemRow";
import { gateWords } from "../../model/orchestrationNumbers";

interface NodeLinksProps {
  readonly beside: readonly MarkedNode[];
  readonly nodes: ReadonlyMap<NodeKey, GraphNode>;
  readonly now: number;
  readonly onMove: (ref: NodeRef) => void;
}

function NodeLinks({ beside, nodes, onMove, now }: NodeLinksProps) {
  return (
    <ul className="orchestrator-popover-nodes">
      {beside.map(({ ref, mark }) => {
        const key = nodeKey(ref);
        const node = nodes.get(key);
        return (
          <li key={key}>
            {node === undefined ? (
              <span>
                <span className="orchestrator-card-id">{mark}</span> （完了）
              </span>
            ) : (
              <button
                type="button"
                className="mac-hit orchestrator-popover-node"
                data-move={key}
                onClick={() => {
                  onMove(ref);
                }}
              >
                <Titled title={node.title} id={node.label} />
                <span className="orchestrator-popover-sub">
                  {" "}
                  {nodeStateWords(node)}
                </span>
                {nodeFlags(node, now).map((one) => (
                  <Fragment key={one.title}>
                    {" "}
                    <span className="mac-flag" title={one.title}>
                      {one.word}
                    </span>
                  </Fragment>
                ))}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function GateNodes({
  name,
  ...links
}: NodeLinksProps & { readonly name: string }) {
  if (links.beside.length === 0) return null;
  return (
    <section aria-label={name}>
      <span className="orchestrator-popover-sub">{name}</span>
      <NodeLinks {...links} />
    </section>
  );
}

/** A gate in full (`docs/orchestrator.md`, "Popovers over the diagram"). */
export function GateDetails({
  gate,
  nodes,
  now,
  onMove,
}: {
  readonly gate: GateWire | undefined;
  readonly nodes: ReadonlyMap<NodeKey, GraphNode>;
  readonly now: number;
  readonly onMove: (ref: NodeRef) => void;
}) {
  const menuFor = useItemMenus();
  if (gate === undefined) return null;
  // One not read yet has no title or state to draw: it stays a link below.
  const rows = gate.conditions.flatMap(({ item }) =>
    isItemRead(item) ? [item] : [],
  );
  const rowUrls = new Set(rows.map(gitHubItemUrl));
  const links = gateUrls(gate).filter((link) => !rowUrls.has(link));
  // Each condition is said once, in the heading; the row says in full only
  // those the heading names by their item's title.
  const detailed = gate.conditions.filter(
    (one) => conditionHeading(one) !== one.full,
  );
  return (
    <div className="orchestrator-popover-body">
      <header className="orchestrator-task-head">
        <span className="orchestrator-node-id">{gateWords(gate.number)}</span>
        <h3 className="orchestrator-task-title">
          {gate.conditions.map((one, at) => (
            <span key={one.words}>
              {at === 0 ? "" : " / "}
              <LinkedWords text={conditionHeading(one)} />
            </span>
          ))}
        </h3>
      </header>
      {gate.note === undefined ? null : (
        <p className="orchestrator-popover-note">
          <LinkedWords text={gate.note} />
        </p>
      )}
      {detailed.length === 0 ? null : (
        <ul className="orchestrator-popover-waits" aria-label="待っているもの">
          {detailed.map((one) => (
            <li key={one.words}>
              <LinkedWords text={one.full} />
            </li>
          ))}
        </ul>
      )}
      <p className="orchestrator-popover-line">{byWords(gate.by)}</p>
      {gate.check === undefined ? null : (
        <p className="orchestrator-popover-line" data-check="">
          {checkWords(gate.check, now, "whole")}
        </p>
      )}
      <GateNodes
        name="この後"
        beside={gate.after}
        {...{ nodes, now, onMove }}
      />
      <GateNodes
        name="待機対象"
        beside={gate.before}
        {...{ nodes, now, onMove }}
      />
      <ItemRowsView
        issues={rows.filter((one) => one.kind === "issue")}
        pulls={rows.filter((one) => one.kind === "pull")}
        menuFor={menuFor}
      />
      {links.length === 0 ? null : (
        <div className="orchestrator-reading-refs">
          {links.map((link) => (
            <LinkChip key={link} link={link} label={undefined} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Its item is named by its title once that is read. */
function conditionHeading(one: GateWire["conditions"][number]): string {
  return one.item?.title === undefined
    ? one.full
    : `${one.short}「${one.item.title}」`;
}
