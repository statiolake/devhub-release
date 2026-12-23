/**
 * The picker (`SettingPicker.tsx`) that lists the profiles of the Agent's CLI
 * (`model/profileChoices.ts`), each with what it is for and what its plan
 * has left as last read on its second line, read when the picker opens.
 * Choosing one switches the Agent to it: its CLI started again on this
 * session from that profile, the conversation kept (Restart Session from
 * the profile), asked about first on the sheet when it is busy. Another
 * CLI's profiles are not listed: that is a new Agent. With one profile of
 * its CLI there is nothing to switch to, and the profile is not shown; until
 * they are read that is not known, so they are waited for, and a reading that
 * failed is said in the picker's place.
 */

import {
  type AgentProfileChoice,
  profileLeftWords,
} from "../../model/profileChoices";
import { useConversationActions } from "./ConversationContext";
import { useEffect, useState } from "react";
import { failureWords } from "../failure";
import { useNow } from "../useNow";
import { Waiting } from "../components/shell/SurfaceState";
import {
  ChoosableSetting,
  type SettingChoice,
  SettingFact,
} from "./SettingPicker";

/** A profile as the picker's row: its name, and what it is for and has left under it. */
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

/**
 * The profile, as one more picker: the profiles of the Agent's CLI, read
 * when the page draws it, when the settings change (they are where the
 * profiles are) and each time the list opens (nothing is
 * asked of a CLI for it: the plan's share left is as last read). Shown
 * only when there is another profile to switch to.
 */
export function ProfilePicker({
  disabled,
  askSession,
}: {
  readonly disabled: boolean;
  readonly askSession: (asking: Promise<void>) => void;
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
  useEffect(() => {
    let current = true;
    profileChoices().then(
      (read) => {
        if (current) setChoices(read);
      },
      (error: unknown) => {
        if (current) setUnread(failureWords(error));
        reportFailure(error);
      },
    );
    return () => {
      current = false;
    };
  }, [profileChoices, reportFailure, reads, settingsRevision]);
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
        setSwitching((count) => count + 1);
        askSession(
          switchProfile(id)
            .then(profileChoices)
            .then(setChoices)
            .finally(() => setSwitching((count) => count - 1)),
        );
      }}
    />
  );
}
