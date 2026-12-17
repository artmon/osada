import { Plugin } from "@opencode/plugin"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * Хук review-gate: обязательное код-ревью сабагентом `reviewer` перед git commit/push.
 *
 * 1. Когда основная сессия простаивает (session.idle) и в рабочем дереве есть изменения,
 *    для которых нет свежего REVIEW: PASS, плагин сам создаёт дочернюю сессию агента
 *    `reviewer` и запускает ревью (раунд N). Ответ ревьюера уходит родителю как
 *    `<background-result kind="subagent">` и будит его.
 * 2. Когда ревьюер-сессия завершается, плагин читает её последний ответ, находит
 *    вердикт (`REVIEW: PASS` / `REVIEW: CHANGES (n)`) и сохраняет его для родительской
 *    сессии вместе с отпечатком текущего рабочего дерева.
 * 3. Хук permission.evaluate запрещает `git commit`/`git push` без PASS на текущем
 *    содержимом дерева (или сразу после закоммиченного PASS).
 *
 * До 5 раундов; дальше хук оставляет решение владельцу.
 */

const STATE_PREFIX = "review-gate:v1:session:"
const REVIEWER_AGENT = "reviewer"
const MAX_ROUNDS = 5
const DEBUG_LOG = "/tmp/review-gate.log"
const AUXILIARY_AGENTS = new Set(["plan", "explore", "general", "compaction", "title", "summary"])

type Verdict = "PASS" | "CHANGES" | "INVALID" | "PENDING"

interface State {
  fingerprint?: string
  verdict?: Verdict
  round?: number
  reviewerSessionID?: string
  lastFindings?: string
  escalated?: boolean
  updatedAt?: number
}

interface ChangeEntry {
  status: string
  path: string
}

interface Snapshot {
  hash: string
  changes: ChangeEntry[]
}

function dbg(message: string): void {
  try {
    appendFileSync(DEBUG_LOG, `${new Date().toISOString()} ${message}\n`)
  } catch {
    // отладочный лог не должен ломать хук
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 32 * 1024 * 1024,
  })
}

function readChanges(cwd: string): ChangeEntry[] {
  const raw = git(cwd, ["status", "--porcelain=v1", "-z", "-uall"])
  const chunks = raw.split("\0").filter((c) => c.length > 0)
  const entries: ChangeEntry[] = []
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]
    if (chunk.length < 4) continue
    const xy = chunk.slice(0, 2)
    const path = chunk.slice(3)
    if (xy[0] === "R" || xy[0] === "C") {
      // у переименования/копии следующим чанком идёт исходный путь
      if (i + 1 < chunks.length) i++
    }
    entries.push({ status: xy.trim() || "?", path })
  }
  return entries
}

/**
 * Отпечаток незакоммиченных изменений: пути + содержимое файлов на диске.
 * Статус git (staged/unstaged) намеренно не входит — `git add` не должен менять
 * отпечаток, иначе коммит после PASS был бы заблокирован.
 */
function computeSnapshot(cwd: string): Snapshot {
  let changes: ChangeEntry[]
  try {
    changes = readChanges(cwd)
  } catch (error) {
    dbg(`git status failed in ${cwd}: ${String(error)}`)
    return { hash: "", changes: [] }
  }
  if (changes.length === 0) return { hash: "", changes }
  const sorted = [...changes].sort((a, b) => a.path.localeCompare(b.path))
  const hash = createHash("sha1")
  for (const entry of sorted) {
    hash.update(entry.path)
    hash.update("\0")
    const abs = join(cwd, entry.path)
    if (existsSync(abs)) {
      try {
        hash.update(readFileSync(abs))
      } catch {
        hash.update("<unreadable>")
      }
    } else {
      hash.update("<deleted>")
    }
    hash.update("\0")
  }
  return { hash: hash.digest("hex"), changes }
}

function stripVerdictDecor(line: string): string {
  return line
    .trim()
    .replace(/^[>*_`~\s]+/, "")
    .replace(/[*_`~\s]+$/, "")
    .trim()
}

function parseVerdict(text: string): { verdict: "PASS" | "CHANGES"; findings: string } | null {
  const lines = text.trim().split(/\r?\n/)
  let last = ""
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() !== "") {
      last = stripVerdictDecor(lines[i])
      break
    }
  }
  if (!last) return null
  const match = /^REVIEW:\s*(PASS|CHANGES)(?:\s*\(\s*(\d+)\s*\))?\s*$/.exec(last)
  if (!match) return null
  return { verdict: match[1] as "PASS" | "CHANGES", findings: text.trim() }
}

