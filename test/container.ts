// Run only on an isolated Docker CI runner with the locally built release tag.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { random } from "../src/store.ts"

const readme = readFileSync("README.md", "utf8")
const version = JSON.parse(readFileSync("package.json", "utf8")).version
const image = "ghcr.io/poimo-ai/poimo-gate:" + version
const origin = "http://localhost"
const name = "poimo-gate"
const volume = name + "-data"
const restored = name + "-restored"
const code = random()

function command(prefix: string) {
  const line = readme.split("\n").find(line => line.startsWith(prefix))
  assert(line?.includes(image))
  return line!.split(/ [<>] /)[0]!.split(" ").slice(1)
}

function docker(...args: string[]) {
  return execFileSync("docker", args, { env: { ...process.env, GATE_SETUP_CODE: code }, maxBuffer: 16 * 1024 * 1024 })
}

function stop() {
  docker("stop", name)
  assert.equal(docker("inspect", "--format", "{{.State.ExitCode}}", name).toString().trim(), "0")
}

async function start(storage: string) {
  docker(...command("docker run --detach ").map(arg => arg.replace(volume, storage)))
  await fetch(origin, { signal: AbortSignal.timeout(3000) }).catch(() => {})
  execFileSync("curl", ["--retry", "5", "--retry-all-errors", "-fsS", origin])
  assert.equal(docker("exec", name, "id", "-u").toString().trim(), "1000")
  assert.equal(docker("exec", name, "stat", "-c", "%a", "/data/gate.sqlite").toString().trim(), "600")
}

const browser = await chromium.launch({ channel: "chrome" })
try {
  await start(volume)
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
  await page.getByText("Short example").click()
  await page.getByRole("button", { name: "Sign", exact: true }).click()
  await page.getByText("Example only").waitFor()
  const receipt = page.url()
  const envelope = await page.locator("pre").innerText()

  async function verifyState() {
    await page.goto(origin)
    await page.getByText("Signed in as Test owner").waitFor()
    assert.deepEqual(await page.locator("dd").allTextContents(), identity)
    await page.goto(receipt)
    assert.equal(await page.locator("pre").innerText(), envelope)
  }

  stop()
  docker("rm", name)
  await start(volume)
  await verifyState()

  stop()
  const archive = docker(...command("docker run --rm --volume "))
  docker("start", name)
  docker("stop", name)
  docker("rm", name)
  docker("volume", "create", restored)
  execFileSync("docker", command("docker run --rm -i "), { input: archive })
  await start(restored)
  await verifyState()
} finally {
  await browser.close()
}
