# Dev setup: clones outside synced folders

Git clones must not live inside Google Drive (or any file-sync folder).
Drive drops `desktop.ini` files into `.git\refs`, and git then fails with
`fatal: bad object refs/.../desktop.ini`; sync conflicts on packed refs and
objects are worse. The working split:

| Bucket | Syncs via | Lives |
|---|---|---|
| Code | git (push/pull) | `C:\dev\<repo>` on every device |
| Secrets / per-device config | password-manager CLI, or SOPS/age-encrypted files in git | env vars; `.env.example` in repo |
| Gitignored assets (client artwork etc.) | Drive | `D:\My Drive\<Assets>\<project>`, found via env var |

Cross-device continuity comes from git (commit WIP to a branch before
switching machines) or VS Code Remote-SSH over Tailscale into the main PC —
not from syncing a working tree.

## Clone migration checklist

Per repo, in order. Nothing is deleted until the new clone is verified.

- [ ] In the old (Drive) clone: `git status` — commit or stash anything
      uncommitted; `git stash list`; check for unpushed commits
      (`git log --branches --not --remotes --oneline`).
- [ ] Push everything you want to keep (`git push --all` covers branches;
      stashes do not travel — apply or export them first).
- [ ] Fresh clone outside Drive: `git clone <url> C:\dev\<repo>`.
- [ ] In the new clone: `git status` clean, expected branches present,
      run the test suite / smoke command.
- [ ] Move gitignored files: secrets to the vault (or recreate from
      `.env.example`), assets to the Drive assets folder; set the env vars
      the project expects (Rhenium: `RHENIUM_ASSETS`).
- [ ] Update shortcuts, VS Code workspaces, scheduled tasks, and `.bat`
      paths that pointed at the Drive clone.
- [ ] Only now delete the Drive clone. Keep Drive for documents,
      deliverables, and asset folders — never `.git`.

## Quick repairs

- `fatal: bad object refs/.../desktop.ini` — a `desktop.ini` (hidden+system)
  landed in `.git`. Remove all of them (note `-Force` on both cmdlets;
  without it, hidden files are skipped):

  ```powershell
  Get-ChildItem .git -Recurse -Force -Filter desktop.ini | Remove-Item -Force
  git fetch origin
  ```

- Stop `desktop.ini` showing as untracked noise anywhere:
  `git config --global core.excludesFile %USERPROFILE%\.gitignore_global`
  with `desktop.ini` in that file. (This does not protect `.git` internals —
  only moving the clone does.)

## Rhenium specifics

- Assets env var: `RHENIUM_ASSETS` (see `polaroid-reel/README.md`).
  Expected layout: `background.png`, `template2\polaroid.png`,
  `template2\camera.png`, `template2\desk.jpg`, `template2\end_card.png`.
  `DancingScript.ttf` is committed in-repo and resolves either way.
- The Studio (`studio.py`) honours the same variable for its defaults.
- Per-device Python envs stay per-device (`setup.bat`); models cache under
  `%USERPROFILE%\.accurova-rhenium\models` — re-download per machine, or
  point `HOME`-relative caches at a synced folder only if it has no `.git`.
