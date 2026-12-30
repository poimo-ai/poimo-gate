import { test } from "node:test"
import assert from "node:assert/strict"
import { chromium, type Browser, type Page } from "playwright-core"
import { open, server } from "../src/node.ts"
import { digest, random } from "../src/store.ts"

async function device(browser: Browser, locale: string, timezoneId: string, width: number) {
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

async function spanishCopy(browser: Browser, page: Page, origin: string) {
  const context = await browser.newContext({ locale: "es-AR", timezoneId: "UTC", viewport: { width: 375, height: 900 } })
  await context.addCookies((await page.context().cookies()).map(cookie => ({
    name: cookie.name, value: cookie.value, domain: "localhost", path: "/", secure: true, httpOnly: true, sameSite: "Lax" as const,
  })))
  const spanish = await context.newPage()
  spanish.setDefaultTimeout(15000)
  await spanish.goto(origin)
  return { context, spanish }
}

async function noPasskeyYet(page: Page, start: () => Promise<void>, text: string) {
  let began = 0
  const onRequest = (request: { url: () => string }) => {
    if (/\/(change|join|login)\/begin$/.test(new URL(request.url()).pathname)) began++
  }
  page.on("request", onRequest)
  await start()
  await page.getByText(text).waitFor()
  assert.equal(began, 0)
  page.off("request", onRequest)
}

test("risky actions explain themselves before a passkey, in English and Spanish", async t => {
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

  const owner = await device(browser, "en-US", "UTC", 375)
  await owner.goto(origin)
  await owner.getByLabel("Your name").fill("Owner")
  await owner.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
  await owner.getByLabel("Passkey name (optional)").fill("Laptop")
  await owner.getByRole("button", { name: "Create a passkey" }).click()
  await owner.getByText("Signed in as Owner").waitFor()

  await owner.goto(origin + "/projects")
  await owner.getByLabel("Project reference").fill("demo")
  const token = random()
  await owner.getByLabel("poimo token").fill(token)
  await owner.getByRole("button", { name: "Add project" }).click()
  await owner.getByRole("link", { name: "demo" }).click()

  await owner.goto(origin + "/account")
  await owner.getByRole("button", { name: "Add a passkey" }).click()
  await owner.locator("output").waitFor()
  const backup = await owner.locator("output").innerText()
  const other = await device(browser, "en-US", "UTC", 375)
  await other.goto(backup)
  await other.getByRole("button", { name: "Create a passkey" }).click()
  await other.getByText("Signed in as Owner").waitFor()

  await owner.goto(origin + "/people")
  await owner.getByLabel("Invitee name").fill("Guest")
  await owner.getByRole("button", { name: "Create invitation" }).click()
  await owner.locator("output").waitFor()
  const invite = await owner.locator("output").innerText()
  const guest = await device(browser, "en-US", "UTC", 375)
  await guest.goto(invite)
  await guest.getByRole("button", { name: "Create a passkey" }).click()
  await guest.getByText("Signed in as Guest").waitFor()

  await owner.goto(origin + "/projects/demo")
  await owner.getByLabel("New token").fill(random())
  await noPasskeyYet(owner, () => owner.getByRole("button", { name: "Replace token" }).click(),
    "The old token stops being used at once, including for receipts still waiting to be sent.")
  await owner.locator("dialog.confirm").getByText("demo").waitFor()
  await owner.getByRole("button", { name: "Cancel" }).click()
  assert.equal(file.db.query("SELECT token FROM projects WHERE ref='demo'")[0]?.token, token)

  await owner.goto(origin + "/account")
  const keys = file.db.query("SELECT id FROM credentials WHERE person=(SELECT id FROM people WHERE owner=1)").length
  await noPasskeyYet(owner, () => owner.getByRole("button", { name: "Remove" }).first().click(),
    "This passkey stops working, its sessions end, and the links it created are cancelled.")
  await owner.getByRole("button", { name: "Cancel" }).click()
  assert.equal(file.db.query("SELECT id FROM credentials WHERE person=(SELECT id FROM people WHERE owner=1)").length, keys)

  await owner.goto(origin + "/people")
  const grants = file.db.query("SELECT * FROM grants").length
  await noPasskeyYet(owner, () => owner.getByRole("button", { name: "Replace all passkeys" }).click(),
    "Nothing changes until this person opens the link and creates the new passkey. Then all of their earlier passkeys stop working.")
  await owner.locator("dialog.confirm").getByText("Guest").waitFor()
  await owner.getByRole("button", { name: "Cancel" }).click()
  assert.equal(file.db.query("SELECT * FROM grants").length, grants)

  const { context, spanish } = await spanishCopy(browser, owner, origin)
  t.after(() => context.close())
  await spanish.goto(origin + "/projects/demo")
  await spanish.getByLabel("Nuevo token").fill(random())
  await noPasskeyYet(spanish, () => spanish.getByRole("button", { name: "Reemplazar token" }).click(),
    "El token anterior deja de usarse al instante, también para los recibos que todavía esperan envío.")
  await spanish.getByRole("button", { name: "Cancelar" }).click()
  assert.equal(file.db.query("SELECT token FROM projects WHERE ref='demo'")[0]?.token, token)

  await spanish.goto(origin + "/account")
  await noPasskeyYet(spanish, () => spanish.getByRole("button", { name: "Eliminar" }).first().click(),
    "Esta llave deja de funcionar, se cierran sus sesiones y se cancelan los enlaces que creó.")
  await spanish.getByRole("button", { name: "Cancelar" }).click()

  await spanish.goto(origin + "/people")
  await noPasskeyYet(spanish, () => spanish.getByRole("button", { name: "Reemplazar todas las llaves" }).click(),
    "Nada cambia hasta que esta persona abra el enlace y cree la llave nueva. Entonces dejan de funcionar todas sus llaves anteriores.")
  await spanish.getByRole("button", { name: "Cancelar" }).click()
  assert(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert(await spanish.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  await owner.goto(origin + "/people")
  await owner.getByRole("button", { name: "Replace all passkeys" }).click()
  await owner.getByRole("button", { name: "Continue" }).click()
  await owner.locator("output").waitFor()
  const replace = await owner.locator("output").innerText()
  const grant = replace.split("#")[1]!
  const reader = await device(browser, "en-US", "UTC", 375)
  await reader.goto(replace)
  await reader.getByText("Your earlier passkeys will stop working when you create the new one.").waitFor()
  assert.equal(file.db.query("SELECT digest FROM grants WHERE digest=?", await digest(grant)).length, 1)
  await reader.getByRole("button", { name: "Create a passkey" }).click()
  await reader.getByText("Signed in as Guest").waitFor()

  await owner.goto(origin + "/people")
  await owner.getByRole("button", { name: "Replace all passkeys" }).click()
  await owner.getByRole("button", { name: "Continue" }).click()
  await owner.locator("output").waitFor()
  const spanishLink = await owner.locator("output").innerText()
  const spanishGrant = spanishLink.split("#")[1]!
  const spanishReader = await device(browser, "es-AR", "UTC", 375)
  await spanishReader.goto(spanishLink)
  await spanishReader.getByText("Tus llaves anteriores van a dejar de funcionar cuando crees la nueva.").waitFor()
  assert.equal(file.db.query("SELECT digest FROM grants WHERE digest=?", await digest(spanishGrant)).length, 1)

  const recover = await device(browser, "en-US", "UTC", 375)
  await recover.goto(origin + "/recover")
  await recover.getByText("Your earlier passkeys will stop working when you create the new one.").waitFor()
  assert.equal(file.db.query("SELECT * FROM recovered").length, 0)
  await recover.getByLabel("Recovery code").fill(settings.GATE_RECOVERY_CODE)
  await recover.getByRole("button", { name: "Create a passkey" }).click()
  await recover.getByText("Signed in as Owner").waitFor()

  const spanishRecover = await device(browser, "es-AR", "UTC", 375)
  await spanishRecover.goto(origin + "/recover")
  await spanishRecover.getByText("Tus llaves anteriores van a dejar de funcionar cuando crees la nueva.").waitFor()
})

test("Your account shows passkey names and dates in the browser language and time zone", async t => {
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

  const page = await device(browser, "en-US", "America/Argentina/Cordoba", 1280)
  await page.goto(origin)
  await page.getByLabel("Your name").fill("Owner")
  await page.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
  await page.getByLabel("Passkey name (optional)").fill("<Laptop>")
  await page.getByRole("button", { name: "Create a passkey" }).click()
  await page.getByText("Signed in as Owner").waitFor()
  await page.goto(origin + "/account")
  await page.getByRole("button", { name: "Add a passkey" }).click()
  await page.locator("output").waitFor()
  const backup = await page.locator("output").innerText()
  const other = await device(browser, "en-US", "America/Argentina/Cordoba", 1280)
  await other.goto(backup)
  await other.getByRole("button", { name: "Create a passkey" }).click()
  await other.getByText("Signed in as Owner").waitFor()

  const keys = file.db.query("SELECT id FROM credentials ORDER BY rowid")
  file.db.query("UPDATE credential_meta SET added=? WHERE id=?", "2024-03-01T15:04:00.000Z", String(keys[0]!.id))
  file.db.query("UPDATE credential_meta SET added=? WHERE id=?", "2025-11-20T08:30:00.000Z", String(keys[1]!.id))

  await page.goto(origin + "/account")
  await page.getByText("<Laptop>").waitFor()
  assert.equal(await page.locator(".passkey").count(), 2)
  assert.match(await page.locator(".passkey").nth(0).innerText(), /<Laptop>/)
  assert.match(await page.content(), /&lt;Laptop&gt;/)
  const first = await page.locator(".passkey time").nth(0).innerText()
  const second = await page.locator(".passkey time").nth(1).innerText()
  const expected = await page.evaluate(() => [...document.querySelectorAll(".passkey time")].map(el =>
    new Date((el as HTMLTimeElement).dateTime).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })))
  assert.deepEqual([first, second], expected)
  assert.notEqual(first, second)
  assert.doesNotMatch(first + second, /UTC/)
  await page.getByText("(current)").waitFor()

  const { context, spanish } = await spanishCopy(browser, page, origin)
  t.after(() => context.close())
  await spanish.goto(origin + "/account")
  await spanish.getByText("<Laptop>").waitFor()
  const spanishDate = await spanish.locator(".passkey time").nth(0).innerText()
  const expectedSpanish = await spanish.evaluate(() => {
    const stamp = document.querySelector(".passkey time") as HTMLTimeElement
    return new Date(stamp.dateTime).toLocaleString("es-AR", { dateStyle: "medium", timeStyle: "short" })
  })
  assert.equal(spanishDate, expectedSpanish)
  assert.notEqual(spanishDate, first)
  assert(await spanish.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})
