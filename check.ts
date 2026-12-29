import { readFileSync } from "node:fs"
import { decode } from "./src/format.ts"
import { verify } from "./src/verify.ts"

const [key, receipt, source, project, goal, version, goalFile, planFile, ...tasks] = process.argv.slice(2)
if (!key || !receipt || !source || !project || !goal || !version || !goalFile || !planFile) {
  console.error("Usage: node check.ts KEY RECEIPT SOURCE PROJECT GOAL VERSION GOAL_FILE PLAN_FILE [TASK_FILE ...]")
  process.exit(2)
}

const file = (path: string) => new Uint8Array(readFileSync(path))
try {
  await verify(decode(file(key)).replace(/\r?\n$/, ""), file(receipt), {
    goal: file(goalFile), plan: file(planFile), tasks: tasks.map(file),
  }, { source, project, goal, version })
  console.log("valid")
} catch (error) {
  console.error(error instanceof Error ? error.message : "verification failed")
  process.exitCode = 1
}
