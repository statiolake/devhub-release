/**
 * A Workspace's files as rows of a question that offers them
 * (`QuickPickRequestWire.files`): the Editor's own list, rows and ranking,
 * asked for once something is typed and stopped when the question goes.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { EditorSearchEventWire } from "../../ipc/editorFiles";
import { fileRow, cutShortNote } from "../../editor/page/picker/fileRow";
import type { PickerStatus } from "../../editor/page/picker/model";
import type { PickerItem } from "../components/shell/Picker";
import { failureWords } from "../failure";
import { shellBridge } from "../window/bridge";

interface Listing {
  /** Each row is the last list's own, so a longer one is merged into it. */
  readonly rows: readonly PickerItem[];
  readonly status: PickerStatus;
}

const NONE: Listing = { rows: [], status: { loading: false, capped: false } };

/** Numbers this page's lists, so a late event of the last is not this one's. */
let listed = 0;

function heard(now: Listing, event: EditorSearchEventWire): Listing {
  switch (event.kind) {
    case "files":
      return {
        ...now,
        rows: [
          ...now.rows,
          ...event.paths.map(
            (path): PickerItem => ({
              ...fileRow(path),
              below: true,
              needsQuery: true,
            }),
          ),
        ],
      };
    case "done":
      return {
        ...now,
        status: {
          loading: false,
          capped: event.capped,
          ...(event.warning === undefined ? {} : { warning: event.warning }),
        },
      };
    case "error":
      return {
        ...now,
        status: {
          loading: false,
          capped: false,
          error: `ファイルの一覧を読み込めませんでした: ${event.message}`,
        },
      };
    case "matches":
      return now;
  }
}

export interface WorkspaceFileRows {
  readonly rows: readonly PickerItem[];
  /** The wait's words, while the list is on its way. */
  readonly waiting: string | undefined;
  /** What the list has to say of itself (`cutShortNote`). */
  readonly note: ReactNode;
  /** The path of a row of this list; undefined: the row is another's. */
  readonly pathOf: (id: string) => string | undefined;
  /** What is typed now: the first letter asks for the list. */
  readonly typed: (query: string) => void;
}

/** `workspaceId`: undefined where the question offers no files. */
export function useWorkspaceFiles(
  workspaceId: string | undefined,
): WorkspaceFileRows {
  const [asked, setAsked] = useState(false);
  const [listing, setListing] = useState(NONE);
  useEffect(() => {
    if (workspaceId === undefined || !asked) return;
    const bridge = shellBridge();
    listed += 1;
    const id = listed;
    setListing({ rows: [], status: { loading: true, capped: false } });
    const off = bridge.onWorkspaceFiles((event) => {
      if (event.id === id) setListing((now) => heard(now, event));
    });
    bridge.listWorkspaceFiles(workspaceId, id).catch((error: unknown) => {
      setListing((now) =>
        heard(now, { id, kind: "error", message: failureWords(error) }),
      );
    });
    return () => {
      off();
      void bridge.stopWorkspaceFiles(id);
    };
  }, [workspaceId, asked]);
  const { rows, status } = listing;
  return {
    rows,
    waiting: status.loading ? "ファイルの一覧を読み込み中…" : undefined,
    note: cutShortNote(status, "ファイル", rows.length),
    pathOf: useCallback(
      (id: string) => rows.find((row) => row.id === id)?.searchText,
      [rows],
    ),
    typed: useCallback((query: string) => {
      if (query.trim() !== "") setAsked(true);
    }, []),
  };
}
