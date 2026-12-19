<div align="center">

# 🖥️ Linux Lab Master

**A self-hosted, hands-on DevOps lab platform — spin up real sandboxes and learn by doing.**

[![Tracks](https://img.shields.io/badge/Tracks-Linux%20·%20Terraform%20·%20Jenkins%20·%20Docker%20·%20Git%20·%20Kubernetes%20·%20Ansible-22d3ee?style=flat-square)](#-lab-tracks)
[![Labs](https://img.shields.io/badge/Labs-96-10b981?style=flat-square)](#-lab-tracks)
[![Platform](https://img.shields.io/badge/Platform-Ubuntu%20·%20Windows-6366f1?style=flat-square)](#-installation)

</div>

---

## What Is This?

Linux Lab Master is a self-hosted web application that provides **browser-based terminal sandboxes** for practising real DevOps skills. Every lab drops you into a live Docker container with a pre-configured environment — no cloud account, no local tool installs, no setup friction.

- **Write real commands** in a real shell — not multiple choice questions
- **Automatic verification** checks your work and tells you exactly what passed or failed
- **Progressive curriculum** — Foundation → Intermediate → Advanced within each track
- **Shareable certificates** — complete a track to earn a certificate with a public verification link
- **Self-hosted** — runs entirely on your own machine or server, air-gapped friendly

---

## 🗂 Lab Tracks

| Track | Levels | Labs | What you'll learn |
|-------|--------|------|-------------------|
| **Linux** | L1 · L2 · L3 | 29 | Filesystem, processes, networking, permissions, scripting, system administration |
| **Terraform** | L1 · L2 · L3 | 30 | Infrastructure as Code — variables, modules, state, workspaces, lifecycle rules |
| **Jenkins** | L1 | 7 | CI/CD fundamentals — server setup, GUI jobs, environment variables, workspaces, and artifacts |
| **Docker** | L1 | 11 | Real images, containers, builds, logs, and volumes using Docker-in-Docker; requires a privileged-capable host |
| **Git** | L1 | 10 | Init, commits, branching, remotes, stash & reset |
| **Kubernetes** | L1 | 4 | Pods, Deployments, scaling, Services, and troubleshooting — supports a live cluster kubeconfig on self-hosted servers or simulated mode when no cluster is attached |
| **Ansible** | L1 | 5 | Inventories, ad-hoc commands, idempotent playbooks, Jinja2 templates, handlers, and conditionals |

> The catalog currently contains 96 labs: 85 YAML definitions fetched from this
> repository plus 11 built-in Linux labs. Click **Fetch Labs** inside the app at
> any time to pull the latest YAML content without restarting.

---

## 🚀 Installation

### Prerequisites (both platforms)

- **Docker** — the app and every lab sandbox run inside Docker containers
- **4 GB RAM** minimum (8 GB recommended)
- **10 GB free disk space** (Docker images + build cache)
- Internet connection during installation (images are pulled once; after that the app is fully offline)

---

### 🐧 Linux — Ubuntu / Debian VPS (One-Command Setup — Recommended)

Supported: **Ubuntu 20.04 / 22.04 / 24.04 LTS** and **Debian 12+**

Run directly on a fresh server in one command:

```bash
curl -fsSL https://raw.githubusercontent.com/Shivam-yd/Linux-Lab-Master/main/installer/setup-server.sh | sudo bash
```

Or from a cloned repository:

```bash
git clone https://github.com/Shivam-yd/Linux-Lab-Master.git
cd Linux-Lab-Master
sudo bash installer/setup-server.sh
```

The interactive setup script handles everything end-to-end:
1. Checks root access, OS, RAM, and disk space, and verifies privileged Docker-in-Docker support
2. Lets you choose **Docker Compose** (recommended for a single VPS) or **k3s Kubernetes** (`installer/install.sh`)
3. Prompts for your public URL, optional automatic HTTPS via **Caddy** (Let's Encrypt), admin email(s), plan gating, optional GitHub token, and optional off-server **S3 / Cloudflare R2 / Backblaze B2** backups
4. Creates an isolated `devlabmaster-sandbox` Docker network (with optional `DOCKER-USER` iptables block for cloud metadata `169.254.169.254`) and wires `docker-compose.override.yml` so the API can proxy Jenkins UIs reliably
5. Generates strong secrets in `.env`, builds and starts PostgreSQL, migrations, API, and web, and pre-pulls all 10 lab images
6. Verifies `/api/health`, creates an initial verified PostgreSQL backup, schedules daily `02:00` backups, and schedules weekly Sunday `03:00` safe Docker disk cleanup

To update later:

```bash
cd /opt/devlabmaster && git pull && docker compose up -d --build
```

#### Alternative: Direct k3s Kubernetes Installer

If you want to launch the single-node k3s + local registry installer directly without the interactive menu:

```bash
git clone https://github.com/Shivam-yd/Linux-Lab-Master.git
cd Linux-Lab-Master
sudo bash installer/install.sh
```

The installer will:
1. Install Docker Engine and k3s (single-node Kubernetes)
2. Start a local image registry on `localhost:5000`
3. Copy the project to `/opt/linuxlabs`
4. Ask interactively for your URL, admin email, and optional GitHub token
5. Build Docker images and push them to the local registry (~3–5 minutes on first run)
6. Pre-pull all lab sandbox images so labs start instantly
7. Create the initial verified database backup, install the daily backup schedule, and deploy everything to k3s

**3. Open the app**

```
http://localhost:8085 or http://ServerIP:8085
```

**4. All future deploys are automatic** — push to `main` → GitHub Actions builds new images, runs the migration Job, and updates the workloads. No manual steps needed.

#### How deploys work

Pushing to `main` triggers GitHub Actions, which:

1. Builds new Docker images for the API, web frontend, and migration runner
2. Pushes them to the local registry (`localhost:5000`) on your VPS
3. Applies the migration Job (`k8s/migrate.yaml`) — schema changes run before the new pods come up
4. Applies the API and web Deployment manifests with the new image tag

Kubernetes updates the workloads after the migration succeeds:
- A new pod starts and passes its readiness probe
- The web Deployment uses a rolling update.
- The API Deployment uses `Recreate` because it uses host networking and must not have two pods competing for port 8080.

The installer (`install.sh`) only ever runs once — it is not re-invoked on code pushes.

#### Pod structure

| Component | Kind | Min pods | Max pods | Notes |
|-----------|------|----------|----------|-------|
| `api` | Deployment + HPA | **1** | **5** | Scales on CPU ≥ 70 % or memory ≥ 80 %. Uses host networking and mounts the host Docker socket. |
| `web` | Deployment + HPA | **1** | **3** | nginx static build. Scales on CPU ≥ 70 %. |
| `postgres` | StatefulSet | **1** | **1** | Never scaled — 10 Gi persistent volume. |
| `migrate` | Job | — | — | Runs once per deploy; retries up to 3× on failure. |

Steady-state pod count: **3** (one each). Under load the HPA adds pods up to the max, then scales back down after a 5-minute stabilisation window (one pod at a time) to avoid flapping.

#### Resource requests and limits

| Container | CPU request | CPU limit | Memory request | Memory limit |
|-----------|-------------|-----------|----------------|--------------|
| `api` | 250 m | 1 000 m (1 core) | 256 Mi | 1 Gi |
| `web` | 100 m | 500 m | 64 Mi | 256 Mi |

HPA uses the *request* values as the 100 % baseline when computing utilisation percentages. k3s ships with `metrics-server` enabled by default, so no extra setup is needed.

#### Rolling update strategy (api and web)

```
maxUnavailable: 0   ← old pod stays up until new one is ready
maxSurge:       1   ← one extra pod is created during the transition
```

Readiness probes gate the cutover:
- **api** — `GET /api/stats` on port 8080 (checks every 5 s, up to 60 s)
- **web** — `GET /` on port 80 (checks every 5 s)

#### Managing the deployment

```bash
kubectl get pods -n devlabmaster                         # check pod status
kubectl logs -n devlabmaster deploy/api                  # api logs
kubectl logs -n devlabmaster deploy/web                  # web logs
kubectl rollout status deployment/api -n devlabmaster    # watch a rollout
kubectl rollout undo deployment/api -n devlabmaster      # rollback api
kubectl rollout undo deployment/web -n devlabmaster      # rollback web
```

#### Files and config

| Path | Purpose |
|------|---------|
| `/opt/linuxlabs` | Application files |
| `/opt/linuxlabs/.env` | Secrets (auto-generated, do not edit manually) |
| `k8s/` | Kubernetes manifests |

#### Certificates and sharing

When all labs in a track are complete, open `/certificate/<track>` to view the
certificate. The **Share** button opens the device share dialog when supported;
otherwise it copies a public verification link to the clipboard. Anyone with
the link can verify the certificate at `/verify/<certificate-id>` without
signing in.

---

### 🪟 Windows — Windows 10 / Windows Server 2019+

> **Note:** The Windows installer is built with [Inno Setup](https://jrsoftware.org/isinfo.php). A pre-compiled `.exe` is provided in [Releases](../../releases).

#### End-user installation (pre-compiled installer)

**Prerequisites:**
- Windows 10 (build 17763+) or Windows Server 2019+
- [Docker Desktop for Windows](https://www.docker.com/products/docker-desktop/) installed and running
- Virtualisation enabled in BIOS/UEFI (required by Docker Desktop)

**Steps:**

1. Install **Docker Desktop** and ensure it is running (whale icon in system tray)
2. Download `LinuxLabs-Setup.exe` from [Releases](../../releases)
3. Right-click → **Run as administrator**
4. Follow the wizard — the installer will:
   - Copy all project files to `C:\Program Files\LinuxLabs\`
   - Generate secrets and write `C:\Program Files\LinuxLabs\.env`
   - Build Docker images (~3–5 minutes)
   - Pre-pull all lab sandbox images
   - Register a **Windows service** (`LinuxLabs`) set to start automatically
   - Create a desktop shortcut that opens the app in your browser
5. When the wizard finishes, open **http://localhost:8085** in your browser

The Windows installer defaults to local-only access. For LAN access, update
`C:\Program Files\LinuxLabs\.env` with the server URL in `BETTER_AUTH_URL` and
`TRUSTED_ORIGINS`, then restart the `LinuxLabs` service. See
[`installer/README.md`](installer/README.md) for the exact settings.

#### Managing the Windows service

```powershell
# From an elevated PowerShell or Command Prompt:
net start  LinuxLabs        # start
net stop   LinuxLabs        # stop
sc query   LinuxLabs        # check status

# Or via Services panel:
# Win+R → services.msc → find "Linux Labs" → Start / Stop / Restart
```

#### Logs (Windows)

```
C:\Program Files\LinuxLabs\LinuxLabs.out.log
C:\Program Files\LinuxLabs\LinuxLabs.err.log
```

#### Building the installer from source

| Tool | Where to get it |
|------|----------------|
| [Inno Setup 6](https://jrsoftware.org/isinfo.php) | Free, ~5 MB |
| [WinSW v3](https://github.com/winsw/winsw/releases) | Download `WinSW-x64.exe`, rename to `WinSW.exe`, place in `installer\` |

```
1. Install Inno Setup 6
2. Place WinSW.exe in the installer\ folder
3. Open installer\setup.iss in the Inno Setup IDE
4. Press Ctrl+F9 to compile
5. Installer is written to installer\Output\LinuxLabs-Setup.exe
```

---

### ☁️ Replit

The imported project is configured as a pnpm workspace with managed API and web
workflows. The managed PostgreSQL database supplies `DATABASE_URL`; add
`SESSION_SECRET` as a Replit Secret before starting.

```bash
bash scripts/setup-replit.sh
```

The setup script installs the frozen lockfile dependencies, checks PostgreSQL,
and pushes the Drizzle schema. It is safe to run again. The web preview runs at
the root path and proxies `/api` to the API workflow. `BETTER_AUTH_URL` must
match the current Replit development domain; update the shared variable if the
domain changes.

Live terminal sandboxes work when the Replit runtime exposes the Docker daemon.
If Docker is unavailable, lab browsing, authentication, and progress tracking
remain available but sandbox deployment is unavailable. The API warms the lab
images at startup and reports a normal lab-start error for any image that could
not be pulled.

Docker daemon access alone is not enough for Docker-in-Docker: this workspace's
host currently rejects privileged containers with a `sysfs` permission error.
The 11 Docker labs require running the sandbox service on a host that permits
privileged containers. They are not silently replaced by simulations.

Linux Starter includes Linux labs. DevOps Pro includes all seven tracks through
the existing 14-day trial flow. An existing Starter user can upgrade from their
profile or any locked track; no payment is collected during early access.

To check the catalog's metadata, task-to-grader mappings, and shell syntax:

```bash
pnpm --filter @workspace/api-server run audit:labs
```

For disposable real-container startup, terminal-user, and unsolved-grader checks:

```bash
pnpm --filter @workspace/api-server run smoke:labs
# Optional: pass specific lab IDs after the script name.
pnpm --filter @workspace/api-server run smoke:labs linux-disk-usage git-init-commit
```

The smoke check skips privileged Docker, service images, and simulated
Kubernetes exercises. On a privileged-capable VPS, verify all 11 Docker-in-Docker
labs with:

```bash
pnpm --filter @workspace/api-server run verify:docker-labs
```

It does not prove every student solution or GUI task
works. Some setup scripts require network access; an offline deployment needs
prebuilt images containing those dependencies.

Certificates and their public verification links work the same way on Replit.
If direct clipboard access is blocked in an embedded preview, the Share button
uses a compatibility fallback.

---

## 🔄 Fetching New Labs

Labs are stored as YAML files in this repository under `labs/`. When new labs are pushed, open the app and click **Fetch Labs** in the top-right corner — it pulls the latest YAML files and syncs them into the database instantly, no restart required.

The app also polls for new labs automatically every hour.

---

## 🗄 Architecture

These simple diagrams show the platform from a student's point of view.
GitHub renders Mermaid diagrams automatically.

### 1. The student journey

```mermaid
flowchart LR
    A["1. Choose a lab"] --> B["2. Start sandbox"]
    B --> C["3. Learn by doing<br/>Terminal or UI"]
    C --> D["4. Check my work"]
    D --> E{"Everything passed?"}
    E -->|Not yet| C
    E -->|Yes| F["5. Progress saved"]
    F --> G["Certificate when<br/>the track is complete"]

    classDef action fill:#172554,stroke:#60a5fa,color:#fff
    classDef check fill:#713f12,stroke:#fbbf24,color:#fff
    classDef success fill:#064e3b,stroke:#34d399,color:#fff
    class A,B,C,D action
    class E check
    class F,G success
```

### 2. What happens behind the screen

```mermaid
flowchart TB
    student["Student"]
    app["Web app<br/>Catalog + Workspace"]
    api["Lab service<br/>Handles sessions and checks"]
    database[("Progress database")]
    engine["Docker"]
    sandbox["Your private lab sandbox<br/>One container per active lab"]

    student -->|"click, type and check"| app
    app -->|"requests and live terminal"| api
    api -->|"save progress"| database
    api -->|"start, stop and check"| engine
    engine --> sandbox
    sandbox -->|"terminal output and check results"| api
    api -->|"feedback and score"| app

    classDef person fill:#312e81,stroke:#a5b4fc,color:#fff
    classDef app fill:#164e63,stroke:#67e8f9,color:#fff
    classDef service fill:#1e3a8a,stroke:#93c5fd,color:#fff
    classDef data fill:#3f3f46,stroke:#d4d4d8,color:#fff
    classDef sandbox fill:#064e3b,stroke:#34d399,color:#fff
    class student person
    class app app
    class api service
    class database data
    class engine,sandbox sandbox
```

**In plain English:**

1. The website shows the catalog and gives you a workspace.
2. The lab service starts an isolated Docker sandbox for you.
3. Your terminal commands run inside that sandbox, not on the host machine.
4. The checker reads your work and returns task-by-task feedback.
5. Your progress is saved, while a passed sandbox is cleaned up automatically.

### 3. How a new lab reaches the catalog

```mermaid
flowchart LR
    author["Lab author"]
    github["GitHub<br/>labs/*.yaml"]
    sync["App fetches labs<br/>automatically or with<br/>Fetch Labs"]
    check{"Definition<br/>is valid?"}
    catalog["Lab appears<br/>in the catalog"]
    review["Rejected and<br/>logged for review"]

    author -->|"push YAML"| github
    github --> sync
    sync --> check
    check -->|Yes| catalog
    check -->|No| review

    classDef source fill:#312e81,stroke:#a5b4fc,color:#fff
    classDef process fill:#164e63,stroke:#67e8f9,color:#fff
    classDef decision fill:#713f12,stroke:#fbbf24,color:#fff
    classDef result fill:#064e3b,stroke:#34d399,color:#fff
    class author,github source
    class sync process
    class check decision
    class catalog,review result
```

The same application can run on Ubuntu with k3s, on Windows with Docker
Compose, or in Replit workflows. The student experience stays the same:
choose a lab, use an isolated sandbox, check the work, and keep the progress.

---

## 📁 Repository Structure

```
.
├── labs/
│   ├── linux/          ← Linux track YAML lab definitions
│   ├── terraform/      ← Terraform track YAML lab definitions
│   └── jenkins/        ← Jenkins track YAML lab definitions
├── artifacts/
│   ├── api-server/     ← Node.js/Express backend
│   └── linux-labs/     ← React frontend
├── installer/
│   ├── install.sh      ← Ubuntu one-shot installer (k3s + first deploy)
│   ├── setup.iss       ← Inno Setup script (Windows installer source)
│   └── nginx.conf      ← nginx config bundled into the web Docker image
└── k8s/
    ├── postgres.yaml   ← Namespace + PostgreSQL StatefulSet
    ├── app.yaml        ← API and web Deployments + Services
    └── migrate.yaml    ← DB migration Job (applied each deploy)
```

---

## 🤝 Contributing Labs

Labs are plain YAML files — no code changes needed to add new content.

1. Fork this repository
2. Create a new `.yaml` file under `labs/<track>/`
3. Follow the lab schema (see any existing lab for reference — key fields: `id`, `track`, `level`, `category`, `difficulty`, `order`, `instructions`, `setupScript`, `verifyScript`)
4. Ensure `## Steps` is a heading in `instructions` — everything under it is hidden behind the *Reveal Step-by-Step Guide* button
5. Test your `verifyScript` locally with `docker run --rm --init ubuntu:24.04 bash -lc '...'`
6. Open a pull request

---

## 📄 License

MIT
