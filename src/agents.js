// Sahi orchestrator: four model agents, one code verifier, and a trace of everything.
// The model is injected (callModel), so the same loop runs in the browser and in tests.
import { gradeAnswer, checkStep, checkProblem, truth, describeTruth, normalize, isEquation, value } from './verify.js';
import { practiceFromBank, guessTopic, TOPICS } from './bank.js';

export const MAX_REPAIRS = 2;

// ---------- schemas (JSON Schema, sent as responseJsonSchema) ----------
const READER_SCHEMA = {
  type: 'object',
  properties: {
    math: { type: 'string', description: 'One expression or one equation in x, ASCII math (e.g. "3x - 7 = 2x + 5", "3/4 + 1/6", "15/100 * 840"). Empty if impossible.' },
    meaning: { type: 'string', description: 'What the variable or the result means, in one short sentence.' },
  },
  required: ['math', 'meaning'],
};

const STEP = {
  type: 'object',
  properties: {
    say: { type: 'string', description: 'One short sentence a 13-year-old understands.' },
    math: { type: 'string', description: 'The math line for this step, ASCII. Either an equation with the same solutions as the problem (e.g. "3x - 2x = 5 + 7"), a calculation that is true as written (e.g. "9/12 + 2/12 = 11/12"), or the final "x = 12". Empty if the step has no math.' },
  },
  required: ['say', 'math'],
};

const COACH_SCHEMA = {
  type: 'object',
  properties: {
    topic: { type: 'string', enum: Object.keys(TOPICS) },
    mistake: { type: 'string', description: 'The likely misconception in one sentence, in English. Empty if the answer was right.' },
    mistake_hi: { type: 'string', description: 'The same sentence in simple Hindi written ONLY in Devanagari script (देवनागरी), never in Roman letters.' },
    tip: { type: 'string', description: 'One memorable tip to avoid it next time.' },
    steps: { type: 'array', items: STEP, description: '3 to 7 steps of a correct worked solution.' },
  },
  required: ['topic', 'mistake', 'mistake_hi', 'tip', 'steps'],
};

const PRACTICE_SCHEMA = {
  type: 'object',
  properties: {
    problems: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The question as the student sees it. Indian context welcome (₹, cricket, school).' },
          math: { type: 'string', description: 'The exact expression or equation in x that the question asks for, ASCII.' },
          answer: { type: 'string', description: 'The final answer, e.g. "x = 4", "11/12", "x = -3 or x = 2".' },
        },
        required: ['question', 'math', 'answer'],
      },
    },
  },
  required: ['problems'],
};

const SYSTEM = `You are part of Sahi, a maths tutor for Indian school students (classes 6-10).
Plain code checks every number you write. Write math in plain ASCII: * for multiply, / for divide, ^ for powers, x as the only variable.
Never invent facts about the student. Be kind and brief.`;

// ---------- trace ----------
export class Trace {
  constructor(onEvent) { this.events = []; this.onEvent = onEvent || (() => {}); this.t0 = Date.now(); }
  add(agent, status, detail, extra = {}) {
    const e = { t: Date.now() - this.t0, agent, status, detail, ...extra };
    this.events.push(e);
    this.onEvent(e);
    return e;
  }
}

async function ask(callModel, trace, agent, prompt, schema) {
  const start = Date.now();
  trace.add(agent, 'call', 'asking the model');
  const res = await callModel({ agent, system: SYSTEM, prompt, schema });
  const ms = Date.now() - start;
  let data;
  try { data = typeof res.text === 'string' ? JSON.parse(res.text) : res.json; } catch (e) {
    trace.add(agent, 'error', 'reply was not valid JSON', { ms });
    throw new Error(`${agent}: invalid JSON`);
  }
  trace.add(agent, 'ok', 'structured reply received', { ms, source: res.source });
  return data;
}

function looksLikeMath(s) {
  const n = normalize(s);
  if (!n || /[a-wyz]{2,}/i.test(n.replace(/sqrt/g, ''))) return false;
  try { truth(n); return true; } catch { return false; }
}

export function stripPrefix(s) {
  return String(s || '').replace(/^\s*(please\s+)?(solve|find|work out|simplify|calculate|evaluate)(\s+for\s+[a-z])?\s*:?\s*/i, '').trim();
}

/** Find the first line of the student's working that code proves wrong. */
export function firstWrongLine(lines, problemMath) {
  const results = [];
  let first = -1;
  lines.forEach((line, i) => {
    const r = checkStep(line, problemMath);
    results.push({ line, ...r });
    if (first < 0 && !r.ok) first = i;
  });
  return { results, first };
}

