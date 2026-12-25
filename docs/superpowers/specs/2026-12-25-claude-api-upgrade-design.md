# Claude API upgrade (Phase 4: C1, C2, C3)

Improvement review items C1 to C3 (`docs/superpowers/specs/2026-12-25-improvement-review.md`). Cost is not the reason (about $0.25 a month). The reasons are model age and fewer bad replies. The commit list is in the improvements plan, Phase 4.

## What changes

- **SDK `@anthropic-ai/sdk` 0.100 to 1.x.** This moves every call to API version `2026-10-21`. The bot hits none of that version's breaking changes:
  - no sampling parameters;
  - no document or citation blocks;
  - no Admin API;
  - one credential (`ANTHROPIC_API_KEY`), with no proxy;
  - no compaction, Text Completions or Models calls.

  The 1.x license is Apache 2.0 (it was MIT).
- **Models.**
  - `MODELS.fast` moves from `claude-haiku-4-5` to `claude-haiku-5-5` (relay, Ask, OG message).
  - `MODELS.writer` moves from `claude-sonnet-4-6` to `claude-sonnet-5-6` (newsletter).

  Both new models think adaptively by default (only Sonnet 5.6 cannot turn it off), and thinking counts against `max_tokens`. Haiku 5.5's tokenizer reads the same text as about 30% more tokens.
- **`complete()` gains `effort` and `schema`.**
  - Both go out in `output_config`.
  - It stays on `messages.create` with a raw JSON schema, so there is no zod and the prototype test stubs keep working.
  - It reads the JSON from the last text block.
- **`complete()` rejects bad stops in one place.** It records usage first, then throws on `refusal` (logging the category), `max_tokens`, `schema_enforcement_failed` or an empty reply. Today an empty reply passes silently, so the OG message's hand-written fallback would never run.
- **Per caller:**

| Caller | Model | Effort | `max_tokens` | Output |
|---|---|---|---|---|
| Relay | Haiku 5.5 | low | `outputTokenBudget`, recalibrated with `countTokens` on Cyrillic text, plus a thinking allowance | schema built per call: each target language a required key holding an array of strings |
| Ask | Haiku 5.5 | medium (strict grounding prompt, about 2 calls a month) | 4096 (was 1024) | schema `{reply: string, flagged: boolean}` |
| OG message | Haiku 5.5 | low | 2048 (was 300) | text |
| Newsletter | Sonnet 5.6 | medium | 16000 (was 1500) | text |

- **Cleanup once the live probe passes.**
  - Remove `stripCodeFence`, `jsonObjects`, the `extractJson` scan and the "raw JSON, no code fence" prompt lines.
  - Keep the raw-reply snippet in the parse error, and keep the line-count check, which a schema can't express.

## Failure behaviour (unchanged for members)

- **Relay:** a throw posts the original untranslated text, as today, and the refusal category is logged.
- **Ask:** a throw sends the canned "Something went wrong" line and keeps the exchange out of history, as both paths do today. The path that posted raw model text goes away.
- **OG message:** a throw uses the hand-written fallback.
- **Newsletter:** a throw replies "Claude generation failed".

## Calls made here

- **No server-side `fallbacks` on the newsletter.** It needs the beta endpoint, and a leader can rerun the command. Haiku 5.5 has no fallback at all.
- **Thinking stays adaptive; effort is the lever.** No route sets thinking to `disabled`.
- **Raw JSON schema over `messages.parse()` and zod.**

## Verification

- `npm test`. It stubs the API, so it can't catch a 400, a rejected schema or a cut-off reply.
- **A small billed live probe before the push.** It loads the bot's own `complete()` against a temp copy of the DB, because `utils/claude.js` loads `utils/db` and would otherwise write `claude_usage` rows into the live DB. It uses synthetic text and logs `stop_reason`, output tokens and time for each call:
  - **Relay:** one short line; several lines with mentions and custom emoji; a long Cyrillic post at the most languages. Run one of them twice, because the first use of a schema pays a compile cost.
  - **Ask:** on-topic; off-topic; a Spanish follow-up with history; "what are crests".
  - **One OG message and one newsletter.**
