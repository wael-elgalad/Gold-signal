#!/usr/bin/env node
"use strict";
/* ═══════════════════════════════════════════════════════════════════════════
   EASY MONEY PRO — محرك الاختبار التاريخي (نسخة الأوامر المعلّقة) — Node.js
   نقل مطابق لمحرك الإدارة في backtest.py، مع مصدر إشارات حقيقي: المحرك الرسمي
   المستخرج من index.html وقت التشغيل — نفس المنطق الذي يولّد الإشارات الحية.

   حدث-بحدث على شموع M15 بترتيب زمني صحيح لكل شمعة:
     (1) افتتاح الشمعة → إغلاق نهاية الأسبوع إذا لزم
     (2) الأوامر المعلقة: تنفيذ/انتهاء/إلغاء + الإشارة السوقية عند الافتتاح
     (3) إدارة الصفقة داخل الشمعة: وقف أولاً (متحفظ) ثم الأهداف بالترتيب
     (4) إغلاق الشمعة → خروج الصفقة الخاملة + تحديث التعادل/الوقف المتحرك
     (5) توليد إشارة جديدة من إغلاق الشمعة (سوقية أو معلّقة)

   قواعد متحفظة معلنة (كما في backtest.py):
     - إذا لمست الشمعة الوقف وأي هدف معاً → يُحتسب الوقف أولاً.
     - نقل الوقف للتعادل/التحريك يسري من الشمعة التالية لتحقق الشرط.
     - الأوامر المعلقة: تنتهي بعد LIMIT_EXPIRE_BARS، وتُلغى إذا أغلق السعر
       عكسياً بعيداً عنها (فشل الهيكل)، وتُرفض التعبئة خارج نافذة الجلسة.

   الاستخدام:
     node run_backtest.js                      # آخر 90 يوماً
     node run_backtest.js --days 180
     node run_backtest.js --days 120 --capital 20000 --risk-aplus 0.01
     node run_backtest.js --days 90 --csv trades.csv
     node run_backtest.js --no-cache              # تنزيل كامل بتجاوز الكاش المحلي

     داخل GitHub Actions: تعذّر الوصول إلى Bybit (حجب عناوين العدّاءات السحابية)
     يُبدِّل تلقائياً إلى بيانات تركيبية حتمية لفحص سلامة المحرك والتشغيل فقط،
     والنتائج حينها غير حقيقية — ولا تُخزَّن في الكاش إطلاقاً.
   ═══════════════════════════════════════════════════════════════════════════ */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

// ═══════════════════════════════════════════════════════════════════════
// تحميل المحرك الرسمي: يُستخرج حرفياً من index.html وقت التشغيل في الذاكرة
// (وحدة UMD مستقلة عن DOM). بلا ملف وسيط بلا تكرار بلا انحراف —
// أي تحديث لمنطق المحرك داخل index.html ينعكس على الاختبار فوراً.
// ═══════════════════════════════════════════════════════════════════════
function loadEngine(dir) {
  const html = fs.readFileSync(path.join(dir, "index.html"), "utf-8");
  const opens = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m.index);
  const closes = [...html.matchAll(/<\/script>/g)].map((m) => m.index);
  for (const s of opens) {
    const close = closes.find((c) => c > s);
    if (close === undefined) continue;
    const block = html.slice(html.indexOf(">", s) + 1, close);
    if (!/\(function\s*\(\s*root\s*,\s*factory\s*\)/.test(block)) continue;
    // نغلّف الوحدة بmodule محلي كي يسلك فرع module.exports في غلاف UMD
    const exports_ = vm.runInThisContext(
      `(function () { const module = { exports: {} };\n${block}\nreturn module.exports; })()`,
      { filename: "emp-engine-from-index.html" }
    );
    if (!exports_ || !exports_.buildContext || !exports_.evaluateSignal) {
      throw new Error("وحدة المحرك مُستخرجة لكن واجهتها غير مكتملة");
    }
    return exports_;
  }
  throw new Error("لم يُعثر على وحدة المحرك UMD داخل index.html");
}

const EMP = loadEngine(__dirname);

const C = EMP.C;
// بوابات المحرك الحية (أخبار/تبريد) مغلقة في الاختبار التاريخي — العدّاء يطبّق
// بواباته المعلنة أدناه، وجدول الأخبار يدوي ولا وجود له خارج اللوحة الحية.
EMP.setGates({ news: false, cd: false });

