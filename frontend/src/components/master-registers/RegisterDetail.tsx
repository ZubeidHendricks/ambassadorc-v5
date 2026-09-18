import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { type HistoricalRegisterDetail } from '@/lib/api'

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'object') {
    const typed = value as { iso?: string; text?: string }
    return typed.iso || typed.text || JSON.stringify(value)
  }
  return String(value)
}

function flagLabel(flag: string) {
  if (flag.startsWith('DUPLICATE_ID_NUMBER:')) {
    return 'Duplicate ID number in this workbook'
  }
  return flag.replaceAll('_', ' ')
}

function isMonthlyHeader(value: unknown) {
  const label = cellText(value).trim()
  return /^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s*[-/,]?\s*(?:19|20)\d{2})?$/i.test(label)
    || /^(?:19|20)\d{2}[-/](?:0?[1-9]|1[0-2])(?:[-/]\d{1,2})?(?:T.*)?$/.test(label)
}

type DetailCell = HistoricalRegisterDetail['rawPayload']['cells'][number]

export function RegisterDetail({
  detail,
  onClose,
}: {
  detail: HistoricalRegisterDetail
  onClose: () => void
}) {
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const [filter, setFilter] = useState('')
  const headerByColumn = useMemo(
    () => new Map(detail.rawPayload.headers.map((header) => [header.column, header.value])),
    [detail],
  )
  const monthlyCells = useMemo(
    () => detail.rawPayload.cells.filter((cell) => isMonthlyHeader(headerByColumn.get(cell.column))),
    [detail, headerByColumn],
  )
  const filteredCells = useMemo(() => {
    const needle = filter.trim().toLocaleLowerCase()
    if (!needle) return detail.rawPayload.cells
    return detail.rawPayload.cells.filter((cell) => (
      `${cellText(headerByColumn.get(cell.column))} ${cellText(cell.value)} ${cell.dataType} ${cell.numberFormat} ${cellText(cell.cachedValue)}`
        .toLocaleLowerCase()
        .includes(needle)
    ))
  }, [detail, filter, headerByColumn])
  const visibleFlags = detail.verifiedCorrection?.identityType === 'PASSPORT'
    ? detail.validationFlags.filter((flag) => flag !== 'MALFORMED_ID_NUMBER')
    : detail.validationFlags

  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeButtonRef.current?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      previouslyFocused?.focus()
    }
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="historical-row-title"
      className="fixed inset-0 z-50 overflow-auto bg-slate-950/45 p-4"
    >
      <div className="mx-auto max-w-6xl rounded-2xl border border-slate-200 bg-[#f5f8fc] p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#3971ad]">Retained source evidence</p>
            <h2 id="historical-row-title" className="mt-1 text-xl font-semibold text-[#182b44]">
              Historical register row
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {detail.registerType === 'LIFESAVER_24' ? 'LifeSaver 24' : 'Legal'} · {detail.sourceName} ·{' '}
              {detail.sourceSheet} ({detail.sourceSheetState}) · source row {detail.sourceRowNumber} ·{' '}
              {detail.rowKind}
            </p>
          </div>
          <Button ref={closeButtonRef} variant="ghost" onClick={onClose}>
            <X className="h-4 w-4" />
            Close
          </Button>
        </div>

        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          {detail.linkageNotice}
        </p>
        {detail.verifiedCorrection && (
          <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950">
            <p className="font-semibold">Verified correction · original source retained</p>
            <dl className="mt-2 grid gap-2 sm:grid-cols-2">
              {detail.verifiedCorrection.salesAgent && <div><dt className="text-xs font-medium">Corrected sales agent</dt><dd>{detail.verifiedCorrection.salesAgent}</dd></div>}
              {detail.verifiedCorrection.identityType && <div><dt className="text-xs font-medium">Identity classification</dt><dd>{detail.verifiedCorrection.identityType === 'PASSPORT' ? 'Passport · native client import remains in identity review' : detail.verifiedCorrection.identityType}</dd></div>}
              {detail.verifiedCorrection.confirmedStatus && <div><dt className="text-xs font-medium">Confirmed register status</dt><dd>{detail.verifiedCorrection.confirmedStatus} · not a native policy workflow change</dd></div>}
              {detail.verifiedCorrection.note && <div><dt className="text-xs font-medium">Confirmation note</dt><dd>{detail.verifiedCorrection.note}</dd></div>}
              {detail.verifiedCorrection.salesAgent && <div><dt className="text-xs font-medium">Original source sales agent</dt><dd>{detail.salesAgent || 'Blank in source'}</dd></div>}
            </dl>
          </div>
        )}
        <Tabs key={detail.id} defaultValue="overview" className="mt-5">
          <TabsList aria-label="Record detail sections" className="mb-4">
            <TabsTrigger value="overview">
              Overview{visibleFlags.length ? ` · ${visibleFlags.length} warnings` : ''}
            </TabsTrigger>
            <TabsTrigger value="monthly">Monthly history</TabsTrigger>
            <TabsTrigger value="source">Original source cells</TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <h3 className="font-semibold text-[#1e3854]">Record overview</h3>
            <dl className="mt-3 grid gap-4 rounded-xl border border-slate-200 bg-white p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {[
                ['Register', detail.registerType === 'LIFESAVER_24' ? 'LifeSaver 24' : 'Legal'],
                ['Source workbook', detail.sourceName],
                ['Source sheet', detail.sourceSheet],
                ['Sheet visibility', detail.sourceSheetState],
                ['Source row', String(detail.sourceRowNumber)],
                ['Row classification', detail.rowKind],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-xs font-medium text-slate-500">{label}</dt>
                  <dd className="mt-1 break-words text-slate-800">{value}</dd>
                </div>
              ))}
            </dl>
        {detail.clientCandidate && (
          <p className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950">
            Read-only exact client-ID candidate: #{detail.clientCandidate.id} {detail.clientCandidate.firstName}{' '}
            {detail.clientCandidate.lastName}. This archive row is not linked and nothing was changed.
          </p>
        )}
        {visibleFlags.length > 0 && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-white p-3 text-sm text-slate-700">
            <b>Preserved warnings:</b>
            <ul className="mt-1 list-inside list-disc">
              {visibleFlags.map((flag, index) => (
                <li key={`${flag}-${index}`}>{flagLabel(flag)}</li>
              ))}
            </ul>
          </div>
        )}
            {!visibleFlags.length && (
              <p className="mt-3 text-sm text-slate-600">{detail.verifiedCorrection?.identityType === 'PASSPORT' ? 'The original malformed-ID warning is superseded by the verified passport classification; native identity review is still required.' : 'No preserved validation warnings for this row.'}</p>
            )}
          </TabsContent>

          <TabsContent value="monthly">
        <h3 className="mt-5 font-semibold text-[#1e3854]">Monthly history (typed source columns)</h3>
        <p className="mt-1 text-xs text-slate-500">
          Month headings include text labels and typed ISO date headings exactly as retained.
        </p>
        {monthlyCells.length ? (
          <EvidenceTable cells={monthlyCells} headers={headerByColumn} compact />
        ) : (
          <p className="mt-2 rounded-lg border border-slate-200 bg-white p-4 text-center text-sm text-slate-500">
            No recognized January–December or typed ISO month source columns on this row.
          </p>
        )}
          </TabsContent>

          <TabsContent value="source">
        <div className="mt-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="font-semibold text-[#1e3854]">All original source cells</h3>
            <p className="mt-1 text-xs text-slate-500">
              Values are complete preserved source values, not policy, payment, or sales interpretation.
            </p>
          </div>
          <label className="text-center text-xs font-medium text-slate-700">
            Filter this row only
            <input
              className="mt-1 block h-9 w-full max-w-full rounded-lg border border-[#bccddd] bg-white px-3 text-center text-sm font-normal outline-none focus:border-[#3971ad] focus:ring-2 focus:ring-blue-100"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </label>
        </div>
        {filteredCells.length ? (
          <EvidenceTable cells={filteredCells} headers={headerByColumn} />
        ) : (
          <p className="mt-2 rounded-lg border border-slate-200 bg-white p-4 text-center text-sm text-slate-500">
            No original source cells match this row filter.
          </p>
        )}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}

