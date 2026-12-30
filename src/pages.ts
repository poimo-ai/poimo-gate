import { management, type Home } from "./manage.ts"

const english = {
  backup: "Open this link on your backup device within two minutes. Keep it private.",
  join: "Create your passkey", recover: "Recover owner access", recovery: "Recovery code",
  link: "Share this one-use link privately. It expires in one hour. Reload to return.",
  origin: "Set GATE_ORIGIN to the gate’s address.",
  code: "Set GATE_SETUP_CODE to a random code of at least 24 characters.",
  shortCode: "GATE_SETUP_CODE is set but too short. Use at least 24 characters.",
  setup: "Set up your gate", name: "Your name", secret: "Setup code",
  create: "Create a passkey", login: "Sign in with a passkey", logout: "Sign out",
  public: "Public key", id: "Key ID", hello: "Signed in as",
  error: "Couldn’t finish. Check your details and try again.",
  browser: "Try a different browser that supports passkeys.",
  limit: "Too many attempts. Wait one minute and try again.",
}
const spanish: typeof english = {
  backup: "Abrí este enlace en tu otro dispositivo en dos minutos. Mantenelo en privado.",
  join: "Creá tu llave", recover: "Recuperar acceso de propietario", recovery: "Código de recuperación",
  link: "Compartí este enlace de un solo uso en privado. Vence en una hora. Recargá para volver.",
  origin: "Configurá GATE_ORIGIN con la dirección de la puerta.",
  code: "Configurá GATE_SETUP_CODE con un código aleatorio de al menos 24 caracteres.",
  shortCode: "GATE_SETUP_CODE ya está configurado, pero es demasiado corto. Usá al menos 24 caracteres.",
  setup: "Configurá tu puerta", name: "Tu nombre", secret: "Código de configuración",
  create: "Crear una llave de acceso", login: "Entrar con una llave de acceso", logout: "Cerrar sesión",
  public: "Clave pública", id: "ID de clave", hello: "Sesión iniciada como",
  error: "No se pudo completar la operación. Revisá los datos y volvé a intentarlo.",
  browser: "Probá con otro navegador compatible con llaves de acceso.",
  limit: "Demasiados intentos. Esperá un minuto y volvé a intentarlo.",
}

export function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;")
}

type View = "origin" | "code" | "shortCode" | "setup" | "login" | Home | "join" | "recover"

