"""Tiny simulated OBS (obs-websocket v5) so the server can be tested without OBS. Not a full OBS."""
import asyncio, base64, hashlib, json, os, sys, websockets

PASSWORD = os.environ.get("MOCK_PASSWORD", "")
PORT = int(os.environ.get("MOCK_PORT", "14455"))
state = {
  "scenes": ["STARTING SOON", "GAMING MAIN"], "current": "STARTING SOON", "next_id": 1,
  "items": {"STARTING SOON": [], "GAMING MAIN": []}, "inputs": {},
  "video": dict(baseWidth=1920, baseHeight=1080, outputWidth=1920, outputHeight=1080, fpsNumerator=60, fpsDenominator=1),
  "params": {("Output", "Mode"): "Advanced"}, "streaming": False,
  "service": {"streamServiceType": "rtmp_common", "streamServiceSettings": {"service": "Twitch", "server": "auto", "key": "not-a-real-key", "bearer_token": "not-a-real-token", "password": "not-a-real-pass"}},
}
log = []

def ok(data=None): return True, 100, data or {}
def bad(code, c): return False, code, {"_c": c}

def handle(t, d):
  d = d or {}; log.append(t)
  if t == "GetVersion": return ok({"obsVersion": "33.0.3", "obsWebSocketVersion": "5.7.6", "platformDescription": "mock", "availableRequests": [f"Req{i}" for i in range(151)]})
  if t == "GetVideoSettings": return ok(state["video"])
  if t == "SetVideoSettings": state["video"].update(d); return ok()
  if t == "GetCurrentProgramScene": return ok({"sceneName": state["current"], "currentProgramSceneName": state["current"]})
  if t == "SetCurrentProgramScene":
    if d["sceneName"] not in state["scenes"]: return bad(600, "No scene")
    state["current"] = d["sceneName"]; return ok()
  if t == "GetSceneList": return ok({"currentProgramSceneName": state["current"], "scenes": [{"sceneName": s, "sceneIndex": i} for i, s in enumerate(reversed(state["scenes"]))]})
  if t == "CreateScene":
    if d["sceneName"] in state["scenes"] or d["sceneName"] in state["inputs"]: return bad(601, "already exists")
    state["scenes"].append(d["sceneName"]); state["items"][d["sceneName"]] = []; return ok({"sceneUuid": "u"})
  if t == "RemoveScene":
    if d["sceneName"] not in state["scenes"]: return bad(600, "not found")
    state["scenes"].remove(d["sceneName"]); state["items"].pop(d["sceneName"]); return ok()
  if t == "SetSceneName":
    i = state["scenes"].index(d["sceneName"]); state["scenes"][i] = d["newSceneName"]; state["items"][d["newSceneName"]] = state["items"].pop(d["sceneName"]); return ok()
  if t == "CreateInput":
    n = d["inputName"]
    if n in state["inputs"] or n in state["scenes"]: return bad(601, "source already exists")
    state["inputs"][n] = {"kind": d["inputKind"], "settings": d.get("inputSettings", {}), "muted": False, "db": 0.0}
    sid = state["next_id"]; state["next_id"] += 1
    state["items"][d["sceneName"]].append({"sceneItemId": sid, "sourceName": n, "inputKind": d["inputKind"], "sceneItemEnabled": d.get("sceneItemEnabled", True), "transform": {}})
    return ok({"sceneItemId": sid})
  if t == "CreateSceneItem":
    sid = state["next_id"]; state["next_id"] += 1
    state["items"][d["sceneName"]].append({"sceneItemId": sid, "sourceName": d["sourceName"], "inputKind": None, "sceneItemEnabled": d.get("sceneItemEnabled", True), "transform": {}}); return ok({"sceneItemId": sid})
  if t == "RemoveInput":
    if d["inputName"] not in state["inputs"]: return bad(600, "no such input")
    state["inputs"].pop(d["inputName"])
    for s in state["items"].values(): s[:] = [i for i in s if i["sourceName"] != d["inputName"]]
    return ok()
  if t == "GetSceneItemList": return ok({"sceneItems": state["items"][d["sceneName"]]})
  if t == "GetSceneItemId":
    for i in state["items"].get(d["sceneName"], []):
      if i["sourceName"] == d["sourceName"]: return ok({"sceneItemId": i["sceneItemId"]})
    return bad(600, "no such item")
  if t == "SetSceneItemEnabled":
    for i in state["items"][d["sceneName"]]:
      if i["sceneItemId"] == d["sceneItemId"]: i["sceneItemEnabled"] = d["sceneItemEnabled"]; return ok()
    return bad(600, "no item")
  if t == "SetSceneItemTransform":
    if d["sceneItemTransform"].get("boundsType") not in ("OBS_BOUNDS_SCALE_INNER", "OBS_BOUNDS_SCALE_OUTER", "OBS_BOUNDS_STRETCH"): return bad(400, "boundsType invalid")
    for i in state["items"][d["sceneName"]]:
      if i["sceneItemId"] == d["sceneItemId"]: i["transform"] = d["sceneItemTransform"]; return ok()
    return bad(600, "no item")
  if t in ("GetInputMute", "GetInputVolume", "SetInputMute", "SetInputVolume"):
    inp = state["inputs"].get(d["inputName"])
    if not inp: return bad(600, "no input")
    if t == "SetInputMute": inp["muted"] = d["inputMuted"]; return ok()
    if t == "SetInputVolume": inp["db"] = d["inputVolumeDb"]; return ok()
    return ok({"inputMuted": inp["muted"]} if t == "GetInputMute" else {"inputVolumeDb": inp["db"], "inputVolumeMul": 1})
  if t == "GetSourceScreenshot": return ok({"imageData": "data:image/jpeg;base64," + base64.b64encode(os.urandom(3000)).decode()})
  if t == "GetRecordStatus": return ok({"outputActive": False, "outputPaused": False, "outputTimecode": "00:00:00.000"})
  if t == "GetStreamStatus": return ok({"outputActive": state["streaming"], "outputReconnecting": False, "outputTimecode": "00:00:00.000", "outputSkippedFrames": 0})
  if t == "StartStream": state["streaming"] = True; return ok()
  if t == "StopStream": state["streaming"] = False; return ok()
  if t == "GetInputKindList": return ok({"inputKinds": ["image_source", os.environ.get("MOCK_TEXT_KIND", "text_ft2_source_v2")]})
  if t == "GetStats": return ok({"cpuUsage": 3.14159, "activeFps": 59.9, "renderSkippedFrames": 0})
  if t == "GetProfileList": return ok({"currentProfileName": "Mock Profile", "profiles": ["Mock Profile"]})
  if t == "GetSceneCollectionList": return ok({"currentSceneCollectionName": "Mock Collection", "sceneCollections": ["Mock Collection"]})
  if t == "GetProfileParameter": return ok({"parameterValue": state["params"].get((d["parameterCategory"], d["parameterName"])), "defaultParameterValue": None})
  if t == "SetProfileParameter": state["params"][(d["parameterCategory"], d["parameterName"])] = d["parameterValue"]; return ok()
  if t == "GetStreamServiceSettings": return ok(json.loads(json.dumps(state["service"])))
  if t == "SetStreamServiceSettings":
    state["service"]["streamServiceType"] = d["streamServiceType"]
    keep = state["service"]["streamServiceSettings"].get("key")
    state["service"]["streamServiceSettings"] = {**d["streamServiceSettings"], **({"key": keep} if keep else {})}; return ok()
  return bad(204, f"unknown request {t}")

