import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ContinuousModeService } from '../index.js'

const flush = async (service) => {
  await service.ready
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
    const chains = [...service.chains.values()]
    if (chains.length) await Promise.allSettled(chains)
    await service.writeChain.catch(() => {})
  }
}

function makeHarness() {
  const listeners = new Map()
  const goalsByAgent = new Map()
  let nextGoal = 1
  const promptSections = []
  const routes = []
  const registeredTools = []
  const logs = []
  const teamModes = new Map()
  const teamPersisted = new Map()
  const teamCalls = []
  const teamControl = { failures: 0 }
  const delivered = []
  const renamedSessions = []
  const archivedSessions = []
  const logger = { warn: (message) => logs.push(message), info: () => {} }

  const emit = (name, ...args) => {
    for (const fn of [...(listeners.get(name) ?? [])]) fn(...args)
  }
  const on = (name, fn) => {
    if (!listeners.has(name)) listeners.set(name, [])
    listeners.get(name).push(fn)
    return () => {
      const list = listeners.get(name)
      const index = list.indexOf(fn)
      if (index >= 0) list.splice(index, 1)
    }
  }

  const goals = {
    get(agent) { return goalsByAgent.get(agent.id) },
    async create(agent, input) {
      const old = goalsByAgent.get(agent.id)
      if (old && old.phase !== 'complete') throw Object.assign(new Error('GOAL_ALREADY_EXISTS'), { code: 'GOAL_ALREADY_EXISTS' })
      const now = Date.now()
      const goal = {
        id: `goal-${nextGoal++}`,
        revision: 1,
        objective: input.objective,
        phase: 'active',
        activation: 'armed',
        maxGoalRounds: input.maxGoalRounds,
        roundsStarted: 0,
        createdAt: now,
        updatedAt: now,
      }
      goalsByAgent.set(agent.id, goal)
      emit('goal/changed', {
        agent,
        change: { operation: 'create', ref: { id: goal.id, revision: goal.revision }, goal: { ...goal } },
      })
      return { ...goal }
    },
    async edit(agent, ref, patch) {
      const goal = goalsByAgent.get(agent.id)
      if (!goal || goal.id !== ref.id || goal.revision !== ref.revision) throw new Error('GOAL_REVISION_CONFLICT')
      Object.assign(goal, patch)
      goal.revision += 1
      goal.updatedAt = Date.now()
      emit('goal/changed', {
        agent,
        change: { operation: 'edit', ref: { id: goal.id, revision: goal.revision }, goal: { ...goal } },
      })
      return { ...goal }
    },
    async pause(agent, ref) {
      const goal = goalsByAgent.get(agent.id)
      if (!ref || goal?.id !== ref.id || goal.revision !== ref.revision) throw new TypeError('native goal pause requires the current { id, revision } ref')
      if (!goal || goal.phase !== 'active') throw new Error('GOAL_NOT_ACTIVE')
      goal.phase = 'paused'
      goal.activation = 'disarmed'
      goal.revision += 1
      emit('goal/changed', {
        agent,
        change: { operation: 'pause', ref: { id: goal.id, revision: goal.revision }, goal: { ...goal } },
      })
      return { ...goal }
    },
    async resume(agent, ref) {
      const goal = goalsByAgent.get(agent.id)
      if (!ref || goal?.id !== ref.id || goal.revision !== ref.revision) throw new TypeError('native goal resume requires the current { id, revision } ref')
      if (!goal || goal.phase === 'complete') throw new Error('GOAL_NOT_RESUMABLE')
      if (goal.phase === 'active' && goal.activation === 'armed') throw new Error('GOAL_ALREADY_ARMED')
      if (goal.roundsStarted >= goal.maxGoalRounds) throw new Error('GOAL_ROUNDS_EXHAUSTED')
      goal.phase = 'active'
      goal.activation = 'armed'
      goal.revision += 1
      emit('goal/changed', {
        agent,
        change: { operation: 'resume', ref: { id: goal.id, revision: goal.revision }, goal: { ...goal } },
      })
      return { ...goal }
    },
    async complete(agent) {
      const goal = goalsByAgent.get(agent.id)
      goal.phase = 'complete'
      goal.activation = 'disarmed'
      goal.revision += 1
      emit('goal/changed', {
        agent,
        change: { operation: 'complete', ref: { id: goal.id, revision: goal.revision }, goal: { ...goal } },
      })
    },
    async block(agent, reason = 'test-blocker') {
      const goal = goalsByAgent.get(agent.id)
      goal.phase = 'blocked'
      goal.activation = 'disarmed'
      goal.blockedReason = { code: 'test', message: reason }
      goal.revision += 1
      emit('goal/changed', {
        agent,
        change: { operation: 'block', ref: { id: goal.id, revision: goal.revision }, goal: { ...goal } },
      })
    },
    disarm(agent) {
      const goal = goalsByAgent.get(agent.id)
      goal.activation = 'disarmed'
      goal.revision += 1
      emit('goal/changed', {
        agent,
        change: { operation: 'disarm', ref: { id: goal.id, revision: goal.revision }, goal: { ...goal } },
      })
    },
  }

  const agents = {
    map: new Map(),
    get(id) { return this.map.get(id) },
    list() { return [...this.map.values()] },
  }
  const addAgent = (id) => {
    const session = {
      id,
      seq: 0,
      events: [],
      // DSH's live Session exposes committed events through snapshotEvents().
      snapshotEvents(from = 0, to = this.seq) {
        return this.events.filter((event) => event.seq >= from && event.seq < to)
      },
      append(type, data) {
        const event = { seq: this.seq++, type, data }
        this.events.push(event)
        return event
      },
    }
    const agent = {
      id,
      session,
      async steer(message) { delivered.push({ agentId: id, message }) },
    }
    agents.map.set(id, agent)
    emit('agent/created', { agent })
    return agent
  }
  const systemPrompt = {
    getSectionOrder(name) { return name === 'TOOL_GOAL' ? 100 : 0 },
    section(section) {
      promptSections.push(section)
      return () => {
        const index = promptSections.indexOf(section)
        if (index >= 0) promptSections.splice(index, 1)
      }
    },
  }
  const webServer = {
    register(route) {
      routes.push(route)
      return () => {
        const index = routes.indexOf(route)
        if (index >= 0) routes.splice(index, 1)
      }
    },
  }
  const tools = {
    register(tool) {
      registeredTools.push(tool)
      return () => {
        const index = registeredTools.indexOf(tool)
        if (index >= 0) registeredTools.splice(index, 1)
      }
    },
  }
  const agentTeams = {
    isEnabled(agent) { return teamModes.get(agent.id) === true },
    async setEnabled(agent, enabled) {
      teamCalls.push({ sessionId: agent.id, enabled })
      // Mirror native Agent Teams: the in-memory selection and session event
      // are recorded first; flush persistence happens afterwards and can fail.
      if ((teamModes.get(agent.id) === true) !== enabled) {
        teamModes.set(agent.id, enabled)
        const event = { seq: agent.session.seq++, type: 'team/mode', data: { enabled } }
        agent.session.events.push(event)
        emit('session/event', agent.session, event)
      }
      if (teamControl.failures > 0) {
        teamControl.failures -= 1
        throw new Error('native team persistence failed')
      }
      teamPersisted.set(agent.id, enabled)
    },
  }
  const sessionTitle = {
    async rename(session, title) {
      renamedSessions.push({ id: session.id, title })
      session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
    },
  }
  const workspaceRegistry = {
    async archiveSession(id, options = {}) {
      archivedSessions.push({ id, ...options })
    },
  }
  const optionalServices = new Map([['sessionTitle', sessionTitle], ['workspaceRegistry', workspaceRegistry]])
  const ctx = {
    agents, goals, agentTeams, systemPrompt, webServer, tools, logger, on,
    get(name) { return optionalServices.get(name) },
    effect(setup) {
      const dispose = setup()
      return () => dispose?.()
    },
  }

  const addHuman = (agent, text) => {
    const event = { seq: agent.session.seq++, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } }
    agent.session.events.push(event)
    emit('session/event', agent.session, event)
  }
  const addRound = (agent, text = '<goal_round>continue</goal_round>') => {
    const event = { seq: agent.session.seq++, type: 'user/message', data: { source: { kind: 'goal', goalId: goals.get(agent)?.id }, content: text } }
    agent.session.events.push(event)
    emit('session/event', agent.session, event)
  }
  const endTurn = (agent, kind = 'completed') => {
    const event = { seq: agent.session.seq++, type: 'turn/end', data: { reason: kind === 'aborted' ? { kind, reason: { kind: 'user' } } : { kind } } }
    agent.session.events.push(event)
    emit('session/event', agent.session, event)
  }

  return { ctx, emit, goals, goalsByAgent, agents, addAgent, addHuman, addRound, endTurn, promptSections, routes, registeredTools, logs, teamModes, teamPersisted, teamCalls, teamControl, delivered, renamedSessions, archivedSessions, sessionTitle, workspaceRegistry }
}

