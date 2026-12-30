import { read, write, type Document } from "./format.ts"
import { decode, encode, verifyAssertion, type Assertion } from "./passkey.ts"
import { advance, credential, current, random, spend, type Database } from "./store.ts"
import { base64, EnvelopeLimit, exactSource, fetchPlan, inspect, limit, originals, Oversize, request, sample, SourceStatus, standIn, type Remote } from "./source.ts"
import { parts, visible } from "./visible.ts"
import { escapeHtml, frame, page, planTitle, shortVersion, when, type Viewer } from "./pages.ts"
import type { Expected } from "./verify.ts"

export type PlanSettings = {
  POIMO_URL?: string
  remote?: Remote
  schedule?: () => Promise<void>
}
type Context = { db: Database, env: PlanSettings, session: string, site: { origin: string, rpId: string } }
type Snapshot = { id: string, person: string, ref: string, hashes: string, count: number, latest: string, proof: string }
type Body = Assertion & { challenge: string, userHandle?: string, snapshot: string, proof: string }

function access(ctx: Context, ref: Expected) {
  const { db, env, session } = ctx
  const user = current(db, session)
  if (!user) throw Error()
  if (ref.project === "example") {
    if (!user.owner || !["short", "large"].includes(ref.goal) || ref.version !== "1") throw Error()
    return { user, token: "example" }
  }
  if (ref.source !== env.POIMO_URL) throw Error()
  const project = db.query(`SELECT token FROM projects JOIN approvers ON projects.ref=approvers.project
    WHERE ref=? AND person=?`, ref.project, user.id)[0]
  if (!project) throw Error()
  return { user, token: String(project.token) }
}

function load(ctx: Context, id: string) {
  const snap = ctx.db.query("SELECT id,person,ref,hashes,count,latest,proof FROM snapshots WHERE id=?", id)[0] as Snapshot
  const ref: Expected = JSON.parse(snap.ref)
  const { user, token } = access(ctx, ref)
  if (user.id !== snap.person) throw Error()
  return { snap, ref, user, token }
}

function consistent(db: Database, ref: string, hashes: string) {
  if (db.query("SELECT id FROM receipts WHERE ref=? AND hashes<>? LIMIT 1", ref, hashes).length)
    throw Error("signed version changed")
}

async function openPlan(ctx: Context, ref: Expected) {
  const { db, env } = ctx
  const { user, token } = access(ctx, ref)
  const remote = ref.project === "example" ? standIn(sample(ref, ref.goal === "large"), token, new Set()) : env.remote ?? fetch
  const { latest, docs, originals } = await fetchPlan(ref, token, remote)
  const result = await inspect(docs)
  const hashes = JSON.stringify(result.hashes)
  const chunks = parts(result.fields)
  const id = random()
  db.atomic(() => {
    access(ctx, ref)
    consistent(db, JSON.stringify(ref), hashes)
    db.query("INSERT INTO snapshots VALUES (?,?,?,?,?,?,?,?)", id, user.id, JSON.stringify(ref), hashes,
      JSON.stringify(originals), chunks.length, latest, random())
    chunks.forEach((chunk, i) => db.query("INSERT INTO parts VALUES (?,?,?)", id, i, JSON.stringify(chunk)))
  })
  return new Response(null, { status: 303, headers: { Location: "/read/" + id } })
}

async function refresh(ctx: Context, id: string) {
  const { snap, ref, token } = load(ctx, id)
  if (ref.project === "example") return ref.version
  const { latest, docs } = await fetchPlan(ref, token, ctx.env.remote ?? fetch)
  if (JSON.stringify((await inspect(docs)).hashes) !== snap.hashes) throw Error("changed version")
  ctx.db.query("UPDATE snapshots SET latest=? WHERE id=?", latest, id)
  return latest
}

function warning(ref: Expected, latest: string, es: boolean) {
  if (!latest) return es ? "No se pudo verificar la última versión." : "Could not verify the latest version."
  if (ref.version === latest) return ""
  return (es ? "Hay otra versión. La última es " : "Another version is available. Latest version is ") + latest
}

function html(req: Request, user: Viewer, title: string, body: string, status = 200) {
  return frame(req, { title, user, status, main: "review", body: `<h1>${title}</h1>${body}` })
}

export function canReadRef(db: Database, env: PlanSettings, session: string, ref: Expected) {
  return !closedAccess({ db, env, session, site: { origin: "", rpId: "" } }, ref)
}

