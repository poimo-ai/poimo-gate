import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium, type Browser, type Page } from "playwright-core"
import { open, server } from "../src/node.ts"
import { sample, standIn, type Remote } from "../src/source.ts"
import { random } from "../src/store.ts"

function listedRoutes() {
  const gate = readFileSync("src/gate.ts", "utf8")
  const plans = readFileSync("src/plans.ts", "utf8")
  const routes = new Set<string>()
  for (const match of gate.matchAll(/path === "(\/[^"]*)"/g)) routes.add(match[1]!)
  const signed = gate.match(/const signed = \[([^\]]+)\]/)
  assert(signed, "signed page list")
  for (const match of signed[1]!.matchAll(/"(\/[^"]*)"/g)) routes.add(match[1]!)
  if (gate.includes("/projects\\/(")) routes.add("/projects/:ref")
  if (/plans\|read\|parts\|receipts/.test(gate)) {
    routes.add("/plans/:project/:goal/:version")
    routes.add("/read/:snapshot")
    routes.add("/receipts/:id")
  }
  if (plans.includes('tail === "download"')) routes.add("/receipts/:id/download")
  if (plans.includes('tail === "documents"')) routes.add("/receipts/:id/documents")
  if (plans.includes('route === "parts"')) routes.add("/parts/:snapshot/:ordinal")
  for (const route of [...routes]) {
    if (route === "/gate.css" || route === "/auth.js" || route === "/logout"
      || /\/(begin|finish|peek)$/.test(route)) routes.delete(route)
  }
  return [...routes].sort()
}

async function device(browser: Browser, locale: string, timezoneId: string) {
  const page = await browser.newPage({ locale, timezoneId, viewport: { width: 375, height: 800 } })
  page.setDefaultTimeout(15000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  return page
}

async function inspect(page: Page, signedIn: boolean, locale: string) {
  const es = locale.startsWith("es")
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
    && document.body.scrollWidth <= innerWidth), page.url())
  if (signedIn) {
    const menu = page.locator("details.menu")
    await menu.waitFor()
    assert.equal(await menu.evaluate(el => getComputedStyle(el).display !== "none"), true, page.url())
    assert.match(await menu.locator("summary").innerText(), es ? /Menú/ : /Menu/)
  }
  assert.ok(await page.locator("button.primary").count() <= 1, page.url())
  const dates = await page.locator("time[datetime]").evaluateAll((nodes, tag) => nodes.map(node => {
    const el = node as HTMLTimeElement
    return {
      text: el.textContent ?? "",
      expected: new Date(el.dateTime).toLocaleString(tag, { dateStyle: "medium", timeStyle: "short" }),
    }
  }), es ? "es-AR" : "en-US")
  for (const date of dates) {
    assert.equal(date.text, date.expected, page.url())
    assert.doesNotMatch(date.text, /\d{4}-\d{2}-\d{2}T/)
  }
  const visible = await page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement
    for (const pre of clone.querySelectorAll("pre")) pre.remove()
    return clone.innerText
  })
  assert.doesNotMatch(visible, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, page.url())
}

