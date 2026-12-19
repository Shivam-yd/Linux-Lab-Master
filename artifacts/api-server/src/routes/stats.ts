import { Router, type IRouter } from "express"
import { getAllLabs } from "../lib/labs/registry"

const router: IRouter = Router()

const PUBLIC_TRACKS = ["linux", "terraform", "jenkins", "docker", "git", "kubernetes", "ansible"] as const
const STATIC_PUBLIC_PATHS = ["/", "/pricing", "/about", "/terms", "/privacy"]

router.get("/stats", async (_req, res): Promise<void> => {
  const labs = await getAllLabs()
  const tracks = new Set(labs.map(l => l.track)).size
  res.json({ labs: labs.length, tracks })
})

/** GET /tracks/:track — public track syllabus preview for SEO track landing pages */
router.get("/tracks/:track", async (req, res): Promise<void> => {
  const track = req.params.track.toLowerCase()
  if (!PUBLIC_TRACKS.includes(track as (typeof PUBLIC_TRACKS)[number])) {
    res.status(404).json({ error: "Track not found" })
    return
  }
  const allLabs = await getAllLabs()
  const trackLabs = allLabs
    .filter((l) => l.track === track)
    .sort((a, b) => (a.level ?? 1) - (b.level ?? 1) || a.order - b.order)
    .map((l) => ({
      id: l.id,
      title: l.title,
      level: l.level ?? 1,
      category: l.category,
      difficulty: l.difficulty,
      summary: l.summary,
      estimatedMinutes: l.estimatedMinutes,
    }))
  const levels = Array.from(new Set(trackLabs.map((l) => l.level))).sort((a, b) => a - b)
  res.json({ track, count: trackLabs.length, levels, labs: trackLabs })
})

/** GET /sitemap.xml — dynamic sitemap using configured public URL or request origin */
router.get("/sitemap.xml", (req, res): void => {
  const configured = (process.env.VITE_SITE_URL || process.env.BETTER_AUTH_URL || "").replace(/\/$/, "")
  const proto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim() || req.protocol || "https"
  const host = (req.headers["x-forwarded-host"] as string | undefined)?.split(",")[0]?.trim() || req.get("host") || ""
  const baseUrl = configured || (host ? `${proto}://${host}` : "")
  const paths = [...STATIC_PUBLIC_PATHS, ...PUBLIC_TRACKS.map((t) => `/tracks/${t}`)]
  const urls = paths
    .map((p) => {
      const loc = baseUrl ? `${baseUrl}${p}` : p
      const priority = p === "/" ? "1.0" : p.startsWith("/tracks/") ? "0.9" : "0.6"
      return `  <url><loc>${loc}</loc><priority>${priority}</priority></url>`
    })
    .join("\n")
  res.setHeader("Content-Type", "application/xml; charset=utf-8")
  res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`)
})

export default router
