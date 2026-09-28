import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Archive, ChevronDown, PanelRight, Plus, Send } from 'lucide-react'
import type { ConversationTurn, RegisterAiMode } from '@/lib/api'
import { RegisterArtifactsPanel } from './RegisterArtifactsPanel'
import { RegisterConversationTurn } from './RegisterConversationTurn'

export interface RegisterChatWorkspaceProps {
  question: string
  onQuestionChange: (value: string) => void
  mode: RegisterAiMode
  onModeChange: (value: RegisterAiMode) => void
  turns: Array<{ question: string; turn: ConversationTurn }>
  conversationId?: string
  error: string
  errorRetryable: boolean
  loading: boolean
  resetting: boolean
  onSubmit: () => void
  onReset: () => void
  onClarification: (suggestion: string, originalQuestion: string) => void
}

const modes: Array<{ value: RegisterAiMode; label: string }> = [
  { value: 'AUTO', label: 'Auto' },
  { value: 'REGISTER_ANALYST', label: 'Register analyst' },
  { value: 'RECORD_RESEARCHER', label: 'Record researcher' },
  { value: 'DATA_QUALITY', label: 'Data quality' },
]

const starters = [
  'Count retained rows by product across both registers',
  'Total and average GRPREMIUM by register',
  'Compare monthly source statuses from January to March 2026 across both registers',
  'Count missing and duplicate ID flags',
]

function turnKey(turn: ConversationTurn) {
  return `${turn.conversationId}:${turn.turn}`
}