async function makeService(t, options = {}, sharedHarness) {
  const h = sharedHarness ?? makeHarness()
  const stateDir = options.stateDir ?? await mkdtemp(join(tmpdir(), 'dsh-continuous-test-'))
  const service = new ContinuousModeService(h.ctx, {
    ...(options.autoEnable === undefined ? { autoEnable: true } : {}),
    ...options,
    stateDir,
  })
  if (options.start !== false) {
    service.start()
    await service.ready
  }
  t.after(async () => {
    service.dispose()
    // Team restoration and state writes can finish on a later microtask.
    await flush(service).catch(() => {})
    if (!options.keepDir) await rm(stateDir, { recursive: true, force: true })
  })
  return { ...h, service, stateDir }
}

// A controllable fake for the native agents.create() factory. Each reviewer is
// a genuinely separate handle/session, so tests can verify fresh context,
// retries, pending verdicts, cancellation and disposal without calling an LLM.
function attachReviewFactory(h) {
  const reviewers = []
  let nextCreatedAt = 1760000000000
  h.agents.create = async (options) => {
    const index = reviewers.length
    const session = {
      id: options.sessionId,
      seq: 0,
      header: {
        id: options.sessionId,
        cwd: options.meta.cwd,
        createdAt: nextCreatedAt++,
        origin: 'subagent',
        delegationDepth: 1,
      },
      events: [],
      snapshotEvents() { return this.events },
      append(type, data) {
        const event = { seq: this.seq++, type, data }
        this.events.push(event)
        return event
      },
    }
    let resolveIdle = () => {}
    let idle = Promise.resolve()
    const record = {
      options,
      session,
      messages: [],
      disposed: false,
      finished: true,
      turns: 0,
      restrictions: [],
      finish(text) {
        if (record.finished) throw new Error('reviewer already finished')
        record.finished = true
        const turn = record.turns
        session.append('assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text }] } })
        session.append('turn/end', { turn, reason: { kind: 'completed' } })
        resolveIdle()
      },
      fail(kind = 'error', message = 'reviewer failed') {
        if (record.finished) throw new Error('reviewer already finished')
        record.finished = true
        session.append('turn/end', {
          turn: record.turns,
          reason: kind === 'error' ? { kind, error: { message } } : { kind, reason: { kind: 'disposed' } },
        })
        resolveIdle()
      },
      verdict(value) { record.finish(JSON.stringify(value)) },
    }
    const agent = {
      id: options.sessionId,
      session,
      status: 'idle',
      async followup(message) {
        record.messages.push(message)
        record.turns += 1
        record.finished = false
        agent.status = 'running'
        idle = new Promise((resolve) => { resolveIdle = () => { agent.status = 'idle'; resolve() } })
        session.append('turn/start', { turn: record.turns })
        await h.onReviewerFollowup?.(record, index, message)
      },
      whenIdle() { return idle },
      cancel(cause) {
        if (record.finished) return
        record.finished = true
        session.append('turn/end', { turn: record.turns, reason: { kind: 'cancelled', reason: cause } })
        resolveIdle()
      },
    }
    const restrictions = []
    if (options.setup) {
      await options.setup({
        get() { return undefined },
        tools: {
          restrict(filter) {
            restrictions.push(filter)
            return () => {}
          },
        },
      }, agent)
    }
    record.restrictions = restrictions
    const handle = {
      agent,
      disposed: false,
      async dispose() {
        record.disposed = true
        handle.disposed = true
        agent.status = 'disposed'
      },
    }
    record.handle = handle
    reviewers.push(record)
    h.onReviewerCreated?.(record)
    return handle
  }
  return reviewers
}

async function makeReviewService(t, onReviewerFollowup, options = {}) {
  const h = makeHarness()
  h.onReviewerFollowup = onReviewerFollowup
  const reviewers = attachReviewFactory(h)
  const result = await makeService(t, { reviewRetryDelayMs: 1, ...options }, h)
  return { ...result, reviewers }
}

async function waitFor(predicate, { timeoutMs = 500, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function makeHttpRequest(service, { method = 'GET', path, headers = {}, body }) {
  const request = {
    method,
    url: path,
    headers,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(body)
    },
  }
  let status = 0
  const response = {
    headers: {},
    writableEnded: false,
    destroyed: false,
    setHeader(key, value) { this.headers[key.toLowerCase()] = value },
    writeHead(code, values = {}) {
      status = code
      Object.assign(this.headers, values)
      return this
    },
    end(text = '') {
      this.body = text
      this.writableEnded = true
    },
  }
  await service.handleHttp(request, response)
  return { status, headers: response.headers, json: response.body ? JSON.parse(response.body) : null }
}

const PASS = {
  verdict: 'pass',
  summary: 'Inspected the delivered files and verified the acceptance criteria.',
  issues: [],
  evidence: ['README.md documents install/use; client.js contains the Canvas renderer; test suite passes.'],
}
const noticeText = (entry) => entry.message.content.map((part) => part.text ?? '').join('\n')

async function enabledWithGoal(t, onReviewerFollowup, options = {}) {
  const h = await makeReviewService(t, onReviewerFollowup, options)
  const agent = h.addAgent('s1')
  agent.session.header = { cwd: '/workspace/project-a', agentPreset: 'builder' }
  h.addHuman(agent, '把整个项目认真做完并验证。')
  await h.service.setEnabled('s1', true)
  await h.goals.create(agent, { objective: '交付一个经过验证的项目', maxGoalRounds: 12 })
  await waitFor(() => h.service.records.get('s1')?.goalId === 'goal-1', { label: 'model goal adopted' })
  return { ...h, agent }
}

test('blind-review gate fails closed when the native reviewer factory is unavailable', async (t) => {
  const h = makeHarness()
  const agent = h.addAgent('s1')
  const { service } = await makeService(t, { autoEnable: false }, h)
  await assert.rejects(service.setEnabled('s1', true), (error) => error.status === 503 && /native independent reviewer is unavailable/.test(error.message))
  assert.equal((await service.status('s1')).enabled, false)
  assert.equal(service.records.size, 0)
  await assert.rejects(service.enableAutomatically(agent, 'A long autonomous task'), /native independent reviewer is unavailable|automatic enabling/)
})

test('PASS closes only after a fresh, evidence-driven reviewer with sandboxed execution in a disposable workspace', async (t) => {
  let followups = 0
  let scratchExistedDuringReview = false
  const h = await enabledWithGoal(t, (rec) => {
    followups += 1
    scratchExistedDuringReview = existsSync(rec.options.meta.cwd)
    rec.verdict(PASS)
  })
  await h.goals.complete(h.agent)
  await waitFor(() => h.reviewers.length === 1, { label: 'fresh reviewer created' })
  await waitFor(async () => !(await h.service.status('s1')).enabled && followups === 1 && h.delivered.length === 1 && h.reviewers[0]?.disposed && h.archivedSessions.length === 1, { label: 'verified close and delivered report' })
  const reviewer = h.reviewers[0]
  assert.notEqual(reviewer.session, h.agent.session)
  assert.notEqual(reviewer.options.meta.cwd, '/workspace/project-a')
  assert.ok(reviewer.options.meta.cwd.startsWith(tmpdir()))
  assert.equal(scratchExistedDuringReview, true)
  assert.equal(existsSync(reviewer.options.meta.cwd), false)
  assert.equal(reviewer.options.meta.parentSession, 's1')
  assert.equal(reviewer.options.meta.origin, 'subagent')
  assert.equal(reviewer.options.meta.delegationDepth, 1)
  assert.equal(reviewer.options.agentOptions.subagentDepth, 1)
  assert.equal(reviewer.disposed, true)
  assert.equal(reviewer.restrictions.length, 1)
  assert.ok(reviewer.restrictions[0].deny.includes('write'))
  assert.ok(reviewer.restrictions[0].deny.includes('cua_run_code'))
  assert.ok(!reviewer.restrictions[0].deny.includes('pwsh'))
  assert.ok(!reviewer.restrictions[0].deny.includes('bash'))
  assert.ok(!reviewer.restrictions[0].deny.includes('run_code'))
  assert.deepEqual(
    reviewer.session.events.filter((event) => event.type === 'sandbox/mode' || event.type === 'approval/policy')
      .map((event) => [event.type, event.data.mode ?? event.data.policy, event.data.source]),
    [['sandbox/mode', 'read-only', 'delegation'], ['approval/policy', 'never', 'delegation']],
  )
  assert.deepEqual(
    reviewer.session.events.find((event) => event.type === 'subagent/descriptor')?.data,
    { version: 3, mode: 'one-shot', provider: 'continuous-mode', label: '独立质量复核' },
  )
  assert.deepEqual(h.renamedSessions, [{ id: reviewer.session.id, title: '独立质量复核' }])
  assert.equal(reviewer.session.events.find((event) => event.type === 'session/title')?.data?.source?.kind, 'user')
  assert.deepEqual(
    h.agent.session.events.filter((event) => event.type === 'subagent/catalog').map((event) => event.data),
    [{ version: 1, childId: reviewer.session.id, childCreatedAt: reviewer.session.header.createdAt, mode: 'one-shot', label: '独立质量复核' }],
  )
  assert.ok(h.agent.session.events.findIndex((event) => event.type === 'subagent/catalog') <
    reviewer.session.events.findIndex((event) => event.type === 'turn/start'))
  assert.deepEqual(h.archivedSessions, [{ id: reviewer.session.id, stopActivity: true }])
  assert.ok(reviewer.messages.length === 1)
  assert.ok(reviewer.session.events.indexOf(reviewer.session.events.find((event) => event.type === 'turn/start')) >
    reviewer.session.events.findIndex((event) => event.type === 'approval/policy'))
  const prompt = JSON.stringify(reviewer.messages[0])
  assert.match(prompt, /fresh-context quality reviewer/)
  assert.match(prompt, /ISOLATED VERIFICATION WORKSPACE/)
  assert.match(prompt, /read-only sandbox mode with approvals disabled/)
  assert.match(prompt, /non-mutating checks/)
  assert.doesNotMatch(prompt, /write temporary probes|copied fixtures/i)
  assert.match(prompt, /improvements/)
  assert.match(prompt, /innovations/)
  assert.match(prompt, /NEVER block PASS/)
  assert.match(prompt, /\/workspace\/project-a/)
  const stopped = await h.service.status('s1')
  assert.equal(stopped.enabled, false)
  assert.equal(stopped.lastStop.reason, 'verified-pass')
  assert.equal(h.delivered.length, 1)
  assert.equal(h.delivered[0].agentId, 's1')
  assert.equal(h.delivered[0].message.role, 'user')
  assert.match(noticeText(h.delivered[0]), /独立复核.*通过/)
  assert.match(noticeText(h.delivered[0]), /Inspected the delivered files and verified the acceptance criteria/)
  assert.match(noticeText(h.delivered[0]), /README\.md documents install\/use/)
})

test('PASS carries normalized non-blocking improvements and innovations without opening rework', async (t) => {
  const advisoryPass = {
    ...PASS,
    improvements: [
      { title: '收紧键盘焦点环', why: '截图中焦点不够醒目', benefit: '键盘用户更容易定位', approach: '使用 :focus-visible 提高对比度', risk: '低；仅样式调整' },
      '补充中文安装示例',
    ],
    innovations: [
      { title: '命令面板快捷入口', idea: '为持续模式加入可搜索的命令项', benefit: '熟练用户无需展开菜单', approach: '复用现有控制 API 注册命令', risk: '中；需要额外交互测试' },
    ],
  }
  const h = await enabledWithGoal(t, (rec) => rec.verdict(advisoryPass))
  await h.goals.complete(h.agent)
  await waitFor(async () => !(await h.service.status('s1')).enabled && h.reviewers.length === 1 && h.delivered.length === 1 && h.reviewers[0].disposed && h.archivedSessions.length === 1, { label: 'advisory PASS closes and delivers its report' })
  const status = await h.service.status('s1')
  assert.equal(status.lastStop.reason, 'verified-pass')
  assert.equal(h.reviewers.length, 1)
  assert.deepEqual(status.review.improvements, [
    {
      title: '收紧键盘焦点环', why: '截图中焦点不够醒目', benefit: '键盘用户更容易定位',
      approach: '使用 :focus-visible 提高对比度', risk: '低；仅样式调整',
    },
    { title: '补充中文安装示例', why: '', benefit: '', approach: '', risk: '' },
  ])
  assert.deepEqual(status.review.innovations, [
    {
      title: '命令面板快捷入口', idea: '为持续模式加入可搜索的命令项', benefit: '熟练用户无需展开菜单',
      approach: '复用现有控制 API 注册命令', risk: '中；需要额外交互测试',
    },
  ])
  assert.equal(h.delivered.length, 1)
  const advisoryNotice = noticeText(h.delivered[0])
  assert.match(advisoryNotice, /收紧键盘焦点环/)
  assert.match(advisoryNotice, /命令面板快捷入口/)
  assert.match(advisoryNotice, /可选|不阻塞/)
})

test('REVISE passes optional ideas to the rework agent without turning them into required defects', async (t) => {
  const ideas = {
    improvements: [{ title: '统一按钮文案', why: '两处术语不一致', benefit: '降低理解成本', approach: '统一为持续模式', risk: '低' }],
    innovations: [{ title: '语音切换', idea: '用语音指令切换持续模式', benefit: '解放双手', approach: '复用语音入口', risk: '中' }],
  }
  const h = await enabledWithGoal(t, (rec, index) => {
    if (index === 0) rec.verdict({ verdict: 'revise', summary: '缺一个边界测试', issues: ['补齐取消路径测试'], evidence: ['复核了当前测试清单'], ...ideas })
    else rec.verdict(PASS)
  })
  await h.goals.complete(h.agent)
  await waitFor(() => h.reviewers.length === 1 && h.goals.get(h.agent).objective.startsWith('复核整改：'), { label: 'rework with ideas created' })
  const objective = h.goals.get(h.agent).objective
  assert.match(objective, /补齐取消路径测试/)
  assert.match(objective, /可选改进与创新建议/)
  assert.match(objective, /不是本次未通过的必需缺陷/)
  assert.match(objective, /统一按钮文案/)
  assert.match(objective, /语音切换/)
  assert.equal((await h.service.status('s1')).review.improvements[0].title, '统一按钮文案')
  assert.equal(h.delivered.length, 0)
  await h.goals.complete(h.agent)
  await waitFor(async () => !(await h.service.status('s1')).enabled && h.reviewers.length === 2 && h.delivered.length === 1, { label: 'fresh reviewer closes after rework and delivers its report' })
  assert.equal((await h.service.status('s1')).lastStop.reason, 'verified-pass')
  assert.equal(h.delivered.length, 1)
})

test('reviewer fails closed before prompting if rc4 setup cannot record its descriptor and read-only policy', async (t) => {
  let followups = 0
  let createAttempts = 0
  const workspaces = []
  const h = await enabledWithGoal(t, (rec) => { followups += 1; rec.verdict(PASS) }, { maxReviewFailures: 2 })
  h.agents.create = async (options) => {
    createAttempts += 1
    workspaces.push(options.meta.cwd)
    const session = {
      id: options.sessionId,
      header: { id: options.sessionId, createdAt: Date.now() },
      // An unpublished setup failure must prevent the reviewer from ever
      // receiving the prompt. Nothing is returned as a live handle.
      append() { throw new Error('policy append refused') },
    }
    await options.setup({ tools: { restrict() {} } }, { id: options.sessionId, session })
    throw new Error('unreachable')
  }
  await h.goals.complete(h.agent)
  await waitFor(async () => !(await h.service.status('s1')).enabled && createAttempts === 2 && h.delivered.length === 1, { label: 'unconfined reviewer rejected and fallback reported', timeoutMs: 1500 })
  assert.equal(followups, 0)
  assert.equal((await h.service.status('s1')).lastStop.reason, 'review-unavailable')
  assert.match(h.logs.join('\n'), /policy append refused/)
  assert.equal(h.delivered.length, 1)
  assert.match(noticeText(h.delivered[0]), /独立复核.*(?:不可用|未完成)/)
  assert.match(noticeText(h.delivered[0]), /持续模式已关闭|连续模式也已关闭/)
  assert.equal(h.reviewers.length, 0)
  assert.equal(h.renamedSessions.length, 0)
  assert.equal(h.agent.session.events.filter((event) => event.type === 'subagent/catalog').length, 0)
  assert.equal(workspaces.length, 2)
  for (const workspace of workspaces) assert.equal(existsSync(workspace), false)
})

test('PASS without non-blank evidence is never accepted; reviewer failures exhaust safely', async (t) => {
  const h = await enabledWithGoal(t, (rec) => rec.verdict({ verdict: 'pass', summary: 'trust me', issues: [], evidence: ['   '] }), { maxReviewFailures: 2 })
  await h.goals.complete(h.agent)
  await waitFor(async () => !(await h.service.status('s1')).enabled && h.reviewers.length === 1 && h.reviewers[0].turns === 2 && h.reviewers[0].disposed && h.archivedSessions.length === 1, { label: 'unverified result closed safely', timeoutMs: 1500 })
  const status = await h.service.status('s1')
  assert.equal(status.lastStop.reason, 'review-unavailable')
  assert.match(h.logs.join('\n'), /no valid JSON verdict/i)
  const reviewer = h.reviewers[0]
  assert.equal(reviewer.messages.length, 2)
  assert.match(JSON.stringify(reviewer.messages[1]), /RETRY INSTRUCTION/)
  assert.equal(reviewer.disposed, true)
  assert.deepEqual(h.archivedSessions, [{ id: reviewer.session.id, stopActivity: true }])
  assert.equal(h.agent.session.events.filter((event) => event.type === 'subagent/catalog').length, 1)
  assert.equal(existsSync(reviewer.options.meta.cwd), false)
})

test('an early PASS JSON followed by reviewer error or internal cancellation is rejected', async (t) => {
  let index = 0
  const h = await enabledWithGoal(t, (rec) => {
    rec.session.events.push({ seq: rec.session.events.length, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: JSON.stringify(PASS) }] } } })
    if (index++ === 0) rec.fail('error', 'model transport exploded')
    else rec.fail('cancelled')
  }, { maxReviewFailures: 2 })
  await h.goals.complete(h.agent)
  await waitFor(async () => !(await h.service.status('s1')).enabled && h.reviewers.length === 1 && h.reviewers[0].turns === 2 && h.reviewers[0].disposed && h.archivedSessions.length === 1, { label: 'both abnormal runs rejected', timeoutMs: 1500 })
  assert.equal((await h.service.status('s1')).lastStop.reason, 'review-unavailable')
  assert.equal(h.reviewers[0].messages.length, 2)
  assert.equal(h.agent.session.events.filter((event) => event.type === 'subagent/catalog').length, 1)
  assert.equal(h.archivedSessions.length, 1)
})

