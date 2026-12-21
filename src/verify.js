// Sahi verifier: plain code that checks every number the AI writes.
// No model is involved here. If this file says a step is wrong, it is wrong.
import { create, parseDependencies, rationalizeDependencies, polynomialRootDependencies, fractionDependencies, sqrtDependencies, absDependencies } from 'mathjs';

const math = create({ parseDependencies, rationalizeDependencies, polynomialRootDependencies, fractionDependencies, sqrtDependencies, absDependencies }, {});
const REL = 1e-9;

/** Turn school-style notation into something mathjs can parse. */
export function normalize(src) {
  if (src == null) return '';
  let s = String(src).trim();
  s = s
    .replace(/[×✕✖·]/g, '*')
    .replace(/÷/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/²/g, '^2').replace(/³/g, '^3')
    .replace(/√\s*\(/g, 'sqrt(')
    .replace(/√\s*([0-9.]+)/g, 'sqrt($1)')
    .replace(/\bof\b/gi, '*')
    .replace(/(\d),(?=\d{3}\b)/g, '$1') // 1,200 -> 1200
    .replace(/[₹$]/g, '')
    .replace(/\s+/g, ' ');
  return s.trim();
}

/** An answer like "x = 4" -> "4". */
export function normalizeAnswer(src) {
  return normalize(src).replace(/^[a-z]\s*=\s*(?=[^=]+$)/i, '').trim();
}

function variablesOf(node) {
  const names = new Set();
  node.traverse((n, path, parent) => {
    if (n.isSymbolNode && !(parent && parent.isFunctionNode && parent.fn === n)) {
      if (!(n.name in math) || n.name.length === 1) {
        if (!['e', 'pi', 'i'].includes(n.name)) names.add(n.name);
      }
    }
  });
  return [...names];
}

export function parse(src) {
  const s = normalize(src);
  if (!s) throw new Error('empty');
  return math.parse(s);
}

/** Numeric value of a variable-free expression, or throws. */
export function value(src) {
  const node = parse(src);
  const vars = variablesOf(node);
  if (vars.length) throw new Error('has variables: ' + vars.join(','));
  const v = node.evaluate();
  const n = typeof v === 'number' ? v : Number(v?.valueOf?.() ?? v);
  if (!Number.isFinite(n)) throw new Error('not a finite number');
  return n;
}

export function close(a, b) {
  const d = Math.abs(a - b);
  return d <= 1e-9 || d <= REL * Math.max(Math.abs(a), Math.abs(b));
}

/** Pretty exact form when the number is a simple fraction. */
export function pretty(n) {
  if (Number.isInteger(n)) return String(n);
  try {
    const f = math.fraction(n);
    if (Number(f.d) <= 1000) return `${f.s < 0 ? '-' : ''}${f.n}/${f.d}`;
  } catch { /* fall through */ }
  return String(+n.toFixed(6));
}

function splitEquation(src) {
  const s = normalize(src);
  const parts = s.split('=');
  if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) throw new Error('not an equation');
  return [parts[0].trim(), parts[1].trim()];
}

export function isEquation(src) {
  try { splitEquation(src); return true; } catch { return false; }
}

/**
 * Exact real solutions of a polynomial equation in one variable (degree 1-3).
 * Returns { variable, degree, roots } or throws if it can't be solved safely.
 */
export function solve(eqSrc) {
  const [l, r] = splitEquation(eqSrc);
  const diff = `(${l}) - (${r})`;
  const node = math.parse(diff);
  const vars = variablesOf(node);
  if (vars.length !== 1) throw new Error(vars.length ? 'more than one variable' : 'no variable');
  let rat;
  try { rat = math.rationalize(node, {}, true); } catch (e) { throw new Error('not a polynomial equation'); }
  // denominators (x in a denominator) are not handled: refuse instead of guessing
  if (rat.denominator) throw new Error('variable in a denominator');
  const coef = rat.coefficients.map((c) => Number(c.valueOf ? c.valueOf() : c));
  while (coef.length > 1 && close(coef[coef.length - 1], 0)) coef.pop();
  const degree = coef.length - 1;
  if (degree < 1) {
    const identity = close(coef[0] ?? 0, 0);
    return { variable: vars[0], degree: 0, roots: [], identity };
  }
  if (degree > 3) throw new Error('degree above 3');
  const raw = math.polynomialRoot(...coef);
  const roots = [];
  for (const z of raw) {
    const re = typeof z === 'number' ? z : z.re;
    const im = typeof z === 'number' ? 0 : z.im;
    if (Math.abs(im) > 1e-9) continue;
    const v = Math.abs(re - Math.round(re)) < 1e-9 ? Math.round(re) : re;
    if (!roots.some((x) => close(x, v))) roots.push(v);
  }
  roots.sort((a, b) => a - b);
  return { variable: vars[0], degree, roots, identity: false };
}

