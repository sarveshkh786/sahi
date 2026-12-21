// Gemini through Firebase AI Logic, protected by App Check. Retries, timeouts, JSON-only replies.
import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getAI, getGenerativeModel, GoogleAIBackend } from 'firebase/ai';
import { FIREBASE_CONFIG, RECAPTCHA_SITE_KEY, MODEL } from './config.js';

let ai = null;
function init() {
  if (ai) return ai;
  const app = initializeApp(FIREBASE_CONFIG);
  initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY), isTokenAutoRefreshEnabled: true });
  ai = getAI(app, { backend: new GoogleAIBackend() });
  return ai;
}

const TEMPS = { reader: 0, coach: 0.3, practice: 0.7 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function retryable(err) {
  const m = String(err?.message || err);
  return /429|500|502|503|504|RESOURCE_EXHAUSTED|UNAVAILABLE|fetch|network|timeout|aborted/i.test(m);
}

/** callModel({agent, system, prompt, schema}) -> {text, source} */
export async function callModel({ agent, system, prompt, schema }) {
  const model = getGenerativeModel(init(), {
    model: MODEL,
    systemInstruction: system,
    generationConfig: {
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
      temperature: TEMPS[agent] ?? 0.3,
    },
  }, { timeout: 30000 });
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await model.generateContent(prompt);
      const text = res.response.text();
      return { text, source: res.response.inferenceSource || 'in_cloud' };
    } catch (e) {
      last = e;
      if (!retryable(e) || attempt === 2) break;
      await sleep(800 * 2 ** attempt + Math.random() * 300);
    }
  }
  throw last;
}
