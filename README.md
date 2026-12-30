# NetTwin

نسخة حية (digital twin) من شبكة الـ VTS في قناة السويس: مراقبة، واختبار، ومحاكاة للـ packets، ورسمة 3D، كلهم على نفس الـ topology.

- **بياخد من الأجهزة نفسها:** ping كل 30 ثانية، وSNMP كل دقيقة من كل راوتر وسويتش وفايروول. بيقرا حالة كل بورت والـ traffic والـ errors، والـ CPU والـ memory والـ uptime، وحالة أعضاء الـ stack، وحالة الـ HA في الـ FortiGate.
- **Topology:** نفس الـ 3D chart بتاع الشبكة، بس live. الجهاز الواقع بيتلوّن أحمر وعليه X، والـ links بتاعته بتبقى حمرا. الأجهزة المعزولة بتبقى رمادي شفاف، والـ hosts الواقعة بتتلوّن أحمر. ولو فيه Incident، كابلات الخطة بتترسم خطوط برتقاني بأرقام وبتخضرّ لما الـ link يقوم. ولما تضغط على أي جهاز، هتلاقي فوق الـ ports بتاعته قسم **Live** فيه الـ ping والـ CPU والـ memory، وكل بورت مكتوب جنبه link up أو down والـ traffic. فيه كمان رسمة 2D من زرار **2D**.
- **Map (الصفحة الرئيسية):** كل المواقع على صورة قمر صناعي حقيقية للقناة، ومعاها ارتفاعات الأرض. من بعيد كل موقع marker لونه حالته live، والمواقع القريبة من بعض بتتجمع في marker واحد. ولما تقرّب بيبقى برج رادار أو مبنى بضل. اضغط على موقع تطير له ويفتحلك بياناته، و**Open site topology** بيدخلك جوه الأجهزة والكابلات. خطوط الـ MPLS والـ Private1 مرسومة بين المواقع وبتحمرّ لما تقع. فيه 4 أشكال: **Satellite** و**Terrain** و**Light** (أبيض وأزرق فاتح زي الواجهة) و**Dark** (التفاصيل في الجزء 13).
- **بحث واحد لأي حاجة (`Ctrl K` من أي صفحة):** اسم جهاز أو host أو موقع، IP، بورت (`SW03 1/0/7`)، label أو KNC بتاع كابل (`WN287`)، VLAN، أو حتى نوع الجهاز (`printer`). ولو الـ IP مش عند حد، بيقولك تبع أنهي VLAN وموقع. في الـ 3D نفس البحث بينوّرلك الكابل في مكانه.
- **صفحة لكل حاجة:** Sites وDevices وHosts وCables وVLANs، وكل اسم في أي صفحة لينك لصفحته. صفحة الجهاز فيها وش السويتش الحقيقي بلمبات live، تدوس على بورت تشوف الكابل من أوله لآخره (الجزء 15).
- **Overview:** حالة الشبكة كلها في شاشة واحدة: المواقع على خط القناة بالكيلو، والـ problems، والـ WAN links لكل موقع، وأبطأ الأجهزة وأكترها ضغط، وآخر الـ events.
- **Packet simulator:** workspace كامل لاختبار أي connection، خطوة بخطوة من جهاز لجهاز (الجزء 11).
- **الـ topology live:**
  - الجهاز اللي واقع بيتشطب على الرسمة بـ X أحمر، والـ links بتاعته بتبقى أحمر متقطّع.
  - الأجهزة اللي اتعزلت بسببه بتبان رمادي متقطّع ومكتوب عليها "behind" اسم الجهاز اللي هو السبب. فإنت بتشوف السبب الحقيقي بس، والـ alert بيوصلك عنه هو بس.
- **خطة نقل الكابلات أوتوماتيك:**
  - أول ما سويتش أو راوتر أو فايروول يقع، بيتفتح Incident فيه كل كابل لازم يتنقل: الـ Cable Label والـ KNC No، وهيتشال من أنهي بورت ويتركّب في أنهي بورت.
  - الخطة جاية من الـ backup ports اللي في الـ port mapping.
  - الأجهزة اللي هتتنقل لها كابلات بتبان على الرسمة بإطار أصفر، وعليها عدد الكابلات، والكابلات نفسها خطوط صفرا متقطّعة.
  - الفني بيدوس **Mark moved** بعد ما ينقل الكابل. ولما السويتش يقول إن البورت الجديد بقى up، الخطوة بتخضرّ لوحدها (**Link up**).
  - الخطة كلها بتتبعت في الـ alert، والـ Incident بيتطبع PDF.
- **الـ risks من Zabbix:** طول ما الدنيا مستقرة مفيش حاجة بتظهر. أول ما Zabbix يقول إن فيه risk من `Average` فما فوق، الجهاز والموقع بيتعلّموا بمثلث أحمر، وبتطلع popup window في أي صفحة إنت فاتحها، ومنها **Show it** بيوديك على الجهاز نفسه (الجزء 14).
- **What if it fails?:** من أي جهاز تقدر تشوف "لو وقع هيحصل إيه"، والخطة بتاعته على الرسمة، من غير ما تلمس الشبكة.
- **Problems** بـ severity، و**Alerts** على Email وTeams وTelegram وأي webhook، و**graphs** لكل جهاز وكل بورت، و**Hosts** (الـ 235 جهاز اللي في الـ port mapping بالـ ping، ومعاهم الـ virtual machines اللي في الـ IP List)، و**users** (admin / viewer) و**audit log**.

---

## 1. التشغيل

**المطلوب:** Linux VM عليها Docker وDocker Compose، وتوصل للـ management IPs بتاعة الأجهزة (`100.125.x.x` و`100.64/65.x.x` والـ firewalls).

