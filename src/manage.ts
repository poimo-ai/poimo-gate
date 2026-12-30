import type { current, Database } from "./store.ts"

export type Home = { db: Database, user: NonNullable<ReturnType<typeof current>>, pub: string, kid: string }

export function management({ db, user }: Home, es: boolean, escape: (s: string) => string) {
  const t = (en: string, spanish: string) => es ? spanish : en
  const labels: Record<string, string> = {
    add: t("Add a passkey", "Agregar llave"), remove: t("Remove", "Eliminar"),
    invite: t("Create invitation", "Crear invitación"), replace: t("Replace all passkeys", "Reemplazar todas las llaves"),
    project: t("Add project", "Agregar proyecto"), approve: t("Make approver", "Dar permiso para firmar"),
    revoke: t("Revoke approval rights", "Quitar permiso para firmar"),
    "replace-token": t("Replace token", "Reemplazar token"),
    setup: t("Set up gate", "Configuración inicial"), "enroll-add": t("Added passkey", "Llave agregada"),
    "enroll-replace": t("Replaced keys", "Llaves reemplazadas"), "enroll-recover": t("Recovered account", "Cuenta recuperada"),
    "enroll-invite": t("Joined", "Se unió"),
  }
  const form = (action: string, inputs = "") => `<form class="change" method="post" action="/change">
    <input type="hidden" name="action" value="${action}">${inputs}<button>${labels[action]}</button></form>`
  const target = (id: string) => `<input type="hidden" name="target" value="${escape(id)}">`
  const keys = db.query("SELECT id FROM credentials WHERE person=? ORDER BY rowid", user.id)
  let html = `<h2>${t("Your passkeys", "Tus llaves")}</h2>` + keys.map(({ id }) =>
    `<p><code>${escape(String(id))}</code> ${id === user.credential ? t("(current)", "(actual)") : ""}</p>
    ${keys.length > 1 ? form("remove", target(String(id))) : ""}`).join("") + form("add")
  if (!user.owner) return html
  html += `<h2>${t("Example plans", "Planes de ejemplo")}</h2>
    <a href="/plans/example/short/1">${t("Short example", "Ejemplo corto")}</a> ·
    <a href="/plans/example/large/1">${t("Large example", "Ejemplo largo")}</a>`
  const people = db.query("SELECT id,name,owner FROM people")
  const display = (id: string) => {
    const person = people.find(p => p.id === id)
    return person ? escape(String(person.name)) + " · " + escape(id.slice(0, 10)) : escape(id)
  }
  html += `<h2>${t("People", "Personas")}</h2>
    ${form("invite", `<label>${t("Invitee name", "Nombre del invitado")}<input name="target" maxlength="80" required></label>`)}
    ${people.map(p => `<p>${display(String(p.id))}</p>${p.owner ? "" : form("replace", target(String(p.id)))}`).join("")}
    <h2>${t("Projects", "Proyectos")}</h2>
    ${form("project", `<label>${t("Project reference", "Referencia del proyecto")}<input name="target" required></label>
      <label>poimo token<input name="token" type="password" autocomplete="off" required></label>`)}`
  const approvers = db.query("SELECT * FROM approvers")
  for (const { ref } of db.query("SELECT ref FROM projects")) {
    const project = escape(String(ref))
    html += `<h3>${project}</h3>` + form("replace-token", target(String(ref)) +
      `<label>${t("New token", "Nuevo token")}<input name="token" type="password" autocomplete="off" required></label>`)
    for (const person of people) {
      const approved = approvers.some(a => a.project === ref && a.person === person.id)
      html += `<p>${display(String(person.id))}</p>` + form(approved ? "revoke" : "approve",
        target(String(person.id)) + `<input type="hidden" name="project" value="${project}">`)
    }
  }
  html += `<h2>${t("Activity", "Actividad")}</h2><ol>`
  for (const row of db.query("SELECT * FROM events ORDER BY id DESC LIMIT 100"))
    html += `<li>${row.timestamp} · ${display(String(row.actor))} · ${labels[String(row.action)]} · ${display(String(row.target))}</li>`
  return html + "</ol>"
}
