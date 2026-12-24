# Deploying NetTwin

A Linux VM with Docker and Docker Compose, 2 vCPU, 4 GB RAM, 20 GB disk, and a route to the
management addresses of the devices. The firewall has to allow ICMP and UDP 161 from the server to
them, and UDP/TCP 514 and UDP 162 from them to the server.

## New install

```bash
git clone https://github.com/AhmedSabet0/VTS.git nettwin
cd nettwin
cp .env.example .env
openssl rand -base64 48        # goes into SECRET_KEY
nano .env                      # DB_PASSWORD, ADMIN_PASSWORD, SECRET_KEY, DEMO_MODE=0
docker compose up -d --build
docker compose logs -f app     # wait for "NetTwin ready"
```

Open `http://SERVER-IP:8080`.

Keep a copy of `SECRET_KEY`: it encrypts the SNMP credentials in the database.

## Upgrade an install that is already running

Do it in the **same folder**. Docker names the database volume after the folder, so a new folder
starts with an empty database.

```bash
cd /path/to/the/current/folder
docker compose exec -T db pg_dump -U vtsmon vtsmon | gzip > ../before-nettwin-$(date +%F).sql.gz
cp .env ../env.backup
git pull
docker compose up -d --build
docker compose logs -f app
```

Your `.env`, users, SNMP settings and history stay as they are. Everybody signs in once more.

If the current folder is not a git clone, copy the new files over it and keep `.env`.

To go back: `git checkout <previous commit>` and `docker compose up -d --build`. The database needs
nothing undone.

## Server without internet

Build on a machine that has internet and Docker, then move the images:

```bash
docker compose build
docker pull postgres:16-alpine
docker save nettwin:latest postgres:16-alpine | gzip > nettwin-images.tar.gz
```

Copy `nettwin-images.tar.gz` and the project folder to the server, then:

```bash
docker load < nettwin-images.tar.gz
docker compose up -d           # without --build
```

The remote password needs internet on the server, so leave `REMOTE_AUTH_URL` empty here and use the
Password button.

The Map view then draws its built-in map. For the satellite photos, fill the cache on a machine
with internet (start NetTwin there and leave it about ten minutes) and move it:

```bash
# there
docker compose cp app:/data/maptiles ./maptiles
# on the server, in the project folder
docker compose cp ./maptiles app:/data/
```

## Map tiles

The server downloads satellite and height tiles once and keeps them in the `maptiles` volume;
browsers only ever talk to this server. It needs outgoing HTTPS to `tiles.maps.eox.at` and
`s3.amazonaws.com`. `MAP_ONLINE=0` in `.env` turns that off.

```bash
docker compose logs app | grep nettwin.map      # "Map cache filled: N new tiles" when it is done
```

## Ports already in use

| Port | Used for | If something else owns it |
|---|---|---|
| 8080/tcp | web page | set `HTTP_PORT=8090` in `.env` |
| 514/udp, 514/tcp | syslog | change the left side in `docker-compose.yml`, for example `1514:5514/udp`, and point the devices at it |
| 162/udp | SNMP traps | same, or leave traps to the other tool: syslog and polling still work |

`sudo ss -lntup | grep -E ':(8080|514|162) '` shows who owns them. On a Zabbix server read
`docs/deploy-zabbix.md` as well.

## HTTPS with nginx

```nginx
server {
    listen 443 ssl;
    server_name nettwin.example.local;
    ssl_certificate     /etc/nginx/ssl/nettwin.crt;
    ssl_certificate_key /etc/nginx/ssl/nettwin.key;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
    location /api/stream {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
}
```

Set `COOKIE_SECURE=1` in `.env`, then `docker compose up -d`.

## Check it

```bash
curl -fsS http://127.0.0.1:8080/healthz && echo ok
docker compose ps
```

Then in the page: sign in, open **Simulator**, press **Check connectivity**, open a device and press
**Real ping**. A simulated ping that works next to a real one that does not is a fault in the network
or a gap in the design files; both are worth knowing.
