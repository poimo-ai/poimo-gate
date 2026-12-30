import { planPage, sign, type PlanSettings } from "./plans.ts"
import { verifyAssertion, verifyRegistration, type Registration, type Assertion } from "./passkey.ts"
import { accountPage, activityPage, homePage, peoplePage, projectPage, projectsPage } from "./manage.ts"
import { css, language, notice, page, script } from "./pages.ts"
import { changeAccess, peekGrant, redeem } from "./access.ts"
import { advance, current, enroll, event, signIn, spend, attempt, credential, digest, issue, owner, passkeyLabel, publicIdentity, random, type Database } from "./store.ts"

export type Settings = PlanSettings & { GATE_ORIGIN?: string, GATE_SETUP_CODE?: string, GATE_RECOVERY_CODE?: string }

function site(origin?: string) {
  if (!origin || !URL.canParse(origin)) return
  const url = new URL(origin)
  if (origin !== url.origin || !(url.protocol === "https:" ||
    (url.protocol === "http:" && url.hostname === "localhost"))) return
  return { origin, rpId: url.hostname }
}

type Input = Parameters<typeof sign>[1] & Parameters<typeof changeAccess>[3] & Parameters<typeof redeem>[3] & Registration & Assertion & {
  code: string, name: string, person: string, challenge: string, userHandle?: string | null, passkey?: unknown
}

async function input(request: Request): Promise<Input> {
  if (request.headers.get("content-type") !== "application/json" || !request.body) throw Error()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 16384) throw Error("too long")
    chunks.push(value)
  }
  const buffer = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    buffer.set(chunk, offset)
    offset += chunk.length
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer))
}

const deny = (status = 403) => new Response(null, { status })
const cookie = (token: string, seconds: number) =>
  ({ "Set-Cookie": `__Host-gate=${token}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${seconds}` })

async function route(request: Request, db: Database, env: Settings) {
  const path = new URL(request.url).pathname
  const get = request.method === "GET"
  if (get && path === "/gate.css") return new Response(css, { headers: { "Content-Type": "text/css" } })
  const gate = site(env.GATE_ORIGIN)
  if (!gate) return page(request, "origin", 503)
  const code = env.GATE_SETUP_CODE ?? ""
  const length = [...code.trim()].length
  const ready = length >= 24
  const person = owner(db)
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-gate=([\w-]{43})(?:;|$)/)?.[1]

  const sessionId = token ? await digest(token) : ""
  const context = { db, env, session: sessionId, site: gate }
  if (get) {
    if (/^\/(plans|read|parts|receipts)\//.test(path)) return planPage(context, request, path)
    if (path === "/auth.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } })
    if (path === "/join") return page(request, "join")
    if (path === "/recover" && person) return page(request, "recover")
    if (!person) {
      if (path !== "/") return deny(404)
      return page(request, ready ? "setup" : length ? "shortCode" : "code")
    }
    const user = current(db, sessionId)
    const signed = ["/", "/projects", "/people", "/account", "/activity"]
    const project = /^\/projects\/([\w-]{1,100})$/.exec(path)
    if (!user) {
      if (path === "/" || signed.includes(path) || project) return page(request, "login")
      return deny(404)
    }
    const { t } = language(request)
    const ownerPage = path === "/projects" || path === "/people" || path === "/activity" || Boolean(project)
    if (ownerPage && !user.owner) return notice(request, t.forbidden, 403, user)
    const { pub, kid } = await publicIdentity(db)
    const home = { db, user, pub: String(pub), kid: String(kid), env, session: sessionId }
    if (path === "/") return homePage(request, home)
    if (path === "/projects") return projectsPage(request, home)
    if (project) return projectPage(request, home, project[1]!)
    if (path === "/people") return peoplePage(request, home)
    if (path === "/account") return accountPage(request, home)
    if (path === "/activity") return activityPage(request, home)
    return notice(request, t.missing, 404, user)
  }

  if (request.method !== "POST" || request.headers.get("origin") !== gate.origin) return deny()
  if (path === "/logout") {
    if (token) db.query("DELETE FROM sessions WHERE digest=?", sessionId)
    return new Response(null, { status: 303, headers: { ...cookie("", 0), Location: "/" } })
  }

  const body = await input(request)
  if (path === "/sign/begin" || path === "/sign/finish")
    return sign(context, body, path.endsWith("/begin"), /^es\b/i.test(request.headers.get("accept-language") ?? ""))
  const { rpId } = gate
  if (path === "/setup/begin") {
    if (person || !ready || typeof body.code !== "string") return deny()
    if (!attempt(db)) return deny(429)
    const purpose = await digest(code)
    if (await digest(body.code) !== purpose) return deny()
    const id = random()
    return Response.json({ person: id, challenge: issue(db, purpose, id), rpId })
  }
  if (path === "/login/begin" && person)
    return Response.json({ challenge: issue(db, "login", "*"), rpId })
  if (path === "/change/begin" || path === "/change/finish")
    return changeAccess(db, gate, sessionId, body, path.endsWith("/begin"))

  const session = random()
  const sessionHash = await digest(session)
  if (path === "/setup/finish" && !person && ready) {
    const name = body.name.trim()
    if (!name || name.length > 80) return deny()
    const label = passkeyLabel(body.passkey)
    const key = await verifyRegistration(body, body.challenge, gate)
    await publicIdentity(db)
    const purpose = await digest(code)
    db.atomic(() => {
      spend(db, body.challenge, purpose, body.person)
      if (owner(db)) throw Error("already set up")
      db.query("INSERT INTO people VALUES (?,?,1)", body.person, name)
      enroll(db, body.person, key, label)
      signIn(db, sessionHash, body.person, key.id)
      event(db, body.person, "setup", key.id)
    })
  } else if (path === "/login/finish" && person) {
    // Discoverable credentials identify the person only at assertion time.
    const id = body.userHandle
    if (!id || (body.person && body.person !== id)) return deny()
    const key = credential(db, id, body.id)
    const counter = await verifyAssertion(body, key, body.challenge, gate)
    db.atomic(() => {
      spend(db, body.challenge, "login", "*")
      advance(db, id, key, counter)
      signIn(db, sessionHash, id, key.id)
    })
  } else if (path === "/join/peek") {
    return peekGrant(db, body.grant)
  } else if (path === "/join/begin" || path === "/join/finish") {
    const result = await redeem(db, gate, sessionHash, body, env.GATE_RECOVERY_CODE, path.endsWith("/begin"))
    if (result) return result
  } else return deny()
  return Response.json({}, { headers: cookie(session, 28800) })
}

export async function handle(request: Request, db: Database, env: Settings) {
  const response = await route(request, db, env).catch(error =>
    error instanceof Error && error.message === "too long"
      ? Response.json({ error: "too-long" }, { status: 400 })
      : deny(400))
  response.headers.set("Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
  response.headers.set("X-Frame-Options", "DENY")
  response.headers.set("X-Content-Type-Options", "nosniff")
  response.headers.set("Cache-Control", "private, no-store")
  response.headers.set("Referrer-Policy", "same-origin")
  return response
}