```bash
cd nettwin
cp .env.example .env
nano .env                    # غيّر DB_PASSWORD و ADMIN_PASSWORD و SECRET_KEY
openssl rand -base64 48      # حط الناتج في SECRET_KEY
docker compose up -d --build
docker compose logs -f app   # لحد ما تشوف: NetTwin ready
```

افتح `http://SERVER-IP:8080` وادخل بالـ ADMIN_USER والـ ADMIN_PASSWORD.

- **عايز تشوف الشكل الأول؟** سيب `DEMO_MODE=1`. الأرقام بتتولّد لوحدها، ومفيش أي حاجة بتتبعت للشبكة. في الـ demo تقدر توقّع أي جهاز (اضغط عليه ثم **Simulate failure**)، وتشوف الـ incident والخطة، وتجرّب Mark moved.
- **للشبكة الحقيقية:** خلّي `DEMO_MODE=0` واعمل `docker compose up -d`.

> **مهم:** خلّي نسخة من الـ `SECRET_KEY`، لأنه هو اللي بيشفّر الـ SNMP communities والـ v3 keys جوه الـ database. لو ضاع، هتكتبهم تاني.

### لو السيرفر مالوش إنترنت (وده الطبيعي عندنا)

اعمل الـ build على أي جهاز عليه إنترنت وDocker، وانقله:

```bash
# على الجهاز اللي عليه إنترنت
docker compose build
docker pull postgres:16-alpine
docker save nettwin:latest postgres:16-alpine | gzip > nettwin-images.tar.gz

# انقل الملف ده وفولدر المشروع للسيرفر، وبعدين على السيرفر:
docker load < nettwin-images.tar.gz
docker compose up -d          # من غير --build
```

---

## 2. أول مرة: اربط الرسمة بالأجهزة الحقيقية

1. **Devices:** كل الأجهزة ظاهرة بالـ IP اللي في الـ port mapping، والـ ping شغال عليهم من الأول. لو IP مختلف، ادخل على الجهاز وعدّله.
2. **SNMP لكذا جهاز مرة واحدة:** اعمل filter بالـ site أو النوع، وعلّم على الأجهزة، ودوس **SNMP settings for selected…**. الـ IP مش بيتغيّر من هنا.
3. **Test SNMP:** من صفحة الجهاز، تاب **Settings**. هيقولك رد ولا لأ، وعدد البورتات اللي اتربطت بالـ port mapping. ولو بورت ما اتربطش (مكتوب عليه **No reading**)، اختار اسمه الصح من **Settings** في نفس الصفحة، جدول **Port names on the device**، واعمل Save.
4. **Hosts:** الـ ping شغال على كل الـ hosts. تقدر تقفله لـ site كامل أو لـ host معيّن من زرار **Choose what to ping**.
5. **Settings:** فعّل الـ alerts (غالباً Email على الـ SMTP الداخلي، لأن مفيش إنترنت)، وجرّبها بزرار **Send a test**.

### ربط البورتات

الأداة بتربط أسماء الـ port mapping بأسماء الجهاز لوحدها:

| في الـ port mapping | الجهاز بيقول | ملاحظات |
|---|---|---|
| `G1/0/7` | `GigabitEthernet1/0/7` أو `Gi1/0/7` | |
| `Port5` | `port5` | FortiGate |
| `G0/7` | `gi1/0/7` | C1300: بيربط بآخر رقم لو مش متكرر |

- **الـ stacks** (زي A-SW01/02 وU-SW01/02): ليهم IP واحد، فالأداة بتعمل poll مرة واحدة. بورتات `G1/x` بتروح للعضو الأول و`G2/x` للتاني. لو عضو وقع والتاني شغال، الأداة بتعرف من الـ StackWise MIB، والعضو الواقع بس هو اللي بيتشطب.
- **الـ FortiGate HA:** الـ cluster IP بيرد من الـ primary، وFW02 بيتعرف من جدول الـ HA. لو FW02 ما ظهرش في الجدول، بيتعلّم down.

---

## 3. الـ config على الأجهزة

الفايروول لازم يسمح بـ **ICMP** و**UDP 161** من سيرفر المراقبة للـ management IPs.

### Cisco IOS XE (C9200L / C9300)، SNMPv3

```
ip access-list standard SNMP-NETTWIN
 permit <MONITOR-IP>
snmp-server view NETTWIN iso included
snmp-server group NETTWIN v3 priv read NETTWIN access SNMP-NETTWIN
snmp-server user nettwin NETTWIN v3 auth sha <AUTH-PASS> priv aes 128 <PRIV-PASS>
```

ولو هتستخدم v2c: `snmp-server community <COMMUNITY> RO SNMP-NETTWIN`

### SD-WAN edges (ISR1100 وC8300 في controller mode)

الـ SNMP بيتعمل من **vManage** بالـ SNMP feature template، مش من الـ CLI. اتأكد إنه بيرد على الـ VPN اللي سيرفر المراقبة جاي منه (VPN 500 / `100.125.x.x`).

### Catalyst 1300

```
snmp-server group NETTWIN v3 priv read Default
snmp-server user nettwin NETTWIN v3 auth sha <AUTH-PASS> priv <PRIV-PASS>
```

الـ syntax بيختلف شوية حسب الـ firmware، فجرّبه على جهاز واحد الأول.

### FortiGate

```
config system snmp sysinfo
    set status enable
end
config system snmp user
    edit "nettwin"
        set queries enable
        set security-level auth-priv
        set auth-proto sha256
        set auth-pwd <AUTH-PASS>
        set priv-proto aes256
        set priv-pwd <PRIV-PASS>
    next
end
config system interface
    edit "<mgmt-interface>"
        append allowaccess snmp ping
    next
end
```

في الأداة اختار Auth = SHA256 وPrivacy = AES256 للـ FortiGate.

---

## 4. الـ Incident وخطة الكابلات