// ── إعدادات إدارة رأس المال والانضباط (تُعدّل من سطر الأوامر) ──────
// القيم المأخوذة من محرك اللوحة (engine.js) تُقرأ منه مباشرة؛ والبقية قيم
// افتراضية متحفظة موثقة — عدّلها بحسابك قبل الاعتماد على النتائج.
const CFG = {
  INITIAL_CAPITAL: 10000,           // رأس المال الابتدائي ($)
  // توزيع الكسور على الأهداف — المحرك يولّد 3 أهداف فعّالة (TP4/TP5 معطّلة
  // بقيمة 0 في tp_r وتُتجاهل). يجب أن يجمع مجموع الأهداف الفعّالة إلى 1.0
  TP_FRACTIONS: [0.40, 0.35, 0.25, 0, 0],
  // تكاليف الدورة لكل وحدة ($/أونصة) — من COST_FALLBACK في المحرك
  COST_SPREAD: C.COST_FALLBACK.spread,
  COST_COMMISSION: C.COST_FALLBACK.commission,
  COST_SLIPPAGE: C.COST_FALLBACK.slippage,
  // المخاطرة لكل صفقة (كسر من رأس المال) عند التعبئة
  RISK_APLUS: 0.010,                // درجة A+
  RISK_B: 0.005,                    // درجة B
  MAX_RISK: 0.015,                  // سقف مطلق للمخاطرة
  MAX_LEVERAGE: 20,                 // أقصى رافعة فعّالة (حجم الصفقة / رأس المال)
  MIN_UNIT: 0.01,                   // أقل وحدة تداول (أونصة)
  // خانق المخاطرة التكيفي: يراقب آخر THROTTLE_WINDOW صفقة بوحدات R
  THROTTLE_ENABLED: true,
  THROTTLE_WINDOW: 10,
  THROTTLE_PAUSE_R: -1.5, THROTTLE_PAUSE_MULT: 0.0,  // نزيف حاد → صفقات صفر
  THROTTLE_LOW_R: -0.5,  THROTTLE_LOW_MULT: 0.5,
  THROTTLE_MID_R: 0.0,   THROTTLE_MID_MULT: 0.75,
  // نافذة الجلسة (UTC) — ساعات السيولة الفعلية للذهب
  ENTRY_HOUR_START: 7, ENTRY_HOUR_END: 20,
  NO_ENTRIES_WEEKEND: true,
  FLAT_FRIDAY_HOUR: 19,             // تصفير إجباري الجمعة من هذه الساعة (UTC)
  // حدود الانضباط
  MAX_TRADES_PER_DAY: 3,
  MAX_TRADES_PER_WEEK: 12,
  DAILY_STOP_PCT: 0.03,             // وقف يومي عند -3% من رأس المال
  COOLDOWN_AFTER_LOSS_BARS: C.COOLDOWN_BARS,  // تبريد بعد خسارة كاملة (4 شموع)
  COOLDOWN_AFTER_EXIT_BARS: 2,                // تبريد عام بعد أي خروج
  // حدود الوقف — من المحرك
  SL_MIN_ATR: C.SL_MIN_ATR,
  SL_MAX_ATR: C.SL_MAX_ATR,
  // التعادل والتحريك
  BE_TRIGGER_TP: 1,                 // بعد TP1: وقف إلى التعادل
  TRAIL_TRIGGER_TP: 2,              // بعد TP2: وقف متحرك
  BE_OFFSET_ATR: 0.10,              // التعادل + هامش ATR صغير
  TRAIL_ATR_MULT: C.TRAIL_LIMIT_MAX_ATR,      // 1.5 ATR خلف الأفضل
  // الخروج الزمني — مطابق أفق المعايرة ADAPT_HORIZON في المحرك
  TIME_STOP_BARS: C.ADAPT_HORIZON,  // خروج سوقي بعد 8 شموع مهما كانت الحالة
  STALE_BARS: 24,                   // بعد 6 ساعات: خروج "متقادم" إن كان الاتجاه عكسياً
  STALE_MIN_R: 0.2,
  // الأوامر المعلقة
  LIMIT_EXPIRE_BARS: 8,             // صلاحية الطلب المعلق
  LIMIT_CANCEL_ATR: 1.2,            // إلغاء عند إغلاق عكسي أبعد من هذا
};

// واجهة الأوامر
const argv = process.argv.slice(2);
function argVal(name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}
const DAYS = Math.max(10, Math.min(720, parseInt(argVal("--days") || "90", 10)));
if (argVal("--capital")) CFG.INITIAL_CAPITAL = parseFloat(argVal("--capital"));
if (argVal("--risk-aplus")) CFG.RISK_APLUS = parseFloat(argVal("--risk-aplus"));
if (argVal("--risk-b")) CFG.RISK_B = parseFloat(argVal("--risk-b"));
if (argVal("--max-trades-day")) CFG.MAX_TRADES_PER_DAY = parseInt(argVal("--max-trades-day"), 10);
const CSV_OUT = argVal("--csv");

// ═══════════════════════════════ جلب البيانات ═══════════════════════════
const BAR_MS = 900000;

// ── كاش الشموع على القرص (v1.1.0): أول تشغيل ينزّل التاريخ كاملاً ويخزّنه في .cache/،
//    والتشغيلات التالية تجلب الشموع الجديدة فقط فتصبح شبه فورية. المجلد مستثنى في .gitignore،
//    و--no-cache يفرض تنزيلاً كاملاً. الكاش للسرعة فقط — منطق الجلب عبر Bybit كما هو.
const CACHE_DIR = path.join(__dirname, ".cache");
const CACHE_FILE = path.join(CACHE_DIR, "XAUUSDT_m15.json");
const NO_CACHE = argv.includes("--no-cache");

function loadCache() {
  if (!fs.existsSync(CACHE_FILE)) return null;
  try {
    const arr = JSON.parse(fs.readFileSync(CACHE_FILE, "utf-8"));
    if (!Array.isArray(arr) || !arr.length) return null;
    const seen = new Set();
    return arr
      .map((b) => ({ t: +b.t, o: +b.o, h: +b.h, l: +b.l, c: +b.c, v: +b.v }))
      .filter((b) => Number.isFinite(b.t) && b.t > 0 && (seen.has(b.t) ? false : (seen.add(b.t), true)))
      .sort((a, b) => a.t - b.t);
  } catch (e) { return null; }
}

function saveCache(bars) {
  if (USING_SYNTHETIC) return false; // لا تُخزَّن البيانات التركيبية في الكاش إطلاقاً
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(bars), "utf-8");
    return true;
  } catch (e) { return false; }
}

// جلب صفحات كامل بين نقطتين زمنيتين (منطق الترقيم الأصلي كما هو)