test('REVISE creates a separate rework goal with findings; only a subsequent fresh PASS closes', async (t) => {
  const h = await enabledWithGoal(t, (rec, index) => {
    if (index === 0) rec.verdict({ verdict: 'revise', summary: '缺少失败路径的回归测试', issues: ['补充失败路径回归测试'], evidence: ['reviewed tests/'] })
    else rec.verdict(PASS)
  })
  await h.goals.complete(h.agent)
  await waitFor(async () => h.reviewers.length === 1 && h.goals.get(h.agent).objective.includes('复核整改'), { label: 'rework goal created' })
  assert.equal((await h.service.status('s1')).enabled, true)
  assert.equal(h.goals.get(h.agent).phase, 'active')
  assert.match(h.goals.get(h.agent).objective, /补充失败路径回归测试/)
  await h.goals.complete(h.agent)
  await waitFor(async () => !(await h.service.status('s1')).enabled && h.reviewers.length === 2 && h.delivered.length === 1, { label: 'fresh reviewer verifies rework' })
  assert.equal((await h.service.status('s1')).lastStop.reason, 'verified-pass')
  assert.notEqual(h.reviewers[0].session, h.reviewers[1].session)
})

test('a persisted REVISE intent without its draft closes safely after restart instead of re-reviewing old work', async (t) => {
  const h = makeHarness()
  const reviewers = attachReviewFactory(h)
  const stateDir = await mkdtemp(join(tmpdir(), 'dsh-cm-legacy-'))
  await writeFile(join(stateDir, 'state.json'), JSON.stringify({
    version: 1,
    sessions: { s1: { goalId: 'goal-1', phase: 'work', reviewMode: true, iteration: 1, reworkDigest: 'a'.repeat(32) } },
  }))
  const agent = h.addAgent('s1')
  await h.goals.create(agent, { objective: '旧的已完成工作', maxGoalRounds: 10 })
  const service = new ContinuousModeService(h.ctx, { stateDir, autoEnable: false, reviewRetryDelayMs: 1 })
  service.start()
  t.after(async () => { service.dispose(); await flush(service).catch(() => {}); await rm(stateDir, { recursive: true, force: true }) })
  await service.ready
  await h.goals.complete(agent)
  await waitFor(async () => (await service.status('s1')).lastStop?.reason === 'rework-recovery-required', { label: 'recovery stop' })
  assert.equal(reviewers.length, 0)
  assert.equal((await service.status('s1')).enabled, false)
})

