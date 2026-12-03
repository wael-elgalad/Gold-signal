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
     node run_backtest.js --days 90 --csv trades.csv --json    # + مخرجات JSON كاملة
     node run_backtest.js --wf 6 --mc 2000                     # التحكم في Walk-Forward وMonte Carlo
     node run_backtest.js --no-wf --no-mc                      # تعطيل تحليلات الاستقرار
     node run_backtest.js --no-cache              # تنزيل كامل بتجاوز الكاش المحلي
     node run_backtest.js --no-trend-confirm      # تعطيل بوابة تأكيد الزخم (التحسين 7) لعزل أثرها
     node run_backtest.js --no-spike-freeze       # تعطيل تجميد ما بعد انفجار التقلب (التحسين 8)
     node run_backtest.js --no-be-atr             # تعطيل التعادل عند ربح 2×ATR (التحسين 9)
   ═══════════════════════════════════════════════════════════════════════════ */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

// الرمز المركزي — غيّره من هنا فقط (يجب أن يطابق ثابت SYMBOL داخل index.html)
const SYMBOL = "XAUUSDT";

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
  BE_ATR_PROFIT: 2.0,               // التحسين 9: تعادل عند ربح غير محقق ≥ 2×ATR حتى دون لمس TP1 — يُلغى بـ 0
  TRAIL_ATR_MULT: C.TRAIL_LIMIT_MAX_ATR,      // 1.5 ATR خلف الأفضل
  // فلتر انفجار التقلب (التحسين 8): شمعة مداها > SPIKE_RANGE_ATR×ATR = تصفية/كنس سيولة — يُلغى بـ SPIKE_FREEZE_BARS: 0
  SPIKE_RANGE_ATR: 3.0,             // عتبة شمعة الانفجار (مداها مقابل ATR14)
  SPIKE_FREEZE_BARS: 4,             // تجميد إشارات جديدة لعدد شموع بعد الانفجار
  SPIKE_BE: true,                   // التحسين 10: عند شمعة انفجار → نقل وقف المراكز المفتوحة فوراً إلى التعادل قبل الشمعة التالية — يُلغى بـ false
  // الخروج الزمني — مطابق أفق المعايرة ADAPT_HORIZON في المحرك
  TIME_STOP_BARS: C.ADAPT_HORIZON,  // خروج سوقي بعد 8 شموع مهما كانت الحالة
  STALE_BARS: 24,                   // بعد 6 ساعات: خروج "متقادم" إن كان الاتجاه عكسياً
  STALE_MIN_R: 0.2,
  // الأوامر المعلقة
  LIMIT_EXPIRE_BARS: 8,             // صلاحية الطلب المعلق
  LIMIT_CANCEL_ATR: 1.2,            // إلغاء عند إغلاق عكسي بعيد عنه
  // ═══ V2.0 — محرك الانعكاس: إعدادات العدّاء ═══
  RV_REARM_BARS: 16,                // إعادة تسليح مستوى الاصطياد بعد صفقة قبوله منه (4 ساعات)
  RV_TIME_STOP_BARS: 0,             // أفق زمني خاص لصفقات الانعكاس — 0 = نفس وقف الزمن الرسمي (8 شموع)
                                    // يُختبر على 16 (4 ساعات) لأن الارتدادات الهيكلية أطول من أفق الاتجاهي
  RV_MAX_PER_DAY: 3,                // سقف يومي مستقل لصفقات الانعكاس — ميزانية منفصلة كي لا يَجْوِع
                                    // نشاط الانعكاس فرص الاتجاه (الميزانيتان منفصلتان لكن كل منهما مقيّدة)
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

// ═════════ تحليلات الباقة الثانية (v1.2.0) — واجهة الأوامر ═════════
// --json [مسار]  : كتابة كل النتائج في ملف JSON واحد (افتراضي backtest_results.json)
// --wf N         : عدد نوافذ Walk-Forward المتتالية (افتراضي 4؛ --no-wf للتعطيل)
// --wf-warmup N  : شموع التسخين قبل كل نافذة تُستبعد صفقاتها (افتراضي 300)
// --mc N         : تكرارات Monte Carlo على تسلسل الصفقات (افتراضي 1000؛ --no-mc للتعطيل)
// --mc-seed N    : بذرة العشوائية (افتراضي 42 — النتائج قابلة للتكرار حرفياً)
function argOpt(name, def) {
  const i = argv.indexOf(name);
  if (i < 0) return null;
  const nxt = argv[i + 1];
  return nxt === undefined || nxt.startsWith("--") ? def : nxt;
}
const JSON_OUT = argOpt("--json", "backtest_results.json");   // null = مخرجات JSON معطّلة
const WF_WINDOWS = argv.includes("--no-wf") ? 0
  : Math.max(0, parseInt(argOpt("--wf", "4"), 10) || 4);
const WF_WARMUP = Math.max(100, parseInt(argOpt("--wf-warmup", "300"), 10) || 300);
const MC_ITERS = argv.includes("--no-mc") ? 0
  : Math.max(0, parseInt(argOpt("--mc", "1000"), 10) || 1000);
const MC_SEED = parseInt(argOpt("--mc-seed", "42"), 10) || 42;

// أعلام الباقة الثالثة (v1.3.0) — لعزل أثر كل تحسين في الاختبار الرجعي:
//   --no-trend-confirm : تعطيل بوابة تأكيد زخم الشراء الاتجاهي داخل المحرك (التحسين 7)
//   --no-spike-freeze  : تعطيل تجميد الإشارات بعد شمعة انفجار التقلب (التحسين 8)
//   --no-be-atr        : تعطيل التعادل عند ربح 2×ATR (التحسين 9)
//   --no-spike-be      : تعطيل نقل وقف المراكز المفتوحة إلى التعادل عند الانفجار (التحسين 10)
const NO_TREND_CONFIRM = argv.includes("--no-trend-confirm");
const NO_SPIKE_FREEZE = argv.includes("--no-spike-freeze");
const NO_BE_ATR = argv.includes("--no-be-atr");
const NO_SPIKE_BE = argv.includes("--no-spike-be");
if (NO_TREND_CONFIRM) EMP.C.TREND_CONFIRM = false;
if (NO_SPIKE_FREEZE) CFG.SPIKE_FREEZE_BARS = 0;
if (NO_BE_ATR) CFG.BE_ATR_PROFIT = 0;
if (NO_SPIKE_BE) CFG.SPIKE_BE = false;

