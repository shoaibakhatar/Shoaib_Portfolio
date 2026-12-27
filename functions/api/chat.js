// Cloudflare Pages Function: /api/chat
// Proxies StructBot questions to Google Gemini using encrypted env secret GEMINI_API_KEY.
// Includes origin check, per-IP rate limiting (per-minute + daily), and optional KV backing.

const ALLOWED_ORIGINS = new Set([
  'https://shoaibakhatar.com.np',
  'https://www.shoaibakhatar.com.np',
  'https://shoaib-cv.pages.dev'
]);

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PER_MIN = 8;
const MAX_PER_DAY_IP = 40;
const MAX_INPUT_CHARS = 500;

const ipMinuteHits = new Map();
const ipDayHits = new Map();
let globalDayBucket = 0;
let globalDayCount = 0;

function getCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allow = !origin || ALLOWED_ORIGINS.has(origin) || origin.endsWith('.shoaib-cv.pages.dev') || origin.startsWith('http://localhost') || origin.startsWith('http://127.0.0.1');
  return {
    'Access-Control-Allow-Origin': allow && origin ? origin : 'https://shoaibakhatar.com.np',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json'
  };
}

function isOriginAllowed(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  return (
    ALLOWED_ORIGINS.has(origin) ||
    origin.endsWith('.shoaib-cv.pages.dev') ||
    origin.startsWith('http://localhost') ||
    origin.startsWith('http://127.0.0.1')
  );
}

async function checkRateLimits(ip, env) {
  const now = Date.now();
  const minBucket = Math.floor(now / MINUTE_MS);
  const dayBucket = Math.floor(now / DAY_MS);
  const globalMaxDay = parseInt(env.CHAT_DAILY_LIMIT || '250', 10) || 250;

  // Optional KV-backed global rate limit if bound as RATE_LIMIT_KV
  if (env && env.RATE_LIMIT_KV) {
    const mk = `chat:m:${ip}:${minBucket}`;
    const dk = `chat:d:${ip}:${dayBucket}`;
    const gk = `chat:g:${dayBucket}`;

    const [mc, dc, gc] = await Promise.all([
      env.RATE_LIMIT_KV.get(mk).then((v) => parseInt(v || '0', 10)),
      env.RATE_LIMIT_KV.get(dk).then((v) => parseInt(v || '0', 10)),
      env.RATE_LIMIT_KV.get(gk).then((v) => parseInt(v || '0', 10))
    ]);

    if (mc >= MAX_PER_MIN) return { ok: false, retryAfter: 60, reason: 'Too many messages per minute. Please slow down.' };
    if (dc >= MAX_PER_DAY_IP) return { ok: false, retryAfter: 3600, reason: 'Daily question limit reached for this IP.' };
    if (gc >= globalMaxDay) return { ok: false, retryAfter: 3600, reason: 'Daily AI quota reached. Try again tomorrow.' };

    await Promise.all([
      env.RATE_LIMIT_KV.put(mk, String(mc + 1), { expirationTtl: 120 }),
      env.RATE_LIMIT_KV.put(dk, String(dc + 1), { expirationTtl: 86400 }),
      env.RATE_LIMIT_KV.put(gk, String(gc + 1), { expirationTtl: 86400 })
    ]);
    return { ok: true };
  }

  // Fallback per-isolate in-memory rate limits
  if (dayBucket !== globalDayBucket) {
    globalDayBucket = dayBucket;
    globalDayCount = 0;
    ipDayHits.clear();
  }
  if (globalDayCount >= globalMaxDay) {
    return { ok: false, retryAfter: 3600, reason: 'Daily AI quota reached. Try again tomorrow.' };
  }

  const recentMin = (ipMinuteHits.get(ip) || []).filter((ts) => now - ts < MINUTE_MS);
  if (recentMin.length >= MAX_PER_MIN) {
    ipMinuteHits.set(ip, recentMin);
    return { ok: false, retryAfter: 60, reason: 'Too many messages per minute. Please wait a moment.' };
  }

  const dayCount = ipDayHits.get(ip) || 0;
  if (dayCount >= MAX_PER_DAY_IP) {
    return { ok: false, retryAfter: 3600, reason: 'Daily question limit reached for this IP.' };
  }

  recentMin.push(now);
  ipMinuteHits.set(ip, recentMin);
  ipDayHits.set(ip, dayCount + 1);
  globalDayCount++;

  if (ipMinuteHits.size > 500) {
    for (const [k, list] of ipMinuteHits) {
      if (!list.length || now - list[list.length - 1] > MINUTE_MS) ipMinuteHits.delete(k);
    }
  }
  return { ok: true };
}

