/**
 * GitHub Lab Sync Service
 *
 * Fetches YAML lab definitions from:
 *   https://github.com/Shivam-yd/Linux-Lab-Master  (labs/ directory)
 *
 * On each sync it:
 *   1. Lists all *.yaml files in the repo's labs/ folder (recursive)
 *   2. Downloads & parses each one, validates with Zod
 *   3. Upserts into `remote_labs` DB table (checks SHA to skip unchanged files)
 *   4. Writes one row to `lab_sync_log`
 *
 * Called at startup (5 s delay) and then every POLL_INTERVAL_MS automatically.
 * Also exported so the POST /labs/sync route can trigger it manually.
 */

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { db } from "@workspace/db";
import { remoteLabsTable, labSyncLogTable } from "@workspace/db/schema";
import { desc, eq, notInArray } from "drizzle-orm";
import { logger } from "./logger";

// ── Config ────────────────────────────────────────────────────────────────────
const GITHUB_OWNER     = "Shivam-yd";
const GITHUB_REPO      = "Linux-Lab-Master";
const GITHUB_BRANCH    = "main";
const LABS_PATH        = "labs";
const POLL_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

// Cached ETag for GitHub Git Trees conditional requests (304 responses do not
// count against GitHub's REST API rate limit).
let _lastTreeEtag: string | null = null;

/**
 * Lab IDs that are permanently excluded from sync.
 * Use this to suppress duplicate or retired labs that still exist in the
 * upstream GitHub repo but have been superseded by better YAML equivalents.
 */
const SYNC_DENY_LIST = new Set([
  "git-gitignore",        // duplicate of git-gitignore-basics
  "git-tags-basics",      // duplicate of git-tagging
]);

// Optional: set GITHUB_TOKEN env var to raise rate limit from 60 → 5 000 req/hr.
// GitHub REST API requires a User-Agent header on every request.
const githubHeaders = (extra?: Record<string, string>): Record<string, string> => {
  const token = process.env["GITHUB_TOKEN"];
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": "DevLabMaster-LabSync/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
};

// ── Zod schema (validates untrusted YAML before touching the DB) ──────────────
const LabTerminalSchema = z.object({
  name: z.string().min(1),
  user: z.string().min(1),
  cwd:  z.string().min(1),
});

const RemoteLabSchema = z.object({
  id:               z.string().regex(/^[a-z0-9-]+$/, "id must be kebab-case"),
  title:            z.string().min(1).max(120),
  track:            z.string().min(1).max(40),
  level:            z.number().int().min(1).max(5),
  category:         z.string().min(1).max(60),
  difficulty:       z.enum(["beginner", "intermediate", "advanced"]),
  summary:          z.string().min(1).max(300),
  estimatedMinutes: z.number().int().positive().max(480),
  order:            z.number().int().nonnegative(),
  objectives:       z.string().array().min(1),
  instructions:     z.string().min(1),
  tasks:            z.object({ id: z.string().min(1), description: z.string().min(1) }).array().min(1),
  image:            z.string().min(1),
  entrypoint:       z.string().array().optional(),
  useImageCmd:      z.boolean().optional(),
  env:              z.string().array().optional(),
  privileged:       z.boolean().optional(),
  shell:            z.enum(["bash", "sh"]).optional(),
  ports:            z.number().int().positive().array().optional(),
  uiPath:           z.string().optional(),
  terminals:        LabTerminalSchema.array().min(1),
  setupScript:      z.string(),
  verifyScript:     z.string(),
  hints:            z.string().array().optional(),
});

type ValidatedLab = z.infer<typeof RemoteLabSchema>;

/**
 * Older Jenkins YAML definitions did not include the service metadata needed
 * by the embedded UI. Keep those definitions usable after sync so the manager
 * publishes port 8080 and the workspace can render the /jenkins/ tab.
 */
function normalizeLabDefinition(def: ValidatedLab): ValidatedLab {
  if (!def.image.startsWith("jenkins/")) return def;

  return {
    ...def,
    useImageCmd: def.useImageCmd ?? true,
    ports: def.ports?.length ? def.ports : [8080],
    uiPath: def.uiPath ?? "/jenkins/",
  };
}

