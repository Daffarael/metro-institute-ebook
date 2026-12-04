// Backend sistem e-book Metro Institute (Vercel + Supabase PostgreSQL + /leads)
// Alur: form di landing page (A/B/C) -> POST /api/lead -> kirim email -> simpan ke PostgreSQL -> redirect ke /terima-kasih
require("dotenv").config();
const express = require("express");
const nodemailer = require("nodemailer");
const { Pool } = require("pg");
const ExcelJS = require("exceljs");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const env = (k, d = "") => (process.env[k] ?? d).toString().trim();
const PORT = Number(env("PORT", "3000"));
const ROOT_DIR = __dirname;

// ---------- Judul & link e-book per varian ----------
const JUDUL = { A: "The AI Career Playbook", B: "Will AI Replace You?", C: "Lulus Kuliah, Siap Kerja di Era AI?" };
const ebookLink = (v) => env(`EBOOK_LINK_${v}`) || env("EBOOK_LINK");

// ---------- Database (PostgreSQL Supabase via Transaction Pooler) ----------
const DATABASE_URL = env("DATABASE_URL");
const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 5,
    })
  : null;

let schemaReadyPromise = null;
async function ensureSchema() {
  if (!pool) throw new Error("DATABASE_URL belum diisi di .env / Environment Variables");
  if (!schemaReadyPromise) {
    schemaReadyPromise = pool
      .query(`CREATE TABLE IF NOT EXISTS ebook_leads (
        id SERIAL PRIMARY KEY,
        created_at TEXT NOT NULL,
        nama TEXT NOT NULL,
        whatsapp TEXT NOT NULL,
        email TEXT NOT NULL,
        status TEXT,
        varian TEXT NOT NULL,
        judul_ebook TEXT,
        utm_source TEXT,
        utm_campaign TEXT,
        utm_content TEXT,
        ip TEXT,
        email_terkirim TEXT
      )`)
      .catch((err) => {
        schemaReadyPromise = null;
        throw err;
      });
  }
  return schemaReadyPromise;
}

async function insertLead(lead) {
  await ensureSchema();
  await pool.query(
    `INSERT INTO ebook_leads
      (created_at, nama, whatsapp, email, status, varian, judul_ebook, utm_source, utm_campaign, utm_content, ip, email_terkirim)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      lead.created_at,
      lead.nama,
      lead.whatsapp,
      lead.email,
      lead.status,
      lead.varian,
      lead.judul_ebook,
      lead.utm_source,
      lead.utm_campaign,
      lead.utm_content,
      lead.ip,
      lead.email_terkirim,
    ]
  );
}

async function listLeads(varian) {
  await ensureSchema();
  if (varian) {
    const { rows } = await pool.query("SELECT * FROM ebook_leads WHERE varian = $1 ORDER BY id DESC", [varian]);
    return rows;
  }
  const { rows } = await pool.query("SELECT * FROM ebook_leads ORDER BY id DESC");
  return rows;
}

// ---------- Email (Resend API prioritas utama, fallback SMTP / mode uji) ----------
const RESEND_API_KEY = env("RESEND_API_KEY");
const transporter = env("SMTP_HOST")
  ? nodemailer.createTransport({
      host: env("SMTP_HOST"),
      port: Number(env("SMTP_PORT", "465")),
      secure: env("SMTP_PORT", "465") === "465",
      auth: { user: env("SMTP_USER"), pass: env("SMTP_PASS").replace(/\s+/g, "") },
    })
  : nodemailer.createTransport({ jsonTransport: true });

const TPL_HTML = fs.readFileSync(path.join(ROOT_DIR, "templates", "email-ebook.html"), "utf8");
const TPL_TEXT = fs.readFileSync(path.join(ROOT_DIR, "templates", "email-ebook.txt"), "utf8");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const render = (tpl, vars, html) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in vars ? (html ? esc(vars[k]) : vars[k]) : ""));
const outboxFallback = [];

async function sendEbookEmail(lead) {
  const vars = {
    nama: lead.nama,
    judul_ebook: JUDUL[lead.varian].toUpperCase(),
    link_download_ebook: ebookLink(lead.varian),
    waktu_webinar: env("WAKTU_WEBINAR", "19.30–21.30 WIB"),
    harga_tiket: env("HARGA_TIKET", "Rp29.000"),
    link_pendaftaran_webinar: env("LINK_PENDAFTARAN_WEBINAR"),
  };
  const from = env("EMAIL_FROM", "Metro Institute <no-reply@ebook.metroinstitute.site>");
  const replyTo = env("EMAIL_REPLY_TO") || undefined;
  const subject = `Ini e-book ${JUDUL[lead.varian]} untukmu, ${lead.nama}`;
  const html = render(TPL_HTML, vars, true);
  const text = render(TPL_TEXT, vars, false);

  if (RESEND_API_KEY) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [`${lead.nama} <${lead.email}>`],
        reply_to: replyTo,
        subject,
        html,
        text,
      }),
    });
    if (!r.ok) {
      const errBody = await r.text().catch(() => r.statusText);
      let msg = errBody;
      try { msg = JSON.parse(errBody).message || errBody; } catch {}
      throw new Error(`Resend ${r.status}: ${String(msg).slice(0, 120)}`);
    }
    return;
  }

  const info = await transporter.sendMail({
    from,
    replyTo,
    to: { name: lead.nama, address: lead.email },
    subject,
    html,
    text,
  });
  if (!env("SMTP_HOST")) {
    if (process.env.VERCEL) throw new Error("RESEND_API_KEY belum dikonfigurasi");
    const m = JSON.parse(info.message);
    const preview = `<p style="font:14px Arial;padding:8px 12px;background:#FFF6D6">Kepada: ${esc(m.to[0].address)} · Subjek: ${esc(m.subject)}</p>` + m.html;
    outboxFallback.push(preview);
    if (!process.env.VERCEL) {
      const dir = path.join(ROOT_DIR, "data", "outbox");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${Date.now()}.html`), preview);
    }
  }
}

