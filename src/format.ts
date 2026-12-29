const context = ["source", "project", "goal", "version", "goal_hash", "plan_hash", "tasks"] as const
const receipt = ["gate", "key_id", ...context, "person_id", "person_name", "signed_at"] as const
const fields = {
  goal: ["title", "description", "criteria"],
  plan: ["text"],
  task: ["id", "title", "description", "checks", "kind", "repository", "environment"],
  "signing-request": ["gate", ...context, "person_id", "nonce", "expires_at"],
  receipt,
  "example-receipt": receipt,
} as const

export type Bytes = Uint8Array<ArrayBuffer>
export type Kind = keyof typeof fields
type TaskHash = { id: string, hash: string }
export type Document<K extends Kind> = {
  [F in typeof fields[K][number]]: F extends "tasks" ? TaskHash[]
    : F extends "criteria" | "checks" ? string[] : string
}

const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

export function decode(bytes: Bytes) {
  try {
    return decoder.decode(bytes)
  } catch {
    throw Error("invalid UTF-8")
  }
}

export async function hash(bytes: Bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("")
}

function validate(name: string, value: string) {
  if (["hash", "key_id", "goal_hash", "plan_hash"].includes(name) &&
      !/^[0-9a-f]{64}$/.test(value)) throw Error("invalid hash")
}

function count(value: string) {
  if (!/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw Error("invalid length or count")
  }
  return Number(value)
}

function header(kind: Kind) {
  if (!Object.hasOwn(fields, kind)) throw Error("wrong type or version")
  return "poimo-gate/" + kind + "/1"
}

export function write<K extends Kind>(kind: K, doc: Document<K>): Bytes {
  const lines = [header(kind)]
  function field(name: string, value: string) {
    if (typeof value !== "string" || /[\uD800-\uDFFF]/u.test(value)) throw Error("invalid text")
    validate(name, value)
    lines.push(name + " " + encoder.encode(value).length, value)
  }

  for (const name of fields[kind]) {
    const value = (doc as Record<string, string | string[] | TaskHash[]>)[name]
    if (name === "tasks" || name === "checks" || name === "criteria") {
      if (!Array.isArray(value)) throw Error("invalid list")
      field(name, String(value.length))
      for (const item of value) {
        if (name === "tasks") {
          if (typeof item === "string") throw Error("invalid task")
          field("id", item.id)
          field("hash", item.hash)
        } else {
          if (typeof item !== "string") throw Error("invalid item")
          field(name === "checks" ? "check" : "criterion", item)
        }
      }
    } else {
      if (typeof value !== "string") throw Error("missing field")
      field(name, value)
    }
  }
  return encoder.encode(lines.join("\n") + "\n")
}

export function read<K extends Kind>(kind: K, bytes: Bytes): Document<K> {
  let offset = 0
  function line() {
    const end = bytes.indexOf(10, offset)
    if (end < 0) throw Error("missing line")
    const value = decode(bytes.subarray(offset, end))
    offset = end + 1
    return value
  }
  function field(name: string) {
    const prefix = name + " "
    const label = line()
    if (!label.startsWith(prefix)) throw Error("unexpected field")
    const size = count(label.slice(prefix.length))
    const end = offset + size
    if (bytes[end] !== 10) throw Error("wrong length")
    const value = decode(bytes.subarray(offset, end))
    offset = end + 1
    validate(name, value)
    return value
  }

  if (line() !== header(kind)) throw Error("wrong type or version")
  const doc: Record<string, unknown> = {}
  for (const name of fields[kind]) {
    const value = field(name)
    if (name === "tasks" || name === "checks" || name === "criteria") {
      const items = []
      // Read before allocating space for each item. Counts come from the sender.
      for (let remaining = count(value); remaining > 0; remaining--) {
        items.push(name === "tasks" ? { id: field("id"), hash: field("hash") }
          : field(name === "checks" ? "check" : "criterion"))
      }
      doc[name] = items
    } else {
      doc[name] = value
    }
  }
  if (offset !== bytes.length) throw Error("extra bytes")
  return doc as Document<K>
}
