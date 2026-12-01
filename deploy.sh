#!/bin/sh
# Đưa code SEODO Mailer lên hosting AZDIGI (mailer.seodo.vn) và khởi động lại app.
# Không đụng tới .env, data/ (danh bạ, lịch sử gửi) và seeds.json trên máy chủ.
set -e
HOST=seodovn@103.221.221.33
KEY="$HOME/.ssh/doankien_academy"
cd "$(dirname "$0")"
rsync -az --delete -e "ssh -i $KEY -p 2210" \
  --exclude node_modules --exclude data --exclude .env --exclude seeds.json --exclude .claude --exclude loc-email \
  ./ "$HOST:seodo-mailer/"
ssh -i "$KEY" -p 2210 "$HOST" '
  source ~/nodevenv/seodo-mailer/22/bin/activate && cd ~/seodo-mailer && npm install --omit=dev --no-audit --no-fund >/dev/null &&
  cloudlinux-selector restart --json --interpreter nodejs --app-root seodo-mailer >/dev/null &&
  sleep 3 && curl -s -m 20 -H "Host: mailer.seodo.vn" -o /dev/null -w "mailer.seodo.vn: %{http_code}\n" http://103.221.221.33/healthz'
