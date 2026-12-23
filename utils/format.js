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

module.exports = { fmtPower, signedPower };
