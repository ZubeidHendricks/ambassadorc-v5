import { useCallback, useEffect, useRef, useState } from 'react'

const SESSION_KEY = 'cortex-intro-seen-v1'

export function shouldShowCortexIntro() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false
  try { return sessionStorage.getItem(SESSION_KEY) !== 'yes' } catch { return true }
}

export function CortexIntro({ onComplete }: { onComplete: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const skip = useRef<HTMLButtonElement>(null)
  const [muted, setMuted] = useState(true)
  const [progress, setProgress] = useState(0)
  const finish = useCallback(() => {
    try { sessionStorage.setItem(SESSION_KEY, 'yes') } catch { /* Storage is optional. */ }
    onComplete()
  }, [onComplete])

  useEffect(() => {
    skip.current?.focus()
    const timeout = window.setTimeout(finish, 10000)
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const changed = () => { if (motion.matches) finish() }
    const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') finish() }
    motion.addEventListener('change', changed)
    window.addEventListener('keydown', keydown)
    if (motion.matches) finish()
    else void video.current?.play().catch(finish)
    return () => {
      window.clearTimeout(timeout)
      motion.removeEventListener('change', changed)
      window.removeEventListener('keydown', keydown)
    }
  }, [finish])

  return (
    <main className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-white text-[#071c39]" aria-label="Cortex startup">
      <video ref={video} autoPlay muted={muted} playsInline preload="auto"
        className="max-h-[72vh] w-full max-w-4xl object-contain"
        aria-label="Cortex animated logo" onEnded={finish} onError={finish}
        onTimeUpdate={(event) => {
          const { currentTime, duration } = event.currentTarget
          if (duration > 0) setProgress(Math.min(100, currentTime / duration * 100))
        }}>
        <source src="/cortex/intro.mp4" type="video/mp4" />
      </video>
      <div className="mt-5 w-48 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
        <div className="h-0.5 bg-cyan-500" style={{ width: `${progress}%` }} />
      </div>
      <p className="mt-4 text-[10px] font-semibold uppercase tracking-[0.3em] text-slate-500">Welcome to Cortex</p>
      <div className="absolute bottom-8 flex items-center gap-6 text-sm">
        <button type="button" aria-pressed={!muted} onClick={() => setMuted(!muted)}
          className="rounded px-3 py-2 text-slate-600 focus-visible:outline-2 focus-visible:outline-cyan-600">
          {muted ? 'Enable sound' : 'Mute sound'}
        </button>
        <button ref={skip} type="button" onClick={finish}
          className="rounded-full border border-slate-200 px-5 py-2 font-semibold hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-cyan-600">
          Skip to sign in →
        </button>
      </div>
    </main>
  )
}