test('legacy on-disk records without reviewMode are upgraded and cannot bypass independent review', async (t) => {
  const h = makeHarness()
  const stateDir = await mkdtemp(join(tmpdir(), 'dsh-cm-upgrade-'))
  await writeFile(join(stateDir, 'state.json'), JSON.stringify({ version: 1, sessions: { s1: { goalId: 'goal-1', phase: 'work' } } }))
  h.onReviewerFollowup = (rec) => rec.verdict(PASS)
  const reviewers = attachReviewFactory(h)
  const agent = h.addAgent('s1')
  await h.goals.create(agent, { objective: '旧记录对应的工作', maxGoalRounds: 10 })
  const service = new ContinuousModeService(h.ctx, { stateDir, autoEnable: false, reviewRetryDelayMs: 1 })
  service.start()
  t.after(async () => { service.dispose(); await flush(service).catch(() => {}); await rm(stateDir, { recursive: true, force: true }) })
  await service.ready
  await h.goals.complete(agent)
  await waitFor(async () => !(await service.status('s1')).enabled && reviewers.length === 1, { label: 'upgraded record reaches fresh reviewer' })
  assert.equal((await service.status('s1')).lastStop.reason, 'verified-pass')
})

test('user feedback arriving before/while launch keeps reviewDirty, turning PASS into a rework cycle', async (t) => {
  const h = await makeReviewService(t, (rec) => rec.verdict(PASS))
  const agent = h.addAgent('s1')
  const goal = await h.goals.create(agent, { objective: '初始目标', maxGoalRounds: 10 })
  h.goals.get(agent).phase = 'complete'
  h.goals.get(agent).activation = 'disarmed'
  const rec = { phase: 'audit', reviewMode: true, goalId: goal.id, startedAt: Date.now(), iteration: 0, roundsBanked: 0, reviewDirty: true }
  h.service.records.set('s1', rec)
  h.service.launchBlindReview(agent, rec, goal)
  await waitFor(() => h.reviewers.length === 1 && h.goals.get(agent).phase === 'active' && h.goals.get(agent).objective.includes('用户在独立复核进行期间'), { label: 'dirty PASS triggers rework' })
  assert.equal((await h.service.status('s1')).enabled, true)
  assert.equal(rec.iteration, 1)
  assert.equal(h.reviewers[0].disposed, true)
})

