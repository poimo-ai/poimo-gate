import { read } from "./format.ts"
import { canReadRef } from "./plans.ts"
import { escapeHtml, frame, language, planTitle, shortVersion, when, type Viewer } from "./pages.ts"
import { originals } from "./source.ts"
import { passkeyAdded, type current, type Database } from "./store.ts"
import type { Expected } from "./verify.ts"

export type Home = {
  db: Database
  user: NonNullable<ReturnType<typeof current>>
  pub: string
  kid: string
  env: { POIMO_URL?: string }
  session: string
}

function labels(es: boolean) {
  const t = (en: string, spanish: string) => es ? spanish : en
  return {
    t,
    actions: {
      add: t("Add a passkey", "Agregar llave"), remove: t("Remove", "Eliminar"),
      invite: t("Create invitation", "Crear invitación"), replace: t("Replace all passkeys", "Reemplazar todas las llaves"),
      project: t("Add project", "Agregar proyecto"), approve: t("Added signer", "Firmante agregado"),
      revoke: t("Removed signer", "Firmante quitado"),
      "save-signers": t("Save signers", "Guardar firmantes"),
      "replace-token": t("Replace token", "Reemplazar token"),
      setup: t("Set up gate", "Configuración inicial"), "enroll-add": t("Added passkey", "Llave agregada"),
      "enroll-replace": t("Replaced keys", "Llaves reemplazadas"), "enroll-recover": t("Recovered account", "Cuenta recuperada"),
      "enroll-invite": t("Joined", "Se unió"),
    } as Record<string, string>,
  }
}

function form(action: string, label: string, inputs = "", primary = false, risk?: { who: string[], what: string }) {
  const danger = risk ? ` class="change risk" data-who="${escapeHtml(JSON.stringify(risk.who))}" data-what="${escapeHtml(risk.what)}"`
    : ` class="change"`
  return `<form${danger} method="post" action="/change">
    <input type="hidden" name="action" value="${action}">${inputs}
    <button${primary ? ' class="primary"' : risk ? ' class="danger"' : ""}>${label}</button></form>`
}

function target(id: string) {
  return `<input type="hidden" name="target" value="${escapeHtml(id)}">`
}

function dialog(es: boolean) {
  const backup = es ? "Abrí este enlace en tu otro dispositivo en dos minutos. Mantenelo en privado."
    : "Open this link on your backup device within two minutes. Keep it private."
  const link = es ? "Compartí este enlace de un solo uso en privado. Vence en una hora. Recargá para volver."
    : "Share this one-use link privately. It expires in one hour. Reload to return."
  const go = es ? "Continuar" : "Continue"
  const cancel = es ? "Cancelar" : "Cancel"
  return `<dialog class="link"><p data-backup="${backup}">${link}</p><output><a></a></output></dialog>
    <dialog class="confirm"><ul class="confirm-who"></ul><p class="confirm-what"></p>
      <div class="confirm-actions"><button type="button" class="confirm-cancel">${cancel}</button>
      <button type="button" class="danger confirm-ok">${go}</button></div></dialog>
    <p role="alert" data-error="${es ? "No se pudo completar la operación. Revisá los datos y volvé a intentarlo." : "Couldn’t finish. Check your details and try again."}"
      data-browser="${es ? "Probá con otro navegador compatible con llaves de acceso." : "Try a different browser that supports passkeys."}"
      data-limit="${es ? "Demasiados intentos. Esperá un minuto y volvé a intentarlo." : "Too many attempts. Wait one minute and try again."}"
      data-changed="${es ? "Los firmantes cambiaron mientras esta página estaba abierta. Se muestra la lista actual. No se guardó nada." : "The signers changed while this page was open. The current list is shown. Nothing was saved."}"
      data-long="${es ? "Esta lista de firmantes es demasiado larga. No se guardó nada." : "This signer list is too long. Nothing was saved."}"></p>`
}

