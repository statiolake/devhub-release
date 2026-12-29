/**
 * General → 音声入力: voice input turned on and off, its model chosen, and
 * the models on this Mac managed.
 *
 * Unlike every other value in this window, the switch is not applied where
 * it is clicked: turning voice input on downloads its model, and that is a
 * question (`VoiceConsentPicker`) — the switch stays off until the person
 * says ダウンロード, and キャンセル leaves it off. The download is main's; this
 * shows its progress, a failure with 再試行, and 中止. Turning it off asks
 * whether to delete the model as well, and deleting one asks first.
 *
 * What is on and which model is `[voice]` in `settings.toml`; it is written
 * by main (`VoiceSetupApi`), and the snapshot that follows shows it. The model
 * popup is an ordinary value while voice input is off; while it is on,
 * choosing a model that is not here asks before downloading it. A DevHub
 * without a recogniser says that it cannot be used and offers nothing to set
 * up: only what was downloaded can be deleted, and what is on turned off.
 */

import { AskButton } from "../shell/components/AskButton";
import { SETTINGS_HEADINGS } from "../model/settingsSections";
import { megabytes } from "../model/amounts";
import { useEffect, useState } from "react";
import { setTo } from "../model/settingsChange";
import type { ApplyEdits } from "./SettingRow";
import type { VoiceConsentWire, VoiceSetupApi } from "../ipc/voice";
import {
  ACCURATE_VOICE_MODEL,
  chosenModel,
  NO_RECOGNISER,
  downloadFigures,
  downloadPercent,
  type VoiceModelId,
  type VoiceModel,
  type VoiceStanding,
} from "../model/voiceInput";
import {
  VoiceConsentPicker,
  VoiceDeletePicker,
  VoiceDisablePicker,
} from "../shell/voice/VoiceConsent";
import { RETRY_LABEL } from "../model/noticeWords";
import { Waiting } from "../shell/components/shell/SurfaceState";
import {
  Group,
  Popup,
  Row,
  SwitchRow,
  useAttempt,
  FailureNote,
  WideRow,
} from "./controls";

type Sheet =
  | {
      readonly kind: "consent";
      readonly consent: VoiceConsentWire;
      readonly turningOn: boolean;
    }
  | { readonly kind: "disable" }
  | { readonly kind: "delete"; readonly model: VoiceModelId };

function described(model: VoiceModel): string {
  return `${model.label}（${model.file}、${model.size}）`;
}

