#!/usr/bin/env node
// OBS Studio Control - MCP server over stdio. Zero dependencies. Needs Node >= 22 (global WebSocket).
// Talks to OBS through its built-in obs-websocket (v5) server. Never handles stream keys.
'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const readline = require('node:readline');
const { pathToFileURL } = require('node:url');

const VERSION = '0.2.1';
// An app that does not fill in plugin options can pass the literal "${...}" placeholder: treat that as unset.
// The plugin sets CLAUDE_PLUGIN_OPTION_*, the desktop extension and the tests set OBS_*.
const env = (name) => [`CLAUDE_PLUGIN_OPTION_${name}`, `OBS_${name}`].map((k) => process.env[k] || '').find((v) => v && !v.startsWith('${')) || '';
const HOST = env('HOST') || '127.0.0.1';
const PORT = env('PORT') || '4455';
const PASSWORD = env('PASSWORD');

// ---------------------------------------------------------------- OBS connection
class ObsError extends Error {}

class Obs {
  constructor() { this.ws = null; this.ready = null; this.pending = new Map(); }

  connect() {
    if (typeof WebSocket === 'undefined') return Promise.reject(new ObsError(`This needs Node.js 22 or newer (found ${process.version}). Install the current version from nodejs.org, then restart Claude.`));
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      let settled = false, ws;
      const fail = (err) => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.ready = null;
        try { ws && ws.close(); } catch { /* ignore */ }
        reject(err);
      };
      const timer = setTimeout(() => fail(new ObsError('Timed out connecting to OBS.')), 8000);
      try { ws = new WebSocket(`ws://${HOST}:${PORT}`, 'obswebsocket.json'); }
      catch (e) { return fail(new ObsError(`Could not open a WebSocket: ${e.message}`)); }
      ws.onerror = () => fail(new ObsError(
        `Could not reach OBS at ${HOST}:${PORT}. Make sure OBS is open and the WebSocket server is on ` +
        '(OBS menu: Tools > WebSocket Server Settings > Enable WebSocket server).'));
      ws.onclose = (ev) => {
        const wasUp = this.ws === ws;
        if (wasUp) this.ws = null;
        this.ready = null;
        const why = ev.code === 4009 ? 'Authentication failed: check the password in the plugin settings.'
          : `OBS closed the connection (${ev.code}${ev.reason ? ': ' + ev.reason : ''}).`;
        fail(new ObsError(why));
        for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new ObsError(why)); this.pending.delete(id); }
      };
      ws.onmessage = (ev) => {
        let m; try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString()); } catch { return; }
        if (m.op === 0) {                                   // Hello
          const ident = { rpcVersion: 1, eventSubscriptions: 0 };
          const a = m.d.authentication;
          if (a) {
            if (!PASSWORD) return fail(new ObsError('OBS has a WebSocket password set. Add it in the plugin settings.'));
            const secret = crypto.createHash('sha256').update(PASSWORD + a.salt).digest('base64');
            ident.authentication = crypto.createHash('sha256').update(secret + a.challenge).digest('base64');
          }
          ws.send(JSON.stringify({ op: 1, d: ident }));
        } else if (m.op === 2) {                            // Identified
          settled = true; clearTimeout(timer); this.ws = ws; resolve();
        } else if (m.op === 7) {                            // RequestResponse
          const p = this.pending.get(m.d.requestId);
          if (!p) return;
          this.pending.delete(m.d.requestId); clearTimeout(p.timer);
          const st = m.d.requestStatus;
          if (st.result) p.resolve(m.d.responseData || {});
          else p.reject(new ObsError(`${p.type} failed (${st.code}): ${st.comment || 'no details'}`));
        }
      };
    });
    return this.ready;
  }

  async call(type, data) {
    await this.connect();
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new ObsError(`${type} timed out.`)); }, 20000);
      this.pending.set(id, { resolve, reject, timer, type });
      this.ws.send(JSON.stringify({ op: 6, d: { requestType: type, requestId: id, ...(data ? { requestData: data } : {}) } }));
    });
  }

  close() { try { this.ws && this.ws.close(); } catch { /* ignore */ } }
}
const obs = new Obs();

