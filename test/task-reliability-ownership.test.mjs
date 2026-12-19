import test from 'node:test';
import assert from 'node:assert/strict';
import { ContinuousModeService } from '../index.js';
import { registerListeners } from '../contrib/dsh-task-reliability/lib/events.js';
import {
  CONTINUOUS_MODE_OWNERSHIP,
  continuousModeOwnsSession,
  reconcileAutoTaskGoal,
} from '../contrib/dsh-task-reliability/lib/goal-guard.js';

function makeTask(overrides = {}) {
  return {
    id: 'task-auto', sessionId: 'session-owned', description: '完成目标', status: 'active',
    mode: 'direct', source: 'auto', goalId: 'goal-one', loopCount: 0, verifyCount: 0,
    lastSteerAt: 0, resumeAt: 0, createdAt: 1000, updatedAt: 1, ...overrides,
  };
}

function activeGoal() {
  return { id: 'goal-one', phase: 'active', activation: 'armed', objective: '完成目标', createdAt: 1000 };
}

function makeAgent(id = 'session-owned') {
  return {
    id, session: { header: {} }, steered: [], followed: [],
    steer(message) { this.steered.push(message); },
    followup(message) { this.followed.push(message); },
    async whenIdle() {},
  };
}

function installOwnership(service) {
  const previous = globalThis[CONTINUOUS_MODE_OWNERSHIP];
  globalThis[CONTINUOUS_MODE_OWNERSHIP] = new Set([service]);
  return () => {
    if (previous === undefined) delete globalThis[CONTINUOUS_MODE_OWNERSHIP];
    else globalThis[CONTINUOUS_MODE_OWNERSHIP] = previous;
  };
}

test('root service publishes ownership only while a session record exists and instance is alive', () => {
  const ctx = { agents: {}, goals: {}, agentTeams: {}, systemPrompt: {}, webServer: {}, tools: {} };
  const service = new ContinuousModeService(ctx, { companionDir: process.cwd() });
  assert.ok(globalThis[CONTINUOUS_MODE_OWNERSHIP].has(service));
  assert.equal(service.ownsSession('session-owned'), false);
  service.records.set('session-owned', {});
  assert.equal(continuousModeOwnsSession('session-owned'), true);
  assert.equal(continuousModeOwnsSession('another-session'), false);
  service.records.delete('session-owned');
  assert.equal(continuousModeOwnsSession('session-owned'), false);
  service.records.set('session-owned', {});
  service.dispose();
  assert.equal(continuousModeOwnsSession('session-owned'), false);
  assert.equal(globalThis[CONTINUOUS_MODE_OWNERSHIP].has(service), false);
});

test('auto task gate stands down only for sessions owned by continuous mode', () => {
  const ctx = { get: (name) => name === 'goals' ? { get: () => activeGoal() } : undefined };
  const task = makeTask();
  const restore = installOwnership({
    ownsSession(id) { return id === 'session-owned'; },
  });
  try {
    const gate = reconcileAutoTaskGoal(ctx, makeAgent(), task);
    assert.equal(gate.allowed, false);
    assert.equal(gate.reason, 'continuous-mode');
    assert.equal(task.goalId, 'goal-one', 'refusal must not mutate or rebind the task');

    const other = makeTask({ id: 'task-other', sessionId: 'session-other' });
    assert.equal(reconcileAutoTaskGoal(ctx, makeAgent('session-other'), other).allowed, true);

    const manual = makeTask({ source: 'manual' });
    assert.equal(reconcileAutoTaskGoal(ctx, makeAgent(), manual).allowed, true);
  } finally {
    restore();
  }
});

test('idle auto tracking retires a duplicate auto task and never steers while continuous mode owns it', () => {
  const task = makeTask();
  const manual = makeTask({ id: 'task-manual', source: 'manual', mode: 'direct' });
  const handlers = new Map();
  const ctx = {
    on(name, handler) { handlers.set(name, handler); },
    get(name) { return name === 'goals' ? { get: () => activeGoal() } : undefined; },
    logger: { info() {}, warn() {} },
  };
  let saves = 0;
  const shared = {
    ctx,
    store: { tasks: [task, manual], mode: { tracking: true, verify: false, autopilot: false } },
    options: { steerCooldownMs: 1 },
    save() { saves += 1; },
    emit() {},
    logger: ctx.logger,
  };
  registerListeners(ctx, shared);
  const restore = installOwnership({
    ownsSession(id) { return id === 'session-owned'; },
  });
  try {
    handlers.get('agent/status')({ agent: makeAgent(), status: 'idle' });
    assert.equal(task.status, 'paused');
    assert.equal(task.stopReason, 'continuous-mode');
    assert.equal(shared.store.tasks.length, 2, 'must not register a replacement auto task');
    assert.equal(shared.store.tasks.some((item) => item.source === 'auto' && item.status === 'active'), false);
    assert.equal(manual.status, 'active');
    assert.ok(saves >= 1);
  } finally {
    restore();
  }
});

test('a throwing stale registry entry does not break standalone task-reliability', () => {
  const previous = globalThis[CONTINUOUS_MODE_OWNERSHIP];
  globalThis[CONTINUOUS_MODE_OWNERSHIP] = new Set([
    { ownsSession() { throw new Error('torn down'); } },
    { ownsSession() { return true; } },
  ]);
  try {
    assert.equal(continuousModeOwnsSession('session-owned'), true);
    assert.equal(continuousModeOwnsSession(''), false);
  } finally {
    if (previous === undefined) delete globalThis[CONTINUOUS_MODE_OWNERSHIP];
    else globalThis[CONTINUOUS_MODE_OWNERSHIP] = previous;
  }
});
