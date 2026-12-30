/**
 * The questions voice input asks before it changes what is on the Mac
 * (`docs/agent-gui.md`). `VoiceConsentPicker` is asked by the main window's
 * modal layer (the microphone's first press) and by Settings (the switch, or
 * another model), with the same words.
 */

import { Dialog } from "../components/shell/Dialog";
import { Facts } from "../components/shell/Facts";
import type { VoiceConsentWire } from "../../ipc/voice";
import { VOICE_CONSENT_HEADING, RECOGNISED_HERE } from "../../model/voiceInput";

export const DOWNLOAD = "voice:download";

function ConsentFacts({ consent }: { readonly consent: VoiceConsentWire }) {
  return (
    <>
      <Facts
        facts={[
          { label: "モデル", values: [`${consent.label}（${consent.file}）`] },
          { label: "サイズ", values: [`約 ${consent.size}`] },
          { label: "ダウンロード元", values: [consent.host] },
          { label: "保存先", values: [consent.directory] },
        ]}
      />
      <p className="voice-consent-local">
        ダウンロードは一度だけです。その後、{RECOGNISED_HERE.message}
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
    <Dialog
      title={
        turningOn
          ? VOICE_CONSENT_HEADING
          : `${consent.label} に切り替えますか？`
      }
      question={`音声入力には音声認識モデル（${consent.label}、約 ${consent.size}）が必要です。DevHub には同梱していないため、${consent.host} からダウンロードします。`}
      answers={{ default: { id: DOWNLOAD, label: "ダウンロード" } }}
      note={<ConsentFacts consent={consent} />}
      onChoose={(id) => {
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
  /** As `ggml-small.bin（466 MiB）`; none when nothing is on disk. */
  readonly models: readonly string[];
  readonly onDisable: (deleteModels: boolean) => void;
  readonly onCancel: () => void;
}) {
  const has = models.length > 0;
  return (
    <Dialog
      title="音声入力をオフにしますか？"
      question={
        has
          ? `ダウンロードした音声認識モデル（${models.join(", ")}）を削除するとその容量が空きます。音声入力を再びオンにすると再ダウンロードします。`
          : "マイクのボタンを押すと、音声入力をオンにするか再び確認します。"
      }
      answers={
        has
          ? {
              alternative: { id: "keep", label: "オフにする（モデルは残す）" },
              destructive: { id: "delete", label: "オフにしてモデルを削除" },
            }
          : { default: { id: "keep", label: "オフにする" } }
      }
      onChoose={(id) => {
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
    <Dialog
      title="音声認識モデルを削除しますか？"
      question={`${model} を削除して容量を空けます。必要になれば再ダウンロードします。`}
      answers={{ default: { id: "delete", label: "削除" } }}
      onChoose={(id) => {
        if (id === "delete") onDelete();
      }}
      onCancel={onCancel}
    />
  );
}
