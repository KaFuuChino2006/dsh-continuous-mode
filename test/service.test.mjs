import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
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

test('ON arms the switch without inventing goals from human messages; the model-authored goal is adopted', async (t) => {
  const { service, addAgent, addHuman, goals, promptSections, stateDir } = await makeService(t)
  const agent = addAgent('s1')
  let state = await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(state.enabled, true)
  assert.equal(state.waiting, true)
  assert.equal(state.goal, null)
  assert.equal(goals.get(agent), undefined)

  const section = promptSections.find((item) => item.name === 'continuous-mode:policy')
  assert.ok(section)
  assert.equal(section.order, 101)
  assert.match(section.text({ agent }), /autonomous objective setup/i)
  assert.match(section.text({ agent }), /author the goal yourself/i)
  assert.match(section.text({ agent }), /create_goal/i)
  assert.match(section.text({ agent }), /do not turn an aside or clarification into a goal/i)
  assert.match(section.text({ agent }), /casual conversation.*leave Persistent mode ON, waiting/i)
  assert.match(section.text({ agent }), /update_goal/i)
  assert.match(section.text({ agent }), /Native Agent Teams collaboration is part of Persistent mode/)
  assert.match(section.text({ agent }), /shared team task board/)
  assert.match(section.text({ agent }), /fresh-context subagents/)
  assert.match(section.text({ agent: { id: 'other' } }), /available on demand \(currently OFF\)/i)

  addHuman(agent, 'Build the whole feature')
  addHuman(agent, 'Also make the result feel especially polished')
  await flush(service)
  assert.equal(goals.get(agent), undefined, 'human sentences never become goals by themselves')
  assert.equal((await service.status('s1')).waiting, true)

  const created = await goals.create(agent, {
    objective: 'Ship a complete, verified feature with a polished interface',
    maxGoalRounds: 128,
  })
  await flush(service)
  state = await service.status('s1')
  assert.equal(state.enabled, true)
  assert.equal(state.waiting, false)
  assert.equal(state.goal.id, created.id)
  assert.equal(goals.get(agent).objective, 'Ship a complete, verified feature with a polished interface')
  assert.match(section.text({ agent }), /deep work phase/i)

  const disk = await readFile(join(stateDir, 'state.json'), 'utf8')
  assert.deepEqual(JSON.parse(disk).sessions, { s1: { goalId: created.id, teamRestore: true } })
  assert.equal(disk.includes('polished interface'), false)
})

test('model edits are the only objective changes; human feedback and generated rounds leave the goal alone', async (t) => {
  const { service, addAgent, addHuman, addRound, goals, endTurn } = await makeService(t)
  const agent = addAgent('s1')
  await service.setEnabled('s1', true)
  await flush(service)
  const original = await goals.create(agent, { objective: 'First version of the project', maxGoalRounds: 128 })
  await flush(service)

  addHuman(agent, 'This button feels a little too sharp; please soften it')
  addHuman(agent, 'Can you make the icon slightly smaller?')
  addRound(agent)
  endTurn(agent)
  await flush(service)
  assert.equal(goals.get(agent).id, original.id)
  assert.equal(goals.get(agent).objective, 'First version of the project')
  assert.equal((await service.status('s1')).phase, 'work')

  await goals.edit(agent, { id: original.id, revision: goals.get(agent).revision }, {
    objective: 'Redesign the project as a polished, accessible product',
  })
  await flush(service)
  assert.equal(goals.get(agent).id, original.id)
  assert.equal(goals.get(agent).objective, 'Redesign the project as a polished, accessible product')
  assert.equal(goals.get(agent).activation, 'armed')
  assert.equal(service.records.has('s1'), true)
})

test('turning OFF pauses the managed active goal and stays OFF', async (t) => {
  const { service, addAgent, goals, endTurn } = await makeService(t)
  const agent = addAgent('s1')
  await service.setEnabled('s1', true)
  await flush(service)
  await goals.create(agent, { objective: 'long task', maxGoalRounds: 128 })
  await flush(service)

  const state = await service.setEnabled('s1', false)
  await flush(service)
  assert.equal(state.enabled, false)
  assert.equal(state.goal.phase, 'paused')
  assert.equal(state.lastStop.reason, 'disabled')
  assert.equal(goals.get(agent).phase, 'paused')
  assert.equal(goals.get(agent).activation, 'disarmed')

  endTurn(agent)
  await flush(service)
  assert.equal(goals.get(agent).activation, 'disarmed')
  assert.equal(service.records.has('s1'), false)
  assert.deepEqual(JSON.parse(await readFile(join(service.stateDir, 'state.json'), 'utf8')).sessions, {})
})