function EvidenceTable({
  cells,
  headers,
  compact = false,
}: {
  cells: DetailCell[]
  headers: Map<number, unknown>
  compact?: boolean
}) {
  return (
    <div className={`mt-2 overflow-auto rounded-lg border border-[#b9cadb] bg-white ${compact ? '' : 'max-h-[45vh]'}`}>
      <table className="w-full min-w-[950px] border-collapse text-center text-xs">
        <thead className="sticky top-0 bg-[#e5edf6] text-[#294967]">
          <tr>
            <th className="border border-[#b9cadb] p-2">Column</th>
            <th className="border border-[#b9cadb] p-2">Original value</th>
            <th className="border border-[#b9cadb] p-2">Original type</th>
            <th className="border border-[#b9cadb] p-2">Number format</th>
            <th className="border border-[#b9cadb] p-2">Cached formula value</th>
            <th className="border border-[#b9cadb] p-2">Style</th>
          </tr>
        </thead>
        <tbody>
          {cells.map((cell) => (
            <tr className="align-top even:bg-[#f7faff]" key={cell.column}>
              <td className="border border-[#b9cadb] p-2 font-medium">
                {cellText(headers.get(cell.column)) === '—'
                  ? `Column ${cell.column}`
                  : cellText(headers.get(cell.column))}
              </td>
              <td className="whitespace-pre-wrap break-words border border-[#b9cadb] p-2">
                {cellText(cell.value)}
              </td>
              <td className="border border-[#b9cadb] p-2">{cell.dataType}</td>
              <td className="border border-[#b9cadb] p-2">{cell.numberFormat}</td>
              <td className="whitespace-pre-wrap break-words border border-[#b9cadb] p-2">
                {cellText(cell.cachedValue)}
              </td>
              <td className="border border-[#b9cadb] p-2">{cell.hasStyle ? 'Yes' : 'No'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}