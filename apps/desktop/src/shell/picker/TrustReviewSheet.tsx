/**
 * Everything waiting for the person's trust, on one sheet.
 *
 * Main gathers what every starting Agent needs (`main/shell/trustBroker.ts`):
 * the repositories and folders they start in, and each MCP server their
 * CLIs would connect. Each is a checkbox, with what it is, on which
 * machine, at exactly which path (a server: what it runs, pinned to what),
 * and which Agent is waiting for it. A repository or folder row has a
 * popup to trust everything under one of the folders above it instead; a
 * row that such a choice covers says so, by which row, and is checked by
 * it. What arrives while the sheet stands joins it: the sheet stays mounted
 * and what was checked stays checked.
 *
 * **Nothing starts checked.** A person who presses Return without reading
 * has trusted nothing (the native dialog this replaces had its refusal as
 * the default button), and a row that joins under a hand already on Return
 * cannot be trusted by that keypress. "Trust selected" is disabled until
 * something is checked.
 *
 * Keys: the rows are one tab stop (a roving tabindex), Up and Down move
 * between them, Space toggles the row, Return answers "Trust selected",
 * Escape (or a click outside the sheet) cancels, and Tab reaches the
 * active row's scope popup and then the two buttons. Everything the pointer does, the keyboard does.
 */

import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type {
  TrustAnswerWire,
  TrustItemWire,
  TrustReviewEntryWire,
  TrustReviewWire,
} from "../../ipc/trust";
import {
  FOLDER_REASON,
  identityFacts,
  machineLabel,
  unitKind,
} from "./trustWords";
import { useInitialFocus } from "./initialFocus";

export interface TrustReviewSheetProps {
  readonly review: TrustReviewWire;
  /** The rows checked, with the scope of each: "Trust selected". */
  readonly onTrust: (checked: readonly TrustAnswerWire[]) => void;
  readonly onCancel: () => void;
}

