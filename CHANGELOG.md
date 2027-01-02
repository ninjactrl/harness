# What's new

## 1.7.0

- **New chat in a folder** can now make the folder for you: type a name and press **Make folder**. This works from your phone too.
- To open any other folder on the computer, press **Choose a folder on this computer** there.

## 1.6.0

- Long chats and jobs with Claude models now cost less, also through NanoGPT and OpenRouter. The app lets Claude reuse what it was just sent when another request is likely to follow within 5 minutes. Answers are not affected.
- With your own Claude key, a single question no longer pays extra to be saved.

## 1.5.0

- Rename a chat with the pencil beside it.
- **New chat in a repository** now brings the newest files from GitHub, also for a repository you opened before. Work that never reached GitHub is set aside, not deleted, and the chat tells you where.
- Each request now shows what it cost, and what the chat has cost so far. This works with NanoGPT, OpenRouter and Claude.

## 1.4.0

- **Test and release on GitHub** now starts on when you open a repository with **New chat in a repository**. Models then publish finished changes by themselves. Commands still wait for your OK unless you chose full access.
- Turn the switch off at the top of the chat if you don't want that. It then stays off for that repository.
- If you turned it off before this version, turn it off once more after you open that repository.

## 1.3.0

- Enter now starts a new line instead of sending your message. Press **Send** to send it.
- To send with Enter as before, turn on **Press Enter to send** under **Settings**, **Tools**. The choice counts on your computer and your phone.

## 1.2.2

- A chat with many pictures no longer stops with an error such as "A maximum of 10 image inputs is allowed per request". The app now sends only as many of the newest pictures as the model accepts, and chats that were stuck work again.

## 1.2.1

- Settings, About now shows the copyright and license.
- On Windows, saving a chat could fail when two things were saved at the same moment, for example when you queued a message while a model was working. It no longer does.
- NinjaCtrl Harness now has a license, GPLv3.
- New versions are for Windows only. 1.2.0 was the last one for Linux.

## 1.2.0

- NinjaCtrl Harness now runs on Linux, on computers with an Intel or AMD processor. It does what the Windows app does, phone access, undo and updates included.
- On Ubuntu, Debian and Linux Mint, download `NinjaCtrl-Harness.deb` and open it. On other systems, download `NinjaCtrl-Harness.AppImage`, allow it to run as a program in its properties, and open it.
- Keys are locked with your computer's keyring, such as GNOME Keyring or KWallet. Without one, the app doesn't save keys.
- The `.deb` asks for your computer's password when it updates, so that has to be done at the computer. The AppImage updates without it.
- Nothing changes on Windows.

## 1.1.1

- The app has its own icon: a green chat bubble with ninja eyes. It is on the app, the installer, by the clock, in notifications and on your phone's home screen.
- If the app is already on your phone's home screen, the old icon can stay there. On an iPhone, removing the app and adding it again means linking it again with a new code.

## 1.1.0

- Undo a whole job. When a job changed files, **Undo job** below it puts them all back in one tap, including what commands changed, deleted or made. **Bring it back** reverses that. It works from your phone too.
- The app asks before it replaces files that changed again after the job. Your project's own Git history is never touched.
- See what is left on your account. **Settings**, **Services** shows it beside Ollama Cloud, NanoGPT, DeepSeek and OpenRouter, and so does the model list. For the service you are using, it is also in the quiet line at the top right.
- Get a warning when a service drops below an amount you choose under **Settings**, **Services**, also on phones with notifications on. It starts at $5.
- Balances can be kept off your phones. Claude and OpenAI don't tell apps what is left, so those link to your balance on their site.

## 1.0.0

- Get a notification on your phone when a job is done, pauses, runs into a problem or needs your OK, even when the phone is locked. Turn it on under **Settings**, **Notifications** on the phone. Each phone has its own switch, which you can also change on the computer under **Settings**, **Phone**.
- On an iPhone, the app has to be on your home screen first. The same page shows you how.
- Your phone now has **Settings**: rules, which models are listed, Ollama chat memory, MCP servers on or off, long jobs, steps, tools you always allow, and updates.
- Keys, addresses, new servers, plugins, GitHub sign-ins, linked phones and turning on full access stay on the computer.
- When rules are changed from a phone, the computer shows it.
- Messages at the bottom of the screen no longer hide behind an open page of Settings.

## 0.11.0

- Set rules for all your chats. Under **Settings**, **Rules**, write how you want models to work, such as "Always answer in Dutch" or "Keep answers short".
- Every model gets them in every chat, old ones and chats on your phone too, from your next message. What you ask in a chat comes first.

## 0.10.0

- A new switch above chats in a GitHub repository: **Test and release on GitHub**. With it on, models finish and test each change, and GitHub tests it again on a real Windows computer, builds it and publishes it as a release. You only try finished releases.
- The switch counts for every chat in that repository, with any model, and works from your phone.
- If a repository can't do this yet, the model sets it up.

## 0.9.0

- Models can look at pictures in your project, such as a design or a screenshot of the app they are building. That lets them check their own screens. The model has to be able to see images.
- Pictures from MCP servers, such as a web browser's screenshots, reach the model too.
- When a project has an `AGENTS.md` file, models are told to read it and work the way it says. It can't skip your approval.

## 0.8.1

- Chats are much calmer. You see what the model says and one line for what it is doing now. Its steps fold into a line such as "Changed 3 files, ran 4 commands", which you can open.
- Questions that need your OK always show in full.
- Models write short updates while they work, and a short summary at the end.
- To see every step as before, turn on **Always show every step** under Settings, Tools.

## 0.8.0

- Attach any file, not only pictures. The app opens zips, and reads PDF, Word, Excel and PowerPoint files for the model.
- Models can put attached files, such as a logo, straight into your project.
- Update the app from your phone: open the menu and press **Check for updates**.

## 0.7.0

- **Settings**, **GitHub** signs you in with your browser. If Git on your computer already uses GitHub, you're signed in from the start.
- Models can push, open pull requests, make releases, and start and follow GitHub Actions.
- **New chat in a repository** opens any of your GitHub repositories, from your phone too. The app downloads it the first time.
- Work on several repositories at once, each in its own chat. Each one uses the right GitHub account by itself.
- The app gets its own Git, GitHub command-line program and Node.js when a command needs them and your computer has none.

## 0.6.1

- On a phone, the message box and its buttons take up far less room. The box grows as you type, and everything else fits on one row.

## 0.6.0

- Send messages while the model is working. They wait in line, and **Send now** cuts in with one straight away.
- Long jobs no longer pause after 100 steps. The app pauses only when a model keeps repeating the same step. You can set a limit under **Settings**, **Tools**.
- The token count at the top now goes up while the model works.

## 0.5.0

- The app updates itself. A new version downloads in the background, and **Restart to update** puts it in. Your settings, keys and chats stay.
- **Settings**, **About** shows your version and what's new, and lets you turn off automatic updates.
- After unlinking Cloudflare, you can link again with the same address.

## 0.4.0

- Models can add MCP servers themselves, after asking you.

## 0.3.0

- MCP servers, switches for each model, web pages, and **Open a folder** for chats that started without one.

## 0.2.0

- Use the app from your phone through Cloudflare. Ollama Cloud.