function signerList(people: Record<string, string | number>[], checked: Set<string>) {
  return people.map(person => {
    const id = String(person.id)
    const label = escapeHtml(String(person.name)) + " · " + escapeHtml(id.slice(0, 10))
    return `<label class="signer" data-person="${escapeHtml(id)}" data-label="${escapeHtml(String(person.name) + " · " + id.slice(0, 10))}">
      <input type="checkbox" name="signer" value="${escapeHtml(id)}"${checked.has(id) ? " checked" : ""}> ${label}</label>`
  }).join("")
}

function seenFields(ids: string[]) {
  return ids.map(id => `<input type="hidden" name="seen" value="${escapeHtml(id)}">`).join("")
}

function display(people: Record<string, string | number>[], id: string) {
  const person = people.find(p => p.id === id)
  return person ? escapeHtml(String(person.name)) + " · " + escapeHtml(id.slice(0, 10)) : escapeHtml(id)
}

function shell(request: Request, user: Viewer, title: string, body: string, status = 200) {
  return frame(request, { title, user, status, body })
}

type Signature = {
  id: string, title: string, empty: boolean, project: string, goal: string, version: string,
  signedAt: string, delivered: number, example: boolean, position: number
}

export function recentSignatures(home: Home, es: boolean) {
  const { db, user, env, session } = home
  const rows = db.query(`SELECT receipts.id, receipts.ref, receipts.envelope, receipts.delivered, receipts.snapshot,
    receipts.rowid AS position FROM receipts JOIN snapshots ON snapshots.id=receipts.snapshot WHERE snapshots.person=?`, user.id)
  const readable: { row: typeof rows[number], ref: Expected, example: boolean, signedAt: string }[] = []
  for (const row of rows) {
    let ref: Expected
    try { ref = JSON.parse(String(row.ref)) } catch { continue }
    if (!canReadRef(db, env, session, ref)) continue
    try {
      const example = ref.project === "example"
      const receipt = read(example ? "example-receipt" : "receipt",
        Uint8Array.from(atob(JSON.parse(String(row.envelope)).receipt), c => c.charCodeAt(0)))
      readable.push({ row, ref, example, signedAt: receipt.signed_at })
    } catch { /* Skip a receipt the gate cannot read. */ }
  }
  readable.sort((a, b) => b.signedAt.localeCompare(a.signedAt) || Number(b.row.position) - Number(a.row.position))
  const items: Signature[] = []
  for (const { row, ref, example, signedAt } of readable) {
    if (items.length === 20) break
    try {
      const stored = db.query("SELECT originals FROM snapshots WHERE id=?", String(row.snapshot))[0]
      const goal = read("goal", originals(JSON.parse(String(stored?.originals))).goal)
      const title = planTitle(goal.title, es)
      items.push({
        id: String(row.id), title: title.text, empty: title.empty, project: ref.project, goal: ref.goal,
        version: ref.version, signedAt, delivered: Number(row.delivered), example,
        position: Number(row.position),
      })
    } catch { /* Skip a receipt the gate cannot read. */ }
  }
  return items
}

