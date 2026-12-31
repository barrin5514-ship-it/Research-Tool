# BMAD implementation plan — Instagram verification

Approved by Bolo. As a reviewer, I want missing thumbnails restored without visiting every post. As an operator, I need visible progress, reversible decisions and automatic follow-up without analysis charges.

Done when
- [x] src/post-checks.mjs, src/availability.mjs, src/grid-previews.mjs and the browser use exact Saved links, signed-in media, public embeds and trusted creator evidence. Warnings pause work.
- [x] src/store.mjs, src/reference-handoff.mjs and src/server.mjs persist day 1, 3 and 7 checks, hide private and persistently unavailable posts, allow recovery and reserve automatic Trash for two removal notices.
- [x] public dashboard shows progress, next checks, restore and stop. Tests cover failures and decisions.
- [x] Save checks under docs and verify the persisted pause after restart.
- [ ] Finish the 40 remaining checks once Instagram access is restored.

## Progress

The initial Saved scan and 142 of 182 checks completed. Instagram raised an access warning during a public preview request. The dashboard retained the remaining 40 after restart and pauses automatic checks until resumed. Use Resume 40 remaining checks after the restriction clears. No confirmed removals or new covers. The 142 follow-ups have stored deadlines. Day 3 and day 7 decisions have been tested with a simulated clock only.

npm run check passed 557 tests. npm run test:media passed four checks.
