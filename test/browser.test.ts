import { test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { open, server } from "../src/node.ts"
import { random } from "../src/store.ts"

test("first owner in mobile Chrome with a virtual passkey", async t => {
  const file = open(":memory:")
  const settings = { GATE_ORIGIN: "", GATE_SETUP_CODE: random() }
  const app = server(file.db, settings)
  t.after(() => { app.close(); file.close() })
  await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve))
  const addr = app.address()
  assert(addr && typeof addr === "object")
  const origin = settings.GATE_ORIGIN = "http://localhost:" + addr.port
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: "es-AR", viewport: { width: 360, height: 740 } })
  page.setDefaultTimeout(15000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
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
})
