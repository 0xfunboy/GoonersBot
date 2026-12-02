#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${GOONERBOT_ENV_FILE:-${SCRIPT_DIR}/../.env}"

read_dotenv_var() {
  local key="$1"
  local file="$2"
  [[ -f "$file" ]] || return 0
  awk -v k="$key" '
    /^[[:space:]]*(#|$)/ { next }
    {
      idx = index($0, "=")
      if (idx == 0) next
      name = substr($0, 1, idx - 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", name)
      if (name != k) next
      val = substr($0, idx + 1)
      sub(/\r$/, "", val)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", val)
      if ((val ~ /^".*"$/) || (val ~ /^\047.*\047$/)) {
        val = substr(val, 2, length(val) - 2)
      } else {
        sub(/[[:space:]]+#.*$/, "", val)
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", val)
      }
      print val
      exit
    }
  ' "$file"
}

BOT_TOKEN="${TELEGRAM_BOT_TOKEN:-$(read_dotenv_var TELEGRAM_BOT_TOKEN "$ENV_FILE")}"
API_ROOT="${TELEGRAM_API_ROOT:-$(read_dotenv_var TELEGRAM_API_ROOT "$ENV_FILE")}"
API_ROOT="${API_ROOT:-https://api.telegram.org}"
API_ROOT="${API_ROOT%/}"
ADMIN_IDS="${ADMIN_CHAT_ID:-$(read_dotenv_var ADMIN_CHAT_ID "$ENV_FILE")}"
if [[ -z "$ADMIN_IDS" ]]; then
  ADMIN_IDS="${CAPABILITY_LOCAL_DEVELOPMENT_ADMIN_IDS:-$(read_dotenv_var CAPABILITY_LOCAL_DEVELOPMENT_ADMIN_IDS "$ENV_FILE")}"
fi
ADMIN_CHAT_ID="${ADMIN_IDS%%,*}"
HOSTNAME="$(hostname)"
DATE="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"

# Extract last failure log lines
LAST_LOGS="$(journalctl --user -u goonerbot-x-frontend.service -n 5 --no-pager 2>/dev/null | tail -n 4 || echo "No logs available")"

ALERT_TEXT="🚨 <b>CRITICAL SYSTEM ALERT: ${HOSTNAME}</b>
📅 <i>${DATE}</i>

⚠️ <b>Service:</b> <code>goonerbot-x-frontend.service</code>
The service failed <b>5 consecutive attempts</b> and was <b>AUTOMATICALLY HALTED</b> by systemd to prevent crash-loop CPU/log saturation.

<b>Recent logs:</b>
<pre>${LAST_LOGS}</pre>

<i>To restart manually after investigating:</i>
<code>systemctl --user reset-failed goonerbot-x-frontend && systemctl --user start goonerbot-x-frontend</code>"

if [[ -n "$BOT_TOKEN" && -n "$ADMIN_CHAT_ID" ]]; then
  # Send via Telegram API
  curl -s -X POST "${API_ROOT}/bot${BOT_TOKEN}/sendMessage" \
    -d "chat_id=${ADMIN_CHAT_ID}" \
    --data-urlencode "text=${ALERT_TEXT}" \
    -d "parse_mode=HTML" >/dev/null 2>&1 || true
else
  logger -p user.warn "[CRITICAL ALERT] Telegram alert skipped: TELEGRAM_BOT_TOKEN or ADMIN_CHAT_ID/CAPABILITY_LOCAL_DEVELOPMENT_ADMIN_IDS is not configured."
fi

logger -p user.crit "[CRITICAL ALERT] goonerbot-x-frontend reached 5 failure retries on ${HOSTNAME} and was halted."

