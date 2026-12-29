import { handle } from "../src/gate.ts"
import { decode, encode } from "../src/passkey.ts"
import { random, type Database } from "../src/store.ts"

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}

export async function exercise(db: Database) {
  const origin = "https://gate.test"
  const code = random()
  const recovery = random()
  const env = { GATE_RECOVERY_CODE: recovery, GATE_ORIGIN: origin, GATE_SETUP_CODE: code }
  const output: string[] = []
  const logs = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug }
  const capture = (...args: unknown[]) => { output.push(JSON.stringify(args)) }
  for (const method of Object.keys(logs) as (keyof typeof logs)[]) console[method] = capture
  try {
    async function call(path: string, data?: unknown, cookie = "", from = origin) {
      const request = new Request(origin + path, {
        method: data ? "POST" : "GET",
        headers: { origin: from, cookie, "content-type": "application/json" },
        body: JSON.stringify(data),
      })
      const response = await handle(request, db, env)
      const text = await response.text()
      output.push(text, JSON.stringify(Object.fromEntries(response.headers)))
      check(response.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"), "framing")
      return { status: response.status, text, cookie: response.headers.get("set-cookie") ?? "" }
    }
    env.GATE_ORIGIN = ""
    check((await call("/")).text.includes("GATE_ORIGIN"), "missing origin")
    check((await call("/setup/begin", { code })).status === 503, "unconfigured")
    env.GATE_ORIGIN = origin
    env.GATE_SETUP_CODE = code.slice(0, 10)
    check((await call("/setup/begin", { code: env.GATE_SETUP_CODE })).status === 403, "short code")
    env.GATE_SETUP_CODE = code
    await call("/")
    const recover = { kind: "recover", grant: recovery }
    check((await call("/join/begin", recover)).status === 400, "no owner to recover")
    db.query("DELETE FROM attempts")
    await call("/auth.js")
    await call("/gate.css")
    check((await call("/setup/begin", { code }, "", origin + ".invalid")).status === 403, "foreign origin")
    check((await call("/setup/begin", { code: random() })).status === 403, "bad code")
    const begin = async () => JSON.parse((await call("/setup/begin", { code })).text)
    const both = await Promise.all([begin(), begin()])
    await begin()
    await begin()
    check((await call("/setup/begin", { code })).status === 429, "setup limit")

    const algo = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]) }
    const keys = await crypto.subtle.generateKey(algo, true, ["sign", "verify"])
    const publicKey = encode(new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey)))
    const utf8 = (s: string) => new TextEncoder().encode(s)
    const sha = async (b: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest("SHA-256", b))
    const rp = await sha(utf8("gate.test"))
    const client = (type: string, challenge: string) => utf8(JSON.stringify({ type, challenge, origin }))
    const registrations = both.map(({ person, challenge }) => {
      const id = random()
      const auth = new Uint8Array(88)
      auth.set(rp)
      auth[32] = 69
      auth[54] = 32
      auth.set(decode(id), 55)
      auth[87] = 0xa0
      return { id, name: "<owner>", person, challenge, alg: -257, publicKey,
        authenticatorData: encode(auth), clientDataJSON: encode(client("webauthn.create", challenge)) }
    })
    const enrolled = await Promise.all(registrations.map(r => call("/setup/finish", r)))
    check(enrolled.filter(r => r.status === 200).length === 1, "setup race")
    check(db.query("SELECT * FROM people").length === 1, "one owner")
    const index = enrolled.findIndex(r => r.status === 200)
    const { person, id } = registrations[index]!
    const cookie = enrolled[index]!.cookie
    check(["HttpOnly", "SameSite=Strict", "Secure"].every(s => cookie.includes(s)), "cookie flags")
    const home = await call("/", undefined, cookie)
    const [gate] = db.query("SELECT * FROM gate")
    check(gate && home.text.includes(String(gate.pub)) && home.text.includes(String(gate.kid)), "identity")
    check(home.text.includes("&lt;owner&gt;"), "escaped name")
    check((await call("/setup/begin", { code })).status === 403, "setup closed")
    check((await call("/logout", {}, cookie, "")).status === 403, "missing origin")
    await call("/logout", {}, cookie)
    check(!(await call("/", undefined, cookie)).text.includes(String(gate.pub)), "session revoked")

    async function assertion(nonce?: string) {
      const challenge = nonce ?? JSON.parse((await call("/login/begin", {})).text).challenge
      const auth = new Uint8Array([...rp, 5, 0, 0, 0, 0])
      const json = client("webauthn.get", challenge)
      const signed = new Uint8Array([...auth, ...await sha(json)])
      const signature = encode(new Uint8Array(await crypto.subtle.sign(algo, keys.privateKey, signed)))
      return { id, person, userHandle: person, challenge, signature, authenticatorData: encode(auth), clientDataJSON: encode(json) }
    }
    const login = (data: unknown) => call("/login/finish", data)
    for (const change of ["expires=0", "purpose='sign'", "person='other'"]) {
      const data = await assertion()
      db.query("UPDATE challenges SET " + change + " WHERE nonce=?", data.challenge)
      check((await login(data)).status >= 400, change)
    }
    const data = await assertion()
    check((await login({ ...data, userHandle: random() })).status === 403, "wrong handle")
    check((await login({ ...data, signature: "" })).status === 400, "bad signature")
    const results = await Promise.all([login(data), login(data)])
    check(results.filter(r => r.status === 200).length === 1, "single use")
    check((await login(data)).status === 400, "replay")
    await call("/", undefined, results.find(r => r.status === 200)!.cookie)
    const signedIn = results.find(r => r.status === 200)!.cookie
    const token = random()
    const project = { action: "project", target: "demo", token }
    const changeBegin = (change: object) => call("/change/begin", { change }, signedIn)
    const finish = (change: object, proof: object) => call("/change/finish", { change, ...proof }, signedIn)
    const proof = async (change: object) => assertion(JSON.parse((await changeBegin(change)).text).challenge)
    const confirmation = await proof(project)
    check((await finish({ ...project, target: "other" }, confirmation)).status === 400, "change substituted")
    check((await finish(project, confirmation)).status === 200, "project")
    check((await finish(project, confirmation)).status === 400, "replay change")
    const second = keyFixture()
    function keyFixture() {
      const id = random()
      const auth = new Uint8Array(88)
      auth.set(rp)
      auth[32] = 69
      auth[54] = 32
      auth.set(decode(id), 55)
      auth[87] = 0xa0
      return { id, authenticatorData: encode(auth), publicKey, alg: -257 }
    }
    db.query("INSERT INTO credentials SELECT ?,person,alg,spki,counter,eligible FROM credentials WHERE id=?", second.id, id)
    for (const change of [project, { action: "invite", target: "Someone" }, { action: "add" },
      { action: "remove", target: second.id }, { action: "approve", target: person, project: "demo" }]) {
      const signed = await proof(change)
      check((await finish(change, { ...signed, signature: random() })).status === 400, "invalid proof")
      check((await finish(change, await assertion())).status === 400, "login used for change")
    }
    check(!db.query("SELECT * FROM approvers").length && !db.query("SELECT * FROM grants").length, "no grants")
    check(!(await call("/", undefined, signedIn)).text.includes(token), "hidden project token")
    db.query("DELETE FROM attempts")
    const { challenge } = JSON.parse((await call("/join/begin", recover)).text)
    const replacement = { ...recover, ...keyFixture(), challenge, clientDataJSON: encode(client("webauthn.create", challenge)) }
    check((await call("/join/finish", replacement)).status === 200, "recover existing owner")
    check((await call("/join/begin", recover)).status === 400, "recovery once")
    check(db.query("SELECT * FROM people").length === 1 && db.query("SELECT id FROM credentials")[0]?.id === replacement.id,
      "recovery replaced old keys")
    check(!(await call("/", undefined, signedIn)).text.includes(String(gate.pub)), "old session revoked")
    check((await login(await assertion())).status === 400, "removed credential")
    const secret = String(gate.secret)
    const raw = decode(secret).slice(-32)
    for (const value of [secret, encode(raw), btoa(String.fromCharCode(...raw)), code, token, recovery])
      check(!output.some(s => s.includes(value)), "secret leaked")
  } finally {
    Object.assign(console, logs)
  }
}
