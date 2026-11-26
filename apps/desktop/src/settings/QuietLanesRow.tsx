/**
 * The orchestrator's quiet lanes, picked by name: each registered Project
 * with its lanes (the Status field's options, as the GitHub poll last read
 * them), a box per lane. A ticked lane is stored by the Project, the lane's
 * name and its option's id — so a lane renamed on GitHub still matches — and
 * one written by name in settings.toml (no id) is shown ticked too. With no
 * Project readable, the row says why instead of showing an empty picker.
 *
 * The same picker serves `blocked_lanes` (`label`, `help`); with `single`,
 * a board keeps one lane: ticking one unticks the others of that Project.
 */

import { useEffect, useState } from "react";
import type { QuietLaneOptionsWire } from "../ipc/settings";
import { Row } from "./controls";

export interface QuietLane {
  readonly project: string;
  readonly status: string;
  readonly option?: string;
}

const HELP =
  "The lanes of your Projects where you park cards. A card in one is parked: a task whose open cards are only parked (or not yours) waits by itself, with no not_blocked nudge and no run-queue place; other notices (failing checks, all closed) still come. It is driven again as soon as one of its cards is workable.";

export const BLOCKING_LANES_HELP =
  "The lanes of your Projects where a card is blocked. A task whose cards are all in one (or closed) is blocked: it waits on its gates, and a gate may be added only then (or for a task with no card). Blocked with no gate, it is said to the orchestrator; no longer blocked, its gates are taken off. Matched by the lane's id, so a rename on GitHub still matches.";

export function QuietLanesRow({
  lanes,
  options,
  onChange,
  label = "Quiet lanes",
  help = HELP,
  single = false,
}: {
  readonly lanes: readonly QuietLane[];
  /** The row's label (and its group's name); default the quiet lanes'. */
  readonly label?: string;
  readonly help?: string;
  /** One lane per Project: ticking one replaces that Project's other. */
  readonly single?: boolean;
  /** Asked once; absent in a harness with no main to ask. */
  readonly options?: () => Promise<QuietLaneOptionsWire>;
  readonly onChange: (next: readonly QuietLane[]) => void;
}) {
  const [read, setRead] = useState<QuietLaneOptionsWire>();
  useEffect(() => {
    if (options === undefined) return undefined;
    let live = true;
    void options().then(
      (next) => {
        if (live) setRead(next);
      },
      (error: unknown) => {
        if (live)
          setRead({
            kind: "unavailable",
            reason: error instanceof Error ? error.message : String(error),
          });
      },
    );
    return () => {
      live = false;
    };
  }, [options]);
  const same = (lane: QuietLane, project: string, id: string, name: string) =>
    lane.project.toLowerCase() === project.toLowerCase() &&
    (lane.option === undefined ? lane.status === name : lane.option === id);
  // Lanes kept that the picker does not offer (written by hand, or of a
  // Project not read): listed, so they can be seen and taken off.
  const offered = (lane: QuietLane) =>
    read?.kind === "read" &&
    read.projects.some((one) =>
      (one.lanes ?? []).some((option) =>
        same(lane, one.project, option.id, option.name),
      ),
    );
  const others = lanes.filter((lane) => !offered(lane));
  return (
    <Row label={label} help={help}>
      <div className="sf-quiet-lanes" role="group" aria-label={label}>
        {read === undefined ? (
          <span className="mac-caption">Reading the Projects' lanes…</span>
        ) : read.kind === "unavailable" ? (
          <span className="mac-caption" role="note">
            {read.reason}
          </span>
        ) : (
          read.projects.map((project) => (
            <fieldset key={project.project} className="sf-quiet-project">
              <legend>
                {project.title ?? project.project}
                {project.title === undefined ? null : (
                  <span className="mac-caption"> {project.project}</span>
                )}
              </legend>
              {project.lanes === undefined ? (
                <span className="mac-caption">
                  No Status field read on this Project.
                </span>
              ) : (
                project.lanes.map((option) => {
                  const on = lanes.some((lane) =>
                    same(lane, project.project, option.id, option.name),
                  );
                  return (
                    <label key={option.id} className="sf-quiet-lane">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(event) => {
                          const rest = lanes.filter(
                            (lane) =>
                              !(single && event.target.checked
                                ? lane.project.toLowerCase() ===
                                  project.project.toLowerCase()
                                : same(
                                    lane,
                                    project.project,
                                    option.id,
                                    option.name,
                                  )),
                          );
                          onChange(
                            event.target.checked
                              ? [
                                  ...rest,
                                  {
                                    project: project.project,
                                    status: option.name,
                                    option: option.id,
                                  },
                                ]
                              : rest,
                          );
                        }}
                      />
                      {option.name}
                    </label>
                  );
                })
              )}
            </fieldset>
          ))
        )}
        {others.map((lane) => (
          <label
            key={`${lane.project}:${lane.status}`}
            className="sf-quiet-lane"
          >
            <input
              type="checkbox"
              checked
              onChange={() => {
                onChange(lanes.filter((one) => one !== lane));
              }}
            />
            {lane.status}
            <span className="mac-caption"> {lane.project} (not read)</span>
          </label>
        ))}
      </div>
    </Row>
  );
}
