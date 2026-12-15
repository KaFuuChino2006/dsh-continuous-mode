import assert from 'node:assert/strict'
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
    }
    const agent = { id, session }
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
  const ctx = {
    agents, goals, agentTeams, systemPrompt, webServer, tools, logger, on,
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

  return { ctx, emit, goals, goalsByAgent, agents, addAgent, addHuman, addRound, endTurn, promptSections, routes, registeredTools, logs, teamModes, teamPersisted, teamCalls, teamControl }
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
  h.agents.create = async (options) => {
    const session = {
      id: options.sessionId,
      events: [],
      snapshotEvents() { return this.events },
    }
    let resolveIdle
    const idle = new Promise((resolve) => { resolveIdle = resolve })
    const record = {
      options,
      session,
      messages: [],
      disposed: false,
      finished: false,
      restrictions: [],
      finish(text) {
        if (record.finished) throw new Error('reviewer already finished')
        record.finished = true
        session.events.push({
          seq: session.events.length,
          type: 'assistant/message',
          data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
        })
        session.events.push({ seq: session.events.length, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
        resolveIdle()
      },
      fail(kind = 'error', message = 'reviewer failed') {
        if (record.finished) throw new Error('reviewer already finished')
        record.finished = true
        session.events.push({
          seq: session.events.length,
          type: 'turn/end',
          data: { turn: 1, reason: kind === 'error' ? { kind, error: { message } } : { kind, reason: { kind: 'disposed' } } },
        })
        resolveIdle()
      },
      verdict(value) { record.finish(JSON.stringify(value)) },
    }
    const agent = {
      id: options.sessionId,
      session,
      async followup(message) {
        record.messages.push(message)
        session.events.push({ seq: session.events.length, type: 'turn/start', data: { turn: 1 } })
        await h.onReviewerFollowup?.(record, reviewers.length - 1, message)
      },
      whenIdle() { return idle },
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
      })
    }
    record.restrictions = restrictions
    const handle = {
      agent,
      disposed: false,
      async dispose() {
        record.disposed = true
        handle.disposed = true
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

test('PASS closes only after a fresh, isolated, read-only reviewer with evidence; cwd and restrictions are preserved', async (t) => {
  let followups = 0
  const h = await enabledWithGoal(t, (rec) => { followups += 1; rec.verdict(PASS) })
  await h.goals.complete(h.agent)
  await waitFor(() => h.reviewers.length === 1, { label: 'fresh reviewer created' })
  await waitFor(async () => !(await h.service.status('s1')).enabled && followups === 1, { label: 'verified close' })
  const reviewer = h.reviewers[0]
  assert.notEqual(reviewer.session, h.agent.session)
  assert.equal(reviewer.options.meta.cwd, '/workspace/project-a')
  assert.equal(reviewer.options.meta.parentSession, 's1')
  assert.equal(reviewer.options.meta.origin, 'subagent')
  assert.equal(reviewer.options.meta.delegationDepth, 1)
  assert.equal(reviewer.options.agentOptions.subagentDepth, 1)
  assert.equal(reviewer.disposed, true)
  assert.equal(reviewer.restrictions.length, 1)
  assert.ok(reviewer.restrictions[0].deny.includes('write'))
  assert.ok(reviewer.restrictions[0].deny.includes('pwsh'))
  assert.ok(!reviewer.restrictions[0].deny.includes('run_code'))
  assert.match(JSON.stringify(reviewer.messages[0]), /独立|只读|evidence|PASS/)
  const stopped = await h.service.status('s1')
  assert.equal(stopped.enabled, false)
  assert.equal(stopped.lastStop.reason, 'verified-pass')
})

test('PASS without non-blank evidence is never accepted; reviewer failures exhaust safely', async (t) => {
  const h = await enabledWithGoal(t, (rec) => rec.verdict({ verdict: 'pass', summary: 'trust me', issues: [], evidence: ['   '] }), { maxReviewFailures: 2 })
  await h.goals.complete(h.agent)
  await waitFor(async () => !(await h.service.status('s1')).enabled && h.reviewers.length === 2, { label: 'unverified result closed safely', timeoutMs: 1000 })
  const status = await h.service.status('s1')
  assert.equal(status.lastStop.reason, 'review-unavailable')
  assert.match(h.logs.join('\n'), /no valid JSON verdict/i)
})

test('an early PASS JSON followed by reviewer error or internal cancellation is rejected', async (t) => {
  let index = 0
  const h = await enabledWithGoal(t, (rec) => {
    rec.session.events.push({ seq: rec.session.events.length, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: JSON.stringify(PASS) }] } } })
    if (index++ === 0) rec.fail('error', 'model transport exploded')
    else rec.fail('cancelled')
  }, { maxReviewFailures: 2 })
  await h.goals.complete(h.agent)
  await waitFor(async () => !(await h.service.status('s1')).enabled && h.reviewers.length === 2, { label: 'both abnormal runs rejected', timeoutMs: 1200 })
  assert.equal((await h.service.status('s1')).lastStop.reason, 'review-unavailable')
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
  await waitFor(async () => !(await h.service.status('s1')).enabled && h.reviewers.length === 2, { label: 'fresh reviewer verifies rework' })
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
  await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name: 'dsh-task-reliability', version: '0.4.15' }))
  await writeFile(join(pkgDir, 'lib', 'verify.js'), 'agent.steer(userMessage(DIRECT_CONTINUE_TEXT(draft)))')
  await writeFile(join(pkgDir, 'lib', 'events.js'), 'const legacy = true')
  assert.equal((await h.service.status('s1')).companion.status, 'incompatible')
  await writeFile(join(pkgDir, 'lib', 'events.js'), 'function autoTaskBelongsToGoal() { return true }')
  const ok = (await h.service.status('s1')).companion
  assert.equal(ok.status, 'ok')
  assert.equal(ok.compatible, true)
  assert.equal(ok.version, '0.4.15')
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
  await waitFor(async () => !(await h.service.status('s1')).enabled, { label: 'second review pass closes' })
  state = await h.service.status('s1')
  assert.equal(state.lastStop.reason, 'verified-pass')
  assert.equal(state.review.outcome, 'pass')
  assert.equal(state.review.evidence.length, 1)
})
