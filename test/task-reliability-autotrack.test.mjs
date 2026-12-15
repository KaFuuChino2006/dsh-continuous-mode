import test from 'node:test';
import assert from 'node:assert/strict';
import { registerListeners } from '../contrib/dsh-task-reliability/lib/events.js';
import { finishTask } from '../contrib/dsh-task-reliability/lib/store.js';

function harness(goal) {
    const handlers = new Map();
    const saved = [];
    const emitted = [];
    const store = {
        version: 1,
        tasks: [],
        questions: [],
        mode: { tracking: true, verify: false, autopilot: false, sessionAutopilot: {} },
    };
    const holder = { value: goal };
    const ctx = {
        on(name, fn) { handlers.set(name, fn); },
        get(name) { return name === 'goals' ? { get: () => holder.value } : undefined; },
        logger: { info() {}, warn() {} },
    };
    const shared = {
        ctx,
        store,
        options: {
            maxVerify: 3, maxLoop: 2, steerCooldownMs: 0,
            rateMaxActions: 100, retryMax: 1, retryBaseMs: 0,
            rescueMaxPerSession: 0, rescueCooldownMs: 0,
            repeatMaxPerSession: 0, repeatConsecutive: 100, repeatSimThreshold: 1,
            toolLoopConsecutive: 100, toolLoopWindow: 100,
            autopilotGraceMs: 0, askTimeoutMs: 0, verifyAdvisorySilent: true,
        },
        repeatStates: new Map(),
        retryBuckets: new Map(),
        errorMarks: new Map(),
        actionLog: [],
        save() { saved.push(structuredClone(store)); },
        emit(_type, payload) { emitted.push(payload); },
    };
    registerListeners(ctx, shared);
    const agent = {
        id: 'session-main',
        session: { header: {} },
        steered: [],
        steer(message) { this.steered.push(message); },
    };
    return {
        store, agent, saved, emitted, holder,
        async idle() { await handlers.get('agent/status')({ agent, status: 'idle' }); },
    };
}

function goal(id, overrides = {}) {
    return {
        id, revision: 1, objective: '完成任务并验证', phase: 'active', activation: 'armed',
        createdAt: 1000, updatedAt: 1000, maxGoalRounds: 8, roundsStarted: 0, ...overrides,
    };
}

test('auto-track records the goal identity once and never re-arms a terminal task', async () => {
    const h = harness(goal('goal-one'));
    await h.idle();
    assert.equal(h.store.tasks.length, 1);
    assert.equal(h.store.tasks[0].goalId, 'goal-one');
    assert.equal(h.store.tasks[0].status, 'active');

    finishTask(h.store, h.store.tasks[0].id, 'done');
    await h.idle();
    assert.equal(h.store.tasks.length, 1, 'completed task must not be auto-registered again');
    assert.equal(h.store.tasks.filter((task) => task.status === 'active').length, 0);
});

test('a failed auto-tracked task is not replaced by a fresh loop budget for the same goal', async () => {
    const h = harness(goal('goal-failed'));
    await h.idle();
    assert.equal(h.store.tasks.length, 1);
    finishTask(h.store, h.store.tasks[0].id, 'failed');
    await h.idle();
    assert.equal(h.store.tasks.length, 1);
    assert.equal(h.store.tasks[0].status, 'failed');
});

test('a new armed goal is tracked separately, while paused, disarmed, or complete goals are ignored', async () => {
    const h = harness(goal('goal-old', { createdAt: 1000 }));
    await h.idle();
    finishTask(h.store, h.store.tasks[0].id, 'done');

    const next = goal('goal-new', { createdAt: 2000, updatedAt: 2000 });
    h.holder.value = next;
    await h.idle();
    assert.equal(h.store.tasks.length, 2);
    assert.equal(h.store.tasks[1].goalId, 'goal-new');
    assert.equal(h.store.tasks[1].status, 'active');

    finishTask(h.store, h.store.tasks[1].id, 'done');
    for (const overrides of [{ activation: 'disarmed' }, { phase: 'paused', activation: 'disarmed' }, { phase: 'complete', activation: 'disarmed' }]) {
        h.holder.value = goal('goal-not-running', { createdAt: 3000, updatedAt: 3000, ...overrides });
        await h.idle();
        assert.equal(h.store.tasks.length, 2);
    }
});

test('legacy terminal tasks without goalId stay deduplicated and do not mask a newer goal', async () => {
    const oldGoal = goal('goal-legacy', { createdAt: 100_000, updatedAt: 100_000 });
    const h = harness(oldGoal);
    await h.idle();
    const legacy = h.store.tasks[0];
    delete legacy.goalId;
    finishTask(h.store, legacy.id, 'done');

    await h.idle();
    assert.equal(h.store.tasks.length, 1, 'terminal legacy task still belongs to the current goal');

    const newerGoal = goal('goal-after-legacy', {
        createdAt: legacy.createdAt + 1000,
        updatedAt: legacy.createdAt + 1000,
    });
    h.holder.value = newerGoal;
    await h.idle();
    assert.equal(h.store.tasks.length, 2);
    assert.equal(h.store.tasks[1].goalId, 'goal-after-legacy');
});

test('an active legacy task is linked to its current goal without creating a duplicate', async () => {
    const now = Date.now();
    const h = harness(goal('goal-live', { createdAt: now - 1000, updatedAt: now - 1000 }));
    await h.idle();
    delete h.store.tasks[0].goalId;
    await h.idle();
    assert.equal(h.store.tasks.length, 1);
    assert.equal(h.store.tasks[0].goalId, 'goal-live');
});
