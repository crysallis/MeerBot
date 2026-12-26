# Member page, Discord links, shareable URLs · Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A dashboard page per RKF RiffRaff member on the stats site, a My Stats button, "Full stats" link buttons from Discord, tab and filter state in the URL hash, and Theme Preview behind `?preview`.

**Architecture:** A handle-first data module (`utils/memberPage.js`) builds everything one member's page needs, including the top-10 series; `GET /api/member/:id` serves it. The stats single-page app gets a Member tab that renders it as tiles and Chart.js cards, plus a small pure hash-state module that every tab's `<select>` controls read and write. `utils/statsLinks.js` builds site URLs and Discord link buttons from `STATS_PUBLIC_HOST`.

**Tech Stack:** Node 24, better-sqlite3, Express 5, discord.js 14, Vite 8, Chart.js 4, DaisyUI 5, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-26-member-page-design.md`

## Global Constraints

- No Horn Rally anywhere new. No "expectations" content.
- Never read or return `member_notes`, `member_warnings`, `warning_log`, `member_checkin_dms`, or AFK reason text.
- Pages exist only for `members.active = 1 AND pending = 0`; anything else is a 404.
- Top 10 = average of the guild's best 10 on that chart at each point (highest for power, crests, damage; lowest rank for Supreme Arena, Dream Realm, Arena, Honor Duel, Arcane Lab), over whoever has a row at that point; fewer than 10 rows means the average of those present; none means `null`.
- Season window for week- and date-keyed tables = MIN..MAX `snapshots.scraped_at` (date part) of that season's `member_snapshots` rows; a week counts when `period_start` is from `weekStartOf(min)` to `max`.
- Member names: exact `COLLATE NOCASE`, never `LIKE`; URL-encoded in the hash.
- No link button when `STATS_PUBLIC_HOST` is blank. URL form `https://<host>/#member/<encodeURIComponent(name)>`.
- Hash form `#<tab>` or `#<tab>?<params>`, member view `#member/<name>?season=<id>`; written with `history.replaceState`.
- Charts update in place on theme change (keep `chart._recolor`, never destroy and recreate). CSP: `addEventListener` only. Vite cannot import source-tree CJS.
- DaisyUI: `base-200` page, `base-100` cards, `base-300` borders only.
- Tests pass on the schema-only CI DB: data-module tests use in-memory DBs built in the test file (the `utils/warnings.test.js` pattern).

## Review Focus

1. A shared link opened while logged out: after Discord login the visitor lands on the linked view, not the overview (the OAuth redirect drops the hash). Pinned in Task 4 (`rememberHash`/`takeRememberedHash`).
2. Names with `_`, spaces, accents or CJK in `#member/<name>`: round-trip exactly and match case-insensitively. Pinned in Task 4 (`parseHash`/`buildHash`) and Task 5 (name lookup).
3. A member with no data for a card (new joiner, no crests, no Dream Realm): the endpoint returns empty series, the card shows an empty state, nothing throws. Pinned in Task 2.
4. Season ids that match no snapshots, `season` omitted, or a non-number: no filter, no error. Pinned in Task 2 (`seasonWindow`) and Task 3.
5. A hash value that no longer exists (archived warband, old period): ignored, the control keeps its default. Pinned in Task 4 (`pickOption`).

---

### Task 1: Stats links in Discord

**Files:**
- Create: `utils/statsLinks.js`, `utils/statsLinks.test.js`
- Modify: `slash-commands/member.js` (reply components), `utils/handlers/weeklySummary.js` (send components), `slash-commands/help.js` (`/member` description)

**Interfaces:**
- Produces: `statsUrl(hash = '', host = process.env.STATS_PUBLIC_HOST) -> string|null`; `memberStatsUrl(name, host?) -> string|null`; `statsLinkRow(label, url) -> ActionRowBuilder|null` (null when `url` is null).

- [ ] **Step 1: Write the failing tests** (`utils/statsLinks.test.js`)