- **امتى بيتفتح:** لما سويتش أو راوتر أو فايروول ما يردش على 3 pings ورا بعض، ويكون هو السبب مش متعزل ورا جهاز تاني. ولو الجهاز في maintenance، مش بيتفتح.
- **الخطة بتتحسب إزاي:**
  - لكل بورت **Active** على الجهاز الواقع، الأداة بتدوّر على جهاز من نفس النوع في نفس الموقع عليه بورت **Backup** رايح لنفس الجهاز التاني. يعني نفس الـ "Backup of G1/0/x (not connected)" اللي في الـ port mapping.
  - البورتات اللي مالهاش backup بتظهر تحت **No backup port**، ودي بتفضل واقعة لحد ما الجهاز يرجع.
  - **Impact:** الأجهزة والـ hosts المعزولة دلوقتي، واللي هتفضل معزولة بعد تنفيذ الخطة.
- **لما الجهاز يرجع:** الـ incident بيبقى **recovered** لوحده. الكابلات اللي اتنقلت ممكن تفضل على الـ backup ports، أو ترجع في maintenance window.
- **مهم:** الخطة صحيحة بقد ما الـ port mapping صحيح. لو عدّلت الـ port mapping، اعمل **Resync** (الجزء 6).

---

## 5. الـ triggers

| Problem | الـ Severity |
|---|---|
| Device down (3 pings فاشلين) | Disaster للراوترات والفايروولات والـ U-SW، وHigh للباقي |
| بورت Active في الـ port mapping والـ link بتاعه down | High لو بين جهازين، وAverage لو host |
| بورت Active بس shut | Warning |
| بورت Spare عليه link | Info |
| Latency، packet loss، CPU، memory، استهلاك البورت، errors | Warning / Average |
| No SNMP data والجهاز بيرد ping | Warning |
| الجهاز عمل restart | Warning |
| FortiGate HA out of sync | High |
| Host مش بيرد | Warning |

الأرقام كلها بتتغيّر من **Settings → Monitoring**.

**الـ suppression:** لو راوتر موقع وقع، السويتش والـ hosts اللي وراه بيبقوا problems بس **suppressed**. بيظهروا رمادي ومش بيبعتوا alert، فبيوصلك alert واحد عن السبب الحقيقي. ده متحسوب من الـ topology نفسها.

---

## 6. تحديث الـ topology

لما الـ port mapping يتعدّل:

```bash
pip install openpyxl
python tools/build_topology.py <فولدر الـ port mapping> <IP_List.xlsx> topology/topology.json
```

وبعدين من **Settings → Monitoring → Reload topology**. الأجهزة والبورتات الجديدة بتتضاف، والـ IPs والـ SNMP اللي إنت حاططهم بيفضلوا زي ما هم. الفولدر `topology/` متركّب جوه الـ container، فمش محتاج build تاني.

وحدّث الرسمة 3D من نفس الملفات:

```bash
python tools/3d/build_data.py <فولدر الـ port mapping> <IP_List.xlsx>
```

ده بيكتب `web3d/data/network-data.js`. لو شغال بـ Docker، اعمل `docker compose up -d --build`.

**أماكن المواقع على الـ Map:** الأماكن اللي جاية مع البرنامج تقريبية (في `web3d/data/geo-sites.js`). علشان تظبط أي موقع: افتحه على الخريطة وهو Admin، دوس **Set position**، اضغط على المبنى أو البرج في صورة القمر الصناعي، ودوس **Save position**. المكان بيتحفظ في الـ database وبيظهر لكل الناس، ومش محتاج build.

---

## 7. الـ Data والـ backup

- الـ samples بتتحفظ **7 أيام**، والـ trends (min/avg/max كل ساعة) بتتحفظ **سنة**. الاتنين بيتغيّروا من Settings.
- **الحجم:** حوالي 60 جهاز و1100 بورت و235 host. خلّي للـ database من 10 لـ 15 GB.
- **Backup:**

```bash
docker compose exec -T db pg_dump -U vtsmon vtsmon | gzip > nettwin-$(date +%F).sql.gz
```

---

## 8. الأمان

- كل الصفحات والـ API محتاجين login. فيه نوعين users: `admin` بيعدّل، و`viewer` بيشوف بس. الاتنين يقدروا يعلّموا الكابلات Moved.
- الـ SNMP secrets متشفّرة في الـ database، ومش بترجع للـ browser.
- الـ login بيتقفل 5 دقايق بعد 8 محاولات غلط.
- الباسورد ممكن يتغيّر من أي مكان عن طريق الـ remote password (الجزء 12).
- **لو هتفتحه برّه الـ NOC:** حطه ورا reverse proxy بـ HTTPS (nginx مثلاً) وخلّي `COOKIE_SECURE=1`.

---

## 9. الـ limits

- الـ link down بيبان على طول لو الجهاز بيبعت syslog أو traps (الجزء 10). من غيرهم بيبان في الـ SNMP poll الجاي، يعني خلال دقيقة.
- لسه مفيش NetFlow، فالـ bottleneck بيقولك أنهي port هو اللي بيبعت الـ traffic، مش أنهي flow بالظبط.
- Fanara مالهاش port mapping ولا IP في الـ IP List، فراوترها ظاهر على الرسمة بس مش متراقب لحد ما تحطله IP.

---

## 10. تحليل اللوجز والـ root cause بالـ AI

صفحة **Problems → Root cause** بتجمّع كل حاجة بتحصل في الشبكة وتقولك السبب الحقيقي ودليله. الشغل على 3 طبقات:

1. **التجميع:** الـ syslog والـ SNMP traps من كل الأجهزة والسيرفرات، والـ ping والـ SNMP، والـ tunnels والـ alarms من الـ vManage.
2. **الـ correlation (من غير AI):** قواعد ثابتة بتستخدم الـ topology، وبتطلّع **finding** فيه:
   - الـ root cause
   - الدليل (سطور الـ log والقياسات)
   - الـ impact
   - تعمل إيه
