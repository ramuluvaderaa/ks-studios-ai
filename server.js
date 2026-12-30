const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const OUTPUT_DIR = path.join(__dirname, 'public', 'outputs');
if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const DB_FILE = path.join(__dirname, 'db.json');
const ADMIN_PIN = process.env.ADMIN_PIN || '7569';
const WORKER_KEY = process.env.WORKER_KEY || 'ks-worker-secret';
const USDT_WALLET = process.env.USDT_WALLET || 'YOUR_USDT_TRC20_ADDRESS';
const USDT_NETWORK = process.env.USDT_NETWORK || 'TRC20';

function readDB() {
  if (!fs.existsSync(DB_FILE)) {
    const initial = {
      banner: {
        title: 'KS Studios AI — Ultra Realistic 30s Videos',
        subtitle: 'Create cinematic AI videos with 105+ language voice-over.',
        image: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=1200'
      },
      users: { 'demo@ksstudios.ai': { email: 'demo@ksstudios.ai', credits: 3 } },
      payments: [],
      jobs: []
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

function writeDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

app.get('/api/config', (req, res) => {
  const db = readDB();
  res.json({ banner: db.banner, usdtWallet: USDT_WALLET, usdtNetwork: USDT_NETWORK });
});

app.get('/api/user/:email', (req, res) => {
  const db = readDB();
  const email = req.params.email.toLowerCase();
  if (!db.users[email]) {
    db.users[email] = { email, credits: 3 };
    writeDB(db);
  }
  res.json(db.users[email]);
});

app.get('/api/my-jobs/:email', (req, res) => {
  const db = readDB();
  const email = req.params.email.toLowerCase();
  const myJobs = db.jobs.filter(j => j.email.toLowerCase() === email);
  res.json(myJobs);
});

app.post('/api/jobs', (req, res) => {
  const { email, prompt, language, style } = req.body;
  const db = readDB();
  const user = db.users[email?.toLowerCase()];
  if (!user || user.credits < 1) {
    return res.status(400).json({ error: 'Not enough credits' });
  }
  user.credits -= 1;
  const job = {
    id: Date.now().toString(),
    email,
    prompt,
    language: language || 'Telugu',
    style: style || 'Ultra Realistic 4K (Cinema)',
    status: 'Queued',
    videoUrl: null,
    createdAt: new Date().toISOString()
  };
  db.jobs.unshift(job);
  writeDB(db);

  // Auto-trigger GitHub Actions worker
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_REPO) {
    fetch(`https://api.github.com/repos/${process.env.GITHUB_REPO}/dispatches`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ event_type: 'ks_render_job' })
    }).catch(() => {});
  }

  res.json({ job, credits: user.credits });
});

app.get('/api/worker/next', (req, res) => {
  if (req.headers['x-worker-key'] !== WORKER_KEY) {
    return res.status(401).json({ error: 'Unauthorized worker' });
  }
  const db = readDB();
  const job = db.jobs.find(j => j.status === 'Queued');
  if (!job) return res.json({ job: null });
  job.status = 'Rendering';
  writeDB(db);
  res.json({ job });
});

app.post('/api/worker/complete', (req, res) => {
  if (req.headers['x-worker-key'] !== WORKER_KEY) {
    return res.status(401).json({ error: 'Unauthorized worker' });
  }
  const { jobId, videoBase64 } = req.body;
  const db = readDB();
  const job = db.jobs.find(j => j.id === jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const fileName = `ks_${jobId}.mp4`;
  const filePath = path.join(OUTPUT_DIR, fileName);
  fs.writeFileSync(filePath, Buffer.from(videoBase64, 'base64'));

  job.status = 'Completed';
  job.videoUrl = `/outputs/${fileName}`;
  writeDB(db);
  res.json({ ok: true, videoUrl: job.videoUrl });
});

app.post('/api/payments', async (req, res) => {
  const { email, plan, amount, txid } = req.body;
  const db = readDB();
  const payment = {
    id: Date.now().toString(),
    email, plan, amount, txid,
    status: 'Pending',
    createdAt: new Date().toISOString()
  };
  db.payments.unshift(payment);
  writeDB(db);

  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
    const msg = `New USDT Payment!\nUser: ${email}\nPlan: ${plan} ($${amount})\nTxID: ${txid}`;
    fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: msg })
    }).catch(() => {});
  }
  res.json({ ok: true, payment });
});

app.post('/api/admin/login', (req, res) => {
  if (req.body.pin === ADMIN_PIN) return res.json({ ok: true, db: readDB() });
  res.status(401).json({ error: 'Wrong PIN' });
});

app.post('/api/admin/banner', (req, res) => {
  if (req.body.pin !== ADMIN_PIN) return res.status(401).json({ error: 'Unauthorized' });
  const db = readDB();
  db.banner = {
    title: req.body.title || db.banner.title,
    subtitle: req.body.subtitle || db.banner.subtitle,
    image: req.body.image || db.banner.image
  };
  writeDB(db);
  res.json({ ok: true, banner: db.banner });
});

app.post('/api/admin/approve', (req, res) => {
  if (req.body.pin !== ADMIN_PIN) return res.status(401).json({ error: 'Unauthorized' });
  const db = readDB();
  const p = db.payments.find(x => x.id === req.body.paymentId);
  if (!p) return res.status(404).json({ error: 'Not found' });
  p.status = 'Approved';
  const email = p.email.toLowerCase();
  if (!db.users[email]) db.users[email] = { email, credits: 0 };
  db.users[email].credits += Number(req.body.creditsToAdd || 60);
  writeDB(db);
  res.json({ ok: true, db });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`KS Studios AI running on port ${PORT}`));
