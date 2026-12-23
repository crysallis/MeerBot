const { isoDate, addDays, weekStartOf } = require('./duelWeeks');

// Port of the miner's guild_duel_period_key (Monday of the current week minus 7 days, UTC) · keep the two in sync.
function guildDuelPeriodKey(now = new Date()) {
	return addDays(weekStartOf(isoDate(now)), -7);
}

module.exports = { guildDuelPeriodKey };