test('repeated rework goal creation failures back off and terminate instead of retrying forever', async (t) => {
  const h = await enabledWithGoal(t, (rec) => rec.verdict({ verdict: 'revise', summary: '继续修改', issues: ['修正细节'], evidence: ['checked file'] }), { reviewRetryDelayMs: 1 })
  h.goals.create = async () => { throw new Error('simulated persistent create failure') }
  await h.goals.complete(h.agent)
  await waitFor(async () => (await h.service.status('s1')).lastStop?.reason === 'rework-create-failed', { label: 'bounded retry exhaustion', timeoutMs: 3000 })
  const status = await h.service.status('s1')
  assert.equal(status.enabled, false)
  assert.match(status.lastStop.detail ?? '', /simulated persistent create failure/)
  const failures = h.logs.filter((line) => /创建新一轮工作 Goal 失败/.test(line))
  assert.equal(failures.length, 8)
})

test('reviewer creation timeout closes safely and a late handle is disposed', async (t) => {
  const h = await enabledWithGoal(t, () => {}, { maxReviewFailures: 1, reviewTimeoutMs: 60 })
  let release
  const late = { disposed: false, async dispose() { this.disposed = true } }
  h.agents.create = () => new Promise((resolve) => { release = resolve })
  await h.goals.complete(h.agent)
  await waitFor(async () => (await h.service.status('s1')).lastStop?.reason === 'review-unavailable', { label: 'creation timeout', timeoutMs: 1500 })
  assert.equal(typeof release, 'function')
  release(late)
  await waitFor(() => late.disposed === true, { label: 'late reviewer disposed' })
})