test('work completion opens a clearly prefixed audit goal; only audit completion switches OFF', async (t) => {
  const { service, addAgent, addHuman, goals, promptSections } = await makeService(t)
  const agent = addAgent('s1')
  await service.setEnabled('s1', true)
  await flush(service)
  const first = await goals.create(agent, { objective: 'finish once', maxGoalRounds: 128 })
  await flush(service)
  const section = promptSections.find((item) => item.name === 'continuous-mode:policy')
  assert.match(section.text({ agent }), /deep work phase/i)

  await goals.complete(agent)
  await flush(service)
  let state = await service.status('s1')
  const audit = goals.get(agent)
  assert.equal(state.enabled, true)
  assert.equal(state.phase, 'audit')
  assert.notEqual(audit.id, first.id)
  assert.equal(audit.objective, '独立复查与打磨：finish once')
  assert.equal(audit.phase, 'active')
  assert.equal(audit.activation, 'armed')
  assert.equal(audit.roundsStarted, 0)
  assert.match(section.text({ agent }), /evidence-driven review and refinement/i)
  assert.match(section.text({ agent }), /ACCEPTANCE CONTRACT/)
  assert.match(section.text({ agent }), /fresh-context reviewer/)

  await goals.complete(agent)
  await flush(service)
  state = await service.status('s1')
  assert.equal(state.enabled, false)
  assert.equal(state.lastStop.reason, 'goal-complete')
  assert.equal(service.records.size, 0)
  assert.match(section.text({ agent }), /Persistent quality mode is available on demand \(currently OFF\)/)

  state = await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(state.enabled, true)
  assert.equal(state.waiting, true)
  assert.equal(state.goal, null)

  addHuman(agent, 'new project')
  addHuman(agent, 'and make the new project responsive')
  await flush(service)
  assert.equal(goals.get(agent).id, audit.id, 'ordinary new input alone does not replace the completed audit')
  assert.equal((await service.status('s1')).waiting, true)

  const second = await goals.create(agent, { objective: 'Build the new responsive project', maxGoalRounds: 128 })
  await flush(service)
  state = await service.status('s1')
  assert.notEqual(second.id, audit.id)
  assert.equal(state.waiting, false)
  assert.equal(state.phase, 'work')
  assert.equal(state.goal.id, second.id)
  assert.equal(goals.get(agent).objective, 'Build the new responsive project')
  assert.equal(state.goal.activation, 'armed')
  assert.equal(state.goal.roundsStarted, 0)
})

test('Persistent mode raises supported reasoning effort while waiting and keeps it through the audit', async (t) => {
  const { service, addAgent, addHuman, goals, stateDir } = await makeService(t)
  const agent = addAgent('s1')
  let selection = { provider: 'p', model: 'reasoner', reasoningEffort: 'low' }
  agent.model = {
    current: () => ({ ...selection }),
    select(next) { selection = { ...next } },
  }
  service.llm = {
    resolveModelInfo: async () => ({
      reasoning: {
        efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'max' }],
        defaultEffort: 'high',
      },
    }),
  }
  addHuman(agent, 'polish every detail')
  let state = await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(selection.reasoningEffort, 'max')
  assert.equal(state.reasoningBoosted, true)
  assert.equal(state.waiting, true, 'reasoning is raised before the assistant authors its goal')
  let disk = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8'))
  assert.deepEqual(disk.sessions.s1.effortRestore, {
    provider: 'p', model: 'reasoner', previousEffort: 'low', target: 'max',
  })

  await goals.create(agent, { objective: 'polish every detail thoroughly', maxGoalRounds: 128 })
  await flush(service)
  await goals.complete(agent)
  await flush(service)
  assert.equal(selection.reasoningEffort, 'max', 'audit keeps the raised reasoning effort')
  assert.equal((await service.status('s1')).phase, 'audit')

  await goals.complete(agent)
  await flush(service)
  assert.equal(selection.reasoningEffort, 'low')
  assert.equal((await service.status('s1')).reasoningBoosted, false)
  disk = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8'))
  assert.deepEqual(disk.sessions, {})
})

test('turning OFF restores effort; an already-deep or unsupported model is left untouched', async (t) => {
  const { service, addAgent, goals, goalsByAgent } = await makeService(t)
  const agent = addAgent('s1')
  let selection = { provider: 'p', model: 'reasoner', reasoningEffort: 'low' }
  let writes = 0
  agent.model = {
    current: () => ({ ...selection }),
    select(next) { writes += 1; selection = { ...next } },
  }
  service.llm = {
    resolveModelInfo: async () => ({
      reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'max' }], defaultEffort: 'high' },
    }),
  }

  await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(selection.reasoningEffort, 'max')
  assert.equal(writes, 1)
  await service.setEnabled('s1', false)
  await flush(service)
  assert.equal(selection.reasoningEffort, 'low')
  assert.equal(writes, 2)

  selection = { provider: 'p', model: 'reasoner', reasoningEffort: 'high' }
  goalsByAgent.delete('s1')
  writes = 0
  await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(selection.reasoningEffort, 'max')
  assert.equal(writes, 1)
  await service.setEnabled('s1', false)
  await flush(service)
  assert.equal(selection.reasoningEffort, 'high')
  assert.equal(writes, 2)

  selection = { provider: 'p', model: 'reasoner', reasoningEffort: 'max' }
  goalsByAgent.delete('s1')
  writes = 0
  await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(writes, 0)
  assert.equal((await service.status('s1')).reasoningBoosted, false)
  await service.setEnabled('s1', false)
  await flush(service)
  assert.equal(writes, 0)

  selection = { provider: 'p', model: 'off-only', reasoningEffort: 'off' }
  goalsByAgent.delete('s1')
  service.llm = { resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'off' }], defaultEffort: 'off' } }) }
  await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(selection.reasoningEffort, 'off')
  assert.equal(writes, 0)
  assert.equal((await service.status('s1')).reasoningBoosted, false)
  await service.setEnabled('s1', false)
  await flush(service)
})

