import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { calculateAllCharts } from './lib/charts';
import { authenticateRequest } from './lib/auth';
import { createCorsHeaders } from './lib/cors';
import { PLACE_ATTRIBUTION } from './lib/geocode';
import { cachedSearch } from './lib/nominatim-queue';
import { checkRateLimit, getClientIp } from './lib/ratelimit';
import { summarizeCharts } from './lib/summarize';
import { createMcpServer } from './mcp/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const USER_AGENT = 'TriSystemAstrologyApp/1.0';
const port = Number(process.env.PORT || 3000);
const PRIVACY_EFFECTIVE_DATE = 'January 1, 2027';
const TERMS_EFFECTIVE_DATE = 'September 20, 2026';

function normalizeBaseUrl(value?: string | null): string | null {
  if (!value) {
    return null;
  }

  try {
    const url = new URL(value.trim());
    return url.origin;
  } catch {
    return null;
  }
}

function resolvePublicBaseUrl(requestUrl: string): string {
  return (
    normalizeBaseUrl(process.env.PUBLIC_BASE_URL) ??
    normalizeBaseUrl(process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : null) ??
    new URL(requestUrl).origin
  );
}

const app = new Hono();

app.use('/api/v1/*', async (c, next) => {
  const origin = c.req.header('origin') ?? '';
  const corsHeaders = createCorsHeaders(origin);

  corsHeaders.forEach((value, key) => {
    c.header(key, value);
  });

  if (c.req.method === 'OPTIONS') {
    return c.body(null, 204);
  }

  // MCP is exempt from Bearer-token auth so Claude and other MCP clients can
  // connect without a manually-issued API key; it still goes through CORS and
  // rate limiting above/below, and its tools are read-only/low-sensitivity.
  if (c.req.path !== '/api/v1/mcp') {
    const auth = authenticateRequest(c.req.raw.headers);
    if (!auth.valid) {
      return c.json({ error: auth.error, code: 'UNAUTHORIZED' }, 401);
    }
  }

  const ip = getClientIp(c.req.raw.headers);
  const rateLimit = await checkRateLimit(ip);
  c.header('X-RateLimit-Remaining', String(rateLimit.remaining));

  if (!rateLimit.success) {
    return c.json({ error: 'Too many requests. Please wait a minute.', code: 'RATE_LIMITED' }, 429);
  }

  await next();
});