export function homePage(request: Request, home: Home) {
  const { es, t } = language(request)
  const copy = labels(es).t
  const rows = recentSignatures(home, es)
  const list = rows.length ? `<div class="panel">${rows.map(row => {
    const state = row.example ? copy("Example only", "Solo ejemplo")
      : row.delivered ? copy("Received", "Recibido") : copy("Pending", "Pendiente")
    const kind = row.example ? "example" : row.delivered ? "" : "pending"
    return `<a class="entry" href="/receipts/${escapeHtml(row.id)}">
      <div><span class="${row.empty ? "untitled" : "plan"}">${escapeHtml(row.title)}</span>
      <p class="refs">${escapeHtml(row.project)} · ${escapeHtml(row.goal)} · ${escapeHtml(shortVersion(row.version))}</p></div>
      ${when(row.signedAt)}<span class="state ${kind}">${state}</span></a>`
  }).join("")}</div>` : `<div class="panel empty"><p>${copy("No signed plans yet.", "Todavía no hay planes firmados.")}</p></div>`
  const examples = home.user.owner ? `<p class="quiet"><a class="quiet" href="/plans/example/short/1">${copy("Short example", "Ejemplo corto")}</a>
    · <a class="quiet" href="/plans/example/large/1">${copy("Large example", "Ejemplo largo")}</a></p>` : ""
  const body = `<h1>${copy("Recently signed plans", "Planes firmados recientemente")}</h1>
    ${list}${examples}
    <section class="keys"><h2>${copy("Gate identity", "Identidad de la puerta")}</h2>
    <div class="keygrid">
      <div><div class="keyline">${t.public}<button type="button" data-copy="pub">${t.copy}</button></div>
        <dl><dd><code id="pub">${escapeHtml(home.pub)}</code></dd></dl></div>
      <div><div class="keyline">${t.id}<button type="button" data-copy="kid">${t.copy}</button></div>
        <dl><dd><code id="kid">${escapeHtml(home.kid)}</code></dd></dl></div>
    </div></section>`
  return shell(request, home.user, copy("Home", "Inicio"), body)
}

export function projectsPage(request: Request, home: Home) {
  const { es } = language(request)
  const { t, actions } = labels(es)
  const projects = home.db.query("SELECT ref FROM projects ORDER BY ref")
  const people = home.db.query("SELECT id,name,owner FROM people ORDER BY owner DESC, name, id")
  const owner = new Set(people.filter(person => person.owner).map(person => String(person.id)))
  const list = projects.length ? `<div class="panel stack">${projects.map(({ ref }) =>
    `<p class="row"><a href="/projects/${escapeHtml(String(ref))}">${escapeHtml(String(ref))}</a></p>`).join("")}</div>`
    : `<div class="panel empty"><p>${t("No projects yet.", "Todavía no hay proyectos.")}</p></div>`
  const body = `<h1>${t("Projects", "Proyectos")}</h1>${list}
    ${form("project", actions.project!, `<label>${t("Project reference", "Referencia del proyecto")}<input name="target" required></label>
      <label>poimo token<input name="token" type="password" autocomplete="off" required></label>
      <h2>${t("Who signs", "Quién firma")}</h2><div class="panel signers">${signerList(people, owner)}</div>`, true)}
    ${dialog(es)}`
  return shell(request, home.user, t("Projects", "Proyectos"), body)
}

export function projectPage(request: Request, home: Home, ref: string) {
  const { es } = language(request)
  const { t, actions } = labels(es)
  if (!home.db.query("SELECT ref FROM projects WHERE ref=?", ref)[0])
    return shell(request, home.user, t("Page not found", "Página no encontrada"),
      `<h1>${t("Page not found", "Página no encontrada")}</h1>`, 404)
  const people = home.db.query("SELECT id,name,owner FROM people ORDER BY owner DESC, name, id")
  const current = home.db.query("SELECT person FROM approvers WHERE project=? ORDER BY person", ref).map(row => String(row.person))
  const project = escapeHtml(ref)
  const empty = current.length ? "" : `<p class="quiet">${t("Nobody can sign this project's plans.", "Nadie puede firmar los planes de este proyecto.")}</p>`
  const body = `<h1>${project}</h1>
    <h2 id="signers">${t("Who signs", "Quién firma")}</h2>${empty}
    <form class="change" method="post" action="/change">
      <input type="hidden" name="action" value="save-signers">
      <input type="hidden" name="project" value="${project}">
      ${seenFields(current)}
      <div class="panel signers">${signerList(people, new Set(current))}</div>
      <button class="primary">${actions["save-signers"]}</button>
    </form>
    <h2>${t("Token", "Token")}</h2>
    ${form("replace-token", actions["replace-token"]!, target(ref) +
      `<label>${t("New token", "Nuevo token")}<input name="token" type="password" autocomplete="off" required></label>`,
      false, { who: [ref], what: t(
        "The old token stops being used at once, including for receipts still waiting to be sent.",
        "El token anterior deja de usarse al instante, también para los recibos que todavía esperan envío.") })}
    ${dialog(es)}`
  return shell(request, home.user, ref, body)
}

