#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# DevLabMaster — Safe Weekly Docker Disk Cleanup
#
# Reclaims stopped managed lab containers, dangling image layers, and old
# build cache while preserving all tagged pre-pulled base lab images.
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Starting DevLabMaster Docker disk cleanup"
docker system df || true

# 1. Remove exited managed lab containers older than 2 hours.
docker container prune -f --filter "label=linuxlabs.managed=true" --filter "until=2h"

# 2. Remove only dangling (untagged) image layers — NEVER pass -a so pre-pulled
#    tagged base lab images (ubuntu, jenkins, terraform, localstack, etc.) stay cached.
docker image prune -f

# 3. Reclaim unused build cache older than 7 days.
docker builder prune -f --filter "until=168h"

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Docker disk cleanup complete"
docker system df || true

# Optional disk-pressure webhook alert (>= 85% used on /).
disk_pct="$(df -P / | awk 'NR==2 {gsub("%",""); print $5}' 2>/dev/null || echo 0)"
if [[ -n "${ALERT_WEBHOOK_URL:-}" && "$disk_pct" =~ ^[0-9]+$ ]] && (( disk_pct >= 85 )); then
  msg="Host root disk usage is ${disk_pct}% after weekly Docker cleanup on $(hostname -s 2>/dev/null || echo server)."
  curl -fsS --max-time 10 -H "Content-Type: application/json" \
    -d "{\"text\":\"[DevLabMaster Disk Alert] ${msg}\",\"content\":\"[DevLabMaster Disk Alert] ${msg}\"}" \
    "$ALERT_WEBHOOK_URL" >/dev/null 2>&1 || true
fi
