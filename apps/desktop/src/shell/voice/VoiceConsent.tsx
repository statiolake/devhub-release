/**
 * The questions voice input asks before it changes what is on the Mac,
 * drawn the way DevHub asks every question (`Picker`): a list of answers
 * with the one that changes nothing first, so Return and Escape take it.
 *
 * - `VoiceConsentPicker`: turning voice input on downloads its model. It
 *   says which model, how big, from which host, where it is kept, and that
 *   afterwards it runs on this Mac and no audio leaves it — and downloads
 *   only on ダウンロード. Asked by the main window's modal layer (the
 *   microphone's first press) and by Settings (the switch, or another
 *   model), with the same words.
 * - `VoiceDisablePicker`: turning it off, with the model's space to free.
 * - `VoiceDeletePicker`: deleting a downloaded model.
 */

import { Picker } from "../components/shell/Picker";
import type { VoiceConsentWire } from "../../ipc/voice";

export const DOWNLOAD = "voice:download";

/** The facts the person agrees to, under the list. */
function ConsentFacts({ consent }: { readonly consent: VoiceConsentWire }) {
  return (
    <>
      <ul className="mac-detail-list">
        <li>
          <span>Model</span>
          <span>
            {consent.label}（{consent.file}）
          </span>
        </li>
        <li>
          <span>Size</span>
          <span>about {consent.size}</span>
        </li>
        <li>
          <span>Downloaded from</span>
          <span>{consent.host}</span>
        </li>
        <li>
          <span>Saved in</span>
          <span>{consent.directory}</span>
        </li>
      </ul>
      <p className="voice-consent-local">
        The download happens only once. After that, speech recognition runs only
        on this Mac and no audio is ever sent outside it.
      </p>
    </>
  );
}

export function VoiceConsentPicker({
  consent,
  turningOn = true,
  onDownload,
  onCancel,
}: {
  readonly consent: VoiceConsentWire;
  /** `false` when voice input is already on and only the model changes. */
  readonly turningOn?: boolean;
  readonly onDownload: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <Picker
      title={turningOn ? "Turn voice input on?" : `Switch to ${consent.label}?`}
      question={`Voice input needs a speech recognition model (${consent.label}, about ${consent.size}). It isn't bundled with DevHub, so it is downloaded from ${consent.host}.`}
      cancelRow={{
        label: "Cancel",
        detail: turningOn
          ? "Voice input stays off. Nothing is downloaded."
          : "The model stays as it is. Nothing is downloaded.",
      }}
      items={[
        {
          id: DOWNLOAD,
          label: "Download",
          detail: `Downloads and verifies about ${consent.size}, then ${turningOn ? "turns voice input on" : "switches to this model"}.`,
        },
      ]}
      note={<ConsentFacts consent={consent} />}
      onChoose={({ id }) => {
        if (id === DOWNLOAD) onDownload();
      }}
      onCancel={onCancel}
    />
  );
}

export function VoiceDisablePicker({
  models,
  onDisable,
  onCancel,
}: {
  /** The downloaded models, as `ggml-small.bin（466 MiB）`; none when nothing is on disk. */
  readonly models: readonly string[];
  readonly onDisable: (deleteModels: boolean) => void;
  readonly onCancel: () => void;
}) {
  const has = models.length > 0;
  return (
    <Picker
      title="Turn voice input off?"
      question={
        has
          ? `Deleting the downloaded speech recognition model (${models.join(", ")}) frees that space. Turning voice input on again downloads it again.`
          : "The microphone button asks again whether to turn voice input on."
      }
      cancelRow={{ label: "Cancel", detail: "Voice input stays on." }}
      items={[
        {
          id: "keep",
          label: has ? "Turn off (keep the model)" : "Turn off",
          detail: has
            ? "Next time you turn it on, it works without downloading."
            : "Nothing is deleted.",
        },
        ...(has
          ? [
              {
                id: "delete",
                label: "Turn off and delete the model",
                detail: `Deletes ${models.join(", ")} to free the space.`,
              },
            ]
          : []),
      ]}
      onChoose={({ id }) => {
        if (id === "keep" || id === "delete") onDisable(id === "delete");
      }}
      onCancel={onCancel}
    />
  );
}

export function VoiceDeletePicker({
  model,
  onDelete,
  onCancel,
}: {
  /** `Whisper small（ggml-small.bin、466 MiB）`. */
  readonly model: string;
  readonly onDelete: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <Picker
      title="Delete the speech recognition model?"
      question={`Deletes ${model} to free the space. It is downloaded again when needed.`}
      cancelRow={{ label: "Cancel", detail: "The model stays." }}
      items={[{ id: "delete", label: "Delete", detail: "Deletes this model." }]}
      onChoose={({ id }) => {
        if (id === "delete") onDelete();
      }}
      onCancel={onCancel}
    />
  );
}