async def conn(ws):
  hello = {"obsWebSocketVersion": "5.7.6", "rpcVersion": 1}
  salt, chal = "salt123", "challenge456"
  if PASSWORD: hello["authentication"] = {"challenge": chal, "salt": salt}
  await ws.send(json.dumps({"op": 0, "d": hello}))
  ident = json.loads(await ws.recv())
  if PASSWORD:
    secret = base64.b64encode(hashlib.sha256((PASSWORD + salt).encode()).digest()).decode()
    exp = base64.b64encode(hashlib.sha256((secret + chal).encode()).digest()).decode()
    if ident["d"].get("authentication") != exp: await ws.close(4009, "Authentication failed"); return
  await ws.send(json.dumps({"op": 2, "d": {"negotiatedRpcVersion": 1}}))
  async for raw in ws:
    m = json.loads(raw)
    if m["op"] != 6: continue
    d = m["d"]; res, code, data = handle(d["requestType"], d.get("requestData"))
    st = {"result": res, "code": code}
    if not res: st["comment"] = data.pop("_c", "")
    await ws.send(json.dumps({"op": 7, "d": {"requestType": d["requestType"], "requestId": d["requestId"], "requestStatus": st, "responseData": data}}))

async def main():
  async with websockets.serve(conn, "127.0.0.1", PORT, subprotocols=["obswebsocket.json"]):
    print("mock OBS on", PORT, flush=True); await asyncio.Future()
asyncio.run(main())
