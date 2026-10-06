import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import './SecurityHandbook.css'

type Chapter = { id: string; title: string; content: string }

export default function SecurityHandbook() {
  const [html, setHtml] = useState('')
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const location = useLocation()
  const navigate = useNavigate()

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch('/api/integrations/handbook/document', {
          headers: { Authorization: `Bearer ${localStorage.getItem('ambassador_token') ?? ''}` },
          signal: controller.signal,
        })
        const result = await response.json()
        if (!response.ok || !result.success) throw new Error(result.error || 'Could not load the handbook.')
        const doc = new DOMParser().parseFromString(result.html, 'text/html')
        // Content is a fixed, server-owned document, never user-submitted HTML.
        doc.querySelectorAll('script').forEach(script => script.remove())
        const pages = Array.from(doc.querySelectorAll('main section')).map(section => ({
          id: section.id,
          title: section.querySelector('h2')?.textContent || section.id,
          content: section.innerHTML,
        }))
        if (!pages.length) throw new Error('The handbook contains no readable sections.')
        setHtml(result.html)
        setChapters(pages)
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load the handbook.')
      }
    }
    void load()
    return () => controller.abort()
  }, [])

  const selected = chapters.find(chapter => chapter.id === location.hash.slice(1)) ?? chapters[0]
  function select(id: string) {
    navigate({ pathname: location.pathname, hash: `#${id}` })
    setNotice('')
  }
  function download() {
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'cortex-team-security-handbook.html'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <div className="security-handbook p-4 sm:p-6">
    <header className="mb-5">
      <h1 className="text-2xl font-bold">Security Handbook</h1>
      <p className="text-sm text-slate-600">Data protection, recovery and ransomware procedures · Draft for approval</p>
      <p className="text-sm text-slate-600">Internal access: administrators only. Download the offline copy for authorised team members without Cortex access.</p>
    </header>
    {error ? <div role="alert" className="rounded border border-red-200 bg-red-50 p-4">{error}</div>
      : !selected ? <p role="status">Loading handbook…</p>
      : <>
        <div className="mb-5 flex flex-wrap items-center gap-2">
          <button className="rounded border bg-white px-3 py-2 text-sm" onClick={async () => {
            try {
              await navigator.clipboard.writeText(window.location.href)
              setNotice('Page link copied. Recipients need administrator access.')
            } catch { setNotice('Copy the page address from your browser to share this section.') }
          }}>Copy page link</button>
          <button className="rounded border bg-white px-3 py-2 text-sm" onClick={download}>Download full handbook</button>
          <span role="status" className="text-sm text-slate-600">{notice}</span>
        </div>
        <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
          <nav aria-label="Handbook chapters" className="self-start rounded-xl border bg-white p-3">
            {chapters.map((chapter, index) => <a key={chapter.id}
              href={`#${chapter.id}`} aria-current={selected.id === chapter.id ? 'page' : undefined}
              onClick={event => { event.preventDefault(); select(chapter.id) }}
              className={`mb-1 block rounded p-2 text-sm ${selected.id === chapter.id ? 'bg-teal-50 font-semibold text-teal-800' : 'text-slate-700 hover:bg-slate-50'}`}>
              {String(index + 1).padStart(2, '0')} · {chapter.title}
            </a>)}
          </nav>
          <article aria-label={selected.title} className="handbook-content min-w-0 rounded-xl border bg-white p-5 sm:p-8"
            onClick={event => {
              const anchor = (event.target as HTMLElement).closest('a')
              const href = anchor?.getAttribute('href')
              if (href?.startsWith('#') && chapters.some(chapter => `#${chapter.id}` === href)) {
                event.preventDefault()
                select(href.slice(1))
              }
            }}
            dangerouslySetInnerHTML={{ __html: selected.content }} />
        </div>
      </>}
  </div>
}
