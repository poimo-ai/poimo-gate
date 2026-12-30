import { read } from "./format.ts"
import { canReadRef } from "./plans.ts"
import { escapeHtml, frame, language, planTitle, shortVersion, when, type Viewer } from "./pages.ts"
import { originals } from "./source.ts"
import type { current, Database } from "./store.ts"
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
      project: t("Add project", "Agregar proyecto"), approve: t("Make approver", "Dar permiso para firmar"),
      revoke: t("Revoke approval rights", "Quitar permiso para firmar"),
      "replace-token": t("Replace token", "Reemplazar token"),
      setup: t("Set up gate", "Configuración inicial"), "enroll-add": t("Added passkey", "Llave agregada"),
      "enroll-replace": t("Replaced keys", "Llaves reemplazadas"), "enroll-recover": t("Recovered account", "Cuenta recuperada"),
      "enroll-invite": t("Joined", "Se unió"),
    } as Record<string, string>,
  }
}

function form(action: string, label: string, inputs = "", primary = false) {
  return `<form class="change" method="post" action="/change">
    <input type="hidden" name="action" value="${action}">${inputs}
    <button${primary ? ' class="primary"' : ""}>${label}</button></form>`
}

function target(id: string) {
  return `<input type="hidden" name="target" value="${escapeHtml(id)}">`
}

function dialog(es: boolean) {
  const backup = es ? "Abrí este enlace en tu otro dispositivo en dos minutos. Mantenelo en privado."
    : "Open this link on your backup device within two minutes. Keep it private."
  const link = es ? "Compartí este enlace de un solo uso en privado. Vence en una hora. Recargá para volver."
    : "Share this one-use link privately. It expires in one hour. Reload to return."
  return `<dialog><p data-backup="${backup}">${link}</p><output><a></a></output></dialog>
    <p role="alert" data-error="${es ? "No se pudo completar la operación. Revisá los datos y volvé a intentarlo." : "Couldn’t finish. Check your details and try again."}"
      data-browser="${es ? "Probá con otro navegador compatible con llaves de acceso." : "Try a different browser that supports passkeys."}"
      data-limit="${es ? "Demasiados intentos. Esperá un minuto y volvé a intentarlo." : "Too many attempts. Wait one minute and try again."}"></p>`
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
  const list = projects.length ? `<div class="panel stack">${projects.map(({ ref }) =>
    `<p class="row"><a href="/projects/${escapeHtml(String(ref))}">${escapeHtml(String(ref))}</a></p>`).join("")}</div>`
    : `<div class="panel empty"><p>${t("No projects yet.", "Todavía no hay proyectos.")}</p></div>`
  const body = `<h1>${t("Projects", "Proyectos")}</h1>${list}
    ${form("project", actions.project!, `<label>${t("Project reference", "Referencia del proyecto")}<input name="target" required></label>
      <label>poimo token<input name="token" type="password" autocomplete="off" required></label>`, true)}
    ${dialog(es)}`
  return shell(request, home.user, t("Projects", "Proyectos"), body)
}

export function projectPage(request: Request, home: Home, ref: string) {
  const { es } = language(request)
  const { t, actions } = labels(es)
  if (!home.db.query("SELECT ref FROM projects WHERE ref=?", ref)[0])
    return shell(request, home.user, t("Page not found", "Página no encontrada"),
      `<h1>${t("Page not found", "Página no encontrada")}</h1>`, 404)
  const people = home.db.query("SELECT id,name,owner FROM people")
  const approvers = home.db.query("SELECT * FROM approvers WHERE project=?", ref)
  const project = escapeHtml(ref)
  const signers = people.map(person => {
    const approved = approvers.some(a => a.person === person.id)
    return `<div class="row"><p>${display(people, String(person.id))}</p>
      ${form(approved ? "revoke" : "approve", actions[approved ? "revoke" : "approve"]!,
        target(String(person.id)) + `<input type="hidden" name="project" value="${project}">`)}</div>`
  }).join("")
  const body = `<h1>${project}</h1>
    <h2>${t("Who may sign", "Quién puede firmar")}</h2><div class="panel">${signers}</div>
    <h2>${t("Token", "Token")}</h2>
    ${form("replace-token", actions["replace-token"]!, target(ref) +
      `<label>${t("New token", "Nuevo token")}<input name="token" type="password" autocomplete="off" required></label>`)}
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
      ${p.owner ? "" : form("replace", actions.replace!, target(String(p.id)))}</div>`).join("")}</div>
    ${dialog(es)}`
  return shell(request, home.user, t("People", "Personas"), body)
}

export function accountPage(request: Request, home: Home) {
  const { es, t: words } = language(request)
  const { t, actions } = labels(es)
  const keys = home.db.query("SELECT id FROM credentials WHERE person=? ORDER BY rowid", home.user.id)
  const body = `<h1>${t("Your account", "Tu cuenta")}</h1>
    <h2>${t("Your passkeys", "Tus llaves")}</h2>
    <div class="panel">${keys.map(({ id }) => `<div class="row"><p><code>${escapeHtml(String(id))}</code>
      ${id === home.user.credential ? t("(current)", "(actual)") : ""}</p>
      ${keys.length > 1 ? form("remove", actions.remove!, target(String(id))) : ""}</div>`).join("")}</div>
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
