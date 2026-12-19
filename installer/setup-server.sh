#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# DevLabMaster — Interactive One-Command Server Setup
#
# Run on a fresh Ubuntu/Debian server (standalone or from inside the repo):
#   sudo bash setup-server.sh
#
# What it does:
#   1. Checks root access, OS, RAM, and disk space
#   2. Prompts interactively for deployment mode, domain/URL, HTTPS, admin
#      emails, plan enforcement, and optional GitHub / Google OAuth credentials
#   3. Installs Docker Engine + Docker Compose (or hands off to k3s installer)
#   4. Verifies whether the host supports privileged Docker-in-Docker labs
#   5. Clones or syncs the project, generates strong secrets, and writes .env
#   6. Optionally configures Caddy for automatic Let's Encrypt HTTPS
#   7. Builds and starts PostgreSQL, schema migration, API, and web services
#   8. Pre-pulls all lab sandbox images so labs launch quickly
#   9. Runs an initial verified database backup and schedules daily 02:00 backups
#  10. Verifies /api/health before finishing
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; DIM='\033[2m'; RESET='\033[0m'

info()    { echo -e "${CYAN}[•]${RESET} $*"; }
success() { echo -e "${GREEN}[✓]${RESET} $*"; }
warn()    { echo -e "${YELLOW}[!]${RESET} $*"; }
die()     { echo -e "${RED}[✗]${RESET} $*" >&2; exit 1; }
header()  { echo -e "\n${BOLD}${CYAN}── $* ──${RESET}"; }

# Read interactive answers from /dev/tty so piped execution (curl ... | sudo bash) works.
TTY="/dev/tty"
if [[ ! -r "${TTY}" ]]; then
  die "Interactive terminal (/dev/tty) is required. Run this script in an SSH or terminal session."
fi

prompt() {
  local label="$1" default="${2:-}" var_name="$3" input=""
  if [[ -n "${default}" ]]; then
    read -rp "  ${label} [${default}]: " input < "${TTY}"
    printf -v "${var_name}" '%s' "${input:-${default}}"
  else
    read -rp "  ${label}: " input < "${TTY}"
    printf -v "${var_name}" '%s' "${input}"
  fi
}

prompt_secret() {
  local label="$1" var_name="$2" input=""
  read -rsp "  ${label}: " input < "${TTY}"
  echo "" > "${TTY}"
  printf -v "${var_name}" '%s' "${input}"
}

prompt_yes_no() {
  local label="$1" default="${2:-y}" input="" hint="[Y/n]"
  [[ "${default}" == "n" ]] && hint="[y/N]"
  read -rp "  ${label} ${hint}: " input < "${TTY}"
  input="${input:-${default}}"
  [[ "${input}" =~ ^[Yy]$ ]]
}

generate_secret() {
  local length="$1"
  (set +o pipefail; tr -dc 'A-Za-z0-9' </dev/urandom | head -c "${length}")
}

detect_local_repo() {
  local script_path="${BASH_SOURCE[0]:-}"
  if [[ -n "${script_path}" && -f "${script_path}" ]]; then
    local script_dir candidate
    script_dir="$(cd "$(dirname "${script_path}")" && pwd)"
    candidate="$(cd "${script_dir}/.." && pwd)"
    if [[ -f "${candidate}/Dockerfile" && -f "${candidate}/docker-compose.yml" ]]; then
      echo "${candidate}"
      return 0
    fi
  fi
  if [[ -f "${PWD}/Dockerfile" && -f "${PWD}/docker-compose.yml" ]]; then
    echo "${PWD}"
    return 0
  fi
  return 1
}

# ── Banner & Preflight ────────────────────────────────────────────────────────
echo -e "${BOLD}${CYAN}"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  DevLabMaster — Server Setup"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo -e "${RESET}"

header "Preflight checks"

[[ "${EUID}" -eq 0 ]] || die "Run as root:  sudo bash $0"

