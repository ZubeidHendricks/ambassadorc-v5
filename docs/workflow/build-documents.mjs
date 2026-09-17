import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { chromium } from '../../frontend/node_modules/playwright/index.mjs'

const dir = path.dirname(new URL(import.meta.url).pathname)
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
function wrap(value, length) {
  const lines = ['']
  for (const word of value.split(' ')) {
    const last = lines.length - 1
    if (lines[last] && `${lines[last]} ${word}`.length > length) lines.push(word)
    else lines[last] += `${lines[last] ? ' ' : ''}${word}`
  }
  return lines
}
function box(x, y, w, h, title, kind, description = [], tone = 'blue') {
  const colors = { blue: ['#eaf3fb', '#28658f'], gray: ['#f0f3f6', '#617487'], teal: ['#e6f5f4', '#20766d'], amber: ['#fff5e6', '#9b651c'] }
  const [fill, stroke] = colors[tone]
  const titles = wrap(title, Math.floor((w - 22) / 7.4))
  const descY = y + 28 + titles.length * 18 + 9
  return `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><text x="${x + w / 2}" y="${y + 18}" text-anchor="middle" font-size="10" fill="${stroke}">[${escape(kind)}]</text>${titles.map((line, i) => `<text x="${x + w / 2}" y="${y + 39 + i * 18}" text-anchor="middle" font-size="14" font-weight="700" fill="#14334d">${escape(line)}</text>`).join('')}${description.map((line, i) => `<text x="${x + w / 2}" y="${descY + i * 16}" text-anchor="middle" font-size="11.5" fill="#40596c">${escape(line)}</text>`).join('')}</g>`
}
function label(x, y, text, color = '#456177') {
  const width = text.length * 5.9 + 12
  return `<g><rect x="${x - width / 2}" y="${y - 13}" width="${width}" height="19" rx="4" fill="#fcfdff"/><text x="${x}" y="${y}" text-anchor="middle" font-size="11" fill="${color}">${escape(text)}</text></g>`
}
const arrow = points => `<polyline points="${points}" fill="none" stroke="#648198" stroke-width="1.8" marker-end="url(#arrow)"/>`
const boundary = (x, y, w, h, text) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="none" stroke="#8aa1b5" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${x + 12}" y="${y + 20}" font-size="12" font-weight="700" fill="#5a7388">${escape(text)}</text>`
const svg = (height, content, title) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 ${height}" role="img" aria-label="${escape(title)}" font-family="Arial, Helvetica, sans-serif"><title>${escape(title)}</title><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="#648198"/></marker></defs>${content}</svg>`
const diagrams = {
  workflow: svg(435,
    `<text x="15" y="28" fill="#20766d" font-size="13" font-weight="700">NATIVE OPERATIONAL LANE</text>` +
    arrow('175,135 205,135') + arrow('365,135 395,135') + arrow('555,135 585,135') +
    box(15,65,160,140,'Sales capture','UI + API',['Submit Validation saves','Native sale + QA check']) +
    box(205,65,160,140,'Native QA approval','Decision',['PASSED + QA_APPROVED','Other guards still apply']) +
    box(395,65,160,140,'Generate call files','In-process job',['00:00 SAST or manual','Private files—not sent']) +
    box(585,65,160,140,'Feedback / master','Operator import',['Preview then commit CSV','No policy activation']) +
    label(570,224,'Operator-supplied feedback') +
    `<text x="15" y="278" fill="#617487" font-size="13" font-weight="700">FOXPRO / STAGING LANE</text>` +
    arrow('220,359 275,359') +
    box(15,300,205,110,'Sync-backed QA','Mailbox',['Chosen when sync tables exist']) +
    box(275,300,210,110,'FoxPro + staging','Writeback',['Status + SubStatus + audit']) +
    box(525,300,220,110,'No native-export bridge','Current limitation',['Does not approve native sales'],'amber'),
    'Actual workflow: separate native export and FoxPro QA lanes'),
  context: svg(530,
    arrow('125,120 125,156 280,156 280,190') +
    arrow('635,120 635,156 480,156 480,190') +
    arrow('520,225 690,225 690,120') +
    arrow('260,300 130,300 130,395') +
    arrow('220,395 220,352 340,352 340,335') +
    arrow('740,447 751,447 751,75 735,75') +
    box(25,20,200,100,'Sales agent','Person',['Capture and inspect sales'],'teal') +
    box(535,20,200,100,'QA / administrator','Person',['Review and operate exports'],'teal') +
    box(240,190,280,145,'AmbassadorC','Software system',['Sales, QA, internal export files,','feedback and repair operations']) +
    box(20,395,220,110,'FoxPro / SQL Server','External system',['Legacy source + QA writeback'],'gray') +
    box(520,395,220,110,'Provider ecosystem','External systems',['Netcash / Q-Link','Guardrisk feedback source'],'gray') +
    label(170,144,'Capture / inspect · HTTPS') +
    label(582,144,'Review / import · HTTPS') +
    label(625,247,'Private file downloads') +
    label(128,281,'QA writeback · MSSQL') +
    label(280,377,'Scheduled ETL · MSSQL') +
    label(631,370,'Operator feedback CSV') +
    box(269,400,220,103,'No automatic delivery','Workflow boundary',['Call files are internal formats'],'amber'),
    'C4 level 1: AmbassadorC system context'),
  containers: svg(550,
    boundary(15,115,730,408,'AmbassadorC software-system boundary') +
    arrow('280,54 175,54 175,157') +
    arrow('290,211 390,211') +
    arrow('390,268 290,268') +
    arrow('535,302 535,330 440,330 440,362') +
    box(280,10,200,82,'Authorized staff','Person',[],'teal') +
    box(60,157,230,140,'Web application','Container · React',['Runs in the user’s browser','Forms, tabs and reports','Bearer-authenticated API calls']) +
    box(390,157,290,145,'Backend application','Container · Node / Express',['REST API + static SPA serving','In-process sync/export timers','Policy, QA and feedback logic']) +
    box(230,362,300,130,'PostgreSQL','Container · database',['Native operations + sync staging','Encrypted historical / export data','Audit and workflow records'],'teal') +
    label(175,110,'Access UI · HTTPS') +
    label(340,193,'JSON / REST') +
    label(340,290,'HTML / JS') +
    label(617,333,'Prisma / SQL') +
    `<text x="380" y="542" text-anchor="middle" font-size="11" fill="#52677a">Logical runtime view—not a claim about live instance count or hosting geography.</text>`,
    'C4 level 2: browser application, backend process and PostgreSQL'),
  components: svg(620,
    boundary(15,15,730,430,'Backend container · selected QA / export components') +
    arrow('175,177 175,277') +
    arrow('175,387 175,492') +
    arrow('310,119 366,119 366,541 450,541') +
    arrow('650,177 738,177 738,541 720,541') +
    arrow('585,387 585,492') +
    box(40,62,270,115,'QA router / lane selection','Component · Express',['List mailbox; validate verdict','Native decisions or legacy writeback']) +
    box(450,62,270,115,'Eligibility + export builder','Component · TypeScript',['Timer / manual invocation','Lock, generate and encrypt files']) +
    box(40,277,270,110,'FoxPro writeback adapter','Component · MSSQL',['Resolve source ID; update one row','Then update local staging / audit']) +
    box(450,277,270,110,'Feedback + repair handlers','Component · Express',['Preview / confirmed CSV commit','Deduplicate, order and review repairs']) +
    box(40,492,270,103,'FoxPro / SQL Server','External data system',['Legacy SalesData'],'gray') +
    box(450,492,270,103,'PostgreSQL','Database container',['Native, staging, files and audits'],'teal') +
    label(175,228,'Legacy verdict') + label(175,446,'Write source row · MSSQL') +
    label(378,250,'Read / native QA writes') +
    label(622,223,'Locked export writes') +
    label(600,446,'Commit outcome · SQL'),
    'C4 level 3: QA lane selection, legacy writeback, export and feedback components'),
}
const css = await fs.readFile(path.join(dir, 'document-style.css'), 'utf8')
const executablePath = execFileSync('which', ['chromium'], {encoding:'utf8'}).trim()
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] })
try {
  for (const [name, title] of [['architecture','Sales Operations — C4 Architecture'], ['user-manual','Sales Operations — User Manual']]) {
    let body = await fs.readFile(path.join(dir, `${name}.body.html`), 'utf8')
    body = body.replace(/<div class="diagram" data-diagram="([^"]+)"><\/div>/g, (_, key) => `<div class="diagram">${diagrams[key]}</div>`)
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AmbassadorC | ${title}</title><style>${css}</style></head><body>${body}</body></html>`
    const htmlPath = path.join(dir, `${name}.html`)
    await fs.writeFile(htmlPath, html)
    const page = await browser.newPage({ viewport: {width: 960, height: 1200} })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(pathToFileURL(htmlPath).href, {waitUntil:'load'})
    await page.emulateMedia({media:'print'})
    const sections = await page.locator('.page').count()
    await page.pdf({
      path: path.join(dir, `${name}.pdf`), format: 'A4', printBackground: true, preferCSSPageSize: true, tagged: true, outline: true,
      displayHeaderFooter: true, headerTemplate: '<span></span>',
      footerTemplate: '<div style="width:100%;font:8px Arial;color:#63798c;padding:0 55px;display:flex;justify-content:space-between"><span>AmbassadorC · Source baseline 17 September 2026</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
    })
    console.log(`${name}: ${sections} designed sections; browser errors: ${errors.length}`)
    await page.close()
  }
} finally { await browser.close() }