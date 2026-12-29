import { test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { open, server } from "../src/node.ts"
import { random } from "../src/store.ts"

test("first owner in mobile Chrome with a virtual passkey", async t => {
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
  async function device(locale = "en") {
    const page = await browser.newPage({ locale, viewport: { width: 360, height: 740 } })
    page.setDefaultTimeout(15000)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("WebAuthn.enable")
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } })
    return page
  }
  const page = await device("es-AR")
  await page.goto(origin)
  await page.getByLabel("Tu nombre").fill("<owner>")
  await page.getByLabel("Código de configuración").fill(settings.GATE_SETUP_CODE)
  await page.getByRole("button").click()
  await page.getByText("Clave pública").waitFor()
  assert.equal(await page.evaluate(() => document.cookie), "")
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  const pub = await page.locator("dd").allTextContents()
  const logout = page.waitForResponse(r => r.url() === origin + "/logout")
  await page.getByText("Cerrar sesión").click()
  assert.equal((await logout).status(), 303)
  await page.getByRole("button", { name: "Entrar con una llave de acceso" }).click()
  await page.getByText("Clave pública").waitFor()
  assert.deepEqual(await page.locator("dd").allTextContents(), pub)
  const refused = await page.request.post(origin + "/setup/begin", {
    headers: { origin }, data: { code: settings.GATE_SETUP_CODE },
  })
  assert.equal(refused.status(), 403)

  const invite = async (name: string) => {
    await page.getByLabel("Nombre del invitado").fill(name)
    await page.getByRole("button", { name: "Crear invitación" }).click()
    await page.locator("output").waitFor()
    const link = await page.locator("output").innerText()
    await page.reload()
    return link
  }
  const member = await device()
  const join = async (link: string) => {
    await member.goto(link)
    await member.getByRole("button", { name: "Create a passkey" }).click()
  }
  const expired = await invite("Expired")
  file.db.query("UPDATE grants SET expires=0")
  await join(expired)
  await member.getByRole("alert").waitFor()
  assert.equal(file.db.query("SELECT * FROM people").length, 1)
  await member.goto(origin)
  const link = await invite("Guest")
  await join(link)
  await member.getByText("Signed in as Guest").waitFor()
  assert.equal(await member.getByText("Activity").count(), 0)
  const other = await device()
  await other.goto(link)
  await other.getByText("Create a passkey", { exact: true }).click()
  await other.getByRole("alert").waitFor()
  assert.equal(file.db.query("SELECT * FROM people").length, 2)
  await page.reload()
  await page.getByLabel("Referencia del proyecto").fill("demo")
  const token = random()
  await page.getByLabel("poimo token").fill(token)
  await page.getByRole("button", { name: "Agregar proyecto" }).click()
  await page.getByRole("heading", { name: "demo" }).waitFor()
  assert(!(await page.content()).includes(token))
  await page.getByRole("button", { name: "Dar permiso para firmar" }).last().click()
  await page.getByText("Quitar permiso para firmar").waitFor()
  assert.equal(file.db.query("SELECT name FROM people JOIN approvers ON id=person WHERE project='demo'")[0]?.name, "Guest")

  // Move the authorized new-key ceremony to a second virtual device.
  const next = await device()
  await member.getByText("Add a passkey").click()
  await member.locator("output").waitFor()
  const backup = await member.locator("output").innerText()
  await member.goto(backup)
  await member.getByRole("button", { name: "Create a passkey" }).click()
  await member.getByText("This device already has a passkey. Use another device.").waitFor()
  assert.equal(file.db.query("SELECT * FROM credentials").length, 2)
  await member.goto(origin)
  await member.getByText("Sign out").click()
  await member.getByRole("button", { name: "Sign in with a passkey" }).click()
  await member.getByText("Signed in as Guest").waitFor()
  await next.goto(backup)
  await next.getByText("Create a passkey", { exact: true }).click()
  await next.getByText("Signed in as Guest").waitFor()
  await next.getByRole("button", { name: "Remove" }).first().click()
  await next.getByRole("button", { name: "Remove" }).first().waitFor({ state: "detached" })
  await member.goto(origin)
  await member.getByRole("button", { name: "Sign in with a passkey" }).click()
  await member.getByRole("alert").waitFor()
  await next.getByText("Sign out").click()
  await next.getByRole("button", { name: "Sign in with a passkey" }).click()
  await next.getByText("Signed in as Guest").waitFor()
  assert.deepEqual(await next.locator("dd").allTextContents(), pub)

  await page.getByRole("button", { name: "Reemplazar todas las llaves" }).click()
  await page.locator("output").waitFor()
  await other.goto(origin)
  await other.goto(await page.locator("output").innerText())
  await other.getByText("Create a passkey", { exact: true }).click()
  await other.getByText("Signed in as Guest").waitFor()
  await next.reload()
  await next.getByRole("button", { name: "Sign in with a passkey" }).waitFor()
  const restored = await device()
  await restored.goto(origin + "/recover")
  await restored.getByLabel("Recovery code").fill(settings.GATE_RECOVERY_CODE)
  await restored.getByRole("button").click()
  await restored.getByText("Signed in as <owner>").waitFor()
  assert.deepEqual(await restored.locator("dd").allTextContents(), pub)
})