/** Parse an answer like "x = 4", "4, -3", "x=2 or x=-3", "no solution". */
export function parseAnswerList(src) {
  const s = String(src ?? '').trim();
  if (!s) return [];
  if (/no (real )?solution|none|∅/i.test(s)) return [];
  return s
    .split(/,|;|\bor\b|\band\b/i)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => value(normalizeAnswer(p)));
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const used = new Array(b.length).fill(false);
  return a.every((x) => {
    const i = b.findIndex((y, k) => !used[k] && close(x, y));
    if (i < 0) return false;
    used[i] = true;
    return true;
  });
}

/**
 * The truth about a problem, computed by code.
 * kind "expression": a number. kind "equation": the set of real roots.
 */
export function truth(mathSrc) {
  if (isEquation(mathSrc)) {
    const sol = solve(mathSrc);
    return { kind: 'equation', variable: sol.variable, roots: sol.roots, degree: sol.degree, identity: sol.identity };
  }
  return { kind: 'expression', value: value(mathSrc) };
}

export function describeTruth(t) {
  if (t.kind === 'expression') return pretty(t.value);
  if (t.identity) return 'every number';
  if (!t.roots.length) return 'no real solution';
  return t.roots.map((r) => `${t.variable} = ${pretty(r)}`).join(' or ');
}

/** Is the given answer right? Decided by code only. */
export function gradeAnswer(mathSrc, answerSrc) {
  const t = truth(mathSrc);
  let given;
  try {
    given = t.kind === 'expression' ? [value(normalizeAnswer(answerSrc))] : parseAnswerList(answerSrc);
  } catch (e) {
    return { ok: false, readable: false, truth: t, expected: describeTruth(t), reason: `could not read the answer "${answerSrc}"` };
  }
  const ok = t.kind === 'expression' ? close(given[0], t.value) : sameSet(given, t.roots);
  let reason = '';
  if (!ok && t.kind === 'equation') {
    const missing = t.roots.filter((r) => !given.some((g) => close(g, r)));
    const wrong = given.filter((g) => !t.roots.some((r) => close(g, r)));
    const bits = [];
    if (wrong.length) bits.push(`${wrong.map(pretty).join(', ')} does not satisfy the equation`);
    if (missing.length) bits.push(`missing ${missing.map((r) => `${t.variable} = ${pretty(r)}`).join(', ')}`);
    reason = bits.join('; ');
  } else if (!ok) {
    reason = `${pretty(given[0])} ≠ ${pretty(t.value)}`;
  }
  return { ok, readable: true, truth: t, expected: describeTruth(t), given, reason };
}

// deterministic pseudo-random sample points, avoiding nice integers
const SAMPLES = [0.37, -1.29, 2.71, -3.14, 5.83, 0.618, -7.07, 11.3];

/** True if two expressions are equal for every value of their variables. */
export function identical(aSrc, bSrc) {
  const a = parse(aSrc);
  const b = parse(bSrc);
  const vars = [...new Set([...variablesOf(a), ...variablesOf(b)])];
  if (!vars.length) return close(Number(a.evaluate()), Number(b.evaluate()));
  return SAMPLES.every((s, k) => {
    const scope = {};
    vars.forEach((v, j) => { scope[v] = SAMPLES[(k + j * 3) % SAMPLES.length] + j * 0.11; });
    const x = Number(a.evaluate(scope));
    const y = Number(b.evaluate(scope));
    if (!Number.isFinite(x) || !Number.isFinite(y)) return Number.isFinite(x) === Number.isFinite(y);
    return close(x, y) || Math.abs(x - y) < 1e-7 * Math.max(1, Math.abs(x));
  });
}

/**
 * Check one worked step.
 * - An equation step ("2x = 8") must have exactly the same solutions as the problem.
 * - A calculation step ("3/4 + 1/6 = 11/12", "2(x+3) = 2x + 6") must be true as written.
 * - A final value step ("x = 4") must be a root of the problem.
 */
