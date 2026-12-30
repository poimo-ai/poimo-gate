import { test } from "node:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  bundleWorker, checkNew, chromium, compareAgain, extractOld, freePort, planFor,
  random, seedOld, startStandIn, startWorkerd, waitHttp, writeWorkerConfig,
} from "./upgrade.ts"

test("workerd keeps 0.2.0 data after the update", { timeout: 240000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "gate-upgrade-worker-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const oldRoot = join(root, "old")
  extractOld(oldRoot)
  const tokens = { demo: random(), spare: random() }
  const live = await startStandIn([], tokens)
  t.after(() => live.close())
  live.setPlans([
    planFor(live.origin, "demo", "7", "1"),
    planFor(live.origin, "demo", "7", "2"),
    planFor(live.origin, "demo", "8", "1"),
  ])

  const port = freePort()
  const socket = "127.0.0.1:" + port
  const origin = "http://localhost:" + port
  const setup = random()
  const data = join(root, "data")
  const oldDir = join(root, "old-run")
  const newDir = join(root, "new-run")
  mkdirSync(oldDir)
  mkdirSync(newDir)
  mkdirSync(data)
  bundleWorker(oldRoot, join(oldDir, "worker.js"))
  writeWorkerConfig(oldDir, { origin, setup, poimo: live.origin, cert: live.cert, socket, data })
  bundleWorker(process.cwd(), join(newDir, "worker.js"))
  writeWorkerConfig(newDir, { origin, setup, poimo: live.origin, cert: live.cert, socket, data })

  let stop = await startWorkerd(oldDir, data, socket)
  t.after(() => stop())
  await waitHttp(origin)
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())

  const seeded = await seedOld(browser, origin, setup, tokens, live)
  await stop()
  stop = await startWorkerd(newDir, data, socket)
  await waitHttp(origin)
  const snapshot = await checkNew(browser, origin, seeded, live)

  await stop()
  stop = await startWorkerd(newDir, data, socket)
  await waitHttp(origin)
  await compareAgain(seeded.owner, origin, snapshot)
})