// ═════════ أعلام V2.0 — محرك الانعكاس ═════════
//   --no-trend       : تعطيل مسار الاتجاه كلياً (عزل مسار الانعكاس في الاختبار)
//   --no-reversal    : تعطيل مسار الانعكاس Sweep+MSS
//   --no-reclaim     : تعطيل مسار الاستعادة Reclaim
//   --trend-only     : اختصار = --no-reversal --no-reclaim (خط الأساس)
//   --rv-score N     : عتبة قبول الانعكاس (افتراضي 70)
//   --rv-watch N     : حد المراقبة (افتراضي 60)
//   --rv-buffer X    : هامش وقف الانعكاس ×ATR (افتراضي 0.20 — يُختبر على 0.10/0.20/0.30)
//   --rv-risk P      : مخاطرة الانعكاس الأساسية % (افتراضي 0.5 = النطاق 0.25–0.50% بعد مضاعف الاتجاه)
//   --rv-lookback N  : صلاحية الاصطياد للانعكاس بالشموع (افتراضي 16)
//   --rv-dist X      : أقصى ابتعاد عن المستوى ×ATR (افتراضي 1.2)
//   --rv-rearm N     : إعادة تسليح المستوى بعد صفقة (افتراضي 16)
const NO_TREND = argv.includes("--no-trend");
const NO_REVERSAL = argv.includes("--no-reversal") || argv.includes("--trend-only");
const NO_RECLAIM = argv.includes("--no-reclaim") || argv.includes("--trend-only");
if (argVal("--rv-score")) EMP.C.RV_SCORE_MIN = parseFloat(argVal("--rv-score"));
if (argVal("--rv-watch")) EMP.C.RV_WATCH_MIN = parseFloat(argVal("--rv-watch"));
if (argVal("--rv-buffer")) EMP.C.RV_SL_BUFFER_ATR = parseFloat(argVal("--rv-buffer"));
if (argVal("--rv-risk")) EMP.C.RV_RISK_PCT = parseFloat(argVal("--rv-risk")) / 100;
if (argVal("--rv-lookback")) EMP.C.RV_SWEEP_LOOKBACK = parseInt(argVal("--rv-lookback"), 10);
if (argVal("--rv-dist")) EMP.C.RV_MAX_DIST_ATR = parseFloat(argVal("--rv-dist"));
if (argVal("--rv-rearm")) CFG.RV_REARM_BARS = parseInt(argVal("--rv-rearm"), 10);
if (argVal("--rv-time")) CFG.RV_TIME_STOP_BARS = parseInt(argVal("--rv-time"), 10);
if (argVal("--rv-maxday")) CFG.RV_MAX_PER_DAY = parseInt(argVal("--rv-maxday"), 10);
// ربط أعلام العزل بمفاتيح المحرك نفسها (rvEvaluate يقرأ C.RV_*_ENABLED)
if (NO_REVERSAL) { EMP.C.RV_BUY_ENABLED = false; EMP.C.RV_SELL_ENABLED = false; }
if (NO_RECLAIM) EMP.C.RV_RECLAIM_ENABLED = false;
const RV_ENABLED_ANY = (!NO_REVERSAL || !NO_RECLAIM) && EMP.C.RV_ENABLED !== false;

// رقم الإصدار من ملف VERSION (المصدر الوحيد للحقيقة) — يظهر في مخرجات JSON
function readVersion(dir) {
  try { return fs.readFileSync(path.join(dir, "VERSION"), "utf-8").trim() || "dev"; }
  catch (e) { return "dev"; }
}
const RUNNER_VERSION = readVersion(__dirname);

// ═══════════════════════════════ جلب البيانات ═══════════════════════════
const BAR_MS = 900000;

// ── كاش الشموع على القرص (v1.1.0): أول تشغيل ينزّل التاريخ كاملاً ويخزّنه في .cache/،
//    والتشغيلات التالية تجلب الشموع الجديدة فقط فتصبح شبه فورية. المجلد مستثنى في .gitignore،
//    و--no-cache يفرض تنزيلاً كاملاً. الكاش للسرعة فقط — منطق الجلب عبر Bybit كما هو.
const CACHE_DIR = path.join(__dirname, ".cache");
const CACHE_FILE = path.join(CACHE_DIR, SYMBOL + "_m15.json");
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
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(bars), "utf-8");
    return true;
  } catch (e) { return false; }
}

