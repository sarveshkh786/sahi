import { runSahi, checkPractice } from './agents.js';
import { callModel } from './model.js';
import { TOPICS } from './bank.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

const EXAMPLES = [
  { label: 'Sign slip in an equation', problem: 'Solve for x: 3x - 7 = 2x + 5', answer: 'x = -2', working: '3x - 2x = 5 - 7\nx = -2' },
  { label: 'Adding fractions', problem: '3/4 + 1/6', answer: '4/10', working: '3/4 + 1/6 = 4/10' },
  { label: 'Word problem', problem: 'A cricket bat costs ₹840. The shop gives 15% off. How many rupees is the discount?', answer: '126', working: '' },
  { label: 'Missing a root', problem: 'x^2 + x - 6 = 0', answer: 'x = 2', working: '(x - 2)(x + 3) = 0\nx = 2' },
];

const AGENT_LABEL = { reader: 'Reader agent', coach: 'Coach agent', practice: 'Practice agent', verifier: 'Code verifier', bank: 'Offline bank', sahi: 'Sahi' };

function renderExamples() {
  const box = $('#examples');
  for (const ex of EXAMPLES) {
    const b = el('button', 'chip', ex.label);
    b.type = 'button';
    b.addEventListener('click', () => {
      $('#problem').value = ex.problem; $('#answer').value = ex.answer; $('#working').value = ex.working;
    });
    box.append(b);
  }
}

function traceRow(e) {
  const row = el('li', `ev ev-${e.status} ag-${e.agent}`);
  row.append(el('span', 'ev-t', `${(e.t / 1000).toFixed(1)}s`));
  row.append(el('span', 'ev-a', AGENT_LABEL[e.agent] || e.agent));
  row.append(el('span', 'ev-s', e.status));
  const d = el('span', 'ev-d', e.detail + (e.ms ? ` · ${e.ms} ms` : '') + (e.source ? ` · ${e.source}` : ''));
  row.append(d);
  $('#trace').append(row);
  $('#trace').scrollTop = $('#trace').scrollHeight;
}

function badge(ok, text) { return el('span', `badge ${ok ? 'good' : 'bad'}`, text); }

