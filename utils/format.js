function fmtPower(val, empty = '·') {
    if (!val) return empty;
    const sign = val < 0 ? '-' : '';
    const abs = Math.abs(val);
    if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
    return `${sign}${(abs / 1_000).toFixed(0)}K`;
}

function signedPower(delta, zero = '+0') {
    if (!delta) return zero;
    return delta > 0 ? `+${fmtPower(delta)}` : fmtPower(delta);
}

// Same rules as stats/src/charts/guildDuelDamage.mjs formatDamage (format.test.js checks they agree).
function formatDamage(damage) {
    if (damage >= 1e9) {
        const b = damage / 1e9;
        if (b >= 100) return `${Math.round(b).toLocaleString('en-US')}B`;
        const shown = Math.round(b * 10) / 10;
        return `${Number.isInteger(shown) ? shown : shown.toFixed(1)}B`;
    }
    return `${Math.round(damage / 1e6)}M`;
}

module.exports = { fmtPower, signedPower, formatDamage };