test('when the model turns audit feedback into a revised objective, the next pass returns to deep work', async (t) => {
  const { service, addAgent, addHuman, goals, promptSections } = await makeService(t)
  const agent = addAgent('s1')
  const section = promptSections.find((item) => item.name === 'continuous-mode:policy')
  await service.setEnabled('s1', true)
  await flush(service)
  await goals.create(agent, { objective: 'original work', maxGoalRounds: 128 })
  await flush(service)
  await goals.complete(agent)
  await flush(service)
  const audit = goals.get(agent)
  assert.equal((await service.status('s1')).phase, 'audit')
  assert.match(section.text({ agent }), /evidence-driven review and refinement/i)

  addHuman(agent, 'also fix the mobile layout')
  await flush(service)
  assert.equal(goals.get(agent).id, audit.id)
  assert.equal(goals.get(agent).objective, '独立复查与打磨：original work', 'feedback alone does not rewrite the goal')
  assert.equal((await service.status('s1')).phase, 'audit')

  await goals.edit(agent, { id: audit.id, revision: goals.get(agent).revision }, {
    objective: 'original work with a polished mobile layout',
  })
  await flush(service)
  let state = await service.status('s1')
  assert.equal(state.enabled, true)
  assert.equal(state.phase, 'work')
  assert.equal(goals.get(agent).id, audit.id)
  assert.equal(goals.get(agent).objective, 'original work with a polished mobile layout')
  assert.match(section.text({ agent }), /deep work phase/i)

  await goals.complete(agent)
  await flush(service)
  state = await service.status('s1')
  const nextAudit = goals.get(agent)
  assert.equal(state.phase, 'audit')
  assert.notEqual(nextAudit.id, audit.id)
  assert.equal(nextAudit.objective, '独立复查与打磨：original work with a polished mobile layout')
})

test('user abort, model error and max-tokens stop automatic continuation', async (t) => {
  for (const scenario of ['aborted', 'error', 'max-tokens']) {
    const h = makeHarness()
    const stateDir = await mkdtemp(join(tmpdir(), 'dsh-continuous-test-'))
    const service = new ContinuousModeService(h.ctx, { stateDir })
    service.start()
    try {
      await service.ready
      const agent = h.addAgent('s1')
      await service.setEnabled('s1', true)
      await flush(service)
      await h.goals.create(agent, { objective: `task for ${scenario}`, maxGoalRounds: 128 })
      await flush(service)
      if (scenario === 'error') {
        h.goals.disarm(agent)
        h.emit('agent/error', { agent, error: new Error('provider failure') })
        await flush(service)
      } else {
        h.endTurn(agent, scenario)
        await flush(service)
      }
      assert.equal(service.records.has('s1'), false, scenario)
      assert.equal(h.goals.get(agent).activation, 'disarmed', scenario)
      h.emit('agent/status', { agent, status: 'idle' })
      await flush(service)
      assert.equal(h.goals.get(agent).activation, 'disarmed', `${scenario} must not auto-resume`)
      assert.equal((await service.status('s1')).enabled, false, scenario)
    } finally {
      service.dispose()
      await rm(stateDir, { recursive: true, force: true })
    }
  }
})

test('blocked goal switches OFF and explicit ON resumes it', async (t) => {
  const { service, addAgent, goals } = await makeService(t)
  const agent = addAgent('s1')
  await service.setEnabled('s1', true)
  await flush(service)
  await goals.create(agent, { objective: 'unblock me', maxGoalRounds: 128 })
  await flush(service)
  await goals.block(agent)
  await flush(service)
  assert.equal(service.records.has('s1'), false)
  assert.equal((await service.status('s1')).lastStop.reason, 'goal-blocked')

  const state = await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(state.enabled, true)
  assert.equal(goals.get(agent).phase, 'active')
  assert.equal(goals.get(agent).activation, 'armed')
})

test('adopts an existing paused goal on ON, and raises an exhausted round budget', async (t) => {
  const { service, addAgent, goals, goalsByAgent } = await makeService(t)
  const agent = addAgent('s1')
  goalsByAgent.set('s1', {
    id: 'native-goal',
    revision: 3,
    objective: 'existing objective',
    phase: 'paused',
    activation: 'disarmed',
    maxGoalRounds: 5,
    roundsStarted: 5,
    createdAt: 1,
    updatedAt: 1,
  })
  const state = await service.setEnabled('s1', true)
  await flush(service)
  const goal = goals.get(agent)
  assert.equal(goal.id, 'native-goal')
  assert.equal(goal.phase, 'active')
  assert.equal(goal.activation, 'armed')
  assert.equal(goal.maxGoalRounds, 133)
  assert.equal(goal.objective, 'existing objective')
  assert.equal(state.enabled, true)
})

test('a disarmed active goal is re-armed only while the switch is ON', async (t) => {
  const { service, addAgent, goals } = await makeService(t)
  const agent = addAgent('s1')
  await service.setEnabled('s1', true)
  await flush(service)
  await goals.create(agent, { objective: 'keep going', maxGoalRounds: 128 })
  await flush(service)
  goals.disarm(agent)
  await flush(service)
  assert.equal(goals.get(agent).activation, 'armed')
  assert.equal(service.records.has('s1'), true)

  await service.setEnabled('s1', false)
  await flush(service)
  goals.disarm(agent)
  await flush(service)
  assert.equal(goals.get(agent).activation, 'disarmed')
  assert.equal(service.records.has('s1'), false)
})