function renderResult(out) {
  const res = $('#result');
  res.replaceChildren();

  // verdict
  const v = el('section', `card verdict ${out.grade.ok ? 'good' : 'bad'}`);
  v.append(el('div', 'kicker', 'Checked by code, not by AI'));
  v.append(el('h2', null, out.grade.ok ? '✓ Correct' : '✗ Not yet'));
  v.append(el('p', null, out.grade.ok ? `Your answer is right: ${out.truth}.` : `${out.grade.reason ? out.grade.reason[0].toUpperCase() + out.grade.reason.slice(1) + '. ' : ''}The correct answer is ${out.truth}.`));
  const pm = el('p', 'muted', `Read as: ${out.problemMath}`);
  if (out.readerMeaning) pm.textContent += ` — the Reader agent's equation (${out.readerMeaning}). Check it matches the question.`;
  v.append(pm);
  res.append(v);

  // working lines
  if (out.working.results.length) {
    const w = el('section', 'card');
    w.append(el('h3', null, 'Your working, line by line'));
    const ol = el('ol', 'lines');
    out.working.results.forEach((r, i) => {
      const li = el('li', i === out.working.first ? 'first-wrong' : '');
      li.append(el('code', null, r.line));
      li.append(r.skipped ? el('span', 'badge neutral', 'not checked') : badge(r.ok, r.ok ? '✓' : (i === out.working.first ? '✗ first mistake' : '✗')));
      if (!r.ok) li.append(el('div', 'why', r.why));
      ol.append(li);
    });
    w.append(ol);
    res.append(w);
  }

  // coach
  const c = out.coach;
  if (c && (c.mistake || c.tip)) {
    const s = el('section', 'card coach');
    s.append(el('h3', null, out.grade.ok ? 'Coach' : 'What probably went wrong'));
    if (c.mistake) s.append(el('p', 'mistake', c.mistake));
    if (c.mistake_hi && /[\u0900-\u097F]/.test(c.mistake_hi)) { const p = el('p', 'hi', c.mistake_hi); p.lang = 'hi'; s.append(p); }
    if (c.tip) s.append(el('p', 'tip', `Tip: ${c.tip}`));
    s.append(el('p', 'muted small', `Topic: ${TOPICS[c.topic] || c.topic}`));
    res.append(s);
  }

  // solution
  if (out.solution) {
    const s = el('section', 'card');
    s.append(el('h3', null, 'Worked solution'));
    if (out.solution.steps.length) {
      const ol = el('ol', 'steps');
      for (const st of out.solution.steps) {
        const li = el('li');
        li.append(el('div', 'say', st.say));
        if (st.math) {
          const row = el('div', 'mrow');
          row.append(el('code', null, st.math));
          row.append(st.check?.skipped ? el('span', 'badge neutral', st.check.why === 'an intermediate value' ? 'intermediate value' : 'not checked') : badge(true, '✓ checked'));
          li.append(row);
        }
        ol.append(li);
      }
      s.append(ol);
    }
    if (out.solution.offline) {
      s.append(el('p', 'muted', out.solution.offline === 'offline'
        ? `Offline mode: only code ran, so there is no AI explanation. The correct answer, worked out by code, is ${out.truth}.`
        : `The AI is not reachable right now, so Sahi shows what code can prove: the correct answer is ${out.truth}.`));
    } else s.append(el('p', 'muted small', out.solution.verified
      ? `Every math line above was checked by code${out.solution.rounds ? ` (the AI's first draft had mistakes; code sent them back ${out.solution.rounds}×)` : ''}.`
      : (out.solution.steps.length ? 'Only the lines code could confirm are shown.' : `Sahi could not get a worked solution that code agrees with, so it shows only the answer from code: ${out.truth}.`)));
    res.append(s);
  }

  // practice
  const p = el('section', 'card');
  p.append(el('h3', null, 'Practice: 3 more like this'));
  p.append(el('p', 'muted small', 'Every answer key here was checked by code before you see it.'));
  const list = el('ol', 'practice');
  for (const q of out.practice) {
    const li = el('li');
    li.append(el('div', 'q', q.question));
    if (q.math && !q.question.replace(/\s/g, '').includes(q.math.replace(/\s/g, ''))) li.append(el('div', 'qm', `Checked as: ${q.math}`));
    const form = el('form', 'try');
    const input = el('input'); input.placeholder = 'Your answer'; input.setAttribute('aria-label', 'Your answer');
    const btn = el('button', 'small-btn', 'Check');
    const msg = el('span', 'try-msg');
    form.append(input, btn, msg);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const g = checkPractice(q, input.value);
      msg.className = `try-msg ${g.ok ? 'good' : 'bad'}`;
      msg.textContent = g.ok ? '✓ Correct' : (g.readable ? '✗ Try again' : '? Type a number or x = …');
    });
    li.append(form);
    li.append(el('span', 'src', q.source === 'ai' ? 'written by the Practice agent · answer verified by code' : 'made by code · offline'));
    list.append(li);
  }
  p.append(list);
  res.append(p);
}

async function onSubmit(ev) {
  ev.preventDefault();
  const btn = $('#go');
  const problem = $('#problem').value.trim();
  if (!problem) { $('#problem').focus(); return; }
  btn.disabled = true; btn.textContent = 'Checking…';
  $('#trace').replaceChildren();
  $('#error').hidden = true;
  $('#result').replaceChildren(el('p', 'muted', 'The agents are working. Watch the trace →'));
  const offline = $('#offline').checked || !navigator.onLine;
  try {
    const out = await runSahi({ problem, answer: $('#answer').value, working: $('#working').value },
      { callModel: offline ? null : callModel, offline, onEvent: traceRow });
    renderResult(out);
  } catch (e) {
    $('#result').replaceChildren();
    $('#error').hidden = false;
    $('#error').textContent = e.message || String(e);
  } finally {
    btn.disabled = false; btn.textContent = 'Check my work';
  }
}

renderExamples();
$('#form').addEventListener('submit', onSubmit);
if (!navigator.onLine) $('#offline').checked = true;
window.addEventListener('offline', () => { $('#offline').checked = true; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
window.Sahi = { runSahi };
