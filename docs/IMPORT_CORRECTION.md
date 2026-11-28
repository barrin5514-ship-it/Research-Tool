# Import correction verification

The previous run selected the older September unpacked export. This run reads the two saved JSON entries directly in memory from Downloads/instagram-<account>-2026-10-24-<id>.zip. No raw export was copied into the project.

Owner confirmed these expected counts: Tech 153, Pennywise 12, Personafy 7, reference 762. Earlier larger numbers included non-post links. The parser reads all nested dict lists and imports only explicit Instagram /p/ and /reel/ URL fields, not caption, profile or external links. Collection names ignore case and extra spaces. Only Pennywise, Personafy and Tech collection labels influence provider context by default; other collections are organizational data.

This export contains 18 collections and 1,002 unique collection posts. saved_posts.json contains 1,121 unique posts. Combined: 1,129 unique posts.

The per-collection table is kept on this computer only, because it lists private Saved-collection names.

Earlier history is preserved: the cumulative library has 1,187 entries, so its collection counters can exceed the current-export counts above (reference 820, Tech 154 including the earlier synthetic example). No historical records were removed.

Final re-import added 0 duplicate records. Source hash unchanged; previous results/statuses/attempts unchanged; all new posts pending with zero attempts; processing queue paused; no new paid calls.

71 automated tests passed. Tests include nested labeled dict records, alias normalization, repeated groups, empty collections, caption/profile/external URL exclusion, and unrelated collection-label filtering. The 18-collection/1,306-URL stress test uses generated synthetic data, not the real export.