test('persisted switch reconnects to the same model-authored goal after service restart', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dsh-continuous-test-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const first = await makeService(t, { stateDir, keepDir: true })
  const agent = first.addAgent('s1')
  await first.service.setEnabled('s1', true)
  await flush(first.service)
  const created = await first.goals.create(agent, { objective: 'survive restart', maxGoalRounds: 128 })
  await flush(first.service)
  const id = created.id
  first.service.dispose()

  const second = makeHarness()
  second.goalsByAgent.set('s1', {
    id,
    revision: 9,
    objective: 'survive restart',
    phase: 'active',
    activation: 'disarmed',
    maxGoalRounds: 128,
    roundsStarted: 3,
    createdAt: 1,
    updatedAt: 1,
  })
  const restored = new ContinuousModeService(second.ctx, { stateDir })
  t.after(() => restored.dispose())
  restored.start()
  second.addAgent('s1')
  await flush(restored)
  const goal = second.goals.get({ id: 's1' })
  assert.equal(restored.records.get('s1').goalId, id)
  assert.equal(goal.id, id)
  assert.equal(goal.activation, 'armed')
  assert.equal(goal.phase, 'active')
  assert.equal(goal.objective, 'survive restart')
})

test('removed or replaced native goals are not resurrected; waiting ON never invents a replacement', async (t) => {
  const { service, addAgent, addHuman, goals, goalsByAgent, emit } = await makeService(t)
  const agent = addAgent('s1')
  await service.setEnabled('s1', true)
  await flush(service)
  await goals.create(agent, { objective: 'task', maxGoalRounds: 128 })
  await flush(service)
  goalsByAgent.delete('s1')
  agent.session.seq += 1
  emit('agent/status', { agent, status: 'idle' })
  await flush(service)
  assert.equal(service.records.has('s1'), false)
  assert.equal((await service.status('s1')).lastStop.reason, 'goal-removed')
  assert.equal(goals.get(agent), undefined)

  // Human text after a fresh ON is not enough: only a new model-authored goal revives work.
  addHuman(agent, 'another long human request')
  let state = await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(state.enabled, true)
  assert.equal(state.waiting, true)
  assert.equal(goals.get(agent), undefined)
  const fresh = await goals.create(agent, { objective: 'a fresh model-authored plan', maxGoalRounds: 128 })
  await flush(service)
  assert.equal(service.records.has('s1'), true)
  assert.equal((await service.status('s1')).goal.id, fresh.id)

  // Now replace it behind the switch's back. The unrelated goal stays untouched.
  goalsByAgent.set('s1', {
    id: 'someone-elses-goal',
    revision: 1,
    objective: 'unrelated',
    phase: 'active',
    activation: 'armed',
    maxGoalRounds: 10,
    roundsStarted: 0,
    createdAt: 1,
    updatedAt: 1,
  })
  await service.enqueueReconcile(agent)
  await flush(service)
  assert.equal(service.records.has('s1'), false)
  assert.equal(goals.get(agent).id, 'someone-elses-goal')
  assert.equal(goals.get(agent).objective, 'unrelated')
  assert.notEqual(fresh.id, 'someone-elses-goal')
})

test('failed audit-goal creation stays ON with an error and recovers on a later idle without losing the audit phase', async (t) => {
  const { service, addAgent, goals, emit, stateDir } = await makeService(t)
  const agent = addAgent('s1')
  await service.setEnabled('s1', true)
  await flush(service)
  const work = await goals.create(agent, { objective: 'retry audit creation', maxGoalRounds: 128 })
  await flush(service)

  const realCreate = goals.create
  let failures = 1
  goals.create = async (...args) => {
    if (failures-- > 0) throw new Error('temporary audit write failure')
    return realCreate(...args)
  }
  await goals.complete(agent)
  await flush(service)
  let state = await service.status('s1')
  assert.equal(state.enabled, true)
  assert.equal(state.phase, 'audit')
  assert.equal(state.goal, null)
  assert.match(state.lastError, /temporary audit write failure/)
  assert.equal(service.records.get('s1').goalId, undefined)

  emit('agent/status', { agent, status: 'idle' })
  await flush(service)
  state = await service.status('s1')
  assert.equal(state.enabled, true)
  assert.equal(state.phase, 'audit')
  assert.equal(state.lastError, null)
  assert.ok(state.goal)
  assert.notEqual(state.goal.id, work.id)
  assert.equal(goals.get(agent).objective, '独立复查与打磨：retry audit creation')
  assert.equal(state.goal.phase, 'active')
  assert.equal(state.goal.activation, 'armed')
  const disk = await readFile(join(stateDir, 'state.json'), 'utf8')
  assert.equal(disk.includes('retry audit creation'), false, 'persisted state contains identifiers only')
  assert.equal(JSON.parse(disk).sessions.s1.goalId, state.goal.id)
  assert.equal(JSON.parse(disk).sessions.s1.phase, 'audit')
})

