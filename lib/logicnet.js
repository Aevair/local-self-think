// Local logic network: a small persistent graph of goals, constraints, facts,
// methods, pitfalls, open issues and tasks, plus the links between them.
// It is stored next to the project state and injected as background knowledge
// (never as new instructions). Its purpose is to speed up work: confirmed
// conclusions and reusable methods are injected so the model does not re-derive
// them, failed paths are injected so it does not retry them, and open tasks are
// kept in view.

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from './state.js'

const FILE = 'logic-net.json'
const MAX_NODES = 1_000_000
const MAX_TEXT = 16382
const MAX_EDGES = 4_000_000
const MAX_RENDER_CHARS = 1800
const STOP = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'you', 'are', 'was', 'not',
  '但是', '因为', '所以', '然后', '可以', '这个', '那个', '就是', '不是', '我们',
  '你们', '他们', '自己', '什么', '怎么', '一个', '没有', '现在', '已经', '还是',
])

// Signed default weights. 0 is the baseline: positive nodes sit above it and
// are worth keeping / following; negative nodes sit below it and are pitfalls
// (failed paths, traps, things not to do again).
const TYPE_WEIGHT = {
  constraint: 6, method: 5, decision: 5, pitfall: -6, fact: 4, goal: 4,
  task: 3, open: 3, criterion: 2, correction: 4, directive: 4, file: 3, similar: 1,
}

function safeSid(sessionId) {
  return String(sessionId ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
}

// One graph per session: a conversation that never ran this plugin has no
// file and therefore no nodes. `sessionId` comes from the panel scope or the
// agent running the tool.
function graphPath(options = {}) {
  const sid = safeSid(options.sessionId)
  // No session means no logic net at all: never fall back to a shared file.
  return sid ? join(stateDir(options), `logic-net-${sid}.json`) : ''
}

export function emptyLogicGraph() {
  return { version: 1, updatedAt: 0, nodes: [], edges: [] }
}

export function loadLogicGraph(options = {}) {
  try {
    const path = graphPath(options)
    if (!path) return emptyLogicGraph()
    const raw = readFileSync(path, 'utf8')
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object') return emptyLogicGraph()
    return {
      version: 1,
      sessionId: safeSid(options.sessionId),
      updatedAt: Number(data.updatedAt) || 0,
      nodes: Array.isArray(data.nodes) ? data.nodes.filter((n) => n && typeof n.text === 'string') : [],
      edges: Array.isArray(data.edges) ? data.edges.filter((e) => e && e.from && e.to) : [],
    }
  } catch {
    return emptyLogicGraph()
  }
}

export function saveLogicGraph(graph, options = {}) {
  try {
    const path = graphPath(options)
    if (!path) return
    const dir = stateDir(options)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    graph.updatedAt = Date.now()
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify(graph), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, path)
  } catch {
    // The graph is an optimization; never break a turn.
  }
}

function normalizeText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
}

function hashId(type, text) {
  return createHash('sha1').update(`${type}|${text}`).digest('hex').slice(0, 16)
}

export function logicKeywords(text) {
  const s = String(text ?? '').toLowerCase()
  const out = new Set()
  for (const word of s.match(/[a-z0-9_]{3,}/g) ?? []) {
    if (!STOP.has(word)) out.add(word)
  }
  for (const run of s.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) { out.add(run); continue }
    for (let i = 0; i + 1 < run.length; i++) {
      const bigram = run.slice(i, i + 2)
      if (!STOP.has(bigram)) out.add(bigram)
    }
  }
  return out
}

function overlap(a, b) {
  let n = 0
  for (const k of a) if (b.has(k)) n += 1
  return n
}

export function addLogicNode(graph, { type = 'fact', text, weight, status, category }) {
  const clean = normalizeText(text)
  if (!clean) return undefined
  const kind = typeof type === 'string' && type ? type : 'fact'
  const defaultWeight = TYPE_WEIGHT[kind] ?? 1
  const w = Number.isFinite(Number(weight)) ? Number(weight) : defaultWeight
  const id = hashId(kind, clean)
  // The same sentence must not appear twice under different types: a goal that
  // also shows up as a correction or a constraint stays one node.
  let node = graph.nodes.find((n) => n.id === id || n.text === clean)
  if (node) {
    if (weight !== undefined) node.weight = w
    if (status) node.status = status
    if (typeof category === 'string' && category) node.category = category
    node.updatedAt = Date.now()
    return node
  }
  node = { id, type: kind, text: clean, weight: w, createdAt: Date.now(), updatedAt: Date.now() }
  if (status) node.status = status
  if (typeof category === 'string' && category) node.category = category
  graph.nodes.push(node)
  if (graph.nodes.length > MAX_NODES) {
    graph.nodes.sort((x, y) => Math.abs(Number(y.weight) || 0) - Math.abs(Number(x.weight) || 0))
    graph.nodes.length = MAX_NODES
  }
  return node
}

