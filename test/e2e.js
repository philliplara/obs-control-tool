// End-to-end test against a LIVE OBS. Creates one throwaway scene (ZZ_MCP_TEST) and removes it again.
const { spawn } = require('node:child_process');
const path = require('node:path');
const p = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], { env: process.env, stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '', next = 1; const waiters = new Map();
p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l); const w = waiters.get(m.id); if (w) { waiters.delete(m.id); w(m); } } });
const rpc = (method, params) => new Promise((res) => { const id = next++; waiters.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const tool = async (name, args = {}) => { const r = (await rpc('tools/call', { name, arguments: args })).result; return r; };
const txt = (r) => r.content.find((c) => c.type === 'text')?.text ?? '';
const results = [];
const check = (label, ok, extra = '') => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + label + (extra ? '  ' + extra : '')); };

(async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } });
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  console.log('node', process.version, '| server', init.result.serverInfo.name, init.result.serverInfo.version);

  let r = await tool('obs_status'); let s = JSON.parse(txt(r));
  check('obs_status', !r.isError && s.obs_version, `OBS ${s.obs_version}, collection "${s.scene_collection}", scene "${s.current_scene}", key present: ${s.stream_destination.stream_key_present}`);
  check('stream key never exposed', !/"key"/.test(txt(r)));
  const live = s.streaming.active || s.recording.active;
  check('not live/recording (safe to test)', !live); if (live) process.exit(1);

  r = await tool('obs_scenes'); check('obs_scenes', !r.isError, JSON.parse(txt(r)).scenes.join(', '));
  r = await tool('obs_list_requests'); check('obs_list_requests', JSON.parse(txt(r)).requests.length > 100, JSON.parse(txt(r)).requests.length + ' requests');
  r = await tool('obs_profile_setting', { category: 'Output', name: 'Mode' }); check('obs_profile_setting (read)', !r.isError, txt(r).replace(/\s+/g, ' '));
  r = await tool('obs_screenshot', { source: s.current_scene, width: 480 }); const img = r.content.find((c) => c.type === 'image');
  check('obs_screenshot', !r.isError && img && img.data.length > 1000, img ? `${img.mimeType}, ${img.data.length} base64 chars` : txt(r));
  r = await tool('obs_stream', { action: 'start' }); check('going live refused without confirm_live', r.isError === true);
  r = await tool('obs_request', { request_type: 'StartStream' }); check('generic StartStream refused', r.isError === true);

  // ---- write test on a throwaway scene
  const T = 'ZZ_MCP_TEST';
  try {
    r = await tool('obs_manage_scene', { action: 'create', scene: T }); check('create scene', !r.isError, txt(r).replace(/\s+/g, ' '));
    r = await tool('obs_add_source', { scene: T, name: 'ZZ_mcp_bg', type: 'color', color: '#1A0F2E' }); check('add color source (fit to canvas)', !r.isError, txt(r).replace(/\s+/g, ' '));
    r = await tool('obs_add_source', { scene: T, name: 'ZZ_mcp_text', type: 'text', text: 'Teste do Claude', x: 100, y: 100, width: 600, height: 120 }); check('add text source in a box', !r.isError, txt(r).replace(/\s+/g, ' '));
    r = await tool('obs_place_source', { scene: T, source: 'ZZ_mcp_text', x: 200, y: 300, width: 800, height: 200 }); check('place source', !r.isError);
    r = await tool('obs_set_visible', { scene: T, source: 'ZZ_mcp_text', visible: false }); check('hide source', !r.isError);
    r = await tool('obs_scenes', { include_items: true }); const items = JSON.parse(txt(r)).items[T] || [];
    check('scene contains both sources, text hidden', items.length === 2 && items.find((i) => i.source === 'ZZ_mcp_text')?.visible === false, JSON.stringify(items.map((i) => [i.source, i.visible])));
    r = await tool('obs_add_source', { scene: T, name: 'ZZ_mcp_bg', type: 'color', color: 'nope' }); check('bad color rejected cleanly', r.isError === true, txt(r));
  } finally {
    await tool('obs_remove_source', { name: 'ZZ_mcp_bg' }); await tool('obs_remove_source', { name: 'ZZ_mcp_text' });
    r = await tool('obs_manage_scene', { action: 'delete', scene: T }); check('cleanup: delete throwaway scene', !r.isError);
    for (let i = 0; i < 10; i++) { r = await tool('obs_scenes'); if (!JSON.parse(txt(r)).scenes.includes(T)) break; await new Promise((ok) => setTimeout(ok, 300)); } // real OBS applies removals a moment later
    check('cleanup verified, scene list restored', !JSON.parse(txt(r)).scenes.includes(T), JSON.parse(txt(r)).scenes.join(', '));
  }
  console.log(results.every(Boolean) ? '\nALL PASSED (' + results.length + ')' : '\nSOME FAILED');
  p.kill(); process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error('test crashed', e); p.kill(); process.exit(2); });
