#!/usr/bin/env python3
"""End-to-end test of the patched Firefox: relay_test.py <firefox binary>.

A fake relay plays the proxy: it answers STUN as if each client's public
address were 198.51.100.77, .78, ... (one address per client, like two peers
behind two different proxies) and forwards datagrams between the peers of the
page. A listener on the machine's own network address detects any direct
(leaked) UDP.

The same-address variant (both peers mapped to one public IP, different
ports) also runs and is printed as a diagnostic: two profiles behind the very
same proxy exit calling each other is not the product case, so it does not
gate the result, but its outcome stays visible in the log either way.
"""
import asyncio, collections, http.server, json, os, socket, struct, subprocess, sys, tempfile, threading, time, urllib.request

FIREFOX = sys.argv[1] if len(sys.argv) > 1 else ""
RELAY_PORT, COOKIE = 9999, bytes.fromhex("2112a442")
PUBLIC_BASE = "198.51.100."
probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); probe.connect(("192.0.2.1", 9))
LAN = probe.getsockname()[0]; probe.close()

leaked, relayed = [], []
relay_state = {"mode": "distinct", "clients": []}
relay_lock = threading.Lock()

def mapped_addr(index):
    """The public address the fake relay assigns to client `index`."""
    if relay_state["mode"] == "same":
        return PUBLIC_BASE + "77", 40000 + index
    return PUBLIC_BASE + str(77 + index), 40000

def reset_relay(mode):
    with relay_lock:
        relay_state["mode"] = mode
        relay_state["clients"] = []
        leaked.clear(); relayed.clear()

def classify(payload):
    if payload[:2] == b"\0\1":
        return "stun-request"
    if payload[:2] == b"\1\1":
        return "stun-response"
    if payload and 20 <= payload[0] <= 63:
        return "dtls"
    if payload and 128 <= payload[0] <= 191:
        return "rtp"
    return "other"

def direct_listener():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind((LAN, 3479))
    while True:
        leaked.append(s.recvfrom(2048)[1])

def relay():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("127.0.0.1", RELAY_PORT))
    frame = lambda ip, port, data: b"\0\0\0\1" + socket.inet_aton(ip) + struct.pack(">H", port) + data
    while True:
        data, source = s.recvfrom(65535)
        if len(data) < 10 or data[:4] != b"\0\0\0\1":
            continue
        ip, port, payload = socket.inet_ntoa(data[4:8]), struct.unpack(">H", data[8:10])[0], data[10:]
        with relay_lock:
            clients = relay_state["clients"]
            if source not in clients:
                clients.append(source)
            sender = clients.index(source)
            relayed.append((ip, port, classify(payload), len(payload)))
            peer = next((i for i in range(len(clients)) if mapped_addr(i) == (ip, port)), None)
            clients_snapshot = list(clients)
        if peer is not None:
            src_ip, src_port = mapped_addr(sender)
            s.sendto(frame(src_ip, src_port, payload), clients_snapshot[peer])
        elif port in (3478, 3479) and payload[:2] == b"\0\1":
            mapped_ip, mapped_port = mapped_addr(sender)
            xport = struct.pack(">H", mapped_port ^ 0x2112)
            xaddr = bytes(a ^ b for a, b in zip(socket.inet_aton(mapped_ip), COOKIE))
            answer = b"\1\1\0\x0c" + payload[4:20] + b"\0\x20\0\x08\0\1" + xport + xaddr
            s.sendto(frame(ip, port, answer), source)

async def socks(reader, writer):
    async def pipe(r, w):
        try:
            while chunk := await r.read(65536):
                w.write(chunk); await w.drain()
        except Exception:
            pass
        finally:
            w.close()
    try:
        _, count = await reader.readexactly(2); await reader.readexactly(count); writer.write(b"\5\0")
        _, _, _, kind = await reader.readexactly(4)
        if kind == 3:
            host = (await reader.readexactly((await reader.readexactly(1))[0])).decode()
        else:
            host = str(await reader.readexactly(4 if kind == 1 else 16))
        await reader.readexactly(2)
        if host != "site.test":
            writer.close(); return
        upstream_reader, upstream_writer = await asyncio.open_connection("127.0.0.1", 8766)
        writer.write(b"\5\0\0\1" + bytes(6))
        await asyncio.gather(pipe(reader, upstream_writer), pipe(upstream_reader, writer))
    except Exception:
        writer.close()

async def socks_main():
    async with await asyncio.start_server(socks, "127.0.0.1", 1080) as server:
        await server.serve_forever()