test('auto-enable tool is registered and lets a direct agent start one native goal with its own objective', async (t) => {
  const { service, addAgent, goals, promptSections, registeredTools, stateDir } = await makeService(t)
  const agent = addAgent('s1')
  const section = promptSections.find((item) => item.name === 'continuous-mode:policy')
  assert.match(section.text({ agent }), /available on demand \(currently OFF\)/i)
  assert.match(section.text({ agent }), /Good fit:.*substantial build/i)
  assert.match(section.text({ agent }), /Bad fit: casual chat/i)
  assert.match(section.text({ agent }), /not also call `create_goal` yourself/i)

  const tool = registeredTools.find((item) => item.name === 'continuous_mode_enable')
  assert.ok(tool)
  assert.equal(registeredTools.length, 1)
  assert.equal(tool.host, 'independent')
  assert.deepEqual(tool.parameters.required, ['objective'])
  await assert.rejects(tool.execute({ objective: 'short' }, { agent }), /between 8 and 4000/i)
  assert.equal(goals.get(agent), undefined)
  assert.equal(service.records.has('s1'), false)

  const objective = 'Deliver a polished, accessible three-panel project dashboard with responsive layouts and verified interactions.'
  const result = await tool.execute({ objective }, { agent })
  await flush(service)
  assert.equal(result.ok, true)
  assert.equal(result.created, true)
  assert.equal(result.enabled, true)
  assert.equal(result.objective, objective)
  assert.equal(goals.get(agent).objective, objective)
  const state = await service.status('s1')
  assert.equal(state.enabled, true)
  assert.equal(state.waiting, false)
  assert.equal(state.goal.id, result.goalId)
  assert.equal(state.goal.phase, 'active')
  assert.equal(state.goal.activation, 'armed')
  assert.match(section.text({ agent }), /deep work phase/i)
  assert.equal(result.message.includes('create_goal'), true)
  const rendered = tool.output.render({ objective }, result)
  assert.equal(Array.isArray(rendered), true)
  assert.match(rendered[0].text, /native goal is created/i)

  const saved = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8'))
  assert.equal(saved.sessions.s1.automatic, true)
  assert.equal(saved.sessions.s1.goalId, result.goalId)
  assert.equal(JSON.stringify(saved).includes('three-panel'), false)

  const again = await tool.execute({ objective: 'A different brief that must not replace the active goal.' }, { agent })
  await flush(service)
  assert.equal(again.created, false)
  assert.equal(again.goalId, result.goalId)
  assert.equal(goals.get(agent).id, result.goalId)
  assert.equal(goals.get(agent).objective, objective)
})

test('auto-enable refuses delegated agents and leaves them without an armed goal', async (t) => {
  const { service, addAgent, goals, registeredTools, promptSections } = await makeService(t)
  const agent = addAgent('child')
  agent.session.header = { origin: 'subagent', delegationDepth: 1 }
  const tool = registeredTools.find((item) => item.name === 'continuous_mode_enable')
  const section = promptSections.find((item) => item.name === 'continuous-mode:policy')
  assert.equal(section.text({ agent }), '')
  await assert.rejects(tool.execute({ objective: 'This delegated worker should never enable persistent mode itself.' }, { agent }), /delegated subagent/i)
  await flush(service)
  assert.equal(goals.get(agent), undefined)
  assert.equal(service.records.has('child'), false)
})

test('manual OFF suppresses auto-enable across restarts; explicit ON clears it, while natural completion allows a later task', async (t) => {
  const first = await makeService(t, { keepDir: true })
  const agent = first.addAgent('s1')
  const tool = first.registeredTools.find((item) => item.name === 'continuous_mode_enable')
  const section = first.promptSections.find((item) => item.name === 'continuous-mode:policy')

  await tool.execute({ objective: 'Build the first complete deliverable with tests and review.' }, { agent })
  await flush(first.service)
  await first.service.setEnabled('s1', false)
  await flush(first.service)
  assert.equal(first.service.suppressed.has('s1'), true)
  assert.equal(section.text({ agent }), '')
  await assert.rejects(tool.execute({ objective: 'The assistant must not re-enable mode after the user said stop.' }, { agent }), /switched Persistent mode OFF manually/i)
  assert.equal(first.service.records.has('s1'), false)
  assert.equal(first.goals.get(agent).phase, 'paused')
  const disk = JSON.parse(await readFile(join(first.stateDir, 'state.json'), 'utf8'))
  assert.deepEqual(disk.suppressed, ['s1'])

  // Simulate a fresh service instance loading the same ledger.
  first.service.dispose()
  const secondHarness = makeHarness()
  const second = new ContinuousModeService(secondHarness.ctx, { stateDir: first.stateDir, autoEnable: true })
  second.start()
  await second.ready
  t.after(() => second.dispose())
  const reloadedAgent = secondHarness.addAgent('s1')
  const reloadedGoals = secondHarness.goals
  const reloadedSection = secondHarness.promptSections.find((item) => item.name === 'continuous-mode:policy')
  assert.equal(reloadedSection.text({ agent: reloadedAgent }), '')
  await assert.rejects(second.enableAutomatically(reloadedAgent, 'A long objective that still must not auto-enable after manual OFF.'), /switched Persistent mode OFF manually/i)

  await second.setEnabled('s1', true)
  await flush(second)
  assert.equal(second.suppressed.has('s1'), false)
  assert.match(reloadedSection.text({ agent: reloadedAgent }), /autonomous objective setup/i)
  const restartedGoal = await reloadedGoals.create(reloadedAgent, { objective: 'Fresh explicit request that the assistant cannot ignore.', maxGoalRounds: 128 })
  await flush(second)
  assert.equal((await second.status('s1')).goal.id, restartedGoal.id)

  // Natural completion of work and its audit is not a user stop: a later complex task may auto-enable again.
  await reloadedGoals.complete(reloadedAgent)
  await flush(second)
  await reloadedGoals.complete(reloadedAgent)
  await flush(second)
  assert.equal(second.records.has('s1'), false)
  assert.equal(second.suppressed.has('s1'), false)
  const enabledAgain = await second.enableAutomatically(reloadedAgent, 'Build and verify the next substantial deliverable after the previous one finished.')
  await flush(second)
  assert.equal(enabledAgain.created, true)
  assert.equal((await second.status('s1')).enabled, true)
})