app.get('/', (c) => {
  const accept = c.req.header('accept') ?? '';
  if (accept.includes('application/json') && !accept.includes('text/html')) {
    return c.json({
      name: 'tri-system-astrology',
      version: '1.0.0',
      docs: '/openapi.json',
      mcpDocs: '/mcp-docs',
      health: '/health',
      privacy: '/privacy',
    });
  }

  c.header('Content-Type', 'text/html; charset=utf-8');
  return c.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Triad Astro — AI-Powered Tri-System Astrology</title>
  <meta name="description" content="The most complete birth chart reading available. AI synthesizes Western, Vedic, and Chinese astrology to reveal where three ancient traditions agree about your life." />
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>✦</text></svg>" />
  <style>
    :root {
      --bg: #0c0e1a;
      --card: rgba(255,255,255,0.04);
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --accent2: #a78bfa;
      --accent3: #fb923c;
      --border: rgba(255,255,255,0.08);
      --glow: rgba(56,189,248,0.15);
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      line-height: 1.6;
      overflow-x: hidden;
    }
    body::before {
      content: '';
      position: fixed;
      inset: 0;
      background:
        radial-gradient(ellipse 600px 400px at 20% 20%, rgba(167,139,250,0.12), transparent),
        radial-gradient(ellipse 500px 350px at 80% 60%, rgba(56,189,248,0.1), transparent),
        radial-gradient(ellipse 400px 300px at 50% 80%, rgba(251,146,60,0.08), transparent);
      pointer-events: none;
      z-index: 0;
    }

    .container { position: relative; z-index: 1; max-width: 960px; margin: 0 auto; padding: 0 24px; }

    header {
      padding: 60px 0 0;
      text-align: center;
    }
    .logo { font-size: 3rem; margin-bottom: 8px; }
    h1 {
      font-size: clamp(2.2rem, 5vw, 3.2rem);
      font-weight: 700;
      letter-spacing: -0.02em;
      background: linear-gradient(135deg, var(--accent), var(--accent2), var(--accent3));
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
    }
    .tagline {
      margin-top: 12px;
      font-size: 1.15rem;
      color: var(--muted);
      max-width: 540px;
      margin-left: auto;
      margin-right: auto;
    }
    .hero-cta {
      margin-top: 28px;
      display: flex;
      gap: 12px;
      justify-content: center;
      flex-wrap: wrap;
    }
    .btn-gpt {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 14px 28px;
      border-radius: 12px;
      font-size: 1.05rem;
      font-weight: 600;
      text-decoration: none;
      background: linear-gradient(135deg, var(--accent), var(--accent2));
      color: #0c0e1a;
      transition: transform 0.2s, box-shadow 0.2s;
      box-shadow: 0 4px 20px rgba(56,189,248,0.25);
    }
    .btn-gpt:hover {
      transform: translateY(-2px);
      box-shadow: 0 8px 30px rgba(56,189,248,0.35);
    }

    .systems {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
      gap: 20px;
      margin: 56px 0;
    }
    .system-card {
      padding: 28px 24px;
      border: 1px solid var(--border);
      border-radius: 16px;
      background: var(--card);
      backdrop-filter: blur(12px);
      transition: border-color 0.3s, box-shadow 0.3s;
    }
    .system-card:hover {
      border-color: rgba(255,255,255,0.15);
      box-shadow: 0 8px 32px rgba(0,0,0,0.3);
    }
    .system-icon { font-size: 2rem; margin-bottom: 12px; }
    .system-card h3 { font-size: 1.15rem; margin-bottom: 8px; }
    .system-card p { color: var(--muted); font-size: 0.92rem; line-height: 1.55; }

    .features {
      text-align: center;
      margin: 20px 0 56px;
    }
    .features h2 {
      font-size: 1.4rem;
      margin-bottom: 28px;
      color: var(--text);
    }
    .feature-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 16px;
      text-align: left;
    }
    .feature {
      padding: 20px;
      border-radius: 12px;
      background: var(--card);
      border: 1px solid var(--border);
    }
    .feature-label { font-size: 0.85rem; color: var(--accent); font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 6px; }
    .feature p { color: var(--muted); font-size: 0.88rem; }

    .cta {
      text-align: center;
      margin: 0 0 40px;
      padding: 40px 24px;
      border: 1px solid var(--border);
      border-radius: 16px;
      background: linear-gradient(135deg, rgba(56,189,248,0.06), rgba(167,139,250,0.06));
    }
    .cta h2 { font-size: 1.3rem; margin-bottom: 8px; }
    .cta p { color: var(--muted); font-size: 0.95rem; margin-bottom: 20px; }
    .cta-buttons { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; }
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 10px 22px;
      border-radius: 8px;
      font-size: 0.92rem;
      font-weight: 500;
      text-decoration: none;
      transition: opacity 0.2s;
    }
    .btn:hover { opacity: 0.85; }
    .btn-primary { background: var(--accent); color: #0c0e1a; }
    .btn-secondary { background: rgba(255,255,255,0.08); color: var(--text); border: 1px solid var(--border); }

    .btn-claude {
      display: inline-flex;
      align-items: center;
      padding: 14px 28px;
      border-radius: 12px;
      font-size: 1.05rem;
      font-weight: 600;
      text-decoration: none;
      color: var(--text);
      background: rgba(255,255,255,0.08);
      border: 1px solid rgba(255,255,255,0.18);
      transition: transform 0.2s, background 0.2s;
    }
    .btn-claude:hover { transform: translateY(-2px); background: rgba(255,255,255,0.13); }

    .claude { margin: 0 0 56px; scroll-margin-top: 24px; }
    .claude h2 { font-size: 1.4rem; text-align: center; margin-bottom: 8px; }
    .claude .intro { color: var(--muted); text-align: center; max-width: 560px; margin: 0 auto 28px; }
    .claude-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 20px; }
    .claude-card { min-width: 0; padding: 28px 24px; border: 1px solid var(--border); border-radius: 16px; background: var(--card); }
    .claude-card h3 { font-size: 1.15rem; margin-bottom: 4px; }
    .claude-card .sub { color: var(--muted); font-size: 0.88rem; margin-bottom: 16px; }
    .claude-card .prompt-label { color: var(--muted); font-size: 0.95rem; margin-top: 20px; }
    .claude-card ol { padding-left: 20px; }
    .claude-card li { color: var(--muted); font-size: 0.95rem; margin-bottom: 12px; }
    .claude-card li a { color: var(--accent); }
    .claude-card strong { color: var(--text); font-weight: 600; }
    .snippet { display: flex; align-items: center; gap: 8px; margin-top: 6px; padding: 8px 8px 8px 12px; border: 1px solid var(--border); border-radius: 8px; background: rgba(0,0,0,0.35); }
    .snippet code { flex: 1; min-width: 0; overflow-wrap: anywhere; color: var(--text); font: 0.82rem/1.5 ui-monospace, Menlo, Consolas, monospace; }
    .snippet button { flex: none; min-height: 32px; padding: 4px 12px; border: 1px solid var(--border); border-radius: 6px; background: rgba(255,255,255,0.08); color: var(--text); font: inherit; font-size: 0.8rem; cursor: pointer; }
    .snippet button:hover { background: rgba(255,255,255,0.16); }

    footer {
      text-align: center;
      padding: 32px 0 40px;
      color: var(--muted);
      font-size: 0.82rem;
      border-top: 1px solid var(--border);
    }
    footer a { color: var(--accent); text-decoration: none; }
    footer a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="logo">✦</div>
      <h1>Triad Astro</h1>
      <p class="tagline">AI reads your birth chart across three ancient traditions — Western, Vedic &amp; Chinese — and reveals where they converge for deeper, more accurate insight.</p>
      <div class="hero-cta">
        <a href="https://chatgpt.com/plugins/plugin_asdk_app_6ab00a7a2c988191a774ed0b87559eb3" class="btn-gpt" target="_blank" rel="noopener">✦ Free Reading in ChatGPT</a>
        <a href="#claude" class="btn-claude">Use It in Claude</a>
      </div>
    </header>

    <section class="systems">
      <div class="system-card">
        <div class="system-icon">♈</div>
        <h3>Western (Tropical)</h3>
        <p>Your personality, relationships &amp; life themes through Sun, Moon &amp; rising signs, planetary aspects, and elemental balance.</p>
      </div>
      <div class="system-card">
        <div class="system-icon">🕉</div>
        <h3>Vedic (Sidereal)</h3>
        <p>Your karmic path and life timing through Nakshatra, Navamsa, planetary dignity, and the Vimshottari Dasha timeline.</p>
      </div>
      <div class="system-card">
        <div class="system-icon">☯</div>
        <h3>Chinese (BaZi)</h3>
        <p>Your elemental constitution and destiny through the Four Pillars, Day Master analysis, and ten-year Luck Pillars.</p>
      </div>
    </section>

    <section class="features">
      <h2>Why Three Systems Are Better Than One</h2>
      <div class="feature-grid">
        <div class="feature">
          <div class="feature-label">Convergence = Confidence</div>
          <p>When Western, Vedic, and Chinese charts agree on a theme, you can trust it. AI finds these patterns for you.</p>
        </div>
        <div class="feature">
          <div class="feature-label">AI-Powered Interpretation</div>
          <p>AI reads across all three systems simultaneously, synthesizing insights no single tradition can reveal alone.</p>
        </div>
        <div class="feature">
          <div class="feature-label">NASA-Grade Precision</div>
          <p>Planetary positions calculated with the same astronomical precision used by NASA's JPL ephemeris.</p>
        </div>
        <div class="feature">
          <div class="feature-label">Accurate to the Minute</div>
          <p>Birth time and location precisely resolved with automatic timezone detection for every chart.</p>
        </div>
      </div>
    </section>

    <section class="claude" id="claude">
      <h2>Use Triad Astro in Claude</h2>
      <p class="intro">Free, with no account, sign-in or API key for Triad Astro.</p>
      <div class="claude-grid">
        <div class="claude-card">
          <h3>Claude app</h3>
          <p class="sub">Add Triad Astro from Claude&rsquo;s connector directory.</p>
          <a href="https://claude.ai/directory/connectors/triad-astro" class="btn btn-primary" target="_blank" rel="noopener">Add to Claude</a>
          <p class="prompt-label">Then start a chat with your birth date, time and place:</p>
          <div class="snippet"><code>Use Triad Astro to read my birth chart in all three systems. I was born on [date] at [time] in [city].</code><button type="button" data-copy>Copy</button></div>
        </div>
        <div class="claude-card">
          <h3>Claude Code</h3>
          <p class="sub">The full plugin, including the guided three-system reading.</p>
          <ol>
            <li>Add the marketplace:
              <div class="snippet"><code>/plugin marketplace add pshashanka/tri-system-astrology</code><button type="button" data-copy>Copy</button></div></li>
            <li>Install the plugin:
              <div class="snippet"><code>/plugin install triad-astro@triad-astro</code><button type="button" data-copy>Copy</button></div></li>
            <li>Ask for a reading with your birth date, time and place.</li>
          </ol>
        </div>
      </div>
    </section>

    <section class="cta">
      <h2>Discover What All Three Systems Say About You</h2>
      <p>Get your complete tri-system birth chart reading — analyzed by AI, free in ChatGPT or Claude.</p>
      <div class="cta-buttons">
        <a href="https://chatgpt.com/plugins/plugin_asdk_app_6ab00a7a2c988191a774ed0b87559eb3" class="btn btn-primary" target="_blank" rel="noopener">✦ Free Reading in ChatGPT</a>
        <a href="#claude" class="btn btn-secondary">Use It in Claude</a>
        <a href="/privacy" class="btn btn-secondary">Privacy</a>
      </div>
    </section>

    <footer>
      <p>&copy; ${new Date().getFullYear()} Triad Astro &middot; <a href="/privacy">Privacy</a> &middot; <a href="/terms">Terms</a> &middot; <a href="/support">Support</a> &middot; <a href="mailto:pshashanka@gmail.com">Contact</a></p>
      <p>Place data &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a></p>
    </footer>
  </div>
  <script>
    document.querySelectorAll('[data-copy]').forEach(function (button) {
      button.addEventListener('click', function () {
        var code = button.previousElementSibling;
        function done(label) {
          button.textContent = label;
          setTimeout(function () { button.textContent = 'Copy'; }, 1800);
        }
        function selectText() {
          getSelection().selectAllChildren(code);
          done('Selected');
        }
        if (!navigator.clipboard) return selectText();
        navigator.clipboard.writeText(code.textContent).then(function () { done('Copied'); }, selectText);
      });
    });
  </script>
