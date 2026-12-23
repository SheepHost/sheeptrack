# Self-hosting on one server

This page installs SheepTrack on a single Linux server with Docker, without Dokploy. The folder [`deploy/selfhost`](../deploy/selfhost) holds a compose file that runs the app, PostgreSQL 17, RustFS (S3 storage for replays) and Caddy (HTTPS certificates, requested and renewed for you). If you already use Dokploy, follow [install.md](install.md) instead.

## You need two domain names

SheepTrack needs one address for the dashboard, for example `analytics.example.com`, and **a second one for the replay player**, for example `player.analytics.example.com`. Both point to the same server.

A replay rebuilds a recorded web page inside a frame. That page comes from your visitors, so it must not run on the same address as the dashboard, where it could reach your session. With one domain only, **replays stay blank**. The server setting behind this is `PLAYER_ORIGIN`; the setup script fills it in from the second domain.

Do not sign in to the dashboard on the player domain, and do not set cookies on a parent domain they share.

## What to plan for

SheepTrack keeps events for 395 days and replays for 30 days by default (both can be changed per project). The table assumes 13 months of events.

| Events per month | CPU | Memory | Database after 13 months | Disk to plan |
|---|---|---|---|---|
| 100,000 | 2 cores | 2 GB | about 1 GB | 20 GB |
| 1 million | 2 to 4 cores | 4 GB | about 11 GB | 60 GB |
| 3 million | 4 to 8 cores | 8 to 16 GB | about 32 GB | 150 GB |
| 10 million | 8 to 12 cores | 32 GB | about 110 GB | 500 GB |

What was measured, in December 2026:

- **Disk:** 2.98 million generated events took 2.5 GB in PostgreSQL, indexes included (about 0.83 KB per event). The compressed database dump was 196 MB (about 66 bytes per event).
- **Query times:** at 2.94 million events over 30 days, on 12 cores and 15 GB, most analyses answer in under 2 seconds and web analytics in 2 to 3 seconds ([perf.md](perf.md)).
- **Idle memory:** the four containers used about 250 MB right after installation.
- **Image:** 600 MB once built, and about 6 minutes to build on 12 cores.

Everything else in the table is an estimate: nobody has run SheepTrack at 10 million events per month, and smaller servers were not load-tested. Real events with many properties take more room than generated ones.

Add to these figures:

- **Replays.** Their size depends on your pages and on how long visitors stay. Plan a few hundred KB per recorded session as a first guess, then check the storage your instance really uses.
- **Backups.** 14 daily dumps are kept, in the same storage as the replays unless you move them (see below). The dump is held in memory while it is sent, which matters for a large database.
- **Building.** The image is built on the server. On a 2 GB server, add swap space first, or the build can run out of memory.

For a few million events and more, also apply the PostgreSQL settings in [ops.md](ops.md).

### ARM servers (arm64)

The release workflow builds the published image for `linux/amd64` and `linux/arm64`, but only when a `v*` version is tagged, and no version has been tagged yet. Pull requests build amd64 only. **SheepTrack has therefore never been built or run on arm64.** Building on an ARM server from this folder may well work, but nobody has checked it.

## Install

On the server you need [Docker Engine with the compose plugin](https://docs.docker.com/engine/install/), `git` and `openssl`. Ports 80 and 443 (TCP, plus UDP 443 for HTTP/3) must be open and free.

1. Create two DNS records (A, and AAAA if you use IPv6) for your two domains, pointing straight at the server, without a CDN or proxy in between. Behind one, all visitors would appear to come from the same address and share the same rate limits.
2. Get the code and create the secrets:

   ```bash
   git clone https://github.com/SheepHost/sheeptrack.git && cd sheeptrack/deploy/selfhost && ./setup.sh analytics.example.com
   ```

   The player domain is `player.` followed by the first one. To choose another: `./setup.sh analytics.example.com replay.example.net`.

3. Start:

   ```bash
   docker compose up -d --build
   ```

4. **Create your account right away** at `https://analytics.example.com/signup`. The first person to sign up owns the instance.
5. Check `https://analytics.example.com/readyz`: it answers `{"db":true,"s3":true}`.

Database migrations run by themselves at each start. All commands below are run from `deploy/selfhost`. If something fails, start with `docker compose ps` and `docker compose logs app caddy`.

### The files of this folder

- `.env`, written by `setup.sh` once: the domains and the secrets. **Copy it somewhere safe, outside the server.** `ENCRYPTION_KEY` cannot be recovered. The script never overwrites this file.
- `.env.app`, optional, yours to write: any other setting of the server, one `NAME=value` per line. Run `docker compose up -d` after a change.

  ```
  SMTP_URL=smtps://user:password@smtp.example.com:465
  SMTP_FROM=SheepTrack <no-reply@example.com>
  ```

  Without `SMTP_URL` no e-mail is sent: invitation links are shown to the person who invites, and a forgotten password cannot be reset by e-mail. Other settings (several organizations, licence key, single sign-on) are listed in [install.md](install.md).

Caddy writes no access log. IP addresses, request headers and page addresses (which can hold a token) are removed from its error messages.

The containers use the private network `10.231.57.0/24`. If your server already uses it, set `PROXY_SUBNET`, `PROXY_IP` (an address in it, for Caddy) and `PROXY_IP_RANGE` (a part of it that excludes that address) in `.env`. The same network has an IPv6 range (`PROXY_SUBNET6`, `PROXY_IP6`, `PROXY_IP6_RANGE`), so that IPv6 visitors keep their own address. This needs Docker Engine 27 or later.

## Backups

The app dumps the database every day at 04:15 and keeps 14 days. **With this compose file those dumps stay on the same disk as the database**, so they do not protect you from losing the server. Either send them to an S3 storage elsewhere, in `.env.app`:

```
BACKUP_S3_ENDPOINT=https://s3.example.com
BACKUP_S3_REGION=us-east-1
BACKUP_S3_BUCKET=sheeptrack-backups
BACKUP_S3_ACCESS_KEY=...
BACKUP_S3_SECRET_KEY=...
```

or copy them off the server yourself. This writes a dump to a file:

```bash
docker compose exec -T db pg_dump -U postgres -Fc sheeptrack > sheeptrack-$(date +%F).dump
```

Replay files are not in the dump. To archive them (the storage stops during the copy):

```bash
docker compose stop s3 && docker run --rm -v sheeptrack-selfhost_s3-data:/data:ro -v "$PWD":/out alpine tar czf /out/replays-$(date +%F).tar.gz -C /data . ; docker compose start s3
```

### Restoring a database dump

This replaces the current data.

```bash
docker compose stop app && docker compose exec -T db dropdb -U postgres --force sheeptrack && docker compose exec -T db createdb -U postgres sheeptrack && docker compose exec -T db pg_restore -U postgres -d sheeptrack --exit-on-error < sheeptrack-YYYY-MM-DD.dump && docker compose start app
```

On a new server, put your saved `.env` in this folder instead of running `setup.sh`, start once with `docker compose up -d --build` (this creates the database roles), then run the command above.

## Updates

Save a dump first, then:

```bash
git pull && docker compose up -d --build
```

Migrations are never reversed. To go back to an older version, check out the previous code and restore the dump taken before the update.

`docker compose down` stops everything and keeps the data. **`docker compose down -v` deletes the database, the replays and the certificates.**

### Using a published image

Once a version is released, you can skip the build: add `SHEEPTRACK_IMAGE=ghcr.io/sheephost/sheeptrack:X.Y` to `.env`, then run `docker compose pull app && docker compose up -d --no-build`. To update, change the version and run the same command. **No image is published yet**, so build from source for now.
