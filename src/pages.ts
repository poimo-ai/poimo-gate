const english = {
  origin: "Set GATE_ORIGIN to the gate’s address.",
  code: "Set GATE_SETUP_CODE to a random code of at least 24 characters.",
  setup: "Set up your gate", name: "Your name", secret: "Setup code",
  create: "Create a passkey", login: "Sign in with a passkey", logout: "Sign out",
  public: "Public key", id: "Key ID", hello: "Signed in as",
  error: "Couldn’t finish. Check your details and try again.",
  browser: "Try a different browser that supports passkeys.",
  limit: "Too many attempts. Wait one minute and try again.",
}
const spanish: typeof english = {
  origin: "Configurá GATE_ORIGIN con la dirección de la puerta.",
  code: "Configurá GATE_SETUP_CODE con un código aleatorio de al menos 24 caracteres.",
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

type View = "origin" | "code" | "setup" | "login" | { name: string, pub: string, kid: string }

export function page(request: Request, view: View, status = 200) {
  const es = /^es\b/i.test(request.headers.get("accept-language") ?? "")
  const t = es ? spanish : english
  let content
  if (typeof view === "object") {
    content = `<h1>${t.hello} ${escapeHtml(view.name)}</h1>
      <dl><dt>${t.public}</dt><dd>${view.pub}</dd><dt>${t.id}</dt><dd>${view.kid}</dd></dl>
      <form action="/logout" method="post"><button>${t.logout}</button></form>`
  } else if (view === "code" || view === "origin") {
    content = `<h1>${t[view]}</h1>`
  } else {
    const setup = view === "setup"
    content = `<h1>${t[view]}</h1><form id="auth" method="post" action="/${view}">
      ${setup ? `<label>${t.name}<input name="person" maxlength="80" autocomplete="name" required></label>
        <label>${t.secret}<input name="code" type="password" autocomplete="off" required></label>` : ""}
      <button>${setup ? t.create : t.login}</button>
      <p role="alert" data-error="${t.error}" data-browser="${t.browser}" data-limit="${t.limit}"></p>
      </form><script defer src="/auth.js"></script>`
  }
  return new Response(`<!doctype html><html lang="${es ? "es" : "en"}"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>poimo gate</title>
    <link rel="stylesheet" href="/gate.css"><main><strong>poimo gate</strong>${content}</main></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } })
}

export const css = `
body{margin:0;background:#f6f7f2;color:#192b28;font:1.1rem/1.5 system-ui}
main{max-width:29rem;margin:10vh auto;padding:1.4rem;overflow-wrap:anywhere}
strong{color:#156052}h1{font-size:1.7rem;line-height:1.2}
input,button{font:inherit;padding:.75rem;box-sizing:border-box;border-radius:.45rem;width:100%}
input{display:block;border:1px solid #657571;margin:.3rem 0 1rem}
button{cursor:pointer;background:#105649;color:white;border:0}button:disabled{opacity:.6}
dd{margin:.3rem 0 1.3rem;font:1rem/1.5 monospace}[role=alert]{color:#9e302a}
`

export const script = `
const form = document.querySelector('#auth')
const alert = form.querySelector('[role=alert]')
const button = form.querySelector('button')
const bytes = s => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
const encode = b => btoa(String.fromCharCode(...new Uint8Array(b)))
  .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

async function post(step, data) {
  const r = await fetch(form.action + '/' + step, {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data)
  })
  if (!r.ok) throw r.status
  return r.json()
}

form.onsubmit = async event => {
  event.preventDefault()
  button.disabled = true
  alert.textContent = ''
  try {
    if (!window.PublicKeyCredential) throw 'browser'
    const setup = form.getAttribute('action') === '/setup'
    const {challenge, person, rpId} = await post('begin', Object.fromEntries(new FormData(form)))
    const name = form.elements.person?.value
    const common = { challenge: bytes(challenge), timeout: 110000 }
    const key = setup ? await navigator.credentials.create({publicKey: {
      ...common, rp: {id: rpId, name: 'poimo gate'}, user: {id: bytes(person), name, displayName: name},
      pubKeyCredParams: [-7, -257].map(alg => ({type:'public-key', alg})),
      authenticatorSelection: {residentKey:'required', requireResidentKey:true, userVerification:'required'},
      attestation:'none'
    }}) : await navigator.credentials.get({publicKey: {...common, rpId, userVerification:'required'}})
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
    await post('finish', result)
    location.replace('/')
  } catch (error) {
    alert.textContent = alert.dataset[error === 429 ? 'limit' : error === 'browser' ? 'browser' : 'error']
    button.disabled = false
  }
}
`
