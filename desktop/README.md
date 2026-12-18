# Mimus desktop

A Tauri 2 shell around the web app (`https://getmimus.io` by default). It adds a tray icon,
and native meeting reminders.

## Sign-in

The webview appends `MimusDesktop/<version>` to its user agent (`src-tauri/src/user_agent.rs`,
matched by `src/lib/desktop.ts`). Sign-in is email + password, and new accounts and password
resets confirm with a 6-digit emailed code typed into the page, so it all completes inside the
webview. The `mimus://auth/callback` deep link (`src-tauri/src/deeplink.rs`) is no longer used
by sign-in.

## Develop

Linux and WSL need the system packages from https://v2.tauri.app/start/prerequisites/
(`libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libssl-dev`,
`libxdo-dev`, `build-essential`).

```sh
cd desktop && npm ci
MIMUS_URL=http://localhost:3000 npm run dev   # against `next dev`
cd src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
npm run build                                 # installers in src-tauri/target/release/bundle
```

`MIMUS_URL` is read at compile time and defaults to production. The remote capability
(`src-tauri/capabilities/remote-notifications.json`) grants the web app the notification
permissions and nothing else.

## Builds and signing

Pushes and PRs build for production. To test against dev first, run the Desktop workflow by hand
(Actions → Desktop → Run workflow) and pick `https://dev.getmimus.io`. Its artifacts end in
`-dev`. dev.getmimus.io sits behind Vercel's login, so the dev app asks you to sign in to Vercel
once before the Mimus sign-in page.

`.github/workflows/desktop.yml` builds a universal macOS `.dmg` and a Windows `.msi` and NSIS
`.exe` as workflow artifacts. They are unsigned until an Apple Developer ID and a Windows
code-signing certificate are provided. The workflow has the signing env commented out, ready for
them.
