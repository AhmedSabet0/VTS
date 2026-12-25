"""Make the Zabbix account NetTwin reads with, and print its API token.

usage:
    python3 tools/zabbix_token.py http://ZABBIX-ADDRESS/zabbix [--groups "Group 1,Group 2"] [--insecure] [--rights-only]

It asks for a Super admin login of that Zabbix, which is used once and stored nowhere, and makes:

  role "NetTwin API"   may call six read methods and event.acknowledge, and nothing else
  user group "NetTwin" read access to the host groups (all of them, or those in --groups)
  user "nettwin"       in that role and group, with a random password nobody is told
  API token            printed once: paste it in NetTwin, Settings, Zabbix

Run it again to get a new token: the old one stops working. A host group added to Zabbix later is
not readable by itself: run it with --rights-only, which adds the group and keeps the token. Only the standard library is used,
so it runs on the Zabbix server, on the NetTwin server or on a laptop. Zabbix 6.0 or later.
"""

import argparse
import getpass
import json
import os
import secrets
import ssl
import sys
import urllib.error
import urllib.request

METHODS = ["event.acknowledge", "event.get", "host.get", "hostgroup.get", "item.get", "problem.get", "trigger.get"]
ROLE, GROUP, USER, TOKEN = "NetTwin API", "NetTwin", "nettwin", "NetTwin"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A login must not follow a redirect to somewhere else."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Api:
    def __init__(self, url, insecure=False):
        ctx = ssl.create_default_context()
        if insecure:
            ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
        self.open = urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=ctx)).open
        url = url if "://" in url else "http://" + url
        url = url.rstrip("/")
        if url.endswith(".php"):
            url = url.rsplit("/", 1)[0]
        self.auth, self.url, err = None, None, None
        for base in (url, url + "/zabbix"):
            self.url = base + "/api_jsonrpc.php"
            try:
                self.version = self("apiinfo.version", {})
                break
            except SystemExit as e:
                err = err or e
        else:
            raise err
        self.nums = tuple(int(x) for x in self.version.split(".")[:2] if x.isdigit())
        if self.nums < (6, 0):
            sys.exit(f"This is Zabbix {self.version}. NetTwin needs 6.0 or later.")

    def __call__(self, method, params):
        body = {"jsonrpc": "2.0", "method": method, "params": params, "id": 1}
        head = {"Content-Type": "application/json-rpc"}
        if self.auth:
            if self.nums >= (6, 4):
                head["Authorization"] = "Bearer " + self.auth
            else:
                body["auth"] = self.auth
        try:
            with self.open(urllib.request.Request(self.url, json.dumps(body).encode(), head), timeout=30) as r:
                data = json.load(r)
        except urllib.error.HTTPError as e:
            if e.headers.get("Location"):
                sys.exit(f"The server sends us to {e.headers['Location']}. Use that address.")
            sys.exit(f"{self.url}: HTTP {e.code}")
        except (urllib.error.URLError, OSError) as e:
            sys.exit(f"{self.url}: {getattr(e, 'reason', e)}")
        except ValueError:
            sys.exit(f"{self.url} is not a Zabbix API")
        if "error" in data:
            sys.exit(f"{method}: {data['error'].get('data') or data['error'].get('message')}")
        return data["result"]


def main():
    a = argparse.ArgumentParser(description="Make the read-only Zabbix account of NetTwin and print its API token.")
    a.add_argument("url")
    a.add_argument("--groups", default="", help="only these host groups, separated by commas (default: all)")
    a.add_argument("--insecure", action="store_true", help="accept a certificate that cannot be checked")
    a.add_argument("--rights-only", action="store_true", help="give read access to new host groups and keep the token as it is")
    o = a.parse_args()
    z = Api(o.url, o.insecure)
    print(f"Zabbix {z.version} at {z.url}", file=sys.stderr)
    print("Super admin user [Admin]: ", end="", file=sys.stderr, flush=True)  # stdout carries only the token
    name = input().strip() or "Admin"
    password = os.environ.get("ZABBIX_ADMIN_PASSWORD") or getpass.getpass("Password (not shown, not stored): ")
    z.auth = z("user.login", {"username": name, "password": password})
    try:
        build(z, [g.strip() for g in o.groups.split(",") if g.strip()], o.rights_only)
    finally:
        z("user.logout", [])


def one(z, method, by, value, idname):
    r = z(method, {"output": [idname], "filter": {by: value}})
    return r[0][idname] if r else None


def build(z, names, rights_only=False):
    groups = z("hostgroup.get", {"output": ["groupid", "name"], **({"filter": {"name": names}} if names else {})})
    missing = set(names) - {g["name"] for g in groups}
    if missing:
        sys.exit("No such host group: " + ", ".join(sorted(missing)))

    # One page has to stay enabled in every role. The dashboard shows only what the user may read.
    rules = {"ui": [{"name": "monitoring.dashboard", "status": 1}], "ui.default_access": 0, "api.access": 1, "api.mode": 1, "api": METHODS,
             "actions": [{"name": "acknowledge_problems", "status": 1}, {"name": "add_problem_comments", "status": 1}],
             "actions.default_access": 0, "modules.default_access": 0, "services.read.mode": 0, "services.write.mode": 0}
    rid = one(z, "role.get", "name", ROLE, "roleid")
    if rid:
        z("role.update", {"roleid": rid, "rules": rules})
    else:
        rid = z("role.create", {"name": ROLE, "type": 1, "rules": rules})["roleids"][0]

    rights = [{"id": g["groupid"], "permission": 2} for g in groups]  # 2 = read
    grp = {"hostgroup_rights" if z.nums >= (6, 2) else "rights": rights}
    gid = one(z, "usergroup.get", "name", GROUP, "usrgrpid")
    if gid:
        z("usergroup.update", {"usrgrpid": gid, **grp})
    else:
        gid = z("usergroup.create", {"name": GROUP, **grp})["usrgrpids"][0]

    uid = one(z, "user.get", "username", USER, "userid")
    if uid:
        z("user.update", {"userid": uid, "roleid": rid, "usrgrps": [{"usrgrpid": gid}]})
    else:
        # a password is required; it is long, random, and thrown away here
        uid = z("user.create", {"username": USER, "passwd": secrets.token_urlsafe(24) + "aA1!", "roleid": rid,
                                "usrgrps": [{"usrgrpid": gid}]})["userids"][0]

    if rights_only:
        print(f"Read access to {len(groups)} host groups. The token did not change.", file=sys.stderr)
        return
    old = z("token.get", {"output": ["tokenid"], "userids": [uid], "filter": {"name": TOKEN}})
    if old:
        z("token.delete", [t["tokenid"] for t in old])
    tid = z("token.create", {"name": TOKEN, "userid": uid, "description": "Read by NetTwin"})["tokenids"][0]
    token = z("token.generate", [tid])[0]["token"]
    print(f"Role, group, user and token are ready ({len(groups)} host groups, read only).\n"
          "Paste this in NetTwin, Settings, Zabbix. It is not shown again:", file=sys.stderr)
    print(token)


if __name__ == "__main__":
    main()
