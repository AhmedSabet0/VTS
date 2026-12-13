"""Tiny SNMP v2c responder for testing the poller without real switches.
usage: python tests/fake_agent.py [port]   (answers community 'public')"""

import asyncio
import sys

from pyasn1.codec.ber import decoder, encoder
from pyasn1.type.univ import ObjectIdentifier
from pysnmp.proto import api

P = api.PROTOCOL_MODULES[api.SNMP_VERSION_2C]


def build_table():
    t = {}
    def put(oid, val):
        t[ObjectIdentifier(oid)] = val
    put("1.3.6.1.2.1.1.1.0", P.OctetString("Cisco IOS XE Software, Catalyst L3 Switch Software (CAT9K_IOSXE)"))
    put("1.3.6.1.2.1.1.3.0", P.TimeTicks(123456789))
    put("1.3.6.1.2.1.1.5.0", P.OctetString("DC-SUEZ01-A-SW"))
    for member in (1, 2):
        for port in range(1, 25):
            idx = member * 1000 + port
            name = f"GigabitEthernet{member}/0/{port}"
            put(f"1.3.6.1.2.1.31.1.1.1.1.{idx}", P.OctetString(name))
            put(f"1.3.6.1.2.1.2.2.1.7.{idx}", P.Integer(1))
            put(f"1.3.6.1.2.1.2.2.1.8.{idx}", P.Integer(1 if port in (1, 2, 7, 8) else 2))
            put(f"1.3.6.1.2.1.31.1.1.1.6.{idx}", P.Counter64(10_000_000 * port))
            put(f"1.3.6.1.2.1.31.1.1.1.10.{idx}", P.Counter64(5_000_000 * port))
            put(f"1.3.6.1.2.1.2.2.1.14.{idx}", P.Counter32(0))
            put(f"1.3.6.1.2.1.2.2.1.20.{idx}", P.Counter32(0))
            put(f"1.3.6.1.2.1.31.1.1.1.15.{idx}", P.Gauge32(1000))
    put("1.3.6.1.4.1.9.9.109.1.1.1.1.8.1000", P.Gauge32(23))
    put("1.3.6.1.4.1.9.9.109.1.1.1.1.12.1000", P.Gauge32(400000))
    put("1.3.6.1.4.1.9.9.109.1.1.1.1.13.1000", P.Gauge32(600000))
    put("1.3.6.1.4.1.9.9.500.1.2.1.1.1.1000", P.Gauge32(1))
    put("1.3.6.1.4.1.9.9.500.1.2.1.1.1.2000", P.Gauge32(2))
    put("1.3.6.1.4.1.9.9.500.1.2.1.1.6.1000", P.Integer(4))
    put("1.3.6.1.4.1.9.9.500.1.2.1.1.6.2000", P.Integer(4))
    return dict(sorted(t.items()))


TABLE = build_table()
KEYS = list(TABLE)


def nxt(oid):
    for k in KEYS:
        if k > oid:
            return k, TABLE[k]
    return oid, P.EndOfMibView()


class Proto(asyncio.DatagramProtocol):
    def connection_made(self, tr):
        self.tr = tr

    def datagram_received(self, data, addr):
        msg, _ = decoder.decode(data, asn1Spec=P.Message())
        if str(P.apiMessage.get_community(msg)) != "public":
            return
        req = P.apiMessage.get_pdu(msg)
        rsp = P.apiPDU.get_response(req)
        binds = P.apiPDU.get_varbinds(req)
        out = []
        if req.isSameTypeWith(P.GetRequestPDU()):
            for oid, _ in binds:
                out.append((oid, TABLE.get(oid, P.NoSuchObject())))
        elif req.isSameTypeWith(P.GetNextRequestPDU()):
            for oid, _ in binds:
                out.append(nxt(oid))
        elif req.isSameTypeWith(P.GetBulkRequestPDU()):
            reps = int(P.apiBulkPDU.get_max_repetitions(req))
            for oid, _ in binds:
                cur = oid
                for _ in range(reps):
                    cur, val = nxt(cur)
                    out.append((cur, val))
                    if isinstance(val, P.EndOfMibView.__class__) or val.__class__.__name__ == "EndOfMibView":
                        break
        P.apiPDU.set_varbinds(rsp, out)
        P.apiMessage.set_pdu(msg, rsp)
        self.tr.sendto(encoder.encode(msg), addr)


async def main(port):
    loop = asyncio.get_running_loop()
    await loop.create_datagram_endpoint(Proto, local_addr=("127.0.0.1", port))
    print("fake agent on", port, flush=True)
    await asyncio.Event().wait()


if __name__ == "__main__":
    asyncio.run(main(int(sys.argv[1]) if len(sys.argv) > 1 else 1161))