test("every page, dialog and error at 375 px in English and Spanish", { timeout: 180000 }, async t => {
  const routes = listedRoutes()
  for (const needed of ["/", "/projects", "/people", "/account", "/activity", "/join", "/recover",
    "/projects/:ref", "/plans/:project/:goal/:version", "/read/:snapshot", "/receipts/:id"])
    assert.ok(routes.includes(needed), "missing route " + needed + " in " + routes.join(","))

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

  const owner = await device(browser, "en-US", "America/Argentina/Cordoba")
  await owner.goto(origin)
  await inspect(owner, false, "en-US")
  await owner.getByLabel("Your name").fill("Owner")
  await owner.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
  await owner.getByRole("button", { name: "Create a passkey" }).click()
  await owner.getByText("Signed in as Owner").waitFor()

  await owner.goto(origin + "/people")
  await owner.getByLabel("Invitee name").fill("Guest")
  await owner.getByRole("button", { name: "Create invitation" }).click()
  await owner.locator("dialog.link[open]").waitFor()
  const invite = await owner.locator("output").innerText()
  await owner.reload()
  const guest = await device(browser, "en-US", "UTC")
  await guest.goto(invite)
  await inspect(guest, false, "en-US")
  await guest.getByRole("button", { name: "Create a passkey" }).click()
  await guest.getByText("Signed in as Guest").waitFor()

  const token = random()
  await owner.goto(origin + "/projects")
  await owner.getByLabel("Project reference").fill("demo")
  await owner.getByLabel("poimo token").fill(token)
  await owner.getByRole("button", { name: "Add project" }).click()
  await owner.getByRole("link", { name: "demo" }).waitFor()

  const plan = sample({ source: settings.POIMO_URL!, project: "demo", goal: "7", version: "1" })
  settings.remote = standIn(plan, token, new Set())
  await owner.goto(origin + "/plans/demo/7/1")
  await owner.waitForSelector("#sign button:enabled")
  const snapshot = new URL(owner.url()).pathname.split("/")[2]!
  await owner.getByRole("button", { name: "Sign", exact: true }).click()
  await owner.getByRole("heading", { name: "Receipt" }).waitFor()
  const receiptId = new URL(owner.url()).pathname.split("/")[2]!

  await owner.goto(origin + "/account")
  await owner.getByRole("button", { name: "Add a passkey" }).click()
  await owner.locator("dialog.link[open]").waitFor()
  const backup = await owner.locator("output").innerText()
  await owner.reload()
  const second = await device(browser, "en-US", "UTC")
  await second.goto(backup)
  await second.getByRole("button", { name: "Create a passkey" }).click()
  await second.getByText("Signed in as Owner").waitFor()

  const concrete = (route: string) => route
    .replace("/projects/:ref", "/projects/demo")
    .replace("/plans/:project/:goal/:version", "/plans/demo/7/1")
    .replace("/read/:snapshot", "/read/" + snapshot)
    .replace("/receipts/:id/download", "/receipts/" + receiptId + "/download")
    .replace("/receipts/:id/documents", "/receipts/" + receiptId + "/documents")
    .replace("/receipts/:id", "/receipts/" + receiptId)
    .replace("/parts/:snapshot/:ordinal", "/parts/" + snapshot + "/0")

  const zones = [
    { locale: "en-US", zone: "America/Argentina/Cordoba", login: "Sign in with a passkey", hello: "Signed in as Owner" },
    { locale: "es-AR", zone: "Pacific/Kiritimati", login: "Entrar con una llave de acceso", hello: "Sesión iniciada como Owner" },
  ] as const

  for (const zone of zones) {
    const context = await browser.newContext({ locale: zone.locale, timezoneId: zone.zone, viewport: { width: 375, height: 800 } })
    t.after(() => context.close())
    await context.addCookies((await owner.context().cookies()).map(cookie => ({
      name: cookie.name, value: cookie.value, domain: "localhost", path: "/", secure: true, httpOnly: true, sameSite: "Lax" as const,
    })))
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const login = await device(browser, zone.locale, zone.zone)
    await login.goto(origin)
    await inspect(login, false, zone.locale)
    await login.close()
    await page.goto(origin)
    await page.getByText(zone.hello).waitFor()

    for (const route of routes) {
      if (route === "/join" || route === "/recover") continue
      const path = concrete(route)
      if (path.includes(":")) throw Error("unmapped route " + route)
      if (path.startsWith("/parts/") || path.endsWith("/download") || path.endsWith("/documents")) {
        const response = await page.request.get(origin + path)
        assert.equal(response.ok(), true, path)
        continue
      }
      await page.goto(origin + path)
      if (path.startsWith("/plans/")) await page.waitForSelector("#sign button:enabled")
      await inspect(page, true, zone.locale)
    }

    await page.goto(origin + "/missing-page")
    await inspect(page, true, zone.locale)
    await page.goto(origin + "/plans/demo/7/9")
    await inspect(page, true, zone.locale)
    await page.goto(origin + "/recover")
    await inspect(page, false, zone.locale)

    const es = zone.locale.startsWith("es")
    await owner.setViewportSize({ width: 375, height: 800 })
    await owner.route("**/*", route => route.continue({
      headers: { ...route.request().headers(), "accept-language": es ? "es-AR" : "en-US" },
    }))
    await owner.goto(origin + "/people")
    await owner.getByLabel(es ? "Nombre del invitado" : "Invitee name").fill("Sweep")
    await owner.getByRole("button", { name: es ? "Crear invitación" : "Create invitation" }).click()
    await owner.locator("dialog.link[open]").waitFor()
    await inspect(owner, true, zone.locale)
    await owner.reload()
    await owner.unroute("**/*")

    await page.goto(origin + "/account")
    await page.getByRole("button", { name: es ? "Eliminar" : "Remove" }).first().click()
    await page.locator("dialog.confirm[open]").waitFor()
    await inspect(page, true, zone.locale)
    await page.getByRole("button", { name: es ? "Cancelar" : "Cancel" }).click()

    await page.goto(origin + "/projects/demo")
    await page.getByLabel(es ? "Nuevo token" : "New token").fill(random())
    await page.getByRole("button", { name: es ? "Reemplazar token" : "Replace token" }).click()
    await page.locator("dialog.confirm[open]").waitFor()
    await inspect(page, true, zone.locale)
    await page.getByRole("button", { name: es ? "Cancelar" : "Cancel" }).click()

    await page.goto(origin + "/people")
    await page.getByRole("button", { name: es ? "Reemplazar todas las llaves" : "Replace all passkeys" }).click()
    await page.locator("dialog.confirm[open]").waitFor()
    await inspect(page, true, zone.locale)
    await page.getByRole("button", { name: es ? "Cancelar" : "Cancel" }).click()

    await guest.goto(origin + "/people")
    if (es) {
      const spanishGuest = await browser.newContext({ locale: "es-AR", timezoneId: zone.zone, viewport: { width: 375, height: 800 } })
      t.after(() => spanishGuest.close())
      await spanishGuest.addCookies((await guest.context().cookies()).map(cookie => ({
        name: cookie.name, value: cookie.value, domain: "localhost", path: "/", secure: true, httpOnly: true, sameSite: "Lax" as const,
      })))
      const guestPage = await spanishGuest.newPage()
      guestPage.setDefaultTimeout(15000)
      await guestPage.goto(origin + "/people")
      await inspect(guestPage, true, "es-AR")
    } else {
      await inspect(guest, true, "en-US")
    }
  }

  const used = await device(browser, "en-US", "America/Argentina/Cordoba")
  await used.goto(invite)
  await inspect(used, false, "en-US")

  const bare = open(":memory:")
  const bareSettings = { GATE_ORIGIN: "" as string | undefined, GATE_SETUP_CODE: "" }
  const bareApp = server(bare.db, bareSettings)
  t.after(() => { bareApp.close(); bare.close() })
  await new Promise<void>(resolve => bareApp.listen(0, "127.0.0.1", resolve))
  const bareAddr = bareApp.address()
  assert(bareAddr && typeof bareAddr === "object")
  const bareOrigin = "http://localhost:" + bareAddr.port
  const setup = await device(browser, "es-AR", "Pacific/Kiritimati")
  await setup.goto(bareOrigin)
  await inspect(setup, false, "es-AR")
  bareSettings.GATE_ORIGIN = bareOrigin
  await setup.goto(bareOrigin)
  await inspect(setup, false, "es-AR")
})
