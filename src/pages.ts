import { visible } from "./visible.ts"

const english = {
  backup: "Open this link on your backup device within two minutes. Keep it private.",
  join: "Create your passkey", recover: "Recover owner access", recovery: "Recovery code",
  link: "Share this one-use link privately. It expires in one hour. Reload to return.",
  origin: "Set GATE_ORIGIN to the gate’s address.",
  code: "Set GATE_SETUP_CODE to a random code of at least 24 characters.",
  shortCode: "GATE_SETUP_CODE is set but too short. Use at least 24 characters.",
  setup: "Set up your gate", name: "Your name", secret: "Setup code",
  passkey: "Passkey name (optional)",
  retire: "Your earlier passkeys will stop working when you create the new one.",
  confirm: "Continue", cancel: "Cancel",
  create: "Create a passkey", login: "Sign in with a passkey", logout: "Sign out",
  public: "Public key", id: "Key ID", hello: "Signed in as",
  error: "Couldn’t finish. Check your details and try again.",
  browser: "Try a different browser that supports passkeys.",
  limit: "Too many attempts. Wait one minute and try again.",
  home: "Home", projects: "Projects", people: "People", account: "Your account", activity: "Activity",
  menu: "Menu", copy: "Copy", copied: "Copied", copySelect: "Copy the selection",
  missing: "Page not found", forbidden: "You cannot open this page.",
}
const spanish: typeof english = {
  backup: "Abrí este enlace en tu otro dispositivo en dos minutos. Mantenelo en privado.",
  join: "Creá tu llave", recover: "Recuperar acceso de propietario", recovery: "Código de recuperación",
  link: "Compartí este enlace de un solo uso en privado. Vence en una hora. Recargá para volver.",
  origin: "Configurá GATE_ORIGIN con la dirección de la puerta.",
  code: "Configurá GATE_SETUP_CODE con un código aleatorio de al menos 24 caracteres.",
  shortCode: "GATE_SETUP_CODE ya está configurado, pero es demasiado corto. Usá al menos 24 caracteres.",
  setup: "Configurá tu puerta", name: "Tu nombre", secret: "Código de configuración",
  passkey: "Nombre de la llave (opcional)",
  retire: "Tus llaves anteriores van a dejar de funcionar cuando crees la nueva.",
  confirm: "Continuar", cancel: "Cancelar",
  create: "Crear una llave de acceso", login: "Entrar con una llave de acceso", logout: "Cerrar sesión",
  public: "Clave pública", id: "ID de clave", hello: "Sesión iniciada como",
  error: "No se pudo completar la operación. Revisá los datos y volvé a intentarlo.",
  browser: "Probá con otro navegador compatible con llaves de acceso.",
  limit: "Demasiados intentos. Esperá un minuto y volvé a intentarlo.",
  home: "Inicio", projects: "Proyectos", people: "Personas", account: "Tu cuenta", activity: "Actividad",
  menu: "Menú", copy: "Copiar", copied: "Copiado", copySelect: "Copiá la selección",
  missing: "Página no encontrada", forbidden: "No podés abrir esta página.",
}

export type Words = typeof english
export type Viewer = { name: string, owner: number }

export function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;")
}

export function language(request: Request) {
  const es = /^es\b/i.test(request.headers.get("accept-language") ?? "")
  return { es, t: es ? spanish : english }
}

export function when(iso: string) {
  const stamp = iso.replace("T", " ").replace(/\.\d+Z$/, "").replace(/Z$/, "")
  return `<time datetime="${escapeHtml(iso)}">${escapeHtml(stamp)} UTC</time>`
}

export function shortenMarked(marked: string, limit = 160) {
  if (marked.length <= limit) return marked
  let end = limit
  if (/[\uDC00-\uDFFF]/.test(marked[end] ?? "")) end--
  const slice = marked.slice(0, end)
  const open = slice.lastIndexOf("⟦")
  const close = slice.lastIndexOf("⟧")
  if (open > close) {
    if (open === 0) {
      const markerEnd = marked.indexOf("⟧")
      if (markerEnd >= 0) return marked.slice(0, markerEnd + 1) + (markerEnd + 1 < marked.length ? "…" : "")
    }
    end = open
  }
  if (end <= 0) return "…"
  return marked.slice(0, end) + "…"
}