// ---------- Validasi ----------
function normalizeWA(s) {
  let d = String(s || "").replace(/\D/g, "");
  if (d.startsWith("0")) d = "62" + d.slice(1);
  else if (d.startsWith("8")) d = "62" + d;
  return /^62\d{8,13}$/.test(d) ? d : null;
}
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
const hits = new Map(); // maks 5 kiriman per IP per 10 menit
function rateLimited(ip) {
  const now = Date.now(), win = 10 * 60 * 1000;
  const arr = (hits.get(ip) || []).filter((t) => now - t < win);
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 5000) for (const [k, v] of hits) if (now - v.at(-1) > win) hits.delete(k);
  return arr.length > 5;
}

// ---------- Login admin (cookie bertanda tangan) ----------
const SECRET = env("SESSION_SECRET") || crypto.randomBytes(32).toString("hex");
const sign = (v) => v + "." + crypto.createHmac("sha256", SECRET).update(v).digest("base64url");
function hasSignedCookie(req, name) {
  const prefix = name + "=";
  const c = (req.get("cookie") || "").split(/;\s*/).find((x) => x.startsWith(prefix));
  if (!c) return false;
  const val = decodeURIComponent(c.slice(prefix.length)), [exp] = val.split(".");
  return sign(exp) === val && Number(exp) > Date.now();
}
const isAdmin = (req) => hasSignedCookie(req, "adm");
function requireAdmin(req, res, next) {
  if (isAdmin(req)) return next();
  if (req.path.startsWith("/api/") || req.path.endsWith(".xlsx")) return res.status(401).json({ ok: false, error: "Belum login" });
  return res.redirect(303, "/leads/login");
}
const loginTries = new Map();

// ---------- Server ----------
const app = express();
app.set("trust proxy", env("TRUST_PROXY", "1") === "1" ? 1 : false);
app.disable("x-powered-by");
app.use(express.urlencoded({ extended: false, limit: "20kb" }));
app.use(express.json({ limit: "50kb" }));

