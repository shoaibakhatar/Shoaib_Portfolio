// Vercel Serverless Function: Connects portfolio AI assistant to Google Gemini
module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,POST');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version'
  );

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      configured: false,
      error: 'GEMINI_API_KEY environment variable not configured'
    });
  }

  try {
    const { message, currentDate } = req.body || {};
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Valid message string is required' });
    }

    const todayStr = currentDate || new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

    const systemPrompt = `You are StructBot, the official AI assistant on Er. Shoaib Akhtar's personal CV and engineering portfolio (https://shoaibakhatar.com.np).
Today's Date: ${todayStr}.

CRITICAL RULES:
1. Provide a direct, summarized answer in 1 to 2 concise sentences.
2. Er. Shoaib Akhtar's verified details:
   - Role: Junior Civil Engineer | Technical Office | Structural Engineering. Based in Kathmandu, Nepal; willing to relocate to Saudi Arabia; immediately available.
   - Education: Currently pursuing Master of Engineering (Earthquake/Structure) at Kantipur International College, Purbanchal University (2025–Present). B.E. in Civil Engineering from Kathmandu Engineering College, Tribhuvan University (2021–2025). Higher Secondary (Science) from Kathmandu Model Secondary School (2018–2020).
   - Work Experience: Site Engineering Intern at BKOI-KCDC-BG JV on the TU International Cricket Stadium project, Kathmandu (2025–2026) — site supervision, structural drawing interpretation, reinforcement detailing, QC, design-execution coordination, and safety/timeline monitoring.
   - Academic Project: Bridge Design capstone project at Kathmandu Engineering College (2024–2025) — manual calculations, HEC-RAS hydraulic analysis, AutoCAD structural & architectural drawings, load analysis.
   - Web Engineering Tools:
     * "Earthquake Engineering Study Hub" (https://me.shoaibakhatar.com.np) — built to solve professors sharing PPTX/DOC/Excel while students ask for PDFs; opens PPTX, DOC/DOCX, Excel, PDF, and image files directly in the browser with no PowerPoint, Word, Excel, or extra converter tools required.
     * "Optimization in Structure" — live interactive GA, PSO & ACO structural optimization solvers at https://op.shoaibakhatar.com.np (GitHub: https://github.com/shoaibakhatar/PSO-ACO-GENETIC-ALGORITHM).
   - Technical Skills: ETABS, SAFE, STAAD Pro, AutoCAD, Civil 3D, Revit, ArcGIS, QGIS, HEC-RAS, Cost Estimation, BOQ Preparation, Quantity Takeoff, Shop Drawings, Material Submittals.
   - Languages: English (Full Professional Proficiency), Nepali (Native), Hindi (Conversational).
   - Contact: Email shoaibakhatar712@gmail.com, Phone/WhatsApp +977-9864835187, GitHub github.com/shoaibakhatar.
3. For general engineering or factual questions, respond directly and concisely in 1–2 sentences.`;

    // Always use free-tier Flash-Lite models first (no paid Pro models)
    const candidateModels = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];
    let lastError = null;

    for (const model of candidateModels) {
      try {
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const geminiRes = await fetch(geminiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: `${systemPrompt}\n\nVisitor: ${message}\nStructBot:`
                  }
                ]
              }
            ],
            generationConfig: {
              temperature: 0.2,
              maxOutputTokens: 180
            }
          })
        });

        if (geminiRes.ok) {
          const data = await geminiRes.json();
          const replyText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (replyText) {
            return res.status(200).json({ reply: replyText.trim(), source: model });
          }
        } else {
          lastError = await geminiRes.text();
        }
      } catch (err) {
        lastError = err.message;
      }
    }

    return res.status(500).json({ error: 'All Gemini models failed', details: lastError });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};