export function planTitle(raw: string, es: boolean) {
  const marked = visible(raw)
  if (!marked.trim()) return { text: es ? "Sin título" : "Untitled", empty: true }
  return { text: shortenMarked(marked), empty: false }
}

export function shortVersion(version: string) {
  return version.length > 12 ? version.slice(0, 8) + "…" : version
}

function nav(path: string, user: Viewer, t: Words) {
  const items: [string, string][] = [["/", t.home]]
  if (user.owner) items.push(["/projects", t.projects], ["/people", t.people])
  items.push(["/account", t.account])
  if (user.owner) items.push(["/activity", t.activity])
  const current = (href: string) => href === "/" ? path === "/" : path === href || path.startsWith(href + "/")
  const links = items.map(([href, label]) =>
    `<a href="${href}"${current(href) ? ' aria-current="page"' : ""}>${label}</a>`).join("")
  return `<nav class="tabs">${links}</nav>
    <details class="menu"><summary>${t.menu}</summary><nav class="pop">${links}</nav></details>`
}

export function frame(request: Request, options: {
  title: string, body: string, status?: number, user?: Viewer, main?: string
}) {
  const { es, t } = language(request)
  const path = new URL(request.url).pathname
  const user = options.user
  const header = user
    ? `<header><div class="wrap bar"><a class="logo" href="/">poimo <span>gate</span></a>
        <span class="who">${t.hello} ${escapeHtml(user.name)}</span>${nav(path, user, t)}</div></header>`
    : `<header><div class="wrap bar"><strong class="logo">poimo <span>gate</span></strong></div></header>`
  return new Response(`<!doctype html><html lang="${es ? "es" : "en"}"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(options.title)}</title>
    <link rel="stylesheet" href="/gate.css">${header}
    <main class="wrap ${options.main ?? ""}">${options.body}</main>
    <script defer src="/auth.js"></script></html>`,
    { status: options.status ?? 200, headers: { "Content-Type": "text/html; charset=utf-8" } })
}

export function notice(request: Request, title: string, status: number, user?: Viewer) {
  return frame(request, { title, status, user, body: `<h1>${escapeHtml(title)}</h1>` })
}

type View = "origin" | "code" | "shortCode" | "setup" | "login" | "join" | "recover"

export function page(request: Request, view: View, status = 200) {
  const { t } = language(request)
  const feedback = `<p role="alert" data-error="${t.error}" data-browser="${t.browser}" data-limit="${t.limit}"></p>`
  let body: string
  if (view === "code" || view === "shortCode" || view === "origin") {
    body = `<h1>${t[view]}</h1>`
  } else {
    const setup = view !== "login"
    const action = view === "recover" ? "join" : view
    body = `<h1>${t[view]}</h1><form id="auth" method="post" action="/${action}">
      ${view === "recover" ? `<label>${t.recovery}<input type="password" name="grant" required></label>
        <input type="hidden" name="kind" value="recover">` : ""}
      ${view === "setup" ? `<label>${t.name}<input name="person" maxlength="80" autocomplete="name" required></label>
        <label>${t.secret}<input name="code" type="password" autocomplete="off" required></label>` : ""}
      ${setup ? `<label>${t.passkey}<input name="passkey" maxlength="80" autocomplete="off"></label>` : ""}
      ${view === "recover" ? `<p class="risk" data-retire>${t.retire}</p>` : view === "join" ? `<p class="risk" data-retire hidden>${t.retire}</p>` : ""}
      <button class="primary">${setup ? t.create : t.login}</button>
      ${feedback}${view === "login" ? `<p><a href="/recover">${t.recover}</a></p>` : ""}
      </form>
      <dialog class="link"><p data-backup="${t.backup}">${t.link}</p><output><a></a></output></dialog>
      ${view === "join" || view === "recover" ? `<dialog class="confirm"><ul class="confirm-who"></ul><p class="confirm-what"></p>
        <div class="confirm-actions"><button type="button" class="confirm-cancel">${t.cancel}</button>
        <button type="button" class="danger confirm-ok">${t.confirm}</button></div></dialog>` : ""}`
  }
  return frame(request, { title: "poimo gate", body, status, main: "auth" })
}

