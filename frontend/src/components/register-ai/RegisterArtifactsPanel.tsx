import { useEffect, useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ExternalLink, FileText, PanelRightClose, TableProperties } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { ConversationTurn, RegisterAiAnswer } from '@/lib/api'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EvidenceTable, TrustedChart } from './AnalysisPresentation'

type TurnItem = { question: string; turn: ConversationTurn }
type Category = 'evidence' | 'samples' | 'scope'

function registerLabel(registerType: string) {
  return registerType === 'LEGAL' ? 'Legal' : 'LifeSaver 24'
}

function Scope({ answer }: { answer: RegisterAiAnswer }) {
  return (
    <div className="space-y-4 text-sm leading-6 text-[#435451]">
      <section>
        <h3 className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#718179]">
          Historical scope
        </h3>
        <p className="mt-1">{answer.provenance.historicalNotice}</p>
        <p className="mt-2 text-xs text-[#68736d]">
          {answer.provenance.dataRowsMatched.toLocaleString('en-ZA')} matching DATA rows across{' '}
          {answer.provenance.imports.toLocaleString('en-ZA')} archived imports
        </p>
        <p className="mt-1 text-xs text-[#68736d]">
          Registers:{' '}
          {answer.plan.registerTypes?.map(registerLabel).join(', ') || 'Captured archive'}
        </p>
      </section>
      <section>
        <h3 className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#718179]">
          Calculation plan
        </h3>
        <p className="mt-1">
          {answer.plan.metric} · {answer.plan.dimensions.join(', ') || 'no grouping'}
          {answer.plan.premiumField ? ` · ${answer.plan.premiumField}` : ''}
          {answer.plan.period
            ? ` · ${answer.plan.period.start} to ${answer.plan.period.end}`
            : ''}
        </p>
        {Object.entries(answer.plan.filters).map(([key, value]) => (
          <p key={key} className="break-words text-xs">
            <b>{key}:</b> {value}
          </p>
        ))}
      </section>
      {answer.provenance.importSet && answer.provenance.importSet.length > 0 && (
        <section>
          <h3 className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#718179]">
            Archived imports
          </h3>
          {answer.provenance.importSet.map((item) => (
            <p key={item.id} className="mt-1 break-words text-xs">
              Import #{item.id} · {registerLabel(item.registerType)} · retained{' '}
              {new Date(item.committedAt).toLocaleString('en-ZA')} · fingerprint{' '}
              {item.contentHash}
            </p>
          ))}
        </section>
      )}
      {answer.presentation.caveats.length > 0 && (
        <section className="rounded-xl border border-[#dfcbb8] bg-[#f7eee4] p-3 text-[#70482e]">
          <b>Interpret with care.</b>
          <ul className="mt-1 list-disc pl-4">
            {answer.presentation.caveats.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      )}
      {answer.specialists.length > 0 && (
        <section>
          <h3 className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#718179]">
            Completed specialists
          </h3>
          <div className="mt-2 flex flex-wrap gap-1">
            {answer.specialists.map((specialist) => (
              <span
                key={specialist.id}
                title={specialist.description}
                className="rounded-full border border-[#d6ddd4] px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[#52645e]"
              >
                {specialist.id.replaceAll('_', ' ')}
              </span>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

function Citations({ answer }: { answer: RegisterAiAnswer }) {
  if (!answer.citations.length) {
    return (
      <p className="text-sm text-[#68736d]">
        No source-row samples were returned for this result. Samples are not aggregate evidence.
      </p>
    )
  }

  return (
    <div>
      <p className="mb-3 rounded-xl border border-[#dfcbb8] bg-[#f7eee4] p-3 text-xs leading-5 text-[#70482e]">
        <b>Source-row samples only.</b> These rows illustrate provenance and are not the aggregate
        evidence used to state totals or comparisons.
      </p>
      <ol className="space-y-2">
        {answer.citations.map((citation) => (
          <li
            key={citation.number}
            className="rounded-xl border border-[#dce1da] bg-[#f5f6f1] p-3 text-xs leading-5 text-[#435451]"
          >
            <p>
              <b>[{citation.number}]</b> {registerLabel(citation.registerType)} · sheet{' '}
              <b>{citation.sourceSheet}</b> · row {citation.sourceRowNumber}
            </p>
            <Link
              to={`/admin/master-registers?rowId=${citation.rowId}`}
              className="mt-2 inline-flex items-center gap-1 font-semibold text-[#49645c] underline underline-offset-2"
            >
              Open retained row
              <ExternalLink className="h-3 w-3" />
            </Link>
          </li>
        ))}
      </ol>
    </div>
  )
}

function EvidenceArtifacts({ answer }: { answer: RegisterAiAnswer }) {
  const artifacts = useMemo(
    () => [
      ...answer.presentation.charts.map((chart) => ({
        key: `chart:${chart.id}`,
        label: `Chart · ${chart.title}`,
        type: 'chart' as const,
        chart,
      })),
      ...answer.presentation.tables.map((table) => ({
        key: `table:${table.id}`,
        label: `Table · ${table.title}`,
        type: 'table' as const,
        table,
      })),
    ],
    [answer],
  )
  const [selectedArtifact, setSelectedArtifact] = useState(artifacts[0]?.key ?? '')

  useEffect(() => {
    setSelectedArtifact(artifacts[0]?.key ?? '')
  }, [answer, artifacts])

  if (artifacts.length === 0) {
    return (
      <p className="text-sm text-[#68736d]">
        This answer contains no chart or tabular evidence artifacts.
      </p>
    )
  }

  const artifact = artifacts.find((item) => item.key === selectedArtifact) ?? artifacts[0]

  return (
    <div className="space-y-4">
      <label className="block text-xs font-semibold text-[#586762]">
        Evidence artifact
        <select
          value={artifact.key}
          onChange={(event) => setSelectedArtifact(event.target.value)}
          className="mt-1 block w-full rounded-lg border border-[#cbd3ca] bg-[#fbfaf6] p-2 text-sm font-normal text-[#293535]"
        >
          {artifacts.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      {artifact.type === 'chart' ? (
        (() => {
          const table = answer.presentation.tables.find(
            (item) => item.id === artifact.chart.tableId,
          )
          return table ? (
            <TrustedChart chart={artifact.chart} table={table} />
          ) : (
            <p role="alert" className="text-sm text-[#70482e]">
              The exact data table for this chart is unavailable.
            </p>
          )
        })()
      ) : (
        <section>
          <h3 className="mb-2 flex items-center gap-2 font-serif text-base text-[#233130]">
            <TableProperties className="h-4 w-4" />
            {artifact.table.title}
          </h3>
          <EvidenceTable table={artifact.table} />
        </section>
      )}
    </div>
  )
}

function PanelContents({
  selected,
  turns,
  conversationId,
  onClose,
  onSelectTurn,
  mobile,
}: {
  selected?: TurnItem
  turns: TurnItem[]
  conversationId?: string
  onClose: () => void
  onSelectTurn: (key: string) => void
  mobile: boolean
}) {
  const [active, setActive] = useState<Category>('evidence')
  const answer = selected?.turn.result

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-[#dce1da] px-5 py-4">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#718179]">
            Artifacts
          </p>
          {mobile ? (
            <Dialog.Title className="font-serif text-lg text-[#233130]">
              Evidence desk
            </Dialog.Title>
          ) : (
            <h2 className="font-serif text-lg text-[#233130]">Evidence desk</h2>
          )}
        </div>
        {mobile ? (
          <Dialog.Close asChild>
            <button
              type="button"
              className="rounded-lg p-2 text-[#52645e] hover:bg-[#dde5db]"
              aria-label="Return to conversation"
            >
              <PanelRightClose className="h-5 w-5" />
            </button>
          </Dialog.Close>
        ) : (
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-[#52645e] hover:bg-[#dde5db]"
            aria-label="Close evidence artifacts"
          >
            <PanelRightClose className="h-5 w-5" />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {turns.length > 1 && (
          <label className="mb-4 block text-xs font-semibold text-[#586762]">
            Answered turn
            <select
              value={
                selected ? `${selected.turn.conversationId}:${selected.turn.turn}` : ''
              }
              onChange={(event) => onSelectTurn(event.target.value)}
              className="mt-1 block w-full rounded-lg border border-[#cbd3ca] bg-[#fbfaf6] p-2 text-sm font-normal text-[#293535]"
            >
              {turns.map((item) => (
                <option
                  key={`${item.turn.conversationId}:${item.turn.turn}`}
                  value={`${item.turn.conversationId}:${item.turn.turn}`}
                >
                  Turn {item.turn.turn} · {item.question.slice(0, 54)}
                </option>
              ))}
            </select>
          </label>
        )}
        {!answer ? (
          <div className="rounded-2xl border border-dashed border-[#cbd3ca] bg-[#fbfaf6] p-5 text-sm leading-6 text-[#68736d]">
            <FileText className="mb-3 h-5 w-5 text-[#8a9990]" />
            Evidence tables, charts, source-row samples and provenance for an answered question
            will appear here.
          </div>
        ) : (
          <Tabs value={active} onValueChange={(value) => setActive(value as Category)}>
            <TabsList
              className="mb-4 flex-nowrap rounded-lg border-0 bg-[#dde5db] p-1"
              aria-label="Artifact categories"
            >
              <TabsTrigger
                value="evidence"
                className="min-h-0 basis-0 rounded-md px-2 py-1.5 text-xs text-[#64736b] data-[state=active]:bg-[#fbfaf6] data-[state=active]:text-[#29413d]"
              >
                Evidence
              </TabsTrigger>
              <TabsTrigger
                value="samples"
                className="min-h-0 basis-0 rounded-md px-2 py-1.5 text-xs text-[#64736b] data-[state=active]:bg-[#fbfaf6] data-[state=active]:text-[#29413d]"
              >
                Samples
              </TabsTrigger>
              <TabsTrigger
                value="scope"
                className="min-h-0 basis-0 rounded-md px-2 py-1.5 text-xs text-[#64736b] data-[state=active]:bg-[#fbfaf6] data-[state=active]:text-[#29413d]"
              >
                Scope
              </TabsTrigger>
            </TabsList>
            <TabsContent value="evidence">
              <EvidenceArtifacts answer={answer} />
            </TabsContent>
            <TabsContent value="samples">
              <Citations answer={answer} />
            </TabsContent>
            <TabsContent value="scope">
              <Scope answer={answer} />
            </TabsContent>
          </Tabs>
        )}
        {conversationId && (
          <p className="mt-8 border-t border-[#dce1da] pt-3 text-[10px] text-[#87918b]">
            This view is tied to the active historical conversation and selected turn.
          </p>
        )}
      </div>
    </div>
  )
}

export function RegisterArtifactsPanel({
  open,
  desktop,
  selected,
  turns,
  conversationId,
  onClose,
  onSelectTurn,
}: {
  open: boolean
  desktop: boolean
  selected?: TurnItem
  turns: TurnItem[]
  conversationId?: string
  onClose: () => void
  onSelectTurn: (key: string) => void
}) {
  return (
    <>
      {desktop && open && <aside
        aria-label="Evidence artifacts"
        className="h-full min-h-0 min-w-0 border-l border-[#dce1da] bg-[#eef0ea]"
      >
        <PanelContents
          selected={selected}
          turns={turns}
          conversationId={conversationId}
          onClose={onClose}
          onSelectTurn={onSelectTurn}
          mobile={false}
        />
      </aside>}
      <Dialog.Root open={open && !desktop} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-[#293535]/35 lg:hidden" />
          <Dialog.Content className="fixed inset-0 z-50 bg-[#f4f2ed] outline-none lg:hidden">
            <Dialog.Description className="sr-only">
              Charts, exact tables, source-row samples and calculation scope for the selected
              historical answer.
            </Dialog.Description>
            <PanelContents
              selected={selected}
              turns={turns}
              conversationId={conversationId}
              onClose={onClose}
              onSelectTurn={onSelectTurn}
              mobile
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}