import { FormEvent, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, Archive, Bot, ExternalLink, RotateCcw, Send, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AnalysisPresentation, WaitingEvidence } from '@/components/register-ai/AnalysisPresentation'
import { askRegisters, getRegisterAiStatus, RegisterAiRequestError, resetRegisterAiConversation, type ConversationTurn, type RegisterAiMode, type RegisterAiStatus } from '@/lib/api'

const modes: Array<{ value: RegisterAiMode; title: string; hint: string }> = [
  { value: 'AUTO', title: 'Auto', hint: 'Choose the safest read-only analysis.' },
  { value: 'REGISTER_ANALYST', title: 'Register analyst', hint: 'Counts, products and premium fields.' },
  { value: 'RECORD_RESEARCHER', title: 'Record researcher', hint: 'Find retained matching source records.' },
  { value: 'DATA_QUALITY', title: 'Data quality', hint: 'Check missing, duplicate or malformed fields.' },
]

const examples = [
  'Count retained rows by product across both registers',
  'Total and average GRPREMIUM by register',
  'Compare monthly source statuses from January to March 2026 across both registers',
  'Count missing and duplicate ID flags',
]

function messageFor(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'The archive question could not be completed.'
}

export default function AskRegisters() {
  const [status, setStatus] = useState<RegisterAiStatus | null>(null)
  const [question, setQuestion] = useState('')
  const [mode, setMode] = useState<RegisterAiMode>('AUTO')
  const [turns, setTurns] = useState<Array<{ question: string; turn: ConversationTurn }>>([])
  const [conversationId, setConversationId] = useState<string | undefined>()
  const [error, setError] = useState('')
  const [errorRetryable, setErrorRetryable] = useState(true)
  const [loading, setLoading] = useState(false)
  const [resetting, setResetting] = useState(false)
  const requestGeneration = useRef(0)

  useEffect(() => {
    refreshStatus()
  }, [])

  async function refreshStatus() {
    try {
      setStatus(await getRegisterAiStatus())
    } catch (reason) {
      const requestError = reason instanceof RegisterAiRequestError ? reason : null
      if (requestError?.status === 401 || requestError?.status === 403) {
        requestGeneration.current += 1
        setConversationId(undefined)
        setTurns([])
        setError('Your access changed. The displayed conversation was cleared; please sign in again.')
      } else setError(messageFor(reason))
    }
  }

  useEffect(() => {
    const expiresAt = turns.at(-1)?.turn.expiresAt
    if (!conversationId || !expiresAt) return
    const clearAtExpiry = () => {
      requestGeneration.current += 1
      setConversationId(undefined)
      setTurns([])
      setError('This conversation has expired. Start a new historical question.')
    }
    const delay = new Date(expiresAt).getTime() - Date.now()
    if (delay <= 0) { clearAtExpiry(); return }
    const timer = window.setTimeout(clearAtExpiry, delay)
    return () => window.clearTimeout(timer)
  }, [conversationId, turns])

  useEffect(() => {
    const onFocus = () => { void refreshStatus() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  async function submit(event?: FormEvent, suppliedQuestion?: string) {
    event?.preventDefault()
    const nextQuestion = (suppliedQuestion ?? question).trim()
    if (nextQuestion.length < 3 || loading) return
    const generation = requestGeneration.current
    setLoading(true)
    setError('')
    setErrorRetryable(true)
    setQuestion(nextQuestion)
    try {
      const turn = await askRegisters(nextQuestion, mode, conversationId)
      if (generation === requestGeneration.current) {
        setConversationId(turn.conversationId)
        setTurns((current) => [...current.slice(-19), { question: nextQuestion, turn }])
        setQuestion('')
      }
    } catch (reason) {
      const requestError = reason instanceof RegisterAiRequestError ? reason : null
      if (generation !== requestGeneration.current) return
      setErrorRetryable(requestError?.retryable !== false)
      if (requestError?.status === 401 || requestError?.status === 403 || requestError?.status === 410) {
        setConversationId(undefined)
        setTurns([])
        setError(requestError.status === 410 ? 'This conversation has expired. Start a new historical question.' : 'Your access changed. The displayed conversation was cleared; please sign in again and start a new question.')
      } else {
        setError(messageFor(reason))
      }
    } finally {
      setLoading(false)
    }
  }

  async function resetConversation() {
    if (!conversationId || resetting) return
    requestGeneration.current += 1
    setResetting(true)
    setError('')
    try {
      await resetRegisterAiConversation(conversationId)
      setConversationId(undefined)
      setTurns([])
      setQuestion('')
    } catch (reason) {
      const requestError = reason instanceof RegisterAiRequestError ? reason : null
      if (requestError?.status === 401 || requestError?.status === 403 || requestError?.status === 410) {
        setConversationId(undefined)
        setTurns([])
        setError(requestError.status === 410 ? 'This conversation has already expired. Start a new question.' : 'Your access changed. The displayed conversation was cleared.')
      } else setError(messageFor(reason))
    } finally {
      setResetting(false)
    }
  }

  function chooseClarification(suggestion: string, originalQuestion: string) {
    if (loading || resetting) return
    const requestedMode = suggestion.match(/\buse\s+(record researcher|register analyst|data quality)\s+mode\b/i)?.[1]?.toLowerCase()
    const modeForLabel: Record<string, RegisterAiMode> = {
      'record researcher': 'RECORD_RESEARCHER', 'register analyst': 'REGISTER_ANALYST', 'data quality': 'DATA_QUALITY',
    }
    if (requestedMode) {
      setMode(modeForLabel[requestedMode])
      setQuestion(originalQuestion)
    } else {
      // Templates and instructions are not executable requests. Let the
      // administrator provide the missing value before explicitly submitting.
      setQuestion(suggestion.replace(/^Specify\s+/i, '').replace(/["']?exact source value["']?/i, '').replace(/^Filter by source sheet$/i, 'source sheet: ').trimStart())
    }
  }

  return <div className="win11-bg min-h-[100dvh] min-w-0 px-4 py-6 sm:px-6 sm:py-8">
    <div className="mx-auto min-w-0 max-w-6xl space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Admin · historical archive</p><h1 className="mt-1 text-3xl font-semibold tracking-tight text-slate-950">Ask Registers</h1><p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">A read-only conversation over retained master-register DATA rows. Findings are historical evidence, never live policy, collection, sales or earnings status.</p></div>
        <Button asChild variant="outline"><Link to="/admin/master-registers"><Archive className="h-4 w-4" />Master Registers</Link></Button>
      </header>

      <section className={`rounded-2xl border p-4 text-sm ${status?.configured ? 'border-primary-200 bg-primary-50 text-primary-dark' : 'border-amber-200 bg-amber-50 text-amber-950'}`} aria-live="polite">
        <div className="flex gap-3"><ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" /><div><b>{status === null ? 'Checking AI presentation availability' : status.configured ? `${status.provider} available` : 'AI presentation is unavailable'}</b><p className="mt-1">{status?.message || 'Checking the server configuration…'}</p><p className="mt-1 text-xs">{status === null ? 'Historical questions remain read-only while availability is checked.' : status.configured ? `Model: ${status.model}. All counts, evidence and chart data are computed on the server.` : 'You can still ask a question: the server may return deterministic, labeled facts-only evidence.'}</p></div></div>
      </section>

      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-error/30 bg-error-light p-3 text-sm text-error"><span className="flex gap-2"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</span>{question && !loading && errorRetryable && <Button type="button" size="sm" variant="outline" onClick={() => submit(undefined, question)}>Retry question</Button>}</div>}

      <section className="win11-card p-5 sm:p-6">
        <div className="flex items-center gap-2"><Bot className="h-5 w-5 text-primary" /><h2 className="font-semibold text-slate-900">Read-only historical question</h2></div>
        <p className="mt-1 text-sm text-slate-600">Use plain language. The archive is not sent as a workbook or raw records to an AI provider.</p>
        <form onSubmit={submit}>
          <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{modes.map((item) => <button key={item.value} type="button" disabled={loading || resetting} onClick={() => setMode(item.value)} aria-pressed={mode === item.value} className={`rounded-xl border p-3 text-left transition-colors disabled:opacity-60 ${mode === item.value ? 'border-primary bg-primary-50 ring-1 ring-primary' : 'border-slate-200 bg-white hover:border-primary-200 hover:bg-slate-50'}`}><b className="text-sm text-slate-900">{item.title}</b><span className="mt-1 block text-xs leading-5 text-slate-600">{item.hint}</span></button>)}</div>
          <label className="mt-4 block text-sm font-medium text-slate-800">Your question<textarea disabled={loading || resetting} value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={1200} required rows={4} className="mt-1.5 block w-full resize-y rounded-xl border border-slate-300 bg-white p-3 text-sm font-normal text-slate-900 outline-none ring-primary transition focus:ring-2 disabled:opacity-60" placeholder="For example: Total and average GRPREMIUM by register." /></label>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3"><span className="text-xs text-slate-500">{question.length}/1200</span><Button type="submit" disabled={loading || resetting || question.trim().length < 3}>{loading ? 'Retrieving historical evidence…' : <><Send className="h-4 w-4" />Ask archive</>}</Button></div>
        </form>
        <div className="mt-4 border-t border-slate-100 pt-4"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Try a question</p><div className="mt-2 flex flex-wrap gap-2">{examples.map((example) => <button key={example} type="button" disabled={loading || resetting} onClick={() => setQuestion(example)} className="rounded-full border border-primary-100 bg-primary-50 px-3 py-1.5 text-left text-xs text-primary hover:bg-primary-100 disabled:opacity-60">{example}</button>)}</div></div>
      </section>

      {loading && <WaitingEvidence />}
      {conversationId && <div className="flex items-center justify-between gap-3 px-1 text-xs text-slate-500"><span>Conversation {turns.length} of 20 · expires {turns.at(-1)?.turn.expiresAt ? new Date(turns.at(-1)!.turn.expiresAt).toLocaleString('en-ZA') : 'soon'}</span><Button type="button" variant="ghost" size="sm" disabled={resetting || loading} onClick={resetConversation}><RotateCcw className="h-3.5 w-3.5" />{resetting ? 'Resetting…' : 'Start new conversation'}</Button></div>}
      <div className="space-y-5">{turns.map(({ question: askedQuestion, turn }, index) => <article key={`${turn.conversationId}-${turn.turn}-${index}`} className="animate-fade-in space-y-3">
        <div className="ml-auto max-w-3xl rounded-2xl rounded-tr-sm bg-primary px-4 py-3 text-sm text-white"><span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-primary-100">You asked</span>{askedQuestion}</div>
        {turn.warning && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{turn.warning}</div>}
        {turn.status === 'facts_only' && <div className="rounded-xl border border-teal-200 bg-teal-50 p-3 text-sm text-teal-950"><b>Facts-only result.</b> This evidence was computed by the server; an AI-generated presentation was not available.</div>}
        {turn.status === 'clarification' && <section className="win11-card p-5"><h2 className="font-semibold text-slate-900">A little more detail is needed</h2><p className="mt-2 text-sm text-slate-700">{turn.clarification?.message}</p><p className="mt-2 text-xs text-slate-500">Choose a suggestion to edit it, then press Ask archive. Mode suggestions change the selected specialist.</p><div className="mt-3 flex flex-wrap gap-2">{turn.clarification?.suggestions.map((suggestion) => <Button key={suggestion} type="button" variant="outline" size="sm" disabled={loading || resetting} onClick={() => chooseClarification(suggestion, askedQuestion)}>{suggestion}</Button>)}</div></section>}
        {turn.status === 'empty' && <section className="win11-card p-5"><h2 className="font-semibold text-slate-900">No retained rows matched</h2><p className="mt-2 text-sm text-slate-600">Try a different period, source sheet, register type or product description.</p></section>}
        {turn.result && <section className="win11-card p-5 sm:p-6"><AnalysisPresentation answer={turn.result} />
          {turn.result.presentation.caveats.length > 0 && <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"><b>Interpret with care.</b><ul className="mt-2 list-disc space-y-1 pl-5">{turn.result.presentation.caveats.map((caveat) => <li key={caveat}>{caveat}</li>)}</ul></div>}
          {turn.result.specialists.length > 0 && <div className="mt-5 flex flex-wrap items-center gap-2 text-xs text-slate-500"><span>Completed specialists:</span>{turn.result.specialists.map((specialist) => <span key={specialist.id} title={specialist.description} className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1 font-medium text-slate-700">{specialist.id.replaceAll('_', ' ')}</span>)}</div>}
          <h3 className="mt-6 font-semibold text-slate-900">Validated source-row samples</h3><p className="mt-1 text-xs text-slate-600">These cited retained rows are samples, not aggregate evidence.</p><ol className="mt-3 space-y-2">{turn.result.citations.map((citation) => <li key={citation.number} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 text-sm text-slate-700"><span><b>[{citation.number}]</b> {citation.registerType === 'LIFESAVER_24' ? 'LifeSaver 24' : 'Legal'} · sheet <b>{citation.sourceSheet}</b> · row {citation.sourceRowNumber}</span><Button asChild size="sm" variant="outline"><Link to={`/admin/master-registers?rowId=${citation.rowId}`}>Open retained row <ExternalLink className="h-3.5 w-3.5" /></Link></Button></li>)}</ol>
          <div className="mt-5 flex flex-wrap gap-2">{turn.result.presentation.suggestions.map((suggestion) => <Button key={suggestion} type="button" size="sm" variant="outline" onClick={() => setQuestion(suggestion)}>{suggestion}</Button>)}</div>
        </section>}
      </article>)}</div>
    </div>
  </div>
}