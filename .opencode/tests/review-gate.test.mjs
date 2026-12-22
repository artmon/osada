// Тесты хука review-gate: `npm run test:hook`. opencode не нужен — его API подменён.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, mock, test } from "node:test"

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "@opencode/plugin"
      ? { url: "data:text/javascript,export const Plugin={define:(p)=>p}", shortCircuit: true }
      : next(specifier, context),
})
// Рабочий лог хука тестами не засоряем. Путь читается при загрузке плагина.
process.env.REVIEW_GATE_LOG = "/dev/null"
const plugin = (await import("../plugins/review-gate/index.ts")).default

const PARENT = "ses_parent"
let cwd
let gate

const tick = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}

/** Поднимает плагин с поддельным opencode; storage можно передать, чтобы изобразить перезапуск. */
async function startGate(storage = new Map()) {
  const sessions = new Map([[PARENT, { id: PARENT, agent: "build", location: { directory: cwd } }]])
  const replies = new Map()
  const prompts = []
  const queue = []
  const fail = { create: false, prompt: false }
  let wake = () => {}
  let evaluate
  const ctx = {
    location: { directory: cwd },
    storage: {
      get: async (key) => storage.get(key),
      set: async (key, value) => void storage.set(key, structuredClone(value)),
    },
    session: {
      get: async ({ sessionID }) => ({ data: sessions.get(sessionID) }),
      context: async ({ sessionID }) => ({
        data: [{ type: "assistant", content: [{ type: "text", text: replies.get(sessionID) ?? "" }] }],
      }),
      create: async ({ parentID, agent }) => {
        if (fail.create) throw new Error("create down")
        const id = `ses_reviewer_${sessions.size}_${storage.size}`
        sessions.set(id, { id, agent, parentID })
        return { data: { id } }
      },
      prompt: async ({ sessionID, text }) => {
        if (fail.prompt && sessionID !== PARENT) throw new Error("prompt down")
        prompts.push({ sessionID, text })
      },
    },
    event: {
      async *subscribe({ signal }) {
        while (!signal.aborted) {
          if (queue.length === 0) await new Promise((resolve) => (wake = resolve))
          else yield queue.shift()
        }
      },
    },
    permission: { hook: async (_name, fn) => void (evaluate = fn) },
  }
  const dispose = await plugin.setup(ctx)
  const emit = async (name, sessionID) => {
    queue.push({ type: `session.execution.${name}`, data: { sessionID } })
    wake()
    await tick()
  }
  return {
    storage,
    sessions,
    fail,
    emit,
    stop: () => {
      dispose()
      wake()
    },
    idle: () => emit("succeeded", PARENT),
    /** Завершает последнее ревью ответом text. */
    reply: async (sessionID, text) => {
      replies.set(sessionID, text)
      await emit("succeeded", sessionID)
    },
    briefs: () => prompts.filter((p) => p.sessionID !== PARENT),
    notices: () => prompts.filter((p) => p.sessionID === PARENT),
    reviewer: () => prompts.filter((p) => p.sessionID !== PARENT).at(-1)?.sessionID,
    denied: async (command) => {
      const event = { action: "shell", resources: [command], sessionID: PARENT }
      await evaluate(event)
      return event.effect === "deny"
    },
  }
}

beforeEach(async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 })
  cwd = mkdtempSync(join(tmpdir(), "review-gate-"))
  execFileSync("git", ["init", "-q"], { cwd })
  writeFileSync(join(cwd, "a.txt"), "1")
  gate = await startGate()
})
afterEach(() => {
  gate.stop()
  mock.timers.reset()
  rmSync(cwd, { recursive: true, force: true })
})

test("PASS открывает коммит, правка после PASS снова закрывает", async () => {
  assert.equal(await gate.denied("git commit -m x"), true)
  await gate.idle()
  await gate.reply(gate.reviewer(), "ок\nREVIEW: PASS")
  assert.equal(await gate.denied("git commit -m x"), false)
  writeFileSync(join(cwd, "a.txt"), "2")
  assert.equal(await gate.denied("git commit -m x"), true)
})

for (const outcome of ["failed", "interrupted"]) {
  test(`ревьюер ${outcome}: коммит закрыт, на простое ревью запускается заново тем же раундом`, async () => {
    await gate.idle()
    const first = gate.reviewer()
    await gate.emit("started", first)
    await gate.emit(outcome, first)
    assert.equal(await gate.denied("git commit -m x"), true)
    await gate.idle()
    assert.equal(gate.briefs().length, 2)
    assert.notEqual(gate.reviewer(), first)
    assert.match(gate.briefs()[1].text, /Раунд ревью: 1\./)
    await gate.reply(gate.reviewer(), "REVIEW: PASS")
    assert.equal(await gate.denied("git commit -m x"), false)
  })
}

test("живое ревью не дублируется", async () => {
  await gate.idle()
  await gate.emit("started", gate.reviewer())
  await gate.idle()
  assert.equal(gate.briefs().length, 1)
})

test("ответ без вердикта: ревью запускается заново", async () => {
  await gate.idle()
  await gate.reply(gate.reviewer(), "Не успел дочитать.")
  assert.equal(await gate.denied("git commit -m x"), true)
  await gate.idle()
  assert.equal(gate.briefs().length, 2)
})

test("перезапуск opencode посреди ревью не оставляет вечное ожидание", async () => {
  await gate.idle()
  gate.stop()
  gate = await startGate(gate.storage)
  await gate.idle()
  assert.equal(gate.briefs().length, 1)
})

