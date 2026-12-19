import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react"
import { useMeta } from "@/hooks/use-meta"
import { useParams, useLocation, Link, Redirect } from "wouter"
import { 
  useGetLab, 
  useGetLabSession, 
  useStartLabSession, 
  useStopLabSession, 
  useResetLabSession, 
  useVerifyLab,
  useListProgress,
  getGetLabQueryKey,
  getGetLabSessionQueryKey
} from "@workspace/api-client-react"
import { useQueryClient } from "@tanstack/react-query"
import ReactMarkdown from "react-markdown"
import { Terminal as TerminalComponent } from "@/components/terminal"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { 
  Terminal, Play, Square, RotateCcw, ArrowLeft,
  CheckCircle2, XCircle, AlertCircle, RefreshCw, Activity,
  Lightbulb, ChevronDown, Eye, Server, Loader2, Target, Trophy,
  Award, ExternalLink, Lock, Zap, Monitor, Flag
} from "lucide-react"
import { cn } from "@/lib/utils"
import { useSession } from "@/lib/auth-client"
import { NotificationBell } from "@/components/notification-bell"
import { usePlan, PRO_TRACKS } from "@/lib/use-plan"
import { useToast } from "@/hooks/use-toast"

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "")
const RECOVERY_KEY = "devlabmaster:session-recovery"
const RECOVERY_MAX_AGE_MS = 60 * 60 * 1000

type RecoveryMarker = {
  labId: string
  activeTerminal?: string
  savedAt: number
}

function readRecoveryMarker(labId: string): RecoveryMarker | null {
  try {
    const marker = JSON.parse(sessionStorage.getItem(RECOVERY_KEY) || "null") as RecoveryMarker | null
    const age = marker ? Date.now() - marker.savedAt : -1
    return marker?.labId === labId && Number.isFinite(marker.savedAt) && age >= 0 && age < RECOVERY_MAX_AGE_MS ? marker : null
  } catch {
    return null
  }
}

function clearRecoveryMarker() {
  try {
    sessionStorage.removeItem(RECOVERY_KEY)
  } catch {
    // Storage can be unavailable in private browsing; the server session remains authoritative.
  }
}