```js
test('builds the site URL from a bare host', () => {
    assert.equal(statsUrl('', 'stats.example.com'), 'https://stats.example.com/');
    assert.equal(statsUrl('#guildduel', 'stats.example.com'), 'https://stats.example.com/#guildduel');
});
test('no host means no URL', () => {
    assert.equal(statsUrl('', ''), null);
    assert.equal(memberStatsUrl('Crysallis', undefined), null);
});
test('member URL encodes the in-game name', () => {
    assert.equal(memberStatsUrl('Sir_Bob Ø', 'h.io'), 'https://h.io/#member/Sir_Bob%20%C3%98');
});
test('link row is a single link button, or null without a URL', () => {
    const row = statsLinkRow('Full stats', 'https://h.io/').toJSON();
    assert.equal(row.components[0].style, 5);
    assert.equal(row.components[0].url, 'https://h.io/');
    assert.equal(row.components[0].label, 'Full stats');
    assert.equal(statsLinkRow('Full stats', null), null);
});
```

- [ ] **Step 2: Run** `npm test -- utils/statsLinks.test.js`. Expected: FAIL, cannot find module.
- [ ] **Step 3: Implement `utils/statsLinks.js`.** Trim the host and strip any scheme or trailing slash before building.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Wire it in.** `/member`: both reply paths (`editReply` and `reply`) pass `components` with `statsLinkRow('Full stats', memberStatsUrl(current.ingame_name))` when not null. Weekly summary: `channel.send` gets `statsLinkRow('Full stats', statsUrl())` the same way. help.js: the `/member` line mentions the "Full stats" button opening the member's page on the stats site.
- [ ] **Step 6: Run** `npm test`. Expected: all pass.
- [ ] **Step 7: Commit** `feat: Full stats link buttons on /member and the weekly summary`.

### Task 2: Member page data module

**Files:**
- Create: `utils/memberPage.js`, `utils/memberPage.test.js`
- Modify: `slash-commands/member.js` (use `latestRankings` for AFK Stages, Arena, Honor Duel, Arcane Lab, Supreme Arena)

**Interfaces:**
- Produces:
  - `top10Average(values: (number|null)[], { lowerIsBetter = false }) -> number|null`
  - `seasonWindow(h, seasonId: number|null) -> { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' } | null`
  - `latestRankings(h, memberId) -> { arena: number|null, honor: number|null, lab: number|null, supremeArena: number|null, afkStages: {phase, progress, rank}[] }`
  - `memberPageData(h, memberId, { seasonId = null } = {}) -> null | {` `member: { id, name, warband, linked: boolean, firstSeen }`, `tiles: { power, powerRank, growth, lastActive, afk: { now: boolean, until: string|null } }`, `power`, `crests`, `damage`, `supremeArena`: each `{ labels: string[], member: (number|null)[], top10: (number|null)[] }`, `dreamRealm: { boss, labels, member, top10 }[]` (one per boss with any row in the window, boss sort order), `rankings: { arena, honor, lab, afkStages }` each `{ rank: number|null, top10: number|null }` except `afkStages` (the `latestRankings` array) `}`

- [ ] **Step 1: Write the failing tests** on an in-memory DB built in the test file with the columns these queries read (`members`, `warbands`, `snapshots`, `member_snapshots`, `member_afk`, `guild_duel_rankings`, `dream_realm_scores`, `dream_realm_bosses`, `supreme_arena_rankings`, `arena_rankings`, `honor_duel_rankings`, `arcane_lab_rankings`, `afk_stage_rankings`). Names and assertions:
  - `top10Average averages the best ten`: `[1..12]` gives `7.5`; `{lowerIsBetter:true}` gives `5.5`; `[3, null, 5]` gives `4`; `[]` gives `null`.
  - `memberPageData returns null for unknown, inactive and pending members`.
  - `the power series lines up with every snapshot and carries the top-10 average`: 12 members over 2 snapshots; the member missed snapshot 1, so `member` is `[null, X]`; `top10` per snapshot equals the hand-computed mean of the 10 highest.
  - `tiles show latest power, power rank, growth inside the season, last active and AFK without a reason`: `afk` is `{ now: true, until: '2026-12-30' }` when `member_afk` has a return date; the JSON string of the result contains no `reason` key.
  - `a member with no crests, damage or Dream Realm rows gets empty series, not errors`: `crests.member` is all `null`, `dreamRealm` is `[]`, `rankings.arena` is `{ rank: null, top10: null }` when the guild has no Arena rows.
  - `rank modes use the best (lowest) ten`: Supreme Arena `top10` for a period is the mean of the 10 lowest ranks.
  - `seasonWindow is null for null, unknown and empty seasons, and spans the season's snapshot dates otherwise`; `memberPageData` with a season keeps only that window's snapshots, weeks and scan dates.
