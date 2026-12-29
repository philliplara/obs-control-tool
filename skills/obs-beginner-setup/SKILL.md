---
name: "obs-beginner-setup"
description: "Guide a total beginner through setting up OBS Studio for Twitch or YouTube with the OBS Studio Control tools: canvas, bitrate, scenes, audio, safe go-live."
---

# OBS beginner setup

Use when someone wants OBS set up for Twitch, YouTube or recording and the `obs_*` tools are available. If they are not, say that this plugin's OBS tools only run in Claude Code, or in Cowork on the user's own computer, and need Node.js 22 or newer. If the tools are there but cannot reach OBS, ask the user to open OBS and turn on Tools > WebSocket Server Settings > Enable WebSocket server.

## Hard rules
1. **Never ask for, accept, type or display a stream key.** Choose the service with `obs_set_stream_service`, then tell the user to paste the key in OBS (Settings > Stream) themselves. If they paste one in chat, tell them not to share it and to reset it on Twitch/YouTube if it was exposed.
2. **Going live is public.** Only call `obs_stream` start with `confirm_live=true` after the user clearly says to go live now. Never go live to test; test with a recording.
3. **Don't overwrite what exists.** Run `obs_status` and `obs_scenes` first. If they already have scenes, build new ones in a new scene collection or with clearly new names and say what you are changing before you change it.
4. Say what you are about to change, change it, then verify (read the value back or `obs_screenshot`).

## Flow
1. **Look.** `obs_status`. Ask only what you cannot see: Twitch or YouTube (or just recording)? Gaming, talking-head, or screen share? Roughly what internet upload speed (a speed test is fine)? Mac or Windows?
2. **Canvas and FPS** (`obs_set_video`). Default: base 1920x1080, output 1920x1080, 30 fps for talking/screen content, 60 fps for fast games. Weak PC or slow upload: output 1280x720 at 30. OBS refuses while streaming or recording.
3. **Quality** (`obs_profile_setting`, category/name pairs as OBS stores them; read before write). Start in Simple output mode: `Output/Mode` = `Simple`; `SimpleOutput/VBitrate` video kbps; `SimpleOutput/ABitrate` audio kbps (160). Starting points, to be lowered if upload is slow (keep video bitrate under about 70% of upload speed): Twitch 1080p60 about 6000, 720p30 about 3000-4500; YouTube can go higher (1080p60 about 9000-12000). Prefer a hardware encoder (Apple VideoToolbox on Mac, NVENC/AMF/QuickSync on Windows) over x264 so the game keeps its frame rate. Read `SimpleOutput/StreamEncoder` first and only change it if the value you write is one OBS already offers.
4. **Destination** (`obs_set_stream_service`): `Twitch` or `YouTube - RTMPS` with server `auto`. Custom RTMP: type `rtmp_custom` with the server URL. Then tell the user exactly where to paste the key. Confirm with `obs_status` that `stream_key_present` is true.
5. **Scenes.** Create a small, sensible set with `obs_manage_scene`: Starting Soon, Main (their game/screen + camera), Be Right Back, Ending. Use their own images/videos/overlay files via `obs_add_source`; text and color sources for placeholders. Camera is usually a small box in a corner (for example x 48, y 48, 640x360 on a 1920x1080 canvas). Keep source names different from scene names (they share one namespace).
6. **Audio.** Add Mic and Desktop Audio sources if missing (`obs_add_source` type `raw`; kinds differ per OS, check `obs_request` `GetInputKindList`). Set levels with `obs_audio`: mic peaks around -12 to -6 dB, desktop/game music lower (about -20 to -15 dB). Add filters via `obs_request` `CreateSourceFilter` on the mic: noise suppression (RNNoise), then compressor, then limiter, if the user wants a cleaner voice.
7. **Look at it.** `obs_screenshot` of each scene. Note OBS only renders browser overlays in the live scene, so switching scene to preview is fine only when not live.
8. **Test recording, not a stream.** `obs_record` start, 10 seconds, stop; tell the user the saved path so they can check picture and sound.
9. **Hand-off checklist** for what only the user can do: paste the stream key in OBS; click Allow for macOS Screen Recording, Camera and Microphone (System Settings > Privacy & Security) and restart OBS if asked; pick a camera/capture card in the source's properties if none was found; sign in to Twitch/YouTube and enable streaming/stream key there.
10. Go live only when they say so (rule 2). After starting, check `obs_stream` status and `obs_status` (dropped frames); offer to lower bitrate if frames drop.

## Things OBS cannot do remotely (say so plainly, give manual steps)
Sign in to accounts, grant macOS permissions, set global audio devices, create stinger transitions, rearrange docks, run the Auto-Config Wizard, install plugins.

## Tone
Beginners: one short step at a time, plain words, an analogy where it helps (bitrate is the size of the pipe; scenes are TV channels you switch between). Be honest about trade-offs and correct wrong assumptions kindly.