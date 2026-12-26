# Member page, Discord links, shareable URLs (Phase 7) · design

Phase 7 of `docs/superpowers/plans/2026-12-25-improvements.md` (review items E1, E3, E4, E5). E2 (Horn Rally tab) was dropped by Daniel: Horn Rally is a temporary event, so nothing new is built for it, on a tab or on the member page.

## Why

The stats site gets a handful of logins a month. Nothing on it is about one person, and nothing in Discord points to it. A page that shows a member their own progress, and how they compare with the guild's best, gives them a reason to visit; links from Discord get them there.

The site is a RiffRaff site that the whole alliance may look at (Daniel: "this whole thing is just riffraff but I let anyone in our alliance look"). Login stays as it is: Discord OAuth, RiffRaff and Black Bulls roles (`stats/auth.js`).

## Goals

1. **Member page** · one RKF RiffRaff member's dashboard: the same sections as `/member` in Discord, with history, each compared with the guild's top 10.
2. **My Stats** · a header button that opens the logged-in member's own page.
3. **Links from Discord** · a "Full stats" link button on `/member`, a link line on the weekly summary post.
4. **Shareable URLs** · the open tab and its filters live in the URL hash, so a pasted link opens the same view.
5. **Theme Preview** off the tab bar, back with `?preview`.

## Non-goals and anti-goals

- No Horn Rally anywhere new (not a tab, not a card).
- No "expectations" content (thresholds, flags, low-activity notes) now. The layout must leave room for a card or tile later, but nothing is built for it.
- Never show leadership-only data: notes, warnings, check-ins, AFK reasons, anything from `member_notes`, `member_warnings`, `warning_log`, `member_checkin_dms`.
- No pages for anyone outside RKF RiffRaff. Black Bulls are not in the scan data, are in no chart, and get no page.
- No change to who can log in.

## Who sees what

| Visitor | Overall tabs | Member pages (picker) | My Stats button |
|---|---|---|---|
| Current RiffRaff member, Discord linked | yes | yes, any RiffRaff member | yes, opens their page |
| Current RiffRaff member, not linked | yes | yes | no |
| Black Bulls member | yes | yes, any RiffRaff member | no |

"Current RiffRaff member" means `members.active = 1` (the roster scan only covers RiffRaff). The login already stores `req.session.memberId` from `members.discord_id` with `active = 1`, and `/auth/me` returns it: My Stats shows when `memberId` is set. Former members cannot log in (they lose the guild role), so they need no handling; their history stays in the DB but the picker lists active members only.

## The page (layout A, "dashboard", picked by Daniel over a table-first layout)

```
MeerBot Stats   Overview · Power · ... · Guild Duel · Member      [My Stats]
┌──────────────────────────────────────────────────────────────┐
│ 👤 <name>   <warband> · linked/not linked · first seen <date> │ [member ▾] [season ▾]
│ [Power 48.2M · #12] [Season growth +3.1M] [Last active] [AFK] │
│ ┌ Power over time ───────┐ ┌ Guild Duel crests / week ──┐    │
│ │ member ── top-10 avg ┄ │ │ member ── top-10 avg ┄     │    │
│ ┌ Guild Duel damage ─────┐ ┌ Dream Realm, per boss ─────┐    │
│ ┌ Arena · Supreme Arena ─┐ ┌ AFK Stages · Lab · Honor ──┐    │
└──────────────────────────────────────────────────────────────┘
```