export const css = `
*{box-sizing:border-box}
body{margin:0;color:#18181b;background:#fafafa;font:400 .875rem/1.25rem ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
h1{font-size:1.5rem;line-height:2rem;letter-spacing:-.025em;margin:0 0 1.5rem;font-weight:600}
h2{font-size:.875rem;line-height:1.25rem;margin:1.5rem 0 .75rem;font-weight:600}
h1+h2{margin-top:0}
p{margin:.25rem 0 0}
a{color:inherit}
.wrap{max-width:68rem;margin:auto;padding:0 2rem}
header{background:#fff;border-bottom:1px solid #e4e4e7}
.bar{display:flex;align-items:center;gap:.75rem;min-height:3.5rem;flex-wrap:wrap;padding:.75rem 0 .25rem}
.logo{font-size:1rem;letter-spacing:-.025em;font-weight:600;text-decoration:none}
.logo span{font-weight:400;color:#71717a}
.who{margin-left:auto;color:#71717a;font-size:.8125rem}
.tabs{display:flex;gap:.25rem;width:100%}
.tabs a{display:block;padding:.5rem .75rem;color:#3f3f46;text-decoration:none;font-weight:500;border-bottom:2px solid transparent}
.tabs a[aria-current]{color:#18181b;border-color:#18181b}
.menu{display:none}
main.wrap{padding-top:2.5rem;padding-bottom:6rem}
main.auth{max-width:29rem}
label{display:block;font-weight:500;color:#3f3f46;margin:0 0 1rem}
input{display:block;width:100%;margin-top:.25rem;padding:.5rem .75rem;font:inherit;border:1px solid #d4d4d8;border-radius:6px;background:#fff}
input[type=checkbox]{width:auto;margin:0;flex:none;padding:0}
label.signer{display:flex;align-items:center;gap:.75rem;margin:0;padding:1rem 1.25rem;border-top:1px solid #f0f0f2;font-weight:400;color:#18181b}
label.signer:first-child{border:0}
form.change h2{margin-top:1rem}
form.change .signers,h2+.quiet{margin:0 0 1rem}
.quiet+form.change{margin-top:0}
button{font:inherit;font-weight:500;border-radius:6px;padding:.375rem .75rem;border:1px solid #d4d4d8;background:#fff;color:#18181b;cursor:pointer}
button:hover,a.quiet:hover{background:#f4f4f5}
button.primary{background:#18181b;color:#fff;border:0;min-height:2.75rem;padding:0 1.25rem;font-size:1rem}
button.primary:hover{background:#3f3f46}
button.danger{color:#b91c1c;border-color:#b91c1c}
button.danger:hover{background:#fef2f2}
.risk{margin-top:1rem;color:#b91c1c}
.confirm-who{margin:.5rem 0 0;padding-left:1.25rem}
.confirm-actions{display:flex;gap:.75rem;justify-content:flex-end;margin-top:1rem;flex-wrap:wrap}
.passkey{min-width:0}
.passkey .meta{display:block}
button:disabled{opacity:.5;cursor:not-allowed}
:focus-visible{outline:2px solid #18181b;outline-offset:2px}
.entry:focus-visible{outline-offset:-2px}
.panel{background:#fff;border:1px solid #e4e4e7;border-radius:8px;overflow:hidden}
.entry{display:grid;grid-template-columns:1fr 11rem 8rem;gap:1rem;align-items:center;padding:1rem 1.25rem;border-top:1px solid #f0f0f2;text-decoration:none;color:inherit}
.entry:first-child{border:0}
.plan{display:block;font-weight:500;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-ligatures:none;direction:ltr;unicode-bidi:isolate}
.untitled{display:block;font-weight:500;color:#3f3f46}
.refs,.meta,time{font-size:.8125rem;line-height:1.125rem;color:#71717a}
.state{display:flex;align-items:center;gap:.5rem;color:#3f3f46;font-size:.8125rem}
.state:before{content:"";width:.5rem;height:.5rem;border-radius:50%;background:#16a34a;flex:none}
.state.pending:before{background:#d97706}
.state.example:before{background:#71717a}
.empty{padding:2rem 1.25rem}
.keys{margin-top:2.25rem}
.keygrid{display:grid;grid-template-columns:.9fr 1.1fr;gap:1.5rem}
.keyline{display:flex;align-items:center;justify-content:space-between;gap:.75rem;margin-bottom:.5rem;color:#3f3f46}
code,pre{font:400 .8125rem/1.375rem ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;direction:ltr;unicode-bidi:isolate;font-variant-ligatures:none;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
code{user-select:all}
dd{margin:0}
.quiet{color:#71717a}
.stack{display:grid;gap:1rem}
.row{display:flex;justify-content:space-between;gap:1rem;align-items:center;padding:1rem 1.25rem;border-top:1px solid #f0f0f2}
.row:first-child{border:0}
.row p,.row>code{min-width:0}
.row form,.row button{flex:none}
.row button{white-space:nowrap;overflow-wrap:normal}
form.change,form.logout{margin:0}
.panel+.panel,.panel+form.change,.panel+form.logout,.panel+h2,form.change+.panel,form.change+form.logout,h2+form.change{margin-top:1rem}
dialog{max-width:min(80vw,26rem);overflow-wrap:anywhere;border:1px solid #d4d4d8;border-radius:8px;padding:1.5rem}
.review pre,.review .signed{white-space:pre-wrap;overflow-wrap:anywhere;font:1rem/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-ligatures:none;background:#fff;padding:1rem;direction:ltr;unicode-bidi:isolate;border:1px solid #e4e4e7;border-radius:4px}
.signbar{position:sticky;top:0;z-index:3;display:flex;align-items:center;justify-content:space-between;gap:1rem;margin:0 -2rem 1.5rem;padding:.75rem 2rem;background:#fff;border-bottom:1px solid #e4e4e7}
.signbar .names{min-width:0;flex:1}
.signbar .plan{font-size:1rem}
.signbar form{flex:none}
.signbar button{white-space:nowrap;overflow-wrap:normal}
.signbar #warning:empty{display:none}
.jump{display:none}
.reader{display:grid;grid-template-columns:12rem minmax(0,1fr);gap:2.5rem}
.index{position:sticky;top:6.5rem;max-height:calc(100vh - 8rem);overflow:auto;align-self:start}
.index a,.indexpop a{display:block;padding:.5rem .75rem;border-radius:6px;text-decoration:none;color:#3f3f46}
.index a[aria-current],.indexpop a[aria-current]{background:#f4f4f5;color:#18181b}
.index .plan,.indexpop .plan,.index .untitled,.indexpop .untitled{margin-top:.15rem;font-size:.8125rem;font-weight:400}
.review section{margin-top:2rem;scroll-margin-top:6.5rem}
.review section h2{font-size:1rem;line-height:1.5rem;padding:.75rem 0;border-top:2px solid #18181b}
.review .field{margin-bottom:1rem}
.review .field h3{color:#3f3f46;margin:0 0 .35rem;font-weight:500}
.review h2 .plan,.review h3 .plan{display:inline;padding:0;border:0;background:transparent;font-size:inherit}
[role=alert]{color:#b91c1c;scroll-margin-top:4.5rem;scroll-margin-bottom:var(--signbar-space,0px)}
ol.activity{padding-left:1.25rem}
@media(max-width:48rem){
.wrap{padding-inline:1rem}
.tabs{display:none}
.menu{display:block;margin-left:auto}
.menu summary{list-style:none;border:1px solid #d4d4d8;background:#fff;border-radius:1.5rem;padding:.75rem 1.5rem;font-weight:500;cursor:pointer}
.menu summary::-webkit-details-marker{display:none}
.menu{position:fixed;z-index:4;bottom:1rem;left:50%;transform:translateX(-50%)}
.pop{position:absolute;bottom:3.5rem;left:50%;transform:translateX(-50%);width:15rem;display:flex;flex-direction:column;padding:.5rem;border:1px solid #d4d4d8;border-radius:8px;background:#fff}
.pop a{display:block;padding:.75rem;border-radius:4px;text-decoration:none}
.who{margin-left:0}
.keygrid,.entry{display:block}
.entry,.row{padding:.75rem 1rem}
.row{flex-wrap:wrap}
.entry time{display:block;margin-top:.25rem}
.entry .state{margin-top:.25rem}
body:has(main.sign) .menu{position:relative;z-index:4;bottom:auto;left:auto;transform:none;margin-left:auto}
body:has(main.sign) .pop{top:calc(100% + .25rem);bottom:auto;left:auto;right:0;transform:none}
.signbar{position:fixed;top:auto;bottom:0;left:0;right:0;margin:0;padding:.75rem 1rem calc(.75rem + env(safe-area-inset-bottom));border-top:1px solid #d4d4d8;border-bottom:0}
.signbar .plan{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.jump{display:flex;align-items:center;gap:.75rem;position:sticky;top:0;z-index:3;margin:0 -1rem 1rem;padding:.5rem 1rem;background:#fff;border-bottom:1px solid #e4e4e7}
.jump .now{margin:0;font-weight:600}
.indexbtn summary{list-style:none;border:1px solid #d4d4d8;background:#fff;border-radius:6px;padding:.5rem .75rem;font-weight:500;cursor:pointer}
.indexbtn summary::-webkit-details-marker{display:none}
.indexpop{position:absolute;top:100%;left:1rem;right:1rem;max-height:55vh;overflow:auto;padding:.5rem;border:1px solid #d4d4d8;border-radius:8px;background:#fff}
.reader{display:block}
.index{display:none}
main.sign{padding-bottom:var(--signbar-space,8rem)}
.review section{scroll-margin-top:4.5rem}
.review section h2{position:sticky;top:3.25rem;background:#f4f4f5;padding:.75rem 1rem;border:0;border-bottom:1px solid #d4d4d8}
}
`