3. **الـ AI agent (موديل محلي):** بيقرا الـ finding، ويدوّر بنفسه في اللوجز والـ tunnels والـ paths عن طريق tools، ويأكد السبب أو يصححه، ويكتب الشرح بالعربي. وتقدر تسأله أي سؤال في تاب **Ask the network**. الموديل read-only ومفيش حاجة بتخرج برّه الشبكة.

### الـ findings اللي بيطلّعها

| النوع | بيعرفه إزاي |
|---|---|
| Device down | الجهاز مبيردش، والجيران عملوا log إن الـ link والـ OSPF والـ BFD ناحيته وقعوا في نفس اللحظة. وبيجيب آخر log بعته قبل ما يسكت (power أو temperature أو crash)، وأي config change حصل قبلها. |
| Link down | الجهازين شغالين والـ link بينهم واقع، فالمشكلة في الكابل أو الـ SFP أو الـ port. بيقولك الـ cable label والـ KNC، ومين هيتعزل لو الـ link ده وقع. |
| Link flapping / errors | الـ port وقع ورجع 3 مرات أو أكتر في 10 دقايق، أو فيه CRC errors مستمرة. |
| Bottleneck | port فوق الـ threshold لـ 3 polls ورا بعض. بيقولك الـ traffic داخل منين (مثلاً port الـ Veeam)، والمواقع اللي بتعدّي عليه. |
| SD-WAN transport | بيلاقي الـ site والـ color اللي مشتركين بين كل الـ tunnels اللي فيها loss أو latency، زي "mpls عند البلاح"، وبيربطها بالـ underlay port. |
| Restart / Hardware | restart أو power أو fan أو temperature، ومعاهم السبب من الـ log. |
| L2 loop | MAC flapping أو STP topology changes كتير في موقع واحد. |
| Security | 10 login فاشلين أو أكتر من نفس الـ IP في 5 دقايق. |
| Server | Veeam job فشل، ولو فيه مشكلة network على نفس الـ path بيقولك إنها غالباً السبب. وكمان service crash وdisk. |
| Hosts | host مبيردش والـ switch port بتاعه up، يعني المشكلة في الـ host نفسه مش في الشبكة. |

**في الـ demo:** من **Demo scenario** في صفحة Analysis تقدر تشغّل:
- Veeam بيخنق الـ link
- link بيـ flap
- loss على mpls البلاح
- backup فشل
- loop

ومن الـ 3D تقدر توقّع أي جهاز.

### خلّي الأجهزة تبعت logs

السيرفر بيستقبل **syslog على UDP/TCP 514** و**SNMP traps على UDP 162**. اسمح بيهم على الـ FortiGate من الأجهزة لسيرفر المراقبة. لازم الساعة تبقى مظبوطة بالـ NTP على كل حاجة.

**Cisco IOS-XE (السويتشات):**
```
service timestamps log datetime msec localtime show-timezone
logging source-interface Vlan99
logging host <MONITOR-IP>
logging trap informational
snmp-server host <MONITOR-IP> version 2c <TRAP-COMMUNITY>
snmp-server enable traps snmp linkdown linkup coldstart warmstart
snmp-server enable traps envmon
```

**SD-WAN edges:** من الـ vManage، في **Logging feature template**: الـ Server هو `<MONITOR-IP>`، والـ VPN هو 500، والـ Source interface هو الـ interface اللي في VPN 500، والـ Priority هي informational.

**Catalyst 1300:** `logging host <MONITOR-IP>`. الـ syntax بيختلف حسب الـ firmware، فجرّبه على جهاز واحد الأول.

**FortiGate:**
```
config log syslogd setting
    set status enable
    set server "<MONITOR-IP>"
    set mode udp
    set port 514
    set source-ip <FW-MGMT-IP>
end
config log syslogd filter
    set severity information
end
```

**Windows servers (ومعاهم الـ Veeam):** نزّل NXLog Community Edition على كل سيرفر، وده الـ `nxlog.conf`:
```
<Input eventlog>
    Module im_msvistalog
    Query <QueryList><Query Id="0"><Select Path="System">*[System[(Level&lt;=3)]]</Select>\
<Select Path="Application">*[System[(Level&lt;=3)]]</Select>\
<Select Path="Veeam Backup">*</Select>\
<Select Path="Security">*[System[(EventID=4625 or EventID=4740)]]</Select></Query></QueryList>
    Exec $Message = "EventID " + $EventID + " " + $Message;
</Input>
<Output monitor>
    Module om_udp
    Host <MONITOR-IP>
    Port 514
    Exec to_syslog_bsd();
</Output>
<Route r> Path eventlog => monitor </Route>
```
ولو عندك Veeam 12، تقدر بدل كده تبعت من الـ Veeam console: **Options → Event Forwarding → Syslog server**.

**Linux (زي الـ NTP server):** حط `*.* @<MONITOR-IP>:514` في `/etc/rsyslog.d/90-monitor.conf`، وبعدين `systemctl restart rsyslog`.

الجهاز بيتعرف من الـ **source IP** بتاعه، أو من الـ hostname لو الـ IP مش في الـ topology. فخلّي الـ logging source-interface هو نفس الـ management IP اللي في الـ IP List.

> لو كل الـ logs في صفحة Logs ظاهرة جاية من IP واحد زي 172.x، يبقى الـ Docker بيعمل NAT. حط `"userland-proxy": false` في `/etc/docker/daemon.json` واعمل restart للـ docker.

### الـ SD-WAN من الـ vManage

1. اعمل user **read-only** على الـ vManage.
2. من **Settings → SD-WAN** حط الـ URL (مثلاً `https://100.64.10.2`) والـ user، وفعّل الإعداد.

السيستم هيقرا من الـ vManage الـ BFD sessions والـ app-route statistics (الـ loss والـ latency والـ jitter) والـ control connections والـ alarms كل دقيقتين. وأسامي الأجهزة في الـ vManage لازم تبقى زي الـ port mapping.

