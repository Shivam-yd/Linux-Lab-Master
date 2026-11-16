---
name: Docker sandbox constraints in this environment
description: Container internet/DNS access has been observed as both unavailable and available at different times — do not assume either way, verify empirically. Applies to any project that spins up Docker containers on Replit (e.g. lab/sandbox platforms).
---

- Container internet/DNS access is **inconsistent across sessions** — do not hardcode an assumption either way.
  **Why:** on one occasion a lab's `setupScript` ran `apt-get install -y cron at` on `ubuntu:24.04` and it failed silently (no internet/DNS). On a later date (2026-07-14), `apt-get update && apt-get install -y libxml2-utils` on the same `ubuntu:24.04` image succeeded fully (packages downloaded and installed) both via plain `docker run` and via a container created the same way the api-server's `dockerode` code creates lab containers (default bridge network, no explicit `NetworkMode`).
  **How to apply:** never *assume* network availability when writing or reviewing a `setupScript`/runtime install step — test empirically first with `docker run --rm <image> bash -lc 'apt-get update && apt-get install -y <pkg> && which <tool>'` (or the image's equivalent package manager). Still prefer pre-built images that already bundle required tools where practical, since even when network access works today it may not tomorrow — but do not block or rewrite a working setupScript solely because of the old no-internet assumption without re-testing it live first.
- Test image pulls and in-container installs separately; one succeeding does not establish the other.
- Users need `chpasswd` for sshd-style images; `sudo` is unavailable inside containers.
- If building tooling that manages Docker programmatically (e.g. via `dockerode`), bundle `ssh2`/`@grpc` rather than externalizing them.
- Before trusting any script that assumes a tool exists in an image, verify with `docker run --rm <image> sh -c 'which <tool1> <tool2>'` rather than assuming from the image's reputation.
- Docker service containers may serve HTTP while `docker exec` intermittently fails with a host `setns` runtime error; use the service API and a separate disposable verifier container when testing.
  **Why:** Jenkins HTTP remained healthy while exec into the Jenkins container failed during local E2E testing.
  **How to apply:** separate service-readiness/API tests from in-container exec tests, and do not classify a host `setns` failure as an application or lab-script failure.
- Docker-in-Docker needs more than a working Docker socket. This workspace has rejected even a minimal privileged Alpine container with a `sysfs: operation not permitted` mount error.
  **Why:** Normal Linux containers passed live terminal/grading checks while Docker lab creation failed before its setup script could run.
  **How to apply:** Re-test a minimal privileged container on the current target host. If rejected, report real Docker labs as infrastructure-blocked; do not substitute a simulator or weaken container isolation.
- LocalStack's moving `latest` image has required a license token at startup; do not casually unpin a working community image.
  **Why:** A previously token-free exercise stopped before readiness when `latest` changed licensing behavior.
  **How to apply:** Treat a LocalStack image upgrade as a dependency change and verify licensing, service readiness, actual state migration, and grading together.
- This host has allowed Docker exec for root-PID-1 containers but rejected it for non-root-PID-1 Jenkins containers with a setns runtime error, even though Jenkins builds and HTTP work.
  **Why:** A completed real Jenkins build received zero verification results because the grader never started.
  **How to apply:** Do not run Jenkins as root to work around the host. Run the unchanged shell grader through its authenticated, CSRF-protected service API when this specific exec failure occurs; retain process timeouts, output bounds and exit status.