export const script = `
const alert = document.querySelector('[role=alert]')
const es = document.documentElement.lang === 'es'
if (location.pathname === '/join') addEventListener('hashchange', () => location.reload())
const fragment = location.pathname === '/join' ? location.hash.slice(1) : ''
if (fragment) history.replaceState(null, '', location.pathname)
const retire = document.querySelector('[data-retire]')
if (fragment && retire) {
  fetch('/join/peek', {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ grant: fragment })
  }).then(peek => peek.ok ? peek.json() : null).then(info => {
    if (info?.kind === 'replace') retire.hidden = false
  }).catch(() => {})
}
for (const el of document.querySelectorAll('time[datetime]')) {
  const date = new Date(el.dateTime)
  if (!Number.isNaN(date.getTime()))
    el.textContent = date.toLocaleString(es ? 'es-AR' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })
}
for (const button of document.querySelectorAll('[data-copy]')) button.addEventListener('click', async () => {
  const target = document.getElementById(button.getAttribute('data-copy'))
  if (!target) return
  try {
    await navigator.clipboard.writeText(target.textContent)
    button.textContent = es ? 'Copiado' : 'Copied'
  } catch {
    getSelection().selectAllChildren(target)
    button.textContent = es ? 'Copiá la selección' : 'Copy the selection'
  }
})
const bytes = s => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
const encode = b => btoa(String.fromCharCode(...new Uint8Array(b)))
  .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

async function post(form, step, data) {
  const r = await fetch(form.getAttribute("action") + '/' + step, {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data)
  })
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw { status: r.status, body }
  return body
}
function changeFields(form) {
  const fields = Object.fromEntries(new FormData(form))
  if (form.querySelector('[name=signer]')) {
    fields.signers = [...form.querySelectorAll('[name=signer]:checked')].map(box => box.value)
    fields.seen = [...form.querySelectorAll('[name=seen]')].map(box => box.value)
    delete fields.signer
  }
  return fields
}
function lostSigners(form) {
  const wanted = new Set([...form.querySelectorAll('[name=signer]:checked')].map(box => box.value))
  return [...form.querySelectorAll('[name=seen]')].map(box => box.value).filter(id => !wanted.has(id)).map(id => {
    const row = form.querySelector('[data-person="' + CSS.escape(id) + '"]')
    return row?.dataset.label || id
  })
}
function showSigners(form, signers) {
  const wanted = new Set(signers || [])
  for (const box of form.querySelectorAll('[name=signer]')) box.checked = wanted.has(box.value)
  for (const hidden of [...form.querySelectorAll('[name=seen]')]) hidden.remove()
  for (const id of wanted) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = 'seen'
    input.value = id
    form.append(input)
  }
}
function askLost(names) {
  const box = document.querySelector('dialog.confirm')
  if (!box || !names.length) return Promise.resolve(true)
  const who = box.querySelector('.confirm-who')
  who.replaceChildren()
  for (const name of names) {
    const item = document.createElement('li')
    item.append(document.createTextNode(name))
    who.append(item)
  }
  box.querySelector('.confirm-what').textContent = es
    ? 'Ya no van a poder firmar los planes de este proyecto ni abrir sus recibos anteriores.'
    : "They can no longer sign this project's plans or open its earlier receipts."
  box.showModal()
  return new Promise(resolve => {
    const finish = value => {
      box.close()
      resolve(value)
    }
    box.querySelector('.confirm-ok').onclick = () => finish(true)
    box.querySelector('.confirm-cancel').onclick = () => finish(false)
    box.oncancel = event => { event.preventDefault(); finish(false) }
  })
}

const section = document.querySelector('section[data-count]')
let proof
const words = es ? {
  goal: 'Objetivo', criteria: 'Criterios', plan: 'Plan', task: 'Tarea',
  title: 'Título', description: 'Descripción', text: 'Texto', id: 'Identificador',
  checks: 'Controles', kind: 'Tipo', repository: 'Repositorio', environment: 'Entorno',
  criterion: 'Criterio', check: 'Control'
} : {
  goal: 'Goal', criteria: 'Criteria', plan: 'Plan', task: 'Task',
  title: 'Title', description: 'Description', text: 'Text', id: 'Id',
  checks: 'Checks', kind: 'Kind', repository: 'Repository', environment: 'Environment',
  criterion: 'Criterion', check: 'Check'
}
function parseLabel(label) {
  let match = /^goal \\/ (title|description)$/.exec(label)
  if (match) return { id: 'goal', heading: words.goal, field: words[match[1]] }
  match = /^goal \\/ criteria$/.exec(label)
  if (match) return { id: 'criteria', heading: words.criteria, count: 'section' }
  match = /^goal \\/ criteria (\\d+)$/.exec(label)
  if (match) return { id: 'criteria', heading: words.criteria, field: words.criterion + ' ' + match[1] }
  match = /^plan \\/ text$/.exec(label)
  if (match) return { id: 'plan', heading: words.plan, field: words.text }
  match = /^task (\\d+) \\/ (id|title|description|kind|repository|environment)$/.exec(label)
  if (match) {
    const n = match[1]
    return { id: 'task-' + n, heading: words.task + ' ' + n, field: words[match[2]], taskTitle: match[2] === 'title' }
  }
  match = /^task (\\d+) \\/ checks$/.exec(label)
  if (match) {
    const n = match[1]
    return { id: 'task-' + n, heading: words.task + ' ' + n, count: 'checks' }
  }
  match = /^task (\\d+) \\/ checks (\\d+)$/.exec(label)
  if (match) {
    const n = match[1]
    return { id: 'task-' + n, heading: words.task + ' ' + n, field: words.check + ' ' + match[2] }
  }
}
function shortenMarked(marked, limit) {
  if (marked.length <= limit) return marked
  let end = limit
  if (/[\uDC00-\uDFFF]/.test(marked[end] ?? '')) end--
  const slice = marked.slice(0, end)
  const open = slice.lastIndexOf('⟦')
  const close = slice.lastIndexOf('⟧')
  if (open > close) {
    if (open === 0) {
      const markerEnd = marked.indexOf('⟧')
      if (markerEnd >= 0) return marked.slice(0, markerEnd + 1) + (markerEnd + 1 < marked.length ? '…' : '')
    }
    end = open
  }
  if (end <= 0) return '…'
  return marked.slice(0, end) + '…'
}
function addIndex(id, heading, title) {
  for (const nav of document.querySelectorAll('.index, .indexpop')) {
    let link = nav.querySelector('a[href="#' + id + '"]')
    if (!link) {
      link = document.createElement('a')
      link.href = '#' + id
      link.append(document.createTextNode(heading))
      nav.append(link)
    }
    if (title != null) {
      const blank = !String(title).trim()
      let copy = link.querySelector('.plan, .untitled')
      if (!copy) {
        copy = document.createElement('span')
        link.append(copy)
      }
      copy.className = blank ? 'untitled' : 'plan'
      copy.textContent = ''
      copy.append(document.createTextNode(blank ? (es ? 'Sin título' : 'Untitled') : shortenMarked(title, 80)))
    }
  }
}
function ensureSection(id, heading) {
  let host = document.getElementById(id)
  if (host) return host
  host = document.createElement('section')
  host.id = id
  host.tabIndex = -1
  const title = document.createElement('h2')
  title.append(document.createTextNode(heading))
  host.append(title)
  section.append(host)
  addIndex(id, heading)
  return host
}
function showCount(host, value, checks) {
  const label = checks ? (() => {
    let row = host.querySelector('[data-count-label]')
    if (!row) {
      row = document.createElement('h3')
      row.dataset.countLabel = '1'
      row.append(document.createTextNode(words.checks))
      host.append(row)
    }
    return row
  })() : host.querySelector('h2')
  let mark = label.querySelector('.plan')
  if (!mark) {
    label.append(document.createTextNode(' · '))
    mark = document.createElement('span')
    mark.className = 'plan signed'
    label.append(mark)
  }
  mark.textContent = ''
  mark.append(document.createTextNode(value))
}
function markCurrent() {
  const blocks = [...document.querySelectorAll('section[id]')]
  let current = blocks[0]
  for (const block of blocks) if (block.getBoundingClientRect().top <= 120) current = block
  const now = document.querySelector('.now')
  if (now) now.textContent = current ? current.querySelector('h2').childNodes[0].textContent : ''
  for (const link of document.querySelectorAll('.index a, .indexpop a')) {
    if (Boolean(current) && link.getAttribute('href') === '#' + current.id) link.setAttribute('aria-current', 'true')
    else link.removeAttribute('aria-current')
  }
}
function fitBar() {
  const bar = document.querySelector('.signbar')
  if (!bar || !document.querySelector('main.sign')) return
  const phone = matchMedia('(max-width:48rem)').matches
  const space = phone ? Math.ceil(bar.getBoundingClientRect().height) + 8 + 'px' : '0px'
  document.documentElement.style.setProperty('--signbar-space', space)
}
async function draw() {
  let field
  for (let i = 0; i < Number(section.dataset.count); i++) {
    const response = await fetch('/parts/' + section.dataset.id + '/' + i)
    if (!response.ok) throw Error()
    const part = await response.json()
    if (part.index !== i) throw Error()
    for (const [label, value] of part.fields) {
      if (!label) {
        if (!field) throw Error()
        field.append(document.createTextNode(value))
        continue
      }
      const info = parseLabel(label)
      if (!info) throw Error()
      const host = ensureSection(info.id, info.heading)
      if (info.count) {
        showCount(host, value, info.count === 'checks')
        field = undefined
        continue
      }
      const wrap = document.createElement('div')
      wrap.className = 'field'
      const name = document.createElement('h3')
      name.textContent = info.field
      field = document.createElement('pre')
      field.className = 'plan signed'
      field.append(document.createTextNode(value))
      wrap.append(name, field)
      host.append(wrap)
      if (info.taskTitle) addIndex(info.id, info.heading, value)
    }
    proof = part.proof
    markCurrent()
  }
  if (!proof) throw Error()
  document.querySelector('#sign button').disabled = false
  const target = location.hash && document.getElementById(location.hash.slice(1))
  if (target) target.scrollIntoView()
  fitBar()
  markCurrent()
}
if (section) {
  addEventListener('scroll', markCurrent, { passive: true })
  addEventListener('resize', fitBar)
  document.querySelector('.indexpop')?.addEventListener('click', event => {
    if (!(event.target instanceof Element) || !event.target.closest('a')) return
    const box = document.querySelector('.indexbtn')
    if (box) box.open = false
  })
  fitBar()
  draw().catch(() => { if (alert) alert.textContent = alert.dataset.error; fitBar() })
}
function askConfirm(form) {
  const box = document.querySelector('dialog.confirm')
  if (!box || !form.classList.contains('risk')) return Promise.resolve(true)
  const who = box.querySelector('.confirm-who')
  who.replaceChildren()
  for (const name of JSON.parse(form.dataset.who || '[]')) {
    const item = document.createElement('li')
    item.append(document.createTextNode(name))
    who.append(item)
  }
  box.querySelector('.confirm-what').textContent = form.dataset.what || ''
  box.showModal()
  return new Promise(resolve => {
    const finish = value => {
      box.close()
      resolve(value)
    }
    box.querySelector('.confirm-ok').onclick = () => finish(true)
    box.querySelector('.confirm-cancel').onclick = () => finish(false)
    box.oncancel = event => { event.preventDefault(); finish(false) }
  })
}
function waitContinue() {
  const box = document.querySelector('dialog.confirm')
  if (!box) return Promise.resolve(true)
  box.querySelector('.confirm-who').replaceChildren()
  box.querySelector('.confirm-what').textContent = retire?.textContent || ''
  box.showModal()
  return new Promise(resolve => {
    const finish = value => {
      box.close()
      resolve(value)
    }
    box.querySelector('.confirm-ok').onclick = () => finish(true)
    box.querySelector('.confirm-cancel').onclick = () => finish(false)
    box.oncancel = event => { event.preventDefault(); finish(false) }
  })
}
for (const form of document.querySelectorAll('#auth,.change,#sign')) form.onsubmit = async event => {
  const button = form.querySelector('button')
  event.preventDefault()
  if (form.classList.contains('risk') && !await askConfirm(form)) return
  const path = form.getAttribute('action')
  const fields = path === '/change' ? changeFields(form) : Object.fromEntries(new FormData(form))
  if (fields.action === 'save-signers' && !await askLost(lostSigners(form))) return
  button.disabled = true
  if (alert) alert.textContent = ''
  try {
    if (!window.PublicKeyCredential) throw 'browser'
    const setup = path === '/setup' || path === '/join'
    if (path === '/join' && !fields.kind) fields.grant = fragment
    const payload = path === '/sign' ? {snapshot: section.dataset.id, proof} : path === '/change' ? {change: fields} : fields
    const begun = await post(form, 'begin', payload)
    if (begun.unchanged) return location.reload()
    const {challenge, person, rpId, name: invited, ids, exclude, warning, kind} = begun
    if (warning) document.querySelector('#warning').textContent = warning
    fitBar()
    if (path === '/join' && (kind === 'replace' || fields.kind === 'recover') && retire?.hidden) {
      retire.hidden = false
      button.disabled = false
      if (!await waitContinue()) return
      button.disabled = true
    }
    const name = invited || form.elements.person?.value
    const common = { challenge: bytes(challenge), timeout: 110000 }
    const key = setup ? await navigator.credentials.create({publicKey: {
      ...common, rp: {id: rpId, name: 'poimo gate'}, user: {id: bytes(person), name, displayName: name},
      excludeCredentials: exclude?.map(id => ({type:'public-key', id:bytes(id)})),
      pubKeyCredParams: [-7, -257].map(alg => ({type:'public-key', alg})),
      authenticatorSelection: {residentKey:'required', requireResidentKey:true, userVerification:'required'},
      attestation:'none'
    }}) : await navigator.credentials.get({publicKey: {...common, rpId, userVerification:'required',
      allowCredentials: ids?.map(id => ({type:'public-key', id:bytes(id)}))}})
    const r = key.response
    const result = {challenge, person, name, passkey: fields.passkey || '', id:key.id, clientDataJSON:encode(r.clientDataJSON)}
    if (setup) {
      const pub = r.getPublicKey?.()
      if (!pub || !r.getAuthenticatorData || !r.getPublicKeyAlgorithm) throw 'browser'
      result.alg = r.getPublicKeyAlgorithm()
      result.publicKey = encode(pub)
      result.authenticatorData = encode(r.getAuthenticatorData())
    } else {
      result.authenticatorData = encode(r.authenticatorData)
      result.signature = encode(r.signature)
      result.userHandle = r.userHandle && encode(r.userHandle)
    }
    const finished = await post(form, 'finish', path === '/setup' ? result : {...payload, ...result})
    const {link, receipt} = finished
    if (receipt) return location.replace(receipt)
    if (link) {
      const hint = document.querySelector('dialog.link p')
      if (fields.action === 'add') hint.textContent = hint.dataset.backup
      const anchor = document.querySelector('output a')
      anchor.href = link
      anchor.textContent = link
      document.querySelector('dialog.link').showModal()
      button.disabled = false
      return
    }
    if (path === '/login' && location.pathname !== '/') return location.reload()
    if (path === '/change') return location.reload()
    location.replace('/')
  } catch (error) {
    const status = error && error.status
    if (status === 401) return location.reload()
    if (status === 409 && error.body?.error === 'changed') {
      if (form.querySelector('[name=signer]')) showSigners(form, error.body.signers)
      if (alert) alert.textContent = alert.dataset.changed
    } else if (error.body?.error === 'too-long' || status === 413) {
      if (alert) alert.textContent = alert.dataset.long
    } else if (alert) alert.textContent = alert.dataset[status === 429 ? 'limit' : error === 'browser' ? 'browser' : 'error']
    if (error.name === 'InvalidStateError') alert.textContent = document.documentElement.lang === 'es'
      ? 'Ya tenés una llave acá. Usá otro dispositivo.' : 'This device already has a passkey. Use another device.'
    fitBar()
    alert?.scrollIntoView({ block: "center" })
    button.disabled = form.getAttribute('action') === '/sign' && !proof
  }
}
`