</body>
</html>`);
});

app.get('/health', (c) => {
  return c.json({ ok: true, timestamp: new Date().toISOString() });
});

app.get('/privacy', (c) => {
  c.header('Content-Type', 'text/html; charset=utf-8');

  return c.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Privacy Policy | Tri-System Astrology API</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f4f1ea;
      --card: #fffdf8;
      --text: #1f2937;
      --muted: #475569;
      --accent: #0f766e;
      --border: #d6d3d1;
      --shadow: rgba(15, 23, 42, 0.08);
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      min-height: 100vh;
      padding: 32px 16px;
      background:
        radial-gradient(circle at top, rgba(15, 118, 110, 0.12), transparent 28%),
        linear-gradient(180deg, #f8f5ef 0%, var(--bg) 100%);
      color: var(--text);
      font-family: Georgia, "Times New Roman", serif;
      line-height: 1.65;
    }

    main {
      max-width: 820px;
      margin: 0 auto;
      padding: 32px 24px;
      border: 1px solid var(--border);
      border-radius: 20px;
      background: var(--card);
      box-shadow: 0 18px 40px var(--shadow);
    }

    h1,
    h2 {
      color: #0f172a;
      line-height: 1.2;
    }

    h1 {
      margin: 0 0 8px;
      font-size: clamp(2rem, 4vw, 2.8rem);
    }

    h2 {
      margin-top: 28px;
      font-size: 1.2rem;
    }

    p,
    li {
      color: var(--muted);
      font-size: 1rem;
    }

    ul {
      padding-left: 20px;
    }

    a {
      color: var(--accent);
    }

    .eyebrow {
      margin: 0 0 24px;
      color: var(--accent);
      font-size: 0.95rem;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .note {
      margin-top: 24px;
      padding: 16px 18px;
      border-left: 4px solid var(--accent);
      background: rgba(15, 118, 110, 0.08);
      border-radius: 12px;
    }
  </style>
</head>
<body>
  <main>
    <p class="eyebrow">Tri-System Astrology API</p>
    <h1>Privacy Policy</h1>
    <p>Effective date: ${PRIVACY_EFFECTIVE_DATE}</p>

    <p>
      This service processes birth information submitted for astrology chart calculation across
      Western, Vedic, and Chinese systems. This page describes what information may be processed,
      why it is used, and which infrastructure providers may receive it.
    </p>

    <h2>Information We Process</h2>
    <ul>
      <li>Birth date</li>
      <li>Birth time</li>
      <li>Birth location</li>
      <li>Optional gender input, if provided for Chinese Luck Pillar direction</li>
      <li>Technical request metadata such as IP address, timestamps, and user agent for security and reliability</li>
    </ul>

    <h2>How We Use Information</h2>
    <ul>
      <li>To geocode locations and determine timezone context needed for accurate calculations</li>
      <li>To compute Western, Vedic, and Chinese astrology chart data</li>
      <li>To authenticate requests, apply rate limits, and protect the API from abuse</li>
      <li>To monitor service health, debug failures, and improve reliability</li>
    </ul>

    <h2>Third-Party Services</h2>
    <p>Depending on the request path and runtime configuration, submitted information may be processed by:</p>
    <ul>
      <li>Railway for application hosting and infrastructure logs</li>
      <li>Nominatim / OpenStreetMap for location search and geocoding. Only the place name is sent. Timezones are looked up on our own server.</li>
      <li>Upstash Redis for rate limiting, if enabled</li>
      <li>OpenAI, if server-side summarization or related AI features are enabled in the future</li>
    </ul>

    <h2>Data Retention</h2>
    <p>
      The service is not intended to maintain a permanent user profile database. Operational logs may
      temporarily contain request metadata and limited request details for debugging, security, and
      uptime monitoring. Retention periods depend on the hosting and logging providers configured for the deployment.
      Place names that were searched are kept in memory, without birth details or anything that identifies who searched,
      so the same search is not sent twice. They are cleared when the service restarts.
    </p>

    <h2>Data Security</h2>
    <p>
      Reasonable administrative and technical measures are used to protect transmitted information,
      but no internet-connected service can guarantee absolute security.
    </p>

    <h2>Your Choices</h2>
    <p>
      Only provide the information needed to calculate the requested chart. Gender is optional.
      Avoid submitting unnecessary sensitive personal information through the API.
    </p>

    <h2>Contact</h2>
    <p>
      Privacy questions can be sent to <a href="mailto:pshashanka@gmail.com">pshashanka@gmail.com</a>.
    </p>

    <div class="note">
      This policy is provided to support Custom GPT action requirements and public API transparency.
    </div>
  </main>
</body>
</html>`);
});

