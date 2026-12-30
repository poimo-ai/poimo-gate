import { test } from "node:test"
import assert from "node:assert/strict"
import { chromium, type Browser, type Page } from "playwright-core"
import { handle } from "../src/gate.ts"
import { open, server } from "../src/node.ts"
import { digest, random } from "../src/store.ts"

async function device(browser: Browser, locale: string, width: number) {
  const page = await browser.newPage({ locale, timezoneId: "UTC", viewport: { width, height: 900 } })
  page.setDefaultTimeout(15000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  return page
}

async function session(db: ReturnType<typeof open>["db"], person: string, owner: number, name: string) {
  const token = random()
  const cred = random()
  db.query("INSERT INTO people VALUES (?,?,?)", person, name, owner)
  db.query("INSERT INTO credentials VALUES (?,?,?,?,?,?)", cred, person, -257, "test", 0, 0)
  db.query("INSERT INTO sessions VALUES (?,?,?,?)", await digest(token), person, Date.now() + 3600000, cred)
  return "__Host-gate=" + token
}

async function invite(owner: Page, origin: string, name: string) {
  await owner.goto(origin + "/people")
  await owner.getByLabel("Invitee name").fill(name)
  await owner.getByRole("button", { name: "Create invitation" }).click()
  await owner.locator("output").waitFor()
  const link = await owner.locator("output").innerText()
  await owner.reload()
  return link
}

async function join(browser: Browser, link: string, name: string) {
  const page = await device(browser, "en-US", 1280)
  await page.goto(link)
  await page.getByRole("button", { name: "Create a passkey" }).click()
  await page.getByText("Signed in as " + name).waitFor()
  return page
}

function finishes(page: Page) {
  let count = 0
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/change/finish") count++
  })
  return () => count
}

test("one passkey saves the signer list and Activity names each change", async t => {
  const file = open(":memory:")
  const settings = { GATE_RECOVERY_CODE: random(), GATE_ORIGIN: "", GATE_SETUP_CODE: random() }
  const app = server(file.db, settings)
  t.after(() => { app.close(); file.close() })
  await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve))
  const addr = app.address()
  assert(addr && typeof addr === "object")
  const origin = settings.GATE_ORIGIN = "http://localhost:" + addr.port
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())

  const owner = await device(browser, "en-US", 1280)
  await owner.goto(origin)
  await owner.getByLabel("Your name").fill("Owner")
  await owner.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
  await owner.getByRole("button", { name: "Create a passkey" }).click()
  await owner.getByText("Signed in as Owner").waitFor()

  await join(browser, await invite(owner, origin, "Ann"), "Ann")
  await join(browser, await invite(owner, origin, "Bea"), "Bea")
  await join(browser, await invite(owner, origin, "Cara"), "Cara")
  await join(browser, await invite(owner, origin, "Drew"), "Drew")

  await owner.goto(origin + "/projects")
  const counted = finishes(owner)
  assert.equal(await owner.getByRole("checkbox", { name: /Owner/ }).isChecked(), true)
  await owner.getByLabel("Project reference").fill("demo")
  await owner.getByLabel("poimo token").fill(random())
  await owner.getByRole("checkbox", { name: /Ann/ }).check()
  await owner.getByRole("checkbox", { name: /Bea/ }).check()
  const added = owner.waitForNavigation()
  await owner.getByRole("button", { name: "Add project" }).click()
  await added
  assert.equal(counted(), 1)
  const names = () => file.db.query("SELECT name FROM people JOIN approvers ON id=person WHERE project='demo' ORDER BY name")
    .map(row => String(row.name))
  assert.deepEqual(names(), ["Ann", "Bea", "Owner"])

  await owner.goto(origin + "/projects/demo")
  await owner.getByRole("checkbox", { name: /Owner/ }).uncheck()
  await owner.getByRole("checkbox", { name: /Ann/ }).uncheck()
  await owner.getByRole("checkbox", { name: /Cara/ }).check()
  await owner.getByRole("checkbox", { name: /Drew/ }).check()
  await owner.getByRole("button", { name: "Save signers" }).click()
  await owner.locator("dialog.confirm").getByText("Owner").waitFor()
  await owner.locator("dialog.confirm").getByText("Ann").waitFor()
  await owner.getByText("They can no longer sign this project's plans or open its earlier receipts.").waitFor()
  const saved = owner.waitForNavigation()
  await owner.getByRole("button", { name: "Continue" }).click()
  await saved
  assert.equal(counted(), 2)
  assert.deepEqual(names(), ["Bea", "Cara", "Drew"])
  assert.equal(await owner.getByRole("checkbox", { name: /Bea/ }).isChecked(), true)
  assert.equal(await owner.getByRole("checkbox", { name: /Cara/ }).isChecked(), true)
  assert.equal(await owner.getByRole("checkbox", { name: /Drew/ }).isChecked(), true)
  assert.equal(await owner.getByRole("checkbox", { name: /Owner/ }).isChecked(), false)
  assert.equal(await owner.getByRole("checkbox", { name: /Ann/ }).isChecked(), false)

  const again = owner.waitForNavigation()
  await owner.getByRole("button", { name: "Save signers" }).click()
  await again
  assert.equal(counted(), 2)

  await owner.goto(origin + "/activity")
  const lines = await owner.locator("ol.activity li").allTextContents()
  const signerLines = lines.filter(line => /Added signer|Removed signer/.test(line))
  assert.equal(signerLines.filter(line => line.includes("Added signer")).length, 5)
  assert.equal(signerLines.filter(line => line.includes("Removed signer")).length, 2)
  assert.equal(await owner.getByRole("button", { name: "Make approver" }).count(), 0)
  assert.equal(await owner.getByRole("button", { name: "Revoke approval rights" }).count(), 0)
})

