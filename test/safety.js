// Safety checks. Run against test/mock_obs.py ONLY, never a real OBS: it tries to go live and expects to be refused.
const { spawn } = require('node:child_process');
const path = require('node:path');
const p = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], { env: process.env, stdio: ['pipe', 'pipe', 'inherit'] });
let next = 1; const waiters = new Map();
require('node:readline').createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); waiters.get(m.id)?.(m); });
const rpc = (method, params) => new Promise((res) => { const id = next++; waiters.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const tool = async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).result;
let bad = 0, n = 0;
const check = (label, ok) => { n++; if (!ok) bad++; console.log((ok ? 'PASS ' : 'FAIL ') + label); };
(async () => {
  const v = await tool('obs_status');
  if (!/"platform": "mock"/.test(v.content[0].text)) { console.log('Not the simulated OBS, stopping.'); p.kill(); process.exit(1); }
  const { tools } = (await rpc('tools/list')).result;
  check(`all ${tools.length} tools have a title and labels`, tools.length === 17 && tools.every((t) => t.title && typeof t.annotations.readOnlyHint === 'boolean' && (t.annotations.readOnlyHint || typeof t.annotations.destructiveHint === 'boolean')));
  const refused = [
    ['StartStream'], ['ToggleStream'], ['StartOutput', { outputName: 'adv_stream' }], ['ToggleOutput', { outputName: 'custom' }], ['StartOutput'],
    ['TriggerHotkeyByName', { hotkeyName: 'OBSBasic.StartStreaming' }], ['TriggerHotkeyByKeySequence', { keyId: 'OBS_KEY_F9' }],
    ['CallVendorRequest', { vendorName: 'x', requestType: 'start_all_streams' }],
    ['SetStreamServiceSettings', { streamServiceType: 'rtmp_custom', streamServiceSettings: { bearer_token: 'x' } }], ['RemoveProfile', { profileName: 'x' }],
  ];
  for (const [request_type, request_data] of refused) {
    const r = await tool('obs_request', { request_type, request_data });
    check(`refused by the plugin: ${request_type} ${JSON.stringify(request_data || {})}`, r.isError === true && !/unknown request/.test(r.content[0].text));
  }
  check('stream still off', JSON.parse((await tool('obs_stream', { action: 'status' })).content[0].text).outputActive === false);
  for (const [name, args] of [['obs_status', {}], ['obs_request', { request_type: 'GetStreamServiceSettings' }]])
    check(`no secrets in ${name}`, !/not-a-real/.test(JSON.stringify(await tool(name, args))));
  for (const server of ['rtmp://user:pw@example.com/app', 'rtmp://example.com/app?key=abc'])
    check(`server URL with a secret refused: ${server}`, (await tool('obs_set_stream_service', { type: 'rtmp_custom', server })).isError === true);
  check('plain custom server accepted', !(await tool('obs_set_stream_service', { type: 'rtmp_custom', server: 'rtmp://example.com/app' })).isError);
  const name = 'safety_text'; await tool('obs_add_source', { scene: 'GAMING MAIN', name, type: 'text', text: 'x' });
  const it = JSON.parse((await tool('obs_scenes', { include_items: true })).content[0].text).items['GAMING MAIN'].find((i) => i.source === name);
  check(`text source uses the kind this OBS has: ${it?.kind}`, it?.kind === (process.env.MOCK_TEXT_KIND || 'text_ft2_source_v2'));
  await tool('obs_remove_source', { name });
  console.log(bad ? `\n${bad} FAILED` : `\nALL PASSED (${n})`); p.kill(); process.exit(bad ? 1 : 0);
})();