test('auto-enable adopts a model-authored goal created while armed instead of creating a duplicate', async (t) => {
  const { service, addAgent, goals, registeredTools } = await makeService(t)
  const agent = addAgent('s1')
  const tool = registeredTools.find((item) => item.name === 'continuous_mode_enable')
  await service.setEnabled('s1', true)
  await flush(service)
  const existing = await goals.create(agent, { objective: 'Existing model-authored quality brief for the current request.', maxGoalRounds: 128 })
  await flush(service)
  const result = await tool.execute({ objective: 'Another objective that should not be used because a native goal already exists.' }, { agent })
  await flush(service)
  assert.equal(result.created, false)
  assert.equal(result.goalId, existing.id)
  assert.equal(goals.get(agent).objective, existing.objective)
})

test('auto-enable rolls the switch back when native goal creation fails, and its tool is removed on dispose', async (t) => {
  const { service, addAgent, goals, registeredTools } = await makeService(t)
  const agent = addAgent('s1')
  const tool = registeredTools.find((item) => item.name === 'continuous_mode_enable')
  const originalCreate = goals.create
  goals.create = async () => { throw new Error('simulated native create failure') }
  await assert.rejects(tool.execute({ objective: 'Build a substantial verified deliverable despite a failing native goal service.' }, { agent }), /simulated native create failure/i)
  await flush(service)
  assert.equal(service.records.has('s1'), false)
  assert.equal(service.suppressed.has('s1'), false)
  assert.equal((await service.status('s1')).enabled, false)
  goals.create = originalCreate

  const retry = await tool.execute({ objective: 'Build a substantial verified deliverable once native goal creation is healthy.' }, { agent })
  await flush(service)
  assert.equal(retry.created, true)
  service.dispose()
  assert.equal(registeredTools.length, 0)
})

test('auto-enable can be disabled by configuration', async (t) => {
  const { service, addAgent, registeredTools } = await makeService(t, { autoEnable: false })
  const agent = addAgent('s1')
  assert.equal(registeredTools.some((item) => item.name === 'continuous_mode_enable'), false)
  await assert.rejects(service.enableAutomatically(agent, 'A substantial task that cannot auto-enable because the installation disabled it.'), /disabled in this installation/i)
  assert.equal(service.records.has('s1'), false)
})

test('auto-enable is opt-in by default, and a live settings ref controls it without a restart', async (t) => {
  let value = false
  const setting = { get: () => value }
  const { service, addAgent, registeredTools, promptSections } = await makeService(t, { autoEnable: setting })
  const agent = addAgent('s1')
  const objective = 'Build a substantial verified result when the user has allowed autonomous activation.'
  const section = promptSections.find((item) => item.name === 'continuous-mode:policy')
  assert.equal(section.text({ agent }), '')
  assert.equal(registeredTools.length, 0)
  await assert.rejects(service.enableAutomatically(agent, objective), /disabled in this installation/i)
  assert.equal(service.records.has('s1'), false)
  value = true
  assert.match(section.text({ agent }), /on demand \(currently OFF\)/i)
  const tool = registeredTools.find((item) => item.name === 'continuous_mode_enable')
  assert.ok(tool)
  const result = await tool.execute({ objective }, { agent })
  assert.equal(result.created, true)
  assert.equal(service.records.has('s1'), true)
  value = false
  await assert.rejects(tool.execute({ objective }, { agent }), /disabled in this installation/i)
  assert.equal(registeredTools.length, 0)
  assert.equal(service.records.has('s1'), true)
})