test('turning OFF during a hanging reviewer creation returns immediately and disposes it when it arrives', async (t) => {
  const h = await enabledWithGoal(t, () => {})
  let release
  const late = { disposed: false, async dispose() { this.disposed = true } }
  h.agents.create = () => new Promise((resolve) => { release = resolve })
  await h.goals.complete(h.agent)
  await waitFor(async () => (await h.service.status('s1')).reviewing === true, { label: 'review waiting on create' })
  const off = await h.service.setEnabled('s1', false)
  assert.equal(off.enabled, false)
  release(late)
  await waitFor(() => late.disposed === true, { label: 'late handle disposed after OFF' })
  assert.equal(h.delivered.length, 0)
})

test('status reports companion dependency missing, outdated, incompatible and ready states', async (t) => {
  const companionDir = await mkdtemp(join(tmpdir(), 'dsh-companion-test-'))
  t.after(() => rm(companionDir, { recursive: true, force: true }))
  const h = await makeReviewService(t, () => {}, { companionDir, companionCacheMs: 0 })
  assert.equal((await h.service.status('s1')).companion.status, 'missing')
  const pkgDir = join(companionDir, 'node_modules', 'dsh-task-reliability')
  await mkdir(join(pkgDir, 'lib'), { recursive: true })
  await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name: 'dsh-task-reliability', version: '0.4.14' }))
  assert.equal((await h.service.status('s1')).companion.status, 'outdated')
  await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name: 'dsh-task-reliability', version: '0.4.17' }))
  await writeFile(join(pkgDir, 'lib', 'verify.js'), 'agent.steer(userMessage(DIRECT_CONTINUE_TEXT(draft)))')
  await writeFile(join(pkgDir, 'lib', 'events.js'), 'const legacy = true')
  assert.equal((await h.service.status('s1')).companion.status, 'incompatible')
  await writeFile(join(pkgDir, 'lib', 'events.js'), 'function autoTaskBelongsToGoal() { return true }; continuousModeOwnsSession')
  await writeFile(join(pkgDir, 'lib', 'goal-guard.js'), 'function continuousModeOwnsSession() { return false }')
  const ok = (await h.service.status('s1')).companion
  assert.equal(ok.status, 'ok')
  assert.equal(ok.compatible, true)
  assert.equal(ok.version, '0.4.17')
})

