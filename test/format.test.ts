import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { read, write, type Kind } from "../src/format.ts"
import { verify } from "../src/verify.ts"

const path = (name: string) => "vectors/" + name
const bytes = (name: string) => new Uint8Array(readFileSync(path(name)))
const manifest = JSON.parse(readFileSync(path("cases.json"), "utf8"))

for (const entry of manifest.cases) {
  test(entry.name, () => {
    const v = { ...manifest.defaults, ...entry }
    const args = [path(v.key), path(v.receipt), v.source, v.project, v.goal, v.version,
      path(v.goalFile), path(v.planFile), ...v.tasks.map(path)]
    const run = spawnSync(process.execPath, ["check.ts", ...args], { encoding: "utf8" })
    assert.equal(run.stdout + run.stderr, v.result + "\n")
    assert.equal(run.status, v.result === "valid" ? 0 : 1)
  })
}

function roundTrip<K extends Kind>(kind: K, data: Uint8Array<ArrayBuffer>) {
  assert.deepEqual(write(kind, read(kind, data)), data)
}

test("independent encodings round trip byte for byte", () => {
  roundTrip("goal", bytes("goal"))
  roundTrip("task", bytes("A"))
  roundTrip("plan", bytes("plan"))
  roundTrip("signing-request", bytes("request"))
  for (const kind of ["receipt", "example-receipt"] as const) {
    const file = kind === "receipt" ? "valid.json" : "example.json"
    const { receipt } = JSON.parse(readFileSync(path(file), "utf8"))
    roundTrip(kind, new Uint8Array(Buffer.from(receipt, "base64")))
  }
  assert.equal(read("plan", bytes("plan")).text, "\uFEFFRun A\r\nthen B")
  assert.equal(read("goal", bytes("goal")).description, "")
  assert.equal(read("task", bytes("A")).description, "🦉")
})

test("no replacement characters or unbounded list allocation", () => {
  assert.throws(() => write("plan", { text: "\ud800" }), /invalid text/)
  const data = readFileSync(path("goal"), "utf8").replace("criteria 1\n1", "criteria 10\n9999999999")
  assert.throws(() => read("goal", new TextEncoder().encode(data)), /missing line/)
})

test("transport accepts either order and rejects duplicate members and bad padding", async () => {
  const { receipt, signature } = JSON.parse(readFileSync(path("valid.json"), "utf8"))
  const check = (json: string) => verify(readFileSync(path("TEST.pub"), "utf8").trim(),
    new TextEncoder().encode(json), { goal: bytes("goal"), plan: bytes("plan"),
      tasks: [bytes("A"), bytes("B")] }, manifest.defaults)
  await check(JSON.stringify({ signature, receipt }))
  await assert.rejects(check('{"receipt":"","receipt":""}'), /invalid envelope/)
  await assert.rejects(check(JSON.stringify({ signature: "AA", receipt })), /invalid base64/)
})
