/**
 * The orchestrator's quiet lanes, picked by name: each registered Project
 * with its lanes (the Status field's options, as the GitHub poll last read
 * them), a box per lane. A ticked lane is stored by the Project, the lane's
 * name and its option's id — so a lane renamed on GitHub still matches — and
 * one written by name in settings.toml (no id) is shown ticked too. With no
 * Project readable, the row says why instead of showing an empty picker.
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
  "The lanes of your Projects where you park cards. A task whose cards are all in one is parked behind a lane gate (lane-left:) — waiting, with no nudge and no run-queue place — and the gate is met as soon as a card moves out. Your own call, made on the board: a task can be parked only while its cards are in one of these.";

export function QuietLanesRow({
  lanes,
  options,
  onChange,
}: {
  readonly lanes: readonly QuietLane[];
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
    <Row label="Quiet lanes" help={HELP}>
      <div className="sf-quiet-lanes" role="group" aria-label="Quiet lanes">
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
                              !same(
                                lane,
                                project.project,
                                option.id,
                                option.name,
                              ),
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
