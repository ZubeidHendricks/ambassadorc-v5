import { type ChangeEvent, type RefObject } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { type MasterRegisterPreview, type MasterRegisterType } from '@/lib/api'

type Props = {
  fileInputRef: RefObject<HTMLInputElement | null>
  file: File | null
  password: string
  registerType: MasterRegisterType
  preview: MasterRegisterPreview | null
  confirmed: boolean
  action: 'preview' | 'commit' | null
  busy: boolean
  onFile: (event: ChangeEvent<HTMLInputElement>) => void
  onPassword: (value: string) => void
  onType: (value: MasterRegisterType) => void
  onPreview: () => void
  onConfirm: (value: boolean) => void
  onCommit: () => void
}

function flagLabel(flag: string) {
  if (flag.startsWith('DUPLICATE_ID_NUMBER:')) {
    return 'Duplicate ID number in this workbook'
  }
  return flag.replaceAll('_', ' ')
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-blue-100 bg-white/80 p-3 text-center shadow-sm">
      <div className="text-xl font-bold text-[#183b63]">{value.toLocaleString()}</div>
      <div className="mt-0.5 text-xs text-slate-600">{label}</div>
    </div>
  )
}

export function ImportPanel({
  fileInputRef,
  file,
  password,
  registerType,
  preview,
  confirmed,
  action,
  busy,
  onFile,
  onPassword,
  onType,
  onPreview,
  onConfirm,
  onCommit,
}: Props) {
  const inputClass = 'mt-1.5 block w-full rounded-lg border border-[#bccddd] bg-white px-3 py-2 text-sm text-slate-800 shadow-sm outline-none transition focus:border-[#3971ad] focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-100'

  return (
    <section className="rounded-xl border border-[#cdd9e6] bg-white p-4 shadow-sm sm:p-5">
      <h2 className="font-semibold text-[#1e3854]">Preview password-encrypted workbook</h2>
      <p className="mt-1 text-sm text-slate-600">
        Select the historical register category only for archive organization. It does not interpret product,
        deduction, payment, or policy meaning.
      </p>

      <div className="mt-4 grid gap-3 md:grid-cols-3">
        <label className="text-sm font-medium text-slate-700">
          Historical register
          <select
            className={inputClass}
            value={registerType}
            disabled={busy}
            onChange={(event) => onType(event.target.value as MasterRegisterType)}
          >
            <option value="LIFESAVER_24">LifeSaver 24</option>
            <option value="LEGAL">Legal</option>
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">
          Password-encrypted XLSX
          <input
            ref={fileInputRef}
            className={inputClass}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={busy}
            onChange={onFile}
          />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Workbook password
          <input
            className={inputClass}
            type="password"
            autoComplete="off"
            value={password}
            disabled={busy}
            onChange={(event) => onPassword(event.target.value)}
          />
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <span className="text-sm text-slate-600">
          {file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MB` : 'No workbook selected'}
        </span>
        <Button disabled={!file || !password || busy} onClick={onPreview}>
          {action === 'preview' && <Loader2 className="h-4 w-4 animate-spin" />}
          {action === 'preview' ? 'Decrypting preview…' : 'Preview all retained rows'}
        </Button>
      </div>

      {preview && (
        <div className="mt-5 rounded-xl border border-blue-200 bg-[#eef6ff] p-4">
          <h3 className="font-semibold text-blue-950">Preview complete</h3>
          <p className="mt-1 text-sm text-blue-950">{preview.notice}</p>

          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Count label="Retained source rows" value={preview.retainedRows} />
            <Count label="Historical data rows" value={preview.dataRows} />
            <Count label="Warnings retained" value={preview.warningCount} />
            <Count label="Sheets (including hidden)" value={preview.sheets.length} />
          </div>

          <div className="mt-3 overflow-x-auto rounded-lg border border-[#bdd3e8] bg-white">
            <table className="min-w-full border-collapse text-center text-xs">
              <thead className="bg-[#e5eff9] text-[#294967]">
                <tr>
                  <th className="border border-[#bdd3e8] p-2">Sheet</th>
                  <th className="border border-[#bdd3e8] p-2">State</th>
                  <th className="border border-[#bdd3e8] p-2">Header row</th>
                  <th className="border border-[#bdd3e8] p-2">Columns</th>
                  <th className="border border-[#bdd3e8] p-2">Retained / data rows</th>
                </tr>
              </thead>
              <tbody>
                {preview.sheets.map((entry) => (
                  <tr key={`${entry.name}-${entry.state}`}>
                    <td className="border border-[#bdd3e8] p-2 font-medium">{entry.name}</td>
                    <td className="border border-[#bdd3e8] p-2">{entry.state}</td>
                    <td className="border border-[#bdd3e8] p-2">{entry.headerRow || 'Not recognized'}</td>
                    <td className="border border-[#bdd3e8] p-2">{entry.columns.toLocaleString()}</td>
                    <td className="border border-[#bdd3e8] p-2">
                      {entry.retainedRows.toLocaleString()} / {entry.dataRows.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {preview.warnings.length > 0 && (
            <details className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              <summary className="cursor-pointer font-medium">
                {preview.warningCount.toLocaleString()} preserved warning(s) — view first {preview.warnings.length}
              </summary>
              <ul className="mt-2 list-inside list-disc">
                {preview.warnings.map((warning, index) => (
                  <li key={`${warning.sheet}-${warning.row}-${warning.flag}-${index}`}>
                    {warning.sheet}, row {warning.row}: {flagLabel(warning.flag)}
                  </li>
                ))}
              </ul>
              {preview.warningsTruncated && (
                <p className="mt-2 text-xs">
                  The archive will retain all warnings; this preview intentionally lists only the first 100.
                </p>
              )}
            </details>
          )}

          <label className="mt-4 flex items-start gap-2 text-sm text-blue-950">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 rounded border-blue-300"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => onConfirm(event.target.checked)}
            />
            <span>
              I confirm that <b>all</b> previewed rows, including duplicate, incomplete, malformed, hidden-sheet,
              formula, and warning rows, must be retained as historical records. I understand this does not activate
              sales or change operations.
            </span>
          </label>
          <Button className="mt-3" disabled={!confirmed || busy} onClick={onCommit}>
            {action === 'commit' && <Loader2 className="h-4 w-4 animate-spin" />}
            {action === 'commit' ? 'Committing atomically…' : 'Confirm and retain all historical rows'}
          </Button>
        </div>
      )}
    </section>
  )
}