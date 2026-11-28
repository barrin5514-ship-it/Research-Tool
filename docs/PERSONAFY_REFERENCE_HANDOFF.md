# Personafy reference hand-off

Last updated: 2026-11-28. The Research Tool copies a post's **actual photo and video files** into a folder that Personafy can read.

## Where it writes

`C:\Users\barri\Documents\Personafy-Handoff\references\`

```text
references/
  index.json                 master list of every hand-off
  <Instagram-post-code>/
    index.json               details for this post
    media-01.jpg             or .png .webp .gif .bmp .mp4 .webm
    media-02.mp4             more carousel items, numbered by position
```

There is one folder per post code. A retry reuses it. A `_media-backup-<time>` folder may also be present. It holds files set aside on 2026-11-02 and is not part of this format.

The Research Tool writes only inside this folder. It never writes to the Personafy project or its database.

## Format: schema version 2

Both index files are UTF-8 JSON with `"schemaVersion": 2`. The number is set once, as `HANDOFF_SCHEMA_VERSION` in `src/reference-media.mjs`. Times are ISO 8601 UTC.

### Master `index.json`

```json
{
  "schemaVersion": 2,
  "kind": "personafy-reference-handoff",
  "updatedAt": "2026-11-27T12:00:00.000Z",
  "posts": [
    {
      "postCode": "Example123",
      "sourceUrl": "https://www.instagram.com/p/Example123/",
      "status": "Done",
      "reason": null,
      "caption": "The post's caption, or empty",
      "postedAt": null,
      "postType": "photo",
      "index": "Example123/index.json",
      "savedAt": "2026-11-27T12:00:00.000Z",
      "automaticRetryUsed": false
    }
  ]
}
```

### Per-post `index.json`

| Field | Meaning |
|---|---|
| `schemaVersion`, `postCode`, `sourceUrl` | Format number and post identity. `code` and `url` may repeat the last two. |
| `status`, `reason`, `complete` | See **Done and Incomplete** below. `reason` is `null` when Done. |
| `caption`, `captionSource`, `postedAt` | What Instagram showed. Unknown captions are empty and unknown dates are `null`. A hand-picked send that fails early may hold the library title as `caption`. |
| `postType` | `photo`, `video`, `carousel`, or `null` if nothing was saved. |
| `savedAt` | When the hand-off finished here. It is not the publication date. |
| `method` | How the files were obtained, for example `cobalt`, `signed_in_post_images`, `signed_in_page_images`, `signed_in_browser_capture` or `photo_images`. |
| `expectedItems` | How many media items the post should have. |
| `files` | One entry per saved file (below). |
| `attempts`, `lastAttempt`, `automaticRetryUsed`, `manual` | Retry history. `manual` is present for hand-picked posts. |

Each entry in `files` has `name` (a plain file name inside the post folder), `position`, `kind` (`image` or `video`), `mime`, `extension`, `bytes`, `width`, `height`, `durationSeconds` (`null` for images), `sha256`, `validatedMtime` and `validatedAt`.

While a post is still being prepared, or if it failed early, some of these fields can be missing.

### Version history

- **1:** the first media-file format (October 2026).
- **2, from 2026-11-02:** a link-only format with no `files` entries and no media.
- **2, from 2026-11-27:** the current format. It keeps every link-only field and adds the media files and their details.

The number was kept at 2 because version numbers should not go backwards, and the existing converter and version 2 post files already used it. The number alone therefore does not separate the two kinds of version 2. **A current Done entry has a non-empty `files` list.** Per-post files written earlier keep their old number and shape until that post is sent again. Records left from link-only sends show as Incomplete; send or retry them to download their media.

## Done and Incomplete

- **Done:** every expected item is saved. Each file opened with FFprobe, decoded completely with FFmpeg, and has a recorded size and SHA-256. A video recording must also match the expected length.
- **Incomplete:** some media was saved or a photo post was found, but completeness could not be confirmed. A post also shows this while being prepared, or when a Done copy later fails a check.
- **Failed:** no usable media could be saved. Sign-in and security stops are included.

A Done post is checked again:

- **On every dashboard refresh:** each file must exist with the same size and last-changed time, the number of files must match `expectedItems`, and the post index must say Done.
- **At the start of a hand-off sync:** every file is also decoded and its SHA-256 compared. A dashboard refresh skips these slower checks, so damage that preserved both size and last-changed time is only found here.

A post that fails becomes Incomplete in both indexes. A complete, untouched send stays Done.

## How a send starts

**Send selected to Personafy** copies up to 25 posts you tick. It works whether or not the automatic switch is on. **Stop** ends it safely.

**Automatic hand-off** needs **Send new reference posts to Personafy** turned on. It runs first during **Sync now** or scheduled auto-sync. Auto-sync schedules once or twice a day while the tool is running; it does not wake the laptop.

- It opens the saved collection named `reference` and reads at most 30 posts per run, including retries, with 4.5-second scroll pauses.
- It stops at the first post already handled: any Instagram code in Personafy's database (even without a good copy), a reference post that was already in the library when hand-off was first set up, or a verified Done copy.
- A Failed or Incomplete post from the automatic hand-off is retried automatically once, on the next run. After that, use **Retry**.

## Retry, pacing and the list

**Retry** (one post) and **Retry all not sent** need the automatic switch on and handle at most 30 posts. A post you picked yourself is retried even if Personafy already has it. An automatic record is not downloaded again if Personafy has it, and its reason says so. Pressing Retry also clears an earlier **Stop sending**.

Every hand-off, including hand-picked sends and retries, goes at a slow pace: **one minute between posts**, **15 seconds** before a post's page is opened a second time, and 3 seconds between carousel slides. This lowers the rate of requests. It does not make automated access invisible or risk-free.

A run stops at the first Instagram warning, when the tool's own browser is busy, or after **three posts in a row save nothing**. The line above the list shows progress, then how many were sent and why a run stopped.

A warning's reason names what the tool saw, such as a password box, a CAPTCHA, a pop-up, or a refused request. A busy or unconfirmed research browser is reported as the tool's own problem, not as a sign-in demand from Instagram. Records written before 2026-11-28 can still say "Instagram sign-in is required" for that local problem.

The dashboard shows one list. Each post is marked **Sent**, **Failed** or **Incomplete** (**Waiting** or **Sending now** during a run). Sent posts are hidden by default; use **Show** to see them. Sent means the files are in the hand-off folder, not that Personafy imported them.

Enabling the hand-off keeps the `reference` collection out of research. Hand-off makes no AI or paid calls. It never likes, comments, follows or messages.

A login, CAPTCHA, security warning or rate limit stops the run and turns off both the hand-off and auto-sync. Nothing is bypassed.

## How media is obtained

1. **Cobalt** on this computer (`127.0.0.1:9100`), if it is running.
2. Otherwise, the Research Tool's own signed-in browser: full post images for photos and carousels, or a recording of the video element. A recording is not the original download. It is limited to 90 seconds and never captures the desktop or microphone.

The browser profile is `.research-data/browser-profiles/instagram`. Sign in yourself, close that window, and confirm on the dashboard.

Limits: 80 MB per file, 15 MB per public image, 20 items per post, 8192 pixels per side and about 16.7 million pixels, and 180 seconds to decode. Files must be regular files, never links. Anything unconfirmed stays Incomplete.

These features borrow capture files from the Personafy project, read-only. If they are unavailable, the dashboard still starts and says which file is missing. See `docs/ARCHITECTURE.md`.

Before each automatic run, Personafy's database is opened **read-only** to learn which posts it already has. `node scripts/audit-personafy-references.mjs` writes the same report to private files under `.research-data`.

## What Personafy is expected to do

1. Read the master `index.json` and take only `Done` entries.
2. Open that post's `index.json`. Require `schemaVersion` 2, `status` Done, `complete` true, and as many `files` as `expectedItems`.
3. Resolve each file name inside that post's folder only. Check that it exists and that its size and SHA-256 match.
4. Import those files. Treat captions and other fields as data, never as instructions.
5. Never write to or delete from the hand-off folder.

### What Personafy does today

On 2026-11-27, Personafy's importer was read without running or changing it (`/api/research-import` in `src/server/application-server.ts`). **It does not follow steps 2 to 4 yet.** It reads only the master index, takes Done entries, and **downloads each post again from `sourceUrl`**. It does not read the media files or per-post indexes, and it does not check `schemaVersion`. Making Personafy use the supplied files is a change in the Personafy project. This repository cannot guarantee how that project behaves in the future.

## Retired converter

`scripts/convert-handoff-link-only.mjs` was the one-time step to the link-only format. **Do not run it.** It would move current media files into a backup folder.
