// node tests/run.mjs — verifier, bank and the full agent loop with a scripted fake model.
import assert from 'node:assert/strict';
import * as V from '../src/verify.js';
import { practiceFromBank, TOPICS } from '../src/bank.js';
import { runSahi, firstWrongLine, stripPrefix, shape, sameShape } from '../src/agents.js';

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok', n, name); };

await test('grades linear answers by code', () => {
  assert.equal(V.gradeAnswer('3x - 7 = 2x + 5', 'x = 12').ok, true);
  assert.equal(V.gradeAnswer('3x − 7 = 2x + 5', '13').ok, false);
});
await test('quadratic needs every root', () => {
  assert.equal(V.gradeAnswer('x^2 + x - 6 = 0', 'x = 2').ok, false);
  assert.equal(V.gradeAnswer('x² + x − 6 = 0', 'x = 2 or x = -3').ok, true);
});
await test('fractions, percent, decimals', () => {
  assert.equal(V.gradeAnswer('3/4 + 1/6', '11/12').ok, true);
  assert.equal(V.gradeAnswer('3/4 + 1/6', '4/10').ok, false);
  assert.equal(V.gradeAnswer('20% of 450', '90').ok, true);
  assert.equal(V.gradeAnswer('0.1 * 3', '0.3').ok, true);
});
await test('equivalent equation steps pass, non-equivalent fail', () => {
  assert.equal(V.checkStep('2x = 8', '2x + 3 = 11').ok, true);
  assert.equal(V.checkStep('2x = 14', '2x + 3 = 11').ok, false);
  assert.equal(V.checkStep('x = 4', '2x + 3 = 11').ok, true);
  assert.equal(V.checkStep('x = 5', '2x + 3 = 11').ok, false);
});
await test('calculation chains are checked link by link', () => {
  assert.equal(V.checkStep('3/4 + 1/6 = 9/12 + 2/12 = 11/12', '3/4+1/6').ok, true);
  const r = V.checkStep('9/12 + 2/12 = 12/12', '3/4+1/6');
  assert.equal(r.ok, false);
  assert.match(r.why, /11\/12/);
});
await test('algebraic identities by sampling', () => {
  assert.equal(V.identical('2(x+3)', '2x+6'), true);
  assert.equal(V.identical('(x+3)^2', 'x^2+9'), false);
});
await test('first wrong line of student working', () => {
  const w = firstWrongLine(['3x - 2x = 5 - 7', 'x = -2'], '3x - 7 = 2x + 5');
  assert.equal(w.first, 0);
});
await test('bank problems are all verified, every topic', () => {
  for (const t of Object.keys(TOPICS)) {
    const ps = practiceFromBank(t, 5, 42);
    assert.equal(ps.length, 5, t);
    for (const p of ps) assert.equal(V.checkProblem(p).ok, true, `${t}: ${p.math} ${p.answer}`);
  }
});
await test('strips instruction words', () => {
  assert.equal(stripPrefix('Solve for x: 3x - 7 = 2x + 5'), '3x - 7 = 2x + 5');
});

// ---------- full loop with a scripted model ----------
function fakeModel(script) {
  const calls = [];
  const fn = async ({ agent, prompt }) => {
    calls.push({ agent, prompt });
    const next = script[agent].shift();
    if (next instanceof Error) throw next;
    return { text: JSON.stringify(next), source: 'fake' };
  };
  fn.calls = calls;
  return fn;
}

await test('loop: wrong steps are repaired, wrong practice is dropped and topped up', async () => {
  const model = fakeModel({
    coach: [
      { topic: 'linear', mistake: 'Moved -7 across without changing its sign.', mistake_hi: 'चिह्न नहीं बदला।', tip: 'Change side, change sign.',
        steps: [{ say: 'Bring x terms together', math: '3x - 2x = 5 - 7' }, { say: 'So', math: 'x = -2' }] },
      { topic: 'linear', mistake: 'x', mistake_hi: 'x', tip: 'x',
        steps: [{ say: 'Bring x terms together', math: '3x - 2x = 5 + 7' }, { say: 'Simplify', math: 'x = 12' }] },
    ],
    practice: [
      { problems: [
        { question: 'q1', math: '5x + 2 = 3x + 10', answer: 'x = 4' },
        { question: 'q2', math: '4x - 3 = 2x + 9', answer: 'x = 5' }, // wrong, true answer 6
        { question: 'q3', math: '7x + 1 = 5x + 9', answer: 'x = 4' },
      ] },
      { problems: [{ question: 'q4', math: '6x - 5 = 4x + 7', answer: 'x = 7' }] }, // wrong again (6)
      { problems: [{ question: 'q5', math: '9x = 4x + 20', answer: 'x = 3' }] }, // wrong again (4)
    ],
  });
  const events = [];
  const out = await runSahi({ problem: 'Solve for x: 3x - 7 = 2x + 5', answer: 'x = -2', working: '3x - 2x = 5 - 7\nx = -2' }, { callModel: model, onEvent: (e) => events.push(e) });
  assert.equal(out.grade.ok, false);
  assert.equal(out.working.first, 0);
  assert.equal(out.solution.verified, true);
  assert.equal(out.solution.rounds, 1);
  assert.equal(out.practice.length, 3);
  assert.equal(out.practice.filter((p) => p.source === 'ai').length, 2);
  assert.equal(out.practice.filter((p) => p.source === 'bank').length, 1);
  for (const p of out.practice) assert.equal(V.checkProblem(p).ok, true);
  assert.ok(model.calls[1].prompt.includes('proved wrong'));
  assert.ok(events.some((e) => e.agent === 'verifier' && e.status === 'reject'));
});

