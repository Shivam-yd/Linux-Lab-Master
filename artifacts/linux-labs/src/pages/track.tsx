import { useEffect, useMemo } from "react"
import { Link, useParams } from "wouter"
import { useQuery } from "@tanstack/react-query"
import { ArrowRight, Clock, Layers, Terminal, CheckCircle2, ArrowLeft } from "lucide-react"
import { useMeta } from "@/hooks/use-meta"
import { TRACK_META } from "@/lib/track-meta"
import { useSession } from "@/lib/auth-client"
import { ThemeToggle } from "@/components/theme-toggle"
import { BackgroundOrbs } from "@/components/background-orbs"
import { cn } from "@/lib/utils"

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "")

type TrackLabPreview = {
  id: string
  title: string
  level: number
  category: string
  difficulty: string
  summary: string
  estimatedMinutes: number
}

type TrackPreviewResponse = {
  track: string
  count: number
  levels: number[]
  labs: TrackLabPreview[]
}

const LEVEL_LABELS: Record<number, string> = {
  1: "Level 1 — Foundation",
  2: "Level 2 — Intermediate",
  3: "Level 3 — Advanced",
}

export default function TrackPage() {
  const params = useParams<{ track: string }>()
  const trackSlug = (params.track ?? "").toLowerCase()
  const meta = TRACK_META[trackSlug]
  const { data: session } = useSession()

  const { data, isLoading } = useQuery<TrackPreviewResponse>({
    queryKey: ["public-track", trackSlug],
    queryFn: async () => {
      const res = await fetch(`/api/tracks/${encodeURIComponent(trackSlug)}`)
      if (!res.ok) throw new Error("Track not found")
      return res.json()
    },
    enabled: Boolean(meta),
    staleTime: 60_000,
  })

  const pageTitle = meta
    ? `${meta.label} Hands-On Labs — Interactive ${meta.label} Training | DevLabMaster`
    : "Track Not Found | DevLabMaster"
  const pageDescription = meta
    ? `Practice ${meta.label} in isolated browser-based Docker sandboxes. ${meta.description} Every lab includes automatic task verification.`
    : "Browse interactive hands-on DevOps tracks on DevLabMaster."

  useMeta(pageTitle, pageDescription, { indexable: Boolean(meta) })

  const groupedByLevel = useMemo(() => {
    const groups = new Map<number, TrackLabPreview[]>()
    for (const lab of data?.labs ?? []) {
      const list = groups.get(lab.level) ?? []
      list.push(lab)
      groups.set(lab.level, list)
    }
    return Array.from(groups.entries()).sort((a, b) => a[0] - b[0])
  }, [data?.labs])

  // Inject schema.org Course structured data for search engines.
  useEffect(() => {
    if (!meta) return
    const siteUrl = (import.meta.env.VITE_SITE_URL || window.location.origin).replace(/\/$/, "")
    const courseUrl = `${siteUrl}/tracks/${trackSlug}`
    const payload = {
      "@context": "https://schema.org",
      "@type": "Course",
      name: `${meta.label} Hands-On Labs`,
      description: pageDescription,
      url: courseUrl,
      provider: {
        "@type": "Organization",
        name: "DevLabMaster",
        sameAs: siteUrl,
      },
      educationalLevel: (data?.levels ?? [1]).map((lvl) => LEVEL_LABELS[lvl] ?? `Level ${lvl}`).join(", "),
      hasCourseInstance: {
        "@type": "CourseInstance",
        courseMode: "online",
        courseWorkload: data?.labs?.length
          ? `PT${data.labs.reduce((sum, l) => sum + (l.estimatedMinutes || 15), 0)}M`
          : undefined,
      },
      syllabusSections: (data?.labs ?? []).slice(0, 20).map((lab) => ({
        "@type": "Syllabus",
        name: lab.title,
        description: lab.summary,
      })),
    }
    let script = document.getElementById("track-course-jsonld") as HTMLScriptElement | null
    if (!script) {
      script = document.createElement("script")
      script.id = "track-course-jsonld"
      script.type = "application/ld+json"
      document.head.appendChild(script)
    }
    script.textContent = JSON.stringify(payload)
    return () => {
      document.getElementById("track-course-jsonld")?.remove()
    }
  }, [meta, trackSlug, pageDescription, data?.levels, data?.labs])

  if (!meta) {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
        <div className="max-w-md text-center space-y-4">
          <h1 className="text-3xl font-bold">Track not found</h1>
          <p className="text-sm text-muted-foreground">
            Choose one of our 7 hands-on DevOps tracks to explore the curriculum.
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            {Object.entries(TRACK_META).map(([slug, item]) => (
              <Link
                key={slug}
                href={`/tracks/${slug}`}
                className="px-3 py-1.5 rounded-lg border border-border bg-card text-xs font-semibold hover:border-primary/40 transition-colors"
              >
                {item.label}
              </Link>
            ))}
          </div>
          <Link href="/" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline pt-2">
            <ArrowLeft className="w-4 h-4" /> Back to Home
          </Link>
        </div>
      </div>
    )
  }

  const Icon = meta.icon
  const startHref = session?.user
    ? `/dashboard?track=${encodeURIComponent(trackSlug)}`
    : `/sign-up?track=${encodeURIComponent(trackSlug)}`
  const otherTracks = Object.entries(TRACK_META).filter(([slug]) => slug !== trackSlug)
  const totalMinutes = (data?.labs ?? []).reduce((sum, lab) => sum + (lab.estimatedMinutes || 15), 0)

  return (
    <div className="min-h-screen bg-background text-foreground relative">
      <BackgroundOrbs />

      <header className="sticky top-0 z-20 border-b border-primary/20 bg-background/80 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-3">
            <img src={`${basePath}/logo.svg`} className="w-9 h-9 rounded-xl" alt="DevLabMaster logo" />
            <span className="font-bold text-sm tracking-tight">DevLabMaster</span>
          </Link>
          <div className="flex items-center gap-2 sm:gap-3">
            <Link href="/pricing" className="text-sm font-semibold text-muted-foreground hover:text-foreground transition-colors hidden sm:block">
              Pricing
            </Link>
            <ThemeToggle />
            {session?.user ? (
              <Link
                href={`/dashboard?track=${encodeURIComponent(trackSlug)}`}
                className="text-sm font-bold px-4 py-2 rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-opacity"
              >
                Open Dashboard
              </Link>
            ) : (
              <>
                <Link href="/sign-in" className="text-sm font-semibold text-muted-foreground hover:text-foreground transition-colors px-2 py-2">
                  Sign In
                </Link>
                <Link
                  href={startHref}
                  className="text-sm font-bold px-4 py-2 rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-opacity"
                >
                  Start Free
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="relative z-10 max-w-6xl mx-auto px-6 py-12 sm:py-16 space-y-14">
        {/* Track hero */}
        <section className="rounded-2xl border border-border/70 bg-card/60 backdrop-blur-sm p-8 sm:p-10">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-8">
            <div className="space-y-4 max-w-2xl">
              <div className="inline-flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-muted-foreground">
                <Link href="/" className="hover:text-foreground transition-colors">Home</Link>
                <span>/</span>
                <span className={meta.accentClass}>{meta.label} Track</span>
              </div>
              <div className="flex items-center gap-4">
                <div
                  className="w-14 h-14 rounded-2xl flex items-center justify-center shrink-0"
                  style={{ background: `${meta.accentHex}18`, border: `1.5px solid ${meta.accentHex}40` }}
                >
                  <Icon className="w-7 h-7" style={{ color: meta.accentHex }} />
                </div>
                <div>
                  <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">
                    Hands-On {meta.label} Labs
                  </h1>
                  <p className="text-sm text-muted-foreground mt-1">
                    Interactive browser-based sandboxes with automatic task verification
                  </p>
                </div>
              </div>
              <p className="text-base text-foreground/80 leading-relaxed">
                {meta.description}
              </p>
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono text-muted-foreground pt-1">
                <span className="inline-flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-primary" />
                  {data ? `${data.count} interactive lab${data.count === 1 ? "" : "s"}` : "Interactive labs"}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-primary" />
                  {data?.levels?.length ? `${data.levels.length} skill level${data.levels.length > 1 ? "s" : ""}` : "Progressive levels"}
                </span>
                {totalMinutes > 0 && (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-primary" />
                    ~{Math.max(1, Math.round(totalMinutes / 60))}h hands-on practice
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-3 shrink-0 md:min-w-[220px]">
              <Link
                href={startHref}
                className="group inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl text-sm font-bold bg-primary text-primary-foreground hover:opacity-90 transition-opacity shadow-[0_4px_20px_rgba(13,148,136,0.25)]"
              >
                Start {meta.label} Track
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </Link>
              <p className="text-xs text-center text-muted-foreground">
                Real terminal · Zero local VM setup
              </p>
            </div>
          </div>
        </section>

        {/* Curriculum preview */}
        <section className="space-y-6">
          <div>
            <h2 className="text-2xl font-bold tracking-tight">{meta.label} Lab Curriculum</h2>
            <p className="text-sm text-muted-foreground mt-1">
              Every exercise runs in an isolated container and grades your actual changes automatically.
            </p>
          </div>

          {isLoading ? (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-32 rounded-xl border border-border/50 bg-card/40 animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="space-y-8">
              {groupedByLevel.map(([level, labs]) => (
                <div key={level} className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold uppercase tracking-wider text-muted-foreground">
                      {LEVEL_LABELS[level] ?? `Level ${level}`}
                    </h3>
                    <span className="text-xs font-mono text-muted-foreground">
                      {labs.length} lab{labs.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {labs.map((lab) => (
                      <article
                        key={lab.id}
                        className="rounded-xl border border-border/70 bg-card/50 p-5 flex flex-col justify-between gap-3 hover:border-primary/40 transition-colors"
                      >
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
                              {lab.category}
                            </span>
                            <span
                              className={cn(
                                "text-[10px] font-mono uppercase px-2 py-0.5 rounded-full border",
                                lab.difficulty === "advanced"
                                  ? "bg-rose-500/10 text-rose-400 border-rose-500/20"
                                  : lab.difficulty === "intermediate"
                                    ? "bg-indigo-500/10 text-indigo-400 border-indigo-500/20"
                                    : "bg-cyan-500/10 text-cyan-400 border-cyan-500/20",
                              )}
                            >
                              {lab.difficulty}
                            </span>
                          </div>
                          <h4 className="font-semibold text-sm text-foreground leading-snug">{lab.title}</h4>
                          <p className="text-xs text-muted-foreground leading-relaxed line-clamp-3">{lab.summary}</p>
                        </div>
                        <div className="flex items-center justify-between text-[11px] font-mono text-muted-foreground pt-2 border-t border-border/40">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" /> {lab.estimatedMinutes} min
                          </span>
                          <span className="inline-flex items-center gap-1 text-emerald-400/80">
                            <CheckCircle2 className="w-3 h-3" /> Auto-graded
                          </span>
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Cross-link other tracks for discovery & SEO */}
        <section className="pt-4 border-t border-border/50 space-y-4">
          <h2 className="text-lg font-bold tracking-tight">Explore other DevOps tracks</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3">
            {otherTracks.map(([slug, item]) => {
              const OtherIcon = item.icon
              return (
                <Link
                  key={slug}
                  href={`/tracks/${slug}`}
                  className="flex items-center gap-2.5 p-3 rounded-xl border border-border/60 bg-card/40 hover:border-primary/40 transition-colors"
                >
                  <div
                    className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                    style={{ background: `${item.accentHex}18` }}
                  >
                    <OtherIcon className="w-4 h-4" style={{ color: item.accentHex }} />
                  </div>
                  <span className="text-xs font-semibold truncate">{item.label}</span>
                </Link>
              )
            })}
          </div>
        </section>
      </main>
    </div>
  )
}
