import { execFileSync } from "node:child_process"
import { createServer } from "node:https"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sample, type Plan } from "../src/source.ts"

export type StandIn = {
  origin: string
  cert: string
  key: string
  dir: string
  receipts: string[]
  allowDelivery: boolean
  setPlans: (plans: Plan[]) => void
  close: () => Promise<void>
}

export function makeCert(dir: string) {
  const conf = join(dir, "openssl.cnf")
  writeFileSync(conf, `
[req]
distinguished_name = dn
x509_extensions = v3
prompt = no
[dn]
CN = localhost
[v3]
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = DNS:localhost,DNS:host.docker.internal,IP:127.0.0.1
`)
  const key = join(dir, "key.pem")
  const cert = join(dir, "cert.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", cert,
    "-days", "1", "-nodes", "-config", conf], { stdio: "ignore" })
  return { key, cert }
}

export async function startStandIn(plans: Plan[], tokens: Record<string, string>): Promise<StandIn> {
  const dir = mkdtempSync(join(tmpdir(), "gate-poimo-"))
  const { key, cert } = makeCert(dir)
  const byUrl = new Map<string, Plan>()
  const load = (next: Plan[]) => {
    byUrl.clear()
    for (const plan of next) {
      const path = "/gate/v1/projects/" + plan.project + "/goals/" + plan.goal + "/plans/" + plan.version
      byUrl.set(path, plan)
    }
  }
  load(plans)
  const state: StandIn = {
    origin: "", cert, key, dir, receipts: [], allowDelivery: true,
    setPlans: load,
    close: async () => {},
  }
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const url = new URL(req.url ?? "/", "https://localhost")
    const auth = req.headers.authorization ?? ""
    const plan = byUrl.get(url.pathname.replace(/\/receipts$/, ""))
    const token = plan ? tokens[plan.project] : undefined
    if (!plan || auth !== "Bearer " + token) {
      res.writeHead(401).end()
      return
    }
    if (req.method === "GET" && url.pathname === "/gate/v1/projects/" + plan.project + "/goals/" + plan.goal + "/plans/" + plan.version) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(plan))
      return
    }
    if (req.method === "POST" && url.pathname.endsWith("/receipts")) {
      const chunks: Buffer[] = []
      req.on("data", chunk => chunks.push(chunk as Buffer))
      req.on("end", () => {
        if (!state.allowDelivery) {
          res.writeHead(503).end()
          return
        }
        state.receipts.push(Buffer.concat(chunks).toString("utf8"))
        res.writeHead(204).end()
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, "0.0.0.0", resolve))
  const addr = server.address()
  if (!addr || typeof addr === "string") throw Error("stand-in address")
  state.origin = "https://localhost:" + addr.port
  state.close = () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return state
}

export function planFor(source: string, project: string, goal: string, version: string) {
  return sample({ source, project, goal, version })
}
