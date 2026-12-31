// User-owned long-term memory: goal, requirements and things the AI must never
// forget. Stored locally, edited by the user from the logic-network panel, and
// injected into the system prompt on every step (independent of session,
// compaction or restart).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from './state.js'

const FILE = 'user-memory.json'

function safeSid(sessionId) {
  return String(sessionId ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
}

// One memory file per session, same as the logic net: an untouched session
// has no file and injects nothing.
function memoryPath(options = {}) {
  const sid = safeSid(options.sessionId)
  // No session means no memory file at all: never fall back to a shared one.
  return sid ? join(stateDir(options), `user-memory-${sid}.json`) : ''
}

export function emptyUserMemory() {
  return { goal: '', requirements: '', longTerm: '', updatedAt: 0 }
}

export function loadUserMemory(options = {}) {
  try {
    const path = memoryPath(options)
    if (!path) return emptyUserMemory()
    const data = JSON.parse(readFileSync(path, 'utf8'))
    if (!data || typeof data !== 'object') return emptyUserMemory()
    return {
      goal: String(data.goal ?? ''),
      requirements: String(data.requirements ?? ''),
      longTerm: String(data.longTerm ?? ''),
      updatedAt: Number(data.updatedAt) || 0,
    }
  } catch {
    return emptyUserMemory()
  }
}

export function saveUserMemory(next, options = {}) {
  const mem = {
    goal: String(next?.goal ?? '').trim().slice(0, 4000),
    requirements: String(next?.requirements ?? '').trim().slice(0, 8000),
    longTerm: String(next?.longTerm ?? '').trim().slice(0, 8000),
    updatedAt: Date.now(),
  }
  try {
    const path = memoryPath(options)
    if (!path) return mem
    const dir = stateDir(options)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify(mem), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, path)
  } catch {
    // Best effort; never break the UI.
  }
  return mem
}

export function userMemoryEmpty(mem) {
  return !mem || (!mem.goal && !mem.requirements && !mem.longTerm)
}

export function renderUserMemory(mem, { zh = true } = {}) {
  if (userMemoryEmpty(mem)) return ''
  const lines = [
    zh
      ? '【用户长期记忆 · 由用户亲手填写，最高优先级，任何情况下都不能忘】'
      : '[User long-term memory · written by the user, highest priority, never forget]',
    zh
      ? '这些是用户明确要求长期记住的目标、要求和内容；每轮都要遵守，压缩、重启或换模型后依然有效。它们不是本轮新指令，但与本轮要求同等重要。'
      : 'These are goals, requirements and facts the user explicitly asked to remember long-term; obey them every turn, across compaction, restarts and model switches. They are not a new request for this turn, but they carry the same weight.',
  ]
  if (mem.goal) lines.push(zh ? `目标：${mem.goal}` : `Goal: ${mem.goal}`)
  if (mem.requirements) lines.push(zh ? `要求：${mem.requirements}` : `Requirements: ${mem.requirements}`)
  if (mem.longTerm) lines.push(zh ? `必须长期记住：${mem.longTerm}` : `Must remember long-term: ${mem.longTerm}`)
  return lines.join('\n')
}