export function VoiceGroup({
  client,
  change,
}: {
  readonly client: VoiceSetupApi;
  readonly change: ApplyEdits;
}) {
  const [setup, setSetup] = useState<VoiceStanding>();
  const [sheet, setSheet] = useState<Sheet>();
  const { failure, attempt } = useAttempt();

  useEffect(() => client.onSetup(setSetup), [client]);

  if (setup === undefined)
    return (
      <Group heading={SETTINGS_HEADINGS.voice}>
        <Row>
          <Waiting line label="音声入力の状態を読み込み中…" />
        </Row>
      </Group>
    );

  const model = chosenModel(setup);
  /** Turn on (or switch to) `id`; main says what is asked before a download. */
  const choose = (id: VoiceModelId, turningOn: boolean, agreed = false) =>
    attempt(client.enable(id, agreed), (came) => {
      if (came !== true)
        setSheet({ kind: "consent", consent: came.asks, turningOn });
    });
  const downloaded = setup.models.filter((each) => each.state.kind === "ready");
  const deleting =
    sheet?.kind === "delete"
      ? setup.models.find((each) => each.id === sheet.model)
      : undefined;

  return (
    <Group
      heading={SETTINGS_HEADINGS.voice}
      note={
        setup.recogniser
          ? "認識はこのマシン上だけで行い、音声はどこにも送らない。"
          : `音声入力は使えません: ${NO_RECOGNISER}`
      }
    >
      <SwitchRow
        label={SETTINGS_HEADINGS.voice}
        setting="voice.enabled"
        checked={setup.enabled}
        // Without a recogniser there is nothing to turn on; what is on can
        // still be turned off.
        disabled={!setup.recogniser && !setup.enabled}
        onChange={(on) => {
          if (on) void choose(setup.model, true);
          else setSheet({ kind: "disable" });
        }}
      />
      {setup.recogniser ? (
        <Row
          label="モデル"
          setting="voice.model"
          help={`${ACCURATE_VOICE_MODEL} はより正確だが重い。`}
        >
          <Popup
            label="音声認識モデル"
            value={setup.model}
            options={setup.models.map(
              (each) => [each.id, `${each.label}（${each.size}）`] as const,
            )}
            onChange={(id) => {
              if (id === setup.model) return;
              if (setup.enabled) void choose(id, false);
              else change([setTo(["voice", "model"], id)]);
            }}
          />
        </Row>
      ) : null}
      {setup.recogniser && model !== undefined ? (
        <Row label="状態">
          <ModelStatus
            setup={setup}
            model={model}
            onDownload={() => choose(model.id, false)}
            onRetry={() => attempt(client.retry())}
            onCancel={() => attempt(client.cancelDownload())}
          />
        </Row>
      ) : null}
      {failure === undefined ? null : (
        <WideRow>
          <FailureNote reason={failure} />
        </WideRow>
      )}
      {downloaded.length > 0 ? (
        <Row label="保存先" help={setup.directory}>
          <ul className="sf-voice-models">
            {downloaded.map((each) => (
              <li key={each.id}>
                <span>{described(each)}</span>
                <button
                  type="button"
                  className="mac-button"
                  onClick={() => {
                    setSheet({ kind: "delete", model: each.id });
                  }}
                >
                  削除…
                </button>
              </li>
            ))}
          </ul>
        </Row>
      ) : null}

      {sheet?.kind === "consent" ? (
        <VoiceConsentPicker
          consent={sheet.consent}
          turningOn={sheet.turningOn && !setup.enabled}
          onDownload={() => {
            setSheet(undefined);
            void choose(sheet.consent.id, sheet.turningOn, true);
          }}
          onCancel={() => {
            setSheet(undefined);
          }}
        />
      ) : null}
      {sheet?.kind === "disable" ? (
        <VoiceDisablePicker
          models={downloaded.map(described)}
          onDisable={(deleteModels) => {
            setSheet(undefined);
            void attempt(client.disable(deleteModels));
          }}
          onCancel={() => {
            setSheet(undefined);
          }}
        />
      ) : null}
      {deleting !== undefined ? (
        <VoiceDeletePicker
          model={described(deleting)}
          onDelete={() => {
            setSheet(undefined);
            void attempt(client.deleteModel(deleting.id));
          }}
          onCancel={() => {
            setSheet(undefined);
          }}
        />
      ) : null}
    </Group>
  );
}

/** Where the chosen model is: here, downloading, failed, or not yet. */
function ModelStatus({
  setup,
  model,
  onDownload,
  onRetry,
  onCancel,
}: {
  readonly setup: VoiceStanding;
  readonly model: VoiceModel;
  readonly onDownload: () => Promise<void>;
  readonly onRetry: () => Promise<void>;
  readonly onCancel: () => Promise<void>;
}) {
  if (setup.override !== undefined)
    return (
      <span className="sf-voice-status">
        開発用のモデルを使っています:{" "}
        <code className="mac-mono">{setup.override}</code>
      </span>
    );
  const state = model.state;
  switch (state.kind) {
    case "ready":
      return (
        <span className="sf-voice-status">
          ダウンロード済み（{model.size}）
        </span>
      );
    case "absent":
      return (
        <span className="sf-voice-status">
          未ダウンロード（{model.size}、{model.host}）
          {setup.enabled ? (
            <AskButton ask={onDownload}>ダウンロード…</AskButton>
          ) : null}
        </span>
      );
    case "downloading": {
      const percent = downloadPercent(state.received, state.total);
      return (
        <span className="sf-voice-status">
          <progress
            aria-label="ダウンロードの進行状況"
            max={100}
            {...(percent === undefined ? {} : { value: percent })}
          />
          {downloadFigures(state.received, state.total) ??
            `${megabytes(state.received)} ダウンロード済み`}
          <AskButton ask={onCancel}>キャンセル</AskButton>
        </span>
      );
    }
    case "verifying":
      return <span className="sf-voice-status">検証中…</span>;
    case "failed":
      return (
        <span className="sf-voice-status" data-failed="">
          ダウンロードに失敗しました: {state.reason}
          <AskButton ask={onRetry}>{RETRY_LABEL}</AskButton>
        </span>
      );
  }
}
