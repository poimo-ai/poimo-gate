import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import assert from "node:assert/strict"
import { chromium, type Browser, type Page } from "playwright-core"
import { random } from "../src/store.ts"
import { planFor, startStandIn, type StandIn } from "./standin.ts"

export const OLD_COMMIT = "605616c3eb51652135dbb84079bf5d08654651e4"
export const OLD_DIGEST = "sha256:fc336f380ce89ec77e4ea7cc966d89f56f7a05496878668e6ecb3fa266df4d07"
export const OLD_IMAGE = "ghcr.io/poimo-ai/poimo-gate@" + OLD_DIGEST

export type Snapshot = {
  pub: string
  kid: string
  people: string[]
  passkeys: string[]
  projects: string[]
  signers: Record<string, string[]>
  receipts: Record<string, string>
  example: string
  delivered: string
  pending: string
  plan: string
  read: string
}

export async function device(browser: Browser, origin: string) {
  const page = await browser.newPage({ locale: "en-US", viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(20000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  await page.goto(origin)
  return page
}

async function signPlan(page: Page, origin: string, path: string) {
  await page.goto(origin + path)
  await page.waitForSelector("#sign button:enabled")
  await page.getByRole("button", { name: "Sign", exact: true }).click()
  await page.getByRole("heading", { name: "Receipt" }).waitFor()
  return { url: page.url(), envelope: await page.locator("pre").innerText() }
}

export async function seedOld(browser: Browser, origin: string, setup: string, tokens: { demo: string, spare: string }, standin: StandIn) {
  const owner = await device(browser, origin)
  await owner.getByLabel("Your name").fill("Owner")
  await owner.getByLabel("Setup code").fill(setup)
  await owner.getByRole("button", { name: "Create a passkey" }).click()
  await owner.getByText("Signed in as Owner").waitFor()

  await owner.getByRole("button", { name: "Add a passkey" }).click()
  await owner.locator("output").waitFor()
  const backupLink = await owner.locator("output").innerText()
  const backup = await device(browser, origin)
  await backup.goto(backupLink)
  await backup.getByRole("button", { name: "Create a passkey" }).click()
  await backup.getByText("Signed in as Owner").waitFor()

  await owner.goto(origin)
  await owner.getByLabel("Invitee name").fill("Member")
  await owner.getByRole("button", { name: "Create invitation" }).click()
  await owner.locator("output").waitFor()
  const invite = await owner.locator("output").innerText()
  const member = await device(browser, origin)
  await member.goto(invite)
  await member.getByRole("button", { name: "Create a passkey" }).click()
  await member.getByText("Signed in as Member").waitFor()

  await owner.goto(origin)
  await owner.getByLabel("Project reference").fill("demo")
  await owner.getByLabel("poimo token").fill(tokens.demo)
  await owner.getByRole("button", { name: "Add project" }).click()
  await owner.getByRole("heading", { name: "demo", exact: true }).waitFor()
  await owner.getByLabel("Project reference").fill("spare")
  await owner.getByLabel("poimo token").fill(tokens.spare)
  await owner.getByRole("button", { name: "Add project" }).click()
  await owner.getByRole("heading", { name: "spare", exact: true }).waitFor()

  const approve = async (project: string, who: string) => {
    await owner.goto(origin)
    const row = owner.locator("h3", { hasText: new RegExp("^" + project + "$") })
      .locator("xpath=following-sibling::p[contains(., '" + who + "')]").first()
    await row.waitFor()
    await row.locator("xpath=following-sibling::form[1]").getByRole("button", { name: "Make approver" }).click()
    await owner.locator("h3", { hasText: new RegExp("^" + project + "$") })
      .locator("xpath=following-sibling::p[contains(., '" + who + "')]").first()
      .locator("xpath=following-sibling::form[1]").getByRole("button", { name: "Revoke approval rights" }).waitFor()
  }
  await approve("demo", "Owner")
  await approve("demo", "Member")

  standin.allowDelivery = true
  const example = await signPlan(owner, origin, "/plans/example/short/1")
  const delivered = await signPlan(owner, origin, "/plans/demo/7/1")
  await owner.getByText("Delivered").waitFor()
  standin.allowDelivery = false
  const pending = await signPlan(owner, origin, "/plans/demo/8/1")
  await owner.getByText("Delivery pending").waitFor()
  const read = await owner.locator("a", { hasText: "Read plan" }).getAttribute("href")
  assert(read)

  await owner.goto(origin)
  const identity = await owner.locator("dd").allTextContents()
  const passkeys = await owner.locator("code").allTextContents()
  const people = await owner.locator("h2", { hasText: "People" }).locator("xpath=following-sibling::p").allTextContents()
  return {
    owner, backup, member,
    snapshot: {
      pub: identity[0]!, kid: identity[1]!,
      people, passkeys,
      projects: ["demo", "spare"],
      signers: { demo: ["Owner", "Member"], spare: [] },
      receipts: {
        [example.url]: example.envelope,
        [delivered.url]: delivered.envelope,
        [pending.url]: pending.envelope,
      },
      example: example.url, delivered: delivered.url, pending: pending.url,
      plan: "/plans/demo/7/1", read: origin + read,
    } satisfies Snapshot,
  }
}

async function login(page: Page, origin: string, name: string) {
  await page.goto(origin + "/account")
  if (await page.getByRole("button", { name: "Sign out" }).count()) {
    await page.getByRole("button", { name: "Sign out" }).click()
  }
  await page.goto(origin)
  await page.getByRole("button", { name: "Sign in with a passkey" }).click()
  await page.getByText("Signed in as " + name).waitFor()
}

export async function checkNew(browser: Browser, origin: string, seeded: Awaited<ReturnType<typeof seedOld>>, standin: StandIn) {
  const { owner, backup, member, snapshot } = seeded
  await login(owner, origin, "Owner")
  await login(backup, origin, "Owner")
  await login(member, origin, "Member")

  await owner.goto(origin)
  assert.deepEqual(await owner.locator("code").allTextContents(), [snapshot.pub, snapshot.kid])

  await owner.goto(origin + "/people")
  const people = await owner.locator(".row p").allTextContents()
  for (const person of snapshot.people) {
    const name = person.split(" · ")[0]!
    assert(people.some(row => row.startsWith(name)))
  }

  await owner.goto(origin + "/account")
  for (const id of snapshot.passkeys) {
    assert.match(await owner.content(), new RegExp(id.slice(0, 10)))
  }
  await backup.goto(origin + "/account")
  assert.equal(await backup.locator(".passkey").count(), 2)

  await owner.goto(origin + "/projects")
  await owner.getByRole("link", { name: "demo" }).waitFor()
  await owner.getByRole("link", { name: "spare" }).waitFor()

  await owner.goto(origin + "/projects/demo")
  assert.equal(await owner.getByRole("checkbox", { name: /Owner/ }).isChecked(), true)
  assert.equal(await owner.getByRole("checkbox", { name: /Member/ }).isChecked(), true)
  await owner.goto(origin + "/projects/spare")
  assert.equal(await owner.getByRole("checkbox", { name: /Owner/ }).isChecked(), false)
  await owner.getByText("Nobody can sign this project's plans.").waitFor()
  await owner.getByRole("checkbox", { name: /Owner/ }).check()
  const saved = owner.waitForEvent("load")
  await owner.getByRole("button", { name: "Save signers" }).click()
  await saved
  await owner.getByRole("checkbox", { name: /Owner/ }).waitFor()
  assert.equal(await owner.getByRole("checkbox", { name: /Owner/ }).isChecked(), true)
  await owner.getByText("Nobody can sign this project's plans.").waitFor({ state: "hidden" })

  await owner.goto(snapshot.plan.startsWith("http") ? snapshot.plan : origin + snapshot.plan)
  await owner.waitForSelector("#sign button:enabled")
  await owner.goto(snapshot.read)
  await owner.getByRole("heading", { name: "Review plan" }).waitFor()
  for (const [url, envelope] of Object.entries(snapshot.receipts)) {
    await owner.goto(url)
    assert.equal(await owner.locator("pre").innerText(), envelope)
  }

  standin.allowDelivery = true
  const deadline = Date.now() + 90000
  while (Date.now() < deadline) {
    await owner.goto(snapshot.pending)
    if (await owner.getByText("Delivered").count()) break
    await new Promise(resolve => setTimeout(resolve, 2000))
  }
  await owner.goto(snapshot.pending)
  await owner.getByText("Delivered").waitFor()
  snapshot.receipts[snapshot.pending] = await owner.locator("pre").innerText()

  const fresh = await signPlan(owner, origin, "/plans/demo/7/2")
  await owner.getByText("Delivered").waitFor()
  snapshot.receipts[fresh.url] = fresh.envelope
  return snapshot
}

export async function compareAgain(owner: Page, origin: string, snapshot: Snapshot) {
  await owner.goto(origin)
  assert.deepEqual(await owner.locator("code").allTextContents(), [snapshot.pub, snapshot.kid])
  for (const [url, envelope] of Object.entries(snapshot.receipts)) {
    await owner.goto(url)
    assert.equal(await owner.locator("pre").innerText(), envelope)
  }
}

export function ensureOldCommit() {
  try {
    execFileSync("git", ["cat-file", "-e", OLD_COMMIT + "^{commit}"], { stdio: "ignore" })
  } catch {
    execFileSync("git", ["fetch", "--depth=1", "origin", OLD_COMMIT], { stdio: "inherit" })
  }
}

export function extractOld(dir: string) {
  ensureOldCommit()
  mkdirSync(dir, { recursive: true })
  execFileSync("tar", ["-x", "-C", dir], { input: execFileSync("git", ["archive", OLD_COMMIT]) })
}

export function bundleWorker(root: string, outfile: string) {
  execFileSync(resolve("node_modules/.bin/esbuild"), [
    join(root, "src/worker.ts"), "--bundle", "--format=esm", "--outfile=" + outfile, "--platform=neutral",
  ], { cwd: root })
}

export function writeWorkerConfig(dir: string, options: {
  origin: string, setup: string, poimo: string, cert: string, socket: string, data: string
}) {
  writeFileSync(join(dir, "cert.pem"), readFileSync(options.cert))
  writeFileSync(join(dir, "worker.capnp"), `
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    ( name = "main",
      worker = (
        modules = [ (name = "worker.js", esModule = embed "worker.js") ],
        compatibilityDate = "2026-12-01",
        durableObjectNamespaces = [
          (className = "Gate", uniqueKey = "poimo-gate-Gate", enableSql = true),
        ],
        durableObjectStorage = (localDisk = "disk"),
        bindings = [
          (name = "GATE", durableObjectNamespace = "Gate"),
          (name = "GATE_ORIGIN", text = ${JSON.stringify(options.origin)}),
          (name = "GATE_SETUP_CODE", text = ${JSON.stringify(options.setup)}),
          (name = "POIMO_URL", text = ${JSON.stringify(options.poimo)}),
        ],
      )
    ),
    ( name = "disk", disk = ( path = ${JSON.stringify(options.data)}, writable = true ) ),
    ( name = "internet",
      network = (
        allow = ["public", "local"],
        tlsOptions = (
          trustBrowserCas = true,
          trustedCertificates = [ embed "cert.pem" ],
        ),
      )
    ),
  ],
  sockets = [ ( name = "http", address = ${JSON.stringify(options.socket)}, http = (), service = "main" ) ],
);
`)
}

export async function startWorkerd(dir: string, data: string, socket: string) {
  const workerd = createRequire(import.meta.url)("workerd").default as string
  const child = spawn(workerd, ["serve", "worker.capnp", "-s", "http=" + socket],
    { cwd: dir, stdio: ["ignore", "pipe", "pipe"] })
  await new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => fail(Error("workerd startup timeout")), 15000)
    const ready = (chunk: Buffer) => {
      if (chunk.toString().includes("Listening on")) {
        clearTimeout(timer)
        ok()
      }
    }
    child.stdout.on("data", ready)
    child.stderr.on("data", ready)
    child.once("exit", () => { clearTimeout(timer); fail(Error("workerd exited")) })
  })
  return async () => {
    if (child.exitCode !== null || child.signalCode) return
    const exited = once(child, "exit")
    child.kill()
    await exited
  }
}

export async function waitHttp(origin: string) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(origin, { signal: AbortSignal.timeout(1000) })
      if (response.ok || response.status === 503) return
    } catch { /* still starting */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw Error("gate did not start: " + origin)
}

export function freePort() {
  return 18000 + Math.floor(Math.random() * 1000)
}

export { chromium, random, planFor, startStandIn, mkdtempSync, tmpdir, join }
export type { ChildProcess }