const reasons = ["access", "address", "project", "approver", "token", "version", "answer", "unusable"] as const
type Reason = typeof reasons[number]
type ReasonText = Record<Reason, { owner: readonly [string, string], other: readonly [string, string] }>

const reasonText: ReasonText = {
  access: {
    owner: ["You cannot open this plan here. Ask the gate's owner for access.",
      "No podés abrir este plan acá. Pedile acceso al propietario de la puerta."],
    other: ["You cannot open this plan here. Ask the gate's owner for access.",
      "No podés abrir este plan acá. Pedile acceso al propietario de la puerta."],
  },
  address: {
    owner: ["POIMO_URL is missing or is not poimo's exact address. Set POIMO_URL to poimo's exact address.",
      "Falta POIMO_URL o no es la dirección exacta de poimo. Configurá POIMO_URL con la dirección exacta de poimo."],
    other: ["POIMO_URL is missing or is not poimo's exact address. Ask the gate's owner to set POIMO_URL to poimo's exact address.",
      "Falta POIMO_URL o no es la dirección exacta de poimo. Pedile al propietario de la puerta que configure POIMO_URL con la dirección exacta de poimo."],
  },
  project: {
    owner: ["This project is not in the gate. Open Projects and choose Add project, with the reference and token poimo shows.",
      "Este proyecto no está en la puerta. Abrí Proyectos y elegí Agregar proyecto, con la referencia y el token que muestra poimo."],
    other: ["You cannot open this plan here. Ask the gate's owner for access.",
      "No podés abrir este plan acá. Pedile acceso al propietario de la puerta."],
  },
  approver: {
    owner: ["You are not a signer for this project. Open the project's Who signs list.",
      "No figurás en Quién firma de este proyecto. Abrí esa lista en la página del proyecto."],
    other: ["You cannot open this plan here. Ask the gate's owner for access.",
      "No podés abrir este plan acá. Pedile acceso al propietario de la puerta."],
  },
  token: {
    owner: ["poimo refused this project's token. Check the project's reference; if it is right, replace the token in poimo and then on the project's page with Replace token.",
      "poimo rechazó el token de este proyecto. Revisá la referencia del proyecto; si es correcta, reemplazá el token en poimo y después en la página del proyecto con Reemplazar token."],
    other: ["poimo refused this project's token. Ask the gate's owner to check the project's reference and, if it is right, replace the token in poimo and then on the project's page with Replace token.",
      "poimo rechazó el token de este proyecto. Pedile al propietario de la puerta que revise la referencia del proyecto y, si es correcta, reemplace el token en poimo y después en la página del proyecto con Reemplazar token."],
  },
  version: {
    owner: ["poimo does not have that plan version. Open the link again from the goal in poimo; if it repeats, check POIMO_URL.",
      "poimo no tiene esa versión del plan. Abrí el enlace de nuevo desde el objetivo en poimo; si se repite, revisá POIMO_URL."],
    other: ["poimo does not have that plan version. Open the link again from the goal in poimo; if it repeats, ask the gate's owner to check POIMO_URL.",
      "poimo no tiene esa versión del plan. Abrí el enlace de nuevo desde el objetivo en poimo; si se repite, pedile al propietario de la puerta que revise POIMO_URL."],
  },
  answer: {
    owner: ["poimo did not answer. Try again in a moment.",
      "poimo no respondió. Probá de nuevo en un momento."],
    other: ["poimo did not answer. Try again in a moment.",
      "poimo no respondió. Probá de nuevo en un momento."],
  },
  unusable: {
    owner: ["The gate cannot use poimo's answer. Try again; if it repeats, do not sign and check POIMO_URL and poimo.",
      "La puerta no puede usar la respuesta de poimo. Probá de nuevo; si se repite, no firmes y revisá POIMO_URL y poimo."],
    other: ["The gate cannot use poimo's answer. Try again; if it repeats, do not sign and ask the gate's owner to check POIMO_URL and poimo.",
      "La puerta no puede usar la respuesta de poimo. Probá de nuevo; si se repite, no firmes y pedile al propietario de la puerta que revise POIMO_URL y poimo."],
  },
}

function unavailable(req: Request, user: Viewer, reason: Reason, owner: boolean, es: boolean, project?: string) {
  const pair = reasonText[reason][owner ? "owner" : "other"]
  const list = reason === "approver" && owner && project
    ? `<p><a href="/projects/${escapeHtml(project)}#signers">${es ? "Quién firma" : "Who signs"}</a></p>` : ""
  return html(req, user, es ? "Plan no disponible" : "Plan unavailable", `<p>${pair[es ? 1 : 0]}</p>${list}`, 403)
}

