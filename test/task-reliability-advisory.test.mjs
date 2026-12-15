import test from 'node:test';
import assert from 'node:assert/strict';
import { parseConclusion, classifyConclusion } from '../contrib/dsh-task-reliability/lib/verdict.js';

test('new verifier verdicts: pass, blocking, advisory', () => {
    assert.deepEqual(parseConclusion('{"verdict":"pass","reason":"全部通过"}'), {
        kind: 'pass', done: true, advisory: false, blocking: false, reason: '全部通过',
    });
    assert.deepEqual(parseConclusion('{"verdict":"blocking","reason":"登录仍未实现"}'), {
        kind: 'blocking', done: false, advisory: false, blocking: true, reason: '登录仍未实现',
    });
    assert.deepEqual(parseConclusion('{"verdict":"advisory","reason":"可选：补充图标"}'), {
        kind: 'advisory', done: true, advisory: true, blocking: false, reason: '可选：补充图标',
    });
});

test('legacy {done, reason} verdicts remain compatible', () => {
    assert.equal(classifyConclusion({ done: true, reason: '完成' }).kind, 'pass');
    assert.equal(classifyConclusion({ done: false, reason: '缺测试' }).kind, 'blocking');
    assert.equal(classifyConclusion({ done: false, severity: 'advisory', reason: '可选项' }).kind, 'advisory');
    assert.equal(classifyConclusion({ done: false, severity: 'minor', reason: '小建议' }).kind, 'advisory');
});

test('explicit verdict wins over contradictory legacy fields', () => {
    assert.equal(classifyConclusion({ verdict: 'blocking', done: true, reason: '核心失败' }).kind, 'blocking');
    assert.equal(classifyConclusion({ verdict: 'pass', done: false, reason: '已做完' }).kind, 'pass');
    assert.equal(classifyConclusion({ verdict: 'advisory', done: false, reason: '仅打磨' }).kind, 'advisory');
});

test('malformed or unknown conclusions cannot be mistaken for advisory', () => {
    assert.equal(parseConclusion(''), undefined);
    assert.equal(parseConclusion('not json'), undefined);
    assert.equal(parseConclusion('{"reason":"缺少判定"}'), undefined);
    assert.equal(parseConclusion('{"verdict":"unknown"}'), undefined);
    // An unknown label with a legacy done:false still fails closed as blocking.
    assert.equal(parseConclusion('{"verdict":"unknown","done":false}').kind, 'blocking');
    assert.equal(parseConclusion('[1,2,3]'), undefined);
});

test('parseConclusion extracts the final JSON object from surrounding prose', () => {
    const conclusion = parseConclusion('分析完毕。\n```json\n{"verdict":"advisory","reason":"可选优化命名"}\n```');
    assert.equal(conclusion.kind, 'advisory');
    assert.equal(conclusion.reason, '可选优化命名');
});
