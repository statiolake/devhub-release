/**
 * The profiles of the Agent's CLI as one more picker (`docs/agent-gui.md`,
 * \"Switching the profile\"). Until they are read, whether there is another to
 * switch to is not known, so they are waited for.
 */

import { whileAsked } from "../useReading";
import {
  type AgentProfileChoice,
  profileLeftWords,
} from "../../model/profileChoices";
import { useConversationActions } from "./ConversationContext";
import { useEffect, useState } from "react";
import { useNow } from "../useNow";
import { Waiting } from "../components/shell/SurfaceState";
import {
  ChoosableSetting,
  type SettingChoice,
  SettingFact,
} from "./SettingPicker";
import type { ComposerProps } from "./Composer";

function profileRow(choice: AgentProfileChoice, now: number): SettingChoice {
  const said = [choice.description, profileLeftWords(choice.left, now)].filter(
    (part): part is string => part !== undefined,
  );
  return {
    id: choice.id,
    label: choice.label,
    subtitle: said.length === 0 ? "残りは未取得" : said.join(" — "),
    ...(said.length === 0 ? {} : { detail: said.join("\n") }),
  };
}

export function ProfilePicker({
  disabled,
  askSession,
}: {
  readonly disabled: boolean;
  readonly askSession: ComposerProps["askSession"];
}) {
  const { profileChoices, switchProfile, reportFailure, settingsRevision } =
    useConversationActions();
  const [choices, setChoices] = useState<
    readonly AgentProfileChoice[] | undefined
  >(undefined);
  /** Why they could not be read, while none ever were. */
  const [unread, setUnread] = useState<string | undefined>(undefined);
  const [reads, setReads] = useState(0);
  const now = useNow(60_000);
  /** The switches asked for and not done, each until the profiles are read as they are after it. */
  const [switching, setSwitching] = useState(0);
  useEffect(
    () =>
      whileAsked(profileChoices(), setChoices, {
        draw: setUnread,
        say: reportFailure,
      }),
    [profileChoices, reportFailure, reads, settingsRevision],
  );
  if (choices === undefined)
    return unread === undefined ? (
      <Waiting line label="プロファイルを読み込み中…" />
    ) : (
      <SettingFact
        name="profile"
        setting={{
          current: undefined,
          choices: [],
          unchangeable: `プロファイルを読み込めませんでした: ${unread}`,
        }}
      />
    );
  if (choices.length < 2) return null;
  const setting = {
    current: choices.find((choice) => choice.current)?.id,
    choices: choices.map((choice) => profileRow(choice, now)),
  };
  return (
    <ChoosableSetting
      name="profile"
      setting={setting}
      disabled={disabled}
      busy={switching > 0}
      offer={undefined}
      onOpen={() => setReads((count) => count + 1)}
      choose={(id) => {
        const chosen = choices.find((choice) => choice.id === id);
        if (chosen === undefined) return;
        setSwitching((count) => count + 1);
        askSession(
          switchProfile(chosen.id)
            .then(profileChoices)
            .then(setChoices)
            .finally(() => setSwitching((count) => count - 1)),
        );
      }}
    />
  );
}
