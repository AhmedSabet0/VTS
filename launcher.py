"""Standalone entry point for VTS Monitor (used directly or packaged as .exe)."""

import argparse
import asyncio
import multiprocessing
import os
import sys
import threading
import time
import urllib.request
import webbrowser


def _app_dir():
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.realpath(sys.executable))
    return os.path.realpath(os.path.dirname(__file__))


def _load_env(app_dir):
    try:
        from dotenv import load_dotenv
    except ImportError:
        return
    env_file = os.path.join(app_dir, ".env")
    if os.path.isfile(env_file):
        load_dotenv(env_file, override=False)


def _open_browser_when_ready(port):
    url = f"http://127.0.0.1:{port}"
    health = f"{url}/healthz"
    for _ in range(60):
        time.sleep(0.25)
        try:
            with urllib.request.urlopen(health, timeout=1) as resp:
                if resp.status == 200:
                    webbrowser.open(url)
                    return
        except Exception:
            pass


def main():
    multiprocessing.freeze_support()
    app_dir = _app_dir()
    _load_env(app_dir)

    p = argparse.ArgumentParser(description="VTS Monitor server")
    p.add_argument("--host", default=os.getenv("HOST", "0.0.0.0"), help="Bind address (default: 0.0.0.0)")
    p.add_argument("--port", type=int, default=int(os.getenv("HTTP_PORT", "8080")), help="HTTP port (default: 8080)")
    p.add_argument("--demo", action="store_true", help="Force DEMO_MODE=1")
    p.add_argument("--live", action="store_true", help="Force DEMO_MODE=0")
    p.add_argument("--no-browser", action="store_true", help="Do not open the web UI automatically")
    p.add_argument("--user", default="", help="Username for --set-password (default: ADMIN_USER)")
    p.add_argument("--set-password", metavar="PASSWORD", help="Set password for --user (or ADMIN_USER) and exit")
    p.add_argument("--set-all-passwords", metavar="PASSWORD", help="Set password for all users in the database and exit")
    p.add_argument("--hash-password", metavar="PASSWORD", help="Print Remote Auth JSON with hashed password and exit")
    args = p.parse_args()

    if args.hash_password is not None:
        import json
        from app import crypto
        print(json.dumps({"enabled": True, "session_version": 1, "password_hash": crypto.hash_password(args.hash_password)}, indent=2))
        return

    if args.set_password is not None or args.set_all_passwords is not None:
        from app import config, passwords
        if args.set_all_passwords is not None:
            if len(args.set_all_passwords) < 8:
                print("Error: password must be at least 8 characters.", file=sys.stderr)
                sys.exit(1)
            n = asyncio.run(passwords.cli_set_all_passwords(args.set_all_passwords))
            print(f"Updated password for {n} user(s) in {config.DATABASE_URL}.")
        else:
            if len(args.set_password) < 8:
                print("Error: password must be at least 8 characters.", file=sys.stderr)
                sys.exit(1)
            target = args.user.strip() or config.ADMIN_USER
            asyncio.run(passwords.cli_set_password(target, args.set_password))
            print(f"Updated password for '{target}' in {config.DATABASE_URL}.")
        return

    if args.demo:
        os.environ["DEMO_MODE"] = "1"
    elif args.live:
        os.environ["DEMO_MODE"] = "0"

    import uvicorn
    from app import config
    from app.main import app

    mode = "DEMO" if config.DEMO_MODE else "LIVE"
    print(f"VTS Monitor ({mode}) starting on http://127.0.0.1:{args.port}")
    print(f"Database: {config.DATABASE_URL}")
    print(f"Topology: {config.TOPOLOGY_FILE}")
    print("Created by GET Technical team")
    print("Keep this window open while using the monitor. Press Ctrl+C to stop.\n")

    no_browser = args.no_browser or config._bool("NO_BROWSER")
    if not no_browser:
        threading.Thread(target=_open_browser_when_ready, args=(args.port,), daemon=True).start()

    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        proxy_headers=True,
        forwarded_allow_ips="*",
    )


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except Exception as exc:
        print(f"\nFatal error: {exc}", file=sys.stderr)
        if getattr(sys, "frozen", False) and sys.stdin and sys.stdin.isatty():
            input("Press Enter to exit...")
        sys.exit(1)