function reasonOf(error: unknown): Reason {
  if (error instanceof SourceStatus) {
    if (error.redirected) return "unusable"
    if (error.status === 401) return "token"
    if (error.status === 404) return "version"
    if (error.status === 0 || error.status === 429 || error.status >= 500) return "answer"
    return "unusable"
  }
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
    return "answer"
  if (error instanceof Error && error.message === "reference mismatch") return "address"
  return "unusable"
}

function closedAccess(ctx: Context, ref: Expected): Reason | undefined {
  const { db, env } = ctx
  const user = current(db, ctx.session)
  if (!user) return "access"
  if (ref.project === "example") {
    if (!user.owner || !["short", "large"].includes(ref.goal) || ref.version !== "1") return "access"
    return
  }
  const owner = Boolean(user.owner)
  const allowed = db.query("SELECT 1 FROM approvers WHERE project=? AND person=?", ref.project, user.id)[0]
  if (!owner && !allowed) return "access"
  if (ref.source !== env.POIMO_URL || !exactSource(env.POIMO_URL)) return "address"
  if (!db.query("SELECT 1 FROM projects WHERE ref=?", ref.project)[0]) return owner ? "project" : "access"
  if (!allowed) return "approver"
}

function held(ctx: Context, req: Request, id: string, es: boolean) {
  const user = current(ctx.db, ctx.session)
  const owner = Boolean(user?.owner)
  const snap = ctx.db.query("SELECT id,person,ref,hashes,count,latest,proof FROM snapshots WHERE id=?", id)[0] as Snapshot | undefined
  if (!user || !snap || user.id !== snap.person) return unavailable(req, user ?? { name: "", owner: 0 }, "access", owner, es)
  const ref: Expected = JSON.parse(snap.ref)
  const reason = closedAccess(ctx, ref)
  if (reason) return unavailable(req, user, reason, owner, es, ref.project)
  return { snap, ref }
}