export function page(request: Request, view: View, status = 200) {
  const es = /^es\b/i.test(request.headers.get("accept-language") ?? "")
  const t = es ? spanish : english
  const feedback = `<p role="alert" data-error="${t.error}" data-browser="${t.browser}" data-limit="${t.limit}"></p>`
  let content
  if (typeof view === "object") {
    content = `<h1>${t.hello} ${escapeHtml(view.user.name)}</h1>
      <dl><dt>${t.public}</dt><dd>${view.pub}</dd><dt>${t.id}</dt><dd>${view.kid}</dd></dl>
      <form action="/logout" method="post"><button>${t.logout}</button></form>
      <dialog><p data-backup="${t.backup}">${t.link}</p><output><a></a></output></dialog>${feedback}
      ${management(view, es, escapeHtml)}<script defer src="/auth.js"></script>`
  } else if (view === "code" || view === "shortCode" || view === "origin") {
    content = `<h1>${t[view]}</h1>`
  } else {
    const setup = view !== "login"
    const action = view === "recover" ? "join" : view
    content = `<h1>${t[view]}</h1><form id="auth" method="post" action="/${action}">
      ${view === "recover" ? `<label>${t.recovery}<input type="password" name="grant" required></label>
        <input type="hidden" name="kind" value="recover">` : ""}
      ${view === "setup" ? `<label>${t.name}<input name="person" maxlength="80" autocomplete="name" required></label>
        <label>${t.secret}<input name="code" type="password" autocomplete="off" required></label>` : ""}
      <button>${setup ? t.create : t.login}</button>
      ${feedback}${view === "login" ? `<a href="/recover">${t.recover}</a>` : ""}
      </form><script defer src="/auth.js"></script>`
  }
  return new Response(`<!doctype html><html lang="${es ? "es" : "en"}"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>poimo gate</title>
    <link rel="stylesheet" href="/gate.css"><main><strong>poimo gate</strong>${content}</main></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } })
}

export const css = `
dialog{max-width:min(80vw,26rem);overflow-wrap:anywhere}form,li{margin-bottom:1rem}
.review{max-width:52rem;margin-top:1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;
font:1rem/1.55 monospace;font-variant-ligatures:none;background:white;padding:1rem;direction:ltr;unicode-bidi:isolate}
body{margin:0;background:#f6f7f2;color:#192b28;font:1.1rem/1.5 system-ui}
main{max-width:29rem;margin:10vh auto;padding:1.4rem;overflow-wrap:anywhere}
strong{color:#156052}h1{font-size:1.7rem;line-height:1.2}
input,button{font:inherit;padding:.75rem;box-sizing:border-box;border-radius:.45rem;width:100%}
input{display:block;border:1px solid #657571;margin:.3rem 0 1rem}
button{cursor:pointer;background:#105649;color:white;border:0}button:disabled{opacity:.6}
dd{margin:.3rem 0 1.3rem;font:1rem/1.5 monospace}[role=alert]{color:#9e302a}
`

export const script = `
const alert = document.querySelector('[role=alert]')
if (location.pathname === '/join') addEventListener('hashchange', () => location.reload())
const fragment = location.hash.slice(1)
if (fragment) history.replaceState(null, '', location.pathname)
const bytes = s => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
const encode = b => btoa(String.fromCharCode(...new Uint8Array(b)))
  .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

async function post(form, step, data) {
  const r = await fetch(form.getAttribute("action") + '/' + step, {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data)
  })
  if (!r.ok) throw r.status
  return r.json()
}

const section = document.querySelector('section[data-count]')
let proof
async function draw() {
  let field
  for (let i = 0; i < Number(section.dataset.count); i++) {
    const response = await fetch('/parts/' + section.dataset.id + '/' + i)
    if (!response.ok) throw Error()
    const part = await response.json()
    if (part.index !== i) throw Error()
    for (const [label, value] of part.fields) {
      if (label) {
        const heading = document.createElement('h2')
        heading.textContent = label
        field = document.createElement('pre')
        section.append(heading, field)
      }
      field.append(document.createTextNode(value))
    }
    proof = part.proof
  }
  if (!proof) throw Error()
  document.querySelector('#sign button').disabled = false
}
if (section) draw().catch(() => { alert.textContent = alert.dataset.error })
for (const form of document.querySelectorAll('#auth,.change,#sign')) form.onsubmit = async event => {
  const button = form.querySelector('button')
  event.preventDefault()
  button.disabled = true
  alert.textContent = ''
  try {
    if (!window.PublicKeyCredential) throw 'browser'
    const path = form.getAttribute('action')
    const setup = path === '/setup' || path === '/join'
    const fields = Object.fromEntries(new FormData(form))
    if (path === '/join' && !fields.kind) fields.grant = fragment
    const payload = path === '/sign' ? {snapshot: section.dataset.id, proof} : path === '/change' ? {change: fields} : fields
    const {challenge, person, rpId, name: invited, ids, exclude, warning} = await post(form, 'begin', payload)
    if (warning) document.querySelector('#warning').textContent = warning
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
    const result = {challenge, person, name, id:key.id, clientDataJSON:encode(r.clientDataJSON)}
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
    const {link, receipt} = await post(form, 'finish', path === '/setup' ? result : {...payload, ...result})
    if (receipt) return location.replace(receipt)
    if (link) {
      const hint = document.querySelector('dialog p')
      if (fields.action === 'add') hint.textContent = hint.dataset.backup
      const anchor = document.querySelector('output a')
      anchor.href = link
      anchor.textContent = link
      document.querySelector('dialog').showModal()
      return
    }
    if (path === '/login' && location.pathname !== '/') return location.reload()
    location.replace('/')
  } catch (error) {
    if (error === 401) return location.reload()
    alert.textContent = alert.dataset[error === 429 ? 'limit' : error === 'browser' ? 'browser' : 'error']
    if (error.name === 'InvalidStateError') alert.textContent = document.documentElement.lang === 'es'
      ? 'Ya tenés una llave acá. Usá otro dispositivo.' : 'This device already has a passkey. Use another device.'
    alert.scrollIntoView()
    button.disabled = false
  }
}
`