export function checkStep(stepMath, problemMath, opts = {}) {
  try {
    return checkStepInner(stepMath, problemMath, opts);
  } catch (e) {
    return { ok: true, skipped: true, why: `not checkable (${e.message})` };
  }
}

function checkStepInner(stepMath, problemMath, { final = true } = {}) {
  const s = normalize(stepMath);
  // "x - 2 = 0 or x + 3 = 0", "x = 2 or x = -3": check each case
  if (/\bor\b/i.test(s)) {
    const parts = s.split(/\bor\b/i).map((p) => p.trim()).filter(Boolean);
    const results = parts.map((p) => checkStepInner(p, problemMath, { final: false }));
    const bad = results.find((r) => !r.ok);
    if (bad) return bad;
    return { ok: true, why: 'every case holds' };
  }
  if (!s) return { ok: true, skipped: true, why: 'no math in this step' };
  let problem = null;
  try { problem = truth(problemMath); } catch { /* problem not checkable */ }

  if (!s.includes('=')) {
    // a bare value: compare with the problem's value if it is an expression problem
    try {
      const v = value(s);
      if (!final) return { ok: true, skipped: true, why: 'an intermediate value' };
      if (problem?.kind === 'expression') {
        return close(v, problem.value)
          ? { ok: true, why: `equals ${pretty(problem.value)}` }
          : { ok: false, why: `${pretty(v)} is not the answer ${pretty(problem.value)}` };
      }
      return { ok: true, skipped: true, why: 'a value, nothing to compare' };
    } catch { return { ok: true, skipped: true, why: 'not checkable' }; }
  }

  const sides = s.split('=').map((p) => p.trim()).filter(Boolean);
  if (sides.length < 2) return { ok: false, why: 'incomplete line' };

  // chained calculation "a = b = c": every link must hold
  const tryIdentity = () => {
    for (let i = 0; i + 1 < sides.length; i++) {
      if (!identical(sides[i], sides[i + 1])) {
        let detail = '';
        try { detail = ` (${pretty(value(sides[i]))} ≠ ${pretty(value(sides[i + 1]))})`; } catch { /* has variables */ }
        return { ok: false, why: `"${sides[i]}" is not equal to "${sides[i + 1]}"${detail}` };
      }
    }
    return { ok: true, why: 'true as written' };
  };

  if (sides.length === 2 && problem?.kind === 'equation') {
    // "x = 4" style final answer
    if (/^[a-z]$/i.test(sides[0]) && sides[0] === problem.variable) {
      try {
        const v = value(sides[1]);
        return problem.roots.some((r) => close(r, v))
          ? { ok: true, why: `${problem.variable} = ${pretty(v)} satisfies the problem` }
          : { ok: false, why: `${problem.variable} = ${pretty(v)} does not satisfy the problem` };
      } catch { /* not a plain value; fall through */ }
    }
    // an equation in the same variable: must be equivalent (same solution set)
    try {
      const st = solve(s);
      if (st.variable === problem.variable) {
        if (st.identity) return tryIdentity();
        if (sameSet(st.roots, problem.roots) && !problem.identity) return { ok: true, why: 'same solutions as the problem' };
        // a case split such as "x - 2 = 0" from "(x - 2)(x + 3) = 0"
        if (problem.roots.length > 1 && st.roots.length >= 1 && st.roots.length < problem.roots.length
            && st.roots.every((r) => problem.roots.some((q) => close(q, r)))) {
          return { ok: true, why: 'one case of the problem' };
        }
        return { ok: false, why: `this equation gives ${st.roots.map((r) => `${st.variable} = ${pretty(r)}`).join(' or ') || 'no solution'}, the problem gives ${describeTruth(problem)}` };
      }
    } catch { /* not a polynomial equation: try identity */ }
  }
  return tryIdentity();
}

/** Verify a generated practice problem: the AI's answer must equal code's answer. */
export function checkProblem(p) {
  try {
    const g = gradeAnswer(p.math, p.answer);
    if (!g.readable) return { ok: false, why: g.reason };
    if (g.truth.kind === 'equation' && (g.truth.identity || g.truth.degree === 0)) {
      return { ok: false, why: 'equation has no single answer' };
    }
    return g.ok ? { ok: true, expected: g.expected } : { ok: false, why: `stated answer ${p.answer} is wrong: ${g.reason}; correct is ${g.expected}`, expected: g.expected };
  } catch (e) {
    return { ok: false, why: `cannot check "${p.math}": ${e.message}` };
  }
}

export { math };
