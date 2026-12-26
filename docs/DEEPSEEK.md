# DeepSeek integration

Last updated: 2026-11-27.

DeepSeek is a separate adapter (`src/deepseek.mjs`). Research requests go only to `https://api.deepseek.com/chat/completions`, with the `deepseek-flash` model, and redirects are refused. The key stays in the ignored server-side `.env`. Cookies and secrets are never put in prompts. The LM Studio adapter and its loopback restriction are separate. Claims stay NOT VERIFIED unless you run a claim check.

## What an analysis sends, and when images are sent

The text sent is bounded: the transcript (up to 12,000 characters), the caption (up to 12,000), up to 30 on-screen text snippets of 400 characters each, the source URL, selected collection names, your project descriptions, and up to eight of your recent destination decisions.

There are two paths. The tool first counts the letters and numbers in the transcript, caption and on-screen text, ignoring links and the placeholder title "Instagram post" or "Instagram video".

| Post | What happens | Images sent? |
|---|---|---|
| 40 or more characters | Text analysis | **No** |
| Fewer than 40, and sampled frames exist ("silent" post) | Frame analysis | **Yes: up to 6 sampled frames**, with the same bounded text |
| Fewer than 40, and no frames | Skipped as not enough content; no analysis call | No |

On the frame path, up to six frames are sent as JPEG data inside the request, at DeepSeek's low-detail setting, each labelled with its time in the video. Frames over 2 MB are left out, so fewer than six may be sent. The full video and audio are never sent. Re-analyzing a saved result supplies no frames, so it never sends images.

## Other DeepSeek calls

Apply-this-project plans, combined plans, project re-checks and claim checks also call DeepSeek. They send text only. Apply plans are made only when you press **Apply this**, after a cost preview. Claim checks also use Brave Search. Hand-off, saved-post sync and caption loading make no AI calls.

## Configuration

`RESEARCH_PROVIDER=deepseek` is the default. Local vision and evidence fallback are optional and off by default. Opening the dashboard does not start processing. Dashboard batches start when you click **Start batch**; there is no spending cap. Running one post or re-analyzing a saved result shows an estimate and asks you to confirm. `RESEARCH_DEEPSEEK_APPROVED` is kept only for old one-off scripts and does not gate dashboard batches.

## Usage and pricing

Provider-reported input, output and cached tokens and conservative estimated costs are recorded before the reply is read, including unusable replies. The private ledger is `.research-data/deepseek-usage.jsonl`. Unknown usage is labelled unknown, not counted as zero.

A failed connection or request is not retried. In **batches and single-post runs**, if DeepSeek replies with content that cannot be used, the same request is sent **once more**. That is a second billed call.

Rates last checked October 24, 2026: `deepseek-flash` peak USD 0.30 per million uncached input tokens, USD 0.006 cached input and USD 1.20 output (https://api-docs.deepseek.com/quick_start/pricing/). They were not re-checked for this update. Estimates are not invoices. An analysis reply is limited to 1200 tokens, and thinking is disabled.

## Batches and spending tracker

Choose 3, 5, 10 (default) or 25 videos and a collection. Videos run one at a time, with at least 20 seconds after each. Progress counts finished attempts, including failures. Time remaining is approximate. **Stop after current video** lets the active one finish and clean up. A DeepSeek error stops the batch. Restarting the server does not resume a batch.

The tracker shows estimated spend and tokens for each batch and over time. **Refresh DeepSeek balance** asks `https://api.deepseek.com/user/balance`. That is an account query, not a model request, and the balance includes other apps using the same account.

## Verification

Automated tests use synthetic jobs and stand-in providers, with no paid calls. The latest full output is in `docs/FULL_TEST_OUTPUT_20261127_HANDOFF_FIXES.txt`. Earlier results from real posts are kept on the owner's computer, not in this public repository.