export default function Workspace() {
  const params = useParams()
  const labId = params.labId || ""
  const queryClient = useQueryClient()
  const [, setLocation] = useLocation()
  
  // Data hooks
  const { data: lab, isLoading: labLoading, error: labError } = useGetLab(labId, {
    query: { enabled: !!labId, queryKey: getGetLabQueryKey(labId) }
  })
  
  const { data: session, isLoading: sessionLoading, error: sessionFetchError } = useGetLabSession(labId, {
    query: { 
      enabled: !!labId, 
      queryKey: getGetLabSessionQueryKey(labId),
      refetchInterval: (query) => {
        const status = query.state.data?.status
        return (status === 'starting' || status === 'stopped') ? 2000 : false
      }
    }
  })

  // Mutations
  const startSession = useStartLabSession({
    mutation: {
      onSuccess: (data) => {
        queryClient.setQueryData(getGetLabSessionQueryKey(labId), data)
      }
    }
  })
  
  const stopSession = useStopLabSession({
    mutation: {
      onSuccess: () => {
        queryClient.setQueryData(getGetLabSessionQueryKey(labId), (old: Record<string, unknown> | null | undefined) => 
          old ? { ...old, status: 'stopped' } : null
        )
        queryClient.invalidateQueries({ queryKey: getGetLabSessionQueryKey(labId) })
      }
    }
  })
  
  const resetSession = useResetLabSession({
    mutation: {
      onSuccess: (data) => {
        queryClient.setQueryData(getGetLabSessionQueryKey(labId), data)
        setVerifyResult(null)
      }
    }
  })

  const { data: progressList } = useListProgress()

  type VerifyResult = { passed: boolean; score: number; checks: { id: string; label?: string | null; passed: boolean; message: string }[] }

  const verifyLab = useVerifyLab()
  const { toast } = useToast()
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null)
  const [myRating, setMyRating] = useState<string | null>(null)
  const [recoveryAvailable, setRecoveryAvailable] = useState(() => !!readRecoveryMarker(labId))
  const [reconnectKey, setReconnectKey] = useState(0)
  const [showPartyPopper, setShowPartyPopper] = useState(false)
  const [activeTerminal, setActiveTerminal] = useState<string>("")

  const submitRating = async (rating: string) => {
    setMyRating(rating)
    await fetch(`${basePath}/api/labs/${labId}/rating`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ rating }),
    }).catch(() => {})
  }

  // Load any previously submitted rating when the lab is already passed.
  // AbortController prevents a stale response for a previous lab from
  // overwriting the rating of the current lab when labId changes mid-flight.
  useEffect(() => {
    setMyRating(null)
    if (!labId || !verifyResult?.passed) return
    const controller = new AbortController()
    fetch(`${basePath}/api/labs/${labId}/rating`, { credentials: "include", signal: controller.signal })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.mine) setMyRating(d.mine) })
      .catch(() => {})
    return () => controller.abort()
  }, [labId, verifyResult?.passed])

  useEffect(() => {
    if (!showPartyPopper) return
    const timer = setTimeout(() => setShowPartyPopper(false), 1200)
    return () => clearTimeout(timer)
  }, [showPartyPopper])

  // Seed verifyResult from stored lastResults when progress loads or lab changes.
  // Compute score from lastResults directly so it matches the checks shown —
  // bestScore may be from a different (better) attempt than lastResults.
  useEffect(() => {
    const entry = progressList?.find((p) => p.labId === labId)
    if (entry?.lastResults?.length) {
      const checks = entry.lastResults as { passed: boolean }[]
      const score = Math.round((checks.filter(c => c.passed).length / checks.length) * 100)
      setVerifyResult({
        passed: entry.status === "passed",
        score,
        checks: entry.lastResults,
      })
    } else {
      setVerifyResult(null)
    }
  }, [progressList, labId])

  // Auto-close on 100% completion (only triggered by a fresh verify, not seeded history)
  const [closeCountdown, setCloseCountdown] = useState<number | null>(null)

  useEffect(() => {
    if (closeCountdown === null) return
    if (closeCountdown === 0) {
      setLocation(lab?.track ? `/dashboard?track=${encodeURIComponent(lab.track)}` : '/dashboard')
      return
    }
    const timer = setTimeout(() => setCloseCountdown(c => (c ?? 1) - 1), 1000)
    return () => clearTimeout(timer)
  }, [closeCountdown, setLocation, lab?.track])

  // Leave-confirm modal state (replaces window.confirm for back/nav guards)
  const [leaveConfirm, setLeaveConfirm] = useState<{ onConfirm: () => void; onCancel?: () => void } | null>(null)
  // Reset-confirm modal state
  const [resetConfirm, setResetConfirm] = useState(false)
  // Report-an-issue modal state
  const [issueModalOpen, setIssueModalOpen] = useState(false)
  const [issueType, setIssueType] = useState<"broken_step" | "confusing_hint" | "verification_bug" | "environment" | "other">("broken_step")
  const [issueDetails, setIssueDetails] = useState("")
  const [issueSubmitting, setIssueSubmitting] = useState(false)

  const submitIssueReport = async () => {
    const trimmed = issueDetails.trim()
    if (trimmed.length < 10) {
      toast({
        title: "Add a bit more detail",
        description: "Please describe the issue in at least 10 characters.",
        variant: "destructive",
      })
      return
    }
    setIssueSubmitting(true)
    try {
      const res = await fetch(`${basePath}/api/labs/${encodeURIComponent(labId)}/issues`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ issueType, details: trimmed }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? "Could not submit issue report")
      setIssueModalOpen(false)
      setIssueDetails("")
      setIssueType("broken_step")
      toast({
        title: "Issue reported",
        description: "Thanks — an administrator will review your report.",
      })
    } catch (err) {
      toast({
        title: "Could not send report",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      })
    } finally {
      setIssueSubmitting(false)
    }
  }

  // Derived state — declared early so useEffects below can reference them without TDZ errors
  const isRunning = session?.status === 'running'
  const isStarting = sessionLoading || session?.status === 'starting' || startSession.isPending || resetSession.isPending
  const sessionError = session?.status === 'error'
  const provisioningActive = session?.status === 'starting' || startSession.isPending || resetSession.isPending
  const [provisioningSecs, setProvisioningSecs] = useState(0)

  useEffect(() => {
    if (isRunning && labId && activeTerminal) {
      try {
        sessionStorage.setItem(RECOVERY_KEY, JSON.stringify({
          labId,
          activeTerminal,
          savedAt: Date.now(),
        }))
      } catch {
        // Storage can be unavailable; the server session remains authoritative.
      }
    } else if (session?.status && session.status !== "starting") {
      clearRecoveryMarker()
      setRecoveryAvailable(false)
    }
  }, [activeTerminal, isRunning, labId, session?.status])

  useEffect(() => {
    if (!provisioningActive) {
      setProvisioningSecs(0)
      return
    }

    setProvisioningSecs(0)
    const timer = setInterval(() => setProvisioningSecs(seconds => seconds + 1), 1000)
    return () => clearInterval(timer)
  }, [provisioningActive])

  // Provisioning has no server-side percentage, so show honest elapsed
  // progress toward the normal 30-second startup window instead of a fixed
  // half-width bar. It stops short of 100% until the session is actually ready.
  const provisioningProgress = Math.min(92, 12 + (provisioningSecs / 30) * 80)
  const provisioningStage =
    provisioningSecs < 4 ? { label: "Preparing your lab", detail: "Checking the lab definition and reserving your workspace." } :
    provisioningSecs < 14 ? { label: "Starting the sandbox", detail: "Launching your isolated Linux container and network." } :
    provisioningSecs < 28 ? { label: "Configuring the environment", detail: "Applying setup files and waiting for services to become ready." } :
    { label: "Finishing startup", detail: "This is taking a little longer than usual, but the sandbox can still recover safely." }

  const friendlySessionError = (message: string | null | undefined) => {
    const raw = (message ?? "").toLowerCase()
    if (raw.includes("up to") && raw.includes("sandboxes")) {
      return { title: "Sandbox limit reached", detail: "You already have two active sandboxes. Stop one of them, then try again." }
    }
    if (raw.includes("timeout") || raw.includes("timed out")) {
      return { title: "Sandbox startup took too long", detail: "Your work was not lost. Try starting again; if it keeps happening, wait a minute and retry." }
    }
    if (raw.includes("image") || raw.includes("docker") || raw.includes("container")) {
      return { title: "Sandbox could not start", detail: "The lab environment could not be prepared. Retry once, and contact an administrator if it continues." }
    }
    return { title: "Sandbox could not start", detail: message || "Try again to start a fresh sandbox. Your previous lab progress is safe." }
  }

  // UI service readiness polling (for labs with embedded UIs like Jenkins)
  const [uiReady, setUiReady] = useState(false)
  const [uiWaitSecs, setUiWaitSecs] = useState(0)
  const uiPollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const uiTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Jenkins requires its configured URL prefix even for the initial
  // readiness request. Keep the fallback here for older cached lab records
  // that have uiPort but predate the uiPath field.
  const uiPath: string = (lab as any)?.uiPath ?? ((lab as any)?.uiPort ? "/jenkins/" : "")
  // Anonymous dashboard reads are disabled by the Jenkins lab security
  // strategy, but the login page is intentionally public. Start there so
  // readiness does not mistake Jenkins' expected 403 for a boot failure.
  const uiEntryPath = uiPath.startsWith("/jenkins/")
    ? `${uiPath.replace(/\/$/, "")}/login`
    : uiPath
  const hasUi = !!(lab as any)?.uiPort

  useEffect(() => {
    // Clear polling when lab changes or session stops
    return () => {
      if (uiPollRef.current) clearInterval(uiPollRef.current)
      if (uiTimerRef.current) clearInterval(uiTimerRef.current)
    }
  }, [labId])

  useEffect(() => {
    if (!isRunning || !hasUi || uiReady) return

    setUiWaitSecs(0)

    // Tick seconds elapsed
    uiTimerRef.current = setInterval(() => setUiWaitSecs(s => s + 1), 1000)

    // Poll the proxy until Jenkins (or other service) returns HTML
    uiPollRef.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/labs/${labId}/ui${uiEntryPath}`, { method: "GET" })
        const ct = res.headers.get("content-type") ?? ""
        if (res.ok && ct.includes("text/html")) {
          setUiReady(true)
          clearInterval(uiPollRef.current!)
          clearInterval(uiTimerRef.current!)
        }
      } catch {
        // still booting
      }
    }, 3000)

    return () => {
      clearInterval(uiPollRef.current!)
      clearInterval(uiTimerRef.current!)
    }
  }, [isRunning, hasUi, uiReady, labId, uiEntryPath])

  // Reset readiness when session stops or lab changes
  useEffect(() => {
    if (!isRunning) setUiReady(false)
  }, [isRunning])

  useEffect(() => { setUiReady(false) }, [labId])

  // Hints state
  const [hintsRevealed, setHintsRevealed] = useState(0)
  const [hintsOpen, setHintsOpen] = useState(false)

  // Steps state — revealed one at a time, like hints, so the guide can't be
  // skimmed as an answer key
  const [stepsRevealed, setStepsRevealed] = useState(0)

  // Reset when lab changes
  useEffect(() => {
    autoStartedRef.current = false   // allow auto-boot for the new lab
    setHintsRevealed(0)
    setHintsOpen(false)
    setStepsRevealed(0)
    setVerifyResult(null)
    setCloseCountdown(null)
    setActiveTerminal("")             // force terminal re-selection for new lab
    setRecoveryAvailable(!!readRecoveryMarker(labId))
  }, [labId])

  // Auto-boot the sandbox the first time a student opens a lab — but only
  // when a session has genuinely never been created ('none'). If the
  // student explicitly stopped it before, respect that and require a
  // manual START — this must not override the START/STOP/RESET controls.
  const autoStartedRef = useRef(false)
  useEffect(() => {
    if (autoStartedRef.current) return
    if (!labId || sessionLoading) return
    if (session?.status !== 'none') return
    autoStartedRef.current = true
    startSession.mutate({ labId })
  }, [labId, sessionLoading, session?.status, startSession])

  const isRunningRef = useRef(isRunning)
  isRunningRef.current = isRunning

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!isRunningRef.current) return
      e.preventDefault()
      e.returnValue = ""
    }
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => window.removeEventListener("beforeunload", handleBeforeUnload)
  }, [])

  const sentinelPushedRef = useRef(false)
  const allowNextPopRef = useRef(false)

  useEffect(() => {
    if (isRunning && !sentinelPushedRef.current) {
      window.history.pushState({ labGuard: true }, "", window.location.href)
      sentinelPushedRef.current = true
    }
  }, [isRunning])

  useEffect(() => {
    const handlePopState = () => {
      if (allowNextPopRef.current) {
        allowNextPopRef.current = false
        sentinelPushedRef.current = false
        return
      }
      if (!isRunningRef.current) return

      // The sentinel was just popped — we're now sitting on the real /lab/X
      // entry, one step above /previous-page in the stack.
      // Do NOT push the sentinel back yet: doing so would cost an extra hop,
      // meaning window.history.back() on confirm would land back on /lab/X
      // instead of /previous-page.
      // Instead: on confirm call back() once (goes to /previous-page ✓).
      //          on cancel push the sentinel back to restore the guard.
      setLeaveConfirm({
        onConfirm: () => {
          allowNextPopRef.current = true
          window.history.back()
        },
        onCancel: () => {
          window.history.pushState({ labGuard: true }, "", window.location.href)
        },
      })
    }

    window.addEventListener("popstate", handlePopState)
    return () => window.removeEventListener("popstate", handlePopState)
  }, [])

  const handleCatalogClick = useCallback((e: MouseEvent) => {
    if (!isRunning) return
    e.preventDefault()
    const url = new URL((e.currentTarget as HTMLAnchorElement).href)
    const path = url.pathname + url.search
    setLeaveConfirm({ onConfirm: () => setLocation(path) })
  }, [isRunning, setLocation])

  const handleStart = () => startSession.mutate({ labId })
  const handleStop = () => {
    clearRecoveryMarker()
    setRecoveryAvailable(false)
    stopSession.mutate({ labId })
  }
  const handleReset = () => setResetConfirm(true)
  const handleReconnect = () => {
    setRecoveryAvailable(false)
    setReconnectKey(key => key + 1)
  }
  
  const handleVerify = () => {
    setCloseCountdown(null)   // cancel any running auto-close from a prior verify
    verifyLab.mutate({ labId }, {
      onSuccess: (res) => {
        setVerifyResult(res)
        if (!res.passed) setMyRating(null)
        if (res.passed) {
          clearRecoveryMarker()
          setRecoveryAvailable(false)
          queryClient.setQueryData(getGetLabSessionQueryKey(labId), (old: Record<string, unknown> | null | undefined) =>
            old ? { ...old, status: "stopped" } : old,
          )
          queryClient.invalidateQueries({ queryKey: getGetLabSessionQueryKey(labId) })
          setShowPartyPopper(true)
          setCloseCountdown(5)
        }
      },
      onError: (err: any) => {
        const msg = err?.response?.data?.error ?? err?.message ?? "Verification failed. Please try again."
        toast({
          title: "Verification failed",
          description: msg,
          variant: "destructive",
        })
      }
    })
  }

  useMeta(lab?.title ? `${lab.title} | DevLabMaster` : "DevOps Lab Workspace | DevLabMaster", lab?.summary ?? undefined, { indexable: false })
  useEffect(() => {
    if (!activeTerminal) {
      const saved = readRecoveryMarker(labId)?.activeTerminal
      const availableTerminals = [...(lab?.terminals ?? []), (lab as any)?.uiPort ? "__ui__" : ""]
      if (saved && availableTerminals.includes(saved)) {
        setActiveTerminal(saved)
        return
      }
      if (lab?.track === "jenkins" && (lab as any)?.uiPort) {
        setActiveTerminal("__ui__")
      } else if (lab?.terminals?.length) {
        setActiveTerminal(lab.terminals[0])
      } else if ((lab as any)?.uiPort) {
        setActiveTerminal("__ui__")
      }
    }
  }, [lab, activeTerminal])

  const hints = (lab as any)?.hints as string[] | undefined
  const totalHints = hints?.length ?? 0

  const { mainInstructions, stepsMarkdown } = useMemo(() => {
    const text = lab?.instructions || ""
    const lines = text.split("\n")
    const headingRe = /^ {0,3}##\s+(.*)$/
    const stepsHeadingRe = /^ {0,3}##\s+Steps\b/i

    let inFence = false
    let stepsStart = -1
    let stepsEnd = lines.length

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (/^\s*```/.test(line)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue

      if (stepsStart === -1) {
        if (stepsHeadingRe.test(line)) stepsStart = i
      } else if (headingRe.test(line)) {
        stepsEnd = i
        break
      }
    }

    if (stepsStart === -1) {
      return { mainInstructions: text, stepsMarkdown: null as string | null }
    }

    const before = lines.slice(0, stepsStart).join("\n").trim()
    const after = lines.slice(stepsEnd).join("\n").trim()
    return {
      mainInstructions: [before, after].filter(Boolean).join("\n\n"),
      stepsMarkdown: lines.slice(stepsStart, stepsEnd).join("\n").trim(),
    }
  }, [lab?.instructions])

  // Split the Steps markdown into individual numbered items so they can be
  // revealed one at a time (fence-aware — a "1." inside a code block must
  // not start a new step)
  const stepsList = useMemo(() => {
    if (!stepsMarkdown) return [] as string[]
    const lines = stepsMarkdown.split("\n")

    let start = 0
    if (/^\s*##\s+Steps\b/i.test(lines[0])) start = 1
    while (start < lines.length && lines[start].trim() === "") start++
    const body = lines.slice(start)

    const itemRe = /^\s*\d+\.\s/
    const items: string[] = []
    let current: string[] = []
    let inFence = false

    for (const line of body) {
      if (/^\s*```/.test(line)) inFence = !inFence
      if (!inFence && itemRe.test(line) && current.length > 0) {
        items.push(current.join("\n").trim())
        current = [line]
      } else {
        current.push(line)
      }
    }
    if (current.length > 0) {
      const joined = current.join("\n").trim()
      if (joined) items.push(joined)
    }
    return items
  }, [stepsMarkdown])

  const { data: authSession, isPending: authPending } = useSession()
  const { plan, hasSubscription, isLoading: planLoading } = usePlan()

  if (!authPending && !authSession?.user) return <Redirect to="/sign-in" />
  if (!authPending && !planLoading && authSession?.user && !hasSubscription) return <Redirect to="/choose-plan" />

  if (labLoading) {
    return (
      <div className="h-[100dvh] bg-background flex items-center justify-center">
        <div className="flex flex-col items-center gap-4 text-primary">
          <Loader2 className="w-12 h-12 animate-spin" />
          <p className="font-mono text-sm tracking-widest uppercase">Initializing Interface...</p>
        </div>
      </div>
    )
  }

  if (!authPending && !planLoading && PRO_TRACKS.has(lab?.track ?? "") && plan === "linux-starter") {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-transparent to-transparent pointer-events-none" />
        <div className="relative text-center max-w-md space-y-6">
          <div className="w-16 h-16 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7 text-primary" />
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-primary mb-2">DevOps Pro Required</p>
            <h2 className="text-2xl font-bold">This lab is locked</h2>
            <p className="text-sm text-muted-foreground mt-2 leading-relaxed">
              The <span className="font-semibold text-foreground capitalize">{lab?.track}</span> track is part of the DevOps Pro plan.
              Upgrade to access all labs across Docker, Terraform, Jenkins, and Git.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Link href={`${basePath}/checkout?plan=devops-pro`}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition-colors"
            >
              <Zap className="w-4 h-4" />
              Upgrade to DevOps Pro
            </Link>
            <Link href={`${basePath}/dashboard`}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg border border-border bg-card text-sm font-semibold hover:bg-muted/30 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Dashboard
            </Link>
          </div>
        </div>
      </div>
    )
  }

  if (labError || !lab) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <div className="text-center max-w-md border border-destructive/20 bg-destructive/5 p-8 rounded-xl backdrop-blur-sm">
          <AlertCircle className="w-12 h-12 text-destructive mx-auto mb-4" />
          <h2 className="text-xl font-bold mb-2">System Error: Lab Not Found</h2>
          <p className="text-muted-foreground mb-6 font-mono text-sm">The requested environment profile could not be loaded or doesn't exist.</p>
          <Link href="/" className="w-full inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-bold font-mono h-10 px-4 py-2 bg-primary text-primary-foreground hover:bg-primary/90 transition-all">
            <ArrowLeft className="w-4 h-4 mr-2" /> RETURN_TO_BASE
          </Link>
          {/* No lab data here (lab lookup failed), so we can't know its track — falls back to the catalog default. */}
        </div>
      </div>
    )
  }

  return (
    <div className="h-[100dvh] flex flex-col bg-background text-foreground overflow-hidden font-sans">
      {/* ── Control Bar (Header) ── */}
      <header className="min-h-14 shrink-0 border-b border-primary/20 bg-primary/[0.07] backdrop-blur-md flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 relative z-20">
        <div className="flex items-center min-w-0 space-x-3 sm:space-x-4">
          <Link
            href={`/dashboard?track=${encodeURIComponent(lab.track)}`}
            onClick={handleCatalogClick}
            className="min-h-11 text-muted-foreground hover:text-primary transition-colors flex items-center text-sm font-semibold tracking-wide"
            aria-label="Back to lab catalog"
          >
            <ArrowLeft className="w-4 h-4 mr-1.5" />
            BACK
          </Link>
          <div className="w-px h-5 bg-border/80" />
          <h1 className="font-bold flex items-center min-w-0 text-sm tracking-tight text-foreground">
            <Server className="w-4 h-4 mr-2 text-primary" />
            <span className="truncate">{lab.title}</span>
          </h1>
          <Badge variant="outline" className={cn(
            "ml-2 font-mono text-xs uppercase px-2 h-5 border",
            lab.difficulty === "advanced" ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20" : 
            lab.difficulty === "intermediate" ? "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20" : 
            "bg-cyan-500/10 text-cyan-700 dark:text-cyan-400 border-cyan-500/20"
          )}>
            {lab.difficulty}
          </Badge>
        </div>

        <div className="flex items-center max-w-full space-x-2 sm:space-x-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setIssueModalOpen(true)}
            className="min-h-10 h-10 text-xs px-2.5 font-semibold text-muted-foreground hover:text-amber-400 hover:bg-amber-500/10"
            aria-label="Report an issue"
          >
            <Flag className="w-3.5 h-3.5 sm:mr-1.5" />
            <span className="hidden sm:inline">Report an issue</span>
          </Button>
          <NotificationBell />
          {sessionLoading ? (
            <div className="flex items-center text-sm font-mono text-muted-foreground">
              <RefreshCw className="w-3.5 h-3.5 mr-2 animate-spin" /> PROBING...
            </div>
          ) : (
            <>
              {sessionFetchError && (
                <div className="flex items-center text-xs text-destructive bg-destructive/10 px-3 py-1.5 rounded-md border border-destructive/20 mr-2">
                  <AlertCircle className="w-4 h-4 mr-2" />
                  Couldn't check sandbox status — refresh to try again.
                </div>
              )}
              {sessionError && !sessionFetchError && (
                <div className="flex items-start text-xs text-destructive bg-destructive/10 px-3 py-1.5 rounded-md border border-destructive/20 mr-2 max-w-[min(32rem,55vw)]">
                  <AlertCircle className="w-4 h-4 mr-2 mt-0.5 shrink-0" />
                  <span>
                    <strong className="font-semibold">{friendlySessionError(session.errorMessage).title}</strong>
                    <span className="block text-destructive/80 mt-0.5">{friendlySessionError(session.errorMessage).detail}</span>
                  </span>
                </div>
              )}
              
              <div className="flex items-center bg-background border border-border/80 rounded-md p-1 shadow-inner">
                {/* Status Indicator */}
                <div className={cn(
                  "px-2 sm:px-3 py-1 text-xs font-mono font-bold rounded flex items-center gap-1.5",
                  isRunning ? "text-green-600 dark:text-primary bg-green-500/10 dark:bg-primary/10" : 
                  isStarting ? "text-yellow-600 dark:text-yellow-400 bg-yellow-400/10" : 
                  "text-muted-foreground"
                )} role="status" aria-live="polite">
                  {isStarting ? (
                    <><RefreshCw className="w-3.5 h-3.5 animate-spin"/> BOOTING</>
                  ) : isRunning ? (
                    <><Activity className="w-3.5 h-3.5"/> ACTIVE</>
                  ) : (
                    <><Square className="w-3.5 h-3.5"/> OFFLINE</>
                  )}
                </div>
                
                <div className="w-px h-5 bg-border/50 mx-1.5" />
                
                {/* Action Buttons */}
                <div className="flex items-center space-x-1">
                  {(!isRunning && !isStarting) && (
                    <Button variant="ghost" size="sm" className="min-h-10 h-10 text-xs px-3 font-semibold hover:bg-primary/20 hover:text-primary text-foreground" onClick={handleStart} disabled={startSession.isPending}>
                      <Play className="w-3.5 h-3.5 mr-1.5" /> START
                    </Button>
                  )}
                  
                  {isRunning && (
                    <>
                      <Button variant="ghost" size="sm" className="min-h-10 h-10 text-xs px-3 font-semibold hover:bg-destructive/20 hover:text-destructive text-muted-foreground" onClick={handleStop} disabled={stopSession.isPending}>
                        <Square className="w-3.5 h-3.5 mr-1.5" /> STOP
                      </Button>
                      <Button variant="ghost" size="sm" className="min-h-10 h-10 text-xs px-3 font-semibold hover:bg-yellow-500/20 hover:text-yellow-500 text-muted-foreground" onClick={handleReset} disabled={resetSession.isPending}>
                        <RotateCcw className="w-3.5 h-3.5 mr-1.5" /> RESET
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </header>

      {/* ── Main Workspace ── */}
      <main className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        
        {/* ── Left Panel: Instructions & Objectives ── */}
        <div className="w-full h-[48vh] md:h-auto md:w-[450px] shrink-0 border-b md:border-b-0 md:border-r border-border/50 bg-card/40 flex flex-col relative z-10 shadow-[0_4px_24px_rgba(0,0,0,0.2)] md:shadow-[4px_0_24px_rgba(0,0,0,0.2)]">
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 scrollbar-thin scroll-smooth">
            
            {/* Scenario Header */}
            <div className="mb-6 pb-4 border-b border-border/40">
              <div className="prose prose-sm max-w-none prose-p:text-foreground/80 prose-headings:text-foreground prose-strong:text-foreground prose-li:text-foreground/80 prose-a:text-primary prose-code:text-primary prose-code:bg-primary/10 prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded prose-ul:my-2 prose-li:my-0.5">
                <ReactMarkdown>{mainInstructions || "No instructions provided."}</ReactMarkdown>
              </div>
            </div>

            {/* ── Objectives (always visible — concrete deliverables, not hidden behind the steps reveal) ── */}
            {lab.objectives && lab.objectives.length > 0 && (
              <div className="mb-8">
                <h3 className="text-xs font-bold font-mono text-muted-foreground uppercase tracking-widest mb-3 flex items-center gap-2">
                  <Target className="w-4 h-4 text-primary" /> Learning Objectives
                </h3>
                <ul className="space-y-2 list-disc list-inside">
                  {lab.objectives.map((objective: string, i: number) => (
                    <li key={i} className="text-sm text-muted-foreground leading-relaxed">
                      {objective}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* ── Steps Panel — revealed one step at a time, like the hints below,
                 so it stays a nudge rather than a full answer key ── */}
            {stepsMarkdown && stepsList.length > 0 && (
              <div className="mb-8 rounded-xl border border-border/60 bg-background/50 overflow-hidden">
                <div className="px-4 pt-4 pb-2 flex items-center justify-between">
                  <h3 className="text-sm font-bold font-mono text-muted-foreground uppercase tracking-widest flex items-center gap-2">
                    <Target className="w-4 h-4 text-primary" /> Execution Steps
                  </h3>
                  {stepsRevealed > 0 && (
                    <span className="text-xs text-muted-foreground/60 font-mono">
                      [{stepsRevealed}/{stepsList.length} revealed]
                    </span>
                  )}
                </div>

                {stepsRevealed === 0 ? (
                  <button
                    onClick={() => setStepsRevealed(1)}
                    className="w-full group flex flex-col items-center justify-center gap-2 py-6 hover:bg-primary/5 transition-all duration-300"
                  >
                    <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center group-hover:bg-primary/20 group-hover:text-primary transition-colors">
                      <Eye className="w-5 h-5 text-muted-foreground group-hover:text-primary" />
                    </div>
                    <span className="text-sm font-semibold text-muted-foreground group-hover:text-primary">Reveal First Step</span>
                    <span className="text-xs font-mono text-muted-foreground/60">Only if you're stuck!</span>
                  </button>
                ) : (
                  <div className="px-4 pb-4 space-y-3">
                    {stepsList.slice(0, stepsRevealed).map((step, i) => (
                      <div
                        key={i}
                        className="execution-step-markdown p-3.5 rounded-lg bg-muted/30 border border-border/40 text-sm leading-relaxed animate-in fade-in slide-in-from-top-2 duration-300"
                      >
                        <ReactMarkdown>{step}</ReactMarkdown>
                      </div>
                    ))}

                    {stepsRevealed < stepsList.length ? (
                      <button
                        onClick={() => setStepsRevealed(n => n + 1)}
                        className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg border border-primary/30 text-primary text-xs font-bold font-mono hover:bg-primary/10 transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {`REVEAL_NEXT_STEP (${stepsList.length - stepsRevealed} left)`}
                      </button>
                    ) : (
                      <p className="text-center text-xs font-mono text-muted-foreground/40 py-2">
                        // EOF: ALL STEPS REVEALED
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ── Objectives Checklist ── */}
            {lab.tasks && lab.tasks.length > 0 && (
              <div className="mb-8">
                <h3 className="text-xs font-bold font-mono text-muted-foreground uppercase tracking-widest mb-3 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-primary" /> Verification Checklist
                </h3>

                <ul className="space-y-2.5">
                  {lab.tasks.map((task, i) => {
                    const taskResult = verifyResult?.checks?.find((c: any) => c.id === task.id)
                    const isVerified = !!taskResult
                    const isPassed = taskResult?.passed

                    return (
                      <li key={task.id} className={cn(
                        "flex items-start text-sm p-3.5 rounded-lg border transition-all duration-300",
                        isVerified
                          ? isPassed
                            ? "bg-green-500/10 border-green-500/30 shadow-[0_0_15px_rgba(34,197,94,0.1)]"
                            : "bg-red-500/10 border-red-500/30"
                          : "bg-background border-border/60"
                      )}>
                        <div className={cn(
                          "w-6 h-6 shrink-0 rounded-full flex items-center justify-center mr-3 mt-0.5 text-xs font-bold font-mono transition-colors",
                          isVerified
                            ? isPassed
                              ? "bg-green-500 text-black"
                              : "bg-red-500 text-white"
                            : "bg-muted text-muted-foreground"
                        )}>
                          {isVerified
                            ? isPassed
                              ? <CheckCircle2 className="w-3.5 h-3.5" />
                              : <XCircle className="w-3.5 h-3.5" />
                            : (i + 1)
                          }
                        </div>
                        <div className="flex-1 min-w-0">
                          <span className={cn(
                            "leading-snug",
                            isVerified
                              ? isPassed
                                ? "text-green-600 dark:text-green-300 font-medium"
                                : "text-red-600 dark:text-red-300 font-medium"
                              : "text-muted-foreground"
                          )}>
                            {task.description}
                          </span>
                          {isVerified && taskResult?.message && (
                            <div className={cn(
                              "text-xs mt-1.5 font-mono truncate",
                              isPassed ? "text-muted-foreground" : "text-red-400"
                            )}>
                              {">"} {taskResult.message}
                            </div>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}

            {/* ── Hints Panel ── */}
            {totalHints > 0 && (
              <div className="mt-8 rounded-xl border border-yellow-500/20 bg-yellow-500/5 overflow-hidden backdrop-blur-sm">
                <button
                  onClick={() => setHintsOpen(o => !o)}
                  className="w-full flex items-center gap-3 px-5 py-3.5 text-left hover:bg-yellow-500/10 transition-colors"
                >
                  <Lightbulb className="w-4 h-4 text-yellow-500 shrink-0" />
                  <span className="flex-1 text-sm font-bold text-yellow-500/90 font-mono">
                    HINTS_AVAILABLE
                    {hintsRevealed > 0 && (
                      <span className="ml-2 text-xs text-yellow-500/60 font-normal">
                        [{hintsRevealed}/{totalHints} unlocked]
                      </span>
                    )}
                  </span>
                  <ChevronDown className={cn("w-4 h-4 text-yellow-500/60 shrink-0 transition-transform duration-300", hintsOpen && "rotate-180")} />
                </button>

                {hintsOpen && (
                  <div className="px-5 pb-5 space-y-3">
                    {hintsRevealed > 0 && (
                      <div className="space-y-2">
                        {hints!.slice(0, hintsRevealed).map((hint, i) => (
                          <div
                            key={i}
                            className="flex gap-3 p-3.5 rounded-lg bg-yellow-500/10 dark:bg-black/40 border border-yellow-500/20 animate-in fade-in slide-in-from-top-2 duration-300"
                          >
                            <span className="shrink-0 text-yellow-500/50 text-xs font-mono mt-0.5">
                              {`>_`}
                            </span>
                            <p className="text-sm text-yellow-800 dark:text-yellow-200/80 leading-relaxed font-mono">
                              {hint}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}

                    {hintsRevealed < totalHints ? (
                      <button
                        onClick={() => setHintsRevealed(n => n + 1)}
                        className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg border border-yellow-500/30 text-yellow-500 text-xs font-bold font-mono hover:bg-yellow-500/10 transition-colors mt-2"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {hintsRevealed === 0
                          ? `DECRYPT_HINT (1 of ${totalHints})`
                          : `DECRYPT_NEXT_HINT (${totalHints - hintsRevealed} left)`
                        }
                      </button>
                    ) : (
                      <p className="text-center text-xs font-mono text-yellow-500/40 py-2">
                        // EOF: ALL HINTS REVEALED
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          
          {/* ── Action / Verify Panel ── */}
          <div className="p-5 border-t border-primary/20 bg-primary/[0.07] relative z-20">
            <Button 
              className={cn(
                "w-full h-12 font-bold font-mono tracking-wide text-sm transition-all duration-300 relative overflow-hidden group",
                verifyLab.isPending ? "bg-primary/80" : "bg-primary text-primary-foreground hover:bg-primary/90 shadow-[0_0_20px_rgba(var(--primary),0.3)] hover:shadow-[0_0_30px_rgba(var(--primary),0.5)]",
                showPartyPopper && "motion-safe:animate-[party-pop_1.2s_ease-out]"
              )}
              onClick={handleVerify}
              disabled={!isRunning || verifyLab.isPending}
            >
              {/* Button shine effect */}
              <div className="absolute inset-0 -translate-x-full group-hover:animate-[shimmer_1.5s_infinite] bg-gradient-to-r from-transparent via-white/20 to-transparent skew-x-12" />
              
              {verifyLab.isPending ? (
                <><RefreshCw className="w-4 h-4 mr-2 animate-spin" /> EXECUTING_TESTS...</>
              ) : (
                <>
                  {showPartyPopper ? <span className="mr-2 text-base motion-safe:animate-[party-pop-icon_1.2s_ease-out]">🎉</span> : <CheckCircle2 className="w-4 h-4 mr-2" />}
                  VERIFY_OBJECTIVES
                </>
              )}
              {showPartyPopper && (
                <span aria-hidden="true" className="pointer-events-none absolute inset-0 motion-safe:animate-[party-pop-confetti_1.2s_ease-out]">
                  🎊 ✨ 🎉 ✨ 🎊
                </span>
              )}
            </Button>
            
            {verifyResult?.passed && (
              <div className="mt-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
                <div>
                  <p className="text-xs text-muted-foreground mb-2">How difficult was this lab?</p>
                  <div className="flex gap-2">
                    {(["easy", "ok", "hard"] as const).map(r => (
                      <button
                        key={r}
                        onClick={() => submitRating(r)}
                        className={cn(
                          "px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                          myRating === r
                            ? r === "easy" ? "bg-green-500/20 border-green-500/50 text-green-400"
                            : r === "ok"   ? "bg-amber-500/20 border-amber-500/50 text-amber-400"
                            :                "bg-red-500/20 border-red-500/50 text-red-400"
                            : "border-border/40 text-muted-foreground hover:border-border/70 hover:text-foreground"
                        )}
                      >
                        {r === "easy" ? "Easy" : r === "ok" ? "Just right" : "Hard"}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ── Right Panel: Terminal ── */}
        <div className="flex-1 min-h-0 bg-terminal-bg flex flex-col relative">
          {recoveryAvailable && isRunning && (
            <div className="absolute top-2 left-2 right-2 z-40 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-background/95 px-3 py-2.5 shadow-lg backdrop-blur-md" role="status">
              <p className="text-xs text-foreground">
                Existing lab session found. Your container is still running.
              </p>
              <Button size="sm" className="min-h-10 h-10 text-xs font-bold" onClick={handleReconnect}>
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                RECONNECT TO EXISTING LAB
              </Button>
            </div>
          )}
          
          {/* Grid background effect for the terminal area */}
          <div className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.03)_1px,transparent_1px)] bg-[size:40px_40px] pointer-events-none opacity-20" />

          {!isRunning && !isStarting && (
            <div className="absolute inset-0 z-30 bg-terminal-bg/80 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center">
              <div className="w-24 h-24 rounded-full bg-muted/20 border border-border flex items-center justify-center mb-6 shadow-xl">
                <Terminal className="w-10 h-10 text-muted-foreground/60" />
              </div>
               <h2 className="text-2xl font-bold font-mono tracking-tight mb-3">{sessionError ? friendlySessionError(session?.errorMessage).title : "CONNECTION_OFFLINE"}</h2>
               <p className="text-muted-foreground max-w-sm mb-8 text-sm">
                 {sessionError ? friendlySessionError(session?.errorMessage).detail : "Start a sandbox to open your isolated Linux container environment."}
               </p>
              <Button 
                onClick={handleStart} 
                size="lg" 
                className="h-12 px-8 font-bold font-mono text-sm tracking-wide bg-primary text-primary-foreground hover:bg-primary/90 shadow-[0_0_20px_rgba(var(--primary),0.2)] hover:scale-[1.02] transition-all"
                disabled={startSession.isPending}
              >
                 <Play className="w-4 h-4 mr-2" /> {sessionError ? "TRY AGAIN" : "INITIALIZE_UPLINK"}
              </Button>
            </div>
          )}

          {isStarting && (
            <div className="absolute inset-0 z-30 bg-terminal-bg/80 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center">
              <RefreshCw className="w-16 h-16 text-primary opacity-80 mb-8 animate-spin" />
              <h2 className="text-2xl font-bold font-mono tracking-tight mb-3 text-primary">{provisioningStage.label}</h2>
              <p className="text-muted-foreground max-w-sm text-sm font-mono">{provisioningStage.detail}</p>
              <div
                className="w-72 h-1.5 bg-muted rounded-full mt-8 overflow-hidden"
                role="progressbar"
                aria-label="Environment provisioning progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(provisioningProgress)}
              >
                <div
                  className="h-full bg-primary rounded-full transition-[width] duration-1000 ease-linear"
                  style={{ width: `${provisioningProgress}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground/60 font-mono mt-4">
                 Elapsed time: {provisioningSecs}s · Typical startup: 10–30s
              </p>
            </div>
          )}

          {(lab.terminals && lab.terminals.length > 0) || (lab as any)?.uiPort ? (
            <Tabs 
              value={activeTerminal} 
              onValueChange={setActiveTerminal} 
              className="flex-1 flex flex-col w-full h-full relative z-20"
            >
              {/* Terminal Tabs Header */}
              <div className="bg-terminal-tab border-b border-border/40 pt-2 px-3 shrink-0 flex justify-between items-end">
                <TabsList className="bg-transparent border-none w-full justify-start h-auto min-h-11 p-0 space-x-1.5 overflow-x-auto">
                  {lab.terminals?.map(term => (
                    <TabsTrigger 
                      key={term} 
                      value={term}
                      className="min-h-11 shrink-0 data-[state=active]:bg-terminal-bg data-[state=active]:text-primary data-[state=active]:border-primary/50 rounded-none rounded-t-lg px-4 sm:px-5 py-2.5 text-[13px] font-mono font-bold tracking-wide border border-transparent border-b-0 transition-all opacity-70 data-[state=active]:opacity-100 flex items-center"
                    >
                      <Terminal className="w-3.5 h-3.5 mr-2 opacity-70" />
                      {term}
                      {activeTerminal === term && (
                        <div className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse ml-3" />
                      )}
                    </TabsTrigger>
                  ))}
                  {(lab as any)?.uiPort && (
                    <TabsTrigger
                      value="__ui__"
                      className="min-h-11 shrink-0 data-[state=active]:bg-terminal-bg data-[state=active]:text-primary data-[state=active]:border-primary/50 rounded-none rounded-t-lg px-4 sm:px-5 py-2.5 text-[13px] font-mono font-bold tracking-wide border border-transparent border-b-0 transition-all opacity-70 data-[state=active]:opacity-100 flex items-center"
                    >
                      <Monitor className="w-3.5 h-3.5 mr-2 opacity-70" />
                      UI
                      {activeTerminal === "__ui__" && (
                        <div className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse ml-3" />
                      )}
                    </TabsTrigger>
                  )}
                </TabsList>
                
                {isRunning && (
                  <div className="pb-2.5 pr-2 hidden md:block text-xs font-mono text-muted-foreground/60 flex items-center gap-2">
                    <span>CONNECTED</span>
                    <span className="w-2 h-2 rounded-full bg-primary animate-pulse inline-block" />
                  </div>
                )}
              </div>
              
              {/* Terminal Body */}
              <div className="flex-1 relative bg-terminal-bg">
                {lab.terminals?.map(term => (
                  <TabsContent 
                    key={term} 
                    value={term}
                    className="absolute inset-0 m-0 border-none rounded-none focus-visible:ring-0 focus-visible:outline-none p-4"
                    forceMount
                  >
                    <div className={cn(
                      "h-full w-full rounded-md border border-border/20 overflow-hidden shadow-[inset_0_0_20px_rgba(0,0,0,0.5)]",
                      activeTerminal === term ? "block" : "hidden"
                    )}>
                      {isRunning && (
                        <TerminalComponent
                          key={session?.startedAt ?? session?.createdAt ?? term}
                          labId={labId} 
                          terminalName={term} 
                          reconnectKey={reconnectKey}
                          className="h-full w-full bg-transparent" 
                        />
                      )}
                    </div>
                  </TabsContent>
                ))}
                {(lab as any)?.uiPort && (
                  <TabsContent
                    value="__ui__"
                    className="absolute inset-0 m-0 border-none rounded-none focus-visible:ring-0 focus-visible:outline-none"
                    forceMount
                  >
                    <div className={cn("h-full w-full", activeTerminal === "__ui__" ? "flex" : "hidden", "flex-col")}>
                      {isRunning && uiReady ? (
                        <iframe
                          src={`/api/labs/${labId}/ui${uiEntryPath}`}
                          className="w-full h-full border-none"
                          title={`${lab.title} interactive UI`}
                        />
                      ) : isRunning ? (
                        <div className="flex flex-col items-center justify-center h-full gap-4 text-muted-foreground/70 font-mono text-sm">
                          <Loader2 className="w-8 h-8 animate-spin text-primary/60" />
                          <p className="text-primary/80 font-bold">Service is starting up…</p>
                          <p className="text-xs opacity-60">{uiWaitSecs}s elapsed — checking every 3s</p>
                          <p className="text-xs opacity-40 max-w-xs text-center">Jenkins typically takes 60–90 seconds on first boot. This page will load automatically.</p>
                        </div>
                      ) : (
                        <div className="flex items-center justify-center h-full text-muted-foreground/60 font-mono text-sm">
                          <p>{`>_ START_LAB_TO_ACCESS_UI`}</p>
                        </div>
                      )}
                    </div>
                  </TabsContent>
                )}
              </div>
            </Tabs>
          ) : (
            <div className="flex-1 flex items-center justify-center text-muted-foreground/60 font-mono text-sm border-t border-border/20">
              <p>{`>_ NO_TERMINAL_TARGETS_DEFINED`}</p>
            </div>
          )}
        </div>
      </main>

      {/* ── Completion toast (bottom-right) ── */}
      {closeCountdown !== null && (
        <div className="fixed bottom-6 right-6 z-50 animate-in fade-in slide-in-from-bottom-4 duration-300 w-80">
          <div className="relative rounded-xl border border-green-500/40 bg-card dark:bg-[#0d0d0d] p-5 shadow-[0_0_40px_rgba(34,197,94,0.2)] overflow-hidden">
            {/* Glow blob */}
            <div className="absolute top-0 right-0 w-24 h-24 bg-green-500/10 blur-[30px] -mr-6 -mt-6 rounded-full pointer-events-none" />

            {/* Header */}
            <div className="relative flex items-center gap-3 mb-3">
              <div className="w-9 h-9 rounded-full bg-green-500/15 border border-green-500/30 flex items-center justify-center shadow-[0_0_15px_rgba(34,197,94,0.25)] shrink-0">
                <Trophy className="w-4 h-4 text-green-600 dark:text-green-400" />
              </div>
              <div>
                <p className="font-mono text-xs tracking-[0.25em] uppercase text-green-700/80 dark:text-green-500/60 leading-none mb-1">Mission Complete</p>
                <p className="font-mono font-bold text-base text-green-700 dark:text-green-400 leading-none">Lab Completed!</p>
              </div>
            </div>

            {/* Message */}
            <p className="relative font-mono text-xs text-muted-foreground/60 mb-4">
              Returning to lab list in{" "}
              <span className="text-green-700 dark:text-green-400 font-bold tabular-nums">{closeCountdown}</span>{" "}
              second{closeCountdown !== 1 ? "s" : ""}. Take a moment to review your work.
            </p>

            {/* Progress bar (drains left-to-right over 15 s) */}
            <div className="relative h-[3px] rounded-full bg-green-500/20 overflow-hidden mb-4">
              <div
                className="h-full rounded-full bg-green-500"
                style={{ width: `${((15 - closeCountdown) / 15) * 100}%`, transition: "width 1s linear" }}
              />
              </div>

            {/* Certificate nudge */}
            {lab?.track && (
              <Link
                href={`${basePath}/certificate/${lab.track}`}
                className="relative flex items-center gap-2 text-xs font-semibold text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300 transition-colors"
              >
                <Award className="w-3.5 h-3.5 shrink-0" />
                View track certificate
                <ExternalLink className="w-3 h-3 shrink-0" />
              </Link>
            )}
          </div>
        </div>
      )}

      {/* ── Reset confirmation modal ─────────────────────────────────────── */}
      {resetConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="bg-card border border-border rounded-xl shadow-2xl w-full max-w-sm mx-4 p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="shrink-0 rounded-full bg-red-500/15 p-2">
                <RotateCcw className="w-5 h-5 text-red-400" />
              </div>
              <div>
                <h2 className="font-semibold text-base">Reset sandbox?</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  All changes will be lost and the environment will be rebuilt from scratch.{" "}
                  <span className="text-red-400 font-medium">This cannot be undone.</span>
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={() => setResetConfirm(false)}
                className="px-4 py-2 text-sm rounded-lg border border-border hover:bg-muted/50 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  clearRecoveryMarker()
                  setRecoveryAvailable(false)
                  setResetConfirm(false)
                  resetSession.mutate({ labId })
                }}
                className="px-4 py-2 text-sm rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium transition-colors"
              >
                Reset
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Report an issue modal ────────────────────────────────────────── */}
      {issueModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="bg-card border border-border rounded-xl shadow-2xl w-full max-w-md mx-4 p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="shrink-0 rounded-full bg-amber-500/15 p-2">
                <Flag className="w-5 h-5 text-amber-400" />
              </div>
              <div className="min-w-0">
                <h2 className="font-semibold text-base">Report an issue</h2>
                <p className="text-xs text-muted-foreground mt-0.5 truncate">
                  Lab: <span className="font-mono text-foreground/80">{lab.id}</span>
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-muted-foreground">Issue type</span>
                <select
                  value={issueType}
                  onChange={(e) => setIssueType(e.target.value as typeof issueType)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                >
                  <option value="broken_step">Broken step or command</option>
                  <option value="confusing_hint">Confusing instruction or hint</option>
                  <option value="verification_bug">Verification check bug</option>
                  <option value="environment">Sandbox environment problem</option>
                  <option value="other">Other</option>
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-muted-foreground">What happened?</span>
                <textarea
                  rows={4}
                  maxLength={2000}
                  value={issueDetails}
                  onChange={(e) => setIssueDetails(e.target.value)}
                  placeholder="Share the step, command output, or hint that seemed wrong…"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
                <span className="block text-[11px] text-muted-foreground text-right">
                  {issueDetails.trim().length}/2000
                </span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIssueModalOpen(false)}
                disabled={issueSubmitting}
                className="px-4 py-2 text-sm rounded-lg border border-border hover:bg-muted/50 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submitIssueReport}
                disabled={issueSubmitting || issueDetails.trim().length < 10}
                className="px-4 py-2 text-sm rounded-lg bg-primary text-primary-foreground font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity inline-flex items-center gap-1.5"
              >
                {issueSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Submit report
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Leave confirmation modal (replaces browser window.confirm) ───── */}
      {leaveConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="bg-card border border-border rounded-xl shadow-2xl w-full max-w-sm mx-4 p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="shrink-0 rounded-full bg-amber-500/15 p-2">
                <Activity className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <h2 className="font-semibold text-base">Sandbox is still running</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Leaving will keep it running in the background. Any unsaved terminal output will be lost.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={() => { leaveConfirm.onCancel?.(); setLeaveConfirm(null) }}
                className="px-4 py-2 text-sm rounded-lg border border-border hover:bg-muted/50 transition-colors"
              >
                Stay
              </button>
              <button
                onClick={() => { setLeaveConfirm(null); leaveConfirm.onConfirm() }}
                className="px-4 py-2 text-sm rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-medium transition-colors"
              >
                Leave anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