function lastAssistantText(messages: unknown): string {
  if (!Array.isArray(messages)) return ""
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || typeof message !== "object") continue
    const m = message as { type?: string; content?: unknown }
    if (m.type !== "assistant" || !Array.isArray(m.content)) continue
    const texts: string[] = []
    for (const part of m.content) {
      if (part && typeof part === "object") {
        const p = part as { type?: string; text?: unknown }
        if (p.type === "text" && typeof p.text === "string" && p.text.trim() !== "") {
          texts.push(p.text)
        }
      }
    }
    if (texts.length > 0) return texts.join("\n")
  }
  return ""
}

function unwrapData<T>(value: unknown): T {
  if (value && typeof value === "object" && "data" in (value as Record<string, unknown>)) {
    const inner = (value as Record<string, unknown>).data
    if (inner !== undefined) return inner as T
  }
  return value as T
}

function buildBrief(input: {
  cwd: string
  files: ChangeEntry[]
  round: number
  previousFindings?: string
  hasCommits: boolean
}): string {
  const list = input.files.map((f) => `- ${f.status} ${f.path}`).join("\n")
  const lines = [
    `Ты ревьюер кода (сабагент ${REVIEWER_AGENT}). Проведи код-ревью незакоммиченных изменений в репозитории ${input.cwd}.`,
    `Раунд ревью: ${input.round}.`,
    `Изменённые файлы (git status):`,
    list,
    `Спека проекта: .claude/siege-rts.md; правила репозитория: AGENTS.md.`,
    input.hasCommits
      ? `Смотри дифф: git diff HEAD (для неотслеживаемых — файл целиком).`
      : `В репозитории ещё нет коммитов: читай перечисленные файлы целиком.`,
    `Проверь весь дифф по перечисленным файлам, не сужая обзор.`,
  ]
  if (input.previousFindings && input.previousFindings.trim() !== "") {
    lines.push(
      `Замечания предыдущего раунда (перепроверь по коду, исправлены ли они, и проверь весь дифф заново):`,
      input.previousFindings.trim(),
    )
  }
  lines.push(
    `Последней строкой ответа выдай ровно REVIEW: PASS или REVIEW: CHANGES (<n>), где n — число открытых BLOCKER и MAJOR.`,
  )
  return lines.join("\n")
}

function matchesGitSubcommand(command: string, sub: string): boolean {
  const re = new RegExp(
    `(?:^|[\\s;&|(])git(?:\\s+-C\\s+(?:"[^"]*"|'[^']*'|\\S+))?(?:\\s+-c\\s+\\S+)?\\s+${sub}\\b`,
  )
  return re.test(command)
}

