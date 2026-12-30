import {
  SETTINGS_HEADINGS,
  SETTINGS_SECTION_NAMES,
} from "../settingsSections.js";
import {
  isWebHost,
  WEB_HOST_CLOSED,
  webHostRefusal,
  WEB_HOST_TAKES,
} from "../webHost.js";
import {
  setting,
  type ConfigTable,
  type ValueRefusal,
  type TableValues,
  closedWhileUnread,
} from "./declare.js";

const LISTENS_ON = "ループバックとこのマシンの Tailscale のアドレス";

const notWebHost = (value: unknown): ValueRefusal => ({
  code: "invalid_web_host",
  hint: webHostRefusal(value),
});

/**
 * Its group in the Settings window (`settings/PhoneGroup.tsx`) has the switch,
 * beside what it opens and the sign-in; the other keys are set in the file.
 */
export const WEB = {
  kind: "table",
  name: "web",
  keys: {
    enabled: setting(
      { type: "boolean" },
      {
        default: false,
        means: `スマートフォン向けの DevHub のページを配信する（docs/web-ui.md）。変更はすぐ反映される。スマートフォンは、設定の「${SETTINGS_SECTION_NAMES.General}」の「${SETTINGS_HEADINGS.phone}」の QR コードを読んでサインインする。`,
        example: true,
      },
    ),
    host: setting(
      { type: "string" },
      {
        refused: notWebHost,
        rule: (host) => (isWebHost(host) ? undefined : notWebHost(host)),
        permission: {
          closed: () => WEB_HOST_CLOSED,
          said: closedWhileUnread(
            "このマシンの中（ループバック）だけで待ち受けます",
          ),
          unset: `${LISTENS_ON}で待ち受けます`,
        },
        means: `待ち受けるアドレスを 1 つに固定する。なし: ${LISTENS_ON}だけで待ち受け、Tailscale の接続や切断、アドレスの変更に数秒で追従する。ループバック（"127.0.0.1"）ならこのマシンの中だけ（\`tailscale serve\` でだけ tailnet に出すとき）。${WEB_HOST_TAKES}で、それより広いもの（"0.0.0.0"、LAN のアドレスなど）とホスト名は断る。`,
        example: "127.0.0.1",
      },
    ),
    port: setting(
      { type: "number", integer: true, minimum: 1, maximum: 65535 },
      {
        default: 8787,
        means: "待ち受けるポート。",
        example: 8787,
      },
    ),
    url: setting(
      { type: "string" },
      {
        kept: (url) => (url === "" ? undefined : url),
        rule: (url) =>
          /^https?:\/\/[^\s/]+(\/\S*)?$/.test(url)
            ? undefined
            : { code: "invalid_type" },
        means:
          "サインインの QR コードがスマートフォンで開くアドレス。例: `tailscale serve` の `https://<machine>.<tailnet>.ts.net`。なし: 待ち受けている Tailscale のアドレスの `http://<address>:<port>`。",
        example: "https://devbox.example.ts.net",
      },
    ),
  },
} as const satisfies ConfigTable;

export type WebConfig = TableValues<typeof WEB>;
