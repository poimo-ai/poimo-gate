import { test } from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { open } from "../src/node.ts"
import { exercise } from "./exercise.ts"

test("gate on a SQLite file", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"))
  const file = open(join(dir, "test.sqlite"))
  t.after(() => { file.close(); rmSync(dir, { recursive: true }) })
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  await exercise(file.db, () => t.mock.timers.tick(3600000))
})

test("ten rejected receipts cannot starve a later retry", async t => {
  const { retry } = await import("../src/plans.ts")
  const file = open(":memory:")
  t.after(file.close)
  const { db } = file
  const source = "https://demo.invalid"
  db.query("INSERT INTO projects VALUES ('demo','test')")
  for (let i = 0; i < 11; i++) {
    const ref = JSON.stringify({ source, project: "demo", goal: String(i), version: "1" })
    db.query("INSERT INTO receipts VALUES (?, 'snapshot', ?, '{}', '{}', 0)", String(i), ref)
  }
  const env = { POIMO_URL: source, remote: async (request: Request) =>
    new Response(null, { status: request.url.includes("/goals/10/") ? 204 : 403 }) }
  await retry(db, env)
  await retry(db, env)
  const delivered = db.query("SELECT id FROM receipts WHERE delivered=1")
  if (delivered.length !== 1 || delivered[0]!.id !== "10") throw Error("later retry starved")
})