// مصدر البيانات قابل للتبديل عبر BT_API_BASE (لاختبار مسار الفشل محلياً) — الافتراضي Bybit الرسمي
const API_BASE = process.env.BT_API_BASE || "https://api.bybit.com";

// داخل CI فقط: إن تعذر الوصول إلى Bybit (حجب جغرافي/شبكي لعناوين العدّاءات السحابية)
// تُشغَّل بيانات تركيبية حتمية بدلاً من إسقاط التشغيل — هدف الـ CI الموثَّق هو فحص
// سلامة استخراج وحدة المحرك من index.html وسلامة دورة التشغيل، وليس نتائج السوق الحقيقية.
// خارج CI يبقى فشل الجلب خطأً ظاهراً كالسابق حتى لا تُنتَج نتائج مزيفة لمستخدم حقيقي.
const IN_CI = process.env.GITHUB_ACTIONS === "true";
let USING_SYNTHETIC = false;
function syntheticKlines(startMs, endMs) {
  USING_SYNTHETIC = true;
  let seed = 20261130 >>> 0; // بذرة ثابتة → تشغيل قابل للتكرار
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const bars = [];
  let price = 3520;
  let t = Math.ceil(startMs / BAR_MS) * BAR_MS;
  while (t < endMs) {
    const dow = new Date(t).getUTCDay();
    if (dow !== 6 && dow !== 0) { // تجاهل عطلة نهاية الأسبوع كالسوق الحقيقي
      const o = price;
      const c = +(price * (1 + (rnd() - 0.48) * 0.0012)).toFixed(2);
      const h = +(Math.max(o, c) * (1 + rnd() * 0.0009)).toFixed(2);
      const l = +(Math.min(o, c) * (1 - rnd() * 0.0009)).toFixed(2);
      const v = +(400 + rnd() * 1200).toFixed(1);
      bars.push({ t, o, h, l, c, v });
      price = c;
    }
    t += BAR_MS;
  }
  return bars;
}

async function fetchKlinesRaw(startMs, endMs, allowSynthetic = false) {
  try {
    const out = [];
    let cursor = startMs;
    while (cursor < endMs) {
      // ملاحظة: صيغة start فقط — Bybit عندها يرقّم تصاعدياً صحيحاً لأي حجم نافذة؛
      // إضافة end تجعله يعيد الأحدث أولاً فيكسر الترقيم فوق 1000 شمعة
      const url = `${API_BASE}/v5/market/kline?category=linear&symbol=XAUUSDT&interval=15&start=${cursor}&limit=1000`;
      let rows = null, lastErr = null;
      for (let a = 0; a < 3 && rows === null; a++) {
        try {
          const res = await fetch(url, { cache: "no-store" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const j = await res.json();
          if (j.retCode !== 0 || !j.result) throw new Error("bybit: " + (j.retMsg || "خطأ"));
          const list = j.result.list || [];
          if (list.length) rows = list; else lastErr = new Error("empty");
        } catch (e) { lastErr = e; }
        if (rows === null) await new Promise((r) => setTimeout(r, 400 * (a + 1)));
      }
      if (rows === null) throw (lastErr || new Error("bybit: فشل الجلب"));
      if (!rows.length) break;
      const page = rows
        .map((r) => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] }))
        .sort((a, b) => a.t - b.t);
      for (const b of page) out.push(b);
      cursor = page[page.length - 1].t + BAR_MS;
      if (page.length < 1000) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    const seen = new Set();
    return out.filter((b) => (seen.has(b.t) ? false : (seen.add(b.t), true))).sort((a, b) => a.t - b.t);
  } catch (e) {
    // البديل التركيبي مسموح فقط في مسار التنزيل الكامل (وهو مسار CI حتماً — الكاش غير
    // موجود على العدّاءات). إخفاق التحديث التزايدي مع كاش موجود يبقى خطأً ظاهراً صادقاً.
    if (!IN_CI || !allowSynthetic) throw e;
    console.error(`⚠️  تعذر جلب شموع Bybit (${e.message || e}) — بيئة CI: تُشغَّل بيانات تركيبية حتمية للتحقق من`);
    console.error(`    سلامة استخراج المحرك ودورة التشغيل فقط. النتائج المعروضة أدناه غير حقيقية وليست أداءً للسوق.`);
    return syntheticKlines(startMs, endMs);
  }
}

function mergeBars(a, b) {
  const seen = new Set();
  return a.concat(b)
    .filter((x) => (seen.has(x.t) ? false : (seen.add(x.t), true)))
    .sort((x, y) => x.t - y.t);
}