/** Verify a worked solution; ask the coach to repair the steps code rejects. */
async function verifiedSteps(callModel, trace, problemMath, coach, ctxPrompt) {
  let steps = coach.steps || [];
  for (let round = 0; ; round++) {
    const lastIdx = steps.map((s) => !!normalize(s.math)).lastIndexOf(true);
    const checked = steps.map((s, i) => ({ ...s, check: checkStep(s.math, problemMath, { final: i === lastIdx }) }));
    const bad = checked.filter((s) => !s.check.ok);
    const lastMath = [...checked].reverse().find((s) => s.math && !s.check.skipped);
    if (!bad.length) {
      trace.add('verifier', 'ok', `all ${checked.length} steps checked by code`);
      return { steps: checked, verified: true, rounds: round };
    }
    trace.add('verifier', 'reject', `${bad.length} step(s) wrong: ${bad.map((b) => `"${b.math}" (${b.check.why})`).join('; ')}`);
    if (round >= MAX_REPAIRS) {
      trace.add('verifier', 'fallback', 'stopped after repairs; showing only the final answer from code');
      return { steps: checked.filter((s) => s.check.ok), verified: false, rounds: round, lastMath };
    }
    const fix = await ask(callModel, trace, 'coach', `${ctxPrompt}
Your previous worked solution had steps that plain code proved wrong:
${bad.map((b) => `- "${b.math}": ${b.check.why}`).join('\n')}
The true answer, computed by code, is: ${describeTruth(truth(problemMath))}.
Rewrite the whole worked solution so every math line is correct.`, COACH_SCHEMA);
    steps = fix.steps || [];
  }
}

/** Shape of a problem, used to keep practice on the same skill. */
export function shape(mathSrc) {
  try {
    const t = truth(mathSrc);
    if (t.kind === 'expression') return { kind: 'expression', fractions: /\d\s*\/\s*\d/.test(mathSrc) };
    const [l, r] = normalize(mathSrc).split('=');
    const v = t.variable;
    const re = new RegExp(`\\b\\d*${v}\\b|\\b${v}\\b`);
    return { kind: 'equation', degree: t.degree, bothSides: re.test(l) && re.test(r) };
  } catch { return null; }
}

export function sameShape(orig, cand) {
  if (!orig || !cand || orig.kind !== cand.kind) return { ok: false, why: `should be ${orig?.kind === 'equation' ? 'an equation' : 'a calculation'} like the original` };
  if (orig.kind === 'equation') {
    if (orig.degree !== cand.degree) return { ok: false, why: `should be degree ${orig.degree} like the original` };
    if (orig.bothSides && !cand.bothSides) return { ok: false, why: 'should have x on both sides like the original' };
  } else if (orig.fractions && !cand.fractions) return { ok: false, why: 'should use fractions like the original' };
  return { ok: true };
}

/** Ask for practice; keep only problems whose stated answer code agrees with. */
async function verifiedPractice(callModel, trace, topic, mistake, n = 3, original = '') {
  const kept = [];
  let request = `Write ${n + 1} new practice problems on "${TOPICS[topic] || topic}" that target this mistake: "${mistake || 'general practice'}".
${original ? `They must be the same type and difficulty as the student's problem "${original}" (same structure, different numbers), so the student practises exactly the step they got wrong.
` : ''}Mostly plain equations or calculations; at most one short word problem, and only if it is clear. Each must have exactly one correct answer and a math field code can check. Keep numbers friendly.`;
  for (let round = 0; round <= MAX_REPAIRS && kept.length < n; round++) {
    let data;
    try { data = await ask(callModel, trace, 'practice', request, PRACTICE_SCHEMA); } catch (e) {
      trace.add('practice', 'error', e.message); break;
    }
    const rejected = [];
    for (const p of data.problems || []) {
      if (kept.length >= n) break;
      const c = checkProblem(p);
      const sh = original ? sameShape(shape(original), shape(p.math)) : { ok: true };
      if (c.ok && !sh.ok) { rejected.push({ p, why: `not the same skill: ${sh.why}` }); continue; }
      if (c.ok) kept.push({ ...p, topic, source: 'ai', expected: c.expected });
      else rejected.push({ p, why: c.why });
    }
    trace.add('verifier', rejected.length ? 'reject' : 'ok',
      rejected.length ? `kept ${kept.length}, rejected ${rejected.length}: ${rejected.map((r) => r.why).join('; ')}` : `all practice answers match code`);
    if (!rejected.length || kept.length >= n) break;
    request = `These practice problems had answers that plain code proved wrong:
${rejected.map((r) => `- ${r.p.math} with answer "${r.p.answer}": ${r.why}`).join('\n')}
Write ${n - kept.length} replacement problems on "${TOPICS[topic] || topic}" for the mistake "${mistake}". Double-check each answer.`;
  }
  if (kept.length < n) {
    const extra = practiceFromBank(topic, n - kept.length);
    trace.add('bank', 'ok', `added ${extra.length} code-generated problem(s)`);
    kept.push(...extra);
  }
  return kept;
}

