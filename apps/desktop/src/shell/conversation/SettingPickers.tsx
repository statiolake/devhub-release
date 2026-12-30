/**
 * The session's settings, as the pickers in the composer's toolbar
 * (`docs/agent-gui.md`, "Settings in the composer"). A change that failed
 * leaves a picker where it truthfully is.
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
  readonly asked: Transcript["asked"];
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
