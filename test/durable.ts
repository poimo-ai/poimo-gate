import worker, { Gate } from "../src/worker.ts"
import { exercise } from "./exercise.ts"

export class TestGate extends Gate {
  override async fetch() {
    await exercise(this.db)
    return new Response("ok")
  }
}

export default {
  async test(_: unknown, env: Parameters<typeof worker.fetch>[1]) {
    const response = await worker.fetch(new Request("https://gate.test"), env)
    if (await response.text() !== "ok") throw Error("storage test failed")
  },
}