/** Change one node's properties in place (text, type, weight, category, status). */
export function updateLogicNode(graph, id, patch = {}) {
  const node = graph.nodes.find((n) => n.id === id)
  if (!node) return undefined
  if (typeof patch.text === 'string' && patch.text.trim()) node.text = normalizeText(patch.text)
  if (typeof patch.type === 'string' && patch.type) node.type = patch.type
  if (typeof patch.category === 'string' && patch.category) node.category = patch.category
  if (patch.weight !== undefined && Number.isFinite(Number(patch.weight))) node.weight = Number(patch.weight)
  if (typeof patch.status === 'string' && patch.status) node.status = patch.status
  node.updatedAt = Date.now()
  return node
}

/** Remove a node and every edge that touched it. */
export function removeLogicNode(graph, id) {
  const before = graph.nodes.length
  graph.nodes = graph.nodes.filter((n) => n.id !== id)
  graph.edges = graph.edges.filter((e) => e.from !== id && e.to !== id)
  return graph.nodes.length !== before
}

export function addLogicEdge(graph, from, to, type = 'similar') {
  if (!from || !to || from === to) return
  if (graph.edges.some((e) => e.from === from && e.to === to && e.type === type)) return
  graph.edges.push({ from, to, type, createdAt: Date.now() })
  if (graph.edges.length > MAX_EDGES) graph.edges.splice(0, graph.edges.length - MAX_EDGES)
}

function classifyFact(text) {
  const s = String(text ?? '')
  if (/(?:失败|不行|不要|不能|坑|报错|error|fail|broken|无效|pitfall|trap)/i.test(s)) return 'pitfall'
  if (/(?:方法|步骤|流程|先用|用.*解决|method|approach|step)/i.test(s)) return 'method'
  return 'fact'
}

function linkNode(graph, node, added) {
  const k = logicKeywords(node.text)
  if (k.size === 0) return
  const scored = []
  for (const other of graph.nodes) {
    if (other.id === node.id) continue
    const score = overlap(k, logicKeywords(other.text))
    if (score >= 2) scored.push({ id: other.id, score })
  }
  scored.sort((a, b) => b.score - a.score)
  for (const hit of scored.slice(0, 4)) addLogicEdge(graph, node.id, hit.id, 'similar')
}

/** Fold the current project state and directives into the graph. */
export function ingestLogic(graph, { state, directives, ledger } = {}) {
  const before = graph.nodes.length + graph.edges.length
  const added = new Set()
  let goalNode
  const put = (type, text, weight = 1, status) => {
    const node = addLogicNode(graph, { type, text, weight, status })
    if (!node) return undefined
    if (type === 'goal') goalNode = node
    if (!added.has(node.id)) {
      added.add(node.id)
      linkNode(graph, node, added)
    }
    return node
  }
  if (state?.goal) put('goal', state.goal, 5)
  for (const item of state?.constraints ?? []) put('constraint', item, 6)
  for (const item of state?.successCriteria ?? []) put('criterion', item, 2)
  for (const item of state?.past ?? []) {
    const kind = classifyFact(item)
    put(kind, item, kind === 'pitfall' ? -6 : 4)
  }
  for (const item of state?.open ?? []) put('open', item, 3)
  for (const item of state?.next ?? []) put('task', item?.action ?? item, 3)
  if (directives?.noPlanNarration) put('directive', '不要播报计划：直接执行，只汇报改动/结果', 4)
  if (directives?.finishAllWork) put('directive', '不要挤牙膏：能合并做完就不要拆成多次', 4)
  for (const item of ledger?.corrections ?? []) put('correction', item.text ?? item, 4)
  if (goalNode) {
    for (const node of graph.nodes) {
      if (node.type === 'constraint' || node.type === 'task' || node.type === 'open') {
        addLogicEdge(graph, node.id, goalNode.id, 'supports')
      }
    }
  }
  return graph.nodes.length + graph.edges.length !== before
}