export function peoplePage(request: Request, home: Home) {
  const { es } = language(request)
  const { t, actions } = labels(es)
  const people = home.db.query("SELECT id,name,owner FROM people")
  const body = `<h1>${t("People", "Personas")}</h1>
    ${form("invite", actions.invite!, `<label>${t("Invitee name", "Nombre del invitado")}<input name="target" maxlength="80" required></label>`, true)}
    <div class="panel">${people.map(p => `<div class="row"><p>${display(people, String(p.id))}</p>
      ${p.owner ? "" : form("replace", actions.replace!, target(String(p.id)), false, {
        who: [String(p.name)],
        what: t("Nothing changes until this person opens the link and creates the new passkey. Then all of their earlier passkeys stop working.",
          "Nada cambia hasta que esta persona abra el enlace y cree la llave nueva. Entonces dejan de funcionar todas sus llaves anteriores."),
      })}</div>`).join("")}</div>
    ${dialog(es)}`
  return shell(request, home.user, t("People", "Personas"), body)
}

export function accountPage(request: Request, home: Home) {
  const { es, t: words } = language(request)
  const { t, actions } = labels(es)
  const keys = home.db.query("SELECT id FROM credentials WHERE person=? ORDER BY rowid", home.user.id)
  const body = `<h1>${t("Your account", "Tu cuenta")}</h1>
    <h2>${t("Your passkeys", "Tus llaves")}</h2>
    <div class="panel">${keys.map(({ id }) => {
      const key = String(id)
      const info = passkeyAdded(home.db, home.user.id, key)
      const current = key === home.user.credential
      const short = key.slice(0, 10)
      const title = info.name ? escapeHtml(info.name) : escapeHtml(short)
      const date = info.added ? when(info.added) : t("Date unknown", "Fecha desconocida")
      const what = t("This passkey stops working, its sessions end, and the links it created are cancelled.",
        "Esta llave deja de funcionar, se cierran sus sesiones y se cancelan los enlaces que creó.")
        + (current ? t(" This is the passkey you are using now, so you will be signed out.",
          " Es la llave que estás usando ahora, así que se va a cerrar tu sesión.") : "")
      return `<div class="row"><div class="passkey"><p>${title}${info.name ? ` · <code>${escapeHtml(short)}</code>` : ""}
        ${current ? t("(current)", "(actual)") : ""}</p>
        <p class="meta">${date}</p></div>
      ${keys.length > 1 ? form("remove", actions.remove!, target(key), false, {
        who: [info.name || short, home.user.name], what,
      }) : ""}</div>`
    }).join("")}</div>
    ${form("add", actions.add!, "", true)}
    <form class="logout" action="/logout" method="post"><button>${words.logout}</button></form>
    ${dialog(es)}`
  return shell(request, home.user, t("Your account", "Tu cuenta"), body)
}

export function activityPage(request: Request, home: Home) {
  const { es } = language(request)
  const { t, actions } = labels(es)
  const people = home.db.query("SELECT id,name,owner FROM people")
  let rows = ""
  for (const row of home.db.query("SELECT * FROM events ORDER BY id DESC LIMIT 100"))
    rows += `<li>${when(String(row.timestamp))} · ${display(people, String(row.actor))} · ${actions[String(row.action)] ?? escapeHtml(String(row.action))} · ${display(people, String(row.target))}</li>`
  const body = `<h1>${t("Activity", "Actividad")}</h1><ol class="activity">${rows}</ol>`
  return shell(request, home.user, t("Activity", "Actividad"), body)
}
