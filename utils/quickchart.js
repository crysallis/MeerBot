// Returns a short chart URL, or null when QuickChart is down or rejects the chart.
async function createChartUrl(body, fetchImpl = fetch) {
    try {
        const res = await fetchImpl('https://quickchart.io/chart/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!res.ok) {
            console.error(`[QuickChart] ${res.status} ${res.statusText}`);
            return null;
        }
        const json = await res.json();
        return typeof json.url === 'string' ? json.url : null;
    } catch (err) {
        console.error('[QuickChart] Request failed:', err.message);
        return null;
    }
}

module.exports = { createChartUrl };
