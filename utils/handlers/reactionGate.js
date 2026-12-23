// Every reaction in the server reaches messageReactionAdd. Each handler's claims() is a
// cheap check on fields a partial reaction already carries (message id, channel id), so
// an unrelated reaction costs no REST call. The partial is fetched once, and only when
// some handler claims it.
async function dispatchReaction(reaction, user, handlers, log = console) {
    const claimed = handlers.filter(h => {
        try {
            return h.claims(reaction);
        } catch (err) {
            log.error(`[${h.name}] Reaction claim check failed:`, err);
            return false;
        }
    });
    if (!claimed.length) return [];

    if (reaction.partial) {
        try {
            await reaction.fetch();
        } catch (err) {
            log.error('[Reactions] Failed to fetch partial reaction:', err.message);
            return [];
        }
    }

    await Promise.all(claimed.map(h =>
        Promise.resolve()
            .then(() => h.run(reaction, user))
            .catch(err => log.error(`[${h.name}] Unhandled error:`, err))
    ));
    return claimed.map(h => h.name);
}

module.exports = { dispatchReaction };
