import test from 'node:test';
import assert from 'node:assert/strict';
import { runVerification, resumeActiveTasks, wakeStalledTask, runWatchdog } from '../contrib/dsh-task-reliability/lib/verify.js';

function makeTask(overrides = {}) {
    return {
        id: 'task-auto', sessionId: 'session-main', description: '完成目标', status: 'active',
        mode: 'direct', source: 'auto', goalId: 'goal-one', loopCount: 0, verifyCount: 0,
        lastSteerAt: 0, resumeAt: 0, createdAt: 1000, updatedAt: Date.now(), ...overrides,
    };
}

function activeGoal(id = 'goal-one', overrides = {}) {
    return { id, phase: 'active', activation: 'armed', objective: '完成目标', createdAt: 1000, ...overrides };
}

function makeAgent() {
    return {
        id: 'session-main', session: { header: {} }, steered: [], followed: [],
        steer(message) { this.steered.push(message); },
        followup(message) { this.followed.push(message); },
        async whenIdle() {},
    };
}

test('verification does not steer if its Goal closes while the verifier is running', async () => {
    const holder = { value: activeGoal() };
    const main = makeAgent();
    const task = makeTask({ status: 'checking', mode: 'verify' });
    const saved = [];
    const emitted = [];
    let disposed = 0;
    const verifier = {
        followup() { holder.value = activeGoal('goal-one', { phase: 'paused', activation: 'disarmed' }); },
        session: { events: [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '{"verdict":"blocking","reason":"还缺测试"}' }] } } }] },
        async whenIdle() {},
    };
    const ctx = {
        get(name) {
            if (name === 'goals') return { get: () => holder.value };
            if (name === 'agents') return { create: async () => ({ agent: verifier, dispose: async () => { disposed += 1; } }) };
            return undefined;
        },
        logger: { info() {}, warn() {} },
    };
    await runVerification(ctx, { tasks: [task] }, task, main, () => saved.push(structuredClone(task)), (type, data) => emitted.push({ type, data }), { verifyAdvisorySilent: true });
    assert.equal(main.steered.length, 0);
    assert.equal(disposed, 1);
    assert.equal(task.status, 'paused');
    assert.equal(task.stopReason, 'goal-paused');
    assert.equal(task.verifyCount, 0, 'a stopped verification must not consume a retry budget');
    assert.ok(saved.length >= 1);
});

test('restart resume wakes manual tasks but retires stale or unbound automatic tasks', async () => {
    const live = makeAgent();
    const resumed = [];
    const ctx = {
        get(name) {
            if (name === 'goals') return { get: () => activeGoal('goal-one', { phase: 'complete', activation: 'disarmed' }) };
            if (name === 'agents') return {
                get: () => live,
                resume: async (arg) => { resumed.push(arg); return { agent: makeAgent() }; },
            };
            return undefined;
        },
        logger: { info() {}, warn() {} },
    };
    // 已唤醒过的旧自动任务 resumeAt 非零，不会再 followup；启动时仍必须
    // 校验 Goal 并把它从 active 收束，否则关闭持续模式后它仍是活动任务。
    const bound = makeTask({ resumeAt: 1234 });
    const legacy = makeTask({ id: 'task-legacy', resumeAt: 0 });
    delete legacy.goalId;
    const manual = makeTask({ id: 'task-manual', source: 'manual', goalId: undefined });
    const store = { tasks: [bound, legacy, manual] };
    let saves = 0;
    await resumeActiveTasks(ctx, store, () => { saves += 1; }, () => {});
    assert.equal(resumed.length, 0);
    assert.equal(live.followed.length, 1, 'only the manual task is woken');
    assert.match(live.followed[0].content[0].text, /系统重启/);
    assert.equal(bound.status, 'done');
    assert.equal(bound.stopReason, 'goal-complete');
    assert.equal(legacy.status, 'done');
    assert.equal(manual.status, 'active');
    assert.ok(manual.resumeAt > 0);
    assert.ok(saves >= 2);
});

test('watchdog fails closed for stale auto tasks without touching manual wakeups', async () => {
    const live = makeAgent();
    const holder = { value: activeGoal('goal-other') };
    const ctx = {
        get(name) {
            if (name === 'goals') return { get: () => holder.value };
            if (name === 'agents') return { get: () => live, create: async () => ({}), resume: async () => ({ agent: live }) };
            return undefined;
        },
        logger: { info() {}, warn() {} },
    };
    const auto = makeTask({ goalId: 'goal-one', createdAt: 500, updatedAt: 0 });
    let saves = 0;
    const wokeAuto = await wakeStalledTask(ctx, auto, () => { saves += 1; }, () => {});
    assert.equal(wokeAuto, false);
    assert.equal(auto.status, 'paused');
    assert.equal(auto.stopReason, 'goal-replaced');
    assert.equal(live.followed.length, 0);

    const manual = makeTask({ id: 'task-manual', source: 'manual', goalId: undefined, updatedAt: 0 });
    const wokeManual = await wakeStalledTask(ctx, manual, () => { saves += 1; }, () => {});
    assert.equal(wokeManual, true);
    assert.equal(manual.status, 'active');
    assert.equal(live.followed.length, 1);
    assert.match(live.followed[0].content[0].text, /继续完成之前的任务/);
    assert.ok(saves >= 2);
});

test('watchdog scans past a retired auto task and still wakes a due manual task', async () => {
    const live = makeAgent();
    const ctx = {
        get(name) {
            if (name === 'goals') return { get: () => undefined };
            if (name === 'agents') return { get: () => live, create: async () => ({}), resume: async () => ({ agent: live }) };
            return undefined;
        },
        logger: { info() {}, warn() {} },
    };
    const auto = makeTask({ updatedAt: 0 });
    const manual = makeTask({ id: 'task-manual', source: 'manual', goalId: undefined, updatedAt: 0 });
    const store = { tasks: [auto, manual] };
    await runWatchdog(ctx, store, () => {}, { stallTimeoutMs: 1 }, () => {}, 1000);
    assert.equal(auto.status, 'paused');
    assert.equal(auto.stopReason, 'goal-missing');
    assert.equal(manual.status, 'active');
    assert.equal(live.followed.length, 1);
});