app.post("/api/lead", async (req, res) => {
  const wantsJSON = (req.get("accept") || "").includes("application/json");
  const fail = (code, msg) => (wantsJSON ? res.status(code).json({ ok: false, error: msg }) : res.status(code).send(msg));
  const b = req.body || {};
  if (b.website) return wantsJSON ? res.json({ ok: true, redirect: "/terima-kasih" }) : res.redirect(303, "/terima-kasih");
  if (rateLimited(req.ip)) return fail(429, "Terlalu banyak percobaan. Coba lagi beberapa menit lagi.");

  const nama = String(b.nama || "").trim().slice(0, 80);
  const email = String(b.email || "").trim().toLowerCase().slice(0, 120);
  const whatsapp = normalizeWA(b.whatsapp);
  const varian = JUDUL[b.varian_judul] ? b.varian_judul : "A";
  if (nama.length < 2) return fail(400, "Nama belum diisi dengan benar.");
  if (!whatsapp) return fail(400, "Nomor WhatsApp belum benar. Contoh: 0812 3456 7890");
  if (!isEmail(email)) return fail(400, "Alamat email belum benar.");

  const lead = {
    created_at: new Date().toLocaleString("sv-SE", { timeZone: "Asia/Jakarta" }),
    nama, whatsapp, email, varian, judul_ebook: JUDUL[varian],
    status: String(b.status || "").slice(0, 40),
    utm_source: String(b.utm_source || "").slice(0, 100),
    utm_campaign: String(b.utm_campaign || "").slice(0, 100),
    utm_content: String(b.utm_content || "").slice(0, 100),
    ip: req.ip, email_terkirim: "ya",
  };
  try { await sendEbookEmail(lead); }
  catch (e) { console.error("Gagal kirim email ke", email, "-", e.message); lead.email_terkirim = "tidak"; }
  try { await insertLead(lead); }
  catch (e) { console.error("Gagal simpan lead", e.message); }

  const tkExp = String(Date.now() + 30 * 60 * 1000);
  res.setHeader("Set-Cookie", `tk=${encodeURIComponent(sign(tkExp))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800${req.secure ? "; Secure" : ""}`);
  const p = new URLSearchParams({ v: varian });
  ["utm_source", "utm_campaign", "utm_content"].forEach((k) => lead[k] && p.set(k, lead[k]));
  const redirect = "/terima-kasih?" + p.toString();
  return wantsJSON ? res.json({ ok: true, redirect }) : res.redirect(303, redirect);
});

// ----- Dashboard Leads (/leads) -----
app.get("/admin", (req, res) => res.redirect(302, "/leads"));
app.get("/admin/login", (req, res) => res.redirect(302, "/leads/login"));

app.get("/leads/login", (req, res) => res.sendFile(path.join(ROOT_DIR, "admin", "login.html")));
app.post("/leads/login", (req, res) => {
  const ip = req.ip, now = Date.now();
  const t = (loginTries.get(ip) || []).filter((x) => now - x < 15 * 60 * 1000);
  if (t.length >= 10) return res.status(429).send("Terlalu banyak percobaan login. Coba lagi 15 menit lagi.");
  const pass = String((req.body || {}).password || "");
  const want = env("ADMIN_PASSWORD");
  const ok = want.length >= 8 && pass.length === want.length && crypto.timingSafeEqual(Buffer.from(pass), Buffer.from(want));
  if (!ok) { t.push(now); loginTries.set(ip, t); return res.redirect(303, "/leads/login?salah=1"); }
  const exp = String(now + 7 * 24 * 3600 * 1000);
  res.setHeader("Set-Cookie", `adm=${encodeURIComponent(sign(exp))}; Path=/leads; HttpOnly; SameSite=Strict; Max-Age=${7 * 24 * 3600}${req.secure ? "; Secure" : ""}`);
  res.redirect(303, "/leads");
});
app.post("/leads/logout", (req, res) => {
  res.setHeader("Set-Cookie", "adm=; Path=/leads; HttpOnly; SameSite=Strict; Max-Age=0");
  res.redirect(303, "/leads/login");
});

app.use("/leads", (req, res, next) => (req.path === "/login" ? next() : requireAdmin(req, res, next)));
app.get("/leads", (req, res) => res.sendFile(path.join(ROOT_DIR, "admin", "index.html")));
app.get("/leads/api/leads", async (req, res) => {
  try {
    const leads = await listLeads(JUDUL[req.query.varian] ? req.query.varian : "");
    res.json({ ok: true, leads });
  } catch (e) {
    console.error("Gagal ambil leads:", e.message);
    res.status(500).json({ ok: false, error: "Gagal mengambil data leads" });
  }
});

app.post("/leads/api/leads/delete", async (req, res) => {
  if (!(req.get("content-type") || "").includes("application/json")) return res.status(415).json({ ok: false });
  const { ids, all, varian } = req.body || {};
  try {
    await ensureSchema();
    let n = 0;
    if (all === true) {
      const r = JUDUL[varian]
        ? await pool.query("DELETE FROM ebook_leads WHERE varian = $1", [varian])
        : await pool.query("DELETE FROM ebook_leads");
      n = r.rowCount || 0;
    } else if (Array.isArray(ids) && ids.length && ids.length <= 5000) {
      const cleanIds = ids.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0);
      if (!cleanIds.length) return res.status(400).json({ ok: false, error: "Tidak ada data yang dipilih" });
      const r = await pool.query("DELETE FROM ebook_leads WHERE id = ANY($1::int[])", [cleanIds]);
      n = r.rowCount || 0;
    } else {
      return res.status(400).json({ ok: false, error: "Tidak ada data yang dipilih" });
    }
    res.json({ ok: true, deleted: n });
  } catch (e) {
    console.error("Gagal hapus leads:", e.message);
    res.status(500).json({ ok: false, error: "Gagal menghapus data leads" });
  }
});

