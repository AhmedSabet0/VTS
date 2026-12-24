"""Drives the packet simulator in a real browser, on the real design, and checks what it does.

    pip install playwright && playwright install chromium
    DEMO_MODE=1 ADMIN_PASSWORD=admin12345 python -m uvicorn app.main:app --port 8080 &
    python tests/test_simulator_ui.py [http://127.0.0.1:8080] [path to a Chrome binary]
"""

import sys

from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8080"
CHROME = sys.argv[2] if len(sys.argv) > 2 else None

CHECKS = r"""
async ()=>{ const W=(t)=>new Promise(r=>setTimeout(r,t)); const out=[]; const T=(n,c,x)=>out.push((c?'ok   ':'FAIL ')+n+(c?'':' -> '+JSON.stringify(x)));
 PKT.open(); await W(400); PKT.setRunMode('rt'); const it=PKT.items(), net=()=>PKT.net(), g=(x)=>net().nodes.get(x);
 const tun=(a,b)=>{const t=net().tunnel(g(a),g(b));return t&&t.src.color;}; const ck=(a,b,app)=>NetEngine.check(net(),a,b,app);
 const SH='BR-SHALOFA/VTS-RIU-SH01', IL='10.1.1.20';
 T('baseline', ck(SH,IL).ok, ck(SH,IL));
 T('VM reachable by address', ck(SH,'10.1.1.24').ok); T('VM found by name', PKT.find('VTS-SF-IS01',5).some(x=>x.ip==='10.1.1.24'), PKT.find('VTS-SF-IS01',5));
 // power
 PKT.setTool('power'); PKT.clickItem(it.get('DC-ISMAILIA01-CE01')); await W(50);
 T('CE01 off: CE02 carries it', ck(SH,IL).ok && net().tunnel(g('BR-SHALOFA-CE01'),g('DC-ISMAILIA01-CE02')), ck(SH,IL));
 const path=(a,b)=>{const r=new NetEngine.Run(net());const f=r.send({src:a,dst:b});r.drain();return r.events.map(e=>e.at);};
 T('  through CE02', path(SH,IL).includes('DC-ISMAILIA01-CE02'), path(SH,IL));
 PKT.clickItem(it.get('DC-ISMAILIA01-CE01'));
 T('CE01 on again: preferred', path(SH,IL).includes('DC-ISMAILIA01-CE01') && !path(SH,IL).includes('DC-ISMAILIA01-CE02'));
 PKT.clickItem(it.get('DC-ISMAILIA01-FW01')); T('FW01 off: FW02 takes over', ck(SH,IL).ok && path(SH,IL).includes('DC-ISMAILIA01-FW02'), ck(SH,IL)); PKT.clickItem(it.get('DC-ISMAILIA01-FW01'));
 PKT.clickItem(it.get('DC-ISMAILIA01-U-SW02')); T('U-SW02 off: Shalofa on private1', tun('BR-SHALOFA-CE01','DC-ISMAILIA01-CE01')==='private1' && ck(SH,IL).ok, [tun('BR-SHALOFA-CE01','DC-ISMAILIA01-CE01'),ck(SH,IL)]);
 // move the cable to the backup port while SW02 is down
 const bk=[...net().cables.values()].find(c=>c.backup&&c.da==='DC-ISMAILIA01-U-SW01'&&c.db==='BR-SHALOFA-CE01'); PKT.patch(bk,true);
 T('cable moved to U-SW01: mpls back', tun('BR-SHALOFA-CE01','DC-ISMAILIA01-CE01')==='mpls', [bk&&bk.id,tun('BR-SHALOFA-CE01','DC-ISMAILIA01-CE01')]);
 PKT.patch(net().cables.get(bk.id),false); PKT.clickItem(it.get('DC-ISMAILIA01-U-SW02')); T('all back: mpls', tun('BR-SHALOFA-CE01','DC-ISMAILIA01-CE01')==='mpls' && PKT.ST.unplugged.size===0);
 // DCI
 const dci=[...net().cables.values()].filter(c=>!c.backup&&c.a[0].includes('U-SW')&&c.b[0].includes('U-SW')); T('three inter-DC links', dci.length===3, dci.map(c=>c.id));
 const ip=dci.find(c=>/ISMAILIA/.test(c.id)&&/PORTSAID/.test(c.id)); PKT.ST.cut.add(ip.id); PKT.changed(); T('ISM-PS link cut: traffic goes through Suez', ck('DC-ISMAILIA/VTS-ILO-IS01','10.1.3.20').ok && path('DC-ISMAILIA/VTS-ILO-IS01','10.1.3.20').includes('DC-SUEZ01-U-SW01'), path('DC-ISMAILIA/VTS-ILO-IS01','10.1.3.20')); PKT.ST.cut.clear(); PKT.changed();
 // policy
 SIMRULES.set('DC-ISMAILIA',{def:'permit',rules:[{id:1,src:'10.1.107.0/24',dst:'100',svc:'RDP',action:'deny'}]}); PKT.rebuild(true); T('firewall rule blocks RDP only', !ck(SH,IL,'RDP').ok && ck(SH,IL,'HTTPS').ok && /policy 1/.test(ck(SH,IL,'RDP').why), ck(SH,IL,'RDP')); SIMRULES.clear(); PKT.rebuild(true);
 // UI list
 PKT.setTool('pdu'); PKT.clickItem(it.get(SH)); PKT.clickItem(it.get('DC-ISMAILIA/VTS-ILO-IS01')); T('PDU list says successful', /Successful/.test(document.querySelector('#smPdu').textContent)&&PKT.run().events.length===21, [document.querySelector('#smPdu').textContent,PKT.run().events.length]);
 PKT.setRunMode('sim'); PKT.resetRun(); PKT.ST.speed=4; PKT.fire(PKT.ST.pdus[0]); await PKT.play(); T('play runs to the end', PKT.ST.pdus[0].flow.status==='ok' && PKT.ST.cursor===20, PKT.ST.cursor); PKT.back(); T('back steps one', PKT.ST.cursor===19);
 // terminal over the workspace
 WIN.device(it.get('BR-SHALOFA-CE01')); document.querySelector('.w-dev [data-a=cli]').click(); await W(100); const t=document.querySelector('#term'); T('CLI opens on top', t&&!t.hidden&&+getComputedStyle(t).zIndex>40);
 SIMX.close(); WIN.closeTop();
 // live
 const S=window.__live.LV.st; const c=JSON.parse(JSON.stringify(S)); c.devices['BR-SHALOFA-CE01'].status='down'; window.__live.LV.st=c; PKT.liveChanged(); T('device down on the monitor is down here', !ck(SH,IL).ok, ck(SH,IL)); window.__live.LV.st=S; PKT.liveChanged(); T('and back', ck(SH,IL).ok);
 return out.join('\n'); }
"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--use-gl=swiftshader",
                                                        "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
    page = b.new_page(viewport={"width": 1440, "height": 860})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.request.post(URL + "/api/login", data={"username": "admin", "password": "admin12345"})
    page.goto(URL + "/3d/?view=sim")
    page.wait_for_function("typeof PKT !== 'undefined' && PKT.isOpen() && window.__live && window.__live.LV.st")
    out = page.evaluate(CHECKS)
    b.close()
print(out)
print("page errors:", errors or "none")
sys.exit(1 if errors or "FAIL" in out else 0)
