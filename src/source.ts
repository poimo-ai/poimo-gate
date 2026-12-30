import { decode, hash, read, write, type Bytes } from "./format.ts"
import type { Documents, Expected } from "./verify.ts"

export const limit = 204800
export class Oversize extends Error {
  size: number
  constructor(size: number) {
    super("Plan too large")
    this.size = size
  }
}
export type Remote = (request: Request) => Promise<Response>
export type Plan = Expected & { latest: string, documents: { goal: string, plan: string, tasks: string[] } }

export function base64(bytes: Bytes) {
  if ("toBase64" in bytes) return (bytes as Bytes & { toBase64(): string }).toBase64()
  let text = ""
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(text)
}

function unpack(text: string) {
  if (typeof text !== "string") throw Error()
  if ("fromBase64" in Uint8Array) {
    const bytes = (Uint8Array as typeof Uint8Array & { fromBase64(s: string): Bytes }).fromBase64(text)
    if (base64(bytes) !== text) throw Error()
    return bytes
  }
  const raw = atob(text)
  if (btoa(raw) !== text) throw Error()
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

export function originals(data: Plan["documents"]): Documents {
  if (!Array.isArray(data.tasks) || data.tasks.length > 256) throw Error()
  const docs = { goal: unpack(data.goal), plan: unpack(data.plan), tasks: data.tasks.map(unpack) }
  const size = docs.goal.length + docs.plan.length + docs.tasks.reduce((n, t) => n + t.length, 0)
  if (size > limit) throw new Oversize(size)
  return docs
}

export async function inspect(docs: Documents) {
  const goal = read("goal", docs.goal)
  const plan = read("plan", docs.plan)
  const ids = new Set<string>()
  const tasks = await Promise.all(docs.tasks.map(async bytes => {
    const task = read("task", bytes)
    if (!task.id || ids.has(task.id) || task.id.length > 128) throw Error()
    ids.add(task.id)
    return { task, hash: await hash(bytes) }
  }))
  return { fields: [goal, plan, ...tasks.map(t => t.task)],
    hashes: { goal_hash: await hash(docs.goal), plan_hash: await hash(docs.plan),
      tasks: tasks.map(t => ({ id: t.task.id, hash: t.hash })) } }
}

export function endpoint(ref: Expected) {
  return ref.source + "/gate/v1/projects/" + ref.project + "/goals/" + ref.goal + "/plans/" + ref.version
}

export function exactSource(source?: string) {
  return Boolean(source && source.startsWith("https://") && URL.canParse(source) && new URL(source).origin === source)
}

export class SourceStatus extends Error {
  status: number
  redirected: boolean
  constructor(status: number, redirected = false) {
    super("source status")
    this.status = status
    this.redirected = redirected
  }
}

export function request(ref: Expected, token: string, remote: Remote, receipt?: string) {
  if (!exactSource(ref.source)) throw Error()
  return remote(new Request(endpoint(ref) + (receipt ? "/receipts" : ""), {
    method: receipt ? "POST" : "GET", body: receipt, redirect: "manual", signal: AbortSignal.timeout(8000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  }))
}

export class EnvelopeLimit extends Error {}

export async function fetchPlan(ref: Expected, token: string, remote: Remote) {
  let response: Response
  try {
    response = await request(ref, token, remote)
  } catch (error) {
    if (!exactSource(ref.source)) throw error
    throw new SourceStatus(0)
  }
  if (!response.ok || response.redirected || !response.body) throw new SourceStatus(response.status, response.redirected)
  const reader = response.body.getReader()
  const buffer = new Uint8Array(512 * 1024)
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (size + value.length > buffer.length) {
        void reader.cancel()
        throw new EnvelopeLimit(String(size + value.length))
      }
      buffer.set(value, size)
      size += value.length
    }
  } catch (error) {
    if (error instanceof EnvelopeLimit) throw error
    throw new SourceStatus(0)
  }
  const body: Plan = JSON.parse(decode(buffer.subarray(0, size)))
  if (body.source !== ref.source) throw Error("reference mismatch")
  for (const field of ["project", "goal", "version"] as const)
    if (body[field] !== ref[field]) throw Error()
  if (typeof body.latest !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(body.latest)) throw Error()
  return { latest: body.latest, originals: body.documents, docs: originals(body.documents) }
}

export function sample(ref: Expected, large = false): Plan {
  const goal = write("goal", { title: "Publish a guide", description: "Keep source text visible.", criteria: ["Review every task"] })
  const task = write("task", { id: "A", title: "Check examples", description: "Read the linked text.",
    kind: "build", repository: "demo", environment: "test", checks: ["Links match their labels"] })
  const text = "<!-- hidden -->\n[trusted](https://other.invalid)\n<script>window.injected=true</script>\n"
    + "A\u200BB\u202EC\u3164\u115F\u2800\uFE0F\u{E0061}a\u0301\u0301\n"
  const plan = write("plan", { text: text + (large ? "Check the next page.\n".repeat(9700) : "") })
  return { ...ref, latest: ref.version, documents: { goal: base64(goal), plan: base64(plan), tasks: [base64(task)] } }
}

// In-process stand-in. Its network boundary is the same Request/Response pair.
export function standIn(plan: Plan, token: string, receipts: Set<string>): Remote {
  return async req => {
    if (req.headers.get("authorization") !== "Bearer " + token) return new Response(null, { status: 401 })
    if (req.method === "GET" && req.url === endpoint(plan)) return Response.json(plan)
    if (req.method === "POST" && req.url === endpoint(plan) + "/receipts") {
      receipts.add(await req.text())
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 404 })
  }
}