app.get("/leads/export.xlsx", async (req, res) => {
  try {
    const varian = JUDUL[req.query.varian] ? req.query.varian : "";
    const rows = await listLeads(varian);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Leads");
    ws.columns = [
      { header: "Waktu (WIB)", key: "created_at", width: 20 }, { header: "Nama", key: "nama", width: 24 },
      { header: "WhatsApp", key: "whatsapp", width: 16 }, { header: "Email", key: "email", width: 30 },
      { header: "Status", key: "status", width: 20 }, { header: "Varian", key: "varian", width: 8 },
      { header: "Judul e-book", key: "judul_ebook", width: 34 }, { header: "utm_source", key: "utm_source", width: 14 },
      { header: "utm_campaign", key: "utm_campaign", width: 16 }, { header: "utm_content", key: "utm_content", width: 16 },
      { header: "Email terkirim", key: "email_terkirim", width: 16 },
    ];
    const safe = (v) => { const s = String(v ?? ""); return /^[=+\-@]/.test(s) ? "'" + s : s; };
    rows.forEach((r) => ws.addRow(Object.fromEntries(ws.columns.map((c) => [c.key, safe(r[c.key])]))));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: "frozen", ySplit: 1 }];
    ws.autoFilter = { from: "A1", to: "K1" };
    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="Lead ebook Metro Institute ${day}${varian ? " varian " + varian : ""}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (e) {
    console.error("Gagal export xlsx:", e.message);
    res.status(500).send("Gagal mengekspor Excel.");
  }
});

app.get("/leads/outbox", (req, res) => {
  if (outboxFallback.length) return res.send(outboxFallback.at(-1));
  const dir = path.join(ROOT_DIR, "data", "outbox");
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  if (!files.length) return res.send("Belum ada email di outbox (outbox hanya terisi saat SMTP_HOST kosong / mode uji).");
  res.send(fs.readFileSync(path.join(dir, files.at(-1)), "utf8"));
});

// ----- Halaman publik -----
app.get(["/terima-kasih", "/terima-kasih.html"], (req, res) => {
  if (!hasSignedCookie(req, "tk")) {
    const v = String(req.query.v || "").toUpperCase();
    return res.redirect(302, v === "B" ? "/b" : v === "C" ? "/c" : "/");
  }
  return res.sendFile(path.join(ROOT_DIR, "public", "terima-kasih.html"));
});
app.use(express.static(path.join(ROOT_DIR, "public"), { extensions: ["html"], maxAge: "1h" }));
app.get("/healthz", async (req, res) => {
  try {
    await ensureSchema();
    res.json({ ok: true, db: "connected" });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server jalan di http://localhost:${PORT}`);
    if (RESEND_API_KEY) console.log("Resend API siap.");
    else if (!env("SMTP_HOST")) console.log("PERINGATAN: RESEND_API_KEY & SMTP_HOST kosong -> mode uji, email tidak dikirim (lihat /leads/outbox).");
    else transporter.verify().then(() => console.log("SMTP siap.")).catch((e) => console.error("SMTP bermasalah:", e.message));
    if (env("ADMIN_PASSWORD").length < 8) console.log("PERINGATAN: ADMIN_PASSWORD kosong atau kurang dari 8 karakter -> halaman /leads tidak bisa dibuka.");
    if (!env("SESSION_SECRET")) console.log("PERINGATAN: SESSION_SECRET kosong -> admin harus login ulang tiap server restart.");
    if (!DATABASE_URL) console.log("PERINGATAN: DATABASE_URL belum diisi -> data leads tidak akan tersimpan.");
    else ensureSchema().then(() => console.log("PostgreSQL Supabase siap (tabel ebook_leads).")).catch((e) => console.error("Database bermasalah:", e.message));
    ["A", "B", "C"].forEach((v) => !ebookLink(v) && console.log(`PERINGATAN: link e-book varian ${v} belum diisi`));
  });
}

module.exports = app;
