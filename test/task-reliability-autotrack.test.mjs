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
        rescueStates: new Map(),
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
        store, agent, saved, emitted, holder, handlers,
        async idle() { await handlers.get('agent/status')({ agent, status: 'idle' }); },
        async stopping(signal) { await handlers.get('agent/turn-stopping')({ agent, signal }); },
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

test('a paused Goal retires its auto task instead of steering the next turn', async () => {
    const h = harness(goal('goal-paused'));
    await h.idle();
    assert.equal(h.store.tasks[0].status, 'active');
    h.holder.value = goal('goal-paused', { phase: 'paused', activation: 'disarmed' });
    await h.stopping();
    assert.equal(h.agent.steered.length, 0);
    assert.equal(h.store.tasks[0].status, 'paused');
    assert.equal(h.store.tasks[0].stopReason, 'goal-paused');
});

test('a completed Goal retires its auto task as done without another reminder', async () => {
    const h = harness(goal('goal-complete'));
    await h.idle();
    h.holder.value = goal('goal-complete', { phase: 'complete', activation: 'disarmed' });
    await h.stopping();
    assert.equal(h.agent.steered.length, 0);
    assert.equal(h.store.tasks[0].status, 'done');
    assert.equal(h.store.tasks[0].stopReason, 'goal-complete');
    await h.idle();
    assert.equal(h.store.tasks.length, 1, 'the terminal credential must prevent re-registering the old Goal');
});

test('a disarmed or replaced Goal cannot reuse the old auto task', async () => {
    const h = harness(goal('goal-old'));
    await h.idle();
    h.holder.value = goal('goal-old', { activation: 'disarmed' });
    await h.stopping();
    assert.equal(h.agent.steered.length, 0);
    assert.equal(h.store.tasks[0].status, 'paused');
    assert.equal(h.store.tasks[0].stopReason, 'goal-disarmed');

    const h2 = harness(goal('goal-old'));
    await h2.idle();
    h2.holder.value = goal('goal-new', { createdAt: 2000, updatedAt: 2000 });
    await h2.stopping();
    assert.equal(h2.agent.steered.length, 0);
    assert.equal(h2.store.tasks[0].status, 'paused');
    assert.equal(h2.store.tasks[0].stopReason, 'goal-replaced');
    await h2.idle();
    assert.equal(h2.store.tasks.length, 2);
    assert.equal(h2.store.tasks[1].goalId, 'goal-new');
    assert.equal(h2.store.tasks[1].status, 'active');
});

test('a stale legacy active task without goalId is retired when no armed Goal exists', async () => {
    const h = harness(goal('goal-finished'));
    await h.idle();
    delete h.store.tasks[0].goalId;
    h.store.tasks[0].loopCount = 5;
    h.holder.value = goal('goal-finished', { phase: 'complete', activation: 'disarmed' });
    await h.stopping();
    assert.equal(h.agent.steered.length, 0);
    assert.equal(h.store.tasks[0].status, 'done');
});

test('manual tasks keep steering when a Goal is paused or complete', async () => {
    const h = harness(goal('goal-manual', { phase: 'complete', activation: 'disarmed' }));
    h.store.tasks.push({
        id: 'task-manual', sessionId: h.agent.id, description: '手动任务', status: 'active',
        mode: 'direct', source: 'manual', loopCount: 0, verifyCount: 0,
    });
    await h.stopping();
    assert.equal(h.agent.steered.length, 1);
    assert.match(h.agent.steered[0].content[0].text, /手动任务/);
    assert.equal(h.store.tasks[0].status, 'active');
});
