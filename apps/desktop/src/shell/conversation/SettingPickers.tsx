/**
 * The session's settings, as the pickers in the composer's toolbar.
 *
 * The pickers list the session's own choices (`SessionFacts`), so the page
 * offers exactly what the adapter says this CLI accepts and nothing it had to
 * guess. A picker shows the session's current value and nothing else: a
 * change is asked for, the picker is Busy (its arrow is the spinner) from
 * then until the session has answered (`Transcript.asked`), and it moves when
 * the session says it has moved. A change that failed therefore leaves it
 * where it truthfully is.
 * While the session has not named a value, the picker is there by the
 * setting's own name when there is something to choose, and not at all when
 * there is not: "not known" would tell the person nothing. A value the session
 * gave no other to choose instead of says why it can't be changed
 * (`unchangeable`).
 *
 * The picker itself is `SettingPicker.tsx`, and the profile's
 * `ProfilePicker.tsx`.
 */

import { whileAsked } from "../useReading";
import { type RefObject, useEffect, useState } from "react";
import type { CliDefaults } from "../../model/cliDefaults";
import {
  SETTING_NAMES,
  type SessionFacts,
  type AgentSetting,
  type SettingName,
  type Transcript,
} from "../../model/conversation";
import { useConversationActions } from "./ConversationContext";
import {
  type DefaultOffer,
  SettingPicker,
  type SettingPickerHandle,
} from "./SettingPicker";
import { ProfilePicker } from "./ProfilePicker";
import type { ComposerProps } from "./Composer";

/** Whether a setting has anything to show: its value, or something to choose. */
function shown({ current, choices }: AgentSetting): boolean {
  return current !== undefined || choices.length > 0;
}

export function SettingPickers({
  session,
  disabled,
  pickers,
  asked,
  askSession,
}: {
  readonly session: SessionFacts;
  readonly disabled: boolean;
  readonly pickers: Readonly<
    Record<SettingName, RefObject<SettingPickerHandle | null>>
  >;
  /** What the session was asked and has not answered. */
  readonly asked: Transcript["asked"];
  /** What was asked of the session with a picker: whoever says refusals has it. */
  readonly askSession: ComposerProps["askSession"];
}) {
  const { cliDefaults, setCliDefault, reportFailure, settingsRevision } =
    useConversationActions();
  // Asked for by the pages that draw them, as the settings they are read from
  // move: told with the snapshot, every Agent's would be read at each change.
  const [defaults, setDefaults] = useState<CliDefaults | undefined>(undefined);
  useEffect(
    () => whileAsked(cliDefaults(), setDefaults, { say: reportFailure }),
    [cliDefaults, reportFailure, settingsRevision],
  );
  const offer = (name: SettingName): DefaultOffer | undefined => {
    if (defaults === undefined) return undefined;
    const known = defaults[name];
    if (name !== "model" && known.source === "profile")
      return { defaults, known };
    return {
      defaults,
      known,
      set: (id) => {
        // Read back as the settings move (`settingsRevision`).
        setCliDefault(name, id).catch(reportFailure);
      },
    };
  };
  return (
    <div className="conversation-settings">
      <ProfilePicker disabled={disabled} askSession={askSession} />
      {SETTING_NAMES.filter((name) => shown(session[name])).map((name) => (
        <SettingPicker
          key={name}
          name={name}
          setting={session[name]}
          disabled={disabled}
          ask={asked.filter((each) => each.control === name).at(-1)}
          askSession={askSession}
          pickerRef={pickers[name]}
          offer={offer(name)}
        />
      ))}
    </div>
  );
}
