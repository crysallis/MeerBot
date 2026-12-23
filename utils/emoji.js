// Discord does not echo VS15/VS16 consistently, so '⚔️' and '⚔' must compare equal.
const VARIATION_SELECTORS = /[\u{FE0E}\u{FE0F}]/gu;

function stripVariationSelectors(str) {
    return typeof str === 'string' ? str.replace(VARIATION_SELECTORS, '') : str;
}

// reactions.cache is keyed by the exact emoji string, so cache.get() misses a VS16 mismatch
// and silently reads as no votes.
function findPollReaction(reactionsCache, emoji) {
    const target = stripVariationSelectors(emoji);
    return reactionsCache.find(r => stripVariationSelectors(r.emoji.name) === target);
}

module.exports = { stripVariationSelectors, findPollReaction };