const LEGAL_PAGE_STYLES = `
    :root {
      color-scheme: light;
      --bg: #f4f1ea;
      --card: #fffdf8;
      --text: #1f2937;
      --muted: #475569;
      --accent: #0f766e;
      --border: #d6d3d1;
      --shadow: rgba(15, 23, 42, 0.08);
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      min-height: 100vh;
      padding: 32px 16px;
      background:
        radial-gradient(circle at top, rgba(15, 118, 110, 0.12), transparent 28%),
        linear-gradient(180deg, #f8f5ef 0%, var(--bg) 100%);
      color: var(--text);
      font-family: Georgia, "Times New Roman", serif;
      line-height: 1.65;
    }

    main {
      max-width: 820px;
      margin: 0 auto;
      padding: 32px 24px;
      border: 1px solid var(--border);
      border-radius: 20px;
      background: var(--card);
      box-shadow: 0 18px 40px var(--shadow);
    }

    h1, h2 { color: #0f172a; line-height: 1.2; }
    h1 { margin: 0 0 8px; font-size: clamp(2rem, 4vw, 2.8rem); }
    h2 { margin-top: 28px; font-size: 1.2rem; }
    p, li { color: var(--muted); font-size: 1rem; }
    ul { padding-left: 20px; }
    a { color: var(--accent); }

    .eyebrow {
      margin: 0 0 24px;
      color: var(--accent);
      font-size: 0.95rem;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .note {
      margin-top: 24px;
      padding: 16px 18px;
      border-left: 4px solid var(--accent);
      background: rgba(15, 118, 110, 0.08);
      border-radius: 12px;
    }

    .pagenav {
      margin-top: 32px;
      padding-top: 16px;
      border-top: 1px solid var(--border);
      font-size: 0.95rem;
      color: var(--muted);
    }
`;

