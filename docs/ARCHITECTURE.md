# Architecture

Last updated: 2026-11-28. A local dashboard that collects saved Instagram posts, analyzes the ones you choose, and hands chosen media to Personafy.

```mermaid
flowchart LR
    A[Export files or pasted links] --> L[(SQLite library)]
    S[Sync now / auto-sync] -->|new posts and collection names| L
    L --> Q[Batch or single-post run: one video at a time]
    Q --> M[Cobalt, then yt-dlp or browser capture]
    M --> X[FFmpeg frames and audio, local speech and text reading]
    X --> D[DeepSeek analysis]
    D --> L
    L --> U[Local dashboard and your review]
    L --> F[Project plans and claim checks]
    L --> W[Wishlist price tracking]
    L --> C[CoachLab send, only when chosen]
    L --> H[Personafy hand-off]
    S -->|new reference saves, if enabled| H
    H --> O[Media files in the hand-off folder]
```

## Parts

| Area | Main files |
|---|---|
| Web server and dashboard (this computer only, `127.0.0.1:5199`) | `src/server.mjs`, `public/` |
| Library, history and settings | `src/store.mjs` |
| Import and pasted links | `src/importer.mjs` |
| Saved-post sync and Instagram page reading | `src/saved-sync.mjs`, `src/saved-page.mjs` |
| Batches and queue | `src/batches.mjs`, `src/queue.mjs`, `public/batch-preview.mjs` |
| Download, frames, cleanup | `src/processor.mjs`, `src/windows-extraction.mjs`, `src/whisper.mjs` |
| Analysis | `src/deepseek.mjs` (default), `src/research.mjs` (optional local), `src/evidence-research.mjs` |
| Project plans and claim checks | `src/project-apply.mjs`, `src/project-combinations.mjs`, `src/project-rechecks.mjs`, `src/claim-check.mjs` |
| Wishlist | `src/wishlist.mjs`, `src/brave.mjs` |
| Personafy hand-off | `public/handoff-view.mjs`, `src/reference-handoff.mjs`, `src/reference-acquisition.mjs`, `src/instagram-post-data.mjs`, `src/reference-media.mjs` |
| Signed-in browser and Personafy helpers | `src/browser-fallback.mjs`, `src/personafy-capture.mjs` |

## How the main jobs work

**Import.** Export files and pasted links add posts with their collection names. Importing never starts analysis.

**Sync.** **Sync now**, or auto-sync once or twice a day while the server runs, reads Saved → All posts. It stops at the first post already in the library and reads at most 30. If it found new posts, it opens up to 20 named collections and records each collection that contains them. Each collection is read only until the first post that is not new. Collection filters, exclusions and batch-by-collection use those names. Sync never starts analysis. A failed read imports nothing from that sync. Only a login, CAPTCHA, security warning or rate limit turns auto-sync off; after any other problem the next check tries again.

**Batches.** 3, 5, 10 or 25 videos, or one chosen post, run with one download and one analysis at a time: the next video downloads while the current one is analyzed. Instagram requests stay at least 20 seconds apart. Gemini goes first when it is used; Whisper and OCR run only for what it did not give. The time of each step is shown in the last-run view. Excluded collections are skipped. See `docs/DEEPSEEK.md` for what is sent and when frames are included.

**Hand-off.** Real photo and video files go to the hand-off folder, about one post a minute (20 seconds apart for older references). A post is Done only when the files match the item list in Instagram's own data for that post. It runs for posts you pick, when you press Retry, or first during a sync when enabled. The contract is in `docs/PERSONAFY_REFERENCE_HANDOFF.md`.

## Boundaries

- Library data stays under `.research-data` in this project. Hand-off media is written to the separate hand-off folder.
- The dashboard listens on `127.0.0.1`. Changes require a per-run token and a matching local origin. A lock allows one server at a time.
- Other projects are not changed. The tool reads the following from Personafy: three capture files, its database (read-only), its media files (to check them), and top-level file names for project plans.
- CoachLab receives only posts you choose to send.
- Outside services include Instagram, DeepSeek, Brave Search, store pages you confirm for price tracking, CoachLab when configured, and the local Cobalt service.
- Video content is treated as untrusted data. Model output cannot run commands.
- Temporary media is removed after successful analysis. Some failed or reference items keep media for retry. Hand-off media is kept.

## Dependency on Personafy files

`src/personafy-capture.mjs` is the only loader for `browser-capture.ts`, `devtools-browser.ts` and `public-fetch.ts` from `C:\Users\<you>\Documents\ChatGPT\Persona Phi\src\media\`. `RESEARCH_PERSONAFY_MEDIA_DIR` can point elsewhere.

The files are loaded and checked rather than copied. They depend on further Personafy files, including its security-check rules, so a copy would be a second version to keep in step. If a file is missing or no longer provides what is needed, the dashboard still starts. The start-up window and the Instagram status line name the file, and features that need it show the same explanation. Restore the files and restart.

## Lifecycle

A batch freezes its list of posts when it starts. Pausing lets the current video finish. Shutdown cancels work and returns unfinished jobs to waiting. After a crash, interrupted jobs are recovered at the next start. Batches never restart by themselves. Review decisions never change another project.

## Not part of this repository

There is no MCP bridge in this project as of 2026-11-27: no `mcp-server/` folder and no bridge tests.

## Known limits

- Sync and hand-off depend on Instagram's page layout. A layout change can stop them or hide a collection.
- Collection labelling assumes Instagram lists the newest saves first in each collection. If an older post sits above a new one, the new one stays Unassigned. Collections beyond the first 20 are not checked, and the sync message says so. Posts synced before 2026-11-27 are not relabelled.
- Sync stops at the first known post. A reference post imported by the hand-off earlier in the same run counts as known, so new saves listed after it in All posts are not read.
- Nothing runs while the server is stopped, and it does not wake the laptop.
- Personafy's importer uses the handed-off files and downloads from the link only when they cannot be used. It trusts Done and does not re-check a post against Instagram.
- A hand-off depends on the item data inside Instagram's post page. Without it, nothing is accepted.
- A screen recording is used only for a single video whose file could not be downloaded.
- Records marked Done before the 2026-11-28 capture fix are not re-checked until they are sent or retried.
- Analysis can be wrong. Speech and text reading are imperfect, and only sampled frames are seen. Claim checks are limited to the pages found.
- The dashboard loads the whole library at once; a very large library would need paging.
- Import supports known export formats. There is no automatic export discovery, and old posts are not deleted when a later export omits them.
- Local files rely on Windows file permissions. There is no separate encryption or multi-user sign-in.

## Credits

The importer uses MIT-licensed HTML parsing patterns from Instagram Saved Library. See `THIRD_PARTY_NOTICES.md`.