test('HTTP API validates requests and completes arming, model goal creation, and OFF round trips', async (t) => {
  const { service, addAgent, goals, routes } = await makeService(t)
  const agent = addAgent('s/1')
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/continuous-mode/api-v2')
  assert.equal(routes[0].kind, 'prefix')

  let result = await makeHttpRequest(service, { path: '/continuous-mode/api-v2/status?sessionId=s%2F1' })
  assert.equal(result.status, 200)
  assert.equal(result.json.state.enabled, false)
  assert.equal(result.headers['cache-control'], 'no-store')

  result = await makeHttpRequest(service, { path: '/continuous-mode/api-v2/status' })
  assert.equal(result.status, 400)

  result = await makeHttpRequest(service, {
    method: 'POST',
    path: '/continuous-mode/api-v2/toggle',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's/1', enabled: true }),
  })
  assert.equal(result.status, 403)
  assert.equal((await service.status('s/1')).enabled, false)

  result = await makeHttpRequest(service, {
    method: 'POST',
    path: '/continuous-mode/api-v2/toggle',
    headers: { 'x-continuous-mode': 'toggle' },
    body: '{broken',
  })
  assert.equal(result.status, 400)

  result = await makeHttpRequest(service, {
    method: 'POST',
    path: '/continuous-mode/api-v2/toggle',
    headers: { 'x-continuous-mode': 'toggle' },
    body: JSON.stringify({ sessionId: 's/1', enabled: 'yes' }),
  })
  assert.equal(result.status, 400)

  result = await makeHttpRequest(service, {
    method: 'POST',
    path: '/continuous-mode/api-v2/toggle',
    headers: { 'x-continuous-mode': 'toggle' },
    body: JSON.stringify({ sessionId: 'missing', enabled: true }),
  })
  assert.equal(result.status, 404)

  result = await makeHttpRequest(service, {
    method: 'POST',
    path: '/continuous-mode/api-v2/toggle',
    headers: { 'x-continuous-mode': 'toggle' },
    body: JSON.stringify({ sessionId: 's/1', enabled: true }),
  })
  assert.equal(result.status, 200)
  assert.equal(result.json.state.enabled, true)
  assert.equal(result.json.state.waiting, true)
  assert.equal(result.json.state.goal, null)

  await goals.create(agent, { objective: 'model decides this objective', maxGoalRounds: 128 })
  await flush(service)
  result = await makeHttpRequest(service, { path: '/continuous-mode/api-v2/status?sessionId=s%2F1' })
  assert.equal(result.status, 200)
  assert.equal(result.json.state.waiting, false)
  assert.equal(result.json.state.goal.id, goals.get(agent).id)
  assert.equal(goals.get(agent).objective, 'model decides this objective')
  assert.equal(result.json.state.goal.phase, 'active')

  result = await makeHttpRequest(service, {
    method: 'POST',
    path: '/continuous-mode/api-v2/toggle',
    headers: { 'x-continuous-mode': 'toggle' },
    body: JSON.stringify({ sessionId: 's/1', enabled: false }),
  })
  assert.equal(result.status, 200)
  assert.equal(result.json.state.enabled, false)
  assert.equal(result.json.state.goal.phase, 'paused')

  result = await makeHttpRequest(service, { path: '/continuous-mode/api-v2/unknown' })
  assert.equal(result.status, 404)
  result = await makeHttpRequest(service, { method: 'POST', path: '/continuous-mode/api-v2/status' })
  assert.equal(result.status, 405)

  result = await makeHttpRequest(service, {
    method: 'POST',
    path: '/continuous-mode/api-v2/toggle',
    headers: { 'x-continuous-mode': 'toggle' },
    body: JSON.stringify({ sessionId: 's/1', enabled: true, padding: 'x'.repeat(17000) }),
  })
  assert.equal(result.status, 413)
})

test('dispose removes listeners, prompt section and route', async (t) => {
  const { service, promptSections, routes } = await makeService(t)
  assert.equal(promptSections.length, 1)
  assert.equal(routes.length, 1)
  service.dispose()
  assert.equal(promptSections.length, 0)
  assert.equal(routes.length, 0)
  assert.equal(service.disposed, true)
  assert.doesNotThrow(() => service.dispose())
})

test('Persistent ON enables native Agent Teams and OFF restores the original OFF state', async (t) => {
  const { service, addAgent, teamModes, teamCalls, stateDir } = await makeService(t)
  addAgent('s1')
  const on = await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(on.enabled, true)
  assert.equal(teamModes.get('s1'), true)
  assert.deepEqual(teamCalls.map((call) => call.enabled), [true])
  let disk = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8'))
  assert.equal(disk.sessions.s1.teamRestore, true)

  const off = await service.setEnabled('s1', false)
  await flush(service)
  assert.equal(off.enabled, false)
  assert.equal(teamModes.get('s1'), false)
  assert.deepEqual(teamCalls.map((call) => call.enabled), [true, false])
  disk = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8'))
  assert.equal(disk.sessions.s1, undefined)
  assert.deepEqual(disk.teamRestores ?? [], [])
})

test('a Team setting already ON before Persistent ON is left ON and is not claimed for restoration', async (t) => {
  const { service, addAgent, teamModes, teamCalls, stateDir } = await makeService(t)
  addAgent('s1')
  teamModes.set('s1', true)
  await service.setEnabled('s1', true)
  await flush(service)
  assert.equal(teamCalls.length, 0)
  let disk = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8'))
  assert.equal(disk.sessions.s1.teamRestore, undefined)

  await service.setEnabled('s1', false)
  await flush(service)
  assert.equal(teamModes.get('s1'), true)
  assert.equal(teamCalls.length, 0)
})

test('switching Team OFF during Persistent mode is reconciled, then restored after ownership is recorded', async (t) => {
  const { ctx, service, addAgent, teamModes, teamCalls } = await makeService(t)
  const agent = addAgent('s1')
  await service.setEnabled('s1', true)
  await flush(service)
  teamCalls.length = 0

  // Simulate the user pressing the native collaboration control mid-run.
  await ctx.agentTeams.setEnabled(agent, false)
  await flush(service)
  assert.equal(teamModes.get('s1'), true)
  assert.deepEqual(teamCalls.map((call) => call.enabled), [false, true])

  await service.setEnabled('s1', false)
  await flush(service)
  assert.equal(teamModes.get('s1'), false)
  assert.deepEqual(teamCalls.map((call) => call.enabled), [false, true, false])
})

test('Team enable failure rolls ON back to OFF and leaves no owned Team session', async (t) => {
  const { service, addAgent, teamModes, teamControl, stateDir } = await makeService(t)
  addAgent('s1')
  teamControl.failures = 1
  await assert.rejects(service.setEnabled('s1', true), /could not enable agent teamwork: native team persistence failed/)
  await flush(service)
  assert.equal(teamModes.get('s1'), false)
  assert.equal((await service.status('s1')).enabled, false)
  const disk = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8'))
  assert.equal(disk.sessions.s1, undefined)
  assert.deepEqual(disk.teamRestores ?? [], [])
})

