// The "finished releases" way of working: a model builds, tests and publishes, and the person only tries releases.
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** The GitHub repository a folder belongs to, as owner/name, or null. */
export function repoOf(folder) {
  for (let dir = folder; dir; dir = path.dirname(dir) === dir ? null : path.dirname(dir)) {
    let git = path.join(dir, '.git');
    if (!existsSync(git)) continue;
    try {
      // A second working copy only holds a note of where the real one is.
      if (statSync(git).isFile()) {
        git = path.resolve(dir, /^gitdir: (.+)$/m.exec(readFileSync(git, 'utf8'))[1].trim());
        const shared = path.join(git, 'commondir');
        if (existsSync(shared)) git = path.resolve(git, readFileSync(shared, 'utf8').trim());
      }
      const origin = readFileSync(path.join(git, 'config'), 'utf8').split(/^\s*\[/m).find((part) => /^remote "origin"\]/.test(part));
      const found = /^\s*url\s*=\s*(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w-]+)\/([\w.-]+?)(?:\.git)?\/?\s*$/mi.exec(origin ?? '');
      return found ? `${found[1]}/${found[2]}` : null;
    } catch { return null; }
  }
  return null;
}

/** Joins the instructions of chats whose repository has the switch on. */
export const releaseRules = (repo) => `The person turned on "Test and release on GitHub" for this repository, ${repo}. They want every change delivered as a finished, tested release and don't test for you: they only try releases. When a job changes the program, work this way without being asked:
1. Build it, and add a test for what you changed. Run the tests on this computer. If it has screens, start the program, try the change in it and take screenshots, light, dark and small sizes where they exist. Look at them with view_picture and fix what is wrong before you go on. Give a program you start its own test data, and stop only what you started.
2. Raise the version number, using the last number for fixes and the middle one for new features. Describe the change in CHANGELOG.md in words for the people who use the program.
3. Read the whole change with "git diff" and check that it holds no keys, personal details or other private things. Commit it with the person's Git identity, without naming yourself as an author, and push it to the default branch. Never force-push.
4. GitHub then tests and builds it on a real Windows computer and publishes the release only if everything passes. Get the run's number with "gh run list --commit <full commit id> --json databaseId,status,workflowName"; it can take a few seconds to appear. Follow it with "gh run watch <number> --exit-status" and a time limit of 900 seconds, and run that again if the time is up. If it fails, read "gh run view <number> --log-failed", fix the cause and push again. Never skip, remove or weaken a test to make it pass, and never publish by hand around a failed one.
5. Check with "gh release view" that the new version is there. Only then say it is out, with the link, what is new in it and what you could not test.
If the repository has no workflow that does step 4, call release_recipe and set it up first. If AGENTS.md describes how this project is released, do it that way. Put one request in one release. Answering a question needs no release. If this account can't push to the repository, say so and stop there.`;

const WORKFLOW = `# Tests the program on a real Windows machine and builds it. A new version number on the default branch is also released.
name: Windows
on:
  push:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  build:
    runs-on: windows-2025
    timeout-minutes: 40
    steps:
      - uses: actions/checkout@v5
      # CHANGE: set up the language, for example actions/setup-node@v5 with node-version 24, or actions/setup-dotnet@v5.
      - run: npm ci         # CHANGE: get the dependencies
      - run: npm test       # CHANGE: run every test
      - run: npm run build  # CHANGE: build what people download, into dist
      - name: Try the built program
        run: node test/built.mjs  # CHANGE: start the built program, work through what it does, save screenshots in shots, and exit with an error if anything is wrong
      - if: always()
        uses: actions/upload-artifact@v4
        with: { name: screenshots, path: shots, if-no-files-found: ignore }
      - uses: actions/upload-artifact@v4
        with: { name: app, path: "dist/*.exe", if-no-files-found: error }  # CHANGE: the files people download
  release:
    needs: build
    if: github.ref_name == github.event.repository.default_branch
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    permissions: { contents: write }
    env: { GH_TOKEN: '\${{ github.token }}' }
    steps:
      - uses: actions/checkout@v5
      - uses: actions/download-artifact@v4
        with: { name: app, path: app }
      - run: |
          version=$(node -p "require('./package.json').version")  # CHANGE: read the version from where this project keeps it
          test -n "$version"
          if gh release view "v$version" >/dev/null 2>&1; then echo "v$version is already out"; exit 0; fi
          awk -v h="## $version" '{ sub(/\\r$/, "") } $0 == h { on = 1; next } /^## / { on = 0 } on' CHANGELOG.md > notes.md
          grep -q '[^[:space:]]' notes.md || { echo "CHANGELOG.md says nothing about $version"; exit 1; }
          gh release create "v$version" app/* --target "$GITHUB_SHA" --title "$(basename "$GITHUB_REPOSITORY") $version" --notes-file notes.md
`;

export const RECIPE = `Set this up once for the project:

1. Save the workflow below as .github/workflows/windows.yml and fit every line marked CHANGE to this project. Keep the order: a release may only follow a build job that passed.
2. Write real tests if there are few or none, and a script that starts the built program on Windows and works through what it does. A build that only compiles is not tested.
3. Start CHANGELOG.md with a section for the first version, headed exactly like "## 1.2.3".
4. Write AGENTS.md: how the project is built, tested and released, where things are, and what must not be run or touched on the person's computer. Later chats are told to read it.
5. Keep build results and screenshots out of Git with .gitignore. Never put keys in the repository. If a step needs one, ask the person to add it as a secret in the repository's settings on GitHub.

Tell the person once: Windows test time is free for public repositories, while private ones use up the minutes in their GitHub plan. Anyone can download releases of a public repository. Don't change whether a repository is public.

.github/workflows/windows.yml:

${WORKFLOW}`;

export const RELEASE_TOOLS = [{
  name: 'release_recipe', kind: 'read',
  description: 'Get the steps and the GitHub Actions workflow that test a project on Windows and publish each new version as a release. Use it when a project has no such workflow yet.',
  input_schema: { type: 'object', properties: {}, additionalProperties: false },
  run: () => RECIPE,
}];
