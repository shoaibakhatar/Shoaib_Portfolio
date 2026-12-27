// Cloudflare Pages Function: /api/contact
// Supports Resend (RESEND_API_KEY) or Web3Forms (WEB3FORMS_ACCESS_KEY) via Cloudflare env secrets.
// Includes per-IP rate limiting, honeypot spam trap, origin check, and graceful fallback signal.

const ALLOWED_ORIGINS = new Set([
  'https://shoaibakhatar.com.np',
  'https://www.shoaibakhatar.com.np',
  'https://shoaib-cv.pages.dev'
]);

const RATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const RATE_MAX_REQ = 5; // max 5 messages per IP per 10 min (per edge isolate)
const ipHits = new Map();

function getCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allow = !origin || ALLOWED_ORIGINS.has(origin) || origin.endsWith('.shoaib-cv.pages.dev') || origin.startsWith('http://localhost') || origin.startsWith('http://127.0.0.1');
  return {
    'Access-Control-Allow-Origin': allow && origin ? origin : 'https://shoaibakhatar.com.np',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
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

async function checkRateLimit(ip, env) {
  const now = Date.now();
  // Optional KV-backed global rate limit if bound as RATE_LIMIT_KV
  if (env && env.RATE_LIMIT_KV) {
    const key = `contact:${ip}:${Math.floor(now / RATE_WINDOW_MS)}`;
    const cur = parseInt((await env.RATE_LIMIT_KV.get(key)) || '0', 10);
    if (cur >= RATE_MAX_REQ) return false;
    await env.RATE_LIMIT_KV.put(key, String(cur + 1), { expirationTtl: 600 });
    return true;
  }

  // Fallback per-isolate in-memory sliding window
  const recent = (ipHits.get(ip) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX_REQ) {
    ipHits.set(ip, recent);
    return false;
  }
  recent.push(now);
  ipHits.set(ip, recent);
  if (ipHits.size > 500) {
    for (const [k, list] of ipHits) {
      if (!list.length || now - list[list.length - 1] > RATE_WINDOW_MS) ipHits.delete(k);
    }
  }
  return true;
}

export async function onRequestOptions({ request }) {
  return new Response(null, { status: 204, headers: getCorsHeaders(request) });
}

export async function onRequestPost({ request, env }) {
  const headers = getCorsHeaders(request);

  if (!isOriginAllowed(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'Origin not allowed' }), { status: 403, headers });
  }

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const allowed = await checkRateLimit(ip, env);
  if (!allowed) {
    return new Response(
      JSON.stringify({ ok: false, error: 'Too many messages sent. Please wait 10 minutes or use WhatsApp.' }),
      { status: 429, headers: { ...headers, 'Retry-After': '600' } }
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid JSON body' }), { status: 400, headers });
  }

  // Honeypot spam trap
  if (body && String(body.website || '').trim() !== '') {
    return new Response(JSON.stringify({ ok: true, provider: 'filtered' }), { status: 200, headers });
  }

  const name = String(body?.name || '').trim();
  const email = String(body?.email || '').trim();
  const subject = String(body?.subject || '').trim();
  const message = String(body?.message || '').trim();

  if (!name || !email || !subject || !message) {
    return new Response(
      JSON.stringify({ ok: false, error: 'All fields (name, email, subject, message) are required.' }),
      { status: 400, headers }
    );
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return new Response(JSON.stringify({ ok: false, error: 'Please provide a valid email address.' }), { status: 400, headers });
  }
  if (name.length > 150 || subject.length > 250 || message.length > 5000) {
    return new Response(JSON.stringify({ ok: false, error: 'Input exceeds maximum allowed length.' }), { status: 400, headers });
  }

  const targetEmail = env.CONTACT_TO_EMAIL || 'shoaibakhatar712@gmail.com';

  try {
    if (env.RESEND_API_KEY) {
      const fromAddress = env.RESEND_FROM_EMAIL || 'Er. Shoaib Akhtar Portfolio <onboarding@resend.dev>';
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [targetEmail],
          reply_to: email,
          subject: `[Portfolio] ${subject} — ${name}`,
          text: `New message from Er. Shoaib Akhtar Portfolio\nName: ${name}\nEmail: ${email}\nSubject: ${subject}\n\nMessage:\n${message}`
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || `Resend HTTP ${res.status}`);
      return new Response(JSON.stringify({ ok: true, provider: 'resend', id: data.id || null }), { status: 200, headers });
    }

    if (env.WEB3FORMS_ACCESS_KEY) {
      const res = await fetch('https://api.web3forms.com/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          access_key: env.WEB3FORMS_ACCESS_KEY,
          subject: `[Portfolio] ${subject} — ${name}`,
          from_name: 'Er. Shoaib Akhtar Portfolio',
          name,
          email,
          replyto: email,
          message
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.message || `Web3Forms HTTP ${res.status}`);
      return new Response(JSON.stringify({ ok: true, provider: 'web3forms' }), { status: 200, headers });
    }

    // Default zero-key relay via FormSubmit (server-side avoids adblock/CORS issues)
    const fsRes = await fetch(`https://formsubmit.co/ajax/${encodeURIComponent(targetEmail)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://shoaibakhatar.com.np',
        Referer: 'https://shoaibakhatar.com.np/'
      },
      body: JSON.stringify({
        name,
        email,
        _subject: `[Portfolio] ${subject} — ${name}`,
        _replyto: email,
        _captcha: 'false',
        _template: 'table',
        message
      })
    });
    const fsRaw = await fsRes.text();
    let fsData = {};
    try { fsData = JSON.parse(fsRaw); } catch { fsData = { message: fsRaw.slice(0, 180) }; }
    const fsMsg = String(fsData.message || '');
    const fsOk = fsRes.ok && (fsData.success === true || fsData.success === 'true');
    const needsActivation = /activat/i.test(fsMsg);

    if (fsOk) {
      return new Response(JSON.stringify({ ok: true, provider: 'formsubmit' }), { status: 200, headers });
    }
    if (needsActivation) {
      return new Response(
        JSON.stringify({ ok: false, needsActivation: true, message: fsMsg }),
        { status: 202, headers }
      );
    }
    return new Response(
      JSON.stringify({ ok: false, configured: false, error: fsMsg || `FormSubmit HTTP ${fsRes.status}` }),
      { status: 502, headers }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ ok: false, configured: true, error: err?.message || 'Mail delivery failed' }),
      { status: 502, headers }
    );
  }
}