export default Plugin.define({
  id: "review-gate",
  async setup(ctx: any) {
    const cwd: string = ctx.location?.directory ?? ctx.location?.project?.directory ?? process.cwd()
    const busy = new Set<string>()

    dbg(`setup: cwd=${cwd} opencode=${ctx.app?.version}`)

    const stateKey = (sessionID: string) => `${STATE_PREFIX}${sessionID}`
    const getState = async (sessionID: string): Promise<State> => {
      const value = await ctx.storage.get(stateKey(sessionID))
      return value && typeof value === "object" ? (value as State) : {}
    }
    const setState = async (sessionID: string, state: State): Promise<void> => {
      await ctx.storage.set(stateKey(sessionID), { ...state, updatedAt: Date.now() })
    }
    const hasCommits = (): boolean => {
      try {
        git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"])
        return true
      } catch {
        return false
      }
    }

    const withLock = async (key: string, fn: () => Promise<void>): Promise<void> => {
      if (busy.has(key)) {
        dbg(`skip ${key}: уже обрабатывается`)
        return
      }
      busy.add(key)
      dbg(`lock enter ${key}`)
      try {
        await fn()
      } catch (error) {
        dbg(`error in ${key}: ${(error as Error)?.stack ?? String(error)}`)
      } finally {
        busy.delete(key)
        dbg(`lock exit ${key}`)
      }
    }

    /** Ревьюер-сессия завершилась: читаем последний ответ, сохраняем вердикт для родителя. */
    async function handleReviewerIdle(sessionID: string): Promise<void> {
      const reviewer = unwrapData<any>(await ctx.session.get({ sessionID }))
      const parentID: string | undefined = reviewer?.parentID
      if (!parentID) {
        dbg(`reviewer ${sessionID} has no parent, skip`)
        return
      }
      const messages = unwrapData<unknown>(await ctx.session.context({ sessionID }))
      const text = lastAssistantText(messages)
      const parsed = parseVerdict(text)
      const snapshot = computeSnapshot(cwd)
      const state = await getState(parentID)
      dbg(
        `reviewer ${sessionID} idle for parent ${parentID}: verdict=${parsed?.verdict ?? "null"}, hash=${snapshot.hash.slice(0, 8)}`,
      )

      if (state.verdict === "PENDING" && state.reviewerSessionID && state.reviewerSessionID !== sessionID) {
        dbg(`ignore reviewer ${sessionID}: parent ${parentID} waits for ${state.reviewerSessionID}`)
        return
      }
      if (state.verdict === "PENDING" && state.fingerprint && state.fingerprint !== snapshot.hash) {
        // во время ревью дерево изменилось — вердикт устарел
        await setState(parentID, { ...state, verdict: "INVALID", reviewerSessionID: sessionID })
        return
      }
      if (!parsed) {
        await setState(parentID, {
          ...state,
          fingerprint: snapshot.hash,
          verdict: "INVALID",
          round: state.round ?? 1,
          reviewerSessionID: sessionID,
        })
        return
      }
      const { verdict, findings } = parsed
      await setState(parentID, {
        fingerprint: snapshot.hash,
        verdict,
        round: state.round ?? 1,
        reviewerSessionID: sessionID,
        lastFindings: verdict === "CHANGES" ? findings : state.lastFindings,
        escalated: false,
      })
      dbg(`saved verdict ${verdict} for ${parentID} (round ${state.round ?? 1})`)
    }

    /** Основная сессия простаивает: при непроверенных изменениях запускаем ревьюера. */
    async function maybeStartReview(sessionID: string): Promise<void> {
      const session = unwrapData<any>(await ctx.session.get({ sessionID }))
      if (!session) {
        dbg(`maybeStartReview: session ${sessionID} not found`)
        return
      }
      dbg(
        `maybeStartReview session=${sessionID} agent=${session.agent} parent=${session.parentID ?? "none"} dir=${session.location?.directory ?? "?"}`,
      )
      if (session.parentID) return
      if (session.agent === REVIEWER_AGENT) return
      if (AUXILIARY_AGENTS.has(session.agent)) return
      const dir: string | undefined = session.location?.directory
      if (dir && dir !== cwd) return

      const snapshot = computeSnapshot(cwd)
      if (!snapshot.hash) {
        dbg(`session ${sessionID}: изменений нет — ревью не запускается`)
        return
      }

      let state = await getState(sessionID)
      if (state.verdict === "PASS" && state.fingerprint === snapshot.hash) {
        dbg(`session ${sessionID}: PASS уже есть для текущего дерева`)
        return
      }
      if (state.verdict === "PENDING") {
        dbg(`session ${sessionID}: ревью уже идёт (${state.reviewerSessionID})`)
        return
      }
      if (state.fingerprint === snapshot.hash && (state.verdict === "CHANGES" || state.verdict === "INVALID")) {
        // Родитель уже получил замечания на этот же дифф — ждём исправлений.
        dbg(`session ${sessionID}: вердикт ${state.verdict} уже выдан на этот дифф, ждём правок`)
        return
      }

      const continuing = state.verdict === "CHANGES" || state.verdict === "INVALID"
      const round = continuing && state.round ? state.round + 1 : 1
      if (round > MAX_ROUNDS) {
        if (!state.escalated) {
          await setState(sessionID, { ...state, escalated: true })
          await ctx.session
            .prompt({
              sessionID,
              text: `[review-gate] Ревью не пройдено за ${MAX_ROUNDS} кругов. Дальше нужно решение владельца: доложи открытые замечания и не коммить до его ответа.`,
            })
            .catch((error: unknown) => dbg(`escalation prompt failed: ${String(error)}`))
        }
        return
      }

      let reviewerSessionID: string | undefined
      try {
        const child = unwrapData<any>(
          await ctx.session.create({
            parentID: sessionID,
            agent: REVIEWER_AGENT,
            title: `Код-ревью «Осада», раунд ${round}`,
            model: session.model,
          }),
        )
        reviewerSessionID = child?.id
        if (!reviewerSessionID) throw new Error("session.create returned no id")
      } catch (error) {
        dbg(`create reviewer failed: ${String(error)}`)
        await ctx.session
          .prompt({
            sessionID,
            text: `[review-gate] Не удалось запустить ревью сабагентом ${REVIEWER_AGENT}: ${String(error)}. Сообщи владельцу; коммит/пуш заблокированы.`,
          })
          .catch(() => undefined)
        return
      }

      await setState(sessionID, {
        fingerprint: snapshot.hash,
        verdict: "PENDING",
        round,
        reviewerSessionID,
        lastFindings: continuing ? state.lastFindings : undefined,
        escalated: false,
      })

      const brief = buildBrief({
        cwd,
        files: snapshot.changes,
        round,
        previousFindings: continuing ? state.lastFindings : undefined,
        hasCommits: hasCommits(),
      })
      try {
        await ctx.session.prompt({ sessionID: reviewerSessionID, text: brief })
        dbg(`started reviewer ${reviewerSessionID} for ${sessionID}, round ${round}, files=${snapshot.changes.length}`)
      } catch (error) {
        dbg(`prompt reviewer failed: ${String(error)}`)
        await setState(sessionID, {
          fingerprint: snapshot.hash,
          verdict: "INVALID",
          round,
          reviewerSessionID,
          lastFindings: state.lastFindings,
        })
      }
    }

    // Событийный цикл: session.idle для основных и ревьюер-сессий.
    const controller = new AbortController()
    void (async () => {
      try {
        dbg("subscribing to events")
        for await (const event of ctx.event.subscribe({
          types: [],
          signal: controller.signal,
        })) {
          if (String(event?.type).startsWith("session.execution.")) {
            dbg(`event ${event?.type} dir=${event?.location?.directory} session=${event?.data?.sessionID}`)
          }
          if (event?.type !== "session.execution.succeeded") continue
          const sessionID: string | undefined = event?.data?.sessionID
          if (!sessionID) continue
          const eventDir: string | undefined = event?.location?.directory
          if (eventDir && eventDir !== cwd) continue
          void withLock(sessionID, async () => {
            const session = unwrapData<any>(await ctx.session.get({ sessionID }))
            if (!session) return
            if (session.agent === REVIEWER_AGENT) {
              await handleReviewerIdle(sessionID)
              return
            }
            await maybeStartReview(sessionID)
          })
        }
        dbg("event subscription ended")
      } catch (error) {
        if (!controller.signal.aborted) dbg(`event loop error: ${String(error)}`)
      }
    })()

    // Блокировка git commit/push без свежего REVIEW: PASS.
    await ctx.permission.hook("evaluate", async (event: any) => {
      if (event.action !== "shell") return
      const resources: string[] = Array.isArray(event.resources) ? event.resources.map(String) : []
      const joined = resources.join("\n")
      const wantsCommit = matchesGitSubcommand(joined, "commit")
      const wantsPush = matchesGitSubcommand(joined, "push")
      if (!wantsCommit && !wantsPush) return

      const sessionID: string = event.sessionID
      const state = await getState(sessionID)
      const snapshot = computeSnapshot(cwd)
      const reason =
        "Коммит/пуш заблокирован хуком review-gate: нужно код-ревью сабагентом reviewer с вердиктом REVIEW: PASS на текущем содержимом рабочего дерева. " +
        "Заверши ход, чтобы хук запустил ревью (скилл review-loop), исправь все замечания BLOCKER/MAJOR и дождись REVIEW: PASS; после этого повтори коммит/пуш."

      if (wantsCommit) {
        const allowed =
          state.verdict === "PASS" && snapshot.hash !== "" && state.fingerprint === snapshot.hash
        if (!allowed) {
          event.effect = "deny"
          event.message = reason
          dbg(
            `DENY commit session=${sessionID} verdict=${state.verdict} fpEqual=${state.fingerprint === snapshot.hash} hashEmpty=${snapshot.hash === ""}`,
          )
          return
        }
        dbg(`ALLOW commit session=${sessionID}`)
        return
      }

      if (wantsPush) {
        const cleanAfterCommit = snapshot.hash === ""
        const allowed =
          state.verdict === "PASS" && (cleanAfterCommit || state.fingerprint === snapshot.hash)
        if (!allowed) {
          event.effect = "deny"
          event.message = reason
          dbg(`DENY push session=${sessionID} verdict=${state.verdict} clean=${cleanAfterCommit}`)
          return
        }
        dbg(`ALLOW push session=${sessionID}`)
      }
    })

    return () => controller.abort()
  },
})