/** Renders a standalone legal/support page in the same shell as /privacy. */
function renderLegalPage(title: string, heading: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title} | Tri-System Astrology API</title>
  <style>${LEGAL_PAGE_STYLES}</style>
</head>
<body>
  <main>
    <p class="eyebrow">Tri-System Astrology API</p>
    <h1>${heading}</h1>
${body}
    <p class="pagenav">
      <a href="/">Home</a> &middot;
      <a href="/privacy">Privacy</a> &middot;
      <a href="/terms">Terms</a> &middot;
      <a href="/support">Support</a> &middot;
      <a href="/mcp-docs">MCP docs</a>
    </p>
  </main>
</body>
</html>`;
}

app.get('/support', (c) => {
  c.header('Content-Type', 'text/html; charset=utf-8');

  return c.html(renderLegalPage('Support', 'Support', `
    <p>
      Triad Astro is a birth chart calculation service covering Western (tropical), Vedic
      (sidereal), and Chinese (BaZi / Four Pillars) systems. This page explains how to get help
      with the API, the MCP server, or the ChatGPT app.
    </p>

    <h2>Contact</h2>
    <p>
      Email <a href="mailto:pshashanka@gmail.com">pshashanka@gmail.com</a> with questions, bug
      reports, or access requests. The service is maintained by an individual, so replies are
      generally sent within a few business days.
    </p>

    <h2>What to Include in a Bug Report</h2>
    <ul>
      <li>The birth date, time, and location used, so the result can be reproduced</li>
      <li>Which system looked wrong: Western, Vedic, or Chinese</li>
      <li>What you expected and what you received</li>
      <li>Whether you used the ChatGPT app, the MCP endpoint, or the HTTP API directly</li>
      <li>The approximate time of the request, which helps locate it in the logs</li>
    </ul>

    <h2>Common Issues</h2>
    <ul>
      <li>
        <strong>The ascendant or houses look wrong.</strong> These depend on an exact birth time.
        If no time is supplied the service defaults to 12:00 noon and returns a warning; the
        ascendant, house placements, and the Chinese hour pillar are unreliable in that case.
      </li>
      <li>
        <strong>Western and Vedic signs disagree.</strong> This is expected, not an error. The two
        traditions use different zodiacs and currently differ by roughly 24 degrees due to
        precession.
      </li>
      <li>
        <strong>A location resolved to the wrong place.</strong> Ambiguous city names can match
        several places. Supply an explicit latitude, longitude, and IANA timezone, or a more
        specific place name.
      </li>
      <li>
        <strong>Requests are being rate limited.</strong> Limits are applied per IP address. Wait
        a minute and retry.
      </li>
    </ul>

    <h2>Technical Documentation</h2>
    <p>
      See the <a href="/mcp-docs">MCP server documentation</a> for tool definitions, and
      <a href="/openapi.json">openapi.json</a> for the HTTP API schema. Service status can be
      checked at <a href="/health">/health</a>.
    </p>

    <div class="note">
      Triad Astro provides astrological chart calculations for personal interest and
      entertainment. It does not provide medical, legal, financial, or psychological advice.
    </div>
  `));
});

app.get('/terms', (c) => {
  c.header('Content-Type', 'text/html; charset=utf-8');

  return c.html(renderLegalPage('Terms of Service', 'Terms of Service', `
    <p>Effective date: ${TERMS_EFFECTIVE_DATE}</p>

    <p>
      These Terms govern your use of the Triad Astro service, including its website, HTTP API,
      MCP server, and any ChatGPT app built on them (the &ldquo;Service&rdquo;). By using the
      Service you agree to these Terms. If you do not agree, do not use the Service.
    </p>

    <h2>The Service</h2>
    <p>
      The Service calculates astrological chart data across Western (tropical), Vedic (sidereal),
      and Chinese (BaZi / Four Pillars) systems from birth details you supply. It is operated by
      an individual, not a registered company.
    </p>

    <h2>Not Professional Advice</h2>
    <p>
      Astrological output is provided for personal interest and entertainment only. It is not
      medical, psychological, legal, financial, or professional advice of any kind, and must not
      be relied on as a basis for any decision with real consequences. Always consult a qualified
      professional for such matters.
    </p>

    <h2>Acceptable Use</h2>
    <ul>
      <li>Do not use the Service unlawfully, or to harass, deceive, or harm others</li>
      <li>Do not attempt to disrupt, overload, or circumvent rate limits or access controls</li>
      <li>Do not submit another person&rsquo;s personal information without a lawful basis</li>
      <li>Do not present the Service&rsquo;s output as professional advice to third parties</li>
    </ul>

    <h2>Accuracy</h2>
    <p>
      Chart calculations are derived from published astronomical algorithms and third-party
      geocoding and timezone data. Accuracy depends on the birth details you provide, particularly
      the birth time. The Service is offered without any guarantee that its output is correct,
      complete, or suitable for a given purpose.
    </p>

    <h2>Availability and Changes</h2>
    <p>
      The Service is provided on a best-effort basis and may change, be interrupted, or be
      discontinued at any time without notice. These Terms may be updated; continued use after a
      change constitutes acceptance of the revised Terms.
    </p>

    <h2>Privacy</h2>
    <p>
      Information submitted to the Service is handled as described in the
      <a href="/privacy">Privacy Policy</a>, which forms part of these Terms.
    </p>

    <h2>Disclaimer of Warranties</h2>
    <p>
      The Service is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;, without
      warranties of any kind, whether express or implied, including any implied warranties of
      merchantability, fitness for a particular purpose, and non-infringement.
    </p>

    <h2>Limitation of Liability</h2>
    <p>
      To the maximum extent permitted by law, the operator of the Service will not be liable for
      any indirect, incidental, special, consequential, or exemplary damages, or for any loss of
      data, profits, or goodwill, arising out of or relating to your use of the Service.
    </p>

    <h2>Governing Law</h2>
    <p>
      These Terms are governed by the laws of the State of California, United States, without
      regard to its conflict of law provisions. Any dispute arising from these Terms or your use
      of the Service will be subject to the exclusive jurisdiction of the state and federal courts
      located in California.
    </p>

    <h2>Contact</h2>
    <p>
      Questions about these Terms can be sent to
      <a href="mailto:pshashanka@gmail.com">pshashanka@gmail.com</a>.
    </p>
  `));
});

app.get('/mcp-docs', (c) => {
  c.header('Content-Type', 'text/html; charset=utf-8');

  return c.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>MCP Server Documentation | Triad Astro</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f4f1ea;
      --card: #fffdf8;
      --text: #1f2937;
      --muted: #475569;
      --accent: #0f766e;
      --border: #d6d3d1;
      --shadow: rgba(15, 23, 42, 0.08);
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      min-height: 100vh;
      padding: 32px 16px;
      background:
        radial-gradient(circle at top, rgba(15, 118, 110, 0.12), transparent 28%),
        linear-gradient(180deg, #f8f5ef 0%, var(--bg) 100%);
      color: var(--text);
      font-family: Georgia, "Times New Roman", serif;
      line-height: 1.65;
    }

    main {
      max-width: 820px;
      margin: 0 auto;
      padding: 32px 24px;
      border: 1px solid var(--border);
      border-radius: 20px;
      background: var(--card);
      box-shadow: 0 18px 40px var(--shadow);
    }

    h1,
    h2 {
      color: #0f172a;
      line-height: 1.2;
    }

    h1 {
      margin: 0 0 8px;
      font-size: clamp(2rem, 4vw, 2.8rem);
    }

    h2 {
      margin-top: 28px;
      font-size: 1.2rem;
    }

    p,
    li {
      color: var(--muted);
      font-size: 1rem;
    }

    ul {
      padding-left: 20px;
    }

    a {
      color: var(--accent);
    }

    code {
      background: rgba(15, 118, 110, 0.08);
      padding: 2px 6px;
      border-radius: 6px;
      font-size: 0.9em;
    }

    pre {
      background: #0f172a;
      color: #e2e8f0;
      padding: 16px;
      border-radius: 12px;
      overflow-x: auto;
      font-family: Menlo, Consolas, monospace;
      font-size: 0.85rem;
    }

    .eyebrow {
      margin: 0 0 24px;
      color: var(--accent);
      font-size: 0.95rem;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .note {
      margin-top: 24px;
      padding: 16px 18px;
      border-left: 4px solid var(--accent);
      background: rgba(15, 118, 110, 0.08);
      border-radius: 12px;
    }
  </style>
</head>
<body>
  <main>
    <p class="eyebrow">Triad Astro</p>
    <h1>MCP Server Documentation</h1>
    <p>
      Triad Astro exposes the same tri-system astrology engine used by our REST API as a remote
      <a href="https://modelcontextprotocol.io" target="_blank" rel="noopener">Model Context Protocol</a>
      server, so AI assistants can calculate birth charts and geocode locations directly.
    </p>

    <h2>Connecting</h2>
    <p>Server URL (Streamable HTTP transport):</p>
    <pre>https://api.triadastro.com/api/v1/mcp</pre>
    <p>
      No API key, OAuth, or account is required — the endpoint is open and read-only. It is protected
      only by per-IP rate limiting.
    </p>
    <ul>
      <li><strong>Claude.ai:</strong> add <a href="https://claude.ai/directory/connectors/triad-astro" target="_blank" rel="noopener">Triad Astro from the connector directory</a>. To add it by hand instead, go to Customize &rarr; Connectors &rarr; Add &rarr; Add custom connector and paste the URL above.</li>
      <li><strong>Claude Desktop / stdio-only clients:</strong> use the <a href="https://www.npmjs.com/package/mcp-remote" target="_blank" rel="noopener">mcp-remote</a> bridge, pointed at the URL above.</li>
      <li><strong>Local development:</strong> run <code>npm run mcp</code> from the project to start a local stdio server using the same tool logic.</li>
    </ul>

    <h2>Tools</h2>
    <p><code>calculate_charts</code></p>
    <ul>
      <li>Calculates Western (Tropical), Vedic (Sidereal), and Chinese (BaZi) birth charts.</li>
      <li>Parameters: <code>date</code> (required, YYYY-MM-DD), <code>time</code>, <code>location</code> or <code>lat</code>/<code>lng</code>/<code>timezone</code>, <code>gender</code>, <code>summary</code>.</li>
    </ul>
    <p><code>calculate_timing</code></p>
    <ul>
      <li>Dates what is active in a period of up to 5 years: Western transits of Jupiter to Pluto, Vedic dasha sub-periods, sign transits and Sade Sati, and Chinese annual and luck pillars.</li>
      <li>Parameters: the same birth details as <code>calculate_charts</code>, plus <code>start_date</code> (defaults to today) and <code>end_date</code> (defaults to one year later).</li>
      <li>Conventions: 1&deg; transit orb, Lahiri ayanamsa, 365.25-day dasha years, solar years starting at Li Chun, dates in UTC.</li>
    </ul>
    <p><code>geocode_location</code></p>
    <ul>
      <li>Looks up a location by name and returns coordinates and IANA timezone. Place data &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>; please keep this credit where you show results.</li>
      <li>Parameters: <code>query</code> (required, min 2 characters).</li>
    </ul>

    <h2>Authentication &amp; Rate Limits</h2>
    <p>
      The MCP endpoint does not require authentication. Requests are limited per IP address; if you are
      rate limited, wait a minute before retrying.
    </p>

    <h2>Support</h2>
    <p>
      Questions or issues can be sent to <a href="mailto:pshashanka@gmail.com">pshashanka@gmail.com</a>.
      See also our <a href="/privacy">Privacy Policy</a>.
    </p>

    <div class="note">
      This page is provided as the public documentation reference for MCP directory submissions
      (Claude Connectors Directory, ChatGPT App Directory) and for developers integrating directly.
    </div>
  </main>
</body>
</html>`);
});