// ---------------------------------------------------------------- helpers
const need = (a, ...keys) => { for (const k of keys) if (a[k] === undefined || a[k] === null || a[k] === '') throw new ObsError(`Missing required argument: ${k}`); };
const json = (o) => ({ content: [{ type: 'text', text: JSON.stringify(o, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

// Stream key, custom-RTMP login and WHIP token never leave this process.
const SECRET_FIELD = /key|password|token|secret|username/i;
const safeServer = (u) => u.replace(/\/\/[^/@]*@/, '//').replace(/\?.*$/, '?[hidden]');

function redactService(res) {
  const s = res.streamServiceSettings || {};
  const hasKey = typeof s.key === 'string' && s.key.length > 0;
  const rest = Object.fromEntries(Object.entries(s).filter(([k]) => !SECRET_FIELD.test(k)));
  if (typeof rest.server === 'string') rest.server = safeServer(rest.server);
  return { type: res.streamServiceType, settings: rest, stream_key_present: hasKey || !!s.bearer_token };
}

async function canvas() { const v = await obs.call('GetVideoSettings'); return { w: v.baseWidth, h: v.baseHeight, v }; }
async function itemId(scene, source) { return (await obs.call('GetSceneItemId', { sceneName: scene, sourceName: source })).sceneItemId; }

async function place(scene, id, rect = {}, mode = 'fit') {
  const { w, h } = await canvas();
  const x = rect.x ?? 0, y = rect.y ?? 0, bw = rect.width ?? w, bh = rect.height ?? h;
  const boundsType = { fit: 'OBS_BOUNDS_SCALE_INNER', fill: 'OBS_BOUNDS_SCALE_OUTER', stretch: 'OBS_BOUNDS_STRETCH' }[mode];
  if (!boundsType) throw new ObsError("mode must be 'fit', 'fill' or 'stretch'.");
  await obs.call('SetSceneItemTransform', {
    sceneName: scene, sceneItemId: id,
    sceneItemTransform: { positionX: x + bw / 2, positionY: y + bh / 2, alignment: 0, boundsType, boundsAlignment: 0, boundsWidth: bw, boundsHeight: bh },
  });
}

const hexToObsColor = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) throw new ObsError('color must look like #A4FF00');
  const n = parseInt(m[1], 16); const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
};

const BLOCKED_LIVE = new Set(['StartStream', 'ToggleStream']);

// Rules for the obs_request escape hatch: no going live, no stream secrets, no profile deletion.
function guardRequest(t, d) {
  const useStreamTool = 'Use the obs_stream tool to go live, after the user explicitly confirms.';
  if (BLOCKED_LIVE.has(t)) throw new ObsError(useStreamTool);
  if ((t === 'StartOutput' || t === 'ToggleOutput') && !/record|replay|virtualcam/i.test(d?.outputName || '')) throw new ObsError(useStreamTool);
  if (t === 'TriggerHotkeyByName' && /stream/i.test(d?.hotkeyName || '')) throw new ObsError(useStreamTool);
  if (t === 'CallVendorRequest' && /stream|live/i.test(d?.requestType || '')) throw new ObsError('OBS plugin commands that may start a stream are blocked. Ask the user to do it in OBS.');
  if (t === 'TriggerHotkeyByKeySequence') throw new ObsError('Key-sequence hotkeys are blocked because one could start the stream. Use TriggerHotkeyByName or a dedicated tool.');
  if (t === 'SetStreamServiceSettings') throw new ObsError('Use obs_set_stream_service. Stream keys are secret: the user must paste theirs into OBS (Settings > Stream) themselves.');
  if (t === 'RemoveProfile') throw new ObsError('Deleting a profile is permanent. Ask the user to do it in OBS.');
}

// Windows uses a different text source from macOS/Linux, so ask this OBS which one it has.
async function textKind() {
  try {
    const kinds = (await obs.call('GetInputKindList')).inputKinds;
    return kinds.filter((k) => k.startsWith('text_gdiplus')).sort().pop() || kinds.filter((k) => k.startsWith('text_ft2_source')).sort().pop() || 'text_ft2_source_v2';
  } catch { return 'text_ft2_source_v2'; }
}

// ---------------------------------------------------------------- tools
const S = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });

const TOOLS = [
  {
    name: 'obs_status', title: 'OBS status',
    description: 'Overview of OBS: version, current profile and scene collection, current scene, canvas size and FPS, recording/streaming state, CPU and dropped frames, and the stream destination (the stream key is never shown, only whether one is set). Call this first.',
    inputSchema: S({}),
    run: async () => {
      const [v, vid, scene, rec, st, stats, prof, col, svc] = await Promise.all([
        obs.call('GetVersion'), obs.call('GetVideoSettings'), obs.call('GetCurrentProgramScene'), obs.call('GetRecordStatus'),
        obs.call('GetStreamStatus'), obs.call('GetStats'), obs.call('GetProfileList'), obs.call('GetSceneCollectionList'),
        obs.call('GetStreamServiceSettings'),
      ]);
      return json({
        obs_version: v.obsVersion, websocket_version: v.obsWebSocketVersion, platform: v.platformDescription,
        profile: prof.currentProfileName, scene_collection: col.currentSceneCollectionName, current_scene: scene.sceneName || scene.currentProgramSceneName,
        canvas: { base: `${vid.baseWidth}x${vid.baseHeight}`, output: `${vid.outputWidth}x${vid.outputHeight}`, fps: vid.fpsNumerator / vid.fpsDenominator },
        recording: { active: rec.outputActive, paused: rec.outputPaused, timecode: rec.outputTimecode },
        streaming: { active: st.outputActive, reconnecting: st.outputReconnecting, timecode: st.outputTimecode, skipped_frames: st.outputSkippedFrames },
        performance: { cpu_percent: Math.round(stats.cpuUsage * 10) / 10, fps: Math.round(stats.activeFps), render_skipped_frames: stats.renderSkippedFrames },
        stream_destination: redactService(svc),
      });
    },
  },
  {
    name: 'obs_list_requests', title: 'List everything OBS can do',
    description: 'Lists every request type this OBS supports (about 150). Use with obs_request when no dedicated tool fits.',
    inputSchema: S({}),
    run: async () => json({ requests: (await obs.call('GetVersion')).availableRequests.sort() }),
  },
  {
    name: 'obs_request', title: 'Send any OBS request',
    description: 'Escape hatch: send any obs-websocket v5 request, e.g. CreateSourceFilter, GetInputKindList, SetCurrentProfile, CreateProfile, SetRecordDirectory, SetInputSettings. Going live must use obs_stream; stream keys can never be set here. Replies can include private values (for example alert widget URLs), so do not repeat those to the user on screen.',
    inputSchema: S({ request_type: str('Exact request name, e.g. "GetInputKindList".'), request_data: { type: 'object', description: 'Request fields, if any.' } }, ['request_type']),
    run: async (a) => {
      need(a, 'request_type');
      const t = a.request_type, d = a.request_data;
      guardRequest(t, d);
      const res = await obs.call(t, d);
      return json(t === 'GetStreamServiceSettings' ? redactService(res) : res);
    },
  },
  {
    name: 'obs_scenes', title: 'List scenes',
    description: 'Lists scenes in the current scene collection, marking the current one. With include_items, also lists each scene\'s sources (id, name, visible).',
    inputSchema: S({ include_items: bool('Also list the sources inside each scene.') }),
    run: async (a) => {
      const l = await obs.call('GetSceneList');
      const names = l.scenes.map((s) => s.sceneName).reverse();
      const out = { current: l.currentProgramSceneName, scenes: names };
      if (a.include_items) {
        out.items = {};
        for (const n of names) out.items[n] = (await obs.call('GetSceneItemList', { sceneName: n })).sceneItems
          .map((i) => ({ id: i.sceneItemId, source: i.sourceName, kind: i.inputKind || i.sourceType, visible: i.sceneItemEnabled }));
      }
      return json(out);
    },
  },
  {
    name: 'obs_set_scene', title: 'Switch scene',
    description: 'Make a scene the live (program) scene. If the user is streaming, viewers see this immediately.',
    inputSchema: S({ scene: str('Scene name.') }, ['scene']),
    run: async (a) => { need(a, 'scene'); await obs.call('SetCurrentProgramScene', { sceneName: a.scene }); return json({ ok: true, current_scene: a.scene }); },
  },
  {
    name: 'obs_manage_scene', title: 'Create, rename or delete a scene',
    description: 'Create a new scene, rename one, or delete one (deleting is permanent for that scene).',
    inputSchema: S({ action: { type: 'string', enum: ['create', 'rename', 'delete'] }, scene: str('Scene name.'), new_name: str('For rename.') }, ['action', 'scene']),
    run: async (a) => {
      need(a, 'action', 'scene');
      if (a.action === 'create') await obs.call('CreateScene', { sceneName: a.scene });
      else if (a.action === 'rename') { need(a, 'new_name'); await obs.call('SetSceneName', { sceneName: a.scene, newSceneName: a.new_name }); }
      else if (a.action === 'delete') await obs.call('RemoveScene', { sceneName: a.scene });
      else throw new ObsError('action must be create, rename or delete.');
      return json({ ok: true });
    },
  },
  {
    name: 'obs_add_source', title: 'Add a source to a scene',
    description: 'Create a source and add it to a scene. type: image, video, browser (URL or local .html file), text, color, existing (reuse a source that already exists), or raw (any OBS input kind plus its settings, e.g. macos-avcapture for cameras, screen_capture, coreaudio_input_capture for mics, sck_audio_capture for desktop audio, window_capture). Visual sources are fitted to the canvas unless x/y/width/height are given.',
    inputSchema: S({
      scene: str('Scene to add to.'), name: str('Name for the source (must be unique; a scene and a source cannot share a name).'),
      type: { type: 'string', enum: ['image', 'video', 'browser', 'text', 'color', 'existing', 'raw'] },
      path: str('image/video: absolute file path. browser: URL, or absolute path of a local .html file.'),
      text: str('For text sources.'), color: str('For color sources, like #1A0F2E.'), loop: bool('For video: loop it.'),
      kind: str('For raw: OBS input kind.'), settings: { type: 'object', description: 'For raw: the source settings.' },
      x: num('Left edge in canvas pixels.'), y: num('Top edge in canvas pixels.'), width: num('Box width.'), height: num('Box height.'),
      mode: { type: 'string', enum: ['fit', 'fill', 'stretch'], description: 'How the source fills its box. Default fit.' },
      visible: bool('Default true.'),
    }, ['scene', 'name', 'type']),
    run: async (a) => {
      need(a, 'scene', 'name', 'type');
      const visual = ['image', 'video', 'browser', 'color'].includes(a.type);
      const { w, h } = await canvas();
      let kind, settings;
      if (a.type === 'existing') { /* no input to create */ }
      else if (a.type === 'image') { need(a, 'path'); kind = 'image_source'; settings = { file: path.resolve(a.path) }; }
      else if (a.type === 'video') { need(a, 'path'); kind = 'ffmpeg_source'; settings = { local_file: path.resolve(a.path), looping: !!a.loop, restart_on_activate: true }; }
      else if (a.type === 'browser') {
        need(a, 'path');
        const url = /^[a-z]+:\/\//i.test(a.path) ? a.path : pathToFileURL(path.resolve(a.path)).href;
        kind = 'browser_source'; settings = { url, width: a.width ?? w, height: a.height ?? h, css: '', restart_when_active: true, shutdown: false };
      } else if (a.type === 'text') { need(a, 'text'); kind = await textKind(); settings = { text: a.text }; }
      else if (a.type === 'color') { kind = 'color_source_v3'; settings = { color: hexToObsColor(a.color || '#000000'), width: a.width ?? w, height: a.height ?? h }; }
      else if (a.type === 'raw') { need(a, 'kind'); kind = a.kind; settings = a.settings || {}; }
      else throw new ObsError('Unknown type.');
      const enabled = a.visible !== false;
      const id = a.type === 'existing'
        ? (await obs.call('CreateSceneItem', { sceneName: a.scene, sourceName: a.name, sceneItemEnabled: enabled })).sceneItemId
        : (await obs.call('CreateInput', { sceneName: a.scene, inputName: a.name, inputKind: kind, inputSettings: settings, sceneItemEnabled: enabled })).sceneItemId;
      const hasBox = ['x', 'y', 'width', 'height'].some((k) => a[k] !== undefined);
      if (visual || hasBox) await place(a.scene, id, a, a.mode || 'fit');
      return json({ ok: true, scene_item_id: id });
    },
  },
  {
    name: 'obs_place_source', title: 'Position or resize a source',
    description: 'Put a source in a box on the canvas (x, y = top-left corner, width, height in canvas pixels; the canvas is usually 1920x1080). Omitted values default to the full canvas.',
    inputSchema: S({ scene: str('Scene.'), source: str('Source name.'), x: num('Left.'), y: num('Top.'), width: num('Width.'), height: num('Height.'), mode: { type: 'string', enum: ['fit', 'fill', 'stretch'] } }, ['scene', 'source']),
    run: async (a) => { need(a, 'scene', 'source'); await place(a.scene, await itemId(a.scene, a.source), a, a.mode || 'fit'); return json({ ok: true }); },
  },
  {
    name: 'obs_set_visible', title: 'Show or hide a source',
    description: 'Show or hide a source inside one scene.',
    inputSchema: S({ scene: str('Scene.'), source: str('Source name.'), visible: bool('true to show, false to hide.') }, ['scene', 'source', 'visible']),
    run: async (a) => {
      need(a, 'scene', 'source', 'visible');
      await obs.call('SetSceneItemEnabled', { sceneName: a.scene, sceneItemId: await itemId(a.scene, a.source), sceneItemEnabled: !!a.visible });
      return json({ ok: true });
    },
  },
  {
    name: 'obs_remove_source', title: 'Delete a source',
    description: 'Delete a source from OBS entirely (it disappears from every scene that uses it). To only hide it in one scene use obs_set_visible.',
    inputSchema: S({ name: str('Source name.') }, ['name']),
    run: async (a) => { need(a, 'name'); await obs.call('RemoveInput', { inputName: a.name }); return json({ ok: true }); },
  },
  {
    name: 'obs_audio', title: 'Mute or set volume',
    description: 'Mute/unmute an audio source or set its volume in dB (0 = full, -10 is a good level for a mic that is too loud, -inf is silent). With no muted/volume_db it just reads the current values.',
    inputSchema: S({ input: str('Audio source name.'), muted: bool('true = mute.'), volume_db: num('Volume in dB, from about -60 to 0 (up to +26).') }, ['input']),
    run: async (a) => {
      need(a, 'input');
      if (a.muted !== undefined) await obs.call('SetInputMute', { inputName: a.input, inputMuted: !!a.muted });
      if (a.volume_db !== undefined) await obs.call('SetInputVolume', { inputName: a.input, inputVolumeDb: a.volume_db });
      const [m, v] = await Promise.all([obs.call('GetInputMute', { inputName: a.input }), obs.call('GetInputVolume', { inputName: a.input })]);
      return json({ input: a.input, muted: m.inputMuted, volume_db: v.inputVolumeDb });
    },
  },
  {
    name: 'obs_screenshot', title: 'Look at a scene or source',
    description: 'Returns an image of a scene or source so you can SEE what the stream looks like. Defaults to the live scene. Note: OBS only draws browser overlays in the scene that is currently live, so switch to a scene first to preview its overlays (only do that when the user is not streaming).',
    inputSchema: S({ source: str('Scene or source name. Default: current scene.'), width: num('Image width in pixels. Default 960.') }),
    run: async (a) => {
      const name = a.source || (await obs.call('GetCurrentProgramScene')).sceneName;
      const r = await obs.call('GetSourceScreenshot', { sourceName: name, imageFormat: 'jpg', imageWidth: Math.min(Math.max(Math.round(a.width || 960), 160), 1920), imageCompressionQuality: 75 });
      return { content: [{ type: 'image', data: r.imageData.replace(/^data:image\/\w+;base64,/, ''), mimeType: 'image/jpeg' }, { type: 'text', text: `Screenshot of "${name}".` }] };
    },
  },
  {
    name: 'obs_record', title: 'Recording',
    description: 'Start, stop, pause or resume recording, or check recording status. Stopping returns the saved file path.',
    inputSchema: S({ action: { type: 'string', enum: ['start', 'stop', 'pause', 'resume', 'status'] } }, ['action']),
    run: async (a) => {
      need(a, 'action');
      const map = { start: 'StartRecord', stop: 'StopRecord', pause: 'PauseRecord', resume: 'ResumeRecord' };
      let res = {};
      if (a.action !== 'status') { if (!map[a.action]) throw new ObsError('Unknown action.'); res = await obs.call(map[a.action]); }
      return json({ ...res, status: await obs.call('GetRecordStatus') });
    },
  },
  {
    name: 'obs_stream', title: 'Go live / stop stream',
    description: 'Check stream status, start, or stop the live stream. STARTING A STREAM IS PUBLIC: only call start after the user has clearly said to go live now, and then pass confirm_live=true. Stopping is always allowed.',
    inputSchema: S({ action: { type: 'string', enum: ['status', 'start', 'stop'] }, confirm_live: bool('Must be true to start; set only after the user explicitly said to go live.') }, ['action']),
    run: async (a) => {
      need(a, 'action');
      if (a.action === 'start') {
        if (a.confirm_live !== true) throw new ObsError('Going live is public. Ask the user to confirm, then call again with confirm_live=true.');
        await obs.call('StartStream');
      } else if (a.action === 'stop') await obs.call('StopStream');
      else if (a.action !== 'status') throw new ObsError('Unknown action.');
      return json(await obs.call('GetStreamStatus'));
    },
  },
  {
    name: 'obs_set_video', title: 'Canvas size and frame rate',
    description: 'Set the canvas (base) size, the output (stream/recording) size and the frame rate. Typical: base 1920x1080, output 1920x1080 (or 1280x720), 30 or 60 fps. OBS refuses while streaming or recording.',
    inputSchema: S({ base_width: num('Canvas width.'), base_height: num('Canvas height.'), output_width: num('Output width.'), output_height: num('Output height.'), fps: num('Frames per second, e.g. 30 or 60.'), fps_numerator: num('Advanced: exact fraction, e.g. 30000.'), fps_denominator: num('Advanced: e.g. 1001 for 29.97.') }),
    run: async (a) => {
      const d = {};
      if (a.base_width) d.baseWidth = a.base_width; if (a.base_height) d.baseHeight = a.base_height;
      if (a.output_width) d.outputWidth = a.output_width; if (a.output_height) d.outputHeight = a.output_height;
      if (a.fps) { d.fpsNumerator = a.fps; d.fpsDenominator = 1; }
      if (a.fps_numerator) { d.fpsNumerator = a.fps_numerator; d.fpsDenominator = a.fps_denominator || 1; }
      if (Object.keys(d).length) await obs.call('SetVideoSettings', d);
      const v = await obs.call('GetVideoSettings');
      return json({ base: `${v.baseWidth}x${v.baseHeight}`, output: `${v.outputWidth}x${v.outputHeight}`, fps: v.fpsNumerator / v.fpsDenominator });
    },
  },
  {
    name: 'obs_profile_setting', title: 'Read or change an OBS setting',
    description: 'Read or write one setting from the current OBS profile (the settings in OBS > Settings). Examples: category "Output" name "Mode" value "Simple"|"Advanced"; "SimpleOutput" "VBitrate" "6000" (video kbps); "SimpleOutput" "ABitrate" "160"; "SimpleOutput" "StreamEncoder"; "SimpleOutput" "RecFormat2" "mp4"; "SimpleOutput" "FilePath"; "Audio" "SampleRate"; "AdvOut" "Encoder"; "AdvOut" "RecFilePath". Leave value out to read. Stream keys are not stored here.',
    inputSchema: S({ category: str('Section, e.g. SimpleOutput.'), name: str('Setting name.'), value: str('New value (as text). Omit to read.') }, ['category', 'name']),
    run: async (a) => {
      need(a, 'category', 'name');
      if (a.value !== undefined) await obs.call('SetProfileParameter', { parameterCategory: a.category, parameterName: a.name, parameterValue: String(a.value) });
      const r = await obs.call('GetProfileParameter', { parameterCategory: a.category, parameterName: a.name });
      return json({ category: a.category, name: a.name, value: r.parameterValue, default: r.defaultParameterValue });
    },
  },
  {
    name: 'obs_set_stream_service', title: 'Choose Twitch / YouTube / custom',
    description: 'Point OBS at a streaming service WITHOUT touching the stream key. service examples: "Twitch", "YouTube - RTMPS", "YouTube - HLS", "Kick", "Facebook Live"; use server "auto" for the best ingest. For a custom RTMP destination set type "rtmp_custom" and give server (the URL). Afterwards check stream_key_present: if false, tell the user to paste their key into OBS (Settings > Stream) themselves, never into chat.',
    inputSchema: S({ service: str('Service name as shown in OBS, e.g. Twitch.'), server: str('Ingest server or "auto". For rtmp_custom: the full URL.'), type: { type: 'string', enum: ['rtmp_common', 'rtmp_custom'], description: 'Default rtmp_common.' } }, []),
    run: async (a) => {
      const type = a.type || 'rtmp_common';
      const settings = type === 'rtmp_common' ? { service: a.service, server: a.server || 'auto' } : { server: a.server };
      if (type === 'rtmp_common') need(a, 'service'); else need(a, 'server');
      if (/\/\/[^/]*@|\?/.test(settings.server || '')) throw new ObsError('That server URL seems to contain a login or key. Give only the plain server URL; the user enters secrets in OBS themselves.');
      await obs.call('SetStreamServiceSettings', { streamServiceType: type, streamServiceSettings: settings });
      return json(redactService(await obs.call('GetStreamServiceSettings')));
    },
  },
];

// ---------------------------------------------------------------- safety labels (MCP tool annotations)
const READ = { readOnlyHint: true, openWorldHint: false };
const EDIT = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const DESTROY = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
const PUBLIC = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
const LABELS = {
  obs_status: READ, obs_list_requests: READ, obs_scenes: READ, obs_screenshot: READ,
  obs_add_source: EDIT, obs_record: EDIT,
  obs_place_source: DESTROY, obs_set_visible: DESTROY, obs_audio: DESTROY, obs_set_video: DESTROY,
  obs_profile_setting: DESTROY, obs_set_stream_service: DESTROY, obs_manage_scene: DESTROY, obs_remove_source: DESTROY,
  obs_set_scene: PUBLIC, obs_request: PUBLIC, obs_stream: PUBLIC,
};

// ---------------------------------------------------------------- MCP over stdio
const INSTRUCTIONS =
  'You control OBS Studio through obs-websocket. Start with obs_status. Rules: (1) Going live is public: only start a stream after the user explicitly says to, via obs_stream with confirm_live=true. ' +
  '(2) Never ask for, accept or type a stream key: tell the user to paste it into OBS (Settings > Stream) themselves. (3) Before changing settings, scenes or sources the user may care about, say what you are about to change; ' +
  'prefer creating a NEW scene collection or profile over editing existing ones. (4) If OBS is not reachable, explain how to enable Tools > WebSocket Server Settings. ' +
  '(5) Use obs_screenshot to check your work visually. (6) Things OBS cannot do remotely: create stinger transitions, rearrange docks, sign in to Twitch/YouTube accounts, set global audio devices, grant macOS camera/screen permissions.';

const SUPPORTED = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => id !== undefined && send({ jsonrpc: '2.0', id, result });
  const error = (code, message) => id !== undefined && send({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    switch (method) {
      case 'initialize':
        return reply({
          protocolVersion: SUPPORTED.includes(params?.protocolVersion) ? params.protocolVersion : SUPPORTED[1],
          capabilities: { tools: {} }, serverInfo: { name: 'ogringo-obs-control', version: VERSION }, instructions: INSTRUCTIONS,
        });
      case 'ping': return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema, annotations: { title, ...LABELS[name] } })) });
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === params?.name);
        if (!tool) return error(-32602, `Unknown tool: ${params?.name}`);
        try { return reply(await tool.run(params.arguments || {})); }
        catch (e) { return reply(fail(e instanceof ObsError ? e.message : `Unexpected error: ${e.message}`)); }
      }
      default:
        if (id !== undefined) return error(-32601, `Method not found: ${method}`);
    }
  } catch (e) { error(-32603, e.message); }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => { if (!line.trim()) return; let m; try { m = JSON.parse(line); } catch { return; } handle(m); });
rl.on('close', () => { obs.close(); process.exit(0); });
process.on('uncaughtException', (e) => console.error('uncaught:', e));
process.on('unhandledRejection', (e) => console.error('unhandled:', e));