async function fetchKlines(days) {
  const end = Date.now();
  // محاذاة بداية النافذة لبداية شمعة — وإلا كان أول شمعة كاش أحدث من start دائماً
  // وسيُطلق جلب رأس بلا داعٍ في كل تشغيل
  const start = Math.floor((end - days * 86400000) / BAR_MS) * BAR_MS;
  // --no-cache يعني تجاهل الكاش كمصدر بيانات لهذا التشغيل، لكن الكاش القديم
  // إن وُجد يُدمج مع التنزيل الطازج لا يُهدم — التشغيلات القادمة تستفيد منه
  const cached = NO_CACHE ? null : loadCache();
  if (!cached) {
    const bars = await fetchKlinesRaw(start, end, true); // مسار تنزيل كامل — مسموح فيه البديل التركيبي داخل CI
    const saved = NO_CACHE ? mergeBars(loadCache() || [], bars) : bars;
    if (saveCache(saved)) {
      console.log(`كاش الشموع: خُزّنت ${saved.length} شمعة في .cache/ — التشغيل القادم يجلب الزيادة فقط (--no-cache للتنزيل الكامل)`);
    }
    return bars;
  }
  const first = cached[0].t, last = cached[cached.length - 1].t;
  if (last < start) {
    // الكاش أقدم من النافذة المطلوبة كلياً — تنزيل كامل ويُدمج مع القديم
    const bars = await fetchKlinesRaw(start, end, true); // مسار تنزيل كامل — مسموح فيه البديل التركيبي داخل CI
    saveCache(mergeBars(cached, bars));
    console.log(`كاش الشموع: القديم خارج النافذة (${cached.length} شمعة) — تنزيل كامل ${bars.length} شمعة`);
    return bars;
  }
  // الاتحاد الكامل يُخزَّن (قد يسبق بداية النافذة المطلوبة)، والمرجَّع مقتصر على النافذة
  let full, headN = 0, tailN = 0;
  if (first > start) {
    // الكاش لا يغطي بداية النافذة — جلب الرأس الناقص
    const head = await fetchKlinesRaw(start, first);
    headN = head.length;
    full = mergeBars(head, cached);
  } else {
    full = cached;
  }
  // الشمعة الأخيرة في الكاش ربما قُطفت وهي مفتوحة (منتصف تكوينها) — تُعاد جلبها دائماً وتُستبدل
  const tail = await fetchKlinesRaw(last, end);
  tailN = tail.length;
  full = mergeBars(full.filter((b) => b.t < last), tail);
  saveCache(full);
  const bars = full.filter((b) => b.t >= start);
  console.log(`كاش الشموع: ${cached.length} شمعة محفوظة | رأس +${headN} | زيادة +${tailN} | النافذة ${bars.length} شمعة`);
  return bars;
}

// ═══════════════════════════════ أدوات الوقت ════════════════════════════
// weekday بصيغة بايثون: الاثنين=0 .. الجمعة=4 .. السبت=5 .. الأحد=6
function pyWeekday(d) { return (d.getUTCDay() + 6) % 7; }
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const fDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - fDayNum + 3);
  const week = 1 + Math.round((t - firstThursday) / (7 * 86400000));
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
function dayKey(d) { return d.toISOString().slice(0, 10); }
const fmt = (t) => new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC";

// ═══════════════════════════════ الصفقة ═════════════════════════════════
class Trade {
  constructor(sig, entryTime, entryPrice, size, equity) {
    this.sig_time = sig.t;
    this.entry_time = entryTime;
    this.long = sig.long;
    this.grade = sig.grade;
    this.setup = sig.setup;
    this.regime = sig.regime;
    this.score = sig.score;
    this.entry_style = sig.style || "market";
    this.entry = entryPrice;
    this.size = size;
    this.risk_dist = Math.abs(entryPrice - sig.sl_ref) || 1e-9;
    this.sl = sig.sl_ref;
    this.sl_init = sig.sl_ref;
    const dir = this.long ? 1 : -1;
    this.tp_r = sig.tp_r.slice();
    this.tps = sig.tp_r.map((r) => entryPrice + dir * this.risk_dist * r);
    this.tp_hits = [false, false, false, false, false];
    this.fractions = CFG.TP_FRACTIONS.slice();
    this.exit_time = null;
    this.exit_reasons = [];
    this.realized = 0.0;
    this.fees = 0.0;
    this.bars_held = 0;
    this.entry_equity = equity;
    this.trail_active = false;
    this.be_active = false;
    this.highest_close = entryPrice;
    this.lowest_close = entryPrice;
    this.partial_pnls = [];
    this.sl_moves = [];
  }
  remaining() {
    let s = 0;
    for (let i = 0; i < 5; i++) if (this.tp_hits[i]) s += this.fractions[i];
    return 1.0 - s;
  }
  pnl(price) {
    const d = this.long ? (price - this.entry) : (this.entry - price);
    return d * this.size * this.remaining();
  }
  closePart(t, price, frac, reason, fee) {
    const d = this.long ? (price - this.entry) : (this.entry - price);
    const net = d * this.size * frac - fee;
    this.realized += net;
    this.fees += fee;
    this.partial_pnls.push({ t, price, frac, reason });
    return net;
  }
}