app.get('/.well-known/openai-apps-challenge', (c) => {
  const token = process.env.OPENAI_APPS_CHALLENGE_TOKEN;
  if (!token) {
    return c.notFound();
  }

  c.header('Content-Type', 'text/plain; charset=utf-8');
  return c.body(token);
});

app.get('/openapi.json', async (c) => {
  const filePath = path.join(process.cwd(), 'public', 'openapi.json');
  const document = await readFile(filePath, 'utf8');
  const parsed = JSON.parse(document) as Record<string, unknown>;
  const serverUrl = resolvePublicBaseUrl(c.req.url);

  parsed.servers = [
    {
      url: serverUrl,
      description: 'Production',
    },
  ];

  c.header('Content-Type', 'application/json; charset=utf-8');
  return c.body(JSON.stringify(parsed, null, 2));
});

// Demo recording, linked from the ChatGPT app directory submission.
// serveStatic handles HTTP range requests, so the video can be scrubbed
// without pulling all 28MB first.
app.use('/demo.mp4', async (c, next) => {
  c.header('Cache-Control', 'public, max-age=86400');
  c.header('Accept-Ranges', 'bytes');
  await next();
});
app.use('/demo.mp4', serveStatic({ path: './public/demo.mp4' }));

app.get('/demo', (c) => {
  c.header('Content-Type', 'text/html; charset=utf-8');

  return c.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Demo Recording | Triad Astro</title>
  <style>
    :root { color-scheme: light; --bg: #f4f1ea; --card: #fffdf8; --text: #1f2937; --muted: #475569; --border: #d6d3d1; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; padding: 32px 16px;
      background: linear-gradient(180deg, #f8f5ef 0%, var(--bg) 100%);
      color: var(--text); font-family: Georgia, "Times New Roman", serif; line-height: 1.65;
    }
    main { max-width: 960px; margin: 0 auto; padding: 32px 24px; border: 1px solid var(--border); border-radius: 12px; background: var(--card); }
    h1 { margin-top: 0; }
    video { width: 100%; height: auto; border-radius: 8px; background: #000; }
    p.muted { color: var(--muted); font-size: 0.95rem; }
  </style>
</head>
<body>
  <main>
    <h1>Triad Astro — demo recording</h1>
    <video controls playsinline preload="metadata" src="/demo.mp4?v=1"></video>
    <p class="muted">
      Screen recording of the Triad Astro connector in ChatGPT, showing the
      <code>calculate_charts</code> and <code>geocode_location</code> tools. Silent, 1 minute 4 seconds.
      <a href="/demo.mp4?v=1">Download the file directly</a>.
    </p>
    <p class="muted"><a href="/mcp-docs">MCP server documentation</a> &middot; <a href="/privacy">Privacy policy</a></p>
  </main>
</body>
</html>`);
});

app.post('/api/v1/charts', async (c) => {
  const body = await c.req.json().catch(() => null);
  const { date, time, location, lat, lng, timezone, gender, summary } = (body ?? {}) as Record<string, unknown>;

  try {
    const result = await calculateAllCharts({
      date: typeof date === 'string' ? date : '',
      time: typeof time === 'string' ? time : undefined,
      location: typeof location === 'string' ? location : undefined,
      lat: typeof lat === 'number' ? lat : undefined,
      lng: typeof lng === 'number' ? lng : undefined,
      timezone: typeof timezone === 'string' ? timezone : undefined,
      gender: gender === 'female' || gender === 'male' ? gender : undefined,
    });

    const charts = summary ? summarizeCharts(result.charts) : result.charts;

    return c.json({
      birthData: result.birthData,
      charts,
      warnings: result.warnings,
      meta: {
        calculatedAt: new Date().toISOString(),
        version: '1.0.0',
        summarized: Boolean(summary),
      },
    });
  } catch (err: any) {
    console.error('v1/charts error:', err);

    const isClientError =
      err.message?.startsWith('Location not found') ||
      err.message?.startsWith('Birth') ||
      err.message?.startsWith('Invalid') ||
      err.message?.startsWith('Either location') ||
      err.message?.startsWith('No ') ||
      err.message?.startsWith('Location is') ||
      err.message?.startsWith('Location text');

    if (isClientError) {
      return c.json({ error: err.message, code: 'BAD_REQUEST' }, 400);
    }
    if (err.message?.startsWith('Place lookup is busy')) {
      return c.json({ error: err.message, code: 'BUSY' }, 503);
    }

    return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
  }
});

app.all('/api/v1/charts', (c) => {
  return c.json({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' }, 405);
});

app.get('/api/v1/geocode', async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  if (!q || q.length < 2) {
    return c.json({ suggestions: [] });
  }

  if (q.length > 200) {
    return c.json({ error: 'Query too long', code: 'BAD_REQUEST' }, 400);
  }

  const params = new URLSearchParams({
    q,
    format: 'json',
    limit: '5',
    addressdetails: '1',
  });

  try {
    const data = await cachedSearch<any[] | null>(`suggestions:${q.toLowerCase().replace(/\s+/g, ' ')}`, async () => {
      const response = await fetch(`${NOMINATIM_URL}?${params}`, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`Geocoding failed: ${response.status}`);
      return response.json();
    }).catch((err) => {
      console.error('v1/geocode upstream error:', err);
      return null;
    });

    if (!data) {
      return c.json({ error: 'Geocoding service unavailable', code: 'UPSTREAM_ERROR' }, 502);
    }

    const suggestions = data.map((item: any) => {
      const address = item.address || {};
      const parts = [
        address.city || address.town || address.village || address.county,
        address.state,
        address.country,
      ].filter(Boolean);

      return {
        label: parts.join(', ') || item.display_name,
        displayName: item.display_name,
        lat: parseFloat(item.lat),
        lng: parseFloat(item.lon),
      };
    });

    c.header('Cache-Control', 's-maxage=300, stale-while-revalidate');
    return c.json({ suggestions, attribution: PLACE_ATTRIBUTION });
  } catch (err) {
    console.error('v1/geocode error:', err);
    return c.json({ error: 'Failed to fetch suggestions', code: 'INTERNAL_ERROR' }, 500);
  }
});

app.all('/api/v1/geocode', (c) => {
  return c.json({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' }, 405);
});

// Per-session MCP transport map: each initialize creates a fresh server+transport pair
const mcpSessions = new Map<string, WebStandardStreamableHTTPServerTransport>();

app.all('/api/v1/mcp', async (c) => {
  const sessionId = c.req.header('mcp-session-id');

  if (sessionId) {
    // Route to existing session
    const transport = mcpSessions.get(sessionId);
    if (!transport) {
      return c.json({ jsonrpc: '2.0', error: { code: -32600, message: 'Session not found' }, id: null }, 404);
    }
    const res = await transport.handleRequest(c.req.raw);
    return res;
  }

  // No session ID — must be a fresh initialize. Create a new server+transport pair.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    onsessioninitialized: (id) => {
      mcpSessions.set(id, transport);
      // Auto-cleanup after 2 hours of inactivity
      setTimeout(() => {
        mcpSessions.delete(id);
        transport.close();
      }, 2 * 60 * 60 * 1000);
    },
  });

  const server = createMcpServer();
  await server.connect(transport);

  const res = await transport.handleRequest(c.req.raw);
  return res;
});

app.notFound((c) => {
  // Never let a 404 be cached. The edge in front of this app applies a
  // multi-hour default TTL to responses that do not set one, so a request
  // arriving during a deploy - or before an env var is set, as the
  // openai-apps-challenge route does - would pin a 404 at the edge long
  // after the route started working.
  c.header('Cache-Control', 'no-store');
  return c.json({ error: 'Not found', code: 'NOT_FOUND' }, 404);
});

app.onError((err, c) => {
  console.error('Unhandled server error:', err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
});

serve({
  fetch: app.fetch,
  port,
});

console.log(`Tri-System Astrology API listening on port ${port}`);

export default app;