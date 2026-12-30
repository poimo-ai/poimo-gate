import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { chromium, type Page } from "playwright-core"
import { open, server } from "../src/node.ts"
import { sample, standIn, base64, originals, type Remote } from "../src/source.ts"
import { read, write } from "../src/format.ts"
import { visible } from "../src/visible.ts"
import { random } from "../src/store.ts"

mkdirSync("test/screenshots", { recursive: true })

function eightTasks(ref: { source: string, project: string, goal: string, version: string }, impostor = false) {
  const title = impostor ? "Review plan" : "Very long goal title that must stay in the signing bar without pushing the page sideways"
  const goal = write("goal", {
    title,
    description: "Keep source text visible. A    gap and a mark A\u200BB.",
    criteria: impostor ? ["Goal", "Task 4"] : ["Show the index", "Keep Sign in view"],
  })
  const plan = write("plan", {
    text: (impostor ? "Index\nSign\nCriteria\nTask 4\nReview plan\n" : "Read every task.\n")
      + "Case. Choose the last available time and keep the basket open.\n".repeat(impostor ? 40 : 700),
  })
  const tasks = Array.from({ length: 8 }, (_, i) => write("task", {
    id: impostor ? (i === 3 ? "Goal" : "Id " + (i + 1)) : "task-" + (i + 1),
    title: impostor ? (i === 3 ? "Task 4" : "Review plan") : "Task title " + (i + 1) + " for the index",
    description: "Do the work for step " + (i + 1) + ".",
    checks: i === 0 ? [] : ["Check " + (i + 1)],
    kind: "build", repository: "demo", environment: "test",
  }))
  return {
    ...ref, latest: ref.version,
    documents: { goal: base64(goal), plan: base64(plan), tasks: tasks.map(base64) },
  }
}

function signedValues(plan: ReturnType<typeof eightTasks>) {
  const docs = originals(plan.documents)
  const fields = [read("goal", docs.goal), read("plan", docs.plan), ...docs.tasks.map(task => read("task", task))]
  return fields.flatMap(doc => Object.values(doc).flatMap(value =>
    Array.isArray(value) ? [String(value.length), ...value] : [value]))
}

async function inView(page: Page, selector: string) {
  return page.locator(selector).evaluate(el => {
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight
      && box.right > 0 && box.left < innerWidth
  })
}