test("a stale signer list is refused and the current list is shown", async t => {
  const file = open(":memory:")
  const settings = { GATE_RECOVERY_CODE: random(), GATE_ORIGIN: "", GATE_SETUP_CODE: random() }
  const app = server(file.db, settings)
  t.after(() => { app.close(); file.close() })
  await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve))
  const addr = app.address()
  assert(addr && typeof addr === "object")
  const origin = settings.GATE_ORIGIN = "http://localhost:" + addr.port
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())

  const owner = await device(browser, "en-US", 1280)
  await owner.goto(origin)
  await owner.getByLabel("Your name").fill("Owner")
  await owner.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
  await owner.getByRole("button", { name: "Create a passkey" }).click()
  await owner.getByText("Signed in as Owner").waitFor()
  await join(browser, await invite(owner, origin, "Ann"), "Ann")

  await owner.goto(origin + "/projects")
  await owner.getByLabel("Project reference").fill("demo")
  await owner.getByLabel("poimo token").fill(random())
  const added = owner.waitForNavigation()
  await owner.getByRole("button", { name: "Add project" }).click()
  await added

  const other = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  other.setDefaultTimeout(15000)
  const cdp = await other.context().newCDPSession(other)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  await other.context().addCookies((await owner.context().cookies()).map(cookie => ({
    name: cookie.name, value: cookie.value, domain: "localhost", path: "/", secure: true, httpOnly: true, sameSite: "Lax" as const,
  })))
  await owner.goto(origin + "/projects/demo")
  await other.goto(origin + "/projects/demo")

  await owner.getByRole("checkbox", { name: /Ann/ }).check()
  const first = owner.waitForNavigation()
  await owner.getByRole("button", { name: "Save signers" }).click()
  await first
  assert.equal(await owner.getByRole("checkbox", { name: /Ann/ }).isChecked(), true)

  await other.getByRole("checkbox", { name: /Owner/ }).uncheck()
  await other.getByRole("button", { name: "Save signers" }).click()
  await other.getByRole("button", { name: "Continue" }).click()
  await other.getByText("The signers changed while this page was open. The current list is shown. Nothing was saved.").waitFor()
  assert.equal(await other.getByRole("checkbox", { name: /Ann/ }).isChecked(), true)
  assert.equal(await other.getByRole("checkbox", { name: /Owner/ }).isChecked(), true)
  assert.deepEqual(file.db.query("SELECT name FROM people JOIN approvers ON id=person WHERE project='demo' ORDER BY name")
    .map(row => String(row.name)), ["Ann", "Owner"])

  await owner.goto(origin + "/projects/demo")
  await owner.route("**/change/finish", async route => {
    const ann = String(file.db.query("SELECT id FROM people WHERE name='Ann'")[0]!.id)
    file.db.query("DELETE FROM approvers WHERE project=? AND person=?", "demo", ann)
    await route.continue()
  })
  await owner.getByRole("checkbox", { name: /Ann/ }).uncheck()
  await owner.getByRole("button", { name: "Save signers" }).click()
  await owner.getByRole("button", { name: "Continue" }).click()
  await owner.getByText("The signers changed while this page was open. The current list is shown. Nothing was saved.").waitFor()
  assert.equal(await owner.getByRole("checkbox", { name: /Ann/ }).isChecked(), false)
  assert.deepEqual(file.db.query("SELECT name FROM people JOIN approvers ON id=person WHERE project='demo' ORDER BY name")
    .map(row => String(row.name)), ["Owner"])
})

