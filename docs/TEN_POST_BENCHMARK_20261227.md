# Ten-post benchmark, 27 December 2026

The approved run used the next ten waiting posts from All in a separate copy of Research Agent. It used the normal two-slot queue, download spacing, extraction, Gemini fallback chain and DeepSeek sorting. No other project received results. The test copy kept its own statuses. The live spending ledger recorded the calls.

The queue took **523 seconds (8 minutes 43 seconds)** from start until idle, averaging **52.3 seconds per attempt**. Six posts returned usable notes through alternate Gemini models. Four failed before any model request. The app estimated **$0.006616032** for six DeepSeek calls using its configured rates. This excludes any Google charges. The test used the owner's free-tier key and did not inspect billing.

| Post | Outcome | Worker seconds | Gemini choice | Gemini seconds | DeepSeek seconds |
|---|---|---:|---:|---:|---:|
| 1 | Reel summarized | 89.3 | 2 | 52.8 | 4.3 |
| 2 | Photo set classified as a visual reference | 58.3 | 4 | 17.6 | 3.1 |
| 3 | Instagram unavailable | 41.4 | — | — | — |
| 4 | Instagram unavailable | 28.8 | — | — | — |
| 5 | Photo set classified as a visual reference | 63.8 | 4 | 19.3 | 4.3 |
| 6 | Photo set classified as a visual reference | 37.3 | 4 | 4.6 | 3.3 |
| 7 | Instagram unavailable | 39.8 | — | — | — |
| 8 | Reel summarized | 63.5 | 5 | 26.3 | 4.4 |
| 9 | Reel summarized | 53.2 | 5 | 13.2 | 3.2 |
| 10 | Instagram unavailable | 36.9 | — | — | — |

Worker times include the individual attempt after assignment. Downloads can overlap analysis. Queue pacing between assignments also contributes to elapsed time. The Gemini choice is the position in the configured order, starting at 1. The run confirmed the serving model for each successful post. It did not retain the exact first-model failure reasons. No primary-model result was used.

The three reel summaries remained unverified. The three visual references were marked skipped after sorting. No automatic handoff was started.

## Separate local fallback check

The live run never exhausted all Gemini options. In a separate replay, the processor received a simulated Gemini daily-limit error for post 2. The real Qwen model processed its retained pictures locally and passed usable notes to a test receiver in 27.845 seconds including setup. This replay made no external model calls. It is excluded from the 523-second result.

## Missing images

Two redirected handoffs and three sampled missing covers showed Instagram's unavailable-page message. The two handoffs changed location, while the three other posts stayed at the requested link. The same browser returned a cover and two media items for a working control. This evidence cannot distinguish deletion from access restrictions. There were no exact local backup or retained media matches for the remaining 277. The sample does not establish why every remaining cover is missing.