if [[ -f /etc/os-release ]]; then
  # shellcheck disable=SC1091
  source /etc/os-release
  if [[ "${ID:-}" != "ubuntu" && "${ID:-}" != "debian" ]]; then
    warn "This script targets Ubuntu/Debian (detected: ${PRETTY_NAME:-unknown}). Continuing anyway."
  else
    success "OS: ${PRETTY_NAME}"
  fi
fi

TOTAL_RAM_MB=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)
FREE_DISK_GB=$(df -BG / | awk 'NR==2 {gsub("G",""); print $4}' 2>/dev/null || echo 0)
info "Resources: ${TOTAL_RAM_MB} MB RAM, ${FREE_DISK_GB} GB free disk on /"
(( TOTAL_RAM_MB > 0 && TOTAL_RAM_MB < 3500 )) && warn "Less than 4 GB RAM detected — Jenkins and Docker-in-Docker labs may be tight."
(( FREE_DISK_GB > 0 && FREE_DISK_GB < 10 )) && warn "Less than 10 GB free disk detected — building and pulling lab images requires ~10 GB."

LOCAL_REPO=""
if LOCAL_REPO="$(detect_local_repo)"; then
  success "Detected local project checkout at ${LOCAL_REPO}"
else
  info "Running standalone — will clone the repository during setup"
fi

# ── Interactive Configuration ─────────────────────────────────────────────────
header "Server configuration"

echo ""
echo -e "  ${BOLD}Deployment mode:${RESET}"
echo "    1) Docker Compose (recommended for a single server — fast, lightweight, optional auto-HTTPS)"
echo "    2) k3s Kubernetes (single-node k3s + local registry — uses installer/install.sh)"
echo ""
prompt "Choose deployment mode (1 or 2)" "1" DEPLOY_MODE
[[ "${DEPLOY_MODE}" == "1" || "${DEPLOY_MODE}" == "2" ]] || die "Invalid choice: ${DEPLOY_MODE}"

DEFAULT_REPO_URL="https://github.com/Shivam-yd/Linux-Lab-Master.git"
REPO_URL=""
REPO_BRANCH="main"
if [[ -z "${LOCAL_REPO}" ]]; then
  echo ""
  prompt "Git repository URL" "${DEFAULT_REPO_URL}" REPO_URL
  prompt "Git branch" "main" REPO_BRANCH
fi

if [[ "${DEPLOY_MODE}" == "2" ]]; then
  if [[ -z "${LOCAL_REPO}" ]]; then
    apt-get update -qq && apt-get install -y -qq git curl ca-certificates
    CLONE_DIR="/opt/linuxlabs-src"
    if [[ -d "${CLONE_DIR}/.git" ]]; then
      info "Updating ${CLONE_DIR}..."
      git -C "${CLONE_DIR}" fetch origin "${REPO_BRANCH}"
      git -C "${CLONE_DIR}" checkout "${REPO_BRANCH}"
      git -C "${CLONE_DIR}" pull --ff-only origin "${REPO_BRANCH}"
    else
      git clone --branch "${REPO_BRANCH}" "${REPO_URL}" "${CLONE_DIR}"
    fi
    LOCAL_REPO="${CLONE_DIR}"
  fi
  info "Launching k3s installer (${LOCAL_REPO}/installer/install.sh)..."
  exec bash "${LOCAL_REPO}/installer/install.sh"
fi

# Docker Compose configuration
echo ""
prompt "Install directory" "/opt/devlabmaster" INSTALL_DIR

DETECTED_IP="$(curl -sf --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}' || echo "127.0.0.1")"
DEFAULT_PORT="8085"
prompt "HTTP port for the web container" "${DEFAULT_PORT}" APP_PORT
[[ "${APP_PORT}" =~ ^[0-9]+$ ]] && (( APP_PORT >= 1 && APP_PORT <= 65535 )) || die "Invalid port: ${APP_PORT}"