export async function planPage(ctx: Context, req: Request, path: string) {
  const es = /^es\b/i.test(req.headers.get("accept-language") ?? "")
  const t = (en: string, spanish: string) => es ? spanish : en
  const { db, env } = ctx
  const user = current(db, ctx.session)
  if (!user) return page(req, "login")
  try {
    const match = /^\/plans\/([\w-]{1,100})\/([\w-]{1,100})\/([\w-]{1,100})$/.exec(path)
    if (match) {
      const project = match[1]!
      const owner = Boolean(user.owner)
      if (project === "example") {
        if (!owner || !["short", "large"].includes(match[2]!) || match[3] !== "1") return unavailable(req, user, "access", owner, es)
      } else {
        const allowed = db.query("SELECT 1 FROM approvers WHERE project=? AND person=?", project, user.id)[0]
        if (!owner && !allowed) return unavailable(req, user, "access", false, es)
        if (!exactSource(env.POIMO_URL)) return unavailable(req, user, "address", owner, es)
        if (!db.query("SELECT 1 FROM projects WHERE ref=?", project)[0])
          return unavailable(req, user, owner ? "project" : "access", owner, es)
        if (!allowed) return unavailable(req, user, "approver", true, es, project)
      }
      try {
        return await openPlan(ctx, { source: project === "example" ? "https://example.invalid" : env.POIMO_URL!,
          project, goal: match[2]!, version: match[3]! })
      } catch (error) {
        if (error instanceof EnvelopeLimit || error instanceof Oversize) throw error
        if (!exactSource(env.POIMO_URL) && project !== "example") return unavailable(req, user, "address", owner, es)
        return unavailable(req, user, reasonOf(error), owner, es)
      }
    }
    const [, route, id, tail] = path.split("/")
    if (!id) throw Error()
    if (route === "receipts") {
      const row = db.query("SELECT * FROM receipts WHERE id=?", id)[0]
      if (!row) return unavailable(req, user, "access", Boolean(user.owner), es)
      const heldSnap = held(ctx, req, String(row.snapshot), es)
      if (heldSnap instanceof Response) return heldSnap
      const { snap, ref } = heldSnap
      const envelope = String(row.envelope)
      if (tail === "download") return new Response(envelope, { headers: {
        "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="receipt.json"',
      } })
      const example = ref.project === "example"
      const receipt = read(example ? "example-receipt" : "receipt",
        Uint8Array.from(atob(JSON.parse(envelope).receipt), c => c.charCodeAt(0)))
      const summary = [receipt.project, receipt.goal, receipt.version, receipt.person_name]
        .map(value => escapeHtml(visible(value))).join(" / ")
      if (tail === "documents") {
        const data = db.query("SELECT originals FROM snapshots WHERE id=?", snap.id)[0]!
        return new Response(String(data.originals), { headers: {
          "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="documents.json"',
        } })
      }
      const status = example ? t("Example only", "Solo ejemplo") : row.delivered ?
        t("Delivered", "Enviado") : t("Delivery pending. We will retry.", "Envío pendiente. Se reintentará.")
      return html(req, user, t("Receipt", "Recibo"), `<p>${status}</p><p>${warning(ref, snap.latest, es)}</p>
        <p>${summary}</p><p>${when(receipt.signed_at)}</p>
        <a href="/receipts/${id}/documents">${t("Original documents (base64 JSON)", "Documentos originales (JSON base64)")}</a> ·
        <a href="/receipts/${id}/download">${t("Download", "Descargar")}</a>
        <p>${example ? t("Real checkers reject examples.", "El verificador rechaza ejemplos.") :
          t("Run npm run check with the trusted public key, this file, expected references and original documents (see README).",
            "Usá npm run check con la clave pública de confianza, este archivo, las referencias esperadas y los documentos originales (ver README).")}</p>
        <pre>${escapeHtml(envelope)}</pre><a href="/read/${snap.id}">${t("Read plan", "Leer plan")}</a>`)
    }
    const heldSnap = held(ctx, req, id, es)
    if (heldSnap instanceof Response) return heldSnap
    const { snap, ref } = heldSnap
    if (route === "parts") {
      const index = Number(tail)
      const raw = db.query("SELECT content FROM parts WHERE snapshot=? AND ordinal=?", id, index)[0]!
      const chunk: [string, string][] = JSON.parse(String(raw.content))
      return Response.json({ index, fields: chunk.map(([label, text]) => [label, visible(text)]),
        proof: index === snap.count - 1 ? snap.proof : undefined })
    }
    if (route !== "read") throw Error()
    const receipts = db.query("SELECT id FROM receipts WHERE snapshot=?", id)
    const stored = db.query("SELECT originals FROM snapshots WHERE id=?", id)[0]!
    const goal = read("goal", originals(JSON.parse(String(stored.originals))).goal)
    const title = planTitle(goal.title, es)
    return frame(req, { title: t("Review plan", "Revisar plan"), user, main: "review sign", body: `
      <div class="signbar"><div class="names">
        <span class="plan">${escapeHtml(title.text)}</span>
        <span class="refs">${escapeHtml(ref.project)} · ${escapeHtml(ref.goal)} · ${escapeHtml(shortVersion(ref.version))}</span>
        <p id="warning">${warning(ref, snap.latest, es)}</p>
      </div>
      <form id="sign" action="/sign" method="post"><button class="primary" disabled>${t("Sign", "Firmar")}</button></form></div>
      <div class="jump"><details class="indexbtn"><summary>${t("Index", "Índice")}</summary><nav class="indexpop" aria-label="${t("Index", "Índice")}"></nav></details>
        <p class="now"></p></div>
      <div class="reader"><nav class="index" aria-label="${t("Index", "Índice")}"></nav>
      <article>
      <h1>${t("Review plan", "Revisar plan")}</h1>
      <p>${escapeHtml(ref.source)} / ${escapeHtml(ref.project)} / ${escapeHtml(ref.goal)} / ${escapeHtml(ref.version)}</p>
      <p>${t("Markers show character codes, spaces (SP) and line breaks (LF).",
        "Las marcas indican códigos de caracteres, espacios (SP) y saltos de línea (LF).")}</p>
      <section data-id="${id}" data-count="${snap.count}"></section>
      <p role="alert" data-browser="${t("Use a browser with passkey support.", "Usá un navegador compatible con llaves de acceso.")}" data-error="${t("Could not complete. Reload to retry.", "No se pudo completar. Recargá para reintentar.")}"></p>
      ${receipts.map(r => `<a href="/receipts/${r.id}">${t("Receipt", "Recibo")}</a>`).join(" ")}
      </article></div>` })
  } catch (error) {
    if (error instanceof EnvelopeLimit) return html(req, user, t("Response too large", "Respuesta demasiado grande"),
      `<p>≥ ${error.message} bytes / ${t("limit", "límite")} 524288 bytes</p>`, 413)
    if (error instanceof Oversize) return html(req, user, t("Plan too large", "Plan demasiado grande"),
      `<p>${error.size} bytes / ${t("limit", "límite")} ${limit} bytes</p>`, 413)
    return unavailable(req, user, reasonOf(error), Boolean(user.owner), es)
  }
}

