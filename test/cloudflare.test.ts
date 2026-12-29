import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { chromium } from "playwright-core"
import { random } from "../src/store.ts"

const workerd = createRequire(import.meta.url)("workerd").default
const origin = "http://localhost:18782"

test("button settings and persistent SQLite Worker", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gate-worker-"))
  t.after(() => rmSync(dir, { recursive: true }))
  // keep_vars belongs to Wrangler's deployment client, not the local runtime.
  const { keep_vars, ...config } = JSON.parse(readFileSync("wrangler.json", "utf8"))
  assert.equal(keep_vars, true)
  assert.equal(config.preview_urls, false)
  assert.equal(readFileSync(".dev.vars.example", "utf8").trim(), "GATE_SETUP_CODE=")
  const code = random()
  const file = join(dir, "wrangler.json")
  async function start(address?: string) {
    writeFileSync(file, JSON.stringify({ ...config, main: resolve(config.main),
      vars: { GATE_SETUP_CODE: code, GATE_ORIGIN: address } }), { mode: 0o600 })
    const child = spawn(workerd, ["serve", file, "--data-dir", dir, "-s", "http=127.0.0.1:18782"],
      { stdio: ["ignore", "pipe", "pipe"] })
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode) return
      const exited = once(child, "exit")
      child.kill()
      await exited
    }
    t.after(stop)
    await new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(Error("workerd startup timeout")), 10000)
      function ready(data: Buffer) {
        if (data.toString().includes("Listening on")) {
          clearTimeout(timer)
          ok()
        }
      }
      child.stdout.on("data", ready)
      child.stderr.on("data", ready)
      child.once("exit", () => { clearTimeout(timer); fail(Error("workerd exited")) })
    })
    return stop
  }

  const first = await start()
  assert.match(await (await fetch(origin)).text(), /GATE_ORIGIN/)
  await first()
  const restart = await start(origin)
  assert.match(await (await fetch(origin)).text(), /Set up your gate/)
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  await page.goto(origin)
  await page.getByLabel("Your name").fill("Test owner")
  await page.getByLabel("Setup code").fill(code)
  await page.getByRole("button").click()
  await page.getByText("Signed in as Test owner").waitFor()
  const identity = await page.locator("dd").allTextContents()
  const receipts = new Map<string, string>()
  for (const example of ["Short example", "Large example"]) {
    await page.goto(origin)
    await page.getByText(example).click()
    await page.getByRole("button", { name: "Sign", exact: true }).click()
    await page.getByText("Example only").waitFor()
    receipts.set(page.url(), await page.locator("pre").innerText())
  }
  assert.equal(receipts.size, 2)
  await restart()
  await start(origin)
  await page.goto(origin)
  assert.deepEqual(await page.locator("dd").allTextContents(), identity)
  for (const [url, receipt] of receipts) {
    await page.goto(url)
    assert.equal(await page.locator("pre").innerText(), receipt)
  }
})
