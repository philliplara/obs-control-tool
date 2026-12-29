# O GRINGO Control for OBS Studio

Set up and run OBS Studio by chatting with Claude. Think of OBS as a TV studio and this plugin as the crew: you say what you want, and Claude moves the cameras, builds the sets and checks the picture.

This is an unofficial community plugin. It is not made or endorsed by the OBS Project, Twitch, YouTube or Anthropic.

## What it can do

- Build scenes from your own images, videos, overlays and text
- Place, resize, show and hide sources
- Set canvas size, frame rate, bitrate and other OBS settings
- Point OBS at Twitch, YouTube or a custom server
- Mute sources and set volumes
- Record, and take screenshots to check its own work
- Walk a complete beginner through the whole setup with the included `obs-beginner-setup` skill

## Where it works

- **Claude Code**, on the computer that runs OBS.
- **Cowork** in the Claude desktop app, when the task runs on your own computer.
- **Regular chat in the Claude desktop app**, with the `.mcpb` version.
- On the web and on phones, Claude cannot reach OBS.

## Install

**Claude desktop app, regular chat:** [download the extension](https://github.com/philliplara/obs-control-tool/raw/main/download/ogringo-obs-control.mcpb) and double-click it. You do not need Node.js for this one.

**Claude Code:** type this in a session:

```
/plugin install ogringo-obs-control --marketplace philliplara/obs-control-tool
```

**Cowork:** in **Customize > Plugins**, add `philliplara/obs-control-tool` as a marketplace, then install the plugin from it.

Install only one of these on the same computer, so Claude does not see every tool twice.

## Before you start

1. Install [OBS Studio](https://obsproject.com) 28 or newer.
2. For the plugin only, install [Node.js](https://nodejs.org) 22 or newer.
3. In OBS, open **Tools > WebSocket Server Settings** and turn on **Enable WebSocket server**.
4. If OBS shows a WebSocket password, enter it in this plugin's options. Claude Code asks for it. Cowork may not, so there you may need to turn off **Enable Authentication** in that same OBS window. Do that only on a computer and network you trust, because other programs could then control OBS too.

Then ask Claude: "Check my OBS", or "Set up OBS for Twitch, I have never used it".

## Safety

- **Stream keys stay with you.** Claude picks the service, and you paste the key into OBS yourself. The tool hides the key saved in OBS's stream settings and refuses to set one.
- **Going live needs your clear yes.** Starting a stream takes a separate confirmation, and the general-purpose tool refuses the known ways around it.
- **Every tool is labelled** as read-only, editing or destructive, so Claude can ask before risky changes.
- Deleting OBS profiles is blocked. Deleting scenes and sources is possible and permanent, so Claude is told to say what it will change first.

## What it cannot do

Sign in to Twitch or YouTube, grant camera or screen permissions, set global audio devices, create stinger transitions, rearrange OBS docks or install OBS plugins.

## What it runs and connects to

The plugin starts one local program, `server/index.js`, with Node.js. It has no other packages. It connects only to OBS at the address in the plugin options, which is your own computer by default. It has no analytics and downloads nothing.

## Privacy Policy

- **Collection:** the plugin's author collects nothing and has no server.
- **Use:** what OBS reports, such as scene names, settings, file paths and screenshots, goes to Claude so it can do what you asked. Screenshots show whatever is in that scene. Source settings can include private links, such as alert widget addresses.
- **Storage and retention:** the plugin stores nothing itself. OBS saves its own settings and recordings on your computer. Claude keeps your conversation under [Anthropic's privacy policy](https://www.anthropic.com/legal/privacy).
- **Sharing:** the plugin sends data to no one except OBS and Claude.
- **WebSocket password:** your Claude app stores it, and it is used only to sign in to OBS.
- **Contact:** open an issue in this repository.

## Test it

The tests need no real OBS. `test/mock_obs.py` is a simulated one:

```
pip install websockets
MOCK_PORT=14455 python3 test/mock_obs.py &
OBS_PORT=14455 node test/e2e.js
OBS_PORT=14455 node test/safety.js
```

`test/e2e.js` also works against real OBS. It only adds and removes a scene named `ZZ_MCP_TEST`. Run `test/safety.js` against the simulated OBS only.

## License

MIT