# Signaling must not lose candidates: trickled candidates are queued until the
# receiving peer has a remote description, gathering is awaited before the SDP
# is exchanged, and every state transition, addIceCandidate error and
# candidate-pair counter is recorded so a failure says where it stopped.
PAGE = """<script>
window.out={candidates:[],received:"",states:[],errors:[],stats:[],sdpCandidates:[],done:false,doneReason:""};
const cfg={iceServers:[{urls:["stun:93.184.216.34:3478","stun:__LAN__:3479"]}]};
const a=new RTCPeerConnection(cfg), b=new RTCPeerConnection(cfg);
const peers={a:a,b:b}, pending={a:[],b:[]}, remoteSet={a:false,b:false};
function finish(reason){if(!out.done){out.done=true;out.doneReason=reason;}}
async function addCandidate(who,candidate){
  if(!remoteSet[who]){pending[who].push(candidate);return;}
  try{await peers[who].addIceCandidate(candidate);}
  catch(e){out.errors.push(who+" addIceCandidate: "+e.name+" "+e.message);}
}
for(const who of ["a","b"]){
  const pc=peers[who], other=who==="a"?"b":"a";
  pc.onicecandidate=e=>{if(e.candidate&&e.candidate.candidate){
    out.candidates.push(e.candidate.candidate);addCandidate(other,e.candidate);}};
  pc.oniceconnectionstatechange=()=>{out.states.push(who+" ice="+pc.iceConnectionState);
    if(a.iceConnectionState==="failed"&&b.iceConnectionState==="failed")finish("ice-failed");};
  pc.onicecandidateerror=e=>out.errors.push(who+" candidateerror "+e.errorCode+" "+e.errorText+" "+(e.url||""));
  pc.onicegatheringstatechange=()=>out.states.push(who+" gathering="+pc.iceGatheringState);
  pc.onconnectionstatechange=()=>out.states.push(who+" connection="+pc.connectionState);
}
const d=a.createDataChannel("x");
d.onopen=()=>{out.states.push("datachannel open");d.send("through-the-relay");};
d.onerror=e=>out.errors.push("datachannel: "+(e.error?e.error.message:e.type));
b.ondatachannel=e=>{e.channel.onmessage=m=>{out.received=m.data;finish("received");};};
function waitGathering(pc,who){
  if(pc.iceGatheringState==="complete")return Promise.resolve();
  return new Promise(resolve=>{
    const timer=setTimeout(()=>{out.states.push(who+" gathering timeout");resolve();},10000);
    pc.addEventListener("icegatheringstatechange",()=>{
      if(pc.iceGatheringState==="complete"){clearTimeout(timer);resolve();}});
  });
}
async function flush(who){remoteSet[who]=true;for(const c of pending[who].splice(0))await addCandidate(who,c);}
setInterval(async()=>{
  const rows=[];
  for(const who of ["a","b"]){
    try{const stats=await peers[who].getStats();
      stats.forEach(s=>{if(s.type==="local-candidate"||s.type==="remote-candidate")
        rows.push({peer:who,type:s.type,candidateType:s.candidateType,address:s.address,port:s.port,protocol:s.protocol});
        if(s.type==="candidate-pair")rows.push({peer:who,state:s.state,
        nominated:!!s.nominated,requestsSent:s.requestsSent??null,
        requestsReceived:s.requestsReceived??null,responsesSent:s.responsesSent??null,
        responsesReceived:s.responsesReceived??null,bytesSent:s.bytesSent??null,
        bytesReceived:s.bytesReceived??null});});
    }catch(e){}
  }
  out.stats=rows;
},1000);
setTimeout(()=>finish("timeout"),18000);
(async()=>{
  try{
    await a.setLocalDescription();await waitGathering(a,"a");
    await b.setRemoteDescription(a.localDescription);await flush("b");
    await b.setLocalDescription();await waitGathering(b,"b");
    await a.setRemoteDescription(b.localDescription);await flush("a");
    for(const who of ["a","b"]){
      const sdp=peers[who].localDescription?peers[who].localDescription.sdp:"";
      for(const line of sdp.split(/\\r?\\n/))
        if(line.includes("candidate:"))out.sdpCandidates.push(who+" "+line.trim());
    }
  }catch(e){out.errors.push("signaling: "+e.name+" "+e.message);finish("signaling-error");}
})();
</script>""".replace("__LAN__", LAN)

class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.send_header("Content-Type", "text/html"); self.end_headers()
        self.wfile.write(PAGE.encode())
    def log_message(self, *args):
        pass

def driver(method, path, body=None):
    request = urllib.request.Request("http://127.0.0.1:4555" + path, method=method,
        data=None if body is None else json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(request, timeout=90))["value"]