### الموديل المحلي (AI)

**السيرفر:** يُفضّل يكون سيرفر لوحده جوه الشبكة.

| المتاح | الموديل | ملاحظات |
|---|---|---|
| GPU بـ 24 GB (L4 أو RTX 4500 Ada أو A10) | `qwen3:32b` أو `qwen3:30b-a3b` | الأحسن، والرد بياخد ثواني |
| GPU بـ 16 GB | `qwen3:14b` | كويس جداً في الـ tool calling |
| من غير GPU (16 vCPU و32 GB RAM) | `qwen3:8b` | بيشتغل، بس الرد بياخد دقيقة أو اتنين |

أي موديل يدعم الـ tool calling على Ollama أو vLLM هيشتغل، والموديلات بتتحدّث بسرعة فاختار أحدث واحد وقت التركيب. ولو الموديل مبيدعمش tools، السيستم بيبعتله الـ overview بنفسه.

**التركيب من غير إنترنت:**
```bash
# on a machine with internet
docker pull ollama/ollama:latest
docker run -d --name ol -v ollama-dl:/root/.ollama ollama/ollama
docker exec ol ollama pull qwen3:14b
docker run --rm -v ollama-dl:/data -v $PWD:/out alpine tar czf /out/ollama-models.tgz -C /data .
docker save ollama/ollama:latest | gzip > ollama-image.tar.gz

# on the monitor server (GPU: install the NVIDIA driver and NVIDIA Container Toolkit first)
docker load < ollama-image.tar.gz
# the volume name starts with the project folder name: check it with "docker compose config --volumes" and "docker volume ls"
docker volume create nettwin_ollama
docker run --rm -v nettwin_ollama:/data -v $PWD:/in alpine tar xzf /in/ollama-models.tgz -C /data
docker compose --profile ai up -d
```

بعد كده روح **Settings → AI assistant** وظبّط:
- **URL:** `http://ollama:11434`
- **Model:** `qwen3:14b`
- **Answer in:** Egyptian Arabic

ودوس **Test connection**. ولو الموديل على سيرفر تاني، حط الـ IP بتاعه بدل `ollama`.

- **Auto analyze:** أي finding من الـ severity اللي تختارها أو أعلى بيتحلل لوحده، والتحليل بيبان في صفحة Analysis وفي الـ alert.
- **Audit:** كل سؤال بيتسجّل في الـ audit log.

---

## 11. الـ Packet simulator

من الـ 3D أو من أي صفحة دوس **Simulator**، أو افتح `/3d/?view=sim`.

### اختبار connection بين جهازين

القايمة اللي على الشمال، **Test a connection**:

1. اكتب الـ **Source** والـ **Destination**، IP أو اسم الجهاز، أو دوس علامة الهدف واختاره من على الرسمة.
2. سيبها **Ping**، أو اختار service زي HTTPS وRDP، أو TCP/UDP port بنفسك.
3. دوس **Check**.

- **لو وصل:** الطريق خطوة خطوة رايح وراجع، ومرقّم على الرسمة. دوس على أي خطوة تشوف الـ configuration اللي الجهاز استخدمه للـ packet دي.
- **لو وقع:** اسم الجهاز والسبب. مثلاً مفيش route (وليه الـ tunnel واقع على MPLS وعلى Private1)، أو الـ firewall عامل block، أو VLAN مش مسموحة على trunk، أو بورت في VLAN غلط، أو كابل مقطوع، أو الرد هو اللي ضاع في الرجوع.
- **Check it on the real device:** الأوامر اللي تكتبها على الجهاز الحقيقي علشان تتأكد.
- **What would fix it:** السطور اللي بتصلّح المشكلة لما تكون معروفة. **Try it here** بيجرّبها في الشبكة الـ simulated بس.
- **Ping both for real:** ping حقيقي للاتنين من سيرفر NetTwin، مش من الـ source.
- **لينك جاهز:** `/3d/?view=sim&from=10.1.107.3&to=10.1.1.20&with=HTTPS`، أو `with=TCP:8080`.

النتيجة محسوبة من ملفات التصميم، مش مقرية من الأجهزة. والـ firewall بيتحسب مسموح ومكتوب إنه مش معروف، لحد ما تضيف الـ rules بتاعته.

### باقي الأدوات

- **Simple PDU:** اضغط على الـ source وبعدين الـ destination. ده ping رايح جاي.
- **Complex PDU:** اختار الـ application (HTTP وHTTPS وSSH وRDP وDNS وSNMP وغيرهم) والـ ports والـ TTL والـ size، ومرة واحدة أو periodic.
- **Simulation mode:** زرار **Forward** بيحرّك كل الـ PDUs جهاز واحد، و**Play** بيمشّيهم لوحدهم، و**Back** بيرجّع خطوة. **Realtime** بيجيب النتيجة على طول.
- **Event list:** كل خطوة بالوقت والجهاز والنوع. اضغط على النوع تفتح الـ PDU: الـ OSI layers والقرار اللي الجهاز أخده في كل layer، والـ headers الداخلة والخارجة (Ethernet و802.1Q وIP وICMP وTCP وUDP وARP والـ IPsec tunnel).
- **PDU list:** النتيجة (Successful أو Failed) والسبب، وتقدر تعمل Fire تاني أو Edit أو تشوفه على الـ 3D، وكذا scenario.
- **Cut cable وPower:** اقطع كابل أو اطفي جهاز. الـ OSPF والـ OMP والـ tunnels والـ spanning tree بيتحسبوا من جديد على طول، فبتشوف الـ failover بجد.
- **الأجهزة:** اضغط على أي جهاز تشوف الـ interfaces والـ routing table والـ ARP والـ MAC table والـ tunnels، وتفتح الـ CLI. أي حاجة تغيّرها في الـ CLI بتأثر على الـ packets. على الـ hosts فيه command prompt فيه `ping` و`tracert` و`tnc` و`ipconfig` و`arp -a`.
- **الـ firewall:** الـ policy table بتاعة الـ FortiGate مش موجودة في الملفات، فالـ traffic مسموح بافتراض ومكتوب كده. من تاب **Policy** تقدر تضيف rules وتخلّي الـ default deny.
- **Backup cables:** بيبيّن البورتات الاحتياطية اللي في الـ port mapping. اضغط على واحد وانقل الكابل عليه.
- **Cold start:** بيبدأ والـ ARP والـ MAC tables فاضية، فبتشوف الـ ARP وبتشوف أول packet بيقع عند الراوتر زي الحقيقة.
- **Live state:** أي جهاز واقع في المراقبة بيبقى واقع في الـ simulator كمان.
- **Check every site to every other site:** تحت الفورم، بيختبر كل المواقع مع بعض، وكل host مع الـ gateway بتاعه، أو source واحد مع كل الـ hosts، وبيقول السبب لكل حاجة مش شغالة.
- **Real ping:** من شاشة أي جهاز، ping حقيقي من السيرفر نفسه، علشان تقارن المفروض بالواقع. شغال على العناوين اللي في الـ topology بس.