test("signing page index, values, impostor labels and proof", async t => {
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

  async function device(locale: string, width: number) {
    const page = await browser.newPage({ locale, viewport: { width, height: 900 } })
    page.setDefaultTimeout(20000)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("WebAuthn.enable")
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } })
    return page
  }

  const page = await device("en-US", 1280)
  await page.goto(origin)
  await page.getByLabel("Your name").fill("Owner")
  await page.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
  await page.getByRole("button", { name: "Create a passkey" }).click()
  await page.getByText("Signed in as Owner").waitFor()
  await page.getByRole("link", { name: "Projects", exact: true }).click()
  await page.getByLabel("Project reference").fill("p-11")
  const token = random()
  await page.getByLabel("poimo token").fill(token)
  await page.getByRole("button", { name: "Add project" }).click()
  await page.getByRole("link", { name: "p-11" }).click()
  await page.getByRole("button", { name: "Make approver" }).last().click()
  await page.getByText("Revoke approval rights").waitFor()

  const version = "nILqAwEqyA3PmLOhwaQwF_1vLsOtJmwl"
  const plan = eightTasks({ source: settings.POIMO_URL!, project: "p-11", goal: "533", version })
  const size = originals(plan.documents)
  assert(size.goal.length + size.plan.length + size.tasks.reduce((n, task) => n + task.length, 0) > 35000)
  settings.remote = standIn(plan, token, new Set())

  async function openPlan(tab: Page, hash = "") {
    await tab.goto(origin + "/plans/p-11/533/" + version + hash)
    await tab.waitForSelector("#sign button:enabled")
  }

  for (const [locale, width, lang] of [["en-US", 1280, "en"], ["en-US", 375, "en"], ["es-AR", 1280, "es"], ["es-AR", 375, "es"]] as const) {
    const tab = locale === "en-US" && width === 1280 ? page : await device(locale, width)
    if (tab !== page) {
      await tab.context().addCookies((await page.context().cookies()).map(cookie => ({
        name: cookie.name, value: cookie.value, domain: "localhost", path: "/", secure: true, httpOnly: true, sameSite: "Lax" as const,
      })))
    }
    await openPlan(tab)
    const labels = lang === "es"
      ? ["Objetivo", "Criterios", "Plan", "Tarea 1", "Tarea 2", "Tarea 3", "Tarea 4", "Tarea 5", "Tarea 6", "Tarea 7", "Tarea 8"]
      : ["Goal", "Criteria", "Plan", "Task 1", "Task 2", "Task 3", "Task 4", "Task 5", "Task 6", "Task 7", "Task 8"]
    const links = tab.locator(width === 375 ? ".indexpop a" : ".index a")
    assert.equal(await links.count(), 11)
    for (let i = 0; i < 11; i++) {
      if (width === 375 && !(await tab.locator(".indexbtn").evaluate(el => (el as HTMLDetailsElement).open)))
        await tab.locator(".indexbtn summary").click()
      await links.nth(i).click()
      const heading = tab.locator("section h2").nth(i)
      await heading.waitFor()
      assert.equal(await heading.evaluate(el => {
        const box = el.getBoundingClientRect()
        return box.top >= 0 && box.top < innerHeight && box.bottom > 0
      }), true)
      assert.match(await heading.innerText(), new RegExp("^" + labels[i]))
    }
    for (const place of ["top", "middle", "end"] as const) {
      await tab.evaluate(where => {
        const max = document.documentElement.scrollHeight - innerHeight
        scrollTo(0, where === "top" ? 0 : where === "middle" ? max / 2 : max)
      }, place)
      assert.equal(await inView(tab, ".signbar .plan"), true)
      assert.equal(await inView(tab, ".signbar .refs"), true)
      assert.equal(await inView(tab, "#sign button"), true)
      assert.match(await tab.locator(".signbar .refs").innerText(), /p-11/)
      assert.match(await tab.locator(".signbar .refs").innerText(), /533/)
    }
    assert.equal(await tab.locator("#sign button").count(), 1)
    assert(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (tab !== page) await tab.close()
  }

  await openPlan(page)
  assert.deepEqual(await page.locator(".signed").allTextContents(), signedValues(plan).map(visible))
  assert.equal(await page.locator("details, summary").count() > 0, true)
  assert.equal(await page.getByText("Checks · 0").count() + await page.locator("h3", { hasText: "Checks" }).count() > 0, true)
  assert.match(await page.locator("#task-1 h3[data-count-label]").innerText(), /Checks · 0/)

  const readUrl = page.url()
  await page.goto(readUrl.split("#")[0] + "#task-4")
  await page.waitForSelector("#sign button:enabled")
  assert.equal(await page.locator("#task-4 h2").evaluate(el => {
    const box = el.getBoundingClientRect()
    return box.top >= 0 && box.bottom > 0 && box.top < innerHeight
  }), true)

  const snapshot = readUrl.split("/read/")[1]!.split("#")[0]!
  const stored = JSON.parse(String(file.db.query("SELECT content FROM parts WHERE snapshot=? AND ordinal=0", snapshot)[0]!.content))
  assert.equal(stored[0][0], "goal / title")
  await page.getByRole("button", { name: "Sign", exact: true }).click()
  await page.getByRole("heading", { name: "Receipt" }).waitFor()

  const impostor = eightTasks({ source: settings.POIMO_URL!, project: "p-11", goal: "534", version: "2" }, true)
  settings.remote = standIn(impostor, token, new Set())
  await page.goto(origin + "/plans/p-11/534/2")
  await page.waitForSelector("#sign button:enabled")
  const allowed = /^(Review plan|Goal|Criteria|Plan|Task [1-8]|Title|Description|Text|Id|Checks|Kind|Repository|Environment|Criterion [1-9]|Check [1-9]|Index|Sign|Home|Projects|People|Your account|Activity|Menu)$/
  for (const text of await page.locator("h1, h2, h3, .index a, .indexpop a, summary").evaluateAll(nodes =>
    nodes.map(node => [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE)
      .map(child => child.textContent ?? "").join("").split(" · ")[0]!.trim()))) {
    if (text) assert.match(text, allowed)
  }
  for (const id of await page.locator("[id]").evaluateAll(nodes => nodes.map(node => node.id)))
    assert.match(id, /^(sign|warning|goal|criteria|plan|task-[1-8])$/)
  for (const href of await page.locator("a[href]").evaluateAll(nodes => nodes.map(node => node.getAttribute("href"))))
    assert.match(href ?? "", /^(#?(goal|criteria|plan|task-[1-8])|\/|\/projects|\/people|\/account|\/activity|\/receipts\/)/)
  assert.equal(await page.locator("h1 .plan, h2 .plan, h3 .plan").count() > 0, true)
  assert.equal(await page.locator(".plan", { hasText: "Review plan" }).count() > 0, true)
  assert.equal(await page.locator("h2", { hasText: "Review plan" }).count(), 0)
  await page.screenshot({ path: "test/screenshots/sign-impostor-en-1280.png" })
  await page.setViewportSize({ width: 375, height: 900 })
  await page.screenshot({ path: "test/screenshots/sign-impostor-en-375.png" })
  const spanish = await browser.newContext({ locale: "es-AR", viewport: { width: 1280, height: 900 } })
  t.after(() => spanish.close())
  await spanish.addCookies((await page.context().cookies()).map(cookie => ({
    name: cookie.name, value: cookie.value, domain: "localhost", path: "/", secure: true, httpOnly: true, sameSite: "Lax" as const,
  })))
  const esPage = await spanish.newPage()
  await esPage.goto(page.url().split("#")[0]!)
  await esPage.waitForSelector("#sign button:enabled")
  await esPage.screenshot({ path: "test/screenshots/sign-impostor-es-1280.png" })
  await esPage.setViewportSize({ width: 375, height: 900 })
  await esPage.screenshot({ path: "test/screenshots/sign-impostor-es-375.png" })

  await page.setViewportSize({ width: 1280, height: 900 })
  const delayed = eightTasks({ source: settings.POIMO_URL!, project: "p-11", goal: "535", version: "3" })
  settings.remote = standIn(delayed, token, new Set())
  await page.goto(origin + "/plans/p-11/535/3")
  await page.waitForURL(/\/read\//)
  const count = Number(await page.locator("section[data-count]").getAttribute("data-count"))
  await page.route("**/parts/**", async route => {
    if (route.request().url().endsWith("/" + (count - 1))) {
      await new Promise(resolve => setTimeout(resolve, 400))
      await route.fulfill({ status: 500, body: "no" })
      return
    }
    await route.continue()
  })
  await page.reload()
  await page.getByRole("alert").waitFor()
  assert.equal(await page.locator("#sign button").isDisabled(), true)
})
