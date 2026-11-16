import { useState, useEffect } from "react"
import { useMeta } from "@/hooks/use-meta"
import { useLocation, Redirect } from "wouter"
import { useSession } from "@/lib/auth-client"
import { usePlan } from "@/lib/use-plan"
import { useQueryClient } from "@tanstack/react-query"
import {
  Terminal, Container, Layers, Server, GitBranch,
  Check, ArrowRight, Loader2, ShieldCheck, Zap, CheckCircle2,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "")

const PLANS = {
  "linux-starter": {
    name: "Linux Starter",
    tagline: "Master the Linux command line",
    accentHex: "#22d3ee",
    accentClass: "text-cyan-400",
    borderClass: "border-cyan-400/30",
    bgClass: "bg-cyan-400/5",
    tracks: [{ icon: Terminal, label: "Linux", color: "#22d3ee" }],
    features: [
      "All Linux labs (beginner → advanced)",
      "Real terminal sandboxes",
      "Automatic task verification",
      "Progress tracking",
      "Completion certificate",
    ],
    labCount: "29 labs",
    duration: "~12 hrs",
  },
  "devops-pro": {
    name: "DevOps Pro",
    tagline: "Full DevOps engineering toolkit",
    accentHex: "#c084fc",
    accentClass: "text-purple-400",
    borderClass: "border-purple-400/30",
    bgClass: "bg-purple-400/5",
    tracks: [
      { icon: Terminal,  label: "Linux",     color: "#22d3ee" },
      { icon: Container, label: "Docker",    color: "#38bdf8" },
      { icon: Layers,    label: "Terraform", color: "#c084fc" },
      { icon: Server,    label: "Jenkins",   color: "#f97316" },
      { icon: GitBranch, label: "Git",       color: "#f87171" },
      { icon: Server,    label: "Kubernetes", color: "#60a5fa" },
      { icon: Layers,    label: "Ansible",    color: "#f472b6" },
    ],
    features: [
      "Everything in Linux Starter",
      "Docker containers & images",
      "Terraform infrastructure as code",
      "Jenkins CI/CD pipelines",
      "Git version control",
      "All future tracks included",
    ],
    labCount: "88 labs",
    duration: "~40 hrs",
  },
} as const

type PlanId = keyof typeof PLANS

