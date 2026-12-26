# Research Library MVP

Local Instagram research dashboard. Open **http://127.0.0.1:5199/** while the server is running. Start it later with **Start Research Library.cmd**. No install is needed.

The deadline is Sunday, October 25, 2026, for a Monday, October 26 presentation. See [MVP audit](docs/MVP_AUDIT.md) and [presentation verification](docs/MVP_PRESENTATION.md) for current evidence; older documents describe earlier development snapshots.

## Three sections

1. **My library** — import both saved JSON/HTML files, filter collections, add links, connect the separate Instagram browser, and start/pause the existing three-video batch. One video runs at a time. Importing never starts processing. Counts include preserved earlier imports.
2. **Research results** — each saved result answers What is this?, Why is it useful?, and What can I do with it? **Show more** retains the transcript, OCR, visual observations if present, claims, sources, recommendations and review decisions. AI usage and estimated costs remain available.
3. **Project ideas** — suggestions for Pennywise, Personafy, Tech, Dev Squad AI and Sims 4 Upgrades. Useful unmatched ideas remain in New ideas. These are recommendations only; no target project is changed.

## What is connected

- Official export importer, normalized post identity, deduplication, local SQLite history and resumable queue.
- Existing Cobalt, optional existing yt-dlp, public browser capture, then the Research Agent's separate signed-in profile where needed. No Instagram browser-extension implementation is present in this repository.
- Existing FFmpeg/ffprobe, local Whisper tiny.en (two CPU threads), Windows speech fallback and Windows OCR. A failed OCR frame no longer stops later frames being checked.
- Existing free evidence-based analysis, optional LM Studio vision adapter and DeepSeek adapter. DeepSeek gets text only, except for "silent" posts with too little text, where up to six sampled frames are sent as images (see [DeepSeek](docs/DEEPSEEK.md)). Keys remain server-side in ignored .env.

Speech transcription, OCR and general visual reasoning are different capabilities. Speech and OCR have actual extraction tests. The existing local vision adapter passed an unlabeled-shapes check and a real one-frame inference test; this does not establish whole-video accuracy. The dashboard states this honestly. Claims remain NOT VERIFIED, and partial results remain Needs research.

## Safety and limits

No paid calls are authorized for the current acceptance work. The current free test harness never imports the paid adapter. Existing DeepSeek behavior and its approval guard are preserved.

Processing uses owned temporary directories and removes recordings, frames, audio and browser playback cache after each attempt. Source limits remain 80 MiB, 180 seconds, six sampled frames, and a six-minute overall timeout. Playback recording is limited to 90 seconds; partial recordings are rejected. Browser buffering can exceed the final 80 MiB acceptance cap, so one worker is enforced. Capture attempts have polite delays and a daily ceiling.

Imported metadata, research and history remain under ignored .research-data/library.sqlite. Reimport does not erase earlier records or research. A private consistent pre-MVP database backup was created before changes. No export, browser profile, API key or database is committed.

## Verification commands

- `npm test` — automated tests using stand-in services; no paid calls.
- `npm run test:media` — four synthetic FFmpeg scenarios, including streaming-WebM normalization and cleanup.
- `node scripts/native-pipeline-smoke.mjs` — actual Windows/Whisper/OCR extraction of a known synthetic clip.
- `node --use-system-ca --use-env-proxy scripts/mvp-real-acceptance.mjs` — fresh real capture of the owner-supplied Instagram post in an isolated test database, local extraction and free analysis, protected HTTP dashboard checks, cleanup and production-data preservation. No paid provider is used.
- `npm run doctor` — installed tooling, local service reachability and memory headroom.

The full Instagram export remains in Downloads. The CLI importer can read its two JSON entries directly from a ZIP in memory using the existing Windows runtime; the dashboard accepts extracted JSON/HTML files. See [import correction](docs/IMPORT_CORRECTION.md) for the confirmed counts.

General visual-model accuracy across clips and independent semantic fact verification remain unverified. Do not describe this MVP as fully autonomous or claim word-perfect transcription. To test existing local vision as well, add `--vision` to the real acceptance command. It stages capture and speech first, loads the installed model for one sampled frame, and unloads afterward; it is slower and memory-sensitive. An Instagram post may also require manual login, be deleted or fail on the presentation day; use the preserved real result as the fallback demonstration.

## Gemini video step

Gemini watches the real video and describes it. DeepSeek then sorts the post using that description, into your existing projects or New ideas. If it is not sure, the post is marked Needs Review.

1. On a new computer, run `npm install` once in this folder.
2. Make a free key at https://aistudio.google.com/apikey, in a Google project **without billing**. Google may use free-tier content to improve its products.
3. Open the `.env` file in this folder and add `GEMINI_API_KEY=` followed by the key. `GEMINI_MODEL` is optional (default `gemini-3.8-flash`). If that model is overloaded, `gemini-3.6-flash` is used for that video; the next video tries the first model again. `GEMINI_FALLBACK_MODEL` changes the second model, or `off` switches it off. Restart the tool.
4. In My library, under Analysis options, choose **DeepSeek for every post**, then Start. The price is shown first. Free local analysis does not use Gemini.

- Each description is saved, so a video is never sent twice. The copy uploaded to Google is deleted straight after.
- Slideshows and photo posts are analyzed too: every picture and video in the post is looked at.
- When a Gemini model is busy or used up for today, the next free one is tried (`GEMINI_MORE_MODELS`). After that a vision model on this computer (LM Studio, `qwen3-vl-4b-instruct`) looks at pictures from the post and describes them for DeepSeek. The post says which one was used.
- If the graphics card is busy too, for example with Personafy, the post goes back in the queue and the batch says why.
- To re-sort finished posts, tick **Re-sort finished posts with Gemini** as well. Nothing is re-sorted unless you tick it. A post keeps its old result until the new one is ready.
- To compare old and new results without changing any post: `node --use-system-ca scripts/gemini-trial.mjs --yes <post codes>` (up to five).

## Sent posts leave the Research Agent

- A post sent to Personafy or CoachLab leaves every list here. Find it under **Research Results > Sent posts**, where **Bring back** shows it again. The copy that was sent is not removed.
- Every project section has tick boxes, **Send selected to Personafy** and **Send selected to CoachLab**.
- Fighting and workout posts go to CoachLab by themselves, about a minute after they are analyzed: posts matched to Martial Arts and Fitness, posts DeepSeek says belong in CoachLab, and posts saved in the collections bjj, counters and combos, and workouts. The switch is in Research Results, above "Suggested for CoachLab".
- A send that fails stays visible with its reason. CoachLab sends are tried again after an hour. **Hide this post** removes one that can never be sent.
- Posts picked for Personafy while a batch runs wait in line and go when it ends, with 20 seconds between posts.
- CoachLab needs COACHLAB_URL and COACHLAB_IMPORT_TOKEN in the private .env file. The tool reads them itself, so it does not matter which launcher starts it.

## Progress bars

While anything is being analyzed or sent, a small card stays in the bottom corner of every page: the whole batch, each video with its current step, and each send, from 0 to 100. A sent post is confirmed with a green tick. Within a step the bar is an estimate based on how long that step usually takes; the steps and the counts are real. Click the heading to fold the card away.