export default function RegisterChatWorkspace(props: RegisterChatWorkspaceProps) {
  const {
    question,
    onQuestionChange,
    mode,
    onModeChange,
    turns,
    conversationId,
    error,
    errorRetryable,
    loading,
    resetting,
    onSubmit,
    onReset,
    onClarification,
  } = props
  const [desktop, setDesktop] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches)
  const [panelOpen, setPanelOpen] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches)
  const [selectedTurnKey, setSelectedTurnKey] = useState<string>()
  const feedEndRef = useRef<HTMLDivElement>(null)
  const previousAnswerKey = useRef('')
  const artifactReturnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)')
    const update = () => {
      setDesktop(media.matches)
      setPanelOpen(media.matches)
    }
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const validAnsweredTurns = useMemo(
    () => turns.filter(({ turn }) => {
      const belongsToConversation = !conversationId || turn.conversationId === conversationId
      const hasNotExpired = new Date(turn.expiresAt).getTime() > Date.now()
      return Boolean(turn.result) && belongsToConversation && hasNotExpired
    }),
    [conversationId, turns],
  )
  const latestAnswered = validAnsweredTurns.at(-1)
  const latestAnswerKey = latestAnswered ? turnKey(latestAnswered.turn) : ''
  const selected = validAnsweredTurns.find(({ turn }) => turnKey(turn) === selectedTurnKey)
    ?? latestAnswered

  useEffect(() => {
    if (!latestAnswerKey) {
      previousAnswerKey.current = ''
      setSelectedTurnKey(undefined)
      return
    }
    if (latestAnswerKey !== previousAnswerKey.current) {
      previousAnswerKey.current = latestAnswerKey
      setSelectedTurnKey(latestAnswerKey)
      window.setTimeout(
        () => feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }),
        0,
      )
    }
  }, [latestAnswerKey])

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!loading && !resetting && question.trim().length >= 3) {
      onSubmit()
    }
  }

  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  function openArtifacts(key?: string) {
    if (document.activeElement instanceof HTMLElement) {
      artifactReturnFocusRef.current = document.activeElement
    }
    if (key) {
      setSelectedTurnKey(key)
    }
    setPanelOpen(true)
  }

  function closeArtifacts() {
    setPanelOpen(false)
    window.setTimeout(() => artifactReturnFocusRef.current?.focus(), 0)
  }

  return (
    <main className="flex h-[calc(100dvh-3.5rem)] min-h-[420px] min-w-0 flex-col overflow-hidden bg-[#f4f2ed] text-[#293535]">
      <header className="z-20 shrink-0 border-b border-[#dce1da] bg-[#f4f2ed]/95 px-4 py-3 backdrop-blur sm:px-7">
        <div className="mx-auto flex max-w-[1540px] items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#68736d]">
              Historical archive
            </p>
            <h1 className="truncate font-serif text-xl font-semibold tracking-tight text-[#233130]">
              Ask CORTEX
            </h1>
            <p className="text-xs text-[#52645b]">Historical retained registers only · read-only questions</p>
          </div>
          <div className="flex items-center gap-1 sm:gap-2">
            <Link
              to="/admin/master-registers"
              className="inline-flex items-center gap-2 rounded-lg px-2 py-2 text-sm font-medium text-[#435451] hover:bg-[#e5e9e1] sm:px-3"
              aria-label="Master Registers"
            >
              <Archive className="h-4 w-4" />
              <span className="hidden sm:inline">Master Registers</span>
            </Link>
            {conversationId && (
              <button
                type="button"
                onClick={onReset}
                disabled={loading || resetting}
                className="rounded-lg border border-[#cbd3ca] bg-[#fbfaf6] px-2 py-2 text-sm font-medium text-[#435451] transition hover:bg-[#e5e9e1] disabled:opacity-50 sm:px-3"
              >
                {resetting ? (
                  'Resetting…'
                ) : (
                  <>
                    <Plus className="mr-1 inline h-4 w-4" />
                    <span className="hidden sm:inline">New conversation</span>
                    <span className="sm:hidden">New</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => panelOpen ? closeArtifacts() : openArtifacts()}
              className="inline-flex items-center gap-2 rounded-lg border border-[#cbd3ca] bg-[#fbfaf6] px-2 py-2 text-sm font-medium text-[#435451]"
              aria-label={panelOpen ? 'Close evidence artifacts' : 'Open evidence artifacts'}
              aria-expanded={panelOpen}
            >
              <PanelRight className="h-4 w-4" />
              <span className="hidden sm:inline">Artifacts</span>
            </button>
          </div>
        </div>
      </header>

      <div className={`mx-auto grid min-h-0 w-full max-w-[1540px] flex-1 ${desktop && panelOpen ? 'lg:grid-cols-[minmax(0,1fr)_410px]' : 'grid-cols-1'}`}>
        <section className="flex min-h-0 min-w-0 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-7 sm:px-7">
          <div className="mx-auto max-w-3xl">
            {turns.length === 0 && (
              <section className="animate-fade-in py-10 sm:py-16">
                <p className="font-serif text-3xl leading-tight text-[#233130] sm:text-4xl">
                  What would you like to examine in the retained registers?
                </p>
                <p className="mt-4 max-w-xl text-sm leading-6 text-[#68736d]">
                  Ask precise questions about historical DATA rows. Results are locally calculated
                  evidence, not live policy, collection, sales or earnings status.
                </p>
                <div className="mt-9 flex flex-wrap gap-2">
                  {starters.map((starter) => (
                    <button
                      key={starter}
                      type="button"
                      disabled={loading || resetting}
                      onClick={() => onQuestionChange(starter)}
                      className="rounded-full border border-[#d6ddd4] bg-[#fbfaf6] px-3 py-2 text-left text-xs leading-4 text-[#435451] transition hover:border-[#9caaa1] hover:bg-[#e8ede5] disabled:opacity-50"
                    >
                      {starter}
                    </button>
                  ))}
                </div>
              </section>
            )}
            <div className="space-y-8">
              {turns.map(({ question: askedQuestion, turn }) => (
                <RegisterConversationTurn
                  key={`${turn.conversationId}-${turn.turn}`}
                  question={askedQuestion}
                  turn={turn}
                  disabled={loading || resetting}
                  onClarification={onClarification}
                  onOpenArtifacts={() => openArtifacts(turnKey(turn))}
                />
              ))}
              {loading && (
                <>
                  <div className="ml-auto max-w-[86%] rounded-2xl rounded-tr-sm bg-[#dce8df] px-4 py-3 text-sm leading-6 text-[#29413d]">
                    {question}
                  </div>
                  <div
                    aria-live="polite"
                    className="max-w-xl rounded-2xl border border-[#dce1da] bg-[#fbfaf6] px-5 py-4"
                  >
                    <div className="flex gap-2">
                      <i className="mt-1 h-2 w-2 animate-pulse rounded-full bg-[#8f9e91]" />
                      <p className="text-sm text-[#586762]">
                        Calculating permitted historical evidence…
                      </p>
                    </div>
                    <div className="mt-4 h-2 w-2/3 animate-pulse rounded bg-[#e1e6de]" />
                  </div>
                </>
              )}
              {error && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#dfcbb8] bg-[#f7eee4] p-4 text-sm text-[#70482e]"
                >
                  <span>{error}</span>
                  {question && errorRetryable && !loading && (
                    <button
                      type="button"
                      onClick={onSubmit}
                      className="rounded-md bg-[#e7d4bf] px-3 py-1.5 font-medium hover:bg-[#dec4aa]"
                    >
                      Retry question
                    </button>
                  )}
                </div>
              )}
              <div ref={feedEndRef} />
            </div>
          </div>
          </div>

      <form
        onSubmit={submit}
        className="z-20 shrink-0 bg-[#f4f2ed] px-4 pb-4 pt-3 sm:px-7"
      >
        <div className="mx-auto max-w-3xl rounded-2xl border border-[#cbd3ca] bg-[#fbfaf6] p-2 shadow-[0_12px_36px_rgba(48,65,59,0.12)]">
          <textarea
            value={question}
            onChange={(event) => onQuestionChange(event.target.value)}
            onKeyDown={onComposerKeyDown}
            disabled={loading || resetting}
            maxLength={1200}
            rows={2}
            placeholder="Ask about the retained historical data…"
            className="block w-full resize-none bg-transparent px-3 py-2 text-sm leading-6 text-[#293535] outline-none placeholder:text-[#87918b] disabled:opacity-50"
            aria-label="Historical archive question"
          />
          <div className="flex items-center justify-between gap-2 px-2 pb-1">
            <label className="relative flex items-center gap-1 text-xs text-[#68736d]">
              Mode
              <ChevronDown className="h-3 w-3" />
              <select
                value={mode}
                onChange={(event) => onModeChange(event.target.value as RegisterAiMode)}
                disabled={loading || resetting}
                className="absolute inset-0 cursor-pointer opacity-0"
                aria-label="Analysis mode"
              >
                {modes.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
              <span className="font-medium text-[#435451]">
                {modes.find((item) => item.value === mode)?.label}
              </span>
            </label>
            <div className="flex items-center gap-3">
              <span className="text-[11px] text-[#87918b]">{question.length}/1200</span>
              <button
                type="submit"
                disabled={loading || resetting || question.trim().length < 3}
                className="inline-flex items-center gap-2 rounded-xl bg-[#314d49] px-3 py-2 text-sm font-semibold text-[#f7f5ef] transition hover:bg-[#263f3c] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
                Ask
              </button>
            </div>
          </div>
        </div>
      </form>
        </section>
        <RegisterArtifactsPanel
          open={panelOpen}
          desktop={desktop}
          selected={selected}
          conversationId={conversationId}
          onClose={closeArtifacts}
          onSelectTurn={setSelectedTurnKey}
          turns={validAnsweredTurns}
        />
      </div>
    </main>
  )
}