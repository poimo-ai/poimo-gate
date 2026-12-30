import { test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { handle } from "../src/gate.ts"
import { open, server } from "../src/node.ts"
import { sample, standIn, type Remote } from "../src/source.ts"
import { digest, random } from "../src/store.ts"

const origin = "https://gate.test"
const source = "https://poimo.test"

async function session(db: ReturnType<typeof open>["db"], person: string, owner: number, name: string) {
  const token = random()
  const cred = random()
  db.query("INSERT INTO people VALUES (?,?,?)", person, name, owner)
  db.query("INSERT INTO credentials VALUES (?,?,?,?,?,?)", cred, person, -257, "test", 0, 0)
  db.query("INSERT INTO sessions VALUES (?,?,?,?)", await digest(token), person, Date.now() + 3600000, cred)
  return "__Host-gate=" + token
}

async function openPlan(db: ReturnType<typeof open>["db"], env: Parameters<typeof handle>[2], cookie: string, path: string, language = "en") {
  const response = await handle(new Request(origin + path, {
    headers: { cookie, "accept-language": language },
  }), db, env)
  return { status: response.status, text: await response.text() }
}

test("plan unavailable reasons stay closed and hide project existence", async t => {
  const file = open(":memory:")
  t.after(file.close)
  const { db } = file
  const ownerId = random()
  const guestId = random()
  const ownerCookie = await session(db, ownerId, 1, "Owner")
  const guestCookie = await session(db, guestId, 0, "Guest")
  const token = random()
  db.query("INSERT INTO projects VALUES ('demo',?)", token)
  let called = 0
  const env = {
    GATE_ORIGIN: origin, POIMO_URL: source as string | undefined,
    remote: (async () => { called++; throw Error("poimo must not be called") }) as Remote,
  }

  const missing = await openPlan(db, env, guestCookie, "/plans/absent/7/1")
  const present = await openPlan(db, env, guestCookie, "/plans/demo/7/1")
  assert.equal(missing.status, 403)
  assert.equal(present.status, 403)
  assert.equal(missing.text, present.text)
  assert.match(missing.text, /Plan unavailable/)
  assert.match(missing.text, /You cannot open this plan here\. Ask the gate's owner for access\./)
  assert.equal(called, 0)
  assert(!missing.text.includes(token) && !present.text.includes(token))

  const spanish = await openPlan(db, env, guestCookie, "/plans/demo/7/1", "es")
  assert.equal(spanish.status, 403)
  assert.match(spanish.text, /Plan no disponible/)
  assert.match(spanish.text, /No podés abrir este plan acá\. Pedile acceso al propietario de la puerta\./)

  env.POIMO_URL = undefined
  const address = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(address.status, 403)
  assert.match(address.text, /Plan unavailable/)
  assert.match(address.text, /Set POIMO_URL to poimo's exact address/)
  assert.equal(called, 0)

  env.POIMO_URL = source + "/"
  const malformed = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(malformed.status, 403)
  assert.match(malformed.text, /Set POIMO_URL to poimo's exact address/)

  env.POIMO_URL = source
  const absent = await openPlan(db, env, ownerCookie, "/plans/absent/7/1")
  assert.equal(absent.status, 403)
  assert.match(absent.text, /Add project/)
  assert.equal(called, 0)

  const approver = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(approver.status, 403)
  assert.match(approver.text, /Who signs/)
  assert.equal(called, 0)

  db.query("INSERT INTO approvers VALUES ('demo',?)", ownerId)
  env.remote = async () => new Response(JSON.stringify({ error: "invalid_token", token }), { status: 401 })
  const refused = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(refused.status, 403)
  assert.match(refused.text, /Replace token/)
  assert.match(refused.text, /project's reference/)
  assert(!refused.text.includes(token) && !refused.text.includes("invalid_token"))

  env.remote = async () => new Response(null, { status: 404 })
  const version = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(version.status, 403)
  assert.match(version.text, /does not have that plan version/)
  assert.match(version.text, /POIMO_URL/)

  env.remote = async () => new Response(null, { status: 503 })
  const down = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(down.status, 403)
  assert.match(down.text, /did not answer/)

  env.remote = async () => { throw Error("offline") }
  const offline = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(offline.status, 403)
  assert.match(offline.text, /did not answer/)

  env.remote = async () => Response.json({ source, project: "demo", goal: "7", version: "1", latest: "1", documents: { goal: "%%%", plan: "%%%", tasks: [] } })
  const unusable = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(unusable.status, 403)
  assert.match(unusable.text, /cannot use/)
  assert(!unusable.text.includes(token))

  const plan = sample({ source, project: "demo", goal: "7", version: "1" })
  env.remote = standIn(plan, token, new Set())
  const opened = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(opened.status, 303)
})

test("owner reads each plan unavailable reason in Chrome", async t => {
  const file = open(":memory:")
  const token = random()
  const settings = {
    POIMO_URL: "https://test.invalid" as string | undefined, remote: undefined as Remote | undefined,
    GATE_RECOVERY_CODE: random(), GATE_ORIGIN: "", GATE_SETUP_CODE: random(),
  }
  const app = server(file.db, settings)
  t.after(() => { app.close(); file.close() })
  await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve))
  const addr = app.address()
  assert(addr && typeof addr === "object")
  const local = settings.GATE_ORIGIN = "http://localhost:" + addr.port
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  await page.goto(local)
  await page.getByLabel("Your name").fill("Owner")
  await page.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
  await page.getByRole("button").click()
  await page.getByText("Signed in as Owner").waitFor()

  const show = async (path: string) => {
    await page.goto(local + path)
    await page.getByRole("heading", { name: "Plan unavailable" }).waitFor()
    return page.locator("main").innerText()
  }

  settings.POIMO_URL = undefined
  assert.match(await show("/plans/demo/7/1"), /Set POIMO_URL to poimo's exact address/)

  settings.POIMO_URL = "https://test.invalid"
  assert.match(await show("/plans/demo/7/1"), /Add project/)

  await page.goto(local + "/projects")
  await page.getByLabel("Project reference").fill("demo")
  await page.getByLabel("poimo token").fill(token)
  await page.getByRole("checkbox", { name: /Owner/ }).uncheck()
  await page.getByRole("button", { name: "Add project" }).click()
  await page.getByRole("link", { name: "demo" }).waitFor()
  assert.match(await show("/plans/demo/7/1"), /Who signs/)
  await page.screenshot({ path: "review-unavailable-approver.png" })

  await page.goto(local + "/projects/demo")
  await page.getByRole("checkbox", { name: /Owner/ }).check()
  const savedSigners = page.waitForNavigation()
  await page.getByRole("button", { name: "Save signers" }).click()
  await savedSigners

  settings.remote = async () => new Response(null, { status: 401 })
  const tokenText = await show("/plans/demo/7/1")
  assert.match(tokenText, /Replace token/)
  await page.screenshot({ path: "review-unavailable-token.png" })

  settings.remote = async () => new Response(null, { status: 404 })
  assert.match(await show("/plans/demo/7/1"), /does not have that plan version/)

  settings.remote = async () => new Response(null, { status: 429 })
  assert.match(await show("/plans/demo/7/1"), /did not answer/)

  settings.remote = async () => new Response("not-json", { status: 200, headers: { "content-type": "application/json" } })
  assert.match(await show("/plans/demo/7/1"), /cannot use/)
})

test("approver who is not the owner is told to ask the owner", async t => {
  const file = open(":memory:")
  t.after(file.close)
  const { db } = file
  const ownerId = random()
  const guestId = random()
  await session(db, ownerId, 1, "Owner")
  const guestCookie = await session(db, guestId, 0, "Guest")
  const token = random()
  db.query("INSERT INTO projects VALUES ('demo',?)", token)
  db.query("INSERT INTO approvers VALUES ('demo',?)", guestId)
  const env = {
    GATE_ORIGIN: origin, POIMO_URL: source,
    remote: (async () => new Response(null, { status: 401 })) as Remote,
  }
  const refused = await openPlan(db, env, guestCookie, "/plans/demo/7/1")
  assert.equal(refused.status, 403)
  assert.match(refused.text, /Plan unavailable/)
  assert.match(refused.text, /Ask the gate's owner/)
  assert.match(refused.text, /Replace token/)
  assert(!refused.text.includes(token))
})

test("read and receipt failures keep the access reason and do not blame poimo", async t => {
  const file = open(":memory:")
  t.after(file.close)
  const { db } = file
  const ownerId = random()
  const guestId = random()
  const ownerCookie = await session(db, ownerId, 1, "Owner")
  const guestCookie = await session(db, guestId, 0, "Guest")
  const token = random()
  db.query("INSERT INTO projects VALUES ('demo',?)", token)
  db.query("INSERT INTO approvers VALUES ('demo',?)", ownerId)
  const plan = sample({ source, project: "demo", goal: "7", version: "1" })
  const env = {
    GATE_ORIGIN: origin, POIMO_URL: source as string | undefined,
    remote: standIn(plan, token, new Set()) as Remote,
  }

  const opened = await handle(new Request(origin + "/plans/demo/7/1", {
    headers: { cookie: ownerCookie, "accept-language": "en" },
  }), db, env)
  assert.equal(opened.status, 303)
  const readPath = opened.headers.get("Location")
  assert(readPath?.startsWith("/read/"))

  const other = await openPlan(db, env, guestCookie, readPath!)
  assert.equal(other.status, 403)
  assert.match(other.text, /You cannot open this plan here\. Ask the gate's owner for access\./)
  assert(!/did not answer|cannot use poimo/.test(other.text))

  const unknown = await openPlan(db, env, ownerCookie, "/read/" + random())
  assert.equal(unknown.status, 403)
  assert.match(unknown.text, /Plan unavailable/)
  assert(!/did not answer|cannot use poimo/.test(unknown.text))

  const unknownReceipt = await openPlan(db, env, ownerCookie, "/receipts/" + random())
  assert.equal(unknownReceipt.status, 403)
  assert(!/did not answer|cannot use poimo/.test(unknownReceipt.text))

  db.query("DELETE FROM approvers WHERE project=? AND person=?", "demo", ownerId)
  const revoked = await openPlan(db, env, ownerCookie, readPath!)
  assert.equal(revoked.status, 403)
  assert.match(revoked.text, /Who signs/)
  assert(!/did not answer|cannot use poimo/.test(revoked.text))

  db.query("INSERT INTO approvers VALUES ('demo',?)", ownerId)
  env.POIMO_URL = "https://other.test"
  const moved = await openPlan(db, env, ownerCookie, readPath!)
  assert.equal(moved.status, 403)
  assert.match(moved.text, /Set POIMO_URL to poimo's exact address/)
  assert(!/did not answer|cannot use poimo/.test(moved.text))
})

test("malformed answers and reference mismatches name the right reason", async t => {
  const file = open(":memory:")
  t.after(file.close)
  const { db } = file
  const ownerId = random()
  const ownerCookie = await session(db, ownerId, 1, "Owner")
  const token = random()
  db.query("INSERT INTO projects VALUES ('demo',?)", token)
  db.query("INSERT INTO approvers VALUES ('demo',?)", ownerId)
  const env = {
    GATE_ORIGIN: origin, POIMO_URL: source,
    remote: (async () => new Response("null", { status: 200, headers: { "content-type": "application/json" } })) as Remote,
  }

  const empty = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(empty.status, 403)
  assert.match(empty.text, /cannot use/)
  assert(!/did not answer/.test(empty.text))

  env.remote = async () => Response.json({ source, project: "demo", goal: "7", version: "1", latest: "1" })
  const missing = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(missing.status, 403)
  assert.match(missing.text, /cannot use/)
  assert(!/did not answer/.test(missing.text))

  const plan = sample({ source, project: "demo", goal: "7", version: "1" })
  env.remote = async () => Response.json({ ...plan, source: "https://other.test" })
  const sourceMismatch = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
  assert.equal(sourceMismatch.status, 403)
  assert.match(sourceMismatch.text, /Set POIMO_URL to poimo's exact address/)

  for (const key of ["project", "goal", "version"] as const) {
    env.remote = async () => Response.json({ ...plan, [key]: "other" })
    const mismatch = await openPlan(db, env, ownerCookie, "/plans/demo/7/1")
    assert.equal(mismatch.status, 403)
    assert.match(mismatch.text, /cannot use/)
    assert(!/Set POIMO_URL to poimo's exact address/.test(mismatch.text))
  }
})