/** `path` is `parent` or beneath it, by whole path segments. */
function isUnder(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}/`);
}

function itemLines(item: TrustItemWire): {
  readonly kind: string;
  readonly path: string;
  readonly machine: string;
  readonly facts: readonly ReactNode[];
} {
  if (item.kind === "unit") {
    const unit = item.unit;
    if (unit.kind === "repository") {
      return {
        kind: "Repository",
        path: unit.worktree,
        machine: unit.machine,
        facts: [
          "Covers every worktree of it and every committed folder in it, and its hooks.",
          `Git directory: ${unit.commonDir}`,
          ...(item.folder === unit.worktree
            ? []
            : [`Starting in ${item.folder}`]),
        ],
      };
    }
    return {
      kind: unitKind(unit),
      path: unit.path,
      machine: unit.machine,
      facts: [
        unit.kind === "folder" ? FOLDER_REASON[unit.reason] : "",
        ...(item.realFolder === item.folder
          ? []
          : [`Really ${item.realFolder} (a link)`]),
      ].filter((fact) => fact !== ""),
    };
  }
  const { server } = item;
  return {
    kind: "MCP server",
    path: server.name,
    machine: item.machine,
    facts: [
      ...identityFacts(server.identity).map(
        ([label, value]) => `${label}: ${value}`,
      ),
      `In ${server.file}`,
      ...(item.changed
        ? ["Changed: a server of this name here was trusted as something else."]
        : []),
      item.required
        ? "Required: a waiting Agent does not start without it."
        : "Left unchecked, the Agent starts without it.",
    ],
  };
}

/**
 * Which row's "everything under" covers each other row: a repository or
 * folder whose real path is beneath a parent another checked row chose, on
 * the same machine.
 */
function coveredBy(
  entries: readonly TrustReviewEntryWire[],
  checked: ReadonlySet<string>,
  scopes: ReadonlyMap<string, string>,
): Map<string, { readonly parent: string; readonly by: string }> {
  const parents: { machine: string; parent: string; key: string }[] = [];
  for (const { item } of entries) {
    const parent = scopes.get(item.key);
    if (item.kind === "unit" && checked.has(item.key) && parent !== undefined)
      parents.push({ machine: item.unit.machine, parent, key: item.key });
  }
  const covered = new Map<string, { parent: string; by: string }>();
  for (const { item } of entries) {
    if (item.kind !== "unit") continue;
    const by = parents.find(
      (each) =>
        each.key !== item.key &&
        each.machine === item.unit.machine &&
        isUnder(item.realFolder, each.parent),
    );
    if (by !== undefined)
      covered.set(item.key, { parent: by.parent, by: by.key });
  }
  return covered;
}

function CheckGlyph() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <path d="M2.6 6.3 5 8.6l4.4-5" />
    </svg>
  );
}

export function TrustReviewSheet({
  review,
  onTrust,
  onCancel,
}: TrustReviewSheetProps) {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  /** A repository or folder row's chosen parent, when not the row alone. */
  const [scopes, setScopes] = useState<ReadonlyMap<string, string>>(new Map());
  const [active, setActive] = useState(0);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const first = useInitialFocus<HTMLDivElement>();
  const headingId = useId();
  const questionId = useId();
  const entries = review.entries;
  const covered = coveredBy(entries, checked, scopes);
  const isOn = (key: string) => checked.has(key) || covered.has(key);
  // Only what is still asked: a key from a row that is gone is never sent.
  const chosen: TrustAnswerWire[] = entries.flatMap(({ item }) => {
    const cover = covered.get(item.key);
    if (cover !== undefined && item.kind === "unit") {
      return [
        item.ancestors.includes(cover.parent)
          ? { key: item.key, parent: cover.parent }
          : { key: item.key },
      ];
    }
    if (!checked.has(item.key)) return [];
    const parent = scopes.get(item.key);
    return [
      parent === undefined ? { key: item.key } : { key: item.key, parent },
    ];
  });
  const current = Math.min(active, entries.length - 1);
  const requesters = [...new Set(entries.flatMap((entry) => entry.requesters))];

  const toggle = useCallback((key: string) => {
    setChecked((before) => {
      const next = new Set(before);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const move = (to: number) => {
    const next = Math.max(0, Math.min(entries.length - 1, to));
    setActive(next);
    rows.current[next]?.focus();
  };

  const trust = () => {
    if (chosen.length > 0) onTrust(chosen);
  };

  return createPortal(
    <div
      className="mac-scrim mac"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <section
        className="mac-sheet picker trust-review"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={questionId}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
            return;
          }
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            const target = event.target as HTMLElement;
            // A button answers its own Return; a popup opens on it.
            if (target.tagName === "BUTTON" || target.tagName === "SELECT")
              return;
            event.preventDefault();
            trust();
          }
        }}
      >
        <header className="picker-header">
          <div className="picker-heading">
            <h2 className="picker-title" id={headingId}>
              Trust before starting
            </h2>
            <span className="picker-step mac-caption">
              {requesters.join(", ")}
            </span>
          </div>
          <p className="picker-question mac-caption" id={questionId}>
            {requesters.length === 1 ? "An Agent is" : "Agents are"} waiting to
            start. An Agent can read and change the files, run the project's
            hooks and run commands, and each MCP server runs with your account's
            access. Check only what you trust; nothing is trusted unless
            checked.
          </p>
        </header>

        <div className="picker-body trust-review-body">
          <div
            className="trust-review-list"
            role="group"
            aria-label="What to trust"
          >
            {entries.map((entry, index) => {
              const item = entry.item;
              const lines = itemLines(item);
              const key = item.key;
              const cover = covered.get(key);
              const on = isOn(key);
              const scope = scopes.get(key);
              const coverPath =
                cover === undefined
                  ? undefined
                  : entries.find((each) => each.item.key === cover.by)?.item;
              return (
                <div
                  key={key}
                  ref={(element) => {
                    rows.current[index] = element;
                    if (index === 0) first.current = element;
                  }}
                  role="checkbox"
                  aria-checked={on}
                  aria-disabled={cover === undefined ? undefined : true}
                  aria-label={`${lines.kind} ${lines.path} on ${machineLabel(lines.machine, review.hostname)}`}
                  tabIndex={index === current ? 0 : -1}
                  className={`trust-review-row${cover === undefined ? "" : " is-covered"}`}
                  onFocus={(event) => {
                    if (event.target === event.currentTarget) setActive(index);
                  }}
                  onClick={() => {
                    setActive(index);
                    if (cover === undefined) toggle(key);
                  }}
                  onKeyDown={(event) => {
                    // The scope popup keeps its own keys.
                    if ((event.target as HTMLElement).tagName === "SELECT")
                      return;
                    if (event.key === " ") {
                      event.preventDefault();
                      if (cover === undefined) toggle(key);
                    } else if (event.key === "ArrowDown") {
                      event.preventDefault();
                      move(index + 1);
                    } else if (event.key === "ArrowUp") {
                      event.preventDefault();
                      move(index - 1);
                    } else if (event.key === "Home") {
                      event.preventDefault();
                      move(0);
                    } else if (event.key === "End") {
                      event.preventDefault();
                      move(entries.length - 1);
                    }
                  }}
                >
                  <span
                    className={`trust-review-box${on ? " is-checked" : ""}`}
                    aria-hidden="true"
                  >
                    {on ? <CheckGlyph /> : null}
                  </span>
                  <span className="trust-review-text">
                    <span className="trust-review-title">
                      <span className="trust-review-kind">{lines.kind}</span>
                      <span className="trust-review-path">{lines.path}</span>
                    </span>
                    <span className="trust-review-fact mac-caption">
                      {machineLabel(lines.machine, review.hostname)} · for{" "}
                      {entry.requesters.join(", ")}
                    </span>
                    {lines.facts.map((fact, position) => (
                      <span
                        // The facts are fixed for an item: its key and place name them.
                        key={position}
                        className="trust-review-fact mac-caption"
                      >
                        {fact}
                      </span>
                    ))}
                    {cover !== undefined ? (
                      <span className="trust-review-cover mac-caption">
                        Covered by “Everything under {cover.parent}”, chosen for{" "}
                        {coverPath?.kind === "unit" ? coverPath.folder : ""}.
                      </span>
                    ) : item.kind === "unit" && item.ancestors.length > 0 ? (
                      <label
                        className="trust-review-scope mac-caption"
                        onClick={(event) => {
                          event.stopPropagation();
                        }}
                      >
                        <span>Trust</span>
                        <select
                          className="mac-popup"
                          tabIndex={index === current ? 0 : -1}
                          aria-label={`What to trust for ${lines.path}`}
                          value={scope ?? ""}
                          onChange={(event) => {
                            const value = event.target.value;
                            setScopes((before) => {
                              const next = new Map(before);
                              if (value === "") next.delete(key);
                              else next.set(key, value);
                              return next;
                            });
                          }}
                        >
                          <option value="">
                            {item.unit.kind === "repository"
                              ? "This repository"
                              : "This folder"}
                          </option>
                          {item.ancestors.map((ancestor) => (
                            <option key={ancestor} value={ancestor}>
                              Everything under {ancestor}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <footer className="picker-footer">
          {/* Every wording stacked in one cell, the one not said hidden: the
              note is as tall as its tallest at any width, so checking a box
              never moves the buttons under the pointer. */}
          <p className="picker-note mac-caption trust-review-note">
            <span role="status">
              {trustNote(chosen.length, entries.length)}
            </span>
            {[0, entries.length].map((count) => (
              <span key={count} className="trust-review-note-room" aria-hidden>
                {trustNote(count, entries.length)}
              </span>
            ))}
          </p>
          <div className="picker-actions">
            <button type="button" className="mac-button" onClick={onCancel}>
              Cancel
            </button>
            <button
              type="button"
              className="mac-button default"
              disabled={chosen.length === 0}
              onClick={trust}
            >
              Trust selected
            </button>
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

/** What the footer says of the boxes checked. */
function trustNote(checked: number, of: number): string {
  return checked === 0
    ? "Nothing is checked. An Agent starts only once its repository or folder is trusted."
    : `${String(checked)} of ${String(of)} checked. An Agent whose repository or folder is not checked does not start; an unchecked server is left out where its CLI allows.`;
}