def browse(relay_port, proxied, mode="distinct"):
    env = dict(os.environ)
    env.pop("KUN_UDP_RELAY", None)
    if relay_port:
        env["KUN_UDP_RELAY"] = str(relay_port)
    # ICE internals, printed only when a relay browse fails to connect, so a
    # failed CI cycle still says where pairing/checking stopped.
    log_file = tempfile.NamedTemporaryFile(prefix="kun-ice-", suffix=".log", delete=False)
    log_file.close()
    env["MOZ_LOG"] = "timestamp,mtransport:4"
    env["MOZ_LOG_FILE"] = log_file.name
    gecko = subprocess.Popen(["geckodriver", "--port", "4555"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(2)
    prefs = {
        "network.process.enabled": False, "media.peerconnection.mtransport_process": False,
        "media.peerconnection.ice.no_host": True, "media.peerconnection.ice.default_address_only": True,
    }
    if proxied:
        prefs.update({
            "media.peerconnection.ice.proxy_only": True, "media.peerconnection.ice.proxy_only_if_behind_proxy": True,
            "network.proxy.type": 1, "network.proxy.socks": "127.0.0.1", "network.proxy.socks_port": 1080,
            "network.proxy.socks_version": 5, "network.proxy.socks_remote_dns": True,
            "network.proxy.failover_direct": False,
        })
    reset_relay(mode)
    try:
        session = driver("POST", "/session", {"capabilities": {"alwaysMatch": {"moz:firefoxOptions": {
            "binary": FIREFOX, "args": ["-headless"], "prefs": prefs}}}})["sessionId"]
        url = "http://site.test/" if proxied else "http://127.0.0.1:8766/"
        driver("POST", f"/session/{session}/url", {"url": url})
        deadline = time.time() + 35
        while time.time() < deadline:
            done = driver("POST", f"/session/{session}/execute/sync",
                          {"script": "const o=(window.wrappedJSObject||window).out;return !!(o&&o.done)", "args": []})
            if done:
                break
            time.sleep(0.5)
        result = driver("POST", f"/session/{session}/execute/sync", {"script": "return (window.wrappedJSObject || window).out", "args": []})
        driver("DELETE", f"/session/{session}")
    finally:
        gecko.kill(); gecko.wait()
    summary = collections.Counter(f"{ip}:{port} {kind}" for ip, port, kind, _ in relayed)
    result.update(leaked=len(leaked), relayed=len(relayed), relaySummary=dict(summary))
    if relay_port and not result.get("received"):
        try:
            # MOZ_LOG_FILE is a base name: Firefox writes <base>.moz_log and
            # per-child-process siblings, not the exact path.
            import glob
            lines = []
            for path in sorted(glob.glob(log_file.name + "*")):
                lines += open(path, errors="replace").read().splitlines()
            interesting = [l for l in lines if any(k in l for k in
                           ("ICE", "CAND", "PAIR", "STUN", "candidate", "pair"))]
            print(f"--- mtransport log tail ({len(interesting)} lines) ---", flush=True)
            for line in interesting[-120:]:
                print(line[:300], flush=True)
            print("--- end mtransport log ---", flush=True)
        except OSError as e:
            print("mtransport log unreadable:", e, flush=True)
    return result

def main():
    threading.Thread(target=direct_listener, daemon=True).start()
    threading.Thread(target=relay, daemon=True).start()
    threading.Thread(target=lambda: asyncio.run(socks_main()), daemon=True).start()
    web = http.server.ThreadingHTTPServer(("127.0.0.1", 8766), Page)
    threading.Thread(target=web.serve_forever, daemon=True).start()

    failures = []
    def check(name, condition):
        print(("PASS " if condition else "FAIL ") + name, flush=True)
        if not condition:
            failures.append(name)

    control = browse(None, proxied=False); print("control", control, flush=True)
    check("the leak detector sees direct UDP without a proxy", control["leaked"] > 0)
    on = browse(RELAY_PORT, proxied=True); print("relay on (distinct public addresses)", on, flush=True)
    check("srflx candidates show the relay's public addresses",
          any(PUBLIC_BASE + "77" in c and "typ srflx" in c for c in on["candidates"]) and
          any(PUBLIC_BASE + "78" in c and "typ srflx" in c for c in on["candidates"]))
    check("no candidate carries the local address", not any(LAN in c for c in on["candidates"]))
    check("data flows between peers through the relay", on["received"] == "through-the-relay")
    check("no direct UDP with the relay on", on["leaked"] == 0)
    same = browse(RELAY_PORT, proxied=True, mode="same")
    print("DIAG relay on (same public address for both peers, not gating)", same, flush=True)
    down = browse(9, proxied=True); print("relay down", down, flush=True)
    check("fails closed when the relay is down", down["leaked"] == 0 and not down["candidates"])
    off = browse(None, proxied=True); print("relay off", off, flush=True)
    check("unchanged without the variable: no UDP at all", off["leaked"] == 0 and off["relayed"] == 0)
    sys.exit(1 if failures else 0)

if __name__ == "__main__":
    main()
