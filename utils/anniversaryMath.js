function monthsLater(from, n) {
    const total = from.getUTCMonth() + n;
    const year = from.getUTCFullYear() + Math.floor(total / 12);
    const month = total % 12;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, month, Math.min(from.getUTCDate(), lastDay)));
}

function sameUtcDay(a, b) {
    return a.getUTCFullYear() === b.getUTCFullYear()
        && a.getUTCMonth() === b.getUTCMonth()
        && a.getUTCDate() === b.getUTCDate();
}

function isNMonthsLater(from, today, n) {
    return sameUtcDay(monthsLater(from, n), today);
}

const label = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;

function milestoneFor(firstSeenIso, today) {
    const from = new Date(firstSeenIso);
    if (isNaN(from)) return null;
    for (const n of [1, 3, 6]) {
        if (isNMonthsLater(from, today, n)) return label(n, 'month');
    }
    const years = today.getUTCFullYear() - from.getUTCFullYear();
    if (years > 0 && isNMonthsLater(from, today, years * 12)) return label(years, 'year');
    return null;
}

function nextAnniversary(firstSeenIso, fromDate) {
    const from = new Date(firstSeenIso);
    if (isNaN(from)) return null;
    const candidates = [];
    for (const n of [1, 3, 6]) {
        const date = monthsLater(from, n);
        if (date >= fromDate) candidates.push({ date, label: label(n, 'month') });
    }
    for (let years = 1; years <= 100; years++) {
        const date = monthsLater(from, years * 12);
        if (date >= fromDate) {
            candidates.push({ date, label: label(years, 'year') });
            break;
        }
    }
    candidates.sort((a, b) => a.date - b.date);
    return candidates[0] || null;
}

module.exports = { monthsLater, isNMonthsLater, milestoneFor, nextAnniversary };
