import { decode, hash, read, type Bytes } from "./format.ts"

export type Expected = { source: string, project: string, goal: string, version: string }
export type Documents = { goal: Bytes, plan: Bytes, tasks: Bytes[] }

function base64(text: string) {
  let raw
  try {
    raw = atob(text)
  } catch {
    throw Error("invalid base64")
  }
  if (btoa(raw) !== text) throw Error("invalid base64")
  return Uint8Array.from(raw, c => c.charCodeAt(0))
}

// Restrict the transport to two literal base64 members. JSON.parse alone
// silently discards duplicate keys.
function envelope(bytes: Bytes) {
  const member = /"(receipt|signature)"[ \t\r\n]*:[ \t\r\n]*"([A-Za-z0-9+/=]*)"/.source
  const ws = "[ \\t\\r\\n]*"
  const pattern = new RegExp("^" + ["" , "{", member, ",", member, "}", ""].join(ws) + "$")
  const match = pattern.exec(decode(bytes))
  if (!match || match[1] === match[3]) throw Error("invalid envelope")
  const first = base64(match[2]!)
  const second = base64(match[4]!)
  return match[1] === "receipt" ? { receipt: first, signature: second }
    : { receipt: second, signature: first }
}

export async function verify(publicKey: string, transport: Bytes, docs: Documents, expected: Expected) {
  const raw = base64(publicKey)
  if (raw.length !== 32) throw Error("invalid key")
  const { receipt, signature } = envelope(transport)
  const key = await crypto.subtle.importKey("raw", raw, "Ed25519", false, ["verify"])
  if (signature.length !== 64 || !await crypto.subtle.verify("Ed25519", key, signature, receipt)) {
    throw Error("invalid signature")
  }

  const signed = read("receipt", receipt)
  if (signed.key_id !== await hash(raw)) throw Error("key id mismatch")
  for (const name of ["source", "project", "goal", "version"] as const) {
    if (!expected[name] || signed[name] !== expected[name]) throw Error(name + " mismatch")
  }
  for (const name of ["goal", "plan"] as const) {
    read(name, docs[name])
    if (await hash(docs[name]) !== signed[name === "goal" ? "goal_hash" : "plan_hash"]) {
      throw Error(name + " hash mismatch")
    }
  }

  const tasks = new Map<string, string>()
  for (const { id, hash } of signed.tasks) {
    if (!id || tasks.has(id)) throw Error("invalid task id")
    tasks.set(id, hash)
  }
  for (const bytes of docs.tasks) {
    const { id } = read("task", bytes)
    if (!tasks.has(id)) throw Error("unexpected task")
    if (tasks.get(id) !== await hash(bytes)) throw Error("task hash mismatch")
    tasks.delete(id)
  }
  if (tasks.size) throw Error("missing task")
  return signed
}
