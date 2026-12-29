import { test } from "node:test"
import assert from "node:assert/strict"
import { visible, parts } from "../src/visible.ts"
import { fetchPlan, sample } from "../src/source.ts"

test("every Unicode code point has an explicit rendering", () => {
  for (let i = 0; i <= 0x10ffff; i++) {
    const ch = String.fromCodePoint(i)
    const plain = i === 10 || (i >= 32 && i < 127) || (i >= 161 && i <= 255 && i !== 173)
    assert.equal(visible(ch), plain ? ch : "⟦U+" + i.toString(16).toUpperCase().padStart(4, "0") + "⟧")
  }
  assert.equal(visible("   \n\n    \n\n\n"), "   ⟦LF × 1, (LF + SP × 4) × 1, LF × 3⟧")
  const text = "x".repeat(16383) + "🪴" + " ".repeat(18000) + "\n".repeat(24000)
  assert.equal(parts([{ text }]).flat().map(([, part]) => visible(part)).join(""), visible(text))
})

test("reject redirects, mismatched references and malformed documents", async () => {
  const ref = { project: "demo", source: "https://demo.invalid", goal: "42", version: "v" }
  const plan = sample(ref)
  for (const key of Object.keys(ref))
    await assert.rejects(fetchPlan(ref, "test", async () => Response.json({ ...plan, [key]: "other" })))
  await assert.rejects(fetchPlan(ref, "test", async () => Response.redirect(ref.source)))
  plan.documents.goal += "!"
  await assert.rejects(fetchPlan(ref, "test", async () => Response.json(plan)))
})

test("mixed blank lines keep exact counts across section boundaries", () => {
  for (const n of [1, 2, 3]) {
    const prefix = "x".repeat(16382)
    const text = prefix + ("\n" + " ".repeat(n)).repeat(20000) + "instruction"
    const shown = parts([{ text }]).flat().map(([, value]) => visible(value)).join("")
    assert.equal(shown, prefix + "⟦(LF + SP × " + n + ") × 20000⟧instruction")
  }
  assert.equal(visible("\n \n  \n   "), "⟦(LF + SP × 1) × 1, (LF + SP × 2) × 1, (LF + SP × 3) × 1⟧")
})
