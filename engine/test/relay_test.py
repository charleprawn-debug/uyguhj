#!/usr/bin/env python3
"""End-to-end test of the patched Firefox: relay_test.py <firefox binary>.

A fake relay plays the proxy: it answers STUN as if the client's public address
were 198.51.100.x and forwards datagrams between the two peers of the page. A
listener on the machine's own network address detects any direct (leaked) UDP.
"""
import asyncio, functools, http.server, json, os, socket, struct, subprocess, sys, threading, time, urllib.request

FIREFOX, RELAY_PORT, COOKIE = sys.argv[1], 9999, bytes.fromhex("2112a442")
PUBLIC = "198.51.100.77"
probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); probe.connect(("192.0.2.1", 9))
LAN = probe.getsockname()[0]; probe.close()

leaked, relayed = [], []

def direct_listener():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind((LAN, 3479))
    while True:
        leaked.append(s.recvfrom(2048)[1])

def relay():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("127.0.0.1", RELAY_PORT))
    clients = []
    frame = lambda ip, port, data: b"\0\0\0\1" + socket.inet_aton(ip) + struct.pack(">H", port) + data
    while True:
        data, source = s.recvfrom(65535)
        if len(data) < 10 or data[:4] != b"\0\0\0\1":
            continue
        ip, port, payload = socket.inet_ntoa(data[4:8]), struct.unpack(">H", data[8:10])[0], data[10:]
        relayed.append((ip, port))
        if source not in clients:
            clients.append(source)
        mapped = 40000 + clients.index(source)
        if ip == PUBLIC and 0 <= port - 40000 < len(clients):
            s.sendto(frame(PUBLIC, mapped, payload), clients[port - 40000])
        elif port in (3478, 3479) and payload[:2] == b"\0\1":
            xport = struct.pack(">H", mapped ^ 0x2112)
            xaddr = bytes(a ^ b for a, b in zip(socket.inet_aton(PUBLIC), COOKIE))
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

PAGE = """<script>
window.out={candidates:[],received:""};
const cfg={iceServers:[{urls:["stun:93.184.216.34:3478","stun:%s:3479"]}]};
const a=new RTCPeerConnection(cfg), b=new RTCPeerConnection(cfg);
a.onicecandidate=e=>{if(e.candidate&&e.candidate.candidate){out.candidates.push(e.candidate.candidate);b.addIceCandidate(e.candidate)}};
b.onicecandidate=e=>{if(e.candidate&&e.candidate.candidate){out.candidates.push(e.candidate.candidate);a.addIceCandidate(e.candidate)}};
const d=a.createDataChannel("x"); d.onopen=()=>d.send("through-the-relay");
b.ondatachannel=e=>e.channel.onmessage=m=>{out.received=m.data};
(async()=>{await a.setLocalDescription();await b.setRemoteDescription(a.localDescription);
await b.setLocalDescription();await a.setRemoteDescription(b.localDescription)})();
</script>""" % LAN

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

def browse(relay_port, proxied):
    env = dict(os.environ)
    env.pop("KUN_UDP_RELAY", None)
    if relay_port:
        env["KUN_UDP_RELAY"] = str(relay_port)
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
    leaked.clear(); relayed.clear()
    try:
        session = driver("POST", "/session", {"capabilities": {"alwaysMatch": {"moz:firefoxOptions": {
            "binary": FIREFOX, "args": ["-headless"], "prefs": prefs}}}})["sessionId"]
        url = "http://site.test/" if proxied else "http://127.0.0.1:8766/"
        driver("POST", f"/session/{session}/url", {"url": url})
        time.sleep(20)
        result = driver("POST", f"/session/{session}/execute/sync", {"script": "return (window.wrappedJSObject || window).out", "args": []})
        driver("DELETE", f"/session/{session}")
    finally:
        gecko.kill(); gecko.wait()
    result.update(leaked=len(leaked), relayed=len(relayed))
    return result

threading.Thread(target=direct_listener, daemon=True).start()
threading.Thread(target=relay, daemon=True).start()
threading.Thread(target=lambda: asyncio.run(socks_main()), daemon=True).start()
web = http.server.ThreadingHTTPServer(("127.0.0.1", 8766), Page)
threading.Thread(target=web.serve_forever, daemon=True).start()

failures = []
def check(name, condition):
    print(("PASS " if condition else "FAIL ") + name)
    if not condition:
        failures.append(name)

control = browse(None, proxied=False); print("control", control)
check("the leak detector sees direct UDP without a proxy", control["leaked"] > 0)
on = browse(RELAY_PORT, proxied=True); print("relay on", on)
check("srflx candidate shows the relay's public address", any(PUBLIC in c and "typ srflx" in c for c in on["candidates"]))
check("no candidate carries the local address", not any(LAN in c for c in on["candidates"]))
check("data flows between peers through the relay", on["received"] == "through-the-relay")
check("no direct UDP with the relay on", on["leaked"] == 0)
down = browse(9, proxied=True); print("relay down", down)
check("fails closed when the relay is down", down["leaked"] == 0 and not down["candidates"])
off = browse(None, proxied=True); print("relay off", off)
check("unchanged without the variable: no UDP at all", off["leaked"] == 0 and off["relayed"] == 0)
sys.exit(1 if failures else 0)
