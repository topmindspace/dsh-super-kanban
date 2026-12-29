// Shared with local transcript workers. No application credentials or model
// client are available to these rules.
const { turnInsight, historyInsight, commitmentFacts, parsePasted, looksLikeLog, pastedHistory, earlierFields, stepKey, reviewAdditions, INSIGHT_SECRET, INSIGHT_UNSAFE, insightSource, sessionInsightText, sessionInsight, modelWording, refineSessionInsight, isActiveSession, replySignals, isPortableEcho } = createSessionInsights(t);