test('pause keeps the switch ON and resume re-arms the same native goal through control API', async (t) => {
  const h = await enabledWithGoal(t, () => {})
  const headers = { 'content-type': 'application/json', 'x-continuous-mode': 'control' }
  const denied = await makeHttpRequest(h.service, { method: 'POST', path: '/continuous-mode/api-v2/control', body: JSON.stringify({ sessionId: 's1', action: 'pause' }) })
  assert.equal(denied.status, 403)
  const paused = await makeHttpRequest(h.service, { method: 'POST', path: '/continuous-mode/api-v2/control', headers, body: JSON.stringify({ sessionId: 's1', action: 'pause' }) })
  assert.equal(paused.status, 200)
  assert.equal(paused.json.state.enabled, true)
  assert.equal(paused.json.state.paused, true)
  assert.equal(h.goals.get(h.agent).phase, 'paused')
  await flush(h.service)
  assert.equal(h.service.records.has('s1'), true)
  const resumed = await h.service.control('s1', 'resume')
  assert.equal(resumed.enabled, true)
  assert.equal(resumed.paused, false)
  assert.equal(h.goals.get(h.agent).phase, 'active')
  assert.equal(h.goals.get(h.agent).activation, 'armed')
})

test('status exposes structured independent review verdict, issues and evidence', async (t) => {
  const revise = { verdict: 'revise', summary: '发现一处回归', issues: ['补齐边界测试'], evidence: ['tests/edge.test.mjs missing'] }
  const h = await enabledWithGoal(t, (rec, index) => rec.verdict(index === 0 ? revise : PASS), { reviewRetryDelayMs: 1 })
  await h.goals.complete(h.agent)
  await waitFor(async () => (await h.service.status('s1')).review?.outcome === 'revise', { label: 'revision verdict visible' })
  let state = await h.service.status('s1')
  assert.equal(state.enabled, true)
  assert.deepEqual(state.review.issues, ['补齐边界测试'])
  assert.deepEqual(state.review.evidence, ['tests/edge.test.mjs missing'])
  await waitFor(() => h.service.records.get('s1') && h.goals.get(h.agent)?.objective?.startsWith('复核整改：'), { label: 'rework goal created' })
  await h.goals.complete(h.agent)
  await waitFor(async () => !(await h.service.status('s1')).enabled && h.delivered.length === 1, { label: 'second review pass closes' })
  state = await h.service.status('s1')
  assert.equal(state.lastStop.reason, 'verified-pass')
  assert.equal(state.review.outcome, 'pass')
  assert.equal(state.review.evidence.length, 1)
})