test('failed Team restoration stays queued on disk and a later reconcile restores it', async (t) => {
  const { service, addAgent, teamModes, teamPersisted, teamControl, teamCalls, stateDir } = await makeService(t)
  addAgent('s1')
  await service.setEnabled('s1', true)
  await flush(service)
  teamCalls.length = 0
  // Native Agent Teams records OFF in memory first, then its flush fails.
  // stopRecord starts restoration and setEnabled(OFF) retries the same flush;
  // both fail in this deterministic outage scenario.
  teamControl.failures = 2

  await service.setEnabled('s1', false)
  await flush(service)
  assert.equal(teamModes.get('s1'), false)
  assert.equal(teamPersisted.get('s1'), true)
  let disk = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8'))
  assert.equal(disk.sessions.s1, undefined)
  assert.deepEqual(disk.teamRestores, ['s1'])

  service.reconcileAll()
  await flush(service)
  assert.equal(teamModes.get('s1'), false)
  assert.equal(teamPersisted.get('s1'), false)
  assert.deepEqual(teamCalls.map((call) => call.enabled), [false, false, false])
  disk = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8'))
  assert.deepEqual(disk.teamRestores ?? [], [])
})

test('failed Team restore after final audit completion is reattached when the session lazy-loads after restart', async (t) => {
  const h = makeHarness()
  const first = await makeService(t, { keepDir: true }, h)
  const dir = first.stateDir
  const agent = first.addAgent('s1')
  await first.service.setEnabled('s1', true)
  await flush(first.service)
  assert.equal(h.teamPersisted.get('s1'), true)

  await first.goals.create(agent, { objective: 'Finish the durable deliverable' })
  await flush(first.service)
  const work = first.goals.get(agent)
  await first.goals.complete(agent)
  await flush(first.service)
  const audit = first.goals.get(agent)
  assert.notEqual(audit.id, work.id)
  await flush(first.service)
  h.teamCalls.length = 0

  // Final automatic completion records OFF in memory, but its flush fails.
  h.teamControl.failures = 1
  await first.goals.complete(agent)
  await flush(first.service)
  assert.equal(h.teamModes.get('s1'), false)
  assert.equal(h.teamPersisted.get('s1'), true)
  let disk = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'))
  assert.equal(disk.sessions.s1, undefined)
  assert.deepEqual(disk.teamRestores, ['s1'])

  first.service.dispose()
  await first.service.writeChain.catch(() => {})
  // Restart before this conversation is loaded: only persisted Team state exists.
  h.agents.map.delete('s1')
  h.teamModes.set('s1', h.teamPersisted.get('s1'))
  h.teamCalls.length = 0
  const second = await makeService(t, { stateDir: dir, keepDir: true }, h)
  await second.service.ready
  assert.equal(h.teamModes.get('s1'), true)
  assert.deepEqual(h.teamCalls, [])

  h.addAgent('s1')
  await flush(second.service)
  assert.equal(h.teamModes.get('s1'), false)
  assert.equal(h.teamPersisted.get('s1'), false)
  assert.deepEqual(h.teamCalls.map((call) => call.enabled), [false])
  disk = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'))
  assert.deepEqual(disk.teamRestores ?? [], [])
  await rm(dir, { recursive: true, force: true })
})

test('pending audit creation persists only a digest and can recover without storing the goal body', async (t) => {
  const { service, addAgent, goals, stateDir } = await makeService(t)
  const agent = addAgent('s1')
  await service.setEnabled('s1', true)
  await flush(service)
  await goals.create(agent, { objective: 'SECRET_USER_GOAL_BODY_12345' })
  await flush(service)
  const work = goals.get(agent)
  const originalCreate = goals.create
  let failed = 0
  goals.create = async (target, input) => {
    if (input.objective.startsWith('独立复查与打磨：')) {
      failed += 1
      throw new Error('AUDIT_CREATE_FAILED')
    }
    return originalCreate(target, input)
  }
  await goals.complete(agent)
  await flush(service)
  assert.equal(failed, 1)
  let raw = await readFile(join(stateDir, 'state.json'), 'utf8')
  assert.ok(!raw.includes('SECRET_USER_GOAL_BODY_12345'))
  let disk = JSON.parse(raw)
  assert.equal(disk.sessions.s1.phase, 'audit')
  assert.equal(disk.sessions.s1.goalId, undefined)
  assert.match(disk.sessions.s1.auditDigest, /^[0-9a-f]{32}$/)
  const pendingStatus = await service.status('s1')
  assert.equal(pendingStatus.phase, 'audit')
  assert.equal(pendingStatus.goal, null)
  assert.match(pendingStatus.lastError, /AUDIT_CREATE_FAILED/)

  // Retry derives the refinement objective again from the completed native goal.
  goals.create = originalCreate
  service.reconcileAll()
  await flush(service)
  const audit = goals.get(agent)
  assert.notEqual(audit.id, work.id)
  assert.match(audit.objective, /^独立复查与打磨：SECRET_USER_GOAL_BODY_12345$/)
  raw = await readFile(join(stateDir, 'state.json'), 'utf8')
  assert.ok(!raw.includes('SECRET_USER_GOAL_BODY_12345'))
  disk = JSON.parse(raw)
  assert.equal(disk.sessions.s1.phase, 'audit')
  assert.equal(disk.sessions.s1.goalId, audit.id)
  assert.equal(disk.sessions.s1.auditDigest, undefined)
})
