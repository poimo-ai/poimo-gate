import { test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { handle } from "../src/gate.ts"
import { open, server } from "../src/node.ts"
import { sample, standIn, base64, type Remote } from "../src/source.ts"
import { write } from "../src/format.ts"
import { digest, random } from "../src/store.ts"
import { shortenMarked, planTitle } from "../src/pages.ts"
import { visible } from "../src/visible.ts"

async function session(db: ReturnType<typeof open>["db"], person: string, owner: number, name: string) {
  const token = random()
  const cred = random()
  db.query("INSERT INTO people VALUES (?,?,?)", person, name, owner)
  db.query("INSERT INTO credentials VALUES (?,?,?,?,?,?)", cred, person, -257, "test", 0, 0)
  db.query("INSERT INTO sessions VALUES (?,?,?,?)", await digest(token), person, Date.now() + 3600000, cred)
  return "__Host-gate=" + token
}

test("marked titles shorten without cutting a mark", () => {
  const marked = visible("Hello\u200Bworld" + "x".repeat(120))
  const short = shortenMarked(marked, 20)
  assert.equal(short.includes("⟦U+200B⟧") || !short.includes("⟦U+200"), true)
  assert.doesNotMatch(short, /⟦[^⟧]*$/)
  assert.equal(planTitle("   ", false).text, "Untitled")
  assert.equal(planTitle("   ", false).empty, true)
  assert.equal(planTitle("Untitled", false).empty, false)
  assert.equal(planTitle("Plan\u0007title", true).empty, false)
  let mixed = ""
  for (let i = 0; i < 80; i++) mixed += "\n" + " ".repeat((i % 7) + 1)
  const kept = shortenMarked(visible(mixed + "title"), 160)
  assert.match(kept, /^⟦/)
  assert.match(kept, /⟧…$/)
  assert.notEqual(kept, "…")
})

test("home lists readable receipts and hides revoked ones", async t => {
  const file = open(":memory:")
  t.after(file.close)
  const { db } = file
  const ownerId = random()
  const cookie = await session(db, ownerId, 1, "Owner")
  const token = random()
  db.query("INSERT INTO projects VALUES ('p-11',?)", token)
  db.query("INSERT INTO approvers VALUES ('p-11',?)", ownerId)
  const version = "nILqAwEqyA3PmLOhwaQwF_1vLsOtJmwl"
  const env = { GATE_ORIGIN: "https://gate.test", POIMO_URL: "https://poimo.test", remote: undefined as Remote | undefined }
  const long = "A very long goal title that must wrap on a narrow phone without pushing the page sideways ".repeat(3)
  const plan = sample({ source: env.POIMO_URL, project: "p-11", goal: "533", version })
  plan.documents.goal = base64(write("goal", { title: long, description: "Keep source text visible.", criteria: ["Review every task"] }))
  env.remote = standIn(plan, token, new Set())

  const opened = await handle(new Request("https://gate.test/plans/p-11/533/" + version, { headers: { cookie } }), db, env)
  assert.equal(opened.status, 303)
  const readPath = opened.headers.get("Location")!
  const snap = readPath.split("/").pop()!
  db.query("INSERT INTO receipts VALUES (?,?,?,?,?,?)", random(), snap, JSON.stringify({
    source: env.POIMO_URL, project: "p-11", goal: "533", version,
  }), "[]", JSON.stringify({ receipt: "eA==", signature: "eA==" }), 0)

  const home = await (await handle(new Request("https://gate.test/", { headers: { cookie, "accept-language": "en" } }), db, env)).text()
  assert.match(home, /Recently signed plans/)
  assert.doesNotMatch(home, /<form class="change"/)
  assert.match(home, /Public key/)
  assert.match(home, /data-copy="pub"/)

  db.query("DELETE FROM approvers WHERE project=? AND person=?", "p-11", ownerId)
  const hidden = await (await handle(new Request("https://gate.test/", { headers: { cookie } }), db, env)).text()
  assert.doesNotMatch(hidden, /p-11/)
})

test("owner pages, menu, dates and member refusal in Chrome", async t => {
  const file = open(":memory:")
  const settings = {
    POIMO_URL: "https://test.invalid" as string | undefined, remote: undefined as Remote | undefined,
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

  async function device(locale: string, timezoneId: string, width: number) {
    const page = await browser.newPage({ locale, timezoneId, viewport: { width, height: 900 } })
    page.setDefaultTimeout(15000)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("WebAuthn.enable")
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } })
    return page
  }

  const page = await device("en-US", "America/Argentina/Cordoba", 1280)
  await page.goto(origin)
  await page.getByLabel("Your name").fill("Owner")
  await page.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
  await page.getByRole("button", { name: "Create a passkey" }).click()
  await page.getByText("Signed in as Owner").waitFor()
  await page.getByText("No signed plans yet.").waitFor()
  assert.equal(await page.locator("form.change").count(), 0)
  assert.equal(await page.locator("button.primary").count(), 0)

  const menu = ["Home", "Projects", "People", "Your account", "Activity"]
  async function expectMenu(tab = page) {
    for (const name of menu) assert.equal(await tab.getByRole("link", { name, exact: true }).count() > 0, true)
  }
  await expectMenu()

  await page.getByRole("link", { name: "Projects", exact: true }).click()
  assert.equal(new URL(page.url()).pathname, "/projects")
  await expectMenu()
  await page.getByLabel("Project reference").fill("p-11")
  const token = random()
  await page.getByLabel("poimo token").fill(token)
  await page.getByRole("button", { name: "Add project" }).click()
  await page.getByRole("link", { name: "p-11" }).click()
  assert.equal(new URL(page.url()).pathname, "/projects/p-11")
  await expectMenu()
  await page.getByRole("heading", { name: "Who signs" }).waitFor()
  assert.equal(await page.getByRole("checkbox", { name: /Owner/ }).isChecked(), true)
  assert.equal(new URL(page.url()).pathname, "/projects/p-11")

  await page.getByRole("link", { name: "People", exact: true }).click()
  assert.equal(new URL(page.url()).pathname, "/people")
  await page.getByText("Owner ·").waitFor()
  await expectMenu()

  await page.getByRole("link", { name: "Your account", exact: true }).click()
  assert.equal(new URL(page.url()).pathname, "/account")
  await page.getByRole("heading", { name: "Your passkeys" }).waitFor()
  await page.getByRole("button", { name: "Sign out" }).waitFor()
  await expectMenu()
  const accountGap = await page.evaluate(() => {
    const panel = document.querySelector(".panel")!.getBoundingClientRect()
    const add = document.querySelector("form.change")!.getBoundingClientRect()
    const out = document.querySelector("form.logout")!.getBoundingClientRect()
    const row = document.querySelector(".row")!
    const style = getComputedStyle(row)
    return {
      panelToAdd: add.top - panel.bottom,
      addToOut: out.top - add.bottom,
      padLeft: parseFloat(style.paddingLeft),
    }
  })
  assert(accountGap.panelToAdd >= 12)
  assert(accountGap.addToOut >= 12)
  assert(accountGap.padLeft >= 16)
  const ownerId = String(file.db.query("SELECT id FROM people WHERE owner=1")[0]!.id)
  file.db.query("INSERT INTO credentials VALUES (?,?,?,?,?,?)", random(), ownerId, -257, "test", 0, 0)
  await page.reload()
  await page.getByRole("button", { name: "Remove" }).first().waitFor()

  await page.getByRole("link", { name: "Activity", exact: true }).click()
  assert.equal(new URL(page.url()).pathname, "/activity")
  await page.locator("time").first().waitFor()
  await expectMenu()

  const version = "nILqAwEqyA3PmLOhwaQwF_1vLsOtJmwl"
  const long = "Very long goal title for the home list that should wrap instead of scrolling sideways on a phone ".repeat(2)
  const first = sample({ source: settings.POIMO_URL!, project: "p-11", goal: "533", version })
  first.documents.goal = base64(write("goal", { title: long, description: "Keep source text visible.", criteria: ["One"] }))
  const delivered = new Set<string>()
  settings.remote = standIn(first, token, delivered)
  await page.goto(origin + "/plans/p-11/533/" + version)
  await expectMenu()
  await page.waitForSelector("#sign button:enabled")
  await page.getByRole("button", { name: "Sign", exact: true }).click()
  await page.getByRole("heading", { name: "Receipt" }).waitFor()
  await expectMenu()
  const receiptUrl = page.url()

  const second = sample({ source: settings.POIMO_URL!, project: "p-11", goal: "534", version: "2" })
  settings.remote = async req => {
    if (req.method === "POST") return new Response(null, { status: 503 })
    return standIn(second, token, delivered)(req)
  }
  await page.goto(origin + "/plans/p-11/534/2")
  await page.waitForSelector("#sign button:enabled")
  await page.getByRole("button", { name: "Sign", exact: true }).click()
  await page.getByText("Delivery pending").waitFor()

  await page.goto(origin + "/plans/example/short/1")
  await page.waitForSelector("#sign button:enabled")
  await page.getByRole("button", { name: "Sign", exact: true }).click()
  await page.getByText("Example only").waitFor()

  const blank = sample({ source: settings.POIMO_URL!, project: "p-11", goal: "535", version: "3" })
  blank.documents.goal = base64(write("goal", { title: "   ", description: "Empty title.", criteria: ["One"] }))
  settings.remote = standIn(blank, token, delivered)
  await page.goto(origin + "/plans/p-11/535/3")
  await page.waitForSelector("#sign button:enabled")
  await page.getByRole("button", { name: "Sign", exact: true }).click()
  await page.getByRole("heading", { name: "Receipt" }).waitFor()

  await page.goto(origin)
  const rows = page.locator("a.entry")
  await rows.first().waitFor()
  assert.equal(await rows.count(), 4)
  assert.equal(await page.locator("a.entry .untitled").count(), 1)
  assert.equal(await page.locator("a.entry .untitled").innerText(), "Untitled")
  assert.equal(await page.locator("a.entry .plan").count(), 3)
  const texts = await rows.allTextContents()
  assert.match(texts[0]!, /Untitled/)
  assert.match(texts[1]!, /Example only/)
  assert.match(texts[2]!, /Pending/)
  assert.match(texts[3]!, /Received/)
  assert.match(texts[3]!, /Very long goal title/)
  assert.match(texts[3]!, /p-11/)
  assert.match(texts[3]!, /533/)
  assert.match(texts[3]!, /nILqAwEq/)
  assert.equal(await page.locator("form.change").count(), 0)
  assert.equal(await page.locator("h1 .plan, h2 .plan").count(), 0)
  const local = await page.locator("a.entry time").nth(3).innerText()
  const expectedLocal = await page.evaluate(() => {
    const stamp = document.querySelectorAll("a.entry time")[3] as HTMLTimeElement
    return new Date(stamp.dateTime).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })
  })
  assert.equal(local, expectedLocal)
  assert.doesNotMatch(local, /UTC/)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  await page.goto(origin + "/missing")
  await page.getByRole("heading", { name: "Page not found" }).waitFor()
  await expectMenu()

  const utc = await (await fetch(origin + "/activity", { headers: { cookie: (await page.context().cookies()).map(c => c.name + "=" + c.value).join("; ") } })).text()
  assert.match(utc, /UTC/)

  const spanishContext = await browser.newContext({ locale: "es-AR", timezoneId: "UTC", viewport: { width: 375, height: 900 } })
  t.after(() => spanishContext.close())
  await spanishContext.addCookies((await page.context().cookies()).map(cookie => ({
    name: cookie.name, value: cookie.value, domain: "localhost", path: "/", secure: true, httpOnly: true, sameSite: "Lax" as const,
  })))
  const spanish = await spanishContext.newPage()
  spanish.setDefaultTimeout(15000)
  await spanish.goto(origin)
  await spanish.getByText("Sesión iniciada como Owner").waitFor()
  await spanish.getByText("Sin título").waitFor()
  const spanishDate = await spanish.locator("a.entry time").nth(3).innerText()
  const expectedSpanish = await spanish.evaluate(() => {
    const stamp = document.querySelectorAll("a.entry time")[3] as HTMLTimeElement
    return new Date(stamp.dateTime).toLocaleString("es-AR", { dateStyle: "medium", timeStyle: "short" })
  })
  assert.equal(spanishDate, expectedSpanish)
  assert.notEqual(spanishDate, local)
  assert.equal(await spanish.locator(".entry .state").first().evaluate(el => getComputedStyle(el).display), "flex")
  assert(await spanish.locator(".entry .state").first().evaluate(el => {
    const dot = getComputedStyle(el, "::before")
    return parseFloat(dot.width) >= 8 && parseFloat(dot.height) >= 8
  }))
  assert.equal(await spanish.locator("a.entry .untitled").innerText(), "Sin título")
  assert(await spanish.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.equal(await spanish.locator("button.primary").count(), 0)
  await spanish.goto(origin + "/account")
  const remove = spanish.getByRole("button", { name: "Eliminar" }).first()
  await remove.waitFor()
  const box = await remove.evaluate(el => {
    const style = getComputedStyle(el)
    return { wrap: style.whiteSpace, height: el.getBoundingClientRect().height, line: parseFloat(style.lineHeight) || 20 }
  })
  assert.equal(box.wrap, "nowrap")
  assert(box.height < box.line * 2)
  assert(await spanish.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  await page.goto(origin + "/people")
  await page.getByLabel("Invitee name").fill("Guest")
  await page.getByRole("button", { name: "Create invitation" }).click()
  await page.locator("output").waitFor()
  const link = await page.locator("output").innerText()
  const member = await device("en-US", "UTC", 1280)
  await member.goto(link)
  await member.getByRole("button", { name: "Create a passkey" }).click()
  await member.getByText("Signed in as Guest").waitFor()
  assert.equal(await member.getByRole("link", { name: "Projects", exact: true }).count(), 0)
  assert.equal(await member.getByRole("link", { name: "Home", exact: true }).count() > 0, true)
  for (const path of ["/projects", "/people", "/activity", "/projects/p-11"]) {
    const refused = await member.goto(origin + path)
    assert.equal(refused?.status(), 403)
    await member.getByRole("heading", { name: "You cannot open this page." }).waitFor()
  }

  await page.goto(origin + "/projects/p-11")
  await page.getByRole("checkbox", { name: /Owner/ }).uncheck()
  const revoked = page.waitForNavigation()
  await page.getByRole("button", { name: "Save signers" }).click()
  await page.getByRole("button", { name: "Continue" }).click()
  await revoked
  await page.getByText("Nobody can sign this project's plans.").waitFor()
  await page.goto(origin)
  assert.equal(await page.locator("a.entry").count(), 1)
  assert.match(await page.locator("a.entry").innerText(), /Example only/)
  await page.goto(receiptUrl)
  await page.getByRole("heading", { name: "Plan unavailable" }).waitFor()
})