export default function CheckoutPage() {
  useMeta("Checkout — DevLabMaster", undefined, { indexable: false })
  const [, setLocation] = useLocation()
  const { data: session, isPending } = useSession()
  const { plan: currentPlan, hasSubscription, isLoading: planLoading } = usePlan()
  const qc = useQueryClient()
  const [activating, setActivating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (!done) return
    const t = setTimeout(() => setLocation("/dashboard"), 2000)
    return () => clearTimeout(t)
  }, [done])

  // Read plan from URL query string
  const params = new URLSearchParams(window.location.search)
  const planId = params.get("plan") as PlanId | null

  if (done) return (
    <div className="min-h-screen bg-background text-foreground flex flex-col items-center justify-center gap-8 text-center px-4">
      <style>{`
        @keyframes draw-circle {
          to { stroke-dashoffset: 0; }
        }
        @keyframes draw-check {
          to { stroke-dashoffset: 0; }
        }
        @keyframes fade-up {
          from { opacity: 0; transform: translateY(10px); }
          to   { opacity: 1; transform: translateY(0); }
        }
      `}</style>

      <svg viewBox="0 0 100 100" className="w-28 h-28 text-green-400" fill="none" strokeLinecap="round" strokeLinejoin="round">
        {/* glow ring */}
        <circle cx="50" cy="50" r="44" stroke="currentColor" strokeOpacity="0.08" strokeWidth="8" />
        {/* animated circle */}
        <circle
          cx="50" cy="50" r="38"
          stroke="currentColor" strokeWidth="4"
          strokeDasharray="239" strokeDashoffset="239"
          style={{ animation: "draw-circle 0.65s cubic-bezier(0.4,0,0.2,1) forwards" }}
        />
        {/* animated tick — M26 50 L42 66 L74 34, total path ≈ 66 */}
        <path
          d="M26 50 L42 66 L74 34"
          stroke="currentColor" strokeWidth="5"
          strokeDasharray="66" strokeDashoffset="66"
          style={{ animation: "draw-check 0.35s cubic-bezier(0.4,0,0.2,1) 0.7s forwards" }}
        />
      </svg>

      <div style={{ animation: "fade-up 0.4s ease 0.9s both" }}>
        <p className="text-2xl font-bold">You're all set!</p>
        <p className="text-muted-foreground mt-1">Taking you to your dashboard…</p>
      </div>
    </div>
  )

  if (!isPending && !session?.user) return <Redirect to="/sign-in" />
  if (planId && !(planId in PLANS)) return <Redirect to="/choose-plan" />
  if (!isPending && !planLoading && hasSubscription && currentPlan === planId) return <Redirect to="/dashboard" />

  const plan = planId ? PLANS[planId] : null
  if (!plan) return <Redirect to="/choose-plan" />

  async function activate() {
    setActivating(true)
    setError(null)
    try {
      const res = await fetch(`${basePath}/api/account/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ plan: planId }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        throw new Error(body?.error ?? "Could not activate your plan. Please try again.")
      }
      setDone(true)
      await qc.invalidateQueries({ queryKey: ["account", "plan"] })
    } catch (error) {
      setError(error instanceof Error ? error.message : "Something went wrong. Please try again.")
      setActivating(false)
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-primary/20 bg-primary/8 dark:bg-primary/[0.07] backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-6 h-14 flex items-center gap-3">
          <img src={`${basePath}/logo.svg`} className="w-7 h-7 rounded-lg" alt="DevLabMaster" />
          <span className="font-bold text-sm tracking-tight">DevLabMaster</span>
          <span className="text-muted-foreground/40 mx-1">›</span>
          <span className="text-sm text-muted-foreground">Checkout</span>
        </div>
      </header>

      {done && (
        <div className="flex flex-col items-center justify-center py-32 gap-6 text-center">
          <div className="w-20 h-20 rounded-full bg-green-400/10 border border-green-400/20 flex items-center justify-center">
            <CheckCircle2 className="w-10 h-10 text-green-400" />
          </div>
          <div>
            <p className="text-2xl font-bold">You're all set!</p>
            <p className="text-muted-foreground mt-1">
              <span className="font-semibold" style={{ color: plan.accentHex }}>{plan.name}</span> activated. Taking you to your dashboard…
            </p>
          </div>
        </div>
      )}

      {!done && <div className="max-w-5xl mx-auto px-4 py-10 grid lg:grid-cols-[1fr_340px] gap-8 items-start">

        {/* ── Left: plan details ── */}
        <div className="space-y-6">
          <div>
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full border text-xs font-semibold tracking-widest uppercase mb-4"
              style={{ background: plan.accentHex + "14", borderColor: plan.accentHex + "40", color: plan.accentHex }}>
              <Zap className="w-3 h-3" />
              Currently Free · Early Access
            </div>
            <h1 className="text-2xl font-bold tracking-tight">{plan.name}</h1>
            <p className="text-muted-foreground mt-1">{plan.tagline}</p>
          </div>

          {/* Tracks */}
          <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Included tracks</p>
            <div className="flex flex-wrap gap-2">
              {plan.tracks.map(({ icon: Icon, label, color }) => (
                <span
                  key={label}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-sm font-semibold"
                  style={{ background: color + "18", border: `1px solid ${color}35`, color }}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </span>
              ))}
            </div>
          </div>

          {/* Features */}
          <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">What's included</p>
            <ul className="space-y-2.5">
              {plan.features.map(f => (
                <li key={f} className="flex items-start gap-3 text-sm">
                  <Check className="w-4 h-4 mt-0.5 shrink-0" style={{ color: plan.accentHex }} />
                  <span className="text-muted-foreground">{f}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* Stats row */}
          <div className="grid grid-cols-2 gap-3">
            {[
              { label: "Labs", value: plan.labCount },
              { label: "Content", value: plan.duration },
            ].map(({ label, value }) => (
              <div key={label} className="rounded-xl border border-border bg-card px-4 py-3">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="text-lg font-bold mt-0.5" style={{ color: plan.accentHex }}>{value}</p>
              </div>
            ))}
          </div>
        </div>

        {/* ── Right: order summary ── */}
        <div className="rounded-2xl border bg-card overflow-hidden sticky top-20"
          style={{ borderColor: plan.accentHex + "40" }}>

          <div className="px-5 py-4 border-b border-border/60">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">Your plan</p>

            {/* Plan row */}
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
                style={{ background: plan.accentHex + "18" }}>
                {plan.tracks[0] && (() => { const Icon = plan.tracks[0].icon; return <Icon className="w-4 h-4" style={{ color: plan.accentHex }} /> })()}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold">{plan.name}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{plan.tracks.map(t => t.label).join(" · ")}</p>
              </div>
              <span className="text-sm font-semibold shrink-0" style={{ color: plan.accentHex }}>Free</span>
            </div>
          </div>

          {/* Included summary */}
          <div className="px-5 py-4 border-b border-border/60 space-y-2">
            {plan.features.slice(0, 4).map(f => (
              <div key={f} className="flex items-center gap-2 text-xs text-muted-foreground">
                <Check className="w-3 h-3 shrink-0" style={{ color: plan.accentHex }} />
                <span className="truncate">{f}</span>
              </div>
            ))}
          </div>

          {/* Pricing */}
          <div className="px-5 py-4 border-b border-border/60 space-y-2">
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">Plan</span>
              <span>₹0</span>
            </div>
            <div className="flex items-center justify-between font-bold">
              <span>Due today</span>
              <span className="text-lg">₹0</span>
            </div>
            <p className="text-xs text-muted-foreground">
              DevOps Pro includes a 14-day trial. No payment is collected during early access.
            </p>
          </div>

          {/* CTA */}
          <div className="px-5 py-4 space-y-3">
            {error && (
              <p role="alert" className="text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-lg px-3 py-2 text-center">
                {error}
              </p>
            )}
            <Button
              className={cn("w-full font-bold gap-2 h-11")}
              style={!activating ? { background: plan.accentHex, color: "#000" } : undefined}
              onClick={activate}
              disabled={activating}
            >
              {activating
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Activating…</>
                : <>{planId === "devops-pro" && hasSubscription ? "Upgrade to DevOps Pro" : planId === "devops-pro" ? "Start 14-day Pro trial" : "Activate Linux Starter"} <ArrowRight className="w-4 h-4" /></>}
            </Button>
            <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <ShieldCheck className="w-3.5 h-3.5" />
              No credit card required · Cancel anytime
            </div>
          </div>
        </div>

      </div>}

    </div>
  )
}