// ═══════════════════════════════ محرك الاختبار ══════════════════════════════
function runBacktest(ctx) {
  const n = ctx.length;
  if (n < 300) throw new Error("بيانات غير كافية للاختبار (أقل من 300 شمعة)");

  const o = ctx.map((r) => r.open);
  const h = ctx.map((r) => r.high);
  const l = ctx.map((r) => r.low);
  const c = ctx.map((r) => r.close);
  const atr = ctx.map((r) => r.atr);
  const h1Close = ctx.map((r) => r.h1_close);
  const h1Ema21 = ctx.map((r) => r.h1_ema21);

  let cash = CFG.INITIAL_CAPITAL;
  const cashRef = [cash];           // مرجع قابل للتعديل داخل الدوال المساعدة
  const state = { trade: null, pending: null };
  const recentR = [];               // خانق المخاطرة: آخر N صفقة بوحدات R
  const trades = [];
  const equityCurve = [];
  const dayPnl = {}, dayTrades = {}, weekTrades = {};
  const lastLossDirBar = {}, lastExitBar = {};
  const stats = {
    signals: 0, blocked_session: 0, blocked_cooldown: 0, blocked_daily_stop: 0,
    blocked_limits: 0, blocked_sl_wide: 0, blocked_in_trade: 0, reversals: 0,
    weekend_exits: 0, stale_exits: 0, time_exits: 0, be_moves: 0, trail_moves: 0,
    tp_fills: [0, 0, 0, 0, 0], limit_placed: 0, limit_filled: 0, limit_expired: 0,
    limit_cancelled: 0, limit_no_session: 0, market_entries: 0,
    throttle_blocks: 0, throttle_reductions: 0,
  };

  function fee(kind) {
    if (kind === "entry") return CFG.COST_SPREAD + CFG.COST_COMMISSION / 2 + CFG.COST_SLIPPAGE;
    if (kind === "tp") return CFG.COST_COMMISSION / 2;
    return CFG.COST_COMMISSION / 2 + CFG.COST_SLIPPAGE; // stop/stale
  }

  function riskMultiplier() {
    if (!CFG.THROTTLE_ENABLED || recentR.length < CFG.THROTTLE_WINDOW) return 1.0;
    const m = recentR.reduce((s, v) => s + v, 0) / recentR.length;
    stats.throttle_blocks++;
    if (m <= CFG.THROTTLE_PAUSE_R) return CFG.THROTTLE_PAUSE_MULT;
    if (m <= CFG.THROTTLE_LOW_R) return CFG.THROTTLE_LOW_MULT;
    if (m <= CFG.THROTTLE_MID_R) return CFG.THROTTLE_MID_MULT;
    return 1.0;
  }

  function finalize(tr, i, t, day) {
    trades.push(tr);
    dayPnl[day] = (dayPnl[day] || 0.0) + tr.realized;
    const riskUsd = tr.size * tr.risk_dist;
    recentR.push(riskUsd > 0 ? tr.realized / riskUsd : 0.0);
    if (recentR.length > CFG.THROTTLE_WINDOW) recentR.shift();
    const d = tr.long ? 1 : -1;
    if (tr.realized < 0) lastLossDirBar[d] = i;
    lastExitBar[d] = i;
  }

  function gatesOk(sig, i, hour, weekday, day, week) {
    const inSession = CFG.ENTRY_HOUR_START <= hour && hour <= CFG.ENTRY_HOUR_END && weekday <= 4;
    const weekendBlock = CFG.NO_ENTRIES_WEEKEND &&
      (weekday >= 5 || (weekday === 4 && hour >= CFG.FLAT_FRIDAY_HOUR));
    if (weekendBlock || !inSession) { stats.blocked_session++; return false; }
    if ((dayTrades[day] || 0) >= CFG.MAX_TRADES_PER_DAY ||
        (weekTrades[week] || 0) >= CFG.MAX_TRADES_PER_WEEK) { stats.blocked_limits++; return false; }
    if ((dayPnl[day] || 0.0) <= -CFG.DAILY_STOP_PCT * cashRef[0]) { stats.blocked_daily_stop++; return false; }
    const d = sig.long ? 1 : -1;
    if ((lastLossDirBar[d] !== undefined && i - lastLossDirBar[d] < CFG.COOLDOWN_AFTER_LOSS_BARS) ||
        (lastExitBar[d] !== undefined && i - lastExitBar[d] < CFG.COOLDOWN_AFTER_EXIT_BARS)) {
      stats.blocked_cooldown++; return false;
    }
    return true;
  }

  function tryEnter(sig, fillPrice, i, t, day, week) {
    const mult = riskMultiplier();
    if (mult < 1.0) stats.throttle_reductions++;
    const slDist = Math.abs(fillPrice - sig.sl_ref);
    if (slDist < CFG.SL_MIN_ATR * sig.atr || slDist > CFG.SL_MAX_ATR * sig.atr) {
      stats.blocked_sl_wide++; return;
    }
    let riskPct = Math.min(sig.grade === "A+" ? CFG.RISK_APLUS : CFG.RISK_B, CFG.MAX_RISK);
    riskPct *= mult;
    let size = (cashRef[0] * riskPct) / slDist;
    size = Math.floor(size * 100) / 100.0;
    size = Math.min(size, (cashRef[0] * CFG.MAX_LEVERAGE) / fillPrice);
    if (size < CFG.MIN_UNIT) return;
    const tr = new Trade(sig, t, fillPrice, size, cash);
    const f = size * fee("entry");
    cashRef[0] -= f;
    tr.fees += f;
    state.trade = tr;
    dayTrades[day] = (dayTrades[day] || 0) + 1;
    weekTrades[week] = (weekTrades[week] || 0) + 1;
    if (sig.style === "limit") stats.limit_filled++; else stats.market_entries++;
  }

  function manageInBar(i, t, day) {
    const tr = state.trade;
    tr.bars_held++;
    // أ) وقف الخسارة أولاً (قاعدة متحفظة)
    if ((tr.long && l[i] <= tr.sl) || (!tr.long && h[i] >= tr.sl)) {
      const rem = tr.remaining();
      const f = tr.size * rem * fee("stop");
      cashRef[0] += tr.closePart(t, tr.sl, rem, "SL", f);
      tr.exit_time = t;
      tr.exit_reasons.push(tr.trail_active ? "SL_TRAIL" : (tr.be_active ? "SL_BE" : "SL"));
      finalize(tr, i, t, day);
      state.trade = null;
      return true;
    }
    // ب) الأهداف الجزئية بالترتيب (الهدف بقيمة r=0 معطّل في خطة المحرك)
    for (let k = 0; k < 5; k++) {
      if (tr.tp_hits[k] || !tr.tp_r[k]) continue;
      const tp = tr.tps[k];
      if ((tr.long && h[i] >= tp) || (!tr.long && l[i] <= tp)) {
        const frac = tr.fractions[k];
        const f = tr.size * frac * fee("tp");
        cashRef[0] += tr.closePart(t, tp, frac, `TP${k + 1}`, f);
        tr.tp_hits[k] = true;
        stats.tp_fills[k]++;
        if (k + 1 === CFG.BE_TRIGGER_TP && !tr.be_active) { tr.be_active = true; stats.be_moves++; }
        if (k + 1 === CFG.TRAIL_TRIGGER_TP && !tr.trail_active) { tr.trail_active = true; stats.trail_moves++; }
      }
    }
    if (tr.remaining() < 1e-9) {
      tr.exit_time = t;
      tr.exit_reasons.push("ALL_TP");
      finalize(tr, i, t, day);
      state.trade = null;
      return true;
    }
    return false;
  }

  function manageOnClose(i, t, day) {
    const tr = state.trade;
    // وقف زمني صريح: خروج سوقي بعد TIME_STOP_BARS شمعة مهما كانت الحالة
    if (CFG.TIME_STOP_BARS > 0 && tr.bars_held >= CFG.TIME_STOP_BARS) {
      const rem = tr.remaining();
      const f = tr.size * rem * fee("stale");
      cashRef[0] += tr.closePart(t, c[i], rem, "TIME", f);
      tr.exit_time = t;
      tr.exit_reasons.push("TIME");
      stats.time_exits++;
      finalize(tr, i, t, day);
      state.trade = null;
      return;
    }
    // خروج المتقادم: بعد STALE_BARS مع زخم عكسي وربح لم يتجاوز STALE_MIN_R
    if (tr.bars_held > CFG.STALE_BARS && Number.isFinite(h1Close[i])) {
      const unrealR = (tr.long ? (c[i] - tr.entry) : (tr.entry - c[i])) / tr.risk_dist;
      const momAgainst = (tr.long && h1Close[i] < h1Ema21[i]) || (!tr.long && h1Close[i] > h1Ema21[i]);
      if (unrealR < CFG.STALE_MIN_R && momAgainst) {
        const rem = tr.remaining();
        const f = tr.size * rem * fee("stale");
        cashRef[0] += tr.closePart(t, c[i], rem, "STALE", f);
        tr.exit_time = t;
        tr.exit_reasons.push("STALE");
        stats.stale_exits++;
        finalize(tr, i, t, day);
        state.trade = null;
        return;
      }
    }
    if (tr.long) tr.highest_close = Math.max(tr.highest_close, c[i]);
    else tr.lowest_close = Math.min(tr.lowest_close, c[i]);
    // نقل الوقف للتعادل
    if (tr.be_active) {
      const dir = tr.long ? 1 : -1;
      const newSl = tr.entry + dir * CFG.BE_OFFSET_ATR * atr[i];
      if ((tr.long && newSl > tr.sl) || (!tr.long && newSl < tr.sl)) {
        tr.sl = newSl;
        tr.sl_moves.push({ t, sl: newSl, kind: "BE" });
      }
    }
    // الوقف المتحرك
    if (tr.trail_active) {
      if (tr.long) {
        const newSl = tr.highest_close - CFG.TRAIL_ATR_MULT * atr[i];
        if (newSl > tr.sl) { tr.sl = newSl; tr.sl_moves.push({ t, sl: newSl, kind: "TRAIL" }); }
      } else {
        const newSl = tr.lowest_close + CFG.TRAIL_ATR_MULT * atr[i];
        if (newSl < tr.sl) { tr.sl = newSl; tr.sl_moves.push({ t, sl: newSl, kind: "TRAIL" }); }
      }
    }
  }

  // ═══════════════════════ الحلقة الرئيسية حدث-بحدث ═══════════════════════
  for (let i = 0; i < n; i++) {
    const t = ctx[i].t;
    const d = new Date(t);
    const hour = d.getUTCHours();
    const weekday = pyWeekday(d);
    const day = dayKey(d);
    const week = isoWeek(d);

    // ═══ (1) إغلاق نهاية الأسبوع عند الافتتاح ═══
    if (state.trade !== null && weekday === 4 && hour >= CFG.FLAT_FRIDAY_HOUR) {
      const tr = state.trade;
      const rem = tr.remaining();
      const f = tr.size * rem * fee("stop");
      cashRef[0] += tr.closePart(t, o[i], rem, "WEEKEND", f);
      tr.exit_time = t;
      tr.exit_reasons.push("WEEKEND");
      stats.weekend_exits++;
      finalize(tr, i, t, day);
      state.trade = null;
    }
    if (state.pending !== null &&
        (weekday >= 5 || (weekday === 4 && hour >= CFG.FLAT_FRIDAY_HOUR))) {
      state.pending = null;   // إلغاء الأوامر المعلقة نهاية الأسبوع
    }

    // ═══ (2) تنفيذ الأوامر المعلقة والإشارات السوقية ═══
    let sig = state.pending;
    if (sig !== null) {
      state.pending = null;
      if (sig.style === "limit") {
        // انتهاء الصلاحية
        if (i - sig._bar > CFG.LIMIT_EXPIRE_BARS) { stats.limit_expired++; sig = null; }
        // إلغاء عند فشل الهيكل (إغلاق عكسي بعيد)
        else if ((sig.long && c[i - 1] < sig.limit - CFG.LIMIT_CANCEL_ATR * sig.atr) ||
                 (!sig.long && c[i - 1] > sig.limit + CFG.LIMIT_CANCEL_ATR * sig.atr)) {
          stats.limit_cancelled++; sig = null;
        }
      }
      if (sig !== null) {
        if (sig.style === "limit") {
          if (state.trade !== null) {
            state.pending = sig;   // ننتظر مع وجود صفقة (قد تعكس لاحقاً)
          } else {
            let fill = null;
            if (sig.long) {
              if (o[i] <= sig.limit) fill = o[i];
              else if (l[i] <= sig.limit) fill = sig.limit;
            } else {
              if (o[i] >= sig.limit) fill = o[i];
              else if (h[i] >= sig.limit) fill = sig.limit;
            }
            if (fill !== null && gatesOk(sig, i, hour, weekday, day, week)) {
              tryEnter(sig, fill, i, t, day, week);
              if (state.trade !== null) manageInBar(i, t, day); // إدارة شمعة التعبئة (وقف أولاً)
            } else if (fill !== null) {
              stats.limit_no_session++;  // لمس الطلب خارج بوابات الانضباط
            }
            if (state.trade === null) state.pending = sig; // يبقى راقداً حتى انتهائه
          }
        } else {
          // إشارة سوقية: تنفيذ عند الافتتاح
          if (state.trade !== null) {
            if (sig.grade === "A+" && sig.long !== state.trade.long) {
              const tr = state.trade;
              const rem = tr.remaining();
              const f = tr.size * rem * fee("stop");
              cashRef[0] += tr.closePart(t, o[i], rem, "REVERSE", f);
              tr.exit_time = t;
              tr.exit_reasons.push("REVERSE");
              stats.reversals++;
              finalize(tr, i, t, day);
              state.trade = null;
            } else {
              stats.blocked_in_trade++;
              sig = null;
            }
          }
          if (sig !== null && gatesOk(sig, i, hour, weekday, day, week)) {
            tryEnter(sig, o[i], i, t, day, week);
            if (state.trade !== null) manageInBar(i, t, day);
          }
        }
      }
    }

    // ═══ (3) إدارة الصفقة داخل الشمعة ═══
    if (state.trade !== null) {
      if (!manageInBar(i, t, day)) manageOnClose(i, t, day);
    }

    // ═══ (4) توليد إشارة من إغلاق هذه الشمعة (المحرك الرسمي نفسه) ═══
    if (state.pending === null && i < n - 1) {
      const newSig = EMP.evaluateSignal(ctx[i], i > 0 ? ctx[i - 1] : ctx[i]);
      if (newSig) {
        stats.signals++;
        newSig._bar = i;
        if (newSig.style === "limit") stats.limit_placed++;
        if (state.trade !== null) {
          // أثناء صفقة مفتوحة نهتم فقط بإشارات العكس A+
          if (newSig.grade === "A+" && newSig.long !== state.trade.long) state.pending = newSig;
        } else {
          const cur = state.pending;
          // استبدال الأمر المعلق فقط بإشارة معاكسة (لا نفس الاتجاه)
          if (cur === null || newSig.long !== cur.long) state.pending = newSig;
        }
      }
    }

    // ═══ (5) قيمة الحساب لحظياً ═══
    const tr = state.trade;
    const eq = cashRef[0] + (tr !== null ? tr.pnl(c[i]) : 0.0);
    equityCurve.push({ t, eq });
  }

  // تسوية نهائية: إغلاق أي صفقة مفتوحة عند آخر شمعة
  if (state.trade !== null) {
    const i = n - 1, t = ctx[n - 1].t;
    const tr = state.trade;
    const rem = tr.remaining();
    const f = tr.size * rem * fee("stop");
    cashRef[0] += tr.closePart(t, c[i], rem, "EOD", f);
    tr.exit_time = t;
    tr.exit_reasons.push("EOD");
    finalize(tr, i, t, dayKey(new Date(t)));
    equityCurve[equityCurve.length - 1] = { t, eq: cashRef[0] };
  }

  return { trades, equityCurve, stats, finalCash: cashRef[0] };
}