// جلب صفحات كامل بين نقطتين زمنيتين (منطق الترقيم الأصلي كما هو)
async function fetchKlinesRaw(startMs, endMs) {
  const out = [];
  let cursor = startMs;
  while (cursor < endMs) {
    // ملاحظة: صيغة start فقط — Bybit عندها يرقّم تصاعدياً صحيحاً لأي حجم نافذة؛
    // إضافة end تجعله يعيد الأحدث أولاً فيكسر الترقيم فوق 1000 شمعة
    const url = `https://api.bybit.com/v5/market/kline?category=linear&symbol=${SYMBOL}&interval=15&start=${cursor}&limit=1000`;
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
    const bars = await fetchKlinesRaw(start, end);
    const saved = NO_CACHE ? mergeBars(loadCache() || [], bars) : bars;
    if (saveCache(saved)) {
      console.log(`كاش الشموع: خُزّنت ${saved.length} شمعة في .cache/ — التشغيل القادم يجلب الزيادة فقط (--no-cache للتنزيل الكامل)`);
    }
    return bars;
  }
  const first = cached[0].t, last = cached[cached.length - 1].t;
  if (last < start) {
    // الكاش أقدم من النافذة المطلوبة كلياً — تنزيل كامل ويُدمج مع القديم
    const bars = await fetchKlinesRaw(start, end);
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
  if (typeof EMP.rvResetSetups === "function") EMP.rvResetSetups(); // V2.1: دورة حياة نظيفة لكل تشغيل (Walk-Forward/MC)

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
  const rvDayTrades = {}, rvWeekTrades = {};   // V2.0: ميزانية الانعكاس المستقلة
  const lastLossDirBar = {}, lastExitBar = {};
  let spikeUntil = -1;              // التحسين 8: تُجمَّد الإشارات الجديدة حتى هذا الفهرس بعد شمعة انفجار
  // ═══ V2.0: حالة محرك الانعكاس في العدّاء ═══
  const rvEvents = [];              // سجل أحداث الانعكاس (قبول/مراقبة/رفض بأسباب) لتصدير JSON والتتبع
  const rvLevelLast = new Map();    // مستوى اصطياد مستعمل → فهرس الدخول (صفقة واحدة لكل مستوى)
  const rvSetupPrev = new Map();    // V2.1: آخر حالة لكل Setup (فرصة) لكشف الانتقالات
  const rvWatchSeen = new Set();    // V2.1: فرص Watch التي ظهرت — لقياس التحويل إلى دخول
  const stats = {
    signals: 0, blocked_session: 0, blocked_cooldown: 0, blocked_daily_stop: 0,
    blocked_spike: 0,
    blocked_limits: 0, blocked_sl_wide: 0, blocked_in_trade: 0, reversals: 0,
    weekend_exits: 0, stale_exits: 0, time_exits: 0, be_moves: 0, trail_moves: 0,
    spike_bes: 0,
    rv_signals: 0, rv_taken: 0, reclaim_taken: 0, rv_wins: 0, rv_pnl: 0.0,
    rv_watch: 0, rv_reverse_exits: 0, rv_blocked_rearm: 0, rv_blocked_in_trade: 0,
    rv_suppressed: 0, rv_rejects: {},
    // V2.1: مقاييس دورة الحياة — إعادة الاختبار والتحويل والانتهاء دون دخول
    rv_setups_expired: 0, rv_setups_invalidated: 0, rv_retest_entries: 0,
    rv_watch_to_entry: 0, rv_waiting_bars: 0, rv_retest_signals: 0,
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
    // V2.0: محاسبة صفقات الانعكاس
    if (tr.grade === "RV" || tr.grade === "RC") {
      if (tr.realized > 0) stats.rv_wins++;
      stats.rv_pnl += tr.realized;
    }
  }

  function gatesOk(sig, i, hour, weekday, day, week) {
    // التحسين 8: تجميد الإشارات الجديدة بعد شمعة انفجار التقلب — التصفية/كنس السيولة ينتج إشارات كاذبة
    if (CFG.SPIKE_FREEZE_BARS > 0 && i <= spikeUntil) { stats.blocked_spike++; return false; }
    const inSession = CFG.ENTRY_HOUR_START <= hour && hour <= CFG.ENTRY_HOUR_END && weekday <= 4;
    const weekendBlock = CFG.NO_ENTRIES_WEEKEND &&
      (weekday >= 5 || (weekday === 4 && hour >= CFG.FLAT_FRIDAY_HOUR));
    if (weekendBlock || !inSession) { stats.blocked_session++; return false; }
    if ((dayPnl[day] || 0.0) <= -CFG.DAILY_STOP_PCT * cashRef[0]) { stats.blocked_daily_stop++; return false; }
    // V2.0: ميزانيتان منفصلتان للحد اليومي — الاتجاهي ميزانيته الأصلية، والانعكاس له سقفه المستقل
    const sigIsRv = sig.grade === "RV" || sig.grade === "RC";
    if (sigIsRv) {
      if ((rvDayTrades[day] || 0) >= CFG.RV_MAX_PER_DAY) { stats.blocked_limits++; return false; }
    } else if ((dayTrades[day] || 0) >= CFG.MAX_TRADES_PER_DAY ||
        (weekTrades[week] || 0) >= CFG.MAX_TRADES_PER_WEEK) { stats.blocked_limits++; return false; }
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
    // V2.0: مخاطرة الانعكاس تأتي من المحرك نفسه (0.25–0.50% حسب توافق الاتجاه الأكبر)،
    // وتخضع لنفس الخانق التكيفي والسقف المطلق
    const isRv = sig.grade === "RV" || sig.grade === "RC";
    if (isRv && sig.retest) stats.rv_retest_entries++;   // V2.1: دخول بعد إعادة اختبار ناجحة
    let riskPct = isRv
      ? Math.min(isFinite(sig.risk_pct) ? sig.risk_pct : 0.004, CFG.MAX_RISK)
      : Math.min(sig.grade === "A+" ? CFG.RISK_APLUS : CFG.RISK_B, CFG.MAX_RISK);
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
    if (sig.style === "limit") stats.limit_filled++; else stats.market_entries++;
    // V2.0: الميزانيتان — الاتجاهي يُحتسب في ميزانيته الأصلية، والانعكاس في ميزانيته المستقلة
    if (isRv) {
      stats.rv_taken++;
      if (sig.grade === "RC") stats.reclaim_taken++;
      const key = (sig.long ? "B" : "S") + "@" + (isFinite(sig.level) ? sig.level.toFixed(1) : "?");
      rvLevelLast.set(key, i);   // صفقة واحدة لكل مستوى — إعادة التسليح بعد RV_REARM_BARS
      rvDayTrades[day] = (rvDayTrades[day] || 0) + 1;
      rvWeekTrades[week] = (rvWeekTrades[week] || 0) + 1;
    } else {
      dayTrades[day] = (dayTrades[day] || 0) + 1;
      weekTrades[week] = (weekTrades[week] || 0) + 1;
    }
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
    // V2.0: صفقات الانعكاس قد تحمل أفاً زمنياً أطول (RV_TIME_STOP_BARS) — افتراضياً نفس الانضباط
    const timeStop = (tr.grade === "RV" || tr.grade === "RC") && CFG.RV_TIME_STOP_BARS > 0
      ? CFG.RV_TIME_STOP_BARS : CFG.TIME_STOP_BARS;
    if (timeStop > 0 && tr.bars_held >= timeStop) {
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
    // التحسين 9: التعادل عند ربح غير محقق ≥ BE_ATR_PROFIT×ATR حتى دون لمس TP1 — يحمي الممتدات الكبيرة
    // من انقلاب التصفية (الدليل: صفقة 2026-11-30 وصلت ~7×ATR ثم أُغلقت على وقف كامل بخسارة 1R)
    if (CFG.BE_ATR_PROFIT > 0 && !tr.be_active) {
      const unreal = tr.long ? (c[i] - tr.entry) : (tr.entry - c[i]);
      if (unreal >= CFG.BE_ATR_PROFIT * atr[i]) { tr.be_active = true; stats.be_moves++; }
    }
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

    // التحسين 8: رصد شمعة انفجار التقلب (مداها > SPIKE_RANGE_ATR×ATR) — تجميد الإشارات الجديدة
    // لعدد SPIKE_FREEZE_BARS شموع. الشمعة من نوع تصفية/كنس سيولة وإشارتها غالباً كاذبة، والدليل
    // شمعة 2026-12-01 01:15UTC (هبوط 29.5$ ≈ 5×ATR) ارتد فوراً وعكس الصفقات الرابحة.
    const spikePrev = i > 0 && (h[i - 1] - l[i - 1]) > CFG.SPIKE_RANGE_ATR * atr[i - 1];
    if (CFG.SPIKE_FREEZE_BARS > 0 && spikePrev) {
      spikeUntil = Math.max(spikeUntil, (i - 1) + CFG.SPIKE_FREEZE_BARS);
    }
    // التحسين 10: عند انفجار التقلب تُنقل أوقف المراكز المفتوحة فوراً إلى التعادل — قبل تقييم الشمعة الحالية،
    // فتتحقق الحماية من أول شرطة بعد الانفجار (الدليل: بيع ليلة 2026-12-01 01:15UTC كان رابحاً ~+40$
    // فانقلب إلى -11$ بعد ارتداد الانفجار الفوري). لا تراجع عن وقف أفضل (متحرك/سابق) — نفس شرط التعادل العام.
    if (CFG.SPIKE_BE && spikePrev && state.trade !== null && !state.trade.be_active) {
      const tr = state.trade;
      const dir = tr.long ? 1 : -1;
      const newSl = tr.entry + dir * CFG.BE_OFFSET_ATR * atr[i];
      if ((tr.long && newSl > tr.sl) || (!tr.long && newSl < tr.sl)) {
        tr.sl = newSl;
        tr.be_active = true;
        tr.sl_moves.push({ t, sl: newSl, kind: "BE" });
        stats.be_moves++;
        stats.spike_bes++;
      }
    }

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
            const tradeIsRv = state.trade.grade === "RV" || state.trade.grade === "RC";
            const sigIsTrend = sig.grade === "A+" || sig.grade === "B";
            const opposite = sig.long !== state.trade.long;
            // V2.0 — أولوية مسار الاتجاه المعتمد:
            //  (أ) A+ معاكس يقلب أي صفقة (القاعدة الأصلية)
            //  (ب) أي إشارة اتجاه معتمدة (A+/B) تُغلق صفقة انعكاس مفتوحة وتحل محلها —
            //      الانعكاس يملأ الفراغات ولا يحجب فرص الاتجاه المدققة
            //  (ج) قبول انعكاسي معاكس يقلب صفقة الاتجاه (اكتشاف الانعكاس المبكر)
            if ((sig.grade === "A+" && opposite) || (sigIsTrend && tradeIsRv) ||
                ((sig.grade === "RV" || sig.grade === "RC") && opposite)) {
              const tr = state.trade;
              const rem = tr.remaining();
              const f = tr.size * rem * fee("stop");
              cashRef[0] += tr.closePart(t, o[i], rem, "REVERSE", f);
              tr.exit_time = t;
              tr.exit_reasons.push("REVERSE");
              stats.reversals++;
              if (tr.grade === "RV" || tr.grade === "RC") stats.rv_reverse_exits++;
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

    // ═══ (4) توليد إشارات من إغلاق هذه الشمعة ═══
    // مسار الاتجاه الرسمي كما هو + V2.0: مسارا الانعكاس والاستعادة (مستقلان تماماً)
    if (state.pending === null && i < n - 1) {
      const trendSig = !NO_TREND ? EMP.evaluateSignal(ctx[i], i > 0 ? ctx[i - 1] : ctx[i]) : null;
      let rvSig = null;
      if (RV_ENABLED_ANY) {
        const rvo = EMP.rvEvaluate(ctx, i);
        // V2.1 — تتبّع انتقالات دورة حياة الفرص (counters + أحداث) عبر مقارنة اللقطات
        for (const s of (rvo.setups || [])) {
          const prev = rvSetupPrev.get(s.id);
          if (prev !== undefined && prev !== s.state) {
            if (s.state === "SETUP_EXPIRED") stats.rv_setups_expired++;
            if (s.state === "INVALIDATED") stats.rv_setups_invalidated++;
            rvEvents.push({ t: ctx[i].t, bar: i, kind: "setup", id: s.id, long: s.long,
              prev_state: prev, state: s.state, reason: s.reason, bars_left: s.bars_left });
          }
          if (s.state === "WAITING_FOR_RETEST") stats.rv_waiting_bars++;
          rvSetupPrev.set(s.id, s.state);
        }
        // أحداث التشخيص: الأطراف التي فيها اصطياد/استعادة صالح فقط (وإلا لُوثّ السجل بلا فائدة)
        for (const rec of (rvo.diag || [])) {
          if (!rec.sweepOk || rec.ok) continue;   // المؤهلة تُسجّل أدناه كقبول/مراقبة
          rvEvents.push({ t: ctx[i].t, bar: i, kind: "rejected", setup: rec.setup, long: rec.long,
            score: rec.score, reasons: rec.reasons.slice(), setup_id: rec.setupId || null });
          for (const rs of rec.reasons) stats.rv_rejects[rs] = (stats.rv_rejects[rs] || 0) + 1;
        }
        if (rvo.accepted) {
          rvSig = rvo.accepted;
          if (rvSig.setup_id && rvWatchSeen.has(rvSig.setup_id)) stats.rv_watch_to_entry++; // مراقبة → دخول
          if (rvSig.retest) stats.rv_retest_signals++;
          rvEvents.push({ t: ctx[i].t, bar: i, kind: "accepted", setup: rvSig.setup, long: rvSig.long,
            score: rvSig.score, level: rvSig.level, close: rvSig.close, sl: rvSig.sl_ref,
            tp_r: rvSig.tp_r.slice(), risk_pct: rvSig.risk_pct, parts: rvSig.parts,
            setup_id: rvSig.setup_id, entry_ref: rvSig.entry_ref, entry_ref_kind: rvSig.entry_ref_kind,
            retest: !!rvSig.retest, setup_state: rvSig.setup_state });
        } else if (rvo.watch) {
          stats.rv_watch++;
          if (rvo.watch.setup_id) rvWatchSeen.add(rvo.watch.setup_id);
          rvEvents.push({ t: ctx[i].t, bar: i, kind: "watch", setup: rvo.watch.setup, long: rvo.watch.long,
            score: rvo.watch.score, level: rvo.watch.level, close: rvo.watch.close,
            setup_id: rvo.watch.setup_id, gap: rvo.watch.gap });
        }
        if (rvo.reclaim_dropped) stats.rv_suppressed++;
        // صفقة واحدة لكل مستوى: إعادة التسليح بعد RV_REARM_BARS شمعة
        if (rvSig) {
          const key = (rvSig.long ? "B" : "S") + "@" + (isFinite(rvSig.level) ? rvSig.level.toFixed(1) : "?");
          const last = rvLevelLast.get(key);
          if (last !== undefined && i - last < CFG.RV_REARM_BARS) {
            stats.rv_blocked_rearm++;
            rvEvents.push({ t: ctx[i].t, bar: i, kind: "rejected", setup: rvSig.setup, long: rvSig.long,
              score: rvSig.score, reasons: ["duplicate"], level: rvSig.level });
            stats.rv_rejects["duplicate"] = (stats.rv_rejects["duplicate"] || 0) + 1;
            rvSig = null;
          }
        }
      }
      // دمج مرشحي المسارين — قاعدة الإضافة لا الاستبدال:
      // مسار الاتجاه المعتمد له الأولوية دائماً حين يُصدر إشارة (المواصفة: لا تغيير للاتجاهي
      // قبل مقارنة النتائج) والانعكاس يملأ الفراغات التي لا يغطيها الاتجاهي فقط
      let chosen = null, chosenIsRv = false;
      if (trendSig) { chosen = trendSig; if (rvSig) stats.rv_suppressed++; }
      else if (rvSig) { chosen = rvSig; chosenIsRv = true; }
      if (chosen) {
        if (chosenIsRv) stats.rv_signals++; else stats.signals++;
        chosen._bar = i;
        if (chosen.style === "limit") stats.limit_placed++;
        if (state.trade !== null) {
          // أثناء صفقة مفتوحة نهتم فقط بإشارات العكس: A+ من الاتجاه، أو أي قبول انعكاسي معاكس،
          // أو أي إشارة اتجاه معتمدة (A+/B) وهي صفقة انعكاس مفتوحة — الاتجاه المعتمد يتفوق على الانعكاس
          const tradeIsRv = state.trade.grade === "RV" || state.trade.grade === "RC";
          const canReverse = chosen.grade === "A+" || chosenIsRv ||
            ((chosen.grade === "A+" || chosen.grade === "B") && tradeIsRv);
          if (canReverse && chosen.long !== state.trade.long) state.pending = chosen;
          else {
            if (chosenIsRv) stats.rv_blocked_in_trade++; else stats.blocked_in_trade++;
          }
        } else {
          state.pending = chosen;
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

  return { trades, equityCurve, stats, finalCash: cashRef[0], rvEvents };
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
  console.log(`مرفوضات البوابات : جلسة ${stats.blocked_session} | تبريد ${stats.blocked_cooldown} | وقف يومي ${stats.blocked_daily_stop} | حدود ${stats.blocked_limits} | وقف واسع/ضيق ${stats.blocked_sl_wide} | صفقة جارية ${stats.blocked_in_trade} | انفجار تقلب ${stats.blocked_spike}`);
  console.log(`خانق المخاطرة    : تقليلات ${stats.throttle_reductions}`);
  console.log(`حركات الوقف      : تعادل ${stats.be_moves} (منها انفجار ${stats.spike_bes}) | تحريك ${stats.trail_moves}`);
  if (RV_ENABLED_ANY) {
    console.log(line);
    console.log(`محرك الانعكاس V2  : قبول ${stats.rv_signals} | مراقبة ${stats.rv_watch} | صفقات ${stats.rv_taken} (استعادة ${stats.reclaim_taken}) | رابحة ${stats.rv_wins} | صافي $${stats.rv_pnl.toFixed(2)} | عكس مراكز ${stats.rv_reverse_exits}`);
    const rejStr = Object.entries(stats.rv_rejects).map(([k, v]) => `${k}=${v}`).join(" | ");
    console.log(`مرفوضات الانعكاس  : تكرار مستوى ${stats.rv_blocked_rearm} | صفقة جارية ${stats.rv_blocked_in_trade} | مضغوط لصالح الاتجاهي ${stats.rv_suppressed}${rejStr ? " | " + rejStr : ""}`);
  }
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

// ═══════════════ ملخص موحّد لمجموعة صفقات (v1.2.0) ═══════════════
// يُستخدم للتقرير الرئيسي ولفتراض Walk-Forward على حد سواء حتى تتطابق الأرقام.
// profit_factor بقيمة null تعني ∞ (لا خسائر محققة).
function summarizeTrades(trades, equityCurve) {
  let peak = -Infinity, maxDd = 0;
  for (const p of equityCurve) {
    if (p.eq > peak) peak = p.eq;
    const dd = (peak - p.eq) / peak;
    if (dd > maxDd) maxDd = dd;
  }
  const wins = trades.filter((t) => t.realized > 0);
  const losses = trades.filter((t) => t.realized <= 0);
  const grossWin = wins.reduce((s, t) => s + t.realized, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.realized, 0));
  const rs = trades.map((t) => (t.size * t.risk_dist > 0 ? t.realized / (t.size * t.risk_dist) : 0));
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    win_rate_pct: trades.length ? +((wins.length / trades.length) * 100).toFixed(1) : 0,
    pnl: +trades.reduce((s, t) => s + t.realized, 0).toFixed(2),
    max_dd_pct: +(maxDd * 100).toFixed(2),
    profit_factor: grossLoss > 0 ? +(grossWin / grossLoss).toFixed(2) : (grossWin > 0 ? null : 0),
    avg_win: wins.length ? +(grossWin / wins.length).toFixed(2) : 0,
    avg_loss: losses.length ? +(grossLoss / losses.length).toFixed(2) : 0,
    avg_r: rs.length ? +(rs.reduce((s, v) => s + v, 0) / rs.length).toFixed(3) : 0,
    fees: +trades.reduce((s, t) => s + t.fees, 0).toFixed(2),
  };
}

// ═══════════════ جدول الأداء الشهري (v1.2.0) ═══════════════
// تجميع الصفقات حسب شهر الدخول: العدد، الرابحة/الخاسرة، نسبة الربح، صافي
// الربح، عامل الربح، وأقصى تراجع داخل الشهر من منحنى الحساب.
function monthlyBreakdown(res) {
  const months = new Map();
  for (const t of res.trades) {
    const key = new Date(t.entry_time).toISOString().slice(0, 7);
    if (!months.has(key)) months.set(key, { month: key, trades: 0, wins: 0, losses: 0, pnl: 0, gross_win: 0, gross_loss: 0, max_dd_pct: 0 });
    const m = months.get(key);
    m.trades++;
    if (t.realized > 0) { m.wins++; m.gross_win += t.realized; }
    else { m.losses++; m.gross_loss += Math.abs(t.realized); }
    m.pnl += t.realized;
  }
  const eqByMonth = new Map();
  for (const p of res.equityCurve) {
    const key = new Date(p.t).toISOString().slice(0, 7);
    if (!eqByMonth.has(key)) eqByMonth.set(key, []);
    eqByMonth.get(key).push(p.eq);
  }
  for (const [key, eqs] of eqByMonth) {
    let peak = -Infinity, dd = 0;
    for (const v of eqs) { if (v > peak) peak = v; const d = (peak - v) / peak; if (d > dd) dd = d; }
    const m = months.get(key);
    if (m) m.max_dd_pct = +(dd * 100).toFixed(2);
  }
  const out = [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
  for (const m of out) {
    m.win_rate_pct = m.trades ? +((m.wins / m.trades) * 100).toFixed(1) : 0;
    const pf = m.gross_loss > 0 ? m.gross_win / m.gross_loss : (m.gross_win > 0 ? Infinity : 0);
    m.profit_factor = Number.isFinite(pf) ? +pf.toFixed(2) : null;   // null = ∞
    m.pnl = +m.pnl.toFixed(2); m.gross_win = +m.gross_win.toFixed(2); m.gross_loss = +m.gross_loss.toFixed(2);
  }
  return out;
}

function printMonthly(monthly) {
  if (!monthly || !monthly.length) return;
  const line = "─".repeat(72);
  console.log("\n" + line);
  console.log("الأداء الشهري (حسب شهر الدخول):");
  console.log("  الشهر      صفقات  رابحة  خاسرة  نسبة   صافي $       عامل  تراجع");
  for (const m of monthly) {
    const pf = m.profit_factor === null ? "∞" : String(m.profit_factor);
    console.log(
      "  " + m.month + "  " +
      String(m.trades).padStart(5) + "  " +
      String(m.wins).padStart(6) + "  " +
      String(m.losses).padStart(6) + "  " +
      (m.win_rate_pct.toFixed(0) + "%").padStart(4) + "  " +
      ((m.pnl >= 0 ? "+" : "") + m.pnl.toFixed(2)).padStart(10) + "  " +
      pf.padStart(6) + "  " +
      (m.max_dd_pct.toFixed(1) + "%").padStart(6)
    );
  }
  console.log(line);
}

// ═══════════════ Walk-Forward — استقرار الأداء عبر النوافذ الزمنية (v1.2.0) ═══════════════
// الفترة تُقسَّم إلى نوافذ متتالية غير متداخلة، وكل نافذة تُختبَر بتشغيل مستقل كامل
// (سياق مؤشرات وحالة صفقات جديدان) بعد شموع تسخين مسبوقة تُستبعد صفقاتها من الحساب.
// الهدف: هل الأداء مستقر عبر الزمن أم محصور في فترة واحدة محظوظة؟
function walkForward(bars, windows, warmupBars) {
  const n = bars.length;
  if (windows < 2 || n < 600) return null;
  const slice = Math.floor(n / windows);
  if (slice < 150) return null;
  const results = [];
  for (let k = 0; k < windows; k++) {
    const startIdx = k * slice;
    const endIdx = (k === windows - 1) ? n : startIdx + slice;
    const winStart = Math.max(0, startIdx - warmupBars);
    // نسخ مستقلة للشموع كي لا تتأثر بأي حقول يحسبها buildContext في نداء سابق
    const windowBars = bars.slice(winStart, endIdx).map((b) => ({ ...b }));
    let entry = null, note = null;
    try {
      const ctxW = EMP.buildContext(windowBars);
      const resW = runBacktest(ctxW);
      // صفقات نافذة الاختبار فقط (خارج شموع التسخين): الدخول ضمن [startIdx, endIdx)
      entry = summarizeTrades(
        resW.trades.filter((t) => t.entry_time >= bars[startIdx].t),
        resW.equityCurve
      );
    } catch (e) { note = e.message; }
    results.push({
      window: k + 1,
      from: fmt(bars[startIdx].t), to: fmt(bars[endIdx - 1].t),
      bars: endIdx - winStart, warmup_bars: startIdx - winStart,
      ...(entry || {}), ...(note ? { note } : {}),
    });
  }
  const ok = results.filter((r) => r.pnl !== undefined);
  const pnls = ok.map((r) => r.pnl);
  const mean = pnls.length ? pnls.reduce((s, v) => s + v, 0) / pnls.length : 0;
  const sd = pnls.length > 1
    ? Math.sqrt(pnls.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (pnls.length - 1)) : 0;
  return {
    windows, warmup_bars: warmupBars, results,
    summary: {
      tested_windows: ok.length,
      skipped_windows: results.length - ok.length,
      profitable_windows: pnls.filter((v) => v > 0).length,
      total_pnl: +pnls.reduce((s, v) => s + v, 0).toFixed(2),
      mean_pnl: +mean.toFixed(2),
      std_pnl: +sd.toFixed(2),
      worst_window_pnl: pnls.length ? +Math.min(...pnls).toFixed(2) : null,
      best_window_pnl: pnls.length ? +Math.max(...pnls).toFixed(2) : null,
    },
  };
}

function printWF(wf) {
  const line = "─".repeat(72);
  console.log("\n" + line);
  if (!wf) {
    console.log("Walk-Forward: الفترة قصيرة على تقسيمها إلى نوافذ كافية — تخطٍ.");
    console.log(line);
    return;
  }
  console.log(`Walk-Forward — ${wf.windows} نوافذ متتالية، تسخين ${wf.warmup_bars} شمعة مستبعد صفقاته من كل نافذة:`);
  console.log("  #   من            إلى           صفقات  نسبة   صافي $       عامل  تراجع");
  for (const r of wf.results) {
    if (r.note !== undefined) {
      console.log(`  ${String(r.window).padStart(2)}  ${r.from.slice(0, 10)}  ${r.to.slice(0, 10)}  تخطٍ — ${r.note}`);
      continue;
    }
    const pf = r.profit_factor === null ? "∞" : String(r.profit_factor);
    console.log(
      "  " + String(r.window).padStart(2) + "  " +
      r.from.slice(0, 10) + "  " + r.to.slice(0, 10) + "  " +
      String(r.trades).padStart(5) + "  " +
      (r.win_rate_pct.toFixed(0) + "%").padStart(4) + "  " +
      ((r.pnl >= 0 ? "+" : "") + r.pnl.toFixed(2)).padStart(10) + "  " +
      pf.padStart(6) + "  " +
      (r.max_dd_pct.toFixed(1) + "%").padStart(6)
    );
  }
  const s = wf.summary;
  const sign = (v) => (v >= 0 ? "+" : "") + v.toFixed(2);
  console.log(`الاستقرار: نوافذ رابحة ${s.profitable_windows}/${s.tested_windows} | متوسط الربح $${sign(s.mean_pnl)} | انحراف معياري $${s.std_pnl.toFixed(2)} | أسوأ نافذة $${sign(s.worst_window_pnl)}`);
  console.log(line);
}

// ═══════════════ Monte Carlo — توزيع النتائج المحتملة (v1.2.0) ═══════════════
// إعادة سحب تسلسل الصفقات المحققة (bootstrap بالعائد) بعدد التكرارات — نفس
// الصفقات بترتيب عشوائي مختلف — لقياس نطاق النتائج المحتملة واحتمالات التراجع
// العميق بدل الاعتماد على الترتيب الزمني الوحيد الذي حدث فعلاً. البذرة ثابتة
// افتراضياً لتبقى النتائج قابلة للتكرار حرفياً بين التشغيلات وCI.
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[i];
}
function monteCarlo(trades, iters, seed) {
  if (trades.length < 5 || iters < 1) return null;
  const pnls = trades.map((t) => t.realized);
  const rnd = mulberry32(seed);
  const finals = [], dds = [];
  for (let it = 0; it < iters; it++) {
    let pnlSum = 0, peak = CFG.INITIAL_CAPITAL, dd = 0;
    for (let i = 0; i < pnls.length; i++) {
      pnlSum += pnls[(rnd() * pnls.length) | 0];
      const eq = CFG.INITIAL_CAPITAL + pnlSum;
      if (eq > peak) peak = eq;
      const d = (peak - eq) / peak;
      if (d > dd) dd = d;
    }
    finals.push(pnlSum); dds.push(dd);
  }
  const finalsS = finals.slice().sort((a, b) => a - b);
  const ddsS = dds.slice().sort((a, b) => a - b);
  const P = (arr, p) => +percentile(arr, p).toFixed(2);
  const D = (p) => +(percentile(ddsS, p) * 100).toFixed(2);
  return {
    iterations: iters, seed: seed, method: "bootstrap", trades_sample: pnls.length,
    final_pnl: { p5: P(finalsS, 5), p25: P(finalsS, 25), p50: P(finalsS, 50), p75: P(finalsS, 75), p95: P(finalsS, 95) },
    max_dd_pct: { p5: D(5), p50: D(50), p95: D(95) },
    prob_profit_pct: +(finals.filter((v) => v > 0).length / iters * 100).toFixed(1),
    prob_dd_gt_20_pct: +(dds.filter((v) => v > 0.20).length / iters * 100).toFixed(1),
    prob_dd_gt_30_pct: +(dds.filter((v) => v > 0.30).length / iters * 100).toFixed(1),
  };
}
function printMC(mc) {
  const line = "─".repeat(72);
  console.log("\n" + line);
  if (!mc) {
    console.log("Monte Carlo: صفقات أقل من 5 — العينة لا تكفي لإعادة السحب — تخطٍ.");
    console.log(line);
    return;
  }
  console.log(`Monte Carlo — ${mc.iterations} إعادة سحب لتسلسل ${mc.trades_sample} صفقة (بذرة ${mc.seed}):`);
  const f = mc.final_pnl;
  const money = (v) => (v >= 0 ? "+" : "") + "$" + v.toFixed(2);
  console.log(`  الربح النهائي : P5 ${money(f.p5)} | P25 ${money(f.p25)} | وسيط ${money(f.p50)} | P75 ${money(f.p75)} | P95 ${money(f.p95)}`);
  console.log(`  أقصى تراجع    : وسيط ${mc.max_dd_pct.p50.toFixed(1)}% | P95 ${mc.max_dd_pct.p95.toFixed(1)}%`);
  console.log(`  الاحتمالات    : ربح نهائي ${mc.prob_profit_pct}% | تراجع >20%: ${mc.prob_dd_gt_20_pct}% | تراجع >30%: ${mc.prob_dd_gt_30_pct}%`);
  console.log(line);
}

// ═══════════════ مخرجات JSON الكاملة (v1.2.0) ═══════════════
// ملف واحد يلخص كل شيء: البيانات الوصفية، الملخص، الشهري، Walk-Forward،
// Monte Carlo، وتفصيل كل صفقة — جاهز للأتمتة والتحليل البرمجي والأرشفة.
function exportJson(res, ctx, wf, mc, monthly, file) {
  const data = {
    meta: {
      symbol: SYMBOL, interval: "M15", data_source: "Bybit",
      engine: "EMP UMD — مستخرجة من index.html وقت التشغيل",
      version: RUNNER_VERSION,
      generated_at: new Date().toISOString(),
      period_from: new Date(ctx[0].t).toISOString(),
      period_to: new Date(ctx[ctx.length - 1].t).toISOString(),
      bars: ctx.length,
      initial_capital: CFG.INITIAL_CAPITAL,
      options: {
        days: DAYS, csv: !!CSV_OUT,
        wf_windows: WF_WINDOWS, wf_warmup: WF_WARMUP,
        mc_iterations: MC_ITERS, mc_seed: MC_SEED, no_cache: NO_CACHE,
        // V2.0
        no_trend: NO_TREND, no_reversal: NO_REVERSAL, no_reclaim: NO_RECLAIM,
        rv_score_min: EMP.C.RV_SCORE_MIN, rv_watch_min: EMP.C.RV_WATCH_MIN,
        rv_sl_buffer_atr: EMP.C.RV_SL_BUFFER_ATR, rv_risk_pct: EMP.C.RV_RISK_PCT,
        rv_sweep_lookback: EMP.C.RV_SWEEP_LOOKBACK, rv_max_dist_atr: EMP.C.RV_MAX_DIST_ATR,
        rv_rearm_bars: CFG.RV_REARM_BARS,
      },
    },
    summary: { ...summarizeTrades(res.trades, res.equityCurve) },
    monthly: monthly,
    walk_forward: wf,
    monte_carlo: mc,
    trades: res.trades.map((t) => ({
      sig_time: new Date(t.sig_time).toISOString(),
      entry_time: new Date(t.entry_time).toISOString(),
      long: t.long, grade: t.grade, setup: t.setup, regime: t.regime, score: t.score,
      entry_style: t.entry_style,
      entry: +t.entry.toFixed(2), size: t.size,
      sl_init: +t.sl_init.toFixed(2), risk_dist: +t.risk_dist.toFixed(2),
      exit_time: t.exit_time ? new Date(t.exit_time).toISOString() : null,
      exit_reasons: t.exit_reasons.join("+"),
      realized: +t.realized.toFixed(2), fees: +t.fees.toFixed(2),
      bars_held: t.bars_held,
      r: +(t.realized / (t.size * t.risk_dist)).toFixed(3),
      month: new Date(t.entry_time).toISOString().slice(0, 7),
    })),
  };
  data.summary.final_cash = +res.finalCash.toFixed(2);
  data.summary.return_pct = +(((res.finalCash / CFG.INITIAL_CAPITAL) - 1) * 100).toFixed(2);
  data.summary.signals = res.stats.signals;
  data.summary.spike_bes = res.stats.spike_bes;
  data.summary.tp_fills = res.stats.tp_fills;
  data.summary.exits = {
    sl: res.trades.filter((t) => t.exit_reasons.some((r) => r.startsWith("SL"))).length,
    time: res.stats.time_exits, stale: res.stats.stale_exits,
    weekend: res.stats.weekend_exits, reverse: res.stats.reversals,
  };
  data.summary.blocked = {
    session: res.stats.blocked_session, cooldown: res.stats.blocked_cooldown,
    daily_stop: res.stats.blocked_daily_stop, limits: res.stats.blocked_limits,
    sl_wide: res.stats.blocked_sl_wide, in_trade: res.stats.blocked_in_trade,
    spike: res.stats.blocked_spike,
  };
  // V2.0: كتلة محرك الانعكاس الكاملة + أحداث التشخيص
  data.reversal = {
    enabled: RV_ENABLED_ANY, no_trend: NO_TREND,
    accepted_signals: res.stats.rv_signals, watch: res.stats.rv_watch,
    taken: res.stats.rv_taken, reclaim_taken: res.stats.reclaim_taken,
    wins: res.stats.rv_wins, pnl: +res.stats.rv_pnl.toFixed(2),
    reverse_exits: res.stats.rv_reverse_exits,
    blocked_rearm: res.stats.rv_blocked_rearm, blocked_in_trade: res.stats.rv_blocked_in_trade,
    suppressed_by_trend: res.stats.rv_suppressed,
    // V2.1: مقاييس دورة الحياة — الاكتشاف المبكر وإعادة الاختبار والانتهاء دون دخول
    setups_expired: res.stats.rv_setups_expired, setups_invalidated: res.stats.rv_setups_invalidated,
    waiting_bars: res.stats.rv_waiting_bars, retest_signals: res.stats.rv_retest_signals,
    retest_entries: res.stats.rv_retest_entries, watch_to_entry: res.stats.rv_watch_to_entry,
    rejects: res.stats.rv_rejects,
    events: res.rvEvents,
  };
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf-8");
  console.log(`\nحُفظت النتائج الكاملة (JSON): ${file} — ${data.trades.length} صفقة | ${data.monthly.length} شهر`);
}

// ═══════════════════════════════════ التشغيل ════════════════════════════════
(async () => {
  console.log(`جلب ${DAYS} يوماً من شموع M15 (${SYMBOL} — Bybit)...`);
  const bars = await fetchKlines(DAYS);
  console.log(`الشموع المجلوبة: ${bars.length} | من ${fmt(bars[0].t)} إلى ${fmt(bars[bars.length - 1].t)}`);

  console.log("بناء السياق (المؤشرات + الهيكل + الأنظمة — المحرك الرسمي)...");
  const ctx = EMP.buildContext(bars);
  const valid = ctx.filter((r) => r.regime !== "WARMUP").length;
  console.log(`الصفوف الصالحة بعد التسخين: ${valid}/${ctx.length}`);

  console.log("تشغيل الاختبار حدث-بحدث...");
  const res = runBacktest(ctx);
  report(res, ctx);

  // ═══ تحليلات الباقة الثانية: شهري + Walk-Forward + Monte Carlo ═══
  const monthly = monthlyBreakdown(res);
  printMonthly(monthly);
  let wf = null;
  if (WF_WINDOWS >= 2) { wf = walkForward(bars, WF_WINDOWS, WF_WARMUP); printWF(wf); }
  let mc = null;
  if (MC_ITERS > 0) { mc = monteCarlo(res.trades, MC_ITERS, MC_SEED); printMC(mc); }

  if (CSV_OUT) {
    const out = path.resolve(CSV_OUT);
    exportCsv(res, out);
  }
  if (JSON_OUT) {
    const out = path.resolve(JSON_OUT);
    exportJson(res, ctx, wf, mc, monthly, out);
  }
})().catch((e) => {
  console.error("خطأ:", e.message);
  process.exit(1);
});