/**
 * Main entry: check a student's answer and working, explain, and give practice.
 * input: { problem, answer, working }   (working: string, one step per line)
 */
export async function runSahi(input, { callModel, onEvent, offline = false } = {}) {
  const trace = new Trace(onEvent);
  const out = { trace };

  // 1. Read the problem: code first, the reader agent only for word problems.
  let problemMath = '';
  const stripped = stripPrefix(input.problem);
  if (looksLikeMath(stripped)) {
    problemMath = normalize(stripped);
    trace.add('reader', 'code', `read as math: ${problemMath}`);
  } else {
    if (offline || !callModel) throw new Error('This looks like a word problem. Sahi needs the AI to read it; type it as math (for example 3x - 7 = 2x + 5) to use offline mode.');
    const r = await ask(callModel, trace, 'reader', `Turn this school maths problem into one expression or one equation in x.\nProblem: ${input.problem}`, READER_SCHEMA);
    if (!r.math || !looksLikeMath(r.math)) throw new Error('Sahi could not turn this problem into maths it can check.');
    problemMath = normalize(r.math);
    out.readerMeaning = r.meaning;
    trace.add('reader', 'ai', `AI read it as: ${problemMath} (${r.meaning}). The AI chose this equation; please check it matches the question.`);
  }
  out.problemMath = problemMath;
  const t = truth(problemMath);
  out.truth = describeTruth(t);

  // 2. Grade the answer by code.
  const grade = gradeAnswer(problemMath, input.answer || '');
  out.grade = grade;
  trace.add('verifier', grade.ok ? 'ok' : 'reject', grade.ok ? `answer is correct (${out.truth})` : `answer is wrong: ${grade.reason}. Correct: ${out.truth}`);

  // 3. Find the first wrong line of working by code.
  const lines = String(input.working || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  out.working = lines.length ? firstWrongLine(lines, problemMath) : { results: [], first: -1 };
  if (lines.length) {
    const w = out.working;
    trace.add('verifier', w.first < 0 ? 'ok' : 'reject', w.first < 0 ? `all ${lines.length} working lines are valid` : `first wrong line is line ${w.first + 1}: "${lines[w.first]}" — ${w.results[w.first].why}`);
  }

  const topicGuess = guessTopic(problemMath);
  if (offline || !callModel) {
    out.coach = { topic: topicGuess, mistake: '', mistake_hi: '', tip: '', steps: [] };
    out.solution = { steps: [], verified: false, offline: 'offline' };
    out.practice = practiceFromBank(topicGuess, 3);
    trace.add('bank', 'ok', 'offline: practice made by code');
    return out;
  }

  // 4. Coach agent explains, with the verdict and the wrong line handed to it by code.
  const ctx = `Problem: ${input.problem}
As math: ${problemMath}
Student's answer: ${input.answer || '(none)'}
Verdict from code: ${grade.ok ? 'CORRECT' : `WRONG — ${grade.reason}`}. True answer: ${out.truth}.
${lines.length ? `Student's working:\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}\n` : ''}${out.working.first >= 0 ? `Code found the first wrong line: line ${out.working.first + 1} "${lines[out.working.first]}" (${out.working.results[out.working.first].why}).\n` : ''}`;
  let coach;
  try {
    coach = await ask(callModel, trace, 'coach', `${ctx}
Explain the most likely misconception (none if correct), give one tip, and write a short correct worked solution.`, COACH_SCHEMA);
  } catch (e) {
    trace.add('coach', 'fallback', 'model unavailable; using code-only result');
    out.coach = { topic: topicGuess, mistake: '', mistake_hi: '', tip: '', steps: [] };
    out.solution = { steps: [], verified: false, offline: 'down' };
    out.practice = practiceFromBank(topicGuess, 3);
    return out;
  }
  if (!TOPICS[coach.topic]) coach.topic = topicGuess;
  out.coach = coach;

  // 5. Verify the worked solution; repair what code rejects.
  out.solution = await verifiedSteps(callModel, trace, problemMath, coach, ctx);

  // 6. Practice agent; keep only what code verifies, top up from the bank.
  out.practice = await verifiedPractice(callModel, trace, coach.topic, coach.mistake, 3, problemMath);
  trace.add('sahi', 'done', `finished in ${((Date.now() - trace.t0) / 1000).toFixed(1)} s`);
  return out;
}

/** Check one practice attempt; code only. */
export function checkPractice(problem, attempt) {
  return gradeAnswer(problem.math, attempt);
}

export { isEquation, value };
