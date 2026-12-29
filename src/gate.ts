import { verifyAssertion, verifyRegistration, type Registration, type Assertion } from "./passkey.ts"
import { css, page, script } from "./pages.ts"
import { attempt, complete, credential, digest, issue, owner, publicIdentity, random, type Database } from "./store.ts"

export type Settings = { GATE_ORIGIN?: string, GATE_SETUP_CODE?: string }

function site(origin?: string) {
  if (!origin || !URL.canParse(origin)) return
  const url = new URL(origin)
  if (origin !== url.origin || !(url.protocol === "https:" ||
    (url.protocol === "http:" && url.hostname === "localhost"))) return
  return { origin, rpId: url.hostname }
}

type Input = Registration & Assertion & {
  code: string, name: string, person: string, challenge: string, userHandle?: string | null
}

async function input(request: Request): Promise<Input> {
  if (request.headers.get("content-type") !== "application/json" || !request.body) throw Error()
  const reader = request.body.getReader()
  const buffer = new Uint8Array(16384)
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer.set(value, size)
    size += value.length
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)))
}

const deny = (status = 403) => new Response(null, { status })
const cookie = (token: string, seconds: number) =>
  ({ "Set-Cookie": `__Host-gate=${token}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${seconds}` })

async function route(request: Request, db: Database, env: Settings) {
  const path = new URL(request.url).pathname
  const get = request.method === "GET"
  if (get && path === "/gate.css") return new Response(css, { headers: { "Content-Type": "text/css" } })
  const gate = site(env.GATE_ORIGIN)
  if (!gate) return page(request, "origin", 503)
  const code = env.GATE_SETUP_CODE
  const ready = code && [...code.trim()].length >= 24
  const person = owner(db)
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-gate=([\w-]{43})(?:;|$)/)?.[1]

  if (get) {
    if (path === "/auth.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } })
    if (path !== "/") return deny(404)
    if (!person) return page(request, ready ? "setup" : "code")
    const user = token && db.query(`SELECT name FROM people JOIN sessions ON people.id=sessions.person
      WHERE digest=? AND expires>?`, await digest(token), Date.now())[0]
    if (!user) return page(request, "login")
    const { pub, kid } = await publicIdentity(db)
    return page(request, { name: String(user.name), pub: String(pub), kid: String(kid) })
  }

  if (request.method !== "POST" || request.headers.get("origin") !== gate.origin) return deny()
  if (path === "/logout") {
    if (token) db.query("DELETE FROM sessions WHERE digest=?", await digest(token))
    return new Response(null, { status: 303, headers: { ...cookie("", 0), Location: "/" } })
  }

  const body = await input(request)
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
    return Response.json({ person, challenge: issue(db, "login", person), rpId })

  const session = random()
  const sessionHash = await digest(session)
  if (path === "/setup/finish" && !person && ready) {
    const name = body.name.trim()
    if (!name || name.length > 80) return deny()
    const key = await verifyRegistration(body, body.challenge, gate)
    await publicIdentity(db)
    complete(db, body.challenge, body.person, sessionHash, key, { setup: await digest(code), name })
  } else if (path === "/login/finish" && person && body.person === person) {
    if (body.userHandle != null && body.userHandle !== person) return deny()
    const key = credential(db, person, body.id)
    const counter = await verifyAssertion(body, key, body.challenge, gate)
    complete(db, body.challenge, person, sessionHash, key, { counter })
  } else return deny()
  return Response.json({}, { headers: cookie(session, 28800) })
}

export async function handle(request: Request, db: Database, env: Settings) {
  const response = await route(request, db, env).catch(() => deny(400))
  response.headers.set("Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
  response.headers.set("X-Frame-Options", "DENY")
  response.headers.set("X-Content-Type-Options", "nosniff")
  response.headers.set("Cache-Control", "private, no-store")
  response.headers.set("Referrer-Policy", "same-origin")
  return response
}