export async function sign(ctx: Context, body: Body, begin: boolean, es: boolean) {
  const { db, site, env } = ctx
  if (!current(db, ctx.session)) return new Response(null, { status: 401 })
  const { snap, ref, user } = load(ctx, body.snapshot)
  if (body.proof !== snap.proof) throw Error()
  const purpose = "sign:" + snap.id + ":" + ctx.session
  const context = { ...ref, gate: site.origin, ...JSON.parse(snap.hashes), person_id: user.id }
  if (begin) {
    const latest = await refresh(ctx, snap.id)
    const expires = Date.now() + 120000
    const bytes = write("signing-request", { ...context, nonce: random(), expires_at: new Date(expires).toISOString() })
    const challenge = encode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
    load(ctx, snap.id)
    consistent(db, snap.ref, snap.hashes)
    db.query("INSERT INTO challenges VALUES (?,?,?,?)", challenge, purpose, user.id, expires)
    return Response.json({ challenge, rpId: site.rpId, warning: warning(ref, latest, es),
      ids: db.query("SELECT id FROM credentials WHERE person=?", user.id).map(row => row.id) })
  }

  if (body.userHandle != null && body.userHandle !== user.id) throw Error()
  const key = credential(db, user.id, body.id)
  const counter = await verifyAssertion(body, key, body.challenge, site)
  const example = ref.project === "example"
  const identity = db.query("SELECT secret,kid FROM gate")[0]!
  const privateKey = await crypto.subtle.importKey("pkcs8", decode(identity.secret), "Ed25519", false, ["sign"])
  const receipt: Document<"receipt"> = { ...context, key_id: identity.kid, person_name: user.name,
    signed_at: new Date().toISOString() }
  const bytes = example ? write<"example-receipt">("example-receipt", receipt) : write("receipt", receipt)
  const signature = await crypto.subtle.sign("Ed25519", privateKey, bytes)
  const envelope = JSON.stringify({ receipt: base64(bytes), signature: base64(new Uint8Array(signature)) })
  const id = random()
  if (!example) await env.schedule?.()
  db.atomic(() => {
    const live = load(ctx, snap.id)
    if (live.snap.hashes !== snap.hashes || live.snap.ref !== snap.ref) throw Error()
    consistent(db, snap.ref, snap.hashes)
    spend(db, body.challenge, purpose, user.id)
    advance(db, user.id, key, counter)
    db.query("INSERT INTO receipts VALUES (?,?,?,?,?,?)", id, snap.id, snap.ref, snap.hashes, envelope, Number(example))
  })
  if (!example) {
    await Promise.all([deliver(db, env, id), refresh(ctx, snap.id).catch(() =>
      db.query("UPDATE snapshots SET latest='' WHERE id=?", snap.id))])
  }
  return Response.json({ receipt: "/receipts/" + id })
}

async function deliver(db: Database, env: PlanSettings, id: string) {
  const row = db.query("SELECT * FROM receipts WHERE id=? AND delivered=0", id)[0]
  if (!row) return
  const ref: Expected = JSON.parse(String(row.ref))
  if (ref.source !== env.POIMO_URL || ref.project === "example") return
  const token = db.query("SELECT token FROM projects WHERE ref=?", ref.project)[0]?.token
  if (!token) return
  try {
    const response = await request(ref, String(token), env.remote ?? fetch, String(row.envelope))
    if (response.ok && !response.redirected) db.query("UPDATE receipts SET delivered=1 WHERE id=?", id)
    await response.body?.cancel()
  } catch {
    // Keep the signed envelope pending, including on a timeout after acceptance.
  }
}

export async function retry(db: Database, env: PlanSettings) {
  // Move past failed deliveries too. Persist the cursor across DO evictions.
  const pending = db.atomic(() => {
    const cursor = db.query("SELECT position FROM retry_cursor")[0]?.position ?? 0
    const batch = (after: string | number) => db.query(
      "SELECT rowid AS position,id FROM receipts WHERE delivered=0 AND rowid>? ORDER BY rowid LIMIT 10", after)
    let rows = batch(cursor)
    if (!rows.length && cursor) rows = batch(0)
    if (rows.length) db.query("INSERT OR REPLACE INTO retry_cursor VALUES (1,?)", rows.at(-1)!.position!)
    return rows
  })
  if (!pending.length) return
  await env.schedule?.()
  await Promise.all(pending.map(row => deliver(db, env, String(row.id))))
}
