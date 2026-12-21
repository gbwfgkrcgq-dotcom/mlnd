/* model.js — даты, разбор ввода и расчёт по формулам листа 3MLND.
   Никакой работы с DOM: только данные на входе и результат на выходе. */
(function (G) {
  'use strict';

  const DAY = 86400000;
  const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  const MON3 = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const POS_DAYS = [1, 6, 11, 16, 21, 26];
  const POS_LABELS = ['1–5', '6–10', '11–15', '16–20', '21–25', '26–конец'];
  const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

  const dnum = (y, m, d) => Date.UTC(y, m, d) / DAY;
  const parseISO = s => { const [y, m, d] = String(s).split('-').map(Number); return dnum(y, m - 1, d || 1); };
  const iso = n => new Date(n * DAY).toISOString().slice(0, 10);
  const monthNum = s => { const [y, m] = String(s).split('-').map(Number); return y * 12 + m - 1; };
  const monthKey = n => Math.floor(n / 12) + '-' + String(n % 12 + 1).padStart(2, '0');
  function todayNum() { const n = new Date(); return dnum(n.getFullYear(), n.getMonth(), n.getDate()); }
  function monthsDiff(a, b) {
    const A = new Date(a * DAY), B = new Date(b * DAY);
    return (B.getUTCFullYear() - A.getUTCFullYear()) * 12 + (B.getUTCMonth() - A.getUTCMonth()) - (B.getUTCDate() < A.getUTCDate() ? 1 : 0);
  }

  const isNum = v => typeof v === 'number' && isFinite(v);
  const N = v => (isNum(v) ? v : 0);
  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const round100 = x => Math.sign(x) * Math.round(Math.abs(x) / 100) * 100;

  function fmt(n) {
    if (!isNum(n)) return '';
    const r = Math.round(n);
    if (r === 0) return '';
    return (r < 0 ? '-' : '') + Math.abs(r).toLocaleString('ru-RU').replace(/[   ]/g, ' ');
  }
  function fmtMoney(n) {
    const r = Math.round(n || 0);
    return (r < 0 ? '-' : '') + Math.abs(r).toLocaleString('ru-RU').replace(/[   ]/g, ' ') + ' ₽';
  }
  function fmtShort(v) {
    const a = Math.abs(v), s = v < 0 ? '-' : '';
    if (a >= 1e6) return s + (a / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace('.', ',') + 'м';
    if (a >= 1000) return s + Math.round(a / 1000) + 'к';
    return s + Math.round(a);
  }

  /* Ввод в ячейку: число, выражение (-2500*3) или текст.
     «~20000», «?20000», «20к» остаются текстом — это «может быть». */
  function parseInput(s) {
    s = String(s == null ? '' : s).trim();
    if (s === '') return null;
    if (/^[~?≈]/.test(s)) return s;
    const t = s.replace(/^=/, '').replace(/[\s  ₽]/g, '').replace(/[−–—]/g, '-').replace(/,/g, '.');
    if (/^[-+]?\d+(\.\d+)?$/.test(t)) return +t;
    if (/^[-+*/().\d]+$/.test(t) && /\d/.test(t) && /[-+*/]/.test(t.slice(1))) {
      try {
        const v = Function('"use strict";return(' + t + ')')();
        if (isFinite(v)) return Math.round(v * 100) / 100;
      } catch (e) { /* не выражение — оставим текстом */ }
    }
    return s;
  }

  /* Сумма «может быть» из текста: 20к → 20 000, ~15000 → 15 000, 650r → 650 000 (как в _calc). */
  function maybeAmount(v) {
    if (typeof v !== 'string') return 0;
    const s = v.toLowerCase().replace(/[\s ]/g, '');
    const m = s.match(/\d+(?:[.,]\d+)?/);
    if (!m) return 0;
    let n = parseFloat(m[0].replace(',', '.'));
    if (/\d[кkr]/.test(s)) n *= 1000;
    if (/^[~?≈]?[-−]/.test(s)) n = -n;
    return n;
  }

  /* Шаг таблицы: 5 — шесть периодов в месяце (как в листе), 1 — каждый календарный день. */
  const grainOf = st => (st && +st.grain === 1 ? 1 : 5);
  function buildPeriods(st, grain) {
    grain = grain || grainOf(st);
    const [sy, sm] = st.start.split('-').map(Number);
    const months = [], periods = [];
    for (let i = 0; i < st.months; i++) {
      const y = sy + Math.floor((sm - 1 + i) / 12), m = (sm - 1 + i) % 12;
      const dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      const mo = { i, y, m, dim, num: y * 12 + m, key: y + '-' + String(m + 1).padStart(2, '0'), label: MONTHS[m] + ' ' + y, periods: [] };
      const starts = grain === 1 ? Array.from({ length: dim }, (_, k) => k + 1) : POS_DAYS;
      starts.forEach((day, pos) => {
        const end = grain === 1 ? day : day === 26 ? dim : day + 4;
        const d = dnum(y, m, day);
        const p = {
          idx: periods.length, pos: grain === 1 ? null : pos, dom: day, mo,
          d, end: dnum(y, m, end), key: iso(d), len: end - day + 1,
          wd: new Date(d * DAY).getUTCDay(),
          label: grain === 1 ? String(day) : day + '–' + end,
          full: (grain === 1 ? day : day + '–' + end) + ' ' + MON3[m] + ' ' + y
        };
        mo.periods.push(p); periods.push(p);
      });
      months.push(mo);
    }
    return { months, periods, grain };
  }

  // Регулярный платёж хранит число месяца (day); старые правила — номер пятидневки (pos).
  const ruleDay = rule => (isNum(rule.day) ? rule.day : POS_DAYS[rule.pos] || 1);
  function ruleHits(rule, p) {
    const from = monthNum(rule.from), to = rule.to ? monthNum(rule.to) : Infinity;
    const every = Math.max(1, Math.round(rule.every) || 1);
    if (!(p.mo.num >= from && p.mo.num <= to && (p.mo.num - from) % every === 0)) return false;
    const hd = Math.min(ruleDay(rule), p.mo.dim);
    return hd >= p.dom && hd < p.dom + p.len;
  }
  const ruleFor = (r, p) => (r.rules || []).find(x => ruleHits(x, p)) || null;

  function cum(a) { let s = 0; return a.map(v => (s += v)); }

  /* Главный расчёт. Повторяет формулы листа 3MLND и _calc.
     Значение ячейки: ручное > регулярное правило > авто-формула. */
  function compute(S, TODAY) {
    const st = S.settings;
    const { months, periods } = buildPeriods(st);
    const P = periods.length;
    const V = {}, K = {}, D = {};
    const inc = S.rows.filter(r => r.section === 'income');
    const ded = S.rows.filter(r => r.section === 'deduct');
    const exp = S.rows.filter(r => r.section === 'expense');

    for (const r of S.rows) {
      V[r.id] = new Array(P).fill(null);
      K[r.id] = new Array(P).fill('');
      periods.forEach((p, i) => {
        if (has(r.cells, p.key)) { V[r.id][i] = r.cells[p.key]; K[r.id][i] = r.cells[p.key] === null ? 'skip' : 'x'; return; }
        const rule = ruleFor(r, p);
        if (rule) { V[r.id][i] = rule.amount; K[r.id][i] = 'rule'; }
      });
    }

    const lifeFrom = parseISO(st.lifeFrom), dedFrom = parseISO(st.deductFrom);
    const lifeOff = !!st.lifeOff;
    for (const r of exp) {
      if (r.auto !== 'food' && r.auto !== 'fuel') continue;
      // выключены: план не считаем, но уже отмеченное ✓ оставляем — это реально потраченные деньги
      if (lifeOff) {
        periods.forEach((p, i) => { if (!(r.done && r.done[p.key])) { V[r.id][i] = null; K[r.id][i] = ''; } });
        continue;
      }
      const perDay = r.auto === 'food' ? st.foodPerDay : st.fuelPerWeek / 7;
      periods.forEach((p, i) => {
        if (K[r.id][i] || p.d < lifeFrom) return;
        // по дням округляем до 10 ₽, иначе бензин 343 ₽/день превратился бы в 300
        const x = perDay * p.len;
        V[r.id][i] = -(p.len === 1 ? Math.round(x / 10) * 10 : round100(x)); K[r.id][i] = 'auto';
      });
    }

    /* Привязки «жду доход → потом трачу» (r.links[ключ расхода] = {row, key} дохода).
       Доход «может быть» → расход тоже «может быть»: на время расчёта он становится текстом «~сумма»
       и не входит в план, а в конце значение возвращается — для показа и переноса. */
    const keyIdx = {}; periods.forEach((p, i) => { keyIdx[p.key] = i; });
    const byId = {}; S.rows.forEach(r => { byId[r.id] = r; });
    const L = {}, LS = {}, waitRaw = [];
    for (const r of exp) {
      if (!r.links) continue;
      for (const k of Object.keys(r.links)) {
        const l = r.links[k], i = keyIdx[k];
        if (i == null) continue;
        const v = V[r.id][i]; if (!isNum(v) || v === 0) continue;
        const sr = byId[l.row], j = keyIdx[l.key];
        const sv = sr && j != null ? V[sr.id][j] : null;
        let st = 'plan';
        if (!sr || sv == null || sv === 0 || (typeof sv === 'string' && !maybeAmount(sv)) || (typeof sv !== 'string' && !isNum(sv))) st = 'orphan';
        else if (typeof sv === 'string') st = 'wait';
        else if (sr.done && sr.done[l.key]) st = 'ready';
        if (st === 'wait' && !(r.done && r.done[k])) { waitRaw.push([r.id, i, v]); V[r.id][i] = '~' + v; }
        (L[r.id] = L[r.id] || {})[i] = { row: l.row, key: l.key, j, st };
        if (st !== 'orphan') {
          const g = ((LS[l.row] = LS[l.row] || {})[j] = LS[l.row][j] || { amount: typeof sv === 'string' ? maybeAmount(sv) : sv, used: 0, deps: [] });
          g.used += -v; g.deps.push({ row: r.id, i, v });
        }
      }
    }

    const income = periods.map((p, i) => inc.reduce((s, r) => s + N(V[r.id][i]), 0));
    const r50 = periods.map((p, i) => income[i] + exp.reduce((s, r) => s + Math.max(0, N(V[r.id][i])), 0));
    const r51 = periods.map((p, i) => exp.reduce((s, r) => s + Math.min(0, N(V[r.id][i])), 0));
    const r53 = cum(r50.map((v, i) => v + r51[i]));

    for (const r of ded) {
      if (r.auto !== 'pillow' && r.auto !== 'invest') continue;
      const rate = r.auto === 'pillow' ? st.pillowRate : st.investRate;
      periods.forEach((p, i) => {
        if (K[r.id][i] || p.d < dedFrom) return;
        let mn = Infinity;
        for (let j = 0; j < P; j++) { const q = periods[j]; if (q.d >= p.d && q.d <= p.d + 30 && r53[j] < mn) mn = r53[j]; }
        if (mn >= 0) { V[r.id][i] = -round100(income[i] * rate); K[r.id][i] = 'auto'; }
      });
    }

    const dedSum = periods.map((p, i) => ded.reduce((s, r) => s + N(V[r.id][i]), 0));
    const r48 = periods.map((p, i) => r50[i] + dedSum[i] + r51[i]);
    const r49 = cum(r48);

    const r52 = []; let prev = 0;
    periods.forEach((p, i) => { if (p.d <= TODAY) { prev = r49[i] >= 0 ? prev + 1 : 0; r52.push(prev); } else r52.push(null); });

    const curIdx = periods.reduce((a, p, i) => (p.d <= TODAY ? i : a), -1);

    // факт, просрочки, «может быть»
    let fact = 0, overdue = [];
    const maybe = new Array(P).fill(0), doneP = new Array(P).fill(0);
    const tot = {}, negCount = {};
    for (const r of S.rows) {
      D[r.id] = periods.map((p, i) => {
        const v = V[r.id][i];
        const done = !!(r.done && r.done[p.key]) && isNum(v) && v !== 0;
        if (done) { fact += v; doneP[i] += v; }
        // еда и бензин — оценка, а не платёж: «не отмечено» по ним не считаем
        else if (isNum(v) && v !== 0 && p.end < TODAY && r.auto !== 'food' && r.auto !== 'fuel' && !r.envLife) overdue.push({ id: r.id, i });
        if (typeof v === 'string' && i >= Math.max(0, curIdx)) maybe[i] += maybeAmount(v);
        return done;
      });
      tot[r.id] = V[r.id].reduce((s, v) => s + N(v), 0);
      negCount[r.id] = V[r.id].filter(v => isNum(v) && v < 0).length;
    }
    const r49o = (() => { let s = 0; return r49.map((v, i) => v + (s += maybe[i])); })();

    const secSum = {
      income,
      deduct: dedSum,
      expense: periods.map((p, i) => exp.reduce((s, r) => s + N(V[r.id][i]), 0))
    };

    // показатели листа _calc
    const planNow = r48.reduce((s, v, i) => (periods[i].d <= TODAY ? s + v : s), 0);
    let planEnd = null; periods.forEach((p, i) => { if (r51[i] < 0) planEnd = p.d; });
    const avgExp = planEnd == null ? 0 : -r51.reduce((s, v) => s + v, 0) / Math.max(1, monthsDiff(periods[0].d, planEnd) + 1);
    const firstNeg = arr => { for (let i = 0; i < P; i++) if (periods[i].d > TODAY && arr[i] < 0) return i; return null; };
    const capital = -periods.reduce((s, p, i) => (p.d <= TODAY ? s + dedSum[i] : s), 0);
    const streak = curIdx >= 0 ? r52[curIdx] : 0;
    const record = Math.max(0, ...r52.filter(isNum));
    const xi = periods.findIndex(p => p.d >= Math.max(dedFrom, TODAY + 1));
    let dedStatus = '—';
    if (xi >= 0) {
      const x = periods[xi].d; let mn = Infinity;
      periods.forEach((p, j) => { if (p.d >= x && p.d <= x + 30 && r53[j] < mn) mn = r53[j]; });
      dedStatus = mn >= 0 ? 'идут ✅' : '⏸ пауза, впереди дыра';
    }
    const futureExp = -periods.reduce((s, p, i) => (p.d > TODAY ? s + r51[i] : s), 0);
    const maybeTotal = maybe.reduce((a, b) => a + b, 0);
    const lastRecon = (S.recon || []).length ? S.recon[S.recon.length - 1] : null;

    /* «Живые» показатели для шапки: таблица — план, шапка — реальность.
       Прогноз = что на руках + всё, что ещё не отмечено ✓ (по порядку периодов).
       Без «на руках» берём «по факту» — тогда прогноз совпадает со строкой ОСТАТОК. */
    const ci = Math.max(0, curIdx);
    const onHand = lastRecon ? lastRecon.amount + (fact - lastRecon.fact) : null;
    const leak = lastRecon ? lastRecon.fact - (lastRecon.adj || 0) - lastRecon.amount : null;
    const cash = onHand == null ? fact : onHand;
    const proj = (() => { let s = cash; return r48.map((v, i) => (s += v - doneP[i])); })();
    let needIdx = null;
    for (let i = ci; i < P; i++) if (proj[i] < 0) { needIdx = i; break; }
    const need = needIdx == null ? 0 : -proj[needIdx];
    const worst = proj.slice(ci).reduce((a, v) => Math.min(a, v), Infinity);
    const worstIdx = proj.indexOf(worst, ci);
    // сколько можно тратить в день на жизнь до следующего дохода, не уходя в минус
    const lifeRows = exp.filter(r => r.auto === 'food' || r.auto === 'fuel');
    const life = periods.map((p, i) => lifeRows.reduce((s, r) => s + N(V[r.id][i]), 0));
    let nextInc = null;
    for (let i = ci + 1; i < P; i++) if (income[i] > 0) { nextInc = i; break; }
    const endIdx = nextInc == null ? P - 1 : nextInc - 1;
    let lifeAcc = 0, spendable = Infinity;
    for (let j = ci; j <= endIdx; j++) { lifeAcc += life[j]; spendable = Math.min(spendable, proj[j] - lifeAcc); }
    const untilD = nextInc == null ? periods[P - 1].end + 1 : periods[nextInc].d;
    const daysLeft = Math.max(1, untilD - Math.max(TODAY, periods[ci].d));
    const perDay = Math.max(0, spendable) / daysLeft;
    // «свобода»: на сколько дней хватит того, что есть, при среднем расходе
    const dayExp = avgExp / 30.4;
    const freeDays = cash > 0 && dayExp > 0 ? Math.floor(cash / dayExp) : 0;
    const MILE = [7, 14, 30, 60, 90, 180, 365, 730];
    const nextMile = MILE.find(m => m > freeDays) || freeDays + 365;
    const prevMile = [0, ...MILE].filter(m => m <= freeDays).pop() || 0;
    const live = {
      onHand, leak, reconTs: lastRecon ? lastRecon.ts : null, cash, proj,
      need, needIdx, worst, worstIdx, perDay, nextInc, untilD,
      freeDays, nextMile, mileProg: (freeDays - prevMile) / Math.max(1, nextMile - prevMile),
      toNextMile: Math.max(0, nextMile * dayExp - cash)
    };

    waitRaw.forEach(([id, i, v]) => { V[id][i] = v; });
    return {
      months, periods, V, K, D, L, LS, tot, negCount, secSum,
      r48, r49, r49o, r50, r51, r52, r53, maybe, curIdx, overdue,
      kpi: {
        planNow, fact, avgExp, capital, streak, record, dedStatus, futureExp, maybeTotal,
        hole: firstNeg(r49), holeOpt: firstNeg(r49o),
        recon: lastRecon ? { ...lastRecon, diff: lastRecon.amount - fact } : null,
        live
      }
    };
  }

  G.MLND = {
    DAY, MONTHS, MON3, POS_DAYS, POS_LABELS, WD, grainOf, ruleDay,
    dnum, parseISO, iso, monthNum, monthKey, todayNum,
    isNum, N, has, fmt, fmtMoney, fmtShort, parseInput, maybeAmount,
    buildPeriods, ruleHits, ruleFor, compute
  };
})(window);