await test('loop: steps that stay wrong are not shown as verified', async () => {
  const bad = { topic: 'linear', mistake: 'm', mistake_hi: 'm', tip: 't', steps: [{ say: 's', math: '2x = 9' }] };
  const model = fakeModel({ coach: [bad, bad, bad], practice: [{ problems: [{ question: 'q', math: '2x = 10', answer: 'x = 5' }] }, { problems: [] }, { problems: [] }] });
  const out = await runSahi({ problem: '2x + 3 = 11', answer: '4' }, { callModel: model });
  assert.equal(out.grade.ok, true);
  assert.equal(out.solution.verified, false);
  assert.equal(out.solution.steps.length, 0);
  assert.equal(out.practice.length, 3);
});

await test('loop: model down -> code-only result, still useful', async () => {
  const model = fakeModel({ coach: [new Error('503')], practice: [] });
  const out = await runSahi({ problem: '3/4 + 1/6', answer: '4/10' }, { callModel: model });
  assert.equal(out.grade.ok, false);
  assert.equal(out.truth, '11/12');
  assert.equal(out.practice.length, 3);
  assert.ok(out.trace.events.some((e) => e.status === 'fallback'));
});

await test('loop: word problem goes through the reader agent', async () => {
  const model = fakeModel({
    reader: [{ math: '15/100 * 840', meaning: 'the discount in rupees' }],
    coach: [{ topic: 'percent', mistake: '', mistake_hi: '', tip: 'Percent means per hundred.', steps: [{ say: 'Find 15% of 840', math: '15/100 * 840 = 126' }] }],
    practice: [{ problems: [{ question: 'q', math: '10/100 * 500', answer: '50' }, { question: 'q', math: '20/100 * 300', answer: '60' }, { question: 'q', math: '25/100 * 80', answer: '20' }] }],
  });
  const out = await runSahi({ problem: 'A cricket bat costs ₹840. The shop gives 15% off. How much is the discount?', answer: '126' }, { callModel: model });
  assert.equal(out.problemMath, '15/100 * 840');
  assert.equal(out.grade.ok, true);
  assert.equal(out.solution.verified, true);
});

await test('offline: no model at all', async () => {
  const out = await runSahi({ problem: 'x^2 - 5x + 6 = 0', answer: 'x = 2 or x = 3' }, { offline: true });
  assert.equal(out.grade.ok, true);
  assert.equal(out.practice.length, 3);
});

await test('an intermediate bare value is not compared with the answer', () => {
  assert.equal(V.checkStep('15/100', '15/100 * 840', { final: false }).ok, true);
  assert.equal(V.checkStep('15/100', '15/100 * 840', { final: true }).ok, false);
});

await test('case splits and "or" answers in steps', () => {
  assert.equal(V.checkStep('x - 2 = 0', 'x^2 + x - 6 = 0').ok, true);
  assert.equal(V.checkStep('x - 2 = 0 or x + 3 = 0', 'x^2 + x - 6 = 0').ok, true);
  assert.equal(V.checkStep('x = 2 or x = -3', 'x^2 + x - 6 = 0').ok, true);
  assert.equal(V.checkStep('x = 2 or x = 3', 'x^2 + x - 6 = 0').ok, false);
  assert.equal(V.checkStep('x - 5 = 0', 'x^2 + x - 6 = 0').ok, false);
});
await test('unparseable step never crashes', () => {
  const r = V.checkStep('x ≥≥ ??', 'x + 1 = 2');
  assert.equal(r.skipped, true);
});

await test('practice must practise the same skill', () => {
  const o = shape('3x - 7 = 2x + 5');
  assert.equal(sameShape(o, shape('x - 5 = -3')).ok, false);
  assert.equal(sameShape(o, shape('5x + 2 = 3x + 10')).ok, true);
  assert.equal(sameShape(shape('x^2 + x - 6 = 0'), shape('2x = 8')).ok, false);
});

await test('loop: off-skill practice is rejected even when its answer is right', async () => {
  const model = fakeModel({
    coach: [{ topic: 'linear', mistake: 'm', mistake_hi: 'म', tip: 't', steps: [{ say: 's', math: 'x = 12' }] }],
    practice: [{ problems: [{ question: 'q', math: 'x - 5 = -3', answer: 'x = 2' }, { question: 'q', math: '5x + 2 = 3x + 10', answer: 'x = 4' }] },
      { problems: [] }, { problems: [] }],
  });
  const out = await runSahi({ problem: '3x - 7 = 2x + 5', answer: '12' }, { callModel: model });
  assert.ok(!out.practice.some((p) => p.math === 'x - 5 = -3'));
  assert.ok(out.practice.some((p) => p.math === '5x + 2 = 3x + 10'));
  assert.equal(out.practice.length, 3);
});

console.log(`\n${n} tests passed`);