// ═══════════════════════════════════ التقرير ════════════════════════════════
function report(res, ctx) {
  const { trades, equityCurve, stats, finalCash } = res;
  const eqArr = equityCurve.map((p) => p.eq);
  let peak = -Infinity, maxDd = 0;
  for (const v of eqArr) {
    if (v > peak) peak = v;
    const dd = (peak - v) / peak;
    if (dd > maxDd) maxDd = dd;
  }
  const wins = trades.filter((t) => t.realized > 0);
  const losses = trades.filter((t) => t.realized <= 0);
  const grossWin = wins.reduce((s, t) => s + t.realized, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.realized, 0));
  const retPct = ((finalCash / CFG.INITIAL_CAPITAL) - 1) * 100;
  const days = (ctx[ctx.length - 1].t - ctx[0].t) / 86400000;

  const line = "─".repeat(64);
  console.log("\n" + "═".repeat(64));
  console.log("  EASY MONEY PRO — تقرير الاختبار التاريخي (محرك اللوحة الرسمي)");
  console.log("═".repeat(64));
  console.log(`الفترة           : ${fmt(ctx[0].t)} ← ${fmt(ctx[ctx.length - 1].t)}  (${Math.round(days)} يوم)`);
  console.log(`الشموع           : ${ctx.length} × M15 XAUUSDT (Bybit)`);
  console.log(`مصدر البيانات     : ${USING_SYNTHETIC ? "تركيبية — فحص سلامة المحرك فقط ⚠️" : "Bybit — شموع حقيقية"}`);
  console.log(`رأس المال        : $${CFG.INITIAL_CAPITAL.toLocaleString()} → $${finalCash.toLocaleString(undefined, { maximumFractionDigits: 2 })}  (${retPct >= 0 ? "+" : ""}${retPct.toFixed(2)}%)`);
  console.log(`أقصى تراجع       : ${(maxDd * 100).toFixed(2)}%`);
  console.log(`عدد الصفقات      : ${trades.length} (رابحة ${wins.length} / خاسرة ${losses.length})`);
  if (trades.length) {
    const winRate = (wins.length / trades.length) * 100;
    const avgWin = wins.length ? grossWin / wins.length : 0;
    const avgLoss = losses.length ? grossLoss / losses.length : 0;
    const pf = grossLoss > 0 ? grossWin / grossLoss : Infinity;
    console.log(`نسبة الربح       : ${winRate.toFixed(1)}%`);
    console.log(`عامل الربح       : ${pf === Infinity ? "∞" : pf.toFixed(2)}`);
    console.log(`متوسط الرابحة    : $${avgWin.toFixed(2)} | متوسط الخاسرة: $${avgLoss.toFixed(2)}`);
  }
  console.log(line);
  console.log(`إشارات المولّد   : ${stats.signals} | دخول سوقي ${stats.market_entries} | تعبئة معلّق ${stats.limit_filled}/${stats.limit_placed}`);
  console.log(`أهداف محققة      : TP1 ${stats.tp_fills[0]} | TP2 ${stats.tp_fills[1]} | TP3 ${stats.tp_fills[2]} | TP4 ${stats.tp_fills[3]} | TP5 ${stats.tp_fills[4]}`);
  console.log(`مخارج            : وقف ${trades.filter((t) => t.exit_reasons.some((r) => r.startsWith("SL"))).length} | زمن ${stats.time_exits} | متقادم ${stats.stale_exits} | نهاية أسبوع ${stats.weekend_exits} | عكس ${stats.reversals}`);
  console.log(`مرفوضات البوابات : جلسة ${stats.blocked_session} | تبريد ${stats.blocked_cooldown} | وقف يومي ${stats.blocked_daily_stop} | حدود ${stats.blocked_limits} | وقف واسع/ضيق ${stats.blocked_sl_wide} | صفقة جارية ${stats.blocked_in_trade}`);
  console.log(`خانق المخاطرة    : تقليلات ${stats.throttle_reductions}`);
  console.log(`حركات الوقف      : تعادل ${stats.be_moves} | تحريك ${stats.trail_moves}`);
  console.log(line);
  if (trades.length) {
    console.log("آخر 10 صفقات:");
    for (const t of trades.slice(-10)) {
      const r = (t.realized / (t.size * t.risk_dist)).toFixed(2);
      const dir = t.long ? "شراء" : "بيع";
      const reason = t.exit_reasons.join("+");
      console.log(`  ${fmt(t.entry_time)} | ${dir.padEnd(4)} ${t.grade.padEnd(2)} ${t.setup.padEnd(9)} @ ${t.entry.toFixed(2)} → ${reason.padEnd(9)} ${t.realized >= 0 ? "+" : ""}$${t.realized.toFixed(2)} (${r}R)`);
    }
  }
  console.log("═".repeat(64));
  console.log("تنبيه: نتائج تقديرية بافتراضات متحفظة (وقف أولاً، تكاليف موثقة) ولا");
  console.log("تضمن أداءً مستقبلاً. هذه أداة بحث وليست نصيحة استثمارية.");
  console.log("═".repeat(64));
}

