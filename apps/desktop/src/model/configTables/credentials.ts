import { grantLabel, EACH_FILL } from "../grants.js";
import { setting, type ConfigTable } from "./declare.js";
import { SOURCES, sourcesRule } from "./secretReferences.js";
import {
  devhubSource,
  SECRETS_PAGE,
  DEVHUB_SOURCE_FORM,
  OP_SOURCE_FORM,
} from "../secretRef.js";

/**
 * The namespace of DevHub's own login entries (`devhub://web/<site>-<n>`),
 * listed by default: where one registered or imported goes.
 */
export const LOGINS_NAMESPACE = "web";

/**
 * `[credentials]` (`docs/secrets.md`, "Logins in the browser"): where the
 * logins an Agent may ask to have filled come from. Nothing is declared per
 * site: a login is any entry of a listed source whose origin matches the
 * page.
 */
export const CREDENTIALS = {
  name: "credentials",
  docs: "docs/secrets.md",
  note: `ブラウザのログイン情報の出どころ。サイトごとには何も書かない: ページのオリジンに合う項目が、ここに並べた出どころから見つかる。DevHub の項目は、${SECRETS_PAGE}で登録する（サイト・ID・メモ・パスワード。パスワードは DevHub の保存先にだけ置く）。エージェントが入力を頼めるのは、ブラウザの許可「${grantLabel("fill_logins")}」があるときだけで、${EACH_FILL}。`,
  keys: {
    /**
     * In the order their logins are offered. `devhub://web` holds the entries
     * registered there, on the Settings page or by `secrets logins add`.
     */
    sources: setting(
      { type: "list", of: { type: "string" } },
      {
        default: [devhubSource(LOGINS_NAMESPACE)],
        rule: sourcesRule,
        means: `ログイン情報を探す出どころ。この順に候補になる。${DEVHUB_SOURCE_FORM} は DevHub の項目のうちその名前空間に参照を置くもの。${OP_SOURCE_FORM}（1Password）はその保管庫のログイン項目で、Web サイトがページに合うもの（ユーザー名が ID、タグがヒント）。読めなかった出どころは、候補を探すときにその理由を言う。`,
        typeNote: SOURCES,
        example: ["devhub://web", "devhub://staging"],
      },
    ),
  },
} as const satisfies ConfigTable;