- [ ] **Step 2: Run** `npm test -- utils/memberPage.test.js`. Expected: FAIL, cannot find module.
- [ ] **Step 3: Implement `utils/memberPage.js`.** Use `weekStartOf` from `utils/duelWeeks.js` for the week window. Crests read `crests IS NOT NULL` rows, damage reads `damage > 0` rows (the `utils/guildDuelRows.js` rules). Power rank = position among active, non-pending members at the latest snapshot by `combat_power_value` descending.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Switch `/member` to `latestRankings`** for the five rank lookups, with its output unchanged.
- [ ] **Step 6: Run** `npm test`. Expected: all pass.
- [ ] **Step 7: Commit** `feat: member page data with top-10 comparisons`.

### Task 3: `GET /api/member/:id`

**Files:**
- Modify: `stats/server.js` (route after `/api/lab`), `stats/server.test.js`

**Interfaces:**
- Consumes: `memberPageData` (Task 2).
- Produces: `GET /api/member/:id?season=<id>` returns 200 with `memberPageData`'s object, 404 `{ error: 'No stats for that member' }` for null, 400 for a non-integer id. `season` that is not a positive integer is treated as omitted.

- [ ] **Step 1: Write the failing test** in `stats/server.test.js`: `the member endpoint needs a login` (GET `/api/member/1` without a session is 401 JSON).
- [ ] **Step 2: Run** `npm test -- stats/server.test.js`. Expected: FAIL, the SPA fallback answers 200 HTML.
- [ ] **Step 3: Add the route** behind the existing `/api` middleware, with the same try/catch and log shape as its neighbours.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: stats member endpoint`.

### Task 4: Hash state, login hand-off, Theme Preview flag

**Files:**
- Create: `stats/src/hashState.mjs`, `stats/src/hashState.test.mjs`
- Modify: `stats/src/main.js` (activate tab from hash, write hash on tab change, bind tab `<select>`s, preview flag, login hand-off), `stats/src/index.html` (preview tab button gets an id)

**Interfaces:**
- Produces (pure, no DOM): `parseHash(hash: string) -> { tab: string|null, member: string|null, params: Record<string,string> }`; `buildHash({ tab, member, params }) -> string`; `pickOption(values: string[], wanted: string|undefined) -> string|null`; `rememberHash(storage, hash)`; `takeRememberedHash(storage) -> string|null` (returns once, then clears). Storage key `meerbot-stats-hash`.
- Produces (main.js): `setHashParams(tab, params)` and `currentHash()` for Task 5.

- [ ] **Step 1: Write the failing tests** (`stats/src/hashState.test.mjs`):

```js
test('parses tab, member and params', () => {
    assert.deepEqual(parseHash('#power?season=4&warband=RiffRaff'), { tab: 'power', member: null, params: { season: '4', warband: 'RiffRaff' } });
    assert.deepEqual(parseHash('#member/Sir_Bob%20%C3%98?season=8'), { tab: 'member', member: 'Sir_Bob Ø', params: { season: '8' } });
    assert.deepEqual(parseHash(''), { tab: null, member: null, params: {} });
});
test('build is the inverse of parse', () => {
    for (const h of ['#power?season=4&warband=RiffRaff', '#member/%E5%BC%A0%E4%B8%89', '#guildduel'])
        assert.equal(buildHash(parseHash(h)), h);
});
test('pickOption ignores values that are not offered', () => {
    assert.equal(pickOption(['', '3', '4'], '4'), '4');
    assert.equal(pickOption(['', '3'], '9'), null);
    assert.equal(pickOption(['a'], undefined), null);
});
test('a remembered hash is returned once', () => {
    const s = new Map(); const storage = { getItem: k => s.get(k) ?? null, setItem: (k, v) => s.set(k, v), removeItem: k => s.delete(k) };
    rememberHash(storage, '#member/X');
    assert.equal(takeRememberedHash(storage), '#member/X');
    assert.equal(takeRememberedHash(storage), null);
});
```

- [ ] **Step 2: Run** `npm test -- stats/src/hashState.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `stats/src/hashState.mjs`.**
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Wire `main.js`.**
  - In `boot()`: on 401, `rememberHash(sessionStorage, location.hash)` before showing the login overlay. On success, `takeRememberedHash` replaces an empty `location.hash`. Then activate `parseHash(location.hash).tab` if it names a tab, else `overview`.
  - `activateTab` writes `#<tab>` (keeping that tab's params) with `history.replaceState`.
  - After a tab's init resolves, every `<select id>` inside `#tab-<name>` takes `pickOption(<its option values>, params[id])`. When that changes its value, dispatch `change`. Each `change` on those selects writes its id and value into the hash.
  - The Theme Preview tab button is hidden unless `new URLSearchParams(location.search).has('preview')`.
- [ ] **Step 6: Build and check by hand** (`npm run build:stats`). See Task 6 Step 2.
- [ ] **Step 7: Commit** `feat: stats tabs and filters in the URL; Theme Preview behind ?preview`.

**Ruling recorded here:** the hash covers each tab's `<select>` controls (season, warband, period, boss, date, the Supreme Arena member select). The multi-member checkbox pickers on Power, Activeness and Guild Duel stay out: each would need its own encoding, and the member page is the per-member link.

### Task 5: Member tab and My Stats

**Files:**
- Create: `stats/src/charts/member.js`
- Modify: `stats/src/index.html` (Member tab button, `#tab-member` section, `#my-stats-btn` in `.header-right`), `stats/src/main.js` (init and route), `stats/src/style.css` (tile and card grid)

**Interfaces:**
- Consumes: `/api/members` (picker: id and `ingame_name`), `/api/seasons`, `/api/member/:id` (Task 3), `parseHash`/`buildHash`/`setHashParams` (Task 4).
- Produces: `initMember(me)` and `showMember(name, seasonId)` exported from `charts/member.js`.

- [ ] **Step 1: Build the view.**
  - The header picker lists active members. A name that matches none (case-insensitive, exact) shows "No stats for that member".
  - The season select defaults to the `active` season.
  - The four tiles are power with `#rank`, growth, last active, and AFK.
  - The history cards are power, crests, damage, Supreme Arena, and Dream Realm (one dataset pair per boss, with a boss select inside the card).
  - Each history card shows the member's line plus a dashed top-10 line. Its empty state reads "No data yet".
  - The Rankings card shows a small table of rank vs top-10 average, with "not ranked" for null, and lists the AFK Stages phases.
  - Charts are created once and updated in place, and define `chart._recolor` like the other tabs.
- [ ] **Step 2: My Stats.** `#my-stats-btn` is shown only when `me.memberId` is set. Clicking it sets the hash to `#member/<me.ingameName>` and activates the Member tab.
- [ ] **Step 3: Routing.** A `#member/<name>` hash opens the Member tab on that name. Changing the picker or the season rewrites the hash.
- [ ] **Step 4: Build** with `npm run build:stats`. Expected: exit 0, no "is not exported" warnings.
- [ ] **Step 5: Commit** `feat: stats member page and My Stats button`.

### Task 6: Docs, check in a browser, release

**Files:**
- Modify: `README.md` (member-facing: member page, My Stats, the Full stats button, shareable links), `ARCHITECTURE.md` (Key Files entries for `utils/memberPage.js`, `utils/statsLinks.js`, `stats/src/hashState.mjs`; the endpoint; hash format), `CLAUDE.md` (file-map lines), `docs/superpowers/plans/2026-12-25-improvements.md` (Phase 7 done note)

- [ ] **Step 1: Run** `npm test`. Expected: all pass. CI repeats this on push.
- [ ] **Step 2: Browser check.**
  - Run `stats/server.js` with `STATS_PORT=3099` against a `VACUUM INTO` copy of `guild.db`, then sign the browser in by writing a session row into the copy's `sessions` table and setting the signed cookie in Playwright. Nothing touches the live DB.
  - Check: overview loads; `#member/<a real name>` renders tiles and cards; the Member picker and season update the hash; `#power?season=<id>` restores the filter on reload; My Stats shows for a session with `memberId` and is hidden without; Theme Preview is hidden, then shown with `?preview`; a theme switch recolors the member charts; no console errors.
- [ ] **Step 3: Docs.** Write the files listed above.
- [ ] **Step 4: Commit and push** `docs: member page`. Restarts: `meerbot-stats --update-env` (server and dist) and `meerbot --update-env` (`/member`, weekly summary).