export async function onRequestOptions({ request }) {
  return new Response(null, { status: 204, headers: getCorsHeaders(request) });
}

export async function onRequestPost({ request, env }) {
  const headers = getCorsHeaders(request);

  if (!isOriginAllowed(request)) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), { status: 403, headers });
  }

  const apiKey = env && env.GEMINI_API_KEY;
  if (!apiKey) {
    return new Response(
      JSON.stringify({ configured: false, error: 'GEMINI_API_KEY not configured in Cloudflare Pages' }),
      { status: 503, headers }
    );
  }

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const limit = await checkRateLimits(ip, env);
  if (!limit.ok) {
    return new Response(
      JSON.stringify({ rateLimited: true, error: limit.reason }),
      { status: 429, headers: { ...headers, 'Retry-After': String(limit.retryAfter) } }
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), { status: 400, headers });
  }

  const message = String(body?.message || '').trim();
  if (!message || message.length > MAX_INPUT_CHARS) {
    return new Response(
      JSON.stringify({ error: `Message must be between 1 and ${MAX_INPUT_CHARS} characters.` }),
      { status: 400, headers }
    );
  }

  const todayStr = String(body?.currentDate || new Date().toDateString()).slice(0, 60);
  const systemPrompt = `You are StructBot, the official AI assistant on Er. Shoaib Akhtar's personal CV and engineering portfolio (https://shoaibakhatar.com.np).
Today's Date: ${todayStr}.

RULES:
1. Reply directly in 1 to 2 concise sentences.
2. Verified facts about Er. Shoaib Akhtar:
   - Role: Junior Civil Engineer | Technical Office | Structural Engineering. Kathmandu, Nepal; immediately available; open to relocating to Saudi Arabia.
   - Education: Currently pursuing Master of Engineering (Earthquake/Structure) at Kantipur International College, Purbanchal University (2025-Present). B.E. Civil Engineering from Kathmandu Engineering College, Tribhuvan University (2021-2025). Higher Secondary (Science) from Kathmandu Model Secondary School (2018-2020).
   - Experience: Site Engineering Intern at BKOI-KCDC-BG JV — TU International Cricket Stadium, Kathmandu (2025-2026): site supervision, structural drawing interpretation, reinforcement detailing, quality control, design-execution coordination, safety and timelines.
   - Projects:
     * Earthquake Engineering Study Hub (https://me.shoaibakhatar.com.np) — built to solve professors sharing PPTX/DOC/Excel while students ask for PDFs; opens PPTX, DOC/DOCX, Excel, PDF, and image files directly in the browser with no PowerPoint, Word, Excel, or extra converter tools required.
     * Optimization in Structure (https://op.shoaibakhatar.com.np) — interactive GA, PSO, and ACO structural optimization solvers (GitHub: https://github.com/shoaibakhatar/PSO-ACO-GENETIC-ALGORITHM).
     * Bridge Design Capstone (2024-2025, KEC) — manual calculations, HEC-RAS hydraulic analysis, load analysis, AutoCAD drawings.
   - Skills: ETABS, SAFE, STAAD Pro, AutoCAD, Civil 3D, Revit, ArcGIS, QGIS, HEC-RAS, Cost Estimation, BOQ Preparation, Quantity Takeoff, Shop Drawings, Material Submittals.
   - Languages: English (Full Professional Proficiency), Nepali (Native), Hindi (Conversational).
   - Contact: Email shoaibakhatar712@gmail.com, Phone/WhatsApp +977-9864835187, GitHub github.com/shoaibakhatar.
3. Never invent projects or credentials not listed above.`;

  // Always use free-tier Flash-Lite models first (no paid Pro models)
  const candidateModels = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];
  let lastError = null;

  for (const model of candidateModels) {
    try {
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const geminiRes = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${systemPrompt}\n\nVisitor: ${message}\nStructBot:` }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 160 }
        })
      });

      if (geminiRes.ok) {
        const data = await geminiRes.json();
        const replyText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (replyText) {
          return new Response(JSON.stringify({ reply: replyText.trim(), source: model }), { status: 200, headers });
        }
      } else {
        lastError = `HTTP ${geminiRes.status}`;
      }
    } catch (err) {
      lastError = err?.message || 'Fetch error';
    }
  }

  return new Response(JSON.stringify({ error: 'AI service temporarily unavailable', details: lastError }), { status: 502, headers });
}
