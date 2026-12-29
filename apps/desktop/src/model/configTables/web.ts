import {
  SETTINGS_HEADINGS,
  SETTINGS_SECTION_NAMES,
} from "../settingsSections.js";
import {
  isWebHost,
  WEB_HOST_CLOSED,
  webHostRefusal,
  TAILSCALE_RANGES,
} from "../webHost.js";
import {
  setting,
  type ConfigTable,
  type ValueRefusal,
  type TableValues,
} from "./declare.js";

const notWebHost = (value: unknown): ValueRefusal => ({
  code: "invalid_web_host",
  hint: webHostRefusal(value),
});

/**
 * `[web]`: DevHub's own small web page, for reaching the Agents from a phone
 * (`docs/web-ui.md`). Its group in the Settings window
 * (`settings/PhoneGroup.tsx`) has the switch, beside what it opens and the
 * sign-in; the other keys are set in the file.
 */
export const WEB = {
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
    /**
     * The one address it listens on, a loopback or a Tailscale one
     * (`webHost.ts`); unset, the loopback and the machine's Tailscale
     * addresses as they come and go (`main/web/webAddresses.ts`).
     */
    host: setting(
      { type: "string" },
      {
        refused: notWebHost,
        rule: (host) => (isWebHost(host) ? undefined : notWebHost(host)),
        permission: {
          closed: () => WEB_HOST_CLOSED,
          said: "読み取れないあいだは、このマシンの中（ループバック）だけで待ち受けます。",
          unset:
            "ループバックとこのマシンの Tailscale のアドレスで待ち受けます",
        },
        means: `待ち受けるアドレスを 1 つに固定する。なし: ループバックとこのマシンの Tailscale のアドレス（${TAILSCALE_RANGES.join(" と ")}）だけで待ち受け、Tailscale の接続や切断、アドレスの変更に数秒で追従する。ループバック（"127.0.0.1"）ならこのマシンの中だけ（\`tailscale serve\` でだけ tailnet に出すとき）。書けるのはループバックと Tailscale のアドレスだけで、それより広いもの（"0.0.0.0"、LAN のアドレスなど）とホスト名は断る。`,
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
    /**
     * The address the QR code opens on the phone
     * (`https://<machine>.<tailnet>.ts.net` behind `tailscale serve`);
     * unset, or empty in the file: the Tailscale address it listens on.
     */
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
