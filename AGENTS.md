<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Release version policy

- For each user-facing release published to GitHub, update the application version before the final build and commit. Choose the highest applicable change level across the release, and bump once for that release rather than for every intermediate commit.
- PATCH (`1.1.0` → `1.1.1`): bug fixes, wording, alignment, and other small changes that preserve existing behavior and settings compatibility.
- MINOR (`1.1.0` → `1.2.0`): new features that remain compatible with existing settings. Reset the patch number to zero.
- MAJOR (`1.1.0` → `2.0.0`): changes incompatible with existing settings or usage. Reset the minor and patch numbers to zero.
- Documentation-only or development-tool-only changes do not require a version bump unless they affect the shipped application.
- Keep `package.json`, the top-level `package-lock.json` version, and `package-lock.json`'s root package version in sync. Use `npm version patch|minor|major --no-git-tag-version` to update them together. Do not create a tag or GitHub Release unless requested.
- Always display all three version numbers, including a trailing `.0`, in the admin footer. The displayed version is embedded at build time, so validate the final version with a production build.
- Maintain `CHANGELOG.md` for every release. During local work, add changes to the top `다음 업데이트 · 미배포` section. Before publishing, move those changes into a new section with the final package version and the release date in Asia/Seoul. Keep released versions in descending order and preserve all previous entries. The update dialog links to this file on GitHub.
