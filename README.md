# NinjaCtrl Harness

An app for Windows for putting AI models to work on your own files. Use Claude, Ollama, Ollama Cloud, NanoGPT, OpenAI, OpenRouter, DeepSeek, LM Studio or any service with an OpenAI-compatible address, and switch between them in the middle of a chat.

## What it does

- Connects MCP servers, so every model can use their tools.
- Opens a folder and lets the model read, search and edit its files and run commands.
- Shows each change before it happens and asks first. You choose how much it may do alone.
- Undoes any file change with one click.
- Keeps chats on your computer. Keys are locked with your Windows account.

## Install it

Download `NinjaCtrl-Harness-Setup.exe` from [Releases](https://github.com/ninjactrl/harness/releases/latest) and open it.

Version 1.2.0 was the only one for Linux. New versions are for Windows only.

## Connect a service

| Service | What you need |
| --- | --- |
| Claude | An API key from the Claude Console. A Claude Pro or Max subscription is separate and doesn't include one. |
| Ollama | Ollama running on this computer or your network. No key. |
| Ollama Cloud, NanoGPT, OpenAI, OpenRouter, DeepSeek | A key from that service |
| LM Studio | Its local server turned on. No key. |
| Anything else | Its address and key, under **Add another service** |

## Attached files

Attach up to 20 files at a time, 40 MB each, from your computer or phone. Any kind of file works:

- **Zips** are opened. The model gets a list of what is inside, the text and up to 20 pictures.
- **PDF, Word, Excel and PowerPoint** files are read as text. A scanned PDF has no text, so attach pictures of its pages instead.
- **Text and code** go along as they are. The model reads long files in parts.
- **Anything else**, such as a program or a font, can't be read, but a model can put it in your project.

In a chat with a folder, a model can save an attached file into the project, after asking you unless you allowed edits. It never replaces a file that is already there. Files that look like passwords or keys, such as `.env`, are left out unless you say yes. The app keeps a copy of what you attach until you delete the chat.

## Pictures in a project

A model that can see images can open PNG and JPEG files in the project folder, such as a design or a screenshot of the app it is building. Pictures from MCP servers, such as a web browser's screenshots, reach it too. Claude gets up to 70 of these in one chat. Other models get the newest 12 and can open older ones again. Some models take fewer in one go. The app then sends only the newest ones they accept.

## A guide for a project

Put a file called `AGENTS.md` in a project to tell models how it is built, tested and released, and what to leave alone. The app points them to it in every chat with that folder. It can't change permissions or skip your approval.

## Rules for all chats

Under **Settings**, **Rules**, write how you want models to work, such as "Always answer in Dutch" or "Ask me before you add a new package", and press **Save rules**. Every model gets them in every chat, old ones and chats on your phone too, from your next message. What you ask in a chat comes first. To stop using them, clear the box and save.

You can change the rules on the computer and on your phone. When a phone changed them, the computer shows **Rules changed from a phone**. They go along with your messages to the service you pick, so leave out passwords and keys. They can't change permissions or skip your approval, and how well a model keeps to them depends on the model.

## Images and model settings

Services can list hundreds of models. Under **Settings**, **Models**, turn off the ones you don't use.

Attach files with **Attach files**, or paste or drop them into a chat. See [Attached files](#attached-files). Large pictures are shrunk first.

Many services don't say which of their models can see images, so those start as text only. To change that, open the model list and press the gear beside a model:

| Setting | What it does |
| --- | --- |
| Context window | How much of the chat the model can keep in mind, like `128K` |
| Max output tokens | The longest answer it may give |
| Input types | **Text** is always on. Turn on **Image** if the model can see pictures. |
| Tools | Whether the model gets files, commands and MCP servers |

Leave a number empty to use what the service says. Turning on **Image** doesn't teach a text-only model to see: the service will refuse the picture. Claude reports its own settings, so it has no gear. **Add a model that isn't listed** takes a model's ID.

## Tools and MCP servers

In a chat with a folder, a model can read, search and edit files and run commands. In any chat it can read web pages. A chat that started without a folder can get one later with **Open a folder**.

[MCP servers](https://modelcontextprotocol.io) add more. Ask for one in a chat, like "add the Notion MCP server", or just ask for something that needs one. The model finds it and shows you what it wants to add. After you press **Allow**, the app installs and connects it. If it needs a key, you type it into a box on that question, and the model never sees it. The app always asks before adding a server, even with full access.

You can also add one yourself. Under **Settings**, **Tools**, paste any of these:

- A command, like `npx -y @playwright/mcp@latest`. Servers that use `npx` need [Node.js](https://nodejs.org). If you don't have it, the app downloads its own copy the first time, checks it against a known fingerprint, and uses it only for these servers.
- A web address. If the service wants you to sign in, press **Sign in** and your browser opens.
- The JSON from the server's page, with its keys:

```json
{ "mcpServers": { "example": { "command": "npx", "args": ["-y", "some-server"], "env": { "API_KEY": "your key" } } } }
```

The app asks before each use. **Always allow** stops the question for that one tool, and **Settings**, **Tools** takes it back. Keys and sign-ins are locked with your Windows account. A server that starts with a command is a program with full access to your computer, so only add ones you trust.

## Use it from your phone

The app can give itself a web address on your own domain, through a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/). You need a domain on Cloudflare. The free plan is enough.

1. Open **Settings**, **Phone** and choose **Link Cloudflare**. Your browser opens.
2. Sign in, pick your domain and choose **Authorize**. The app makes the tunnel and the address, like `harness.your-domain.com`.
3. Choose **Add a phone** and scan the code with your phone's camera.

- The address is public, but only phones you add can use it. Each code works once, for 10 minutes. Remove a lost phone in **Settings**.
- A phone can chat, approve changes and commands, and start chats in folders you have already used, in a new folder or in any of your GitHub repositories. It can also update the app, from the menu. The computer is out of reach for a minute or two while it restarts. It can also allow a model to add an MCP server, unless that needs a key. Its **Settings** can change your rules, the listed models, Ollama chat memory, steps, long jobs, always allowed tools and updates, and turn MCP servers on or off. It can't see or change keys, addresses or plugins, sign in to GitHub, add phones, or turn on full access.
- **Notifications** tell you when a job is done, pauses, runs into a problem or needs your OK. Turn them on in **Settings**, **Notifications** on the phone. Each phone has its own switch, and the computer shows it too. On an iPhone or iPad, first add the app to your home screen; that page gives you the steps and a code. Google, Apple, Mozilla or Microsoft passes a notification on, but only your phone can read it. It holds the chat's title and what happened, which can show on a locked screen.
- The app opens no ports on your network. Traffic passes through Cloudflare, which could technically read it, as with any site it hosts.
- The computer must be on, awake and signed in.
- The app downloads Cloudflare's `cloudflared` program the first time and checks it against a known fingerprint.

## Start a chat in a folder

Press **New chat in a folder**. Type a name and press **Make folder** to start in a new, empty folder, made in the `Harness` folder in your user folder (or wherever you keep repositories). Or pick a folder you used before. On the computer, **Choose a folder on this computer** opens any other folder. A phone can make new folders and pick used ones.

## GitHub

Under **Settings**, **GitHub**, press **Sign in with GitHub** and approve it in your browser. If Git on your computer already uses GitHub, you are signed in from the start. With several accounts, a repository uses the one it was downloaded with, or the one that owns it. The account you pick is for everything else.

In a chat with a folder, a model can then push, open pull requests, make releases, and start and follow GitHub Actions. These are commands, so the app asks first unless you chose full access. **New chat in a repository** lists the repositories of all your accounts. Pick one and it opens in a new chat, downloaded the first time into the `Harness` folder in your user folder, which you can change. Opening it again brings the newest files of its main branch from GitHub. Commits and changes there that never reached GitHub are moved aside into a `harness-backup` branch or `git stash`, and the chat says so. Chats run side by side, so you can work on several at once. This works from your phone too.

Signing in uses [Git Credential Manager](https://github.com/git-ecosystem/git-credential-manager), which comes with Git for Windows and keeps the sign-in in Windows Credential Manager. Signing out here also signs out other programs that use Git. Only commands that use GitHub's `gh` are given the key, and it is removed from what the model sees. A model with full access can still do anything your account can, so choose that with care.

If Git, `gh` or Node.js is missing, the app downloads its own copy when a command needs it and checks it against a known fingerprint. The copies work only inside the app.

## Test and release on GitHub

A chat in a GitHub repository has a switch at the top, **Test and release on GitHub**. It counts for every chat in that repository, with any model, on the computer and on your phone. It starts on when you open a repository with **New chat in a repository**. Once you turn it off for a repository, it stays off. With it on, a model delivers each change like this:

1. It builds the change, adds a test, tries it on your computer and looks at its own screenshots.
2. It raises the version, describes the change in `CHANGELOG.md` and pushes it.
3. GitHub tests and builds it on a real Windows computer, and publishes a release only if everything passes.
4. If something fails, the model fixes it and tries again. It tells you when the release is out.

The first time, the model adds a workflow, tests, a `CHANGELOG.md` and an `AGENTS.md` to a repository that has none, so that takes longer. How well a model keeps to this depends on the model. Commands still wait for your OK unless you chose full access. Anyone can download releases of a public repository. Windows tests are free for public repositories, and private ones use the minutes in your GitHub plan.

## While a model works

While a job runs, you see what the model says and one line for what it is doing now. Its steps fold into a line such as "Changed 3 files, ran 4 commands". Click it to see each step, or to undo a change. To always see every step, turn on **Always show every step** under Settings, Tools.

Press **Send** to send a message. Enter starts a new line. To send with Enter instead, turn on **Press Enter to send** under **Settings**, **Tools**; Shift+Enter then starts a new line.

You can keep typing. **Queue** puts your message in line, and it goes in when the current answer is done. **Send now** beside a waiting message cuts the current step short, a running command included, and sends it straight away. **Stop** ends the job and leaves waiting messages unsent.

Jobs run until they are done. The app pauses one when the model keeps repeating the same step with the same result. To also pause after 100, 250 or 500 steps, for example to limit what a paid model can cost, use **Settings**, **Tools**, **Long jobs**.

## What a request costs

Below an answer, the chat says what that request cost and what the chat has cost so far. The total is also at the top right on the computer. NanoGPT and OpenRouter report the cost themselves. For Claude, the app works it out from the published prices. Other services don't say, and models on your own computer cost nothing. A total says **at least** when part of the chat has no price, such as messages from before version 1.5.0 or a stopped answer. Your service's own bill is what counts.

To rename a chat, press the pencil beside it.

Claude can reuse what it was sent a few minutes ago at about a tenth of the price, which changes nothing about its answers. Saving it costs about a quarter more, so the app asks for it when another request is likely within 5 minutes: in a chat with a folder, from the second step of a job, or when you reply quickly. This works with Claude, and with Claude models on NanoGPT and OpenRouter. Models your NanoGPT subscription includes are left as they are. Other models are not changed.

## Undo a job

When a job changed files in your project, a line below it says how many. **Undo job** puts them all back to how they were before the job, including what commands changed, deleted or made. **Bring it back** reverses that. If files changed again after the job, the app names them and asks first.

- It covers the files in the project folder. It can't take back what happened elsewhere, such as a push to GitHub, an installed program or a sent message.
- Your project's own Git history stays as it is. If the job made commits, those stay too, and the undone files show up as new changes.
- Files your project tells Git to ignore, `node_modules`, other repositories inside the folder and files over 50 MB are not saved, so they are not put back.
- The copies are kept in the app's own folder for 30 days, or until you delete the chat. A folder with more than 2 GB or 100,000 files is too big. The app then says so, and single file changes can still be undone.
- Two chats working in one folder at the same time share its files, so the app warns you before it undoes one of them.

## What is left on your account

Under **Settings**, **Services**, the balance shows beside each service with a key: Ollama Cloud, NanoGPT, DeepSeek and OpenRouter. The model list shows it too, and for the service in use it is in the line at the top right of a chat. Hold the mouse on it to see when it was checked.

- The app looks when you open a chat or Settings, switch models or finish a job, at most once a minute. The service itself can be a little behind.
- **Warn me below** sets when you get a warning, once each time a balance drops below it. Plans that count in percent warn below 10%. Use 0 for no warnings.
- A switch keeps balances and warnings off your phones.
- Some OpenRouter keys can't see the balance. The app then shows what is left on that key, or what it spent this month.
- Claude and OpenAI don't tell apps what is left, so there is a link to their site. Models on your own computer cost nothing.

## Updates

The installed app looks for a new version once a day and downloads it in the background. Press **Restart to update**, or close the app and it goes in then. Settings, keys and chats stay. **Settings**, **About** has a switch to turn this off. Versions before 0.5.0 can't update themselves: quit the app and run the new installer once, without uninstalling.

## Permissions

| Setting | Files | Commands |
| --- | --- | --- |
| Ask before changes | Asks | Asks |
| Edit freely, ask for commands | Changes them | Asks |
| Read only | Never changes them | Never runs them |
| Full access, never ask | Changes them | Runs them |

File tools can't leave the project folder, and reading files like `.env` always asks first, except with full access. Commands are different: once allowed, a command can do anything your account on the computer can.

## Plugins

A plugin adds tools. Put a `.mjs` file in the plugin folder (**Settings**, **Tools**, **Open plugin folder**) and press **Reload plugins**:

```js
export default {
  name: 'Clock',
  tools: [{
    name: 'current_time',
    description: 'Get the date and time on this computer.',
    input_schema: { type: 'object', properties: {} },
    readOnly: true, // runs without asking
    run: () => new Date().toString(),
  }],
};
```

Plugins run with full access to your computer. Only add ones you trust.

## Working on it

Needs Node.js 22 or newer. AI models should read [AGENTS.md](AGENTS.md) first.

```
npm install
npm start        # open the app
npm test         # test the engine
npm run dist     # build the Windows installer, on Windows
npm run dist:linux   # build the Linux packages, on Linux (no longer tested or released)
```

`src/core` is the engine, `src/core/providers` has one file per kind of service, `src/core/github.js` handles Git and GitHub, `src/core/mcp.js` connects MCP servers, `src/core/setup.js` lets a model add them, `src/core/remote.js` is phone access, `src/core/push.js` sends notifications to phones, `src/core/updates.js` fetches new versions, `src/core/linux.js` holds what only Linux needs, and `src/ui` is the window.

To release, change `version` in `package.json`, describe it in `CHANGELOG.md` and push to `main`. GitHub tests the app on Windows and publishes it under **Releases**.

## Known limits

- The app isn't signed, so Windows shows a warning the first time it opens.

## License

Copyright © 2026 NinjaCtrl. Licensed under GPLv3. The full text is in [LICENSE](LICENSE).