test('a blocked independent review is delivered to the parent so it can report the unresolved condition', async (t) => {
  const blocked = {
    verdict: 'blocked',
    summary: '缺少私有证书，无法验证真实签名链路。',
    issues: [],
    evidence: ['检查了工作区和测试夹具，没有可用证书。'],
  }
  const h = await enabledWithGoal(t, (rec) => rec.verdict(blocked))
  await h.goals.complete(h.agent)
  await waitFor(async () => h.delivered.length === 1 && (await h.service.status('s1')).lastStop?.reason === 'review-blocked', { label: 'blocked report delivered' })
  const notice = noticeText(h.delivered[0])
  assert.match(notice, /受阻|阻塞/)
  assert.match(notice, /缺少私有证书/)
  assert.match(notice, /检查了工作区和测试夹具/)
  assert.match(notice, /持续模式已关闭|连续模式也已关闭/)
  assert.equal((await h.service.status('s1')).enabled, false)
})

test('an exhausted rework budget delivers the final unresolved review to the parent exactly once', async (t) => {
  const revise = {
    verdict: 'revise',
    summary: '仍缺少取消路径的回归验证。',
    issues: ['补齐取消路径的回归测试'],
    evidence: ['复核了最新测试清单，仍未覆盖取消。'],
  }
  const h = await enabledWithGoal(t, (rec) => rec.verdict(revise), { maxIterations: 1 })
  await h.goals.complete(h.agent)
  await waitFor(() => h.reviewers.length === 1 && h.goals.get(h.agent)?.objective?.startsWith('复核整改：'), { label: 'first revision starts rework' })
  assert.equal(h.delivered.length, 0)
  await h.goals.complete(h.agent)
  await waitFor(async () => h.delivered.length === 1 && (await h.service.status('s1')).lastStop?.reason === 'iteration-budget', { label: 'budget-stop report delivered' })
  const notice = noticeText(h.delivered[0])
  assert.match(notice, /整改上限/)
  assert.match(notice, /仍缺少取消路径的回归验证/)
  assert.match(notice, /补齐取消路径的回归测试/)
  assert.match(notice, /持续模式已关闭|连续模式也已关闭/)
  assert.equal((await h.service.status('s1')).enabled, false)
  await flush(h.service)
  assert.equal(h.delivered.length, 1)
})