test("сбой после CHANGES сохраняет раунд и прошлые замечания", async () => {
  await gate.idle()
  await gate.reply(gate.reviewer(), "BLOCKER: беда\nREVIEW: CHANGES (1)")
  writeFileSync(join(cwd, "a.txt"), "2")
  await gate.idle()
  await gate.emit("failed", gate.reviewer())
  await gate.idle()
  assert.match(gate.briefs()[2].text, /Раунд ревью: 2\./)
  assert.match(gate.briefs()[2].text, /BLOCKER: беда/)
})

test("3 сбоя подряд: одно сообщение, пауза 15 минут, затем новая попытка", async () => {
  for (let i = 0; i < 3; i++) {
    await gate.idle()
    await gate.emit("failed", gate.reviewer())
  }
  await gate.idle()
  await gate.idle()
  assert.equal(gate.briefs().length, 3)
  assert.equal(gate.notices().length, 1)
  mock.timers.tick(15 * 60 * 1000)
  await gate.idle()
  assert.equal(gate.briefs().length, 4)
})

for (const step of ["create", "prompt"]) {
  test(`сбой session.${step} не зацикливается и не блокирует навсегда`, async () => {
    gate.fail[step] = true
    for (let i = 0; i < 6; i++) await gate.idle()
    assert.equal(gate.notices().length, 4) // 3 сбоя + сообщение о паузе
    assert.equal(await gate.denied("git push"), true)
    gate.fail[step] = false
    mock.timers.tick(15 * 60 * 1000)
    await gate.idle()
    assert.equal(gate.briefs().length, 1)
  })
}

test("ручной ревьюер засчитывается после падения автоматического", async () => {
  await gate.idle()
  await gate.emit("failed", gate.reviewer())
  gate.sessions.set("ses_manual", { id: "ses_manual", agent: "reviewer", parentID: PARENT })
  await gate.emit("started", "ses_manual")
  await gate.reply("ses_manual", "REVIEW: PASS")
  assert.equal(await gate.denied("git commit -m x"), false)
})

test("пока идёт ручное ревью, своё не запускается, а вердикт ручного засчитывается", async () => {
  await gate.idle()
  await gate.emit("failed", gate.reviewer())
  gate.sessions.set("ses_manual", { id: "ses_manual", agent: "reviewer", parentID: PARENT })
  await gate.emit("started", "ses_manual")
  await gate.idle()
  assert.equal(gate.briefs().length, 1)
  await gate.reply("ses_manual", "REVIEW: PASS")
  assert.equal(await gate.denied("git commit -m x"), false)
})

test("ручной ревьюер упал: хук запускает своего", async () => {
  gate.sessions.set("ses_manual", { id: "ses_manual", agent: "reviewer", parentID: PARENT })
  await gate.emit("started", "ses_manual")
  await gate.idle()
  assert.equal(gate.briefs().length, 0)
  await gate.emit("failed", "ses_manual")
  await gate.idle()
  assert.equal(gate.briefs().length, 1)
})

test("дерево изменилось во время ручного ревью: его PASS не засчитан, хук ревьюит сам", async () => {
  gate.sessions.set("ses_manual", { id: "ses_manual", agent: "reviewer", parentID: PARENT })
  await gate.emit("started", "ses_manual")
  writeFileSync(join(cwd, "a.txt"), "2")
  await gate.idle()
  assert.equal(gate.briefs().length, 1)
  await gate.reply("ses_manual", "REVIEW: PASS")
  assert.equal(await gate.denied("git commit -m x"), true)
  await gate.reply(gate.reviewer(), "REVIEW: PASS")
  assert.equal(await gate.denied("git commit -m x"), false)
})

test("то же без простоя родителя: PASS на старое дерево не засчитан", async () => {
  gate.sessions.set("ses_manual", { id: "ses_manual", agent: "reviewer", parentID: PARENT })
  await gate.emit("started", "ses_manual")
  writeFileSync(join(cwd, "a.txt"), "2")
  await gate.reply("ses_manual", "REVIEW: PASS")
  assert.equal(await gate.denied("git commit -m x"), true)
})

test("новая задача после PASS: ручное ревью начинает с раунда 1 без старых замечаний", async () => {
  await gate.idle()
  await gate.reply(gate.reviewer(), "BLOCKER: беда\nREVIEW: CHANGES (1)")
  writeFileSync(join(cwd, "a.txt"), "2")
  await gate.idle()
  await gate.reply(gate.reviewer(), "REVIEW: PASS")
  writeFileSync(join(cwd, "a.txt"), "3")
  gate.sessions.set("ses_manual", { id: "ses_manual", agent: "reviewer", parentID: PARENT })
  await gate.emit("started", "ses_manual")
  await gate.idle()
  await gate.emit("failed", "ses_manual")
  await gate.idle()
  assert.match(gate.briefs().at(-1).text, /Раунд ревью: 1\./)
  assert.doesNotMatch(gate.briefs().at(-1).text, /беда/)
})

test("чужой ревьюер не мешает запустить своего", async () => {
  gate.sessions.set("ses_other", { id: "ses_other", agent: "reviewer", parentID: "ses_other_parent" })
  await gate.emit("started", "ses_other")
  await gate.idle()
  assert.equal(gate.briefs().length, 1)
})

test("упавший ревьюер продолжен вручную: дубля нет, вердикт на изменённое дерево не засчитан", async () => {
  await gate.idle()
  const first = gate.reviewer()
  await gate.emit("failed", first)
  await gate.emit("started", first)
  await gate.idle()
  assert.equal(gate.briefs().length, 1)
  writeFileSync(join(cwd, "a.txt"), "2")
  await gate.reply(first, "REVIEW: PASS")
  assert.equal(await gate.denied("git commit -m x"), true)
})
