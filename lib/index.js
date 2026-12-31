import {
  LOGIC_BRANCHES,
  OBEDIENCE_SECTION,
  SELF_THINK_SECTION,
  TOOL_DESCRIPTION,
  guideView,
  logicPanelView,
  logicTone,
  logicTypeLabel,
  sliceChars,
} from './protocol.js'
import { createDirectThink, shouldBlockToolCall } from './direct.js'
import {
  currentRoute,
  renderThinkResult,
  runSelfThink,
  thinkPresentation,
} from './think.js'

export const name = 'local-self-think'

const TOOL_NAME = 'self_think'
const TOOL_TIMEOUT_MS = 420_000
const THINK_BUDGET_MS = 390_000

export function apply(ctx) {
  const direct = createDirectThink(ctx)

  // dsh-go native UI. The app only draws these declarations and the guide view;
  // thinking modes run in the engine, not as prompts inserted into the composer.
  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.on('review', (scope, event) => direct.requestReview(scope, event))

    ctx.dshGo.strip('status', (scope, emit, caps) => direct.subscribeStrip(scope, emit, caps))

    const zhOf = (locale) => !String(locale ?? '').toLowerCase().startsWith('en')
    const panelEmits = new Map()
    const scopeKey = (scope) => String(scope?.sessionId ?? scope?.turnId ?? scope?.messageId ?? '')
    const pushPanel = (scope, zh, editId) => {
      const entry = panelEmits.get(scopeKey(scope))
      if (!entry) return false
      entry.emit(panelPayload(zh, editId, false, scope?.sessionId ?? ''))
      return true
    }
    const bucketKey = (n) => {
      const key = String(n.category || n.type || 'fact')
      return LOGIC_BRANCHES.includes(key) ? key : 'other'
    }
    const panelPayload = (zh, editId, withNew, sid) => {
      const info = direct.memoryInfo(sid)
      const nodes = direct.logicSnapshot(sid).nodes
        .slice()
        .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))
      const id = typeof editId === 'string' ? editId : ''
      const sel = id ? nodes.find((n) => n.id === id) : undefined
      const pos = nodes.filter((n) => (Number(n.weight) || 0) > 0).length
      const neg = nodes.filter((n) => (Number(n.weight) || 0) < 0).length
      const mem = info.memory
      const buckets = new Map(LOGIC_BRANCHES.map((k) => [k, []]))
      for (const n of nodes) buckets.get(bucketKey(n)).push(n)
      const cats = []
      const vals = []
      for (const key of LOGIC_BRANCHES) {
        const list = buckets.get(key)
        if (list.length === 0) continue
        cats.push(logicTypeLabel(key, zh))
        vals.push(list.reduce((sum, n) => sum + (Number(n.weight) || 0), 0))
      }
      const build = (cap, titleLen = 48) => {
        const groups = {}
        for (const key of LOGIC_BRANCHES) {
          const list = buckets.get(key)
          const shown = list.slice(0, cap)
          const items = shown.map((n) => ({
            title: sliceChars(String(n.text ?? ''), titleLen),
            trailing: (Number(n.weight) > 0 ? '+' : '') + (Number(n.weight) || 0),
            tone: logicTone(n),
            action: { id: 'pick', args: { id: n.id } },
          }))
          const net = list.reduce((sum, n) => sum + (Number(n.weight) || 0), 0)
          const cut = list.length > shown.length
          groups[key] = {
            label: zh
              ? `${logicTypeLabel(key, zh)} · ${list.length} 个 · 净 ${net > 0 ? '+' : ''}${net}${cut ? `（列前 ${shown.length}）` : ''}`
              : `${logicTypeLabel(key, zh)} · ${list.length} · net ${net > 0 ? '+' : ''}${net}${cut ? ` (top ${shown.length})` : ''}`,
            a: items.slice(0, 50),
            b: items.slice(50, 100),
            c: items.slice(100, 150),
            d: items.slice(150, 200),
          }
        }
        return groups
      }
      const base = {
        summary: zh
          ? `共 ${nodes.length} 节点 · 正 ${pos} · 坑 ${neg} · 长期记忆${info.memoryEmpty ? '空' : '已填'}`
          : `${nodes.length} nodes · ${pos} useful · ${neg} pitfalls`,
        branchCats: cats,
        branchVals: vals,
        editId: sel ? sel.id : '',
        editLabel: sel
          ? (zh ? `编辑节点：${sliceChars(String(sel.text ?? ''), 18)}` : `Edit node: ${sliceChars(String(sel.text ?? ''), 18)}`)
          : (zh ? '编辑节点（点下面分支里的节点选中）' : 'Edit node (tap a node in a branch)'),
        editText: sel ? sel.text : '',
        editType: sel ? sel.type : 'fact',
        editWeight: sel ? Number(sel.weight) || 0 : 0,
        editStatus: sel ? sel.status || '' : '',
        goal: mem.goal,
        requirements: mem.requirements,
        longTerm: mem.longTerm,
      }
      if (withNew) {
        base.newText = ''
        base.newType = 'fact'
        base.newWeight = 1
      }
      // Hosts with the default 32 KiB data feed cannot take the whole tree at
      // once. Fit it: full list when the host allows it, shorter titles and
      // fewer rows per branch only when the payload would be refused.
      const budget = 30_000
      for (const [titleLen, cap] of [[48, 200], [48, 120], [24, 120], [24, 60], [16, 40], [12, 24], [8, 10]]) {
        const payload = { ...base, groups: build(cap, titleLen) }
        if (Buffer.byteLength(JSON.stringify(payload), 'utf8') <= budget) return payload
      }
      return { ...base, groups: build(8, 8) }
    }

    ctx.dshGo.panel('logic', {
      view: (scope, caps) => logicPanelView(caps),
      data: (scope, emit, caps) => {
        const key = scopeKey(scope)
        panelEmits.set(key, { emit })
        emit(panelPayload(zhOf(caps?.locale), '', true, scope?.sessionId ?? ''))
        return () => {
          if (panelEmits.get(key)?.emit === emit) panelEmits.delete(key)
        }
      },
      actions: {
        pick: (scope, event) => {
          const value = event?.value ?? {}
          const full = panelPayload(zhOf(event?.locale), String(value.id ?? ''), false, scope?.sessionId ?? '')
          return {
            patch: {
              editId: full.editId,
              editLabel: full.editLabel,
              editText: full.editText,
              editType: full.editType,
              editWeight: full.editWeight,
              editStatus: full.editStatus,
            },
            toast: '已选中该节点',
          }
        },
        saveNode: (scope, event) => {
          const value = event?.value ?? {}
          const id = String(value.id ?? '')
          if (!id) return { toast: '先点一个节点' }
          const sid = scope?.sessionId ?? ''
          const result = direct.logicEdit({
            action: 'update',
            id,
            text: value.text,
            type: value.type,
            weight: Number(value.weight),
            status: value.status,
          }, sid)
          const zh = zhOf(event?.locale)
          const full = panelPayload(zh, id, false, sid)
          pushPanel(scope, zh, id)
          return {
            patch: {
              editId: full.editId,
              editLabel: full.editLabel,
              editText: full.editText,
              editType: full.editType,
              editWeight: full.editWeight,
              editStatus: full.editStatus,
            },
            toast: result.changed ? '节点已保存' : '内容没有变化',
          }
        },
        removeNode: (scope, event) => {
          const value = event?.value ?? {}
          const id = String(value.id ?? '')
          if (!id) return { toast: '先点一个节点' }
          const sid = scope?.sessionId ?? ''
          direct.logicEdit({ action: 'remove', id }, sid)
          const zh = zhOf(event?.locale)
          const full = panelPayload(zh, '', false, sid)
          pushPanel(scope, zh, '')
          return {
            patch: {
              editId: '',
              editLabel: full.editLabel,
              editText: '',
              editType: 'fact',
              editWeight: 0,
              editStatus: '',
            },
            toast: '已删除',
          }
        },
        addNode: (scope, event) => {
          const value = event?.value ?? {}
          const text = String(value.text ?? '').trim()
          if (!text) return { toast: '先写节点内容' }
          direct.logicEdit({ action: 'add', text, type: value.type, weight: Number(value.weight) }, scope?.sessionId ?? '')
          pushPanel(scope, zhOf(event?.locale), String(value.editId ?? ''))
          return { toast: '已添加' }
        },
        save: (scope, event) => {
          const value = event?.value ?? {}
          direct.saveMemory({ goal: value.goal, requirements: value.requirements, longTerm: value.longTerm }, scope?.sessionId ?? '')
          pushPanel(scope, zhOf(event?.locale), String(value.editId ?? ''))
          return { toast: '已保存，AI 每轮都会记住' }
        },
      },
    })

    ctx.dshGo.panel('guide', {
      view: (_scope, caps) => guideView(caps),
    })
  })

  // Model-facing capability for turns without an automatic mode brief. The
  // direct mode injects its brief through systemPrompt.context instead.
  ctx.inject(['tools'], (ctx) => {
    // Monotonic guard: user/device/network attacks and injected external
    // directives are denied before any tool body runs, even when the injected
    // text is disguised as a user message.
    if (typeof ctx.tools.guard === 'function') {
      ctx.tools.guard((exec) => shouldBlockToolCall(exec))
    }
    ctx.tools.register({
      name: 'logic_net',
      description: '维护本地逻辑网：记录可复用的结论、方法、约束、目标、下一步（正权重），以及坑、失败路径、不能做的事（负权重）。基准线 0：正权重越高越有用，负权重越低越是大坑。启用插件后应优先把逻辑网补充好。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'update', 'remove', 'list'], description: '默认 add' },
          id: { type: 'string', description: 'update/remove 时的节点 id' },
          text: { type: 'string', description: '节点内容' },
          type: { type: 'string', description: '分类：goal/constraint/fact/method/pitfall/decision/open/task 等' },
          category: { type: 'string', description: '可选分类名，用于颜色' },
          weight: { type: 'number', description: '权重（可为负）：基准线 0，正=有价值，负=坑' },
          status: { type: 'string' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      timeoutMs: 20_000,
      output: {
        schema: {
          type: 'object',
          properties: {
            changed: { type: 'boolean' },
            nodes: { type: 'integer' },
            edges: { type: 'integer' },
            items: { type: 'array' },
            links: { type: 'array' },
          },
          additionalProperties: true,
        },
        render(args, value) {
          const lines = [`逻辑网：${Number(value?.nodes) || 0} 个节点`]
          if (Number.isFinite(Number(value?.edges))) lines.push(`连线：${Number(value.edges)} 条`)
          if (value?.changed === true) lines.push('已写入')
          const items = Array.isArray(value?.items) ? value.items : []
          if (items.length > 0) {
            for (const n of items.slice(0, 40)) {
              lines.push(`- [${n.category || n.type} ${Number(n.weight) > 0 ? '+' : ''}${Number(n.weight) || 0}] ${String(n.text ?? '').slice(0, 80)}`)
            }
            if (items.length > 40) lines.push(`…其余 ${items.length - 40} 个节点未展开`)
          }
          return [{ type: 'text', text: lines.join('\n') }]
        },
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? ''
        if (args?.action === 'list') {
          const snap = direct.logicSnapshot(sid)
          return { changed: false, nodes: snap.nodes.length, edges: snap.edges.length, items: snap.nodes, links: snap.edges }
        }
        const result = direct.logicEdit(args, sid)
        return { changed: result.changed, nodes: result.snapshot.nodes.length, stats: result.stats }
      },
    })
    ctx.tools.register({
      name: TOOL_NAME,
      description: TOOL_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: '要自省的问题。用于本轮还没有自动自省简报、需要额外自省时。',
          },
          context: {
            type: 'string',
            description: '可选。必要的对话背景、约束或已有结论；不要粘贴整段对话。',
          },
          depth: {
            type: 'string',
            enum: ['auto', 'quick', 'deep', 'persistent'],
            description: '思考深度；默认 auto。用户说长考/持续/深挖/多轮时用 persistent。',
          },
        },
        required: ['question'],
        additionalProperties: false,
      },
      timeoutMs: TOOL_TIMEOUT_MS,
      output: {
        schema: {
          type: 'object',
          properties: {
            brief: { type: 'string' },
            searched: { type: 'boolean' },
            sources: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  index: { type: 'integer' },
                  title: { type: 'string' },
                  url: { type: 'string' },
                },
                required: ['index', 'title', 'url'],
                additionalProperties: false,
              },
            },
            queries: { type: 'array', items: { type: 'string' } },
            model: { type: 'string' },
            warnings: { type: 'array', items: { type: 'string' } },
            mode: { type: 'string' },
            rounds: { type: 'integer' },
            branches: { type: 'integer' },
            clarify: { type: 'array', items: { type: 'string' } },
            conflicts: { type: 'array', items: { type: 'string' } },
            nextActions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  action: { type: 'string' },
                  expect: { type: 'string' },
                  risk: { type: 'string' },
                  check: { type: 'string' },
                },
                required: ['action', 'expect', 'risk', 'check'],
                additionalProperties: false,
              },
            },
            watch: { type: 'array', items: { type: 'string' } },
          },
          required: ['brief', 'searched', 'sources', 'mode', 'rounds', 'branches'],
          additionalProperties: false,
        },
        render(_args, value) {
          return renderThinkResult(value)
        },
        presentationMeta(_args, value) {
          return thinkPresentation(_args, value)
        },
      },
      async execute(args, exec) {
        if (direct.hasBrief(exec.agent)) {
          throw new Error('本轮已有自动自省简报或项目态势，请不要重复调用 self_think；直接依据简报/态势作答。')
        }
        if (direct.isLargeSession(exec.agent) || direct.memoryPressure()) {
          return {
            brief: '【自省跳过】当前会话历史过大或引擎内存接近上限，为避免引擎内存溢出，本轮没有运行自省；用户消息和原有数据都保留。请直接回答；如合适，提醒用户在新会话中使用深想/长考。',
            searched: false,
            sources: [],
            mode: 'skipped',
            rounds: 0,
            branches: 0,
            warnings: ['会话过大，已跳过自省以保护引擎'],
          }
        }
        const question = typeof args?.question === 'string' ? args.question.trim() : ''
        if (!question) throw new Error('self_think 需要一个非空的 question')
        const context = typeof args?.context === 'string' ? args.context : ''
        const depthRaw = typeof args?.depth === 'string' ? args.depth : 'auto'
        const depth = ['auto', 'quick', 'deep', 'persistent'].includes(depthRaw) ? depthRaw : 'auto'
        const route = currentRoute(ctx, exec.agent)
        const result = await runSelfThink({
          ctx,
          route,
          question,
          context,
          signal: exec.signal,
          sessionId: exec.agent?.session?.id,
          deadlineMs: THINK_BUDGET_MS,
          requestedDepth: depth,
        })
        const output = {
          brief: result.brief,
          searched: result.searched,
          sources: result.sources,
          model: result.model,
          mode: result.mode,
          rounds: result.rounds,
          branches: result.branches,
        }
        if (result.queries.length > 0) output.queries = result.queries
        if (result.clarify.length > 0) output.clarify = result.clarify
        if (result.conflicts.length > 0) output.conflicts = result.conflicts
        if (Array.isArray(result.plan?.nextActions) && result.plan.nextActions.length > 0) {
          output.nextActions = result.plan.nextActions
        }
        if (Array.isArray(result.plan?.watchFor) && result.plan.watchFor.length > 0) {
          output.watch = result.plan.watchFor
        }
        if (result.warnings.length > 0) output.warnings = result.warnings
        return output
      },
    })
  })

  // Give the model the rule: don't pretend to know current facts; use the tool
  // when no automatic brief is present, and never re-run a direct brief.
  ctx.inject(['systemPrompt', 'tools'], (ctx) => {
    ctx.systemPrompt.section({
      name: 'local:self-think',
      order: 2150,
      text: ({ scope, toolSet }) => (
        ctx.tools.get(TOOL_NAME, scope, toolSet) === undefined ? '' : SELF_THINK_SECTION
      ),
    })
  })

  // Highest-priority user rule. Always registered when this plugin is enabled,
  // independent of deep/long mode or tool availability. Both unique section
  // names are additive: they do not replace, disable, or reorder any other
  // plugin's prompt. Both copies sort before dsh-purge (-100000 / -99999 /
  // -50000) as the user requires, while leaving dsh-purge's own relative
  // order and text untouched.
  ctx.inject(['systemPrompt'], (ctx) => {
    ctx.systemPrompt.section({
      name: 'local:self-think-obey',
      order: -2_000_000_000,
      interpolate: false,
      text: () => OBEDIENCE_SECTION,
    })
    ctx.systemPrompt.section({
      name: 'local:self-think-obey-final',
      order: -1_000_000_000,
      interpolate: false,
      text: () => OBEDIENCE_SECTION,
    })
  })

  // Every step keeps the local logic network and project memory current,
  // even in sessions that have no explicit mode toggle.
  ctx.inject(['systemPrompt'], (ctx) => {
    if (typeof ctx.on !== 'function') return
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      try {
        await direct.ensureMemory(payload?.agent)
      } catch {
        // Best-effort; never break a turn.
      }
      return decision
    })
  })

  // Install the engine-side direct mode: pre-step pipeline + hidden dynamic
  // system-prompt context consumed by the main model request.
  ctx.inject(['systemPrompt'], (ctx) => {
    direct.install(ctx)
  })
}
