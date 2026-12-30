// Update a real 0.2.0 container to the image built from this tree, on the same volume.
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"
import {
  checkNew, chromium, compareAgain, extractOld, freePort, OLD_IMAGE, planFor,
  random, seedOld, startStandIn, waitHttp,
} from "./upgrade.ts"

const version = JSON.parse(readFileSync("package.json", "utf8")).version
const current = "ghcr.io/poimo-ai/poimo-gate:" + version
const name = "poimo-gate-upgrade"
const volume = name + "-data"
const setup = random()
const tokens = { demo: random(), spare: random() }

function docker(...args: string[]) {
  return execFileSync("docker", args, { maxBuffer: 16 * 1024 * 1024 })
}

function oldImage() {
  try {
    docker("pull", OLD_IMAGE)
    return OLD_IMAGE
  } catch {
    const dir = mkdtempSync(join(tmpdir(), "gate-old-image-"))
    extractOld(dir)
    const tag = "poimo-gate-old:0.2.0"
    execFileSync("docker", ["build", "-t", tag, dir], { stdio: "inherit" })
    rmSync(dir, { recursive: true, force: true })
    return tag
  }
}

async function start(image: string, origin: string, poimo: string, cert: string) {
  try { docker("rm", "-f", name) } catch { /* first start */ }
  const port = new URL(origin).port
  const args = [
    "run", "--detach", "--name", name, "--publish", "127.0.0.1:" + port + ":8787",
    "--volume", volume + ":/data", "--volume", cert + ":/certs/cert.pem:ro",
    "--env", "GATE_ORIGIN=" + origin, "--env", "GATE_SETUP_CODE=" + setup,
    "--env", "POIMO_URL=" + poimo, "--env", "NODE_EXTRA_CA_CERTS=/certs/cert.pem",
    image,
  ]
  if (process.platform === "linux") args.splice(2, 0, "--add-host=host.docker.internal:host-gateway")
  docker(...args)
  await waitHttp(origin)
}

function stop() {
  docker("stop", name)
  assert.equal(docker("inspect", "--format", "{{.State.ExitCode}}", name).toString().trim(), "0")
  docker("rm", name)
}

const live = await startStandIn([], tokens)
const sourceForDocker = live.origin.replace("https://localhost", "https://host.docker.internal")
live.setPlans([
  planFor(sourceForDocker, "demo", "7", "1"),
  planFor(sourceForDocker, "demo", "7", "2"),
  planFor(sourceForDocker, "demo", "8", "1"),
])

const port = freePort()
const origin = "http://localhost:" + port
const browser = await chromium.launch({ channel: "chrome" })
try {
  docker("volume", "create", volume)
  const old = oldImage()
  await start(old, origin, sourceForDocker, live.cert)
  const seeded = await seedOld(browser, origin, setup, tokens, live)
  stop()
  await start(current, origin, sourceForDocker, live.cert)
  const snapshot = await checkNew(browser, origin, seeded, live)
  stop()
  await start(current, origin, sourceForDocker, live.cert)
  await compareAgain(seeded.owner, origin, snapshot)
  stop()
} finally {
  await browser.close()
  await live.close()
  try { docker("rm", "-f", name) } catch { /* already stopped */ }
  try { docker("volume", "rm", "-f", volume) } catch { /* leftover volume */ }
}