function exportCsv(res, file) {
  const rows = [
    "sig_time,entry_time,long,grade,setup,regime,score,entry_style,entry,size,sl_init,risk_dist,exit_time,exit_reasons,realized,fees,bars_held,R",
  ];
  for (const t of res.trades) {
    const R = t.size * t.risk_dist > 0 ? (t.realized / (t.size * t.risk_dist)).toFixed(3) : "";
    rows.push([
      new Date(t.sig_time).toISOString(), new Date(t.entry_time).toISOString(),
      t.long ? "long" : "short", t.grade, t.setup, t.regime, t.score, t.entry_style,
      t.entry.toFixed(2), t.size, t.sl_init.toFixed(2), t.risk_dist.toFixed(2),
      t.exit_time ? new Date(t.exit_time).toISOString() : "",
      t.exit_reasons.join("+"), t.realized.toFixed(2), t.fees.toFixed(2), t.bars_held, R,
    ].join(","));
  }
  fs.writeFileSync(file, rows.join("\n") + "\n", "utf-8");
  console.log(`\nحُفظ سجل الصفقات: ${file} (${res.trades.length} صفقة)`);
}

// ═══════════════════════════════════ التشغيل ════════════════════════════════
(async () => {
  console.log(`جلب ${DAYS} يوماً من شموع M15 (XAUUSDT — Bybit)...`);
  const bars = await fetchKlines(DAYS);
  console.log(`الشموع المجلوبة: ${bars.length} | من ${fmt(bars[0].t)} إلى ${fmt(bars[bars.length - 1].t)}`);

  console.log("بناء السياق (المؤشرات + الهيكل + الأنظمة — المحرك الرسمي)...");
  const ctx = EMP.buildContext(bars);
  const valid = ctx.filter((r) => r.regime !== "WARMUP").length;
  console.log(`الصفوف الصالحة بعد التسخين: ${valid}/${ctx.length}`);

  console.log("تشغيل الاختبار حدث-بحدث...");
  const res = runBacktest(ctx);
  report(res, ctx);
  if (CSV_OUT) {
    const out = path.resolve(CSV_OUT);
    exportCsv(res, out);
  }
})().catch((e) => {
  console.error("خطأ:", e.message);
  process.exit(1);
});