- **Header tiles:** combat power with guild power rank, season growth, last active, AFK now (yes/no plus return date if set, as `/member` shows; no reason text).
- **History cards**, a chart of the member's history with the top-10 line dashed: power over time (per snapshot); Guild Duel crests per week; Guild Duel damage per week; Dream Realm rank per boss (per scan date); Supreme Arena rank (per period).
- **Rankings card** (current values only, Daniel's call: "history on those isn't valuable to anything"): Arena, Honor Duel and Arcane Lab keep one row per member overwritten each scan (`member_id` is the primary key), and AFK Stages one row per season phase, so there is no history to chart. The card shows the member's latest rank in each next to the guild's current top-10 average rank; "not ranked" when the member has no row (coverage is thin: 29 Arena, 19 Honor Duel, 13 Arcane Lab of 87 active, 2026-12-26). AFK Stages shows the latest phase and progress as `/member` does. The season picker does not apply to this card. No miner schema change.
- **Top 10** means the guild's top 10 on that chart at each point: average power of the 10 highest-power active members per snapshot; average crests (and damage) of the week's top 10; for Supreme Arena and Dream Realm, where lower is better, the average rank of the guild's best 10 in that period or scan date. Members are compared with whoever was in the guild at that point.
- **Season picker**, defaulting to the current season, as on the other tabs. "Season growth" and the history cards follow it. `ally_seasons` has no date range, so a season's window for the week- and date-keyed tables is the span of that season's `member_snapshots` scan dates (`season_id`).
- **Picker** lists active members by in-game name (`members.ingame_name`, the same names autocomplete uses).
- A grid of cards, so a future "expectations" card drops in without a redesign.
- Uses the site's DaisyUI conventions (`base-200` page, `base-100` cards, `base-300` borders) and the in-place chart recolor on theme change.

## Approach (A, picked by Daniel)

**A member view inside the existing stats single-page app, fed by one new endpoint.**

- A "Member" view in `stats/src` alongside the tabs, opened by `#member/<name>`.
- `GET /api/member/:id` (behind `auth.requireMember` like every `/api` route) returns everything for one member: header tiles, each card's series, and the top-10 series computed on the server. Where `/member` already has the query (`utils/guildDuelRows.js`, `utils/members.js`, `utils/duelWeeks.js`), reuse it so the two never disagree; queries that only `slash-commands/member.js` has inline move into a shared util both use.
- Unknown or inactive member id returns 404; the page shows "No stats for that member".

Considered and rejected: a separate `/member/<name>` page (duplicates header, themes and chart setup, drifts from the tabs); computing everything in the browser from the existing all-member endpoints (every visit downloads everyone's data, and the top-10 logic cannot be shared with the bot or tested with it).

## Links from Discord

- **`/member`:** a link button ("Full stats") under the embed, URL `https://<STATS_PUBLIC_HOST>/#member/<url-encoded in-game name>`. No button when `STATS_PUBLIC_HOST` is blank (it is set in production, as a bare host). Works with the reply's existing visibility and auto-delete behaviour.
- **Weekly summary** (`utils/handlers/weeklySummary.js`): one line with the site link, same blank rule.
- `/guild` unchanged.

## Shareable URLs

- Hash form: `#<tab>` or `#<tab>?<filters>`, e.g. `#power?season=4&warband=RiffRaff`, `#member/<name>?season=4`.
- Switching tab or filter updates the hash with `history.replaceState` (no history entry per click). Loading a URL with a hash opens that tab and applies the filters; unknown values are ignored and the tab's default used.
- Covers every tab's existing selectors (season, warband, member pickers, Dream Realm boss/date and similar).
- A member link uses the in-game name, so links read well in Discord. Names can contain `_` and non-ASCII characters: URL-encode, and match exactly (`COLLATE NOCASE`, never `LIKE`).

## Theme Preview

Hidden from the tab bar unless the page URL has `?preview` (query string, not hash). The tab content stays as it is.

## Constraints

- Stats charts update in place on theme recolor; destroying and recreating throws.
- CSP blocks inline handlers: `addEventListener` only.
- Vite bundles cannot import source-tree CJS; shared maths lives on the server, or as a copy held equal by a parity test (as `formatDamage`).
- Tests must pass on the schema-only CI database (no real rows): the endpoint and shared utils are tested on fixtures with isolated keys and exact-id cleanup.
- Rebuild the stats dist and restart `meerbot-stats --update-env`; `/member` and the weekly summary need `meerbot` restarted.
- Docs: README (member-facing: the page, My Stats, the link), help.js for the `/member` button, ARCHITECTURE for the endpoint and hash format.

## Builder check (2026-12-26)

A fresh reviewer read this doc as a builder. One question needed Daniel (the no-history modes, answered above: current values only). Settled from the code: `STATS_PUBLIC_HOST` is a bare host; `/auth/me` already returns `memberId`; season windows come from snapshot dates.

## Left to the builder

Chart types per card, card order, exact tile wording, the endpoint's JSON shape, how hash parsing is organised in `main.js`, and the empty-state wording when a member has no data for a card.