**بيتحسب من إيه؟** الكابلات والـ VLANs من الـ port mapping، والعناوين والـ routing من الـ LLD والـ CLI، والـ gateways من الـ IP list. الوقت في الـ simulator بيعدّ أجهزة (1 ms لكل جهاز)، مش latency حقيقي. الـ OSPF والـ OMP والـ BFD بيتحسبوا، ومش بيظهروا كـ packets في الـ event list.

**الاختبارات:** `node --test tests/engine.test.mjs` للـ engine، و`python tests/test_connection_ui.py` لاختبار الـ connection: بيكسر الشبكة بكل طريقة ويتأكد إن السبب والجهاز صح، و`python tests/test_api.py` للـ API.

---

## 12. تغيير الباسورد من أي مكان

الـ remote password بيخلّي الباسورد يتقري من ملف JSON على الإنترنت (زي GitHub secret Gist)، فتقدر تغيّره من الموبايل من غير ما تدخل على السيرفر.

1. افتح `tools/auth-generator.html` على جهازك، واكتب الباسورد الجديد، ودوس **Generate**. الملف فيه hash بس، مش الباسورد.
2. حط الـ JSON في secret Gist على GitHub.
3. في `.env` على السيرفر:
   ```ini
   REMOTE_AUTH_URL=https://gist.github.com/USER/GIST_ID
   REMOTE_AUTH_REQUIRED=0
   REMOTE_AUTH_TTL=60
   ```
4. بعد كده أي تغيير في الـ Gist بيتطبّق خلال دقيقة تقريباً. زوّد `session_version` علشان تخرّج كل اللي داخلين. و`enabled: false` بيقفل الدخول خالص.

- **الباسورد ده واحد لكل الـ users** طول ما الـ URL محطوط، والباسوردات اللي في الـ database مش بتشتغل.
- **السيرفر لازم يوصل لـ `api.github.com` و`gist.githubusercontent.com`** على 443.
- **`REMOTE_AUTH_REQUIRED=1`:** لو الإنترنت وقع، محدش هيعرف يدخل بعد حوالي 3 دقايق، حتى لو الشبكة الداخلية شغالة. المراقبة والـ alerts بيفضلوا شغالين. **`0`:** آخر باسورد معروف بيفضل شغال، ولو السيرفر عمل restart من غير إنترنت بيرجع لباسوردات الـ database.
- **الـ protected build** (`Dockerfile.protected` مع `REMOTE_AUTH_URL`) بيثبّت الـ URL جوه البرنامج ودايماً required. لازم اللي هيستلم السيستم يبقى عارف إن الدخول بيتقفل ويتفتح من بره.

---

## 13. الخريطة

- **الصور بتيجي منين:** Sentinel-2 cloudless بتاعة شركة EOX (ترخيص CC BY 4.0، دقة 10 متر). السيرفر هو اللي بينزّلها ويخزّنها، والمتصفح بيكلم السيرفر بتاعك بس.
- **أول تشغيل:** السيرفر بينزّل حوالي 750 tile في الخلفية (القناة كلها، وزوم قريب حوالين كل موقع) في volume اسمه `maptiles`. بعدها الخريطة بتشتغل حتى لو النت قطع.
- **سيرفر من غير إنترنت:** الخريطة المدمجة (**Terrain**) بتشتغل لوحدها. المياه والسواحل فيها حقيقية من بيانات NASA، بس الزراعة والمباني مرسومة بالتقريب. ولو عايز الصور الحقيقية هناك، انقل فولدر الـ `maptiles` من سيرفر عنده نت.
- **مركب الـ Sample ships:** للشكل والمقياس بس، مش AIS حقيقي. بتقفلها من الـ Map legend.
- **الارتفاعات** متكبّرة 2.4 مرة علشان الجبال تبان.

| في الـ `.env` | معناه |
|---|---|
| `MAP_ONLINE=0` | السيرفر مايطلعش برا خالص، وتشتغل بالخريطة المدمجة |
| `MAP_PREFETCH=0` | ينزّل اللي بتتفرج عليه بس |
| `MAP_CACHE_DIR` | مكان تخزين الصور |
| `MAP_SAT_URL` و`MAP_SAT_ATTRIBUTION` | مصدر صور تاني، بصيغة `{z}/{x}/{y}` |
| `MAP_BASE_FILE` | ملف MBTiles بتاعك بدل الخريطة المدمجة |

---

## 14. الـ integration مع Zabbix

NetTwin بيقرا من الـ Zabbix API (JSON-RPC) كل 30 ثانية. شغال مع Zabbix **6.0 فأحدث**، ومتجرّب على 6.0.49 و7.0.33 و7.4.17.

### التشغيل

