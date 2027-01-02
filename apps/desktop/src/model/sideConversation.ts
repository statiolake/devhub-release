/** What `/btw` opens (`main/shell/sideConversations.ts`), as the person reads it. */
export const SIDE_NAME = "横の会話";

export const NO_SIDE_OPEN = `${SIDE_NAME}は開いていません。/btw のあとに、聞きたいことを書いてください。`;

const SIDE_ELSEWHERE = "メインの会話で聞いてください。";

export const SIDE_UNSUPPORTED = {
  message: `このエージェントは${SIDE_NAME}に対応していません（ACP の session/fork を持たないため、会話を分岐できません）。${SIDE_ELSEWHERE}`,
  shown: `このエージェントは${SIDE_NAME}に対応していません。${SIDE_ELSEWHERE}`,
};

export const SIDE_NOTHING_YET = `まだ会話がないため、${SIDE_NAME}を開けません。最初のメッセージを送ってから、もう一度 /btw を使ってください。`;