DEFAULT_URL="http://${DETECTED_IP}:${APP_PORT}"
echo ""
echo -e "  ${DIM}Enter the public URL users will open in their browser.${RESET}"
echo -e "  ${DIM}Examples: https://labs.yourdomain.com  or  ${DEFAULT_URL}${RESET}"
prompt "Public URL (BETTER_AUTH_URL)" "${DEFAULT_URL}" BETTER_AUTH_URL
BETTER_AUTH_URL="${BETTER_AUTH_URL%/}"
[[ "${BETTER_AUTH_URL}" =~ ^https?://[^[:space:]]+$ ]] || die "Public URL must start with http:// or https://"

SETUP_CADDY="false"
CADDY_DOMAIN=""
if [[ "${BETTER_AUTH_URL}" == https://* ]]; then
  SECURE_COOKIES="true"
  CADDY_DOMAIN="${BETTER_AUTH_URL#https://}"
  CADDY_DOMAIN="${CADDY_DOMAIN%%/*}"
  CADDY_DOMAIN="${CADDY_DOMAIN%%:*}"
  echo ""
  if prompt_yes_no "Install Caddy for automatic HTTPS (Let's Encrypt) on ${CADDY_DOMAIN}?" "y"; then
    SETUP_CADDY="true"
  fi
else
  SECURE_COOKIES="false"
fi

DEFAULT_TRUSTED=""
if [[ "${BETTER_AUTH_URL}" != "http://${DETECTED_IP}:${APP_PORT}" && -n "${DETECTED_IP}" ]]; then
  DEFAULT_TRUSTED="http://${DETECTED_IP}:${APP_PORT}"
fi
prompt "Additional trusted origins (comma-separated, optional)" "${DEFAULT_TRUSTED}" TRUSTED_ORIGINS

echo ""
echo -e "  ${DIM}Comma-separated email addresses allowed to access /admin.${RESET}"
prompt "Admin email(s)" "" ADMIN_EMAILS
[[ -z "${ADMIN_EMAILS}" ]] && warn "No admin email set — you can add ADMIN_EMAILS to ${INSTALL_DIR}/.env later."

echo ""
if prompt_yes_no "Enforce Linux Starter / DevOps Pro plan gating?" "y"; then
  ENFORCE_PLANS="true"
else
  ENFORCE_PLANS="false"
fi

echo ""
echo -e "  ${DIM}Optional: raises GitHub YAML lab-sync rate limit from 60 to 5,000 req/hr.${RESET}"
prompt_secret "GitHub token (leave blank to skip)" GITHUB_TOKEN

GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""
echo ""
if prompt_yes_no "Configure Google Sign-In (OAuth)?" "n"; then
  prompt "Google Client ID" "" GOOGLE_CLIENT_ID
  prompt_secret "Google Client Secret" GOOGLE_CLIENT_SECRET
fi

BLOCK_METADATA="false"
echo ""
if prompt_yes_no "Block cloud metadata IP (169.254.169.254) from student sandboxes via iptables?" "y"; then
  BLOCK_METADATA="true"
fi

BACKUP_S3_URI=""
BACKUP_S3_ENDPOINT=""
AWS_DEFAULT_REGION=""
AWS_ACCESS_KEY_ID=""
AWS_SECRET_ACCESS_KEY=""
echo ""
if prompt_yes_no "Configure optional off-server backups (S3 / Cloudflare R2 / Backblaze B2)?" "n"; then
  echo -e "  ${DIM}Example URI: s3://my-backup-bucket/devlabmaster${RESET}"
  prompt "S3-compatible backup URI (BACKUP_S3_URI)" "" BACKUP_S3_URI
  prompt "Custom S3 endpoint URL (blank for AWS S3; required for R2/B2)" "" BACKUP_S3_ENDPOINT
  prompt "Region (AWS_DEFAULT_REGION)" "auto" AWS_DEFAULT_REGION
  prompt "Access Key ID" "" AWS_ACCESS_KEY_ID
  prompt_secret "Secret Access Key" AWS_SECRET_ACCESS_KEY
fi

ALERT_WEBHOOK_URL=""
echo ""
echo -e "  ${DIM}Optional: Slack, Discord, or HTTP webhook URL for backup failure & disk alerts.${RESET}"
prompt "Alert webhook URL (leave blank to skip)" "" ALERT_WEBHOOK_URL

# ── Review Summary ────────────────────────────────────────────────────────────
header "Review configuration"
echo ""
echo -e "  Mode:             ${BOLD}Docker Compose${RESET}"
echo -e "  Install dir:      ${INSTALL_DIR}"
[[ -n "${REPO_URL}" ]] && echo -e "  Repository:       ${REPO_URL} (${REPO_BRANCH})"
echo -e "  Public URL:       ${BOLD}${BETTER_AUTH_URL}${RESET}"
echo -e "  Container port:   ${APP_PORT}"
echo -e "  Auto HTTPS:       ${SETUP_CADDY}${CADDY_DOMAIN:+ (${CADDY_DOMAIN})}"
echo -e "  Secure cookies:   ${SECURE_COOKIES}"
echo -e "  Trusted origins:  ${TRUSTED_ORIGINS:-<none>}"
echo -e "  Admin emails:     ${ADMIN_EMAILS:-<none>}"
echo -e "  Enforce plans:    ${ENFORCE_PLANS}"
echo -e "  GitHub token:     ${GITHUB_TOKEN:+<set>}${GITHUB_TOKEN:-<not set>}"
echo -e "  Google OAuth:     ${GOOGLE_CLIENT_ID:+<configured>}${GOOGLE_CLIENT_ID:-<not configured>}"
echo -e "  Block metadata:   ${BLOCK_METADATA}"
echo -e "  Off-site backup:  ${BACKUP_S3_URI:-<local only>}"
echo ""
prompt_yes_no "Proceed with installation?" "y" || die "Installation cancelled by user."

# ── Step 1: System Packages & Docker ──────────────────────────────────────────
header "Step 1/7 — System packages & Docker"

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg lsb-release git rsync cron

if command -v docker &>/dev/null && docker compose version &>/dev/null && docker info &>/dev/null; then
  success "Docker & Compose already installed ($(docker --version))"
else
  info "Installing Docker Engine and Compose plugin..."
  install -m 0755 -d /etc/apt/keyrings
  DISTRO_ID="${ID:-ubuntu}"
  [[ "${DISTRO_ID}" == "debian" ]] || DISTRO_ID="ubuntu"
  curl -fsSL "https://download.docker.com/linux/${DISTRO_ID}/gpg" \
    | gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
https://download.docker.com/linux/${DISTRO_ID} $(. /etc/os-release && echo "${VERSION_CODENAME}") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io \
                          docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
  success "Docker installed ($(docker --version))"
fi

systemctl enable --now cron

# Check privileged container support required for the 11 Docker-in-Docker labs.
info "Checking privileged container support (for Docker labs)..."
if docker run --rm --privileged alpine:latest sh -c 'mkdir -p /tmp/s && mount -t sysfs sysfs /tmp/s && umount /tmp/s' &>/dev/null; then
  success "Privileged containers supported — all Docker-in-Docker labs will work"
else
  warn "Privileged containers are restricted on this host — Docker-in-Docker labs will not start here."
fi

# Create a dedicated bridge network for student sandboxes so host firewall rules
# can target lab traffic independently of application services.
SANDBOX_NETWORK="devlabmaster-sandbox"
SANDBOX_BRIDGE="dlm-sandbox0"
if docker network inspect "${SANDBOX_NETWORK}" &>/dev/null; then
  success "Sandbox Docker network already exists (${SANDBOX_NETWORK})"
else
  docker network create --driver bridge \
    --opt "com.docker.network.bridge.name=${SANDBOX_BRIDGE}" \
    "${SANDBOX_NETWORK}" >/dev/null
  success "Created isolated sandbox Docker network (${SANDBOX_NETWORK})"
fi

if [[ "${BLOCK_METADATA}" == "true" ]]; then
  if command -v iptables &>/dev/null; then
    FW_SCRIPT="/usr/local/sbin/devlabmaster-sandbox-fw.sh"
    cat > "${FW_SCRIPT}" <<EOF
#!/usr/bin/env bash
set -euo pipefail
iptables -N DOCKER-USER 2>/dev/null || true
if ! iptables -C DOCKER-USER -i ${SANDBOX_BRIDGE} -d 169.254.169.254/32 -j DROP 2>/dev/null; then
  iptables -I DOCKER-USER 1 -i ${SANDBOX_BRIDGE} -d 169.254.169.254/32 -j DROP
fi
EOF
    chmod 755 "${FW_SCRIPT}"
    "${FW_SCRIPT}"
    if command -v systemctl &>/dev/null && [[ -d /etc/systemd/system ]]; then
      cat > /etc/systemd/system/devlabmaster-sandbox-fw.service <<EOF
[Unit]
Description=DevLabMaster sandbox cloud-metadata firewall rule
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
ExecStart=${FW_SCRIPT}
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF
      systemctl daemon-reload
      systemctl enable --now devlabmaster-sandbox-fw.service >/dev/null 2>&1 || true
      success "Blocked cloud metadata IP (169.254.169.254) from ${SANDBOX_BRIDGE} (reboot-persistent via systemd)"
    else
      success "Blocked cloud metadata IP (169.254.169.254) from ${SANDBOX_BRIDGE}"
    fi
  else
    warn "iptables not available — skipped cloud metadata IP block rule"
  fi
fi

# ── Step 2: Project Files ─────────────────────────────────────────────────────
header "Step 2/7 — Project files"

mkdir -p "${INSTALL_DIR}"
if [[ -n "${LOCAL_REPO}" ]]; then
  if [[ "$(cd "${LOCAL_REPO}" && pwd)" != "$(cd "${INSTALL_DIR}" && pwd)" ]]; then
    rsync -a --delete \
      --exclude='.git' \
      --exclude='node_modules' \
      --exclude='dist/' \
      --exclude='*.map' \
      --exclude='.env' \
      --exclude='.agents' \
      --exclude='.local' \
      --exclude='.cache' \
      "${LOCAL_REPO}/" "${INSTALL_DIR}/"
    success "Project synced to ${INSTALL_DIR}"
  else
    success "Using project in place at ${INSTALL_DIR}"
  fi
else
  if [[ -d "${INSTALL_DIR}/.git" ]]; then
    info "Updating existing repository in ${INSTALL_DIR}..."
    git -C "${INSTALL_DIR}" fetch origin "${REPO_BRANCH}"
    git -C "${INSTALL_DIR}" checkout "${REPO_BRANCH}"
    git -C "${INSTALL_DIR}" pull --ff-only origin "${REPO_BRANCH}"
  else
    git clone --branch "${REPO_BRANCH}" "${REPO_URL}" "${INSTALL_DIR}"
  fi
  success "Repository ready at ${INSTALL_DIR}"
fi

# ── Step 3: Environment & Secrets ─────────────────────────────────────────────
header "Step 3/7 — Environment & secrets"

ENV_FILE="${INSTALL_DIR}/.env"
KEEP_SECRETS="false"
EXISTING_SESSION_SECRET=""
EXISTING_POSTGRES_PASSWORD=""

if [[ -f "${ENV_FILE}" ]]; then
  warn "Existing ${ENV_FILE} found."
  if prompt_yes_no "Keep existing SESSION_SECRET and POSTGRES_PASSWORD (recommended so existing data stays intact)?" "y"; then
    KEEP_SECRETS="true"
    EXISTING_SESSION_SECRET="$(grep -E '^SESSION_SECRET=' "${ENV_FILE}" | head -1 | cut -d= -f2- || true)"
    EXISTING_POSTGRES_PASSWORD="$(grep -E '^POSTGRES_PASSWORD=' "${ENV_FILE}" | head -1 | cut -d= -f2- || true)"
  fi
fi

if [[ "${KEEP_SECRETS}" == "true" && -n "${EXISTING_SESSION_SECRET}" && -n "${EXISTING_POSTGRES_PASSWORD}" ]]; then
  SESSION_SECRET="${EXISTING_SESSION_SECRET}"
  POSTGRES_PASSWORD="${EXISTING_POSTGRES_PASSWORD}"
else
  SESSION_SECRET="$(generate_secret 48)"
  POSTGRES_PASSWORD="$(generate_secret 32)"
fi

DATABASE_URL="postgresql://linuxlabs:${POSTGRES_PASSWORD}@postgres:5432/linuxlabs"

cat > "${ENV_FILE}" <<EOF
# Generated by DevLabMaster setup-server.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ)
APP_PORT=${APP_PORT}
SESSION_SECRET=${SESSION_SECRET}
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
DATABASE_URL=${DATABASE_URL}
BETTER_AUTH_URL=${BETTER_AUTH_URL}
VITE_SITE_URL=${BETTER_AUTH_URL}
TRUSTED_ORIGINS=${TRUSTED_ORIGINS}
SECURE_COOKIES=${SECURE_COOKIES}
ADMIN_EMAILS=${ADMIN_EMAILS}
ENFORCE_PLANS=${ENFORCE_PLANS}
GITHUB_TOKEN=${GITHUB_TOKEN}
GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID}
GOOGLE_CLIENT_SECRET=${GOOGLE_CLIENT_SECRET}
SANDBOX_NETWORK=${SANDBOX_NETWORK}
BACKUP_S3_URI=${BACKUP_S3_URI}
BACKUP_S3_ENDPOINT=${BACKUP_S3_ENDPOINT}
AWS_DEFAULT_REGION=${AWS_DEFAULT_REGION}
AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY_ID}
AWS_SECRET_ACCESS_KEY=${AWS_SECRET_ACCESS_KEY}
ALERT_WEBHOOK_URL=${ALERT_WEBHOOK_URL}
EOF
chmod 600 "${ENV_FILE}"
success "Configuration written to ${ENV_FILE} (permissions 600)"

# ── Step 4: Optional Automatic HTTPS (Caddy) ──────────────────────────────────
header "Step 4/7 — Reverse proxy / HTTPS"

if [[ "${SETUP_CADDY}" == "true" ]]; then
  if ! command -v caddy &>/dev/null; then
    info "Installing Caddy..."
    apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq
    apt-get install -y -qq caddy
  fi

  cat > /etc/caddy/Caddyfile <<EOF
${CADDY_DOMAIN} {
    reverse_proxy 127.0.0.1:${APP_PORT}
}
EOF
  systemctl enable --now caddy
  systemctl reload caddy || systemctl restart caddy
  success "Caddy configured for https://${CADDY_DOMAIN} → 127.0.0.1:${APP_PORT}"
  info "Make sure DNS A/AAAA record for ${CADDY_DOMAIN} points to this server and ports 80/443 are open."
else
  info "Skipping Caddy (app will listen on port ${APP_PORT})"
fi

# ── Step 5: Build & Start Services ────────────────────────────────────────────
header "Step 5/7 — Build & start services"

cd "${INSTALL_DIR}"

# Attach the api service to the isolated sandbox network as well so embedded
# service UIs (e.g. Jenkins) remain reachable from the API proxy across restarts.
cat > "${INSTALL_DIR}/docker-compose.override.yml" <<EOF
services:
  api:
    networks:
      - default
      - ${SANDBOX_NETWORK}

networks:
  ${SANDBOX_NETWORK}:
    external: true
EOF

info "Building and starting PostgreSQL, migration runner, API, and web (first build takes ~3–5 minutes)..."
docker compose --env-file "${ENV_FILE}" up -d --build
success "Services started"

# ── Step 6: Pre-pull Lab Sandbox Images ───────────────────────────────────────
header "Step 6/7 — Pre-pull lab images"

LAB_IMAGES=(
  "ubuntu:24.04"
  "alpine:latest"
  "alpine/git:latest"
  "alpine/k8s:1.30.2"
  "hashicorp/terraform:1.9"
  "rastasheep/ubuntu-sshd:18.04"
  "localstack/localstack:4.14.0"
  "docker:dind"
  "cytopia/ansible:latest"
  "jenkins/jenkins:lts-jdk17"
)

info "Pre-pulling ${#LAB_IMAGES[@]} lab images (failures are non-fatal; labs pull on demand)..."
for img in "${LAB_IMAGES[@]}"; do
  if docker pull "${img}" >/dev/null; then
    success "Pulled ${img}"
  else
    warn "Could not pre-pull ${img} — it will be pulled when a student starts that lab"
  fi
done

# ── Step 7: Verified Backups & Health Check ───────────────────────────────────
header "Step 7/7 — Backups & health verification"

info "Waiting for API health check on http://127.0.0.1:${APP_PORT}/api/health ..."
HEALTH_OK="false"
for _i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" 2>/dev/null | grep -q '"ok":true'; then
    HEALTH_OK="true"
    break
  fi
  sleep 2
done

if [[ "${HEALTH_OK}" == "true" ]]; then
  success "API health check passed (database, schema, and Docker are healthy)"
else
  warn "Health check did not pass within 60s. Check logs with: docker compose -f ${INSTALL_DIR}/docker-compose.yml logs -f api"
fi

# Run an initial verified backup inside the api container and schedule daily 02:00 backups.
BACKUP_CMD="cd ${INSTALL_DIR} && docker compose --env-file ${ENV_FILE} exec -T api bash /app/scripts/backup/create-backup.sh"
if bash -c "${BACKUP_CMD}" >/dev/null 2>&1; then
  success "Initial verified PostgreSQL backup created"
else
  warn "Initial backup did not complete yet — you can run it later with: ${BACKUP_CMD}"
fi

CRON_TAG="# devlabmaster-daily-backup"
CRON_LINE="0 2 * * * ${BACKUP_CMD} >> /var/log/devlabmaster-backup.log 2>&1 ${CRON_TAG}"
CLEANUP_TAG="# devlabmaster-weekly-docker-cleanup"
CLEANUP_SCRIPT="${INSTALL_DIR}/scripts/ops/docker-cleanup.sh"
chmod +x "${CLEANUP_SCRIPT}" 2>/dev/null || true
CLEANUP_LINE="0 3 * * 0 set -a && . ${ENV_FILE} && set +a && ${CLEANUP_SCRIPT} >> /var/log/devlabmaster-docker-cleanup.log 2>&1 ${CLEANUP_TAG}"
(
  crontab -l 2>/dev/null | grep -v "${CRON_TAG}" | grep -v "${CLEANUP_TAG}" || true
  echo "${CRON_LINE}"
  echo "${CLEANUP_LINE}"
) | crontab -
success "Daily PostgreSQL backup scheduled at 02:00 and weekly Docker cleanup scheduled Sundays at 03:00"

if command -v ufw &>/dev/null && ufw status | grep -q "Status: active"; then
  if [[ "${SETUP_CADDY}" == "true" ]]; then
    warn "UFW firewall is active — ensure ports 80 and 443 are allowed:  sudo ufw allow 80,443/tcp"
  else
    warn "UFW firewall is active — ensure port ${APP_PORT} is allowed:  sudo ufw allow ${APP_PORT}/tcp"
  fi
fi

# ── Done ──────────────────────────────────────────────────────────────────────
echo ""
echo -e "${BOLD}${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"
echo -e "${BOLD}${GREEN}  DevLabMaster is installed and running!${RESET}"
echo -e "${BOLD}${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"
echo ""
echo -e "  ${BOLD}App URL:${RESET}       ${BETTER_AUTH_URL}"
[[ -n "${ADMIN_EMAILS}" ]] && echo -e "  ${BOLD}Admin panel:${RESET}   ${BETTER_AUTH_URL}/admin"
echo -e "  ${BOLD}Install dir:${RESET}   ${INSTALL_DIR}"
echo -e "  ${BOLD}Config file:${RESET}   ${ENV_FILE}"
echo ""
echo -e "  ${CYAN}Useful commands:${RESET}"
echo -e "    cd ${INSTALL_DIR} && docker compose ps               — service status"
echo -e "    cd ${INSTALL_DIR} && docker compose logs -f api      — live API logs"
echo -e "    cd ${INSTALL_DIR} && docker compose restart          — restart services"
echo -e "    cd ${INSTALL_DIR} && git pull && docker compose up -d --build  — update app"
echo ""
