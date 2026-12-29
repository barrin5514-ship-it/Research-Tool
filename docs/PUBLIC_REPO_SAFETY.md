# Keeping the public repository safe

This repository is public. Anything committed here can be read, copied and indexed by anyone.

## What stays on the owner's computer

Git ignores all of these:

- `.env` files (only `.env.example`, which has no real values, is tracked)
- `.research-data/`: the library, the hand-off backups and the signed-in browser profile
- `local-private/`: real post codes, saved screenshots and results from real posts
- cookie, session, database, web-recording and key files

Documents write real posts as `POST-01`, `POST-02` and so on. The matching list is in `local-private/post-codes.json`. Folder paths use `<you>` in place of the Windows user name. Do not commit screenshots, photos or videos.

Old one-off scripts read their post codes from `local-private/test-posts.json`.

## Secret scan before every commit

Turn it on once on each computer (each fresh copy of the repository):

```powershell
git config core.hooksPath .githooks
```

It reads only what is about to be committed, and stops the commit when it finds:

- an API key, access token, private key, or a database address with a password
- a browser or Instagram cookie
- any secret value copied from a local `.env` file
- an environment, cookie, session, database, web-recording or key file, or anything from the private folders

If this computer also has a computer-wide pre-commit hook written in Node, it runs after a clean scan. A computer-wide hook that runs `npm run check` runs all the tests, so each commit takes about two minutes.

It names the file, line and kind of problem, and never prints the value. For a made-up example only, add `secret-scan: allow` to that line. That note never excuses a real `.env` value.

Limits: it does not read commit messages or pictures, it cannot recognise every secret format, and `git commit --no-verify` skips it. It does not look for post codes or personal names. `test/repo-privacy.test.mjs` checks for post codes, personal folders and picture files when the tests run.

## Commit email

This repository is set to use the owner's GitHub noreply address. On a fresh copy, set it again before committing.

## Older history

Cleaning the current files does not change earlier commits.
