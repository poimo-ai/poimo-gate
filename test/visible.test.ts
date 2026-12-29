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
  assert.equal(visible("   \n\n    \n\n\n"), "   \n\n⟦SP × 4⟧⟦LF × 3⟧")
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