1. اعمل الـ token. السكربت ده بيسألك على login الـ Super admin مرة واحدة ومش بيخزّنه، وبيعمل user بيقرا بس:
   ```bash
   python3 /opt/vtsmon/tools/zabbix_token.py http://ZABBIX-IP/zabbix
   ```
   بيشتغل من أي جهاز شايف الـ Zabbix ومن غير أي مكتبات. الـ token بيتطبع مرة واحدة.
2. من **Settings → Zabbix**: حط العنوان والـ token، ودوس **Test connection**، وبعدها علّم **On** ودوس **Save**.
3. من **Problems → Zabbix** راجع كل host اتربط بأنهي جهاز. الربط بالـ IP الأول وبعدين بالاسم، والغلط بتصلّحه بزرار **Change**.

- **الـ firewall:** من سيرفر NetTwin لـ Zabbix على TCP 80 أو 443 بس. مفيش حاجة مطلوبة في الاتجاه التاني.
- **لو Zabbix على نفس السيرفر:** اكتب الـ IP بتاع السيرفر، مش `localhost`، لأن `localhost` جوه الـ container هو الـ container نفسه.
- **ضفت host group جديد في Zabbix؟** شغّل نفس السكربت ومعاه `--rights-only`. من غيرها الـ user مش هيشوف الـ group، والـ token بيفضل زي ما هو.

### اللي بيظهر

| الحالة | على الشاشة |
|---|---|
| مفيش risks | ولا حاجة |
| risk جديد من الحد اللي اخترته | popup فيها الـ severity والجهاز والمشكلة والقيمة، ومثلث أحمر على الجهاز وعلى موقعه في الخريطة، وعدد على أيقونة Zabbix |
| قفلت الـ popup | العلامة بتفضل، والـ popup مش بترجع غير لو الـ severity زادت |
| **Acknowledge** (admin بس) | بيتسجل في Zabbix باسمك، والـ popup بتختفي، والعلامة بتفضل لحد ما المشكلة تخلص |
| المشكلة خلصت | الـ popup بتبقى خضرا **Resolved** وتختفي، والعلامات بتتشال |
| Zabbix مش بيرد، أو الـ `zabbix-server` واقف | popup برتقاني **No contact with Zabbix**، علشان الشاشة الفاضية ماتتفهمش إن كله تمام |

- **الحد:** `Average` فما فوق. بيتغيّر من **Show risks from**.
- **اللي مش بيظهر:** المشاكل الـ suppressed (الـ maintenance)، والـ triggers المقفولة، واللي معتمدة على مشكلة تانية (trigger dependencies).
- **الأجهزة اللي سيرفر NetTwin مش واصل لها** (زي الـ firewalls والـ hosts اللي في VPN 1): لو Zabbix بيعملها ping وبترد، NetTwin بيحسبها up. ولو Zabbix نفسه وقع، الأجهزة دي بتبقى **Unknown** مش down، علشان مايطلعش alert لكل فايروول مع كل restart. تقدر تقفلها من الـ Settings.
- **host مش موجود على الخريطة** بيطلّع popup من غير علامة.

### الصلاحيات

الـ role اللي السكربت بيعملها مسموح لها بـ 7 methods بس: `host.get` و`hostgroup.get` و`item.get` و`problem.get` و`trigger.get` و`event.get` و`event.acknowledge`. ماتقدرش تقفل problem ولا تغيّر أي إعداد. الـ token متشفّر في الـ database ومش بيرجع للـ browser، ولو العنوان اتغيّر لازم يتكتب من جديد.

**تجربة من غير Zabbix:** في الـ demo mode، من **Problems → Root cause** اختار سيناريو من اللي أوله Zabbix.

---

## 15. إزاي توصل لأي معلومة

| عايز تعرف | روح فين |
|---|---|
| فيه مشكلة دلوقتي؟ | **Problems**. الرقم اللي على الشمال هو عدد المفتوح |
| السبب مين؟ | **Problems → Root cause** |
| سويتش وقع، أنقل أنهي كابلات؟ | **Problems → Incidents** |
| البورت ده رايح فين؟ | صفحة الجهاز، ودوس على البورت في الـ front panel |
| الـ IP ده بتاع مين؟ | `Ctrl K` واكتبه |
| فين بورت فاضي؟ | **Cables → Free ports** |
| الـ backup ports؟ | **Cables → Backup ports** |
| الـ VLAN والـ gateway في موقع معيّن؟ | **VLANs** وفلتر بالموقع |
| لو الجهاز ده وقع؟ | زرار **What if it fails?** في صفحته، أو **Failure test** في الـ 3D |

- **القوايم:** بحث وفلاتر وترتيب من عنوان العمود، و**Download CSV** بينزّل اللي ظاهر بس. الفلتر بيتكتب في الـ address، فتقدر تبعت اللينك لزميلك يفتحه على نفس النتيجة.
- **Hosts:** مكتوب **Not pinged** على الـ virtual machines، لأنها في الـ IP list بس ومفيش بورت رايح لها. **Ping it now** في صفحتها بيجرّبها فوراً.
- **Not in the lists** في صفحة الـ VLAN: أول IPs مش مستخدمة في الـ IP list والـ port mapping. اعمل ping قبل ما تستخدم أي واحد فيهم.
- **Help** تحت على الشمال: نفس الجدول ده، ومعنى كل كلمة ولون.

**لينكات تفتح الحاجة على طول:** `/#/device/NAME`، `/#/device/NAME/port/G1%2F0%2F7`، `/#/site/KEY`، `/#/vlan/102`، وفي الـ 3D `/3d/?dev=NAME&port=G1/0/7` و`/3d/?view=failure&dev=NAME`.

---

## 16. الـ Active Directory: مين دخل على أنهي جهاز