test("losing the right is named before the passkey, in English and Spanish", async t => {
  const file = open(":memory:")
  const settings = { POIMO_URL: "https://test.invalid", GATE_RECOVERY_CODE: random(), GATE_ORIGIN: "", GATE_SETUP_CODE: random() }
  const app = server(file.db, settings)
  t.after(() => { app.close(); file.close() })
  await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve))
  const addr = app.address()
  assert(addr && typeof addr === "object")
  const origin = settings.GATE_ORIGIN = "http://localhost:" + addr.port
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())

  const owner = await device(browser, "en-US", 375)
  await owner.goto(origin)
  await owner.getByLabel("Your name").fill("Owner")
  await owner.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
  await owner.getByRole("button", { name: "Create a passkey" }).click()
  await owner.getByText("Signed in as Owner").waitFor()
  await owner.goto(origin + "/projects")
  await owner.getByLabel("Project reference").fill("demo")
  await owner.getByLabel("poimo token").fill(random())
  await owner.getByRole("checkbox", { name: /Owner/ }).uncheck()
  const added = owner.waitForNavigation()
  await owner.getByRole("button", { name: "Add project" }).click()
  await added
  await owner.goto(origin + "/projects/demo")
  await owner.getByText("Nobody can sign this project's plans.").waitFor()
  assert(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  await owner.goto(origin + "/plans/demo/7/1")
  await owner.getByRole("heading", { name: "Plan unavailable" }).waitFor()
  await owner.getByRole("link", { name: "Who signs" }).click()
  assert.equal(new URL(owner.url()).pathname, "/projects/demo")
  assert.equal(new URL(owner.url()).hash, "#signers")

  await owner.getByRole("checkbox", { name: /Owner/ }).check()
  const granted = owner.waitForNavigation()
  await owner.getByRole("button", { name: "Save signers" }).click()
  await granted

  let began = 0
  owner.on("request", request => {
    if (new URL(request.url()).pathname === "/change/begin") began++
  })
  await owner.getByRole("checkbox", { name: /Owner/ }).uncheck()
  await owner.getByRole("button", { name: "Save signers" }).click()
  await owner.locator("dialog.confirm").getByText("Owner").waitFor()
  await owner.getByText("They can no longer sign this project's plans or open its earlier receipts.").waitFor()
  assert.equal(began, 0)
  await owner.getByRole("button", { name: "Cancel" }).click()
  assert.equal(file.db.query("SELECT * FROM approvers WHERE project='demo'").length, 1)
  assert(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  const context = await browser.newContext({ locale: "es-AR", timezoneId: "UTC", viewport: { width: 375, height: 900 } })
  t.after(() => context.close())
  await context.addCookies((await owner.context().cookies()).map(cookie => ({
    name: cookie.name, value: cookie.value, domain: "localhost", path: "/", secure: true, httpOnly: true, sameSite: "Lax" as const,
  })))
  const spanish = await context.newPage()
  spanish.setDefaultTimeout(15000)
  const spanishCdp = await spanish.context().newCDPSession(spanish)
  await spanishCdp.send("WebAuthn.enable")
  await spanishCdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  let spanishBegan = 0
  spanish.on("request", request => {
    if (new URL(request.url()).pathname === "/change/begin") spanishBegan++
  })
  await spanish.goto(origin + "/projects/demo")
  await spanish.getByRole("heading", { name: "Quién firma" }).waitFor()
  await spanish.getByRole("checkbox", { name: /Owner/ }).uncheck()
  await spanish.getByRole("button", { name: "Guardar firmantes" }).click()
  await spanish.locator("dialog.confirm").getByText("Owner").waitFor()
  await spanish.getByText("Ya no van a poder firmar los planes de este proyecto ni abrir sus recibos anteriores.").waitFor()
  assert.equal(spanishBegan, 0)
  await spanish.getByRole("button", { name: "Cancelar" }).click()
  assert.equal(file.db.query("SELECT * FROM approvers WHERE project='demo'").length, 1)
  await owner.goto(origin + "/projects/demo")
  await owner.getByRole("checkbox", { name: /Owner/ }).uncheck()
  await owner.getByRole("button", { name: "Save signers" }).click()
  const emptied = owner.waitForNavigation()
  await owner.getByRole("button", { name: "Continue" }).click()
  await emptied
  await spanish.goto(origin + "/projects/demo")
  await spanish.getByText("Nadie puede firmar los planes de este proyecto.").waitFor()
  await spanish.goto(origin + "/plans/demo/7/1")
  await spanish.getByRole("heading", { name: "Plan no disponible" }).waitFor()
  await spanish.getByRole("link", { name: "Quién firma" }).click()
  assert.equal(new URL(spanish.url()).hash, "#signers")
  assert(await spanish.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test("a cancelled passkey leaves the form usable, and Sign stays disabled until the plan loads", async t => {
  const file = open(":memory:")
  const settings = {
    POIMO_URL: "https://test.invalid", remote: undefined as import("../src/source.ts").Remote | undefined,
    GATE_RECOVERY_CODE: random(), GATE_ORIGIN: "", GATE_SETUP_CODE: random(),
  }
  const app = server(file.db, settings)
  t.after(() => { app.close(); file.close() })
  await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve))
  const addr = app.address()
  assert(addr && typeof addr === "object")
  const origin = settings.GATE_ORIGIN = "http://localhost:" + addr.port
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await device(browser, "en-US", 1280)
  await page.goto(origin)
  await page.getByLabel("Your name").fill("Owner")
  await page.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
  await page.getByRole("button", { name: "Create a passkey" }).click()
  await page.getByText("Signed in as Owner").waitFor()
  await page.goto(origin + "/projects")
  await page.getByLabel("Project reference").fill("demo")
  const token = random()
  await page.getByLabel("poimo token").fill(token)
  const added = page.waitForNavigation()
  await page.getByRole("button", { name: "Add project" }).click()
  await added

  await page.goto(origin + "/projects/demo")
  await page.evaluate(() => {
    const get = navigator.credentials.get.bind(navigator.credentials)
    let cancel = true
    navigator.credentials.get = async options => {
      if (cancel) {
        cancel = false
        throw new DOMException("cancelled", "NotAllowedError")
      }
      return get(options)
    }
  })
  await page.getByLabel("New token").fill(random())
  await page.getByRole("button", { name: "Replace token" }).click()
  await page.getByRole("button", { name: "Continue" }).click()
  await page.getByRole("alert").waitFor()
  assert.equal(await page.getByRole("button", { name: "Replace token" }).isDisabled(), false)
  const replaced = page.waitForNavigation()
  await page.getByRole("button", { name: "Replace token" }).click()
  await page.getByRole("button", { name: "Continue" }).click()
  await replaced
  assert.notEqual(file.db.query("SELECT token FROM projects WHERE ref='demo'")[0]?.token, token)

  const { sample, standIn } = await import("../src/source.ts")
  const plan = sample({ source: settings.POIMO_URL, project: "demo", goal: "7", version: "1" })
  settings.remote = standIn(plan, String(file.db.query("SELECT token FROM projects WHERE ref='demo'")[0]!.token), new Set())
  let release: () => void = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route("**/parts/**", async route => {
    await held
    await route.continue()
  })
  await page.goto(origin + "/plans/demo/7/1")
  await page.waitForSelector("#sign button")
  assert.equal(await page.locator("#sign button").isDisabled(), true)
  release()
  await page.waitForSelector("#sign button:enabled")
})

test("signer changes refuse a member, an unknown person, a stale list and the old requests", async t => {
  const file = open(":memory:")
  t.after(file.close)
  const { db } = file
  const ownerId = random()
  const guestId = random()
  const ownerCookie = await session(db, ownerId, 1, "Owner")
  const guestCookie = await session(db, guestId, 0, "Guest")
  db.query("INSERT INTO projects VALUES ('demo',?)", random())
  db.query("INSERT INTO approvers VALUES ('demo',?)", ownerId)
  const origin = "https://gate.test"
  const env = { GATE_ORIGIN: origin, GATE_SETUP_CODE: random() }
  async function change(cookie: string, body: unknown, step = "begin") {
    const response = await handle(new Request(origin + "/change/" + step, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    }), db, env)
    return { status: response.status, text: await response.text() }
  }

  const save = { action: "save-signers", project: "demo", signers: [ownerId, guestId], seen: [ownerId] }
  assert.equal((await change(guestCookie, { change: save })).status, 400)
  assert.equal((await change(ownerCookie, { change: { ...save, signers: [ownerId, random()] } })).status, 400)
  assert.equal((await change(ownerCookie, { change: { action: "approve", target: guestId, project: "demo" } })).status, 400)
  assert.equal((await change(ownerCookie, { change: { action: "revoke", target: ownerId, project: "demo" } })).status, 400)

  const begun = await change(ownerCookie, { change: save })
  assert.equal(begun.status, 200)
  db.query("INSERT INTO approvers VALUES ('demo',?)", guestId)
  const stale = await change(ownerCookie, { change: save, challenge: "x", id: "x", clientDataJSON: "x",
    authenticatorData: "x", signature: "x" }, "finish")
  assert.equal(stale.status, 409)
  assert.match(stale.text, /"error":"changed"/)
  assert.deepEqual(db.query("SELECT person FROM approvers WHERE project='demo' ORDER BY person").map(row => String(row.person)).sort(),
    [ownerId, guestId].sort())

  db.query("DELETE FROM approvers WHERE project='demo'")
  db.query("INSERT INTO approvers VALUES ('demo',?)", ownerId)
  const extras = Array.from({ length: 48 }, () => random())
  for (const id of extras) db.query("INSERT INTO people VALUES (?,?,0)", id, "P")
  const fifty = [ownerId, guestId, ...extras]
  assert.equal(fifty.length, 50)
  const wide = { action: "save-signers", project: "demo", signers: fifty, seen: [ownerId] }
  const payload = JSON.stringify({ change: wide })
  assert(payload.length < 16384)
  assert.equal((await change(ownerCookie, { change: wide })).status, 200)

  const tooLong = { action: "save-signers", project: "demo", signers: [...fifty, random()], seen: [ownerId] }
  const refused = await change(ownerCookie, { change: tooLong })
  assert.equal(refused.status, 400)
  assert.match(refused.text, /too-long/)

  const huge = await handle(new Request(origin + "/change/begin", {
    method: "POST",
    headers: { cookie: ownerCookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ change: save, pad: "x".repeat(20000) }),
  }), db, env)
  assert.equal(huge.status, 400)
  assert.match(await huge.text(), /too-long/)
  assert.equal(db.query("SELECT * FROM approvers WHERE project='demo'").length, 1)
})
