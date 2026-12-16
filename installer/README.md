# Linux Labs — Installer Guide

## Linux Server (Interactive One-Command Setup — Recommended)

Copy `installer/setup-server.sh` onto a fresh Ubuntu/Debian server (or run it from inside a cloned repository):

```bash
sudo bash installer/setup-server.sh
```

The script asks interactively for everything needed during the run:
- Deployment mode (**Docker Compose** for a single server, or **k3s Kubernetes**)
- Repository URL and branch (when run standalone on a fresh server)
- Public URL / domain, HTTP port, and optional automatic HTTPS via Caddy
- Admin email(s), plan enforcement, optional GitHub token, and optional Google OAuth

It then installs Docker, checks privileged Docker-in-Docker support, generates secrets, builds and starts PostgreSQL + migrations + API + web, pre-pulls all 10 lab images, schedules verified daily 02:00 database backups, and verifies `/api/health`.

## Ubuntu (k3s direct installer)

Run this from the project root on the target machine:

```bash
sudo bash installer/install.sh
```

That's it. The script installs Docker and k3s, builds and deploys the images,
pre-pulls the lab containers, creates an initial verified database backup, and
installs a daily 02:00 PostgreSQL backup schedule retaining exactly one verified
backup. Open `http://localhost:8085` when it finishes.

After completing every lab in a track, open `/certificate/<track>` to view the
certificate. Use **Share** to open the device share dialog or copy a public
verification link. Anyone with that link can verify the certificate at
`/verify/<certificate-id>` without signing in.

| Command | What it does |
|---|---|
| `kubectl get pods -n devlabmaster` | Check workload status |
| `kubectl logs -n devlabmaster deploy/api` | API logs |
| `kubectl rollout status deployment/api -n devlabmaster` | Watch an API rollout |
| `kubectl rollout undo deployment/api -n devlabmaster` | Roll back the API |

---

# Building the Windows Installer

## What it does

The installer packages Linux Labs as a self-contained Windows application:

- Installs Docker Desktop (via winget) if not already present
- Builds the API, migration, and nginx frontend images; PostgreSQL runs from the
  `postgres:16-alpine` image
- Pre-pulls every lab container image, including Jenkins LTS for the GUI labs, so labs start instantly
- Registers a Windows service (`LinuxLabs`) that starts on boot
- Creates a desktop shortcut that opens `http://localhost:8085` in the browser
- Provides shareable completion certificates with public verification links

After installation the user never touches a terminal — the service manages everything.

The generated configuration defaults to `http://localhost:8085`. If other
machines will access the server, edit
`C:\Program Files\LinuxLabs\.env` before starting the service:

```dotenv
BETTER_AUTH_URL=http://SERVER-IP:8085
TRUSTED_ORIGINS=http://SERVER-IP:8085
SECURE_COOKIES=false
```

Replace `SERVER-IP` with the server's LAN address, then restart the
`LinuxLabs` service. Use an HTTPS URL and set `SECURE_COOKIES=true` when the
application is behind TLS.

## Prerequisites (for building the installer, not for end users)

| Tool | Where to get it |
|---|---|
| [Inno Setup 6](https://jrsoftware.org/isinfo.php) | Free, ~5 MB |
| [WinSW v3](https://github.com/winsw/winsw/releases) | Download `WinSW-x64.exe`, rename to `WinSW.exe`, place in this folder |

## Build steps

1. Install Inno Setup 6
2. Download `WinSW-x64.exe` from https://github.com/winsw/winsw/releases/latest  
   and save it as `installer\WinSW.exe`
3. Open `installer\setup.iss` in the Inno Setup IDE
4. Press **Ctrl+F9** (Build → Compile)
5. The installer is written to `installer\Output\LinuxLabs-Setup.exe`

## What the installer bundles

- The entire project source tree (needed by Docker to build images)
- `WinSW.exe` (Windows service wrapper)
- `docker-compose.yml` and `Dockerfile` (at the project root)
- `installer\nginx.conf` (copied into the web Docker image at build time)

## End-user requirements

- Windows 10 (build 17763) or Windows 11
- Virtualization enabled in BIOS (required by Docker Desktop)
- Internet connection during installation (for Docker Desktop + image pulls)
- ~10 GB free disk space (Docker images + build cache)

## Service management (for end users)

| Action | How |
|---|---|
| Start | Services → Linux Labs → Start, or `net start LinuxLabs` |
| Stop | Services → Linux Labs → Stop, or `net stop LinuxLabs` |
| Logs | `C:\Program Files\LinuxLabs\LinuxLabs.out.log` |
| Uninstall | Add/Remove Programs → Linux Labs |

## Architecture

```
Browser → nginx:80
            ├── /api/*  →  api:8080  (Node.js + Express)
            └── /*      →  static files (React build)

api:8080  →  postgres:5432  (schema auto-migrated on each start)
api:8080  →  /var/run/docker.sock  (spawns lab containers on the host)
```

The Windows service runs `docker compose --project-directory <install-dir> --env-file <install-dir>/.env up --no-build`.
Images are built once during installation and reused on every subsequent start.