صفحة **People** فيها كل حساب في الـ domain، ومعاه كل جهاز دخل عليه وإمتى، والباسوردات اللي اترفضت. الصفحات بتتعمل لوحدها من الـ AD، مش محتاج تضيف حد بإيدك. الـ admin بس هو اللي بيشوفها، وأي حد يفتح صفحة شخص بيتسجل في الـ audit log.

### الربط

1. **Settings → Active Directory**، اكتب عنوان NetTwin اللي الـ Domain Controller يقدر يوصله، ودوس **Make the command**.
2. افتح PowerShell كـ administrator على **كل** Domain Controller، والصق الأمر. كل DC بيسجل الـ logins اللي هو راجعها بس، فلو نسيت واحد هيبقى فيه logins ناقصة.
3. اسمح على الـ FortiGate من الـ DCs لسيرفر NetTwin على البورت بتاعه (8080 لو ما غيرتوش). مفيش أي connection في الاتجاه التاني.

الأمر بيعمل scheduled task اسمها `NetTwin Forwarder` شغالة بحساب SYSTEM، في `C:\Program Files\NetTwin`، والـ log بتاعها `forwarder.log` في نفس الفولدر. NetTwin مش بياخد أي باسورد من الـ domain. وكمان بيشغّل الـ audit subcategories اللي محتاجها (Kerberos Authentication Service وCredential Validation وUser Account Management وSecurity Group Management وLogon وLogoff وAccount Lockout وOther Logon/Logoff). لو فيه GPO بتظبط الـ advanced audit policy هي اللي بتمشي، فشغّلهم فيها هي، وضيف `-KeepAudit` للأمر.

علشان تشيله: `.\Install-NetTwinForwarder.ps1 -Uninstall`

### مين بيعرف إيه

| المصدر | بيقول | مش بيقول |
|---|---|---|
| الـ Domain Controller | مين دخل، من أنهي جهاز، والباسورد الغلط، والحساب اللي اتقفل، واللي اتضاف لـ group | خرج إمتى، ولسه داخل ولا لأ |
| الـ workstation نفسها (نفس السكريبت مع `-Role Workstation`) | الخروج، وقفل الشاشة، والـ RDP وجاي منين، ومع `-Programs` البرامج اللي اتشغلت | اللي حصل جوه البرنامج |
| السويتشات والراوترات والـ FortiGate (الـ syslog، الجزء 10) | مين دخل عليها ومنين، ومين غيّر الـ config | |

- الجهاز بيتعرف من الـ IP اللي الـ request جه منه، ومقارنته بالـ IP List.
- الـ Windows بيجدد الـ Kerberos ticket لوحده كل حوالي 10 ساعات، وده بيظهر على الـ DC زي login جديد.
- لو الـ workstation مش واصلة لأي DC، المستخدم بيدخل بالباسورد المحفوظ عليها، والـ DC مش هيشوفه. السكريبت على الـ workstation بيشوفه.
- حساب مشترك بيقول الحساب دخل، مش مين. لازم حساب لكل شخص.
- حساب local على جهاز بيظهر باسم `COMPUTER\name`، ومش بيتخلط بحساب الـ domain اللي بنفس الاسم.

**Worth a look** في أول الصفحة: حساب اتقفل، 5 محاولات غلط في 10 دقايق، كذا اسم اتجرب من نفس الجهاز، حد اتضاف لـ group من الـ admins، الـ Security log اتمسح، أو حساب داخل على كذا جهاز في نفس الوقت.

الـ logins بتفضل 180 يوم، وتقدر تغيرها من نفس الصفحة. في الـ demo mode الناس اللي في الصفحة وهميين، وبيتمسحوا أول ما أول DC يبعت.

**الاختبارات:** `python tests/test_people.py` (ومعاه `tests/test_forwarder.ps1` لو فيه PowerShell)، و`python tests/test_people_ui.py` من المتصفح.

---

## الملفات

```
app/            الـ backend (FastAPI): الـ polling والـ problems والـ incidents والـ API
                basemap.py (صور الخريطة والـ cache)، logs.py (syslog/traps)، sdwan.py (vManage)، zabbix.py (الـ Zabbix API)، people.py (الـ AD والـ logins)، rca.py (الـ correlation)، agent.py (الـ AI)
web/            الصفحات. shell.css وshell.js: التصميم الموحد والـ navigation (ألوان الثيم كلها في أول shell.css). net.js: الشبكة كلها في مكان واحد (port mapping + IP list) والبحث. pages.js وdevice-page.js: صفحات الـ Sites والـ Devices والـ Hosts والـ Cables والـ VLANs. overview.js وanalysis.js. zabbix.js: الـ popups في كل الصفحات، وzabbix-page.js: صفحة Zabbix
web3d/          الرسمة 3D (three.js جواها، من غير إنترنت). features/live.js بيربطها بالـ monitor، وfeatures/risks.js علامات الـ Zabbix، وfeatures/open.js بيفتح أي حاجة من البحث أو من لينك
                assets/js/map/: أرضية الخريطة (tiles.js) والخطوط والمراكب (overlays.js)
                assets/js/sim/: الـ packet simulator (engine.js الـ forwarding، model.js بناء الشبكة، workspace.js وwindows.js الواجهة)
topology/       topology.json: الأجهزة والبورتات والـ links والـ hosts
tools/          build_topology.py: بيبني الـ topology من ملفات الـ Excel. 3d/build_basemap.py: الخريطة المدمجة وخط القناة. zabbix_token.py: الـ user والـ token بتوع Zabbix
tests/          engine.test.mjs وtest_api.py وtest_topology.py وtest_map.py وtest_zabbix.py، ومن المتصفح test_pages_ui.py وtest_map_ui.py وtest_simulator_ui.py وtest_connection_ui.py. test_people.py وtest_people_ui.py وtest_forwarder.ps1: الـ AD والـ logins. fake_agent.py: SNMP agent وهمي للتجربة
docs/           DEPLOY.md: التركيب والتحديث على السيرفر
```
