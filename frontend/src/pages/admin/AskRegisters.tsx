import { useEffect, useRef, useState } from 'react'
import RegisterChatWorkspace from '@/components/register-ai/RegisterChatWorkspace'
import {
  askRegisters,
  getRegisterAiStatus,
  RegisterAiRequestError,
  resetRegisterAiConversation,
  type ConversationTurn,
  type RegisterAiMode,
} from '@/lib/api'

function messageFor(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'The archive question could not be completed.'
}

export default function AskRegisters() {
  const [question, setQuestion] = useState('')
  const [mode, setMode] = useState<RegisterAiMode>('AUTO')
  const [turns, setTurns] = useState<Array<{ question: string; turn: ConversationTurn }>>([])
  const [conversationId, setConversationId] = useState<string | undefined>()
  const [error, setError] = useState('')
  const [errorRetryable, setErrorRetryable] = useState(true)
  const [loading, setLoading] = useState(false)
  const [resetting, setResetting] = useState(false)
  const requestGeneration = useRef(0)

  function clearDisplayedConversation() {
    requestGeneration.current += 1
    setConversationId(undefined)
    setTurns([])
    setQuestion('')
    setLoading(false)
  }

  async function refreshStatus() {
    try {
      // Keep authorization checks without exposing provider configuration in chat.
      await getRegisterAiStatus()
    } catch (reason) {
      const requestError = reason instanceof RegisterAiRequestError ? reason : null
      if (requestError?.status === 401 || requestError?.status === 403) {
        clearDisplayedConversation()
        setErrorRetryable(false)
        setError('Your access changed. The displayed conversation was cleared; please sign in again.')
      } else {
        setError(messageFor(reason))
      }
    }
  }

  useEffect(() => {
    void refreshStatus()
    const onFocus = () => { void refreshStatus() }
    window.addEventListener('focus', onFocus)
    return () => {
      requestGeneration.current += 1
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  useEffect(() => {
    const expiresAt = turns.at(-1)?.turn.expiresAt
    if (!conversationId || !expiresAt) return
    const clearAtExpiry = () => {
      clearDisplayedConversation()
      setErrorRetryable(false)
      setError('This conversation has expired. Start a new historical question.')
    }
    const delay = new Date(expiresAt).getTime() - Date.now()
    if (delay <= 0) {
      clearAtExpiry()
      return
    }
    const timer = window.setTimeout(clearAtExpiry, delay)
    return () => window.clearTimeout(timer)
  }, [conversationId, turns])

  async function submit() {
    const nextQuestion = question.trim()
    if (nextQuestion.length < 3 || nextQuestion.length > 1200 || loading || resetting) return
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
        clearDisplayedConversation()
        setErrorRetryable(false)
        setError(requestError.status === 410
          ? 'This conversation has expired. Start a new historical question.'
          : 'Your access changed. The displayed conversation was cleared; please sign in again and start a new question.')
      } else {
        setError(messageFor(reason))
      }
    } finally {
      if (generation === requestGeneration.current) setLoading(false)
    }
  }

  async function resetConversation() {
    if (resetting || loading) return
    if (!conversationId) {
      clearDisplayedConversation()
      setError('')
      return
    }
    requestGeneration.current += 1
    setResetting(true)
    setError('')
    try {
      await resetRegisterAiConversation(conversationId)
      clearDisplayedConversation()
    } catch (reason) {
      const requestError = reason instanceof RegisterAiRequestError ? reason : null
      if (requestError?.status === 401 || requestError?.status === 403 || requestError?.status === 410) {
        clearDisplayedConversation()
        setErrorRetryable(false)
        setError(requestError.status === 410
          ? 'This conversation has already expired. Start a new question.'
          : 'Your access changed. The displayed conversation was cleared.')
      } else {
        setError(messageFor(reason))
      }
    } finally {
      setResetting(false)
    }
  }

  function chooseClarification(suggestion: string, originalQuestion: string) {
    if (loading || resetting) return
    const requestedMode = suggestion.match(/\buse\s+(record researcher|register analyst|data quality)\s+mode\b/i)?.[1]?.toLowerCase()
    const modeForLabel: Record<string, RegisterAiMode> = {
      'record researcher': 'RECORD_RESEARCHER',
      'register analyst': 'REGISTER_ANALYST',
      'data quality': 'DATA_QUALITY',
    }
    if (requestedMode) {
      setMode(modeForLabel[requestedMode])
      setQuestion(originalQuestion)
    } else {
      // Suggestions prepare an editable question; they never execute a request.
      setQuestion(suggestion.replace(/^Specify\s+/i, '').replace(/["']?exact source value["']?/i, '').replace(/^Filter by source sheet$/i, 'source sheet: ').trimStart())
    }
  }

  return (
    <RegisterChatWorkspace
      question={question}
      onQuestionChange={setQuestion}
      mode={mode}
      onModeChange={setMode}
      turns={turns}
      conversationId={conversationId}
      error={error}
      errorRetryable={errorRetryable}
      loading={loading}
      resetting={resetting}
      onSubmit={() => void submit()}
      onReset={() => void resetConversation()}
      onClarification={chooseClarification}
    />
  )
}