/**
 * What a gate's popover holds.
 */

import { gateUrls } from "../../model/gateTerms";
import { refWords, type NodeText, parseNodeRef } from "../../model/plan";
import { gitHubItemUrl } from "../../model/github";
import type { GraphNode } from "./planGraph";
import { Titled } from "./orchestratorTitles";
import { checkWords, nodeFlags, nodeStateWords, byWords } from "./NodeState";
import { Fragment } from "react";
import type { GateWire } from "../../ipc/orchestratorBoard";
import { LinkChip, LinkedWords, useItemMenus } from "./OrchestratorLinks";
import { ItemRowsView } from "./ItemRow";
import { gateWords } from "./planGraph";

interface NodeLinksProps {
  readonly refs: readonly NodeText[];
  readonly nodes: ReadonlyMap<NodeText, GraphNode>;
  readonly now: number;
  readonly onMove: (ref: NodeText) => void;
}

/**
 * A node named in a popover (a gate's or a task's before and after): a
 * button that moves the popover to it when it is drawn, else its name.
 */
function NodeLinks({ refs, nodes, onMove, now }: NodeLinksProps) {
  return (
    <ul className="orchestrator-popover-nodes">
      {refs.map((ref) => {
        const node = nodes.get(ref);
        return (
          <li key={ref}>
            {node === undefined ? (
              <span>
                <span className="orchestrator-card-id">
                  {refWords(parseNodeRef(ref)!)}
                </span>{" "}
                （完了）
              </span>
            ) : (
              <button
                type="button"
                className="mac-hit orchestrator-popover-node"
                data-move={ref}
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

/** What stands before a gate, or after it, under its `name`; nothing for none. */
function GateNodes({
  name,
  ...links
}: NodeLinksProps & { readonly name: string }) {
  if (links.refs.length === 0) return null;
  return (
    <section aria-label={name}>
      <span className="orchestrator-popover-sub">{name}</span>
      <NodeLinks {...links} />
    </section>
  );
}

/**
 * A gate in full: its note, every condition uncut (`full`: a node's label
 * and a line cut a long `external:`), who satisfies it, when,
 * its checks, what is before it and what it holds — each a way there.
 */
export function GateDetails({
  gate,
  nodes,
  now,
  onMove,
}: {
  readonly gate: GateWire | undefined;
  readonly nodes: ReadonlyMap<NodeText, GraphNode>;
  readonly now: number;
  readonly onMove: (ref: NodeText) => void;
}) {
  const menuFor = useItemMenus();
  if (gate === undefined) return null;
  // One not read yet has no title or state to draw: it stays a link below.
  const rows = gate.conditions.flatMap(({ item }) =>
    item?.state === undefined ? [] : [item],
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
        <span className="orchestrator-node-id">{gateWords(gate.id)}</span>
        <h3 className="orchestrator-task-title">
          {/* Its URLs linked here, where the condition is said. */}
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
      {/* Who satisfies it, and for one DevHub cannot check itself, when it
          was last checked and when it will be next: said as words. */}
      <p className="orchestrator-popover-line">{byWords(gate.by)}</p>
      {gate.check === undefined ? null : (
        <p className="orchestrator-popover-line" data-check="">
          {checkWords(gate.check, now, "whole")}
        </p>
      )}
      <GateNodes name="この後" refs={gate.after} {...{ nodes, now, onMove }} />
      <GateNodes
        name="待機対象"
        refs={gate.before}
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

/** A condition as a gate's heading names it: its item by title when read. */
function conditionHeading(one: GateWire["conditions"][number]): string {
  return one.item?.title === undefined
    ? one.full
    : `${one.short}「${one.item.title}」`;
}
