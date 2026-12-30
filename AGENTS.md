# Guide for AI models working on this app

NinjaCtrl Harness is an app for Windows for working with many AI models on your own files. The code for Linux is still here, but GitHub no longer tests or releases it. The person you work for uses it every day, and may be running you inside it right now. Read `README.md` for what it does and `CHANGELOG.md` for how it got here.

## Don't cut off your own job

- **Never run `test/update.mjs` on the person's computer.** It installs an old version over their app, changes its settings and closes it. It is only for GitHub's test machine.
- The same goes for `test/linux.sh` and `test/update-linux.mjs`, which install a package.
- Never close `NinjaCtrl Harness.exe`, or all `node` or `electron` programs. Stop only what you started, by its process id.
- Don't run the installer, and don't touch the app's own data in `%APPDATA%`.
- `npm start` does nothing while the app is open. Give your copy its own data folder first: `$env:HARNESS_DATA = "$env:TEMP\harness-dev"; npm start`. It keeps running until it is closed, so start it in the background and stop it by its process id.
- A new version reaches the person when they press **Restart to update**, which ends running jobs. Say so when you release one.

## How it is built

Electron and plain JavaScript modules. No build step, no framework, few dependencies. Keep it that way.

| Where | What |
| --- | --- |
| `src/main.js`, `src/preload.cjs` | The window, and the list of calls it may make |
| `src/core/harness.js` | Chats, settings, permissions, the loop that runs a job, and the instructions models get |
| `src/core/tools.js`, `web.js`, `files.js`, `zip.js` | Built-in tools and attached files |
| `src/core/providers/` | One file per kind of AI service |
| `src/core/mcp.js`, `setup.js` | MCP servers, and letting a model add them |
| `src/core/github.js`, `programs.js`, `node.js` | Git and GitHub, and own copies of missing programs |
| `src/core/remote.js`, `src/ui/remote.js` | Phone access through a Cloudflare tunnel |
| `src/core/push.js`, `src/ui/notify.js`, `src/ui/sw.js` | Notifications on phones |
| `src/core/saves.js` | Save points, for undoing a whole job. Git stores them in the app's own folder |
| `src/core/balances.js` | What is left with each service, and the low balance warning |
| `src/core/releases.js` | The "Test and release on GitHub" switch: what models are told, and the workflow they set up |
| `src/core/updates.js` | Updates |
| `src/core/linux.js` | What only Linux needs: the path, the keyring and starting with the desktop |
| `src/ui/` | The window. The phone shows the same page |

A new call from the window goes in the list in `main.js`. A phone can only make the calls in `phoneCalls` in `remote.js`. Add one there only if it is safe for someone who has only the phone.

## Keep these true

- Keys are locked with Windows, or with the keyring on Linux, and never reach the window, a phone, a model, a log or a file in plain text.
- File tools can't leave the project folder. Files that look like secrets ask first.
- Text from files, web pages, commands and models is shown as text, never as HTML.
- A phone can't see or change keys, and can't turn on full access.
- Downloaded programs are checked against a known fingerprint.
- Old settings and chats must open in every new version.
- This repository is public. No keys, names, email addresses, private web addresses or paths from someone's computer.

## Look and wording

- Navy and green, light and dark, with the ninja chat bubble as the icon. `build/icon.svg` is the original, and `node build/icons.mjs` makes every size from it. Colours are the variables at the top of `style.css`.
- Calm screens. On a phone (320 to 430 pixels wide) nothing may overlap, scroll sideways or crowd the bottom.
- Short, plain words that someone who doesn't program understands. Say what happened and what to do next.

## Check your work

```powershell
npm ci
npm test
npm install --no-save playwright
npx playwright install chromium
$env:SHOTS = "dist\shots"; New-Item -ItemType Directory -Force $env:SHOTS | Out-Null
node test/window.mjs     # works through the real app with a stand-in for the AI
```

`test/window.mjs` opens its own window with its own data. It clears the clipboard, so say that before you run it. Open the screenshots it leaves in `dist\shots` with `view_picture` and look at every screen you changed, in light, dark and phone size. The person doesn't test for you: they try finished releases, so find the faults first. Add a test for what you change. Never skip or weaken a test to make it pass.

### Let GitHub run the full tests

Do this for every change, before it goes to `main`:

1. Commit it on a new branch and push that. GitHub runs all the tests on Windows and publishes nothing.
2. Get the run's number with `gh run list --commit <full commit id> --json databaseId,status`. Follow it with `gh run watch <number> --exit-status` and a time limit of 900 seconds, and run that again if the time is up.
3. If it fails, read `gh run view <number> --log-failed`, fix the cause and push to the branch again.
4. Merge it into `main` only when everything passes.

The person's computer may have no Git of its own, and then tests that need Git fail there with `git ENOENT`. GitHub's run is the one that counts.

## Release a version

1. Raise `version` in `package.json` and in both places at the top of `package-lock.json`. Use the last number for fixes and the middle one for new features.
2. Add a `## x.y.z` section at the top of `CHANGELOG.md`, or give the `## Unreleased` section that number, in words for the people who use the app. It becomes the release page. Update `README.md`.
3. Read the whole change with `git diff --cached` and check that nothing private is in it.
4. Commit it on a branch and let GitHub run the full tests, as above. When everything passes, merge it into `main` and push. Never force-push.
5. GitHub tests `main` again and publishes the new version only if everything passes. Follow that run the same way.
6. Check that `gh release view` shows the new version before you say it is out.

Every release also carries `build/latest-linux.yml`, unchanged. Version 1.2.0 on Linux looks for it, finds its own version there and stops. Without it, those copies show an error. **Don't remove or change this file, or take it out of the release step.**