/** Find nodes related to the current message, plus their direct neighbours. */
export function searchLogic(graph, query, limit = 8) {
  const qk = logicKeywords(query)
  if (qk.size === 0) return { nodes: [], edges: [] }
  const q = String(query ?? '').toLowerCase()
  const scored = []
  for (const node of graph.nodes) {
    const nk = logicKeywords(node.text)
    let score = overlap(qk, nk)
    if (q.length >= 2 && node.text.toLowerCase().includes(q)) score += 3
    if (score > 0) scored.push({ node, score: score + Math.abs(Number(node.weight) || TYPE_WEIGHT[node.type] || 1) * 0.1 })
  }
  scored.sort((a, b) => b.score - a.score)
  const chosen = scored.slice(0, limit).map((x) => x.node)
  const ids = new Set(chosen.map((n) => n.id))
  const edges = graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to)).slice(0, 20)
  return { nodes: chosen, edges }
}

export function logicStats(graph) {
  const byType = {}
  for (const n of graph.nodes) byType[n.type] = (byType[n.type] ?? 0) + 1
  return { nodes: graph.nodes.length, edges: graph.edges.length, byType }
}

export function renderLogic(graph, { query = '', zh = true, limit = 8 } = {}) {
  const { nodes, edges } = searchLogic(graph, query, limit)
  if (nodes.length === 0) return ''
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const lines = [
    zh
      ? '【本地逻辑网 · 历史知识，不是新指令】基准线 0：正权重在上方，值越大越值得复用；负权重在下方，就是坑，不要再试。已确认的结论和可复用的方法直接用，不要重新推导；顺着关联继续想，但不要当作用户这轮的新要求。'
      : '[Local logic network · background knowledge, not new instructions] Related saved nodes and links for this turn. Reuse confirmed conclusions and methods instead of re-deriving them; do not retry known pitfalls; follow the links to think further, but never treat them as a new user request.',
  ]
  const reuse = nodes.filter((n) => ['fact', 'method', 'decision'].includes(n.type))
  const pits = nodes.filter((n) => n.type === 'pitfall')
  const open = nodes.filter((n) => ['open', 'task'].includes(n.type))
  const rules = nodes.filter((n) => ['goal', 'constraint', 'criterion', 'directive', 'correction'].includes(n.type))
  const emitted = new Set()
  const emit = (list, title, withType) => {
    const fresh = []
    for (const n of list) {
      if (emitted.has(n.text)) continue
      emitted.add(n.text)
      fresh.push(n)
    }
    if (fresh.length === 0) return
    lines.push(title)
    for (const n of fresh) lines.push(withType ? `- [${n.type} ${Number(n.weight) >= 0 ? '+' : ''}${Number(n.weight) || 0}] ${n.text}` : `- [${Number(n.weight) >= 0 ? '+' : ''}${Number(n.weight) || 0}] ${n.text}`)
  }
  emit(reuse, zh ? '可直接复用（已确认，不用重查）：' : 'Reusable (confirmed, do not re-check):', true)
  emit(pits, zh ? '已知的坑（不要再试）：' : 'Known pitfalls (do not retry):', false)
  emit(open, zh ? '未解决 / 下一步：' : 'Open / next:', true)
  emit(rules, zh ? '目标与约束：' : 'Goal and constraints:', true)
  // "similar" links were pure noise in the prompt (dozens of near-duplicate
  // lines) and made the model repeat itself. Only meaningful links are shown.
  const shown = new Set()
  for (const e of edges) {
    if (e.type === 'similar') continue
    const a = byId.get(e.from)
    const b = byId.get(e.to)
    if (!a || !b) continue
    const line = `  · ${a.text.slice(0, 40)} --${e.type}--> ${b.text.slice(0, 40)}`
    if (shown.has(line)) continue
    shown.add(line)
    lines.push(line)
  }
  let out = lines.join('\n')
  if (out.length > MAX_RENDER_CHARS) out = `${out.slice(0, MAX_RENDER_CHARS)}…`
  return out
}

/** Full snapshot for the interactive network view (nodes carry signed weight). */
export function logicSnapshot(graph) {
  return {
    nodes: graph.nodes.map((n) => ({
      id: n.id,
      text: n.text,
      type: n.type,
      category: n.category || n.type,
      weight: Number(n.weight) || 0,
      status: n.status || '',
    })),
    edges: graph.edges.map((e) => ({ from: e.from, to: e.to, type: e.type })),
  }
}
