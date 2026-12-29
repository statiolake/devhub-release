/**
 * The leader's memory as the person reads and edits it (`docs/orchestrator.md`,
 * "The leader's memory"), the way Claude Code's `/memory` opens its file:
 * plain text, one lesson a line. 「リーダーの記憶…」 on the command line
 * shows the Orchestrator screen and opens this at the board's top, in the
 * request's sheet (`OrchestratorSheet.tsx`): `field:submit` (or its
 * button) saves, Esc closes, and what was changed is there when it is opened
 * again, a restart later too (`docs/drafts.md`). Deleting a line forgets it; editing one
 * rewrites it. The text is the board's (`OrchestratorBoardWire.memory`) as
 * it stood when it opened; a save made on a list that changed meanwhile is
 * refused by main, in words shown here. The last lesson reading that
 * failed (`memory.failure`) is one line under the hint, as the board has
 * it now, until a later reading succeeds.
 */

import { LEADER_MEMORY_IS } from "../../model/injectedTexts";
import { escalationRef } from "../../model/raised";
import { useEffect, useRef, useState } from "react";
import { failureWords } from "../failure";
import { shellBridge } from "../window/bridge";
import { clockTime } from "../../model/clockTime";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import { useBoardDraft, useBoardDrafts } from "./boardDrafts";
import { boardDraftsHere } from "./orchestratorMemory";
import { OrchestratorSheet } from "./OrchestratorSheet";

const LEADERS_MEMORY = "リーダーの記憶";

/** The leader's memory as text to edit; what keeps it is main's `LeaderMemory`. */
type MemoryText = OrchestratorBoardWire["memory"];

export function MemoryEditor({
  memory,
  onClose,
}: {
  /** The board's memory now: what opening reads. */
  readonly memory: MemoryText;
  /** Closed: the keys go back to the board. */
  readonly onClose: () => void;
}) {
  const [opened, setOpened] = useState<MemoryText | undefined>();
  const kept = useBoardDrafts();
  const current = useRef(memory);
  current.current = memory;
  useEffect(
    () =>
      shellBridge().onOpenOrchestratorMemory(() => {
        setOpened(current.current);
      }),
    [],
  );
  if (opened === undefined || !kept) return null;
  return (
    <MemorySheet
      opened={opened}
      memory={memory}
      onClose={() => {
        setOpened(undefined);
        onClose();
      }}
    />
  );
}

interface Edited {
  readonly digest: string;
  readonly text: string;
  readonly base: string | undefined;
}

/** The memory as it was being changed, and which one that was made on. */
function changed():
  | { readonly digest: string; readonly text: string }
  | undefined {
  for (const { of, words } of boardDraftsHere())
    if (of.kind === "leaderMemory") return { digest: of.digest, text: words };
  return undefined;
}

/** The editor while it is open. */
function MemorySheet({
  opened,
  memory,
  onClose,
}: {
  /** The memory as it stood when this was opened. */
  readonly opened: MemoryText;
  readonly memory: MemoryText;
  readonly onClose: () => void;
}) {
  /** The memory the words are a change of, where its text is known, and the words. */
  const [edited, setEdited] = useState<Edited>(() => {
    const were = changed() ?? opened;
    return {
      digest: were.digest,
      text: were.text,
      base: were.digest === opened.digest ? opened.text : undefined,
    };
  });
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  /** Made on a memory that is not the one there now: main refuses it. */
  const outdated = edited.digest !== memory.digest;
  const { over } = useBoardDraft(
    { kind: "leaderMemory", digest: edited.digest },
    edited.text === edited.base ? "" : edited.text,
    // None: the memory is as it was.
    (text) => {
      setEdited({ ...edited, text: text === "" ? (edited.base ?? "") : text });
    },
  );
  const save = () => {
    if (saving) return;
    setSaving(true);
    setFailure(undefined);
    shellBridge()
      .saveOrchestratorMemory(edited.text, edited.digest)
      .then(() => {
        over();
        onClose();
      })
      .catch((error: unknown) => {
        setSaving(false);
        setFailure(failureWords(error));
      });
  };
  return (
    <OrchestratorSheet
      id="orchestrator-memory-editor"
      opened={opened}
      label={LEADERS_MEMORY}
      hint={`${LEADERS_MEMORY}。${LEADER_MEMORY_IS}を、1 行に 1 つ書きます。行を消すと忘れ、書き直すと置き換わります。保存すると、リーダーに今の記憶が渡ります。`}
      note={
        <>
          {memory.failure === undefined ? null : (
            <p className="orchestrator-composer-error" role="status">
              {`前回の教訓の読み取りに失敗しました（${clockTime(memory.failure.at, Date.now())}、${escalationRef(memory.failure.from)} の答え）: ${memory.failure.reason}`}
            </p>
          )}
          {outdated && !saving ? (
            <p className="orchestrator-composer-error" role="status">
              これを書いたあとでリーダーの記憶が変わったため、このままでは保存できません。残したい行をコピーしてから、今の記憶に戻して書き直してください。{" "}
              <button
                type="button"
                className="mac-button"
                data-size="small"
                onClick={() => {
                  setFailure(undefined);
                  setEdited({
                    digest: memory.digest,
                    text: memory.text,
                    base: memory.text,
                  });
                }}
              >
                今の記憶に戻す
              </button>
            </p>
          ) : null}
        </>
      }
      field={{
        label: LEADERS_MEMORY,
        placeholder: "（まだ何もありません）",
        rows: 8,
      }}
      text={edited.text}
      onText={(text) => setEdited({ ...edited, text })}
      answer={{
        label: "保存",
        busy: saving,
        disabled: saving || outdated,
        run: save,
      }}
      failure={failure}
      onClose={onClose}
    />
  );
}
