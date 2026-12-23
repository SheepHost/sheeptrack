#!/bin/sh
# Writes the .env file of this folder: the two domain names and random secrets. An existing file is never overwritten.
# Usage: ./setup.sh analytics.example.com [player.analytics.example.com]
set -eu

die() { echo "setup.sh: $*" >&2; exit 1; }

# "https://Analytics.Example.com/" -> "analytics.example.com"; anything that is not a bare host name is refused.
host() {
  h=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  h=${h#http://}; h=${h#https://}; h=${h%/}
  case $h in
    ''|*[!a-z0-9.-]*|.*|*.|-*|*..*) die "'$1' is not a domain name (expected something like analytics.example.com, without path or port)" ;;
    *.*) ;;
    *) die "'$1' needs a dot: a certificate can only be issued for a full domain name" ;;
  esac
  case $h in *[!0-9.]*) ;; *) die "'$1' is an IP address: use a domain name" ;; esac
  printf '%s' "$h"
}

[ $# -ge 1 ] && [ $# -le 2 ] || die "usage: ./setup.sh analytics.example.com [player.analytics.example.com]"
domain=$(host "$1")
player=$(host "${2:-player.$domain}")
[ "$domain" != "$player" ] || die "the replay player needs a domain different from $domain"

dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
env_file=$dir/.env
[ ! -e "$env_file" ] || die "$env_file already exists, nothing was changed (it holds your secrets: keep it)"
command -v openssl >/dev/null 2>&1 || die "openssl is missing: install it, then run this again"
[ -w "$dir" ] || die "$dir is not writable"

secret() {
  s=$(openssl rand -hex 32) || die "openssl could not produce a secret"
  [ ${#s} -eq 64 ] || die "openssl could not produce a secret"
  printf '%s' "$s"
}
# Everything is generated before anything is written.
postgres=$(secret); app=$(secret); backup=$(secret); jwt=$(secret); enc=$(secret); s3_key=$(secret); s3_secret=$(secret)

umask 077
tmp=$(mktemp "$dir/.env.XXXXXX") || die "cannot create a file in $dir"
trap 'rm -f "$tmp"' EXIT
cat > "$tmp" <<EOF
# Created by setup.sh. Keep a copy somewhere else: ENCRYPTION_KEY cannot be recovered.
DOMAIN=$domain
PLAYER_DOMAIN=$player
POSTGRES_PASSWORD=$postgres
APP_DB_PASSWORD=$app
BACKUP_DB_PASSWORD=$backup
JWT_SECRET=$jwt
ENCRYPTION_KEY=$enc
S3_ACCESS_KEY=$(printf '%.20s' "$s3_key")
S3_SECRET_KEY=$s3_secret
EOF
# A hard link fails if the file appeared meanwhile (two runs at once): no overwrite, ever.
ln "$tmp" "$env_file" 2>/dev/null || die "$env_file already exists, nothing was changed"

echo "Wrote $env_file"
echo "Point $domain and $player to this server (ports 80 and 443 open), then: docker compose up -d --build"
echo "Then create your account at once on https://$domain/signup: the first person to sign up owns the instance."
