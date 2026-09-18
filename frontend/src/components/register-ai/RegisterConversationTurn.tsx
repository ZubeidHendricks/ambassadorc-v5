import {
  AlertTriangle,
  BarChart3,
  Database,
  FileQuestion,
  TableProperties,
} from 'lucide-react'
import type { ConversationTurn } from '@/lib/api'
import { formatValue } from './AnalysisPresentation'

export function RegisterConversationTurn({
  question,
  turn,
  disabled,
  onClarification,
  onOpenArtifacts,
}: {
  question: string
  turn: ConversationTurn
  disabled: boolean
  onClarification: (suggestion: string, originalQuestion: string) => void
  onOpenArtifacts: () => void
}) {
  const answer = turn.result
  const artifactCount = answer
    ? answer.presentation.tables.length + answer.presentation.charts.length
    : 0

  return (
    <article className="animate-fade-in space-y-4">
      <div className="ml-auto max-w-[86%] rounded-2xl rounded-tr-sm bg-[#dce8df] px-4 py-3 text-sm leading-6 text-[#29413d]">
        {question}
      </div>
      {turn.warning && (
        <div className="flex gap-2 rounded-xl border border-[#dfcbb8] bg-[#f7eee4] p-3 text-sm text-[#70482e]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {turn.warning}
        </div>
      )}
      {turn.status === 'facts_only' && (
        <div className="flex gap-2 rounded-xl border border-[#bbd7d1] bg-[#e8f2ef] p-3 text-sm text-[#355c56]">
          <Database className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <b>Facts-only evidence — AI presentation unavailable.</b> This result was calculated
            by the server from retained register data.
          </span>
        </div>
      )}
      {turn.status === 'clarification' && (
        <section className="rounded-2xl border border-[#dce1da] bg-[#fbfaf6] p-5">
          <h2 className="font-serif text-xl text-[#233130]">
            A little more detail is needed
          </h2>
          <p className="mt-2 text-sm leading-6 text-[#586762]">
            {turn.clarification?.message}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {turn.clarification?.suggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                disabled={disabled}
                onClick={() => onClarification(suggestion, question)}
                className="rounded-lg border border-[#cbd3ca] px-3 py-2 text-left text-xs text-[#435451] hover:bg-[#e8ede5] disabled:opacity-50"
              >
                {suggestion}
              </button>
            ))}
          </div>
        </section>
      )}
      {turn.status === 'empty' && (
        <section className="rounded-2xl border border-[#dce1da] bg-[#fbfaf6] p-5">
          <FileQuestion className="h-5 w-5 text-[#718179]" />
          <h2 className="mt-2 font-serif text-xl text-[#233130]">
            No retained rows matched
          </h2>
          <p className="mt-2 text-sm text-[#586762]">
            Try a different period, source sheet, register type or product description.
          </p>
        </section>
      )}
      {answer && (
        <section className="max-w-2xl rounded-2xl border border-[#dce1da] bg-[#fbfaf6] p-5 sm:p-6">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#6c7f75]">
            Historical finding
          </p>
          <p className="mt-3 whitespace-pre-wrap font-serif text-xl leading-8 text-[#233130]">
            {answer.presentation.directAnswer || answer.answer}
          </p>
          {answer.presentation.observations.length > 0 && (
            <ul className="mt-5 space-y-2 border-t border-[#e3e6df] pt-4 text-sm leading-6 text-[#435451]">
              {answer.presentation.observations.map((observation) => (
                <li key={observation} className="flex gap-2">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#6f8a7d]" />
                  {observation}
                </li>
              ))}
            </ul>
          )}
          {answer.presentation.caveats.length > 0 && (
            <div className="mt-5 rounded-xl border border-[#dfcbb8] bg-[#f7eee4] p-3 text-sm leading-6 text-[#70482e]">
              <p className="font-semibold">Interpret with care.</p>
              <ul className="mt-1 list-disc pl-5">
                {answer.presentation.caveats.map((caveat) => (
                  <li key={caveat}>{caveat}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onOpenArtifacts}
              className="inline-flex items-center gap-2 rounded-lg bg-[#e8ede5] px-3 py-2 text-xs font-semibold text-[#38514b] hover:bg-[#dce8df]"
            >
              <BarChart3 className="h-4 w-4" />
              Open evidence artifacts
            </button>
            {answer.presentation.suggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                disabled={disabled}
                onClick={() => onClarification(suggestion, question)}
                className="rounded-lg border border-[#d6ddd4] px-3 py-2 text-left text-xs text-[#52645e] hover:bg-[#f0f2ed] disabled:opacity-50"
              >
                {suggestion}
              </button>
            ))}
          </div>
          {answer.presentation.kpis.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-2">
              {answer.presentation.kpis.map((kpi) => (
                <button
                  key={`${kpi.label}-${kpi.value}`}
                  type="button"
                  onClick={onOpenArtifacts}
                  className="rounded-lg border border-[#dce1da] bg-[#f5f6f1] px-3 py-2 text-left hover:bg-[#e8ede5]"
                >
                  <span className="block text-[10px] uppercase tracking-wide text-[#75827a]">
                    {kpi.label}
                  </span>
                  <span className="font-serif text-base text-[#293535]">
                    {formatValue(kpi.value, kpi.unit)}
                  </span>
                </button>
              ))}
            </div>
          )}
          {artifactCount > 0 && (
            <button
              type="button"
              onClick={onOpenArtifacts}
              className="mt-4 inline-flex items-center gap-2 text-xs font-semibold text-[#49645c] underline underline-offset-4"
            >
              <TableProperties className="h-4 w-4" />
              {artifactCount} evidence artifact{artifactCount === 1 ? '' : 's'} available
            </button>
          )}
        </section>
      )}
    </article>
  )
}