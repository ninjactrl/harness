# NinjaCtrl Harness

A Windows app for putting AI models to work on your own files. Use Claude, Ollama, Ollama Cloud, NanoGPT, OpenAI, OpenRouter, DeepSeek, LM Studio or any service with an OpenAI-compatible address, and switch between them in the middle of a chat.

## What it does

- Opens a folder and lets the model read, search and edit its files and run PowerShell commands.
- Shows each change before it happens and asks first. You choose how much it may do alone.
- Undoes any file change with one click.
- Keeps chats on your computer. Keys are locked with your Windows account.

## Connect a service

| Service | What you need |
| --- | --- |
| Claude | An API key from the Claude Console. A Claude Pro or Max subscription is separate and doesn't include one. |
| Ollama | Ollama running on this computer or your network. No key. |
| Ollama Cloud, NanoGPT, OpenAI, OpenRouter, DeepSeek | A key from that service |
| LM Studio | Its local server turned on. No key. |
| Anything else | Its address and key, under **Add another service** |

## Images and model settings

Attach pictures with **Attach image**, or paste or drop them into a chat. The app shrinks large ones first.

Many services don't say which of their models can see images, so those start as text only. To change that, open the model list and press the gear beside a model:

| Setting | What it does |
| --- | --- |
| Context window | How much of the chat the model can keep in mind, like `128K` |
| Max output tokens | The longest answer it may give |
| Input types | **Text** is always on. Turn on **Image** if the model can see pictures. |

Leave a number empty to use what the service says. Turning on **Image** doesn't teach a text-only model to see: the service will refuse the picture. Claude reports its own settings, so it has no gear. **Add a model that isn't listed** takes a model's ID.

## Use it from your phone

The app can give itself a web address on your own domain, through a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/). You need a domain on Cloudflare. The free plan is enough.

1. Open **Settings** and choose **Link Cloudflare**. Your browser opens.
2. Sign in, pick your domain and choose **Authorize**. The app makes the tunnel and the address, like `harness.your-domain.com`.
3. Choose **Add a phone** and scan the code with your phone's camera.

- The address is public, but only phones you add can use it. Each code works once, for 10 minutes. Remove a lost phone in **Settings**.
- A phone can chat, approve changes and commands, and start chats in folders you have already used. It can't see or change keys, addresses or plugins, or turn on full access.
- The app opens no ports on your network. Traffic passes through Cloudflare, which could technically read it, as with any site it hosts.
- The computer must be on, awake and signed in to Windows.
- The app downloads Cloudflare's `cloudflared` program the first time and checks it against a known fingerprint.

## Permissions

| Setting | Files | Commands |
| --- | --- | --- |
| Ask before changes | Asks | Asks |
| Edit freely, ask for commands | Changes them | Asks |
| Read only | Never changes them | Never runs them |
| Full access, never ask | Changes them | Runs them |

File tools can't leave the project folder, and reading files like `.env` always asks first, except with full access. Commands are different: once allowed, a command can do anything your Windows account can.

## Plugins

A plugin adds tools. Put a `.mjs` file in the plugin folder (**Settings**, **Open plugin folder**) and start a new chat:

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

Needs Node.js 22 or newer.

```
npm install
npm start        # open the app
npm test         # test the engine
npm run dist     # build the Windows installer, on Windows
```

`src/core` is the engine, `src/core/providers` has one file per kind of service, `src/core/remote.js` is phone access, and `src/ui` is the window.

To release, change `version` in `package.json` and push to `main`. GitHub tests the app on Windows and publishes it under **Releases**.

## Known limits

- Pictures can be attached to a message, but a model can't open picture files in the project folder by itself. PDFs can't be attached yet.
- The app isn't signed, so Windows shows a warning the first time it opens.
