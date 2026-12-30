/**
 * What DevHub says of ssh, a sentence a fact (`docs/secrets.md`, "SSH"): the
 * settings' notes to the person, the skill and the commands' cards to an Agent,
 * and the refusals take each from here.
 */

import { sshOrigin } from "./sshLogin.js";

/** The agent DevHub itself was started with. */
export const STARTED_WITH_AGENT = "DevHub を起動したときの SSH_AUTH_SOCK";
export const HOSTS_AGENT = "~/.ssh/config のそのホストの IdentityAgent";
/** For the keys that are not DevHub's (`sshAgent.ts`). */
export const AGENT_CHOSEN = `どの ssh-agent を使うかは ssh の設定が決める: ${HOSTS_AGENT}、なければ ${STARTED_WITH_AGENT}`;

export const SSH_ORIGIN = sshOrigin("<ホスト>");
export const PASSWORD_IS_A_LOGIN = `パスワードは [credentials] sources のログイン情報（オリジン ${SSH_ORIGIN}）`;
/** Ssh cannot be told from another asker. */
export const PASSWORD_NOT_KEPT = "パスワードの承認は覚えない";

export const PASSPHRASE_KEPT = "DevHub はパスフレーズを ssh にも誰にも渡さない";
export const SIGNED_BY_DEVHUB =
  "ssh はパスフレーズを聞かず、SSH_AUTH_SOCK の DevHub のエージェントがこの鍵で署名する";

export const SSH_IS_SET_UP = "エージェントの ssh には DevHub が設定済み";
export const NOTHING_WITHOUT_GRANT =
  "許可がなければ、エージェントの ssh には何も渡さない";