// ── GitHub API helpers ────────────────────────────────────────────────────────
interface GhTreeItem {
  type: "blob" | "tree" | "commit";
  path: string;
  sha: string;
}

interface GhContent {
  path: string;
  sha: string;
  download_url: string;
}

/**
 * Lists all *.yaml files under `labs/` in ONE GitHub API request using the
 * Git Trees API, with ETag conditional requests so unchanged polls cost 0 quota.
 */
async function listYamlFilesFromTree(): Promise<{ notModified: true } | { notModified: false; files: GhContent[] }> {
  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/trees/${GITHUB_BRANCH}?recursive=1`;
  const headers = githubHeaders(_lastTreeEtag ? { "If-None-Match": _lastTreeEtag } : undefined);
  const res = await fetch(url, { headers });

  if (res.status === 304) {
    return { notModified: true };
  }
  if (res.status === 404) {
    logger.warn({ url }, "github-sync: repository tree not found");
    return { notModified: false, files: [] };
  }
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  }

  const etag = res.headers.get("etag");
  if (etag) _lastTreeEtag = etag;

  const data = (await res.json()) as { tree?: GhTreeItem[] };
  const prefix = `${LABS_PATH}/`;
  const files: GhContent[] = (data.tree ?? [])
    .filter((item) => item.type === "blob" && item.path.startsWith(prefix) && item.path.endsWith(".yaml"))
    .map((item) => ({
      path: item.path,
      sha: item.sha,
      download_url: `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${item.path}`,
    }));
  return { notModified: false, files };
}

/** Downloads and validates a single YAML file from raw.githubusercontent.com. */
async function fetchAndValidateLab(file: GhContent): Promise<ValidatedLab | null> {
  const res = await fetch(file.download_url, {
    headers: { "User-Agent": "DevLabMaster-LabSync/1.0" },
  });
  if (!res.ok) {
    logger.warn({ file: file.path, status: res.status }, "github-sync: failed to download file");
    return null;
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(await res.text());
  } catch (err) {
    logger.warn({ file: file.path, err }, "github-sync: YAML parse error — skipping");
    return null;
  }

  const result = RemoteLabSchema.safeParse(parsed);
  if (!result.success) {
    logger.warn(
      { file: file.path, issues: result.error.issues },
      "github-sync: lab YAML failed schema validation — skipping",
    );
    return null;
  }
  return normalizeLabDefinition(result.data);
}

/** Local filesystem fallback when GitHub is rate-limited or unreachable (e.g. offline/dev). */
async function loadLocalYamlLabs(): Promise<{ file: { path: string; sha: string }; def: ValidatedLab }[]> {
  const candidates = [
    path.resolve(process.cwd(), "labs"),
    path.resolve(process.cwd(), "..", "..", "labs"),
  ];
  let rootDir: string | null = null;
  for (const dir of candidates) {
    try {
      await readdir(dir);
      rootDir = dir;
      break;
    } catch {
      // Try next candidate path.
    }
  }
  if (!rootDir) return [];

  const entries: { file: { path: string; sha: string }; def: ValidatedLab }[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith(".yaml")) {
        try {
          const raw = await readFile(fullPath, "utf8");
          const parsed = parseYaml(raw);
          const result = RemoteLabSchema.safeParse(parsed);
          if (!result.success) continue;
          const sha = createHash("sha256").update(raw).digest("hex").slice(0, 40);
          entries.push({
            file: { path: path.relative(rootDir!, fullPath), sha },
            def: normalizeLabDefinition(result.data),
          });
        } catch {
          // Skip unreadable or malformed local YAML file.
        }
      }
    }
  }
  await walk(rootDir);
  return entries;
}

// ── Core sync logic ───────────────────────────────────────────────────────────

export interface SyncResult {
  status: "success" | "error" | "skipped";
  labsAdded: number;
  labsUpdated: number;
  labsDeleted: number;
  totalRemote: number;
  errorMessage?: string;
}

// Simple mutex — prevents concurrent background + manual syncs
let _syncRunning = false;

export async function runSync(triggeredBy: "auto" | "manual" = "auto"): Promise<SyncResult> {
  if (_syncRunning) {
    logger.info("github-sync: sync already in progress, skipping");
    const rows = await db.select().from(remoteLabsTable).catch(() => []);
    return { status: "skipped", labsAdded: 0, labsUpdated: 0, labsDeleted: 0, totalRemote: rows.length };
  }

  if (triggeredBy === "auto") {
    const [latest] = await db
      .select({ syncedAt: labSyncLogTable.syncedAt })
      .from(labSyncLogTable)
      .orderBy(desc(labSyncLogTable.id))
      .limit(1)
      .catch(() => []);
    if (latest && Date.now() - new Date(latest.syncedAt).getTime() < POLL_INTERVAL_MS) {
      logger.info({ lastSyncedAt: latest.syncedAt }, "github-sync: skipping auto sync (already synced within the last hour)");
      const rows = await db.select().from(remoteLabsTable).catch(() => []);
      return { status: "skipped", labsAdded: 0, labsUpdated: 0, labsDeleted: 0, totalRemote: rows.length };
    }
  }

  _syncRunning = true;
  const startedAt = Date.now();
  let labsAdded   = 0;
  let labsUpdated = 0;
  let labsDeleted = 0;

  try {
    logger.info({ triggeredBy }, "github-sync: starting sync");

    // Build maps from current DB rows so unchanged GitHub blob SHAs skip re-downloading.
    const existingRows = await db.select().from(remoteLabsTable);
    const existingById = new Map(existingRows.map((r) => [r.id, r]));
    const existingBySha = new Map(existingRows.map((r) => [r.sha, r]));
    const shaById = new Map(existingRows.map((r) => [r.id, r.sha]));

    let validated: { file: { path: string; sha: string }; def: ValidatedLab }[];
    try {
      const treeResult = await listYamlFilesFromTree();
      if (treeResult.notModified && existingRows.length > 0) {
        const totalRemote = existingRows.length;
        await db.insert(labSyncLogTable).values({
          status: "success",
          labsAdded: 0,
          labsUpdated: 0,
          labsDeleted: 0,
          totalRemote,
          triggeredBy,
        });
        logger.info({ totalRemote, elapsedMs: Date.now() - startedAt }, "github-sync: GitHub tree unchanged (304 Not Modified)");
        return { status: "success", labsAdded: 0, labsUpdated: 0, labsDeleted: 0, totalRemote };
      }
      const files = treeResult.notModified ? [] : treeResult.files;
      logger.info({ count: files.length }, "github-sync: found YAML files in GitHub tree");

      validated = (await Promise.all(files.map(async (file) => {
        const cached = existingBySha.get(file.sha);
        if (cached) {
          const parsed = RemoteLabSchema.safeParse(cached.definition);
          if (parsed.success) {
            return { file, def: normalizeLabDefinition(parsed.data) };
          }
        }
        return { file, def: await fetchAndValidateLab(file) };
      }))).filter(
        (entry): entry is { file: GhContent; def: ValidatedLab } => entry.def !== null,
      );
    } catch (ghErr) {
      _lastTreeEtag = null;
      const localLabs = await loadLocalYamlLabs();
      if (localLabs.length === 0) throw ghErr;
      logger.warn(
        { err: ghErr, localCount: localLabs.length },
        "github-sync: GitHub unavailable or rate-limited; synced from local labs/ directory",
      );
      validated = localLabs;
    }

    for (const { file, def } of validated) {
      if (SYNC_DENY_LIST.has(def.id)) {
        logger.debug({ labId: def.id }, "github-sync: skipping denied lab");
        continue;
      }

      const currentSha = shaById.get(def.id);

      if (currentSha === undefined) {
        // New lab — insert
        await db.insert(remoteLabsTable).values({
          id:         def.id,
          definition: def as any,
          sha:        file.sha,
        });
        labsAdded++;
        logger.info({ labId: def.id }, "github-sync: added lab");
      } else if (currentSha !== file.sha) {
        // Existing lab, file changed — update
        await db
          .update(remoteLabsTable)
          .set({ definition: def as any, sha: file.sha })
          .where(eq(remoteLabsTable.id, def.id));
        labsUpdated++;
        logger.info({ labId: def.id }, "github-sync: updated lab");
      } else {
        // Repair metadata added after an older definition was already synced.
        // Do not count unchanged labs as updates unless this compatibility
        // normalization is needed.
        const existingDefinition = existingById.get(def.id)?.definition as Partial<ValidatedLab> | undefined;
        const needsJenkinsMetadataRepair =
          def.image.startsWith("jenkins/") &&
          (!existingDefinition?.ports?.length || !existingDefinition.uiPath);
        if (needsJenkinsMetadataRepair) {
          await db
            .update(remoteLabsTable)
            .set({ definition: def as any })
            .where(eq(remoteLabsTable.id, def.id));
          labsUpdated++;
          logger.info({ labId: def.id }, "github-sync: repaired Jenkins UI metadata");
        }
      }
    }

    // ── Prune: delete DB rows whose IDs are no longer in GitHub ──────────────
    // Build the set of IDs that came from this sync (deny-listed ones are never
    // inserted, so they won't be in seenIds and would be incorrectly pruned —
    // exclude them from the delete predicate too).
    const seenIds = validated
      .filter(({ def }) => !SYNC_DENY_LIST.has(def.id))
      .map(({ def }) => def.id);

    if (seenIds.length > 0) {
      // Delete any rows not present in the current GitHub file set
      const deleted = await db
        .delete(remoteLabsTable)
        .where(notInArray(remoteLabsTable.id, seenIds))
        .returning({ id: remoteLabsTable.id });
      labsDeleted = deleted.length;
      if (labsDeleted > 0) {
        logger.info({ deleted: deleted.map((r) => r.id) }, "github-sync: pruned labs removed from GitHub");
      }
    }

    const totalRemote = (await db.select().from(remoteLabsTable)).length;

    await db.insert(labSyncLogTable).values({
      status:       "success",
      labsAdded,
      labsUpdated,
      labsDeleted,
      totalRemote,
      triggeredBy,
    });

    logger.info(
      { labsAdded, labsUpdated, labsDeleted, totalRemote, elapsedMs: Date.now() - startedAt },
      "github-sync: done",
    );
    return { status: "success", labsAdded, labsUpdated, labsDeleted, totalRemote };

  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    logger.error({ err }, "github-sync: sync failed");

    await db.insert(labSyncLogTable).values({
      status: "error", labsAdded, labsUpdated, labsDeleted, totalRemote: 0, errorMessage, triggeredBy,
    }).catch(() => {});

    return { status: "error", labsAdded, labsUpdated, labsDeleted, totalRemote: 0, errorMessage };
  } finally {
    _syncRunning = false;
  }
}

// ── Background polling ────────────────────────────────────────────────────────

let _pollTimer: ReturnType<typeof setTimeout> | null = null;

export function startBackgroundSync(): void {
  setTimeout(() => { void runSync("auto").catch(() => {}); }, 5_000);

  _pollTimer = setInterval(() => {
    void runSync("auto").catch(() => {});
  }, POLL_INTERVAL_MS);

  logger.info({ intervalMs: POLL_INTERVAL_MS }, "github-sync: background polling started");
}

export function stopBackgroundSync(): void {
  if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
}

// ── Status helper (for GET /labs/sync/status) ─────────────────────────────────
export async function getLastSyncStatus() {
  const [allRows, logRows] = await Promise.all([
    db.select().from(remoteLabsTable),
    db.select().from(labSyncLogTable),
  ]);

  const last = logRows.sort((a, b) => b.id - a.id)[0] ?? null;

  return {
    lastSync: last
      ? {
          status:       last.status,
          labsAdded:    last.labsAdded,
          labsUpdated:  last.labsUpdated,
          totalRemote:  last.totalRemote,
          errorMessage: last.errorMessage ?? null,
          triggeredBy:  last.triggeredBy,
          syncedAt:     last.syncedAt,
        }
      : null,
    totalRemote: allRows.length,
  };
}
