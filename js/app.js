/* app.js — интерфейс: таблица, правка, перенос, факт/план, регулярные платежи,
   комментарии, сверка, график, поиск, журнал. Данные хранятся в localStorage. */
(function () {
  'use strict';
  const M = window.MLND;
  const { isNum, N, has, fmt, fmtMoney, fmtShort, parseInput, maybeAmount, MONTHS, MON3, POS_LABELS, POS_DAYS, WD } = M;

  const LS = 'mlnd.v2', LS_OLD = 'budget3mlnd.v1', LSUI = 'mlnd.ui.v2';
  const TODAY = M.todayNum();
  const $ = id => document.getElementById(id);
  const clone = x => JSON.parse(JSON.stringify(x));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const safeJSON = t => { try { return t ? JSON.parse(t) : null; } catch (e) { return null; } };
  const uid = () => Math.random().toString(36).slice(2, 9);

  /* ================= данные ================= */
  function normalize(s) {
    s.settings = Object.assign({}, window.MLND_SEED.settings, s.settings || {});
    s.settings.grain = M.grainOf(s.settings);
    // еда и бензин по умолчанию считаются; выключить можно в «Ещё»
    if (s.settings.lifeOff === undefined) s.settings.lifeOff = false;
    s.rows.forEach(r => {
      r.cells = r.cells || {}; r.done = r.done || {}; r.notes = r.notes || {}; r.rules = r.rules || [];
      r.rules.forEach(x => { if (!isNum(x.day)) x.day = M.ruleDay(x); delete x.pos; });
    });
    s.recon = s.recon || []; s.log = s.log || []; s.version = 2;
    return s;
  }
  // Один раз: всё, что было до отсечки, считаем фактом.
  function initFact(s) {
    if (s.factInit) return s;
    const c = M.compute(s, TODAY);
    const cut = s.factCutoff ? M.parseISO(s.factCutoff) : (c.curIdx >= 0 ? c.periods[c.curIdx].d : -Infinity);
    let n = 0;
    s.rows.forEach(r => c.periods.forEach((p, i) => {
      const v = c.V[r.id][i];
      if (p.d < cut && isNum(v) && v !== 0) { r.done[p.key] = true; n++; }
    }));
    s.factInit = true;
    s.log.push({ ts: Date.now(), text: `Старт: ${n} значений до ${M.iso(cut === -Infinity ? TODAY : cut)} отмечены как факт` });
    return s;
  }
  function load() {
    let s = safeJSON(localStorage.getItem(LS));
    if (!(s && s.rows)) {
      const old = safeJSON(localStorage.getItem(LS_OLD));
      s = old && old.rows ? old : clone(window.MLND_SEED);
    }
    return initFact(normalize(s));
  }

  let S = load();
  let UI = Object.assign({ collapsed: {}, init: false, svc: false, chart: true, hideEmpty: false, view: 'flow', flowMonths: 3 }, safeJSON(localStorage.getItem(LSUI)) || {});
  let undo = [], redo = [];
  let C = null, VC = [], DR = [], PCI = {}, FIX = 0, W = null, compact = false;
  let sel = null, editing = null, drag = null, clip = null, query = '';

  function save() {
    try { localStorage.setItem(LS, JSON.stringify(S)); } catch (e) { toast('Не удалось сохранить: ' + e.message); }
  }
  const saveUI = () => { try { localStorage.setItem(LSUI, JSON.stringify(UI)); } catch (e) { /* ignore */ } };
  function toast(msg, ms) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), ms || 2600);
  }

  /* Любое изменение данных: снимок для отмены, запись в журнал, сохранение. */
  function mutate(desc, fn) {
    undo.push(JSON.stringify(S)); if (undo.length > 300) undo.shift(); redo = [];
    fn();
    if (desc) { S.log.push({ ts: Date.now(), text: desc }); if (S.log.length > 2000) S.log.splice(0, S.log.length - 2000); }
    save(); render();
  }
  function doUndo() { if (!undo.length) return; redo.push(JSON.stringify(S)); S = JSON.parse(undo.pop()); save(); render(); toast('Отменено'); }
  function doRedo() { if (!redo.length) return; undo.push(JSON.stringify(S)); S = JSON.parse(redo.pop()); save(); render(); }

  /* ================= ячейки ================= */
  const per = i => C.periods[i];
  const cellName = (r, p) => `${r.name || 'без названия'} · ${p.full}`;
  const show = v => (v == null || v === '' ? '—' : typeof v === 'string' ? v : (fmt(v) || '0'));
  const ruleAt = (r, p) => M.ruleFor(r, p);
  const dispVal = (ri, i) => C.V[DR[ri].id][i];
  const kindOf = (ri, i) => C.K[DR[ri].id][i];

  // Очистить (Delete): ячейка становится пустой. Если тут стоял бы регулярный платёж
  // или авто-расчёт (еда, бензин, подушка), ставим «пропуск», чтобы он не вернулся сам.
  const producesHere = (r, p) => !!ruleAt(r, p) || !!r.auto;
  function clearValue(r, p) {
    if (producesHere(r, p)) r.cells[p.key] = null; else delete r.cells[p.key];
    delete r.done[p.key];
    if (r.links) delete r.links[p.key];
  }
  // Убрать значение-источник при переносе: регулярный платёж в этом месте пропускается.
  function vacate(r, p) {
    if (ruleAt(r, p)) r.cells[p.key] = null; else delete r.cells[p.key];
    delete r.done[p.key]; delete r.notes[p.key];
    if (r.links) delete r.links[p.key];
  }
  function setValue(r, p, v) { if (v === null) clearValue(r, p); else r.cells[p.key] = v; }

  /* ================= отрисовка ================= */
  const sheet = $('sheet'), wrap = $('wrap');
  const WIDTH = { full: { name: 160, type: 60, goal: 56, total: 82, p: 70, sum: 80 }, compact: { name: 108, total: 90, p: 88, sum: 84 } };
  const mq = window.matchMedia('(max-width: 700px)');

  function rowVisible(r) {
    if (C.lifeOff && (r.auto === 'food' || r.auto === 'fuel')) return false;
    if (query && !(r.name || '').toLowerCase().includes(query)) return false;
    if (UI.hideEmpty && !r.auto && !C.V[r.id].some(v => v != null && v !== 0 && v !== '')) return false;
    return true;
  }

  function render() {
    document.documentElement.style.setProperty('--vw', document.documentElement.clientWidth + 'px');
    C = M.compute(S, TODAY);
    C.grain = M.grainOf(S.settings); C.lifeOff = !!S.settings.lifeOff;
    compact = mq.matches;
    W = compact ? WIDTH.compact : WIDTH.full;
    const { months, periods } = C;
    if (!UI.init) {
      const cur = C.curIdx >= 0 ? per(C.curIdx).mo.i : 0;
      months.forEach(mo => { if (mo.i < cur) UI.collapsed[mo.key] = true; });
      UI.init = true; saveUI();
    }
    VC = [{ k: 'name' }, { k: 'total' }]; // колонки «Тип» и «Цель» убраны
    FIX = VC.length; PCI = {};
    let left = 0; VC.forEach(c => { c.left = left; left += W[c.k]; });
    sheet.style.setProperty('--fixW', left + 'px');
    for (const mo of months) {
      const coll = !!UI.collapsed[mo.key];
      if (!coll) for (const p of mo.periods) { PCI[p.idx] = VC.length; VC.push({ k: 'p', p, mo }); }
      VC.push({ k: 'sum', mo, coll });
    }
    const secs = ['income', 'deduct', 'expense'];
    DR = [];
    const merged = lifeMerged();
    secs.forEach(s => S.rows.filter(r => r.section === s && rowVisible(r) && !(merged && isLifeAuto(r))).forEach(r => DR.push(r)));
    const curD = C.curIdx >= 0 ? per(C.curIdx).d : -1;
    sheet.style.gridTemplateColumns = VC.map(c => W[c.k] + 'px').join(' ');

    const out = [];
    const fx = (ci, last) => `fx${last || ci === FIX - 1 ? ' last' : ''}" style="left:${VC[ci].left}px`;
    // шапка 1: месяцы
    out.push(`<div class="c h h1 fx last" style="left:0;grid-column:span ${FIX}"></div>`);
    for (const mo of months) {
      const coll = !!UI.collapsed[mo.key];
      out.push(`<div class="c h h1" data-mon="${mo.key}" style="grid-column:span ${coll ? 1 : mo.periods.length + 1}" title="${coll ? 'Развернуть' : 'Свернуть'}"><span class="ml">${coll ? '▸ ' + MONTHS[mo.m].slice(0, 3) + ' ' + String(mo.y).slice(2) : '▾ ' + mo.label}</span></div>`);
    }
    // шапка 2: периоды
    const headNames = { name: 'Статья', type: 'Тип', goal: 'Цель', total: 'Итого' };
    VC.forEach((c, ci) => {
      if (ci < FIX) out.push(`<div data-hc="${ci}" class="c h h2 ${fx(ci)}">${headNames[c.k]}</div>`);
      else if (c.k === 'p') out.push(`<div data-hc="${ci}" class="c h h2${c.p.d === curD ? ' cur' : ''}${weCls(c.p)}">${C.grain === 1 ? `${c.p.dom}<small>${WD[c.p.wd]}</small>` : c.p.label}</div>`);
      else out.push(`<div data-hc="${ci}" class="c h h2 sumh">${c.coll ? 'Σ ' + MONTHS[c.mo.m].slice(0, 3) : 'Σ'}</div>`);
    });

    const secTitle = { income: 'ДОХОДЫ', deduct: 'ОТЧИСЛЕНИЯ', expense: 'РАСХОДЫ' };
    const addTitle = { income: 'добавить доход', deduct: 'добавить отчисление', expense: 'добавить расход' };
    let ri = 0;
    for (const sec of secs) {
      const arr = C.secSum[sec];
      VC.forEach((c, ci) => {
        if (c.k === 'name') out.push(`<div class="c sec nm ${fx(ci)}">${secTitle[sec]}<button class="add" data-add="${sec}" title="${addTitle[sec]}">+</button></div>`);
        else if (c.k === 'total') out.push(`<div class="c sec tot n ${fx(ci)}">${fmt(arr.reduce((a, b) => a + b, 0))}</div>`);
        else if (ci < FIX) out.push(`<div class="c sec ${fx(ci)}"></div>`);
        else out.push(aggCell(c, arr, 'sum', 'sec', curD));
      });
      if (sec === 'expense' && merged) lifeRow(out, curD);
      for (const r of DR.filter(x => x.section === sec)) { dataRow(out, r, ri, curD); ri++; }
      if (!query) {
        out.push(`<div class="c addrow fx last" style="left:0;grid-column:span ${FIX}" data-addrow="${sec}">＋ ${addTitle[sec]}</div>`);
        out.push(`<div class="c addrow-fill" style="grid-column:span ${VC.length - FIX}"></div>`);
      }
    }
    out.push(`<div class="c gap" style="grid-column:1/-1"></div>`);
    calcRow(out, 'Итог периода', 'r48', C.r48, 'sum', curD);
    calcRow(out, 'ОСТАТОК', 'r49', C.r49, 'last', curD, true);
    if (C.kpi.maybeTotal) calcRow(out, 'Остаток, если придёт «может быть»', 'r49o', C.r49o, 'last', curD, true);
    if (UI.svc) {
      calcRow(out, 'служ: доходы', 'svc', C.r50, 'sum', curD);
      calcRow(out, 'служ: расходы', 'svc', C.r51, 'sum', curD);
      calcRow(out, 'служ: стрик', 'svc', C.r52, 'none', curD);
      calcRow(out, 'служ: остаток без отчислений', 'svc', C.r53, 'last', curD);
    }
    sheet.innerHTML = out.join('');
    if (sel) { sel.r0 = Math.min(sel.r0, DR.length - 1); sel.r1 = Math.min(sel.r1, DR.length - 1); sel.c0 = Math.min(sel.c0, VC.length - 1); sel.c1 = Math.min(sel.c1, VC.length - 1); if (DR.length === 0) sel = null; }
    paintSel();
    renderTiles();
    renderInspector();
    drawChart();
    renderFlow();
    $('bUndo').disabled = !undo.length;
    $('bRedo').disabled = !redo.length;
  }

  // выходные подсвечиваем только в режиме «по дням»
  const weCls = p => (C.grain === 1 && (p.wd === 0 || p.wd === 6) ? ' we' : '') + (C.grain === 1 && p.dom === 1 ? ' mstart' : '');
  function balClass(v) { return v < 0 ? 'neg' : v < C.kpi.avgExp ? 'low' : 'ok'; }
  function aggCell(c, arr, agg, rowCls, curD, balance) {
    if (c.k === 'p') {
      const v = arr[c.p.idx];
      let k = `c n p ${rowCls}${weCls(c.p)}`;
      if (c.p.d === curD) k += ' cur'; else if (c.p.d < curD && !balance) k += ' past';
      if (balance && isNum(v)) k += ' ' + balClass(v);
      return `<div class="${k}">${fmt(v)}</div>`;
    }
    const ps = c.mo.periods; let v = null;
    if (agg === 'sum') v = ps.reduce((s, p) => s + N(arr[p.idx]), 0);
    else if (agg === 'last') v = arr[ps[ps.length - 1].idx];
    let k = `c n sum ${rowCls}${c.coll ? ' coll' : ''}`;
    if (balance && isNum(v)) k += ' ' + balClass(v);
    return `<div class="${k}">${fmt(v)}</div>`;
  }
  // В режиме по дням еда и бензин — одна тихая строка, чтобы не рябило. Клик по названию — раскрыть.
  const lifeMerged = () => C.grain === 1 && !C.lifeOff && UI.lifeMerge !== false && S.rows.some(isLifeAuto);
  function lifeRow(out, curD) {
    const rows = S.rows.filter(isLifeAuto);
    const arr = C.periods.map((p, i) => rows.reduce((s, r) => s + N(C.V[r.id][i]), 0));
    VC.forEach((c, ci) => {
      if (c.k === 'name') out.push(`<div class="c lifem nm fx${FIX === 1 ? ' last' : ''}" style="left:0" data-life title="Клик — показать еду и бензин отдельно">▸ Жизнь: еда + бензин</div>`);
      else if (c.k === 'total') out.push(`<div class="c lifem tot n fx${ci === FIX - 1 ? ' last' : ''}" style="left:${c.left}px">${fmt(arr.reduce((a, b) => a + b, 0))}</div>`);
      else if (ci < FIX) out.push(`<div class="c lifem fx${ci === FIX - 1 ? ' last' : ''}" style="left:${c.left}px"></div>`);
      else out.push(aggCell(c, arr, 'sum', 'lifem', curD));
    });
  }
  function calcRow(out, name, cls, arr, agg, curD, balance) {
    VC.forEach((c, ci) => {
      if (c.k === 'name') out.push(`<div class="c ${cls} nm fx${FIX === 1 ? ' last' : ''}" style="left:0" title="${esc(name)}">${esc(name)}</div>`);
      else if (ci < FIX) out.push(`<div class="c ${cls} fx${ci === FIX - 1 ? ' last' : ''}" style="left:${c.left}px"></div>`);
      else out.push(aggCell(c, arr, agg, cls, curD, balance));
    });
  }
  function dataRow(out, r, ri, curD) {
    const sec = r.section, proj = r.type === 'проект';
    const rc = (sec === 'deduct' ? ' ded' : '') + (proj ? ' proj' : '');
    const bossRow = sec === 'expense' && C.negCount[r.id] < S.settings.bossMaxCount;
    const V = C.V[r.id], K = C.K[r.id], D = C.D[r.id];
    VC.forEach((c, ci) => {
      const id = `id="c${ri}_${ci}" data-r="${ri}" data-c="${ci}"`;
      const st = ci < FIX ? ` style="left:${c.left}px"` : '';
      const last = ci === FIX - 1 ? ' last' : '';
      if (c.k === 'name') {
        const tip = (r.name || '') + (r.auto ? ' · считается автоматически' : '') + (r.rules.length ? ' · есть регулярные платежи' : '');
        out.push(`<div ${id} class="c nm fx${last}${rc}${isNum(r.goal) && r.goal > 0 ? ' goal' : ''}"${st} title="${esc(tip)}">${r.rules.length ? '↻ ' : ''}${esc(r.name || '')}</div>`);
      } else if (c.k === 'type') out.push(`<div ${id} class="c ty fx${last}${rc}"${st}>${esc(r.type || '')}</div>`);
      else if (c.k === 'goal') out.push(`<div ${id} class="c goal-c n fx${last}"${st}>${fmt(r.goal)}</div>`);
      else if (c.k === 'total') out.push(`<div ${id} class="c tot n fx${last}"${st}>${fmt(C.tot[r.id])}</div>`);
      else if (c.k === 'p') {
        const i = c.p.idx, v = V[i], kind = K[i];
        let k = 'c n p' + rc + weCls(c.p);
        if (c.p.d === curD) k += ' cur'; else if (c.p.d < curD) k += ' past';
        if (kind === 'auto') k += ' auto';
        if (kind === 'rule') k += ' rule';
        let txt = '';
        if (typeof v === 'string') {
          const m = maybeAmount(v);
          if (m) { k += ' maybe'; txt = '~' + fmt(m); } else { k += ' txt'; txt = esc(v); }
        } else if (isNum(v)) {
          txt = fmt(v);
          if (sec === 'income' && v > 0) k += ' pos';
          if (sec === 'expense') {
            if (proj && v > 0) k += ' projpos';
            if (bossRow && v <= -S.settings.bossFrom) k += ' boss';
          }
          if (v !== 0) k += D[i] ? ' done' : (c.p.end < TODAY ? ' over' : ' plan');
        }
        const note = r.notes[c.p.key];
        if (note) k += ' has-note';
        const tips = [];
        const li = C.L[r.id] && C.L[r.id][i], ls = C.LS[r.id] && C.LS[r.id][i];
        if (li) {
          k += ' lnk lnk-' + li.st;
          if (li.st === 'wait' && !D[i]) { k = k.replace(/ (plan|over)\b/, '') + ' maybe'; txt = '~' + fmt(v); }
          tips.push(linkTip(li));
        }
        if (ls) { k += ' lsrc' + (ls.used > Math.abs(N(ls.amount)) ? ' lsrc-over' : ''); tips.push(srcTip(ls)); }
        if (typeof v === 'string') tips.push(maybeAmount(v) ? `«Может быть»: ${v}` : 'Текст — в суммы не входит');
        if (kind === 'auto') tips.push('Авто-расчёт');
        if (kind === 'rule') tips.push('Регулярный платёж');
        if (isNum(v) && v !== 0) tips.push(D[i] ? 'Факт ✓' : (c.p.end < TODAY ? 'Не отмечено фактом — просрочено?' : 'План'));
        // кружок-галочка прямо в ячейке: план (жёлтый) ↔ факт (зелёный)
        const ck = isNum(v) && v !== 0 && !(li && li.st === 'wait' && !D[i])
          ? `<button class="ck" data-ck tabindex="-1" title="${D[i] ? 'Факт ✓ — нажми, чтобы вернуть в план' : 'План — нажми, когда оплачено / получено'}"></button>`
          : '';
        if (sec === 'income' && ((isNum(v) && v > 0) || (typeof v === 'string' && maybeAmount(v) > 0))) {
          k += ' inc';
          if (ls) { const fr = Math.abs(N(ls.amount)) - ls.used; tips.push(fr >= 0 ? `Свобода с этого дохода: ${fmt(fr)}` : `Не хватает: ${fmt(-fr)}`); }
          tips.push('✉ — раскидать по конвертам');
        }
        const envb = k.includes(' inc') ? `<button class="envb" data-env tabindex="-1" title="Раскидать по конвертам">✉</button>` : '';
        // у ячейки с комментарием нет системной подсказки — вместо неё всплывает карточка, как в Excel
        out.push(`<div ${id} class="${k}"${note ? '' : ` title="${esc(tips.join(' · '))}"`}>${ck}${envb}<span class="v">${txt}</span></div>`);
      } else {
        const Lr = C.L[r.id] || {};
        const v = c.mo.periods.reduce((s, p) => s + (Lr[p.idx] && Lr[p.idx].st === 'wait' && !D[p.idx] ? 0 : N(V[p.idx])), 0);
        out.push(`<div ${id} class="c n sum${c.coll ? ' coll' : ''}">${fmt(v)}</div>`);
      }
    });
  }

  /* ================= плашки ================= */
  function renderTiles() {
    const k = C.kpi, L = k.live, tiles = [];
    const T = (title, val, cls, extra, act, more) => tiles.push(`<div class="tile ${cls || ''}${act ? ' click' : ''}"${act ? ` data-act="${act}"` : ''}><span>${title}</span><b>${val}</b>${more || ''}${extra ? `<small>${extra}</small>` : ''}</div>`);
    const dShort = d => new Date(d * M.DAY).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
    // 1. На руках — вводишь сам, остальное считается от этого
    if (L.onHand == null) T('На руках', 'ввести', 'warn', 'сколько сейчас на картах + нал', 'recon');
    else T('На руках', fmtMoney(L.onHand), L.onHand < 0 ? 'bad' : '',
      L.leak > 0 ? `мимо плана ушло ${fmtMoney(L.leak)}` : L.leak < 0 ? `сверх плана +${fmtMoney(-L.leak)}` : 'сходится с таблицей ✓', 'recon');
    // 2. Нужно заработать — первая дата, когда денег не хватит
    if (L.needIdx == null) T('Нужно заработать', 'хватает ✓', 'good', 'до конца плана');
    else T('Нужно заработать', fmtMoney(L.need), 'bad', `до ${dShort(per(L.needIdx).d)}${L.worst < -L.need ? ` · всего ${fmtShort(-L.worst)} к ${dShort(per(L.worstIdx).d)}` : ''}`, 'hole');
    // 3. Сколько можно тратить в день до следующего дохода
    // если последний доход разложен по конвертам — показываем его свободу до следующего дохода
    const ce = currentEnvelope();
    if (ce) {
      const W = envWindow(ce.i), pd = Math.floor(ce.free / W.days);
      T(`Свобода до ${dShort(W.end)}`, ce.free < 0 ? '−' + fmtMoney(-ce.free) : fmtMoney(ce.free), ce.free < 0 ? 'bad' : ce.free > 0 ? 'good' : '',
        ce.free < 0 ? `конверты больше дохода ${fmtShort(ce.amount)}` : `≈ ${fmtMoney(pd)}/день · с дохода ${fmtShort(ce.amount)}`, 'env');
    } else T('В день можно', fmtMoney(L.perDay), L.perDay <= 0 ? 'bad' : '', L.nextInc == null ? 'до конца плана' : `до дохода ${dShort(L.untilD)}`);
    // 4. Свобода — на сколько дней хватит денег при среднем расходе
    const days = L.freeDays, dw = n => n % 10 === 1 && n % 100 !== 11 ? 'день' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'дня' : 'дней';
    const mileName = m => (m >= 365 ? (m / 365) + ' г' : m >= 30 ? Math.round(m / 30) + ' мес' : m + ' дн');
    T('Свобода', `${days} ${dw(days)}`, days >= 30 ? 'good' : days < 7 ? 'warn' : '',
      `до ${mileName(L.nextMile)}: +${fmtShort(L.toNextMile)} ₽`, '', `<i class="bar"><em style="width:${Math.round(Math.min(1, L.mileProg) * 100)}%"></em></i>`);
    T('Расход / мес', fmtMoney(k.avgExp));
    // мелкие напоминания — только когда есть повод
    const chips = [];
    if (C.overdue.length) chips.push(`<button class="chip warn" data-act="overdue" title="Прошло, но не отмечено ✓">○ ${C.overdue.length} без ✓</button>`);
    if (backupDue()) chips.push(`<button class="chip" data-act="backup" title="Данные живут только в этом браузере — скачай копию">💾 копия</button>`);
    if (chips.length) tiles.push(`<div class="chips">${chips.join('')}</div>`);
    $('tiles').innerHTML = tiles.join('');
  }
  // текущий конверт: последний доход не позже сегодняшнего периода, который разложен по конвертам
  function currentEnvelope() {
    const ci = C.curIdx; if (ci < 0) return null;
    for (let i = ci; i >= 0; i--) {
      const inc = S.rows.filter(r => r.section === 'income' && incomeAmt(r.id, i) > 0);
      if (!inc.length) continue;
      const withEnv = inc.filter(r => C.LS[r.id] && C.LS[r.id][i]);
      if (!withEnv.length) return null;
      // следующий доход уже наступил? тогда этот конверт закрыт
      const W = envWindow(i); if (W.end <= TODAY) return null;
      const amount = withEnv.reduce((s, r) => s + incomeAmt(r.id, i), 0), used = withEnv.reduce((s, r) => s + C.LS[r.id][i].used, 0);
      return { row: withEnv[0].id, i, amount, used, free: amount - used };
    }
    return null;
  }
  // напоминание о копии: раз в неделю, если что-то менялось
  function backupDue() {
    const last = S.lastBackup || 0, lastEdit = S.log.length ? S.log[S.log.length - 1].ts : 0;
    return lastEdit > last && Date.now() - last > 7 * 86400000;
  }
  function backupNow() {
    download('3MLND_' + stamp() + '.json', JSON.stringify(S, null, 1), 'application/json');
    S.lastBackup = Date.now(); save(); renderTiles(); toast('Копия скачана в «Загрузки»');
  }
  $('tiles').addEventListener('click', e => {
    const t = e.target.closest('[data-act]'); if (!t) return;
    const a = t.dataset.act;
    if (a === 'recon') openRecon();
    if (a === 'env') { const ce = currentEnvelope(); if (ce) openEnvelope(ce.row, ce.i); }
    if (a === 'overdue' && C.overdue.length) { const o = C.overdue[0]; goToCell(o.id, o.i); toast('Отметь фактом (Пробел) или перенеси'); }
    if (a === 'hole' && C.kpi.live.needIdx != null) goToPeriod(C.kpi.live.needIdx);
    if (a === 'backup') backupNow();
  });

  /* ================= выделение и навигация ================= */
  const rect = () => (sel ? { r0: Math.min(sel.r0, sel.r1), r1: Math.max(sel.r0, sel.r1), c0: Math.min(sel.c0, sel.c1), c1: Math.max(sel.c0, sel.c1) } : null);
  const cellEl = (r, c) => document.getElementById('c' + r + '_' + c);
  function paintSel() {
    sheet.querySelectorAll('.sel,.focus').forEach(el => el.classList.remove('sel', 'focus'));
    const R = rect(); if (!R) { paintCross(null); return; }
    paintCross(sel.r1, sel.c1);
    for (let r = R.r0; r <= R.r1; r++) for (let c = R.c0; c <= R.c1; c++) { const el = cellEl(r, c); if (el) el.classList.add('sel'); }
    const f = cellEl(sel.r1, sel.c1); if (f) f.classList.add('focus');
    paintPair();
  }
  /* ================= привязки «жду доход» ================= */
  const rowById = id => S.rows.find(r => r.id === id);
  const shortP = i => per(i).full.replace(/ \d{4}$/, '');
  function linkTip(li) {
    const sr = rowById(li.row);
    if (li.st === 'orphan') return '🔗 Доход, которого ждёт трата, удалён или пуст — привяжи заново или отвяжи';
    const sv = C.V[li.row][li.j];
    const head = `🔗 Ждёт: ${sr ? sr.name : '?'} ${show(sv)} · ${shortP(li.j)}`;
    return head + (li.st === 'wait' ? ' — пока «может быть», в план не входит' : li.st === 'ready' ? ' — пришли ✓, можно тратить' : '');
  }
  function srcTip(ls) {
    const a = Math.abs(N(ls.amount));
    const list = ls.deps.map(d => `${(rowById(d.row) || {}).name || '?'} ${fmt(d.v)}`).join(', ');
    return `🔗 Под этот доход: ${list} · привязано ${fmtK(ls.used)} из ${fmtK(a)}${ls.used > a ? ' — больше, чем придёт!' : ''}`;
  }
  const fmtK = n => (Math.abs(n) >= 1000 ? (Math.round(n / 100) / 10).toString().replace('.', ',') + 'к' : fmt(n));
  function paintPair() {
    sheet.querySelectorAll('.pair').forEach(el => el.classList.remove('pair'));
    const f = focusCell(); if (!f) return;
    const mark = (rowId, i) => { const ri = DR.findIndex(r => r.id === rowId), ci = PCI[i]; const el = ri >= 0 && ci != null ? cellEl(ri, ci) : null; if (el) el.classList.add('pair'); };
    const li = C.L[f.r.id] && C.L[f.r.id][f.i];
    if (li && li.st !== 'orphan') mark(li.row, li.j);
    const ls = C.LS[f.r.id] && C.LS[f.r.id][f.i];
    if (ls) ls.deps.forEach(d => mark(d.row, d.i));
  }
  let linking = null;
  function startLink(f) {
    linking = { row: f.r.id, key: f.p.key };
    document.body.classList.add('linking');
    toast('Кликни по ячейке дохода, которого ждёт эта трата · Esc — отмена', 6000);
  }
  function stopLink() { linking = null; document.body.classList.remove('linking'); }
  function finishLink(el) {
    const L0 = linking; stopLink();
    const er = rowById(L0.row); if (!er) return;
    const ri = el ? +el.dataset.r : -1, ci = el ? +el.dataset.c : -1;
    const sr = DR[ri], c = VC[ci];
    if (!sr || !c || c.k !== 'p' || sr.section !== 'income') { toast('Привязать можно только к ячейке дохода'); return; }
    const sv = C.V[sr.id][c.p.idx];
    if (!(isNum(sv) && sv !== 0) && !(typeof sv === 'string' && maybeAmount(sv))) { toast('В этой ячейке дохода нет суммы'); return; }
    const ep = C.periods.find(p => p.key === L0.key);
    mutate(`${cellName(er, ep)}: ждёт ${sr.name} ${show(sv)} · ${c.p.full}`, () => { (er.links = er.links || {})[L0.key] = { row: sr.id, key: c.p.key }; });
    toast(typeof sv === 'string' ? 'Привязано · пока доход «может быть», трата тоже не в плане' : 'Привязано');
  }
  function unlink(f) {
    mutate(`${cellName(f.r, f.p)}: отвязана от дохода`, () => { delete f.r.links[f.p.key]; });
  }
  // при отметке дохода фактом — напомнить, что теперь можно потратить
  function readyToast(cells) {
    const msgs = [];
    cells.forEach(({ r, i }) => { const ls = C.LS[r.id] && C.LS[r.id][i]; if (ls) msgs.push(`${fmtK(Math.abs(N(ls.amount)))} пришли — можно тратить: ` + ls.deps.map(d => `${(rowById(d.row) || {}).name} ${fmt(d.v)}`).join(', ')); });
    if (msgs.length) toast(msgs.join(' · '), 6000);
  }
  // перекрестье: строка и столбец ячейки, включая шапку
  let crossAt = '';
  function paintCross(r, c) {
    const k = r == null || c == null ? '' : r + '_' + c;
    if (k === crossAt && (!k || sheet.querySelector('.xr'))) return;
    crossAt = k;
    sheet.querySelectorAll('.xr,.xc').forEach(el => el.classList.remove('xr', 'xc'));
    if (!k) return;
    sheet.querySelectorAll(`[data-r="${r}"]`).forEach(el => el.classList.add('xr'));
    sheet.querySelectorAll(`[data-c="${c}"],[data-hc="${c}"]`).forEach(el => el.classList.add('xc'));
  }
  function setSel(r, c, extend) {
    if (!DR.length) return;
    r = Math.max(0, Math.min(DR.length - 1, r)); c = Math.max(0, Math.min(VC.length - 1, c));
    if (extend && sel) { sel.r1 = r; sel.c1 = c; } else sel = { r0: r, c0: c, r1: r, c1: c };
    paintSel(); renderInspector();
  }
  function scrollToCell(r, c) {
    const el = cellEl(r, c); if (!el) return;
    const fixW = VC[FIX - 1].left + W[VC[FIX - 1].k];
    // листается вся страница, поэтому считаем от окна
    const er = el.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = window.innerHeight;
    let dx = 0, dy = 0;
    if (c >= FIX) {
      if (er.left < fixW) dx = er.left - fixW;
      else if (er.right > vw - 14) dx = er.right - vw + 14;
    }
    const headH = el.offsetHeight * 2 + 4;
    const bottomPad = document.body.classList.contains('insp-open') ? $('inspector').offsetHeight : 0;
    if (er.top < headH) dy = er.top - headH;
    else if (er.bottom > vh - 14 - bottomPad) dy = er.bottom - vh + 14 + bottomPad;
    if (dx || dy) window.scrollBy(dx, dy);
  }
  function scrollToPeriod(i) {
    const ci = PCI[i]; if (ci == null) return;
    const fixW = VC[FIX - 1].left + W[VC[FIX - 1].k];
    let x = 0; for (let c = 0; c < ci; c++) x += W[VC[c].k];
    const sheetLeft = sheet.getBoundingClientRect().left + window.scrollX;
    window.scrollTo({ left: Math.max(0, sheetLeft + x - fixW - W.p), top: window.scrollY });
  }
  function expandFor(i) {
    const mk = per(i).mo.key;
    if (UI.collapsed[mk]) { UI.collapsed[mk] = false; saveUI(); render(); }
  }
  function goToPeriod(i) { if (i == null || i < 0) return; expandFor(i); scrollToPeriod(i); }
  function goToCell(rowId, i) {
    if (query || UI.hideEmpty) { query = ''; $('search').value = ''; UI.hideEmpty = false; saveUI(); render(); }
    expandFor(i);
    const ri = DR.findIndex(r => r.id === rowId), ci = PCI[i];
    if (ri < 0 || ci == null) return;
    scrollToPeriod(i); setSel(ri, ci); scrollToCell(ri, ci);
  }
  function scrollToToday() { if (C.curIdx >= 0) goToPeriod(C.curIdx); }
  const periodOfCol = ci => { const c = VC[ci]; if (!c) return null; if (c.k === 'p') return c.p.idx; if (c.k === 'sum') return c.mo.periods[c.mo.periods.length - 1].idx; return null; };
  function rangeCells(R) {
    const out = [];
    for (let r = R.r0; r <= R.r1; r++) for (let c = R.c0; c <= R.c1; c++) if (VC[c] && VC[c].k === 'p') out.push({ r, c, i: VC[c].p.idx });
    return out;
  }
  function focusCell() {
    if (!sel) return null;
    const c = VC[sel.c1], r = DR[sel.r1];
    if (!c || !r || c.k !== 'p') return null;
    return { r, ri: sel.r1, ci: sel.c1, p: c.p, i: c.p.idx };
  }

  /* ================= инспектор ячейки ================= */
  const insp = $('inspector');
  const SHOW_INSPECTOR = false;
  function renderInspector() {
    // панель ячейки отключена: всё то же есть в меню правого клика, сумма правится прямо в ячейке
    document.body.classList.remove('insp-open'); insp.hidden = true;
    if (!SHOW_INSPECTOR) return;
    const f = focusCell();
    const R = rect();
    const multi = R && (R.r1 > R.r0 || R.c1 > R.c0);
    if (!f || editing) {
      // панель плавает внизу окна, поэтому таблица не прыгает
      if (!f) { document.body.classList.remove('insp-open'); insp.hidden = true; }
      return;
    }
    if (insp.contains(document.activeElement)) return; // не мешаем печатать
    const { r, p, i } = f;
    const v = C.V[r.id][i], kind = C.K[r.id][i], done = C.D[r.id][i];
    const raw = has(r.cells, p.key) ? r.cells[p.key] : null;
    const badges = [];
    if (kind === 'auto') badges.push('<span class="badge">авто</span>');
    if (kind === 'rule') badges.push('<span class="badge rule">↻ регулярный</span>');
    if (kind === 'skip') badges.push('<span class="badge">пропуск</span>');
    if (typeof v === 'string' && maybeAmount(v)) badges.push('<span class="badge maybe">может быть</span>');
    if (isNum(v) && v !== 0) badges.push(done ? '<span class="badge done">факт ✓</span>' : p.end < TODAY ? '<span class="badge over">не отмечено</span>' : '<span class="badge">план</span>');
    const canDone = isNum(v) && v !== 0;
    const cnt = multi ? rangeCells(R).length : 0;
    insp.innerHTML = `
      <button class="insp-close" data-a="close" title="Закрыть">×</button>
      <div class="insp-title"><b>${esc(r.name || 'без названия')}</b><small>${p.full}${badges.join('')}${multi ? ` · выделено ${cnt}` : ''}</small></div>
      <input class="val" data-f="val" inputmode="decimal" placeholder="${kind === 'auto' || kind === 'rule' ? esc(show(v)) : 'сумма'}" value="${esc(raw == null ? '' : raw)}" title="Сумма: число, -2500*3, ~20000 или 20к">
      <div class="insp-btns">
        <button data-a="done" class="${done ? 'on' : ''}" ${canDone || multi ? '' : 'disabled'} title="Пробел">${done ? '✓ Факт' : '○ План → факт'}</button>
        <button data-a="rule" title="Регулярный платёж">↻ Регулярно</button>
        <button data-a="cut" title="Вырезать (⌘X)">✂</button>
        <button data-a="paste" ${clip ? '' : 'disabled'} title="Вставить (⌘V)">Вставить</button>
        <button data-a="note" class="note-btn${r.notes[p.key] ? ' on' : ''}" title="Комментарий (⇧F2)">💬 ${r.notes[p.key] ? 'Комментарий' : 'Добавить комментарий'}</button>
      </div>
      <textarea data-f="note" rows="1" placeholder="💬 Комментарий: кто, за что, условия…">${esc(r.notes[p.key] || '')}</textarea>`;
    insp.hidden = false;
    document.body.classList.add('insp-open');
  }
  insp.addEventListener('click', e => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    const a = b.dataset.a;
    if (a === 'close') { sel = null; paintSel(); insp.hidden = true; document.body.classList.remove('insp-open'); return; }
    if (a === 'done') toggleDone();
    if (a === 'rule') { const f = focusCell(); if (f) openRules(f.r, f.p); }
    if (a === 'cut') { cutInternal(); renderInspector(); }
    if (a === 'paste') pasteInternal();
    if (a === 'note') { const f = focusCell(); if (f) openNote(f.ri, f.ci, true); }
  });
  insp.addEventListener('keydown', e => {
    const f = e.target.dataset.f; if (!f) return;
    if (e.key === 'Enter' && (f === 'val' || !e.shiftKey)) { e.preventDefault(); e.target.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); const fc = focusCell(); renderInspectorForce(); wrap.focus({ preventScroll: true }); if (fc) { /* остаёмся на ячейке */ } }
    e.stopPropagation();
  });
  insp.addEventListener('focusout', e => {
    const f = e.target.dataset && e.target.dataset.f; if (!f) return;
    const fc = focusCell(); if (!fc) return;
    const { r, p } = fc, val = e.target.value;
    if (f === 'val') {
      const v = parseInput(val), cur = has(r.cells, p.key) ? r.cells[p.key] : null;
      if (v !== cur && !(v === null && cur === null)) {
        mutate(`${cellName(r, p)}: ${show(C.V[r.id][fc.i])} → ${show(v)}`, () => setValue(r, p, v));
        return;
      }
    } else if (f === 'note') {
      const t = val.trim(), cur = r.notes[p.key] || '';
      if (t !== cur) {
        mutate(`${cellName(r, p)}: комментарий ${t ? '«' + t + '»' : 'удалён'}`, () => { if (t) r.notes[p.key] = t; else delete r.notes[p.key]; });
        return;
      }
    }
    setTimeout(() => { if (!insp.contains(document.activeElement)) renderInspector(); }, 0);
  });
  function renderInspectorForce() { const a = document.activeElement; if (a && insp.contains(a)) a.blur(); renderInspector(); }

  /* ================= комментарий при наведении, как в Excel ================= */
  const pop = document.createElement('div');
  pop.className = 'note-pop'; pop.hidden = true; document.body.appendChild(pop);
  let popCell = null, popEdit = false, popHideT = null;
  function placePop(el) {
    const r = el.getBoundingClientRect();
    pop.style.left = '0px'; pop.style.top = '0px';
    const w = pop.offsetWidth, h = pop.offsetHeight, vw = document.documentElement.clientWidth, vh = window.innerHeight;
    let x = r.right + 8, y = r.top - 4;
    if (x + w > vw - 8) x = r.left - w - 8;          // не влезает справа — ставим слева
    if (x < 8) x = Math.min(vw - w - 8, r.left);      // и слева не влезает — под ячейкой
    if (y + h > vh - 8) y = vh - h - 8;
    pop.style.left = Math.max(8, x) + 'px'; pop.style.top = Math.max(8, y) + 'px';
    pop.dataset.side = x < r.left ? 'left' : 'right';
  }
  function showNote(ri, ci) {
    const r = DR[ri], c = VC[ci]; if (!r || !c || c.k !== 'p') return;
    const text = r.notes[c.p.key]; if (!text) return;
    popCell = { ri, ci, id: r.id, key: c.p.key }; popEdit = false;
    pop.innerHTML = `<div class="np-text">${esc(text)}</div><div class="np-foot">${esc(r.name || '')} · ${c.p.full.replace(/ \d{4}$/, '')} — клик, чтобы изменить</div>`;
    pop.hidden = false; pop.classList.remove('editing');
    placePop(cellEl(ri, ci));
  }
  function hideNote(force) {
    if (popEdit && !force) return;
    pop.hidden = true; popCell = null; popEdit = false;
  }
  function openNote(ri, ci, focus) {
    const r = DR[ri], c = VC[ci]; if (!r || !c || c.k !== 'p') return;
    const el = cellEl(ri, ci); if (!el) return;
    clearTimeout(popHideT);
    popCell = { ri, ci, id: r.id, key: c.p.key }; popEdit = true;
    const cur = r.notes[c.p.key] || '';
    pop.innerHTML = `<div class="np-head">${esc(r.name || '')} · ${c.p.full.replace(/ \d{4}$/, '')}</div>
      <textarea class="np-input" rows="3" placeholder="Кто, за что, условия…">${esc(cur)}</textarea>
      <div class="np-btns">${cur ? '<button data-np="del" class="danger">Удалить</button>' : ''}<span></span><button data-np="cancel">Отмена</button><button data-np="save" class="primary">Сохранить</button></div>`;
    pop.hidden = false; pop.classList.add('editing');
    placePop(el);
    const ta = pop.querySelector('textarea');
    if (focus) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }
  function saveNote(text) {
    if (!popCell) return;
    const r = S.rows.find(x => x.id === popCell.id), key = popCell.key;
    const p = C.periods.find(x => x.key === key);
    hideNote(true);
    if (!r || !p) return;
    const t2 = (text || '').trim(), cur = r.notes[key] || '';
    if (t2 === cur) { wrap.focus({ preventScroll: true }); return; }
    mutate(`${cellName(r, p)}: комментарий ${t2 ? '«' + t2 + '»' : 'удалён'}`, () => { if (t2) r.notes[key] = t2; else delete r.notes[key]; });
    wrap.focus({ preventScroll: true });
  }
  sheet.addEventListener('mouseover', e => {
    if (drag || editing || popEdit) return;
    const el = cellFrom(e.target);
    if (!el || !el.classList.contains('has-note')) return;
    clearTimeout(popHideT);
    const ri = +el.dataset.r, ci = +el.dataset.c;
    if (popCell && popCell.ri === ri && popCell.ci === ci && !pop.hidden) return;
    showNote(ri, ci);
  });
  sheet.addEventListener('mouseout', e => {
    if (popEdit) return;
    const el = cellFrom(e.target); if (!el || !el.classList.contains('has-note')) return;
    if (e.relatedTarget && (el.contains(e.relatedTarget) || pop.contains(e.relatedTarget))) return;
    clearTimeout(popHideT); popHideT = setTimeout(() => hideNote(), 180);
  });
  pop.addEventListener('mouseenter', () => clearTimeout(popHideT));
  pop.addEventListener('mouseleave', () => { if (!popEdit) { popHideT = setTimeout(() => hideNote(), 180); } });
  pop.addEventListener('mousedown', e => e.stopPropagation());
  pop.addEventListener('click', e => {
    const b = e.target.closest('[data-np]');
    if (!popEdit) { if (popCell) openNote(popCell.ri, popCell.ci, true); return; }
    if (!b) return;
    if (b.dataset.np === 'save') saveNote(pop.querySelector('textarea').value);
    if (b.dataset.np === 'del') saveNote('');
    if (b.dataset.np === 'cancel') { hideNote(true); wrap.focus({ preventScroll: true }); }
  });
  pop.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); hideNote(true); wrap.focus({ preventScroll: true }); }
    if (e.key === 'Enter' && !e.shiftKey && e.target.tagName === 'TEXTAREA') { e.preventDefault(); saveNote(e.target.value); }
  });
  // клик мимо открытого редактора — сохраняем, как в Excel
  document.addEventListener('mousedown', e => {
    if (popEdit && !pop.contains(e.target)) saveNote(pop.querySelector('textarea').value);
  }, true);
  window.addEventListener('scroll', () => { if (!popEdit) hideNote(); else if (popCell) { const el = cellEl(popCell.ri, popCell.ci); if (el) placePop(el); } }, { passive: true });

  /* ================= факт / план ================= */
  // Клик по кружку в ячейке: только эта ячейка, без выделения диапазона
  function toggleCell(ri, ci) {
    const r = DR[ri], c = VC[ci]; if (!r || !c || c.k !== 'p') return;
    const p = c.p, v = C.V[r.id][p.idx]; if (!isNum(v) || v === 0) return;
    const done = C.D[r.id][p.idx];
    sel = { r0: ri, c0: ci, r1: ri, c1: ci };
    mutate(`${cellName(r, p)}: ${done ? 'снова план' : 'факт ✓'} (${show(v)})`, () => { if (done) delete r.done[p.key]; else r.done[p.key] = true; });
    if (!done) readyToast([{ r, i: p.idx }]);
  }
  function toggleDone() {
    const R = rect(); if (!R) return;
    const cells = rangeCells(R).filter(x => { const v = dispVal(x.r, x.i); return isNum(v) && v !== 0; });
    if (!cells.length) { toast('Нечего отмечать: в ячейке нет суммы'); return; }
    const allDone = cells.every(x => C.D[DR[x.r].id][x.i]);
    const desc = cells.length === 1
      ? `${cellName(DR[cells[0].r], per(cells[0].i))}: ${allDone ? 'снова план' : 'факт ✓'} (${show(dispVal(cells[0].r, cells[0].i))})`
      : `${allDone ? 'Снято «факт»' : 'Отмечено фактом'}: ${cells.length} ячеек`;
    mutate(desc, () => cells.forEach(x => { const r = DR[x.r], k = per(x.i).key; if (allDone) delete r.done[k]; else r.done[k] = true; }));
    if (!allDone) readyToast(cells.map(x => ({ r: DR[x.r], i: x.i })));
  }
  function markPeriodDone(i) {
    const p = per(i);
    const list = S.rows.filter(r => { const v = C.V[r.id][i]; return isNum(v) && v !== 0 && !C.D[r.id][i]; });
    if (!list.length) { toast('В этом периоде всё уже отмечено'); return; }
    mutate(`Период ${p.full}: отмечено фактом ${list.length}`, () => list.forEach(r => { r.done[p.key] = true; }));
  }

  /* ================= правка прямо в таблице ================= */
  function startEdit(initial) {
    if (!sel) return;
    const ri = sel.r1, ci = sel.c1, c = VC[ci], r = DR[ri];
    if (!r || !['name', 'type', 'goal', 'p'].includes(c.k)) return;
    const el = cellEl(ri, ci); if (!el) return;
    sel = { r0: ri, c0: ci, r1: ri, c1: ci }; paintSel();
    el.classList.add('edit');
    if (c.k === 'type') {
      el.innerHTML = '<select><option value=""></option><option>расход</option><option>проект</option></select>';
      const s = el.firstChild; s.value = r.type || ''; s.focus();
      editing = { el, input: s, ri, ci };
      s.addEventListener('change', () => commitEdit(0, 0));
      s.addEventListener('blur', () => { if (editing && editing.input === s) commitEdit(0, 0, true); });
      return;
    }
    let val = '';
    if (c.k === 'name') val = r.name || '';
    else if (c.k === 'goal') val = isNum(r.goal) ? String(r.goal) : '';
    else { const s = has(r.cells, c.p.key) ? r.cells[c.p.key] : null; val = s == null ? '' : String(s); }
    el.innerHTML = '<input spellcheck="false" autocomplete="off">';
    const inp = el.firstChild;
    if (c.k === 'p' || c.k === 'goal') inp.setAttribute('inputmode', 'decimal');
    inp.value = initial != null ? initial : val;
    el.style.textAlign = c.k === 'name' ? 'left' : 'right';
    inp.focus();
    if (initial == null) inp.select(); else inp.setSelectionRange(inp.value.length, inp.value.length);
    editing = { el, input: inp, ri, ci };
    inp.addEventListener('blur', () => { if (editing && editing.input === inp) commitEdit(0, 0, true); });
  }
  function commitEdit(dr, dc, fromBlur) {
    if (!editing) return;
    const { input, ri, ci } = editing, c = VC[ci], r = DR[ri];
    editing = null;
    const raw = input.value;
    let changed = false;
    if (c.k === 'name') {
      const t = raw.trim();
      if (t !== (r.name || '')) { changed = true; mutate(`Статья «${r.name}» → «${t}»`, () => { r.name = t; }); }
    } else if (c.k === 'type') {
      if (raw !== (r.type || '')) { changed = true; mutate(`${r.name}: тип «${raw || '—'}»`, () => { r.type = raw; }); }
    } else if (c.k === 'goal') {
      const v = parseInput(raw), nv = isNum(v) ? v : null;
      if (nv !== (isNum(r.goal) ? r.goal : null)) { changed = true; mutate(`${r.name}: цель ${show(nv)}`, () => { r.goal = nv; }); }
    } else {
      const p = c.p, v = parseInput(raw), cur = has(r.cells, p.key) ? r.cells[p.key] : null;
      if (v !== cur && !(v === null && cur === null)) {
        changed = true;
        mutate(`${cellName(r, p)}: ${show(C.V[r.id][p.idx])} → ${show(v)}`, () => setValue(r, p, v));
      }
    }
    if (!changed) render();
    if (!fromBlur) { setSel(ri + dr, ci + dc); scrollToCell(sel.r1, sel.c1); wrap.focus({ preventScroll: true }); }
  }
  function cancelEdit() { if (!editing) return; editing = null; render(); wrap.focus({ preventScroll: true }); }

  /* ================= очистка, буфер, перенос ================= */
  function clearRange() {
    const R = rect(); if (!R) return;
    const cells = rangeCells(R).filter(x => {
      const r = DR[x.r], p = per(x.i), v = dispVal(x.r, x.i);
      return (v != null && v !== '' && v !== 0) || (has(r.cells, p.key) && r.cells[p.key] !== null && !producesHere(r, p)) || r.done[p.key];
    });
    const goal = VC.some(c => c.k === 'goal') && R.c0 <= 2 && R.c1 >= 2 ? DR.slice(R.r0, R.r1 + 1).filter(r => isNum(r.goal)) : [];
    if (!cells.length && !goal.length) return;
    const desc = cells.length === 1 ? `${cellName(DR[cells[0].r], per(cells[0].i))}: очищено (было ${show(dispVal(cells[0].r, cells[0].i))})` : `Очищено ячеек: ${cells.length}`;
    mutate(desc, () => { cells.forEach(x => clearValue(DR[x.r], per(x.i))); goal.forEach(r => { r.goal = null; }); });
  }
  function rangeTSV(R) {
    const lines = [];
    for (let r = R.r0; r <= R.r1; r++) {
      const row = [];
      for (let c = R.c0; c <= R.c1; c++) {
        const col = VC[c], rr = DR[r];
        if (col.k === 'p') { const v = dispVal(r, col.p.idx); row.push(v == null ? '' : String(v)); }
        else if (col.k === 'name') row.push(rr.name || '');
        else if (col.k === 'type') row.push(rr.type || '');
        else if (col.k === 'goal') row.push(isNum(rr.goal) ? String(rr.goal) : '');
        else if (col.k === 'total') row.push(String(Math.round(C.tot[rr.id])));
        else row.push(String(col.mo.periods.reduce((s, p) => s + N(C.V[rr.id][p.idx]), 0)));
      }
      lines.push(row.join('\t'));
    }
    return lines.join('\n');
  }
  function makeClip(R, cut) {
    const base = periodOfCol(R.c0);
    const items = rangeCells(R).map(x => {
      const r = DR[x.r], p = per(x.i);
      return { dr: x.r - R.r0, dp: x.i - base, v: dispVal(x.r, x.i), done: !!r.done[p.key], note: r.notes[p.key] || '', srcId: r.id, srcKey: p.key };
    });
    return { text: rangeTSV(R), cut, items };
  }
  function cutInternal() { const R = rect(); if (!R || !rangeCells(R).length) return; clip = makeClip(R, true); toast('Вырезано — выбери новое место и «Вставить»'); }
  function applyClip(cl) {
    const R = rect(); if (!R) return;
    const base = periodOfCol(R.c0); if (base == null) { toast('Выбери ячейку периода'); return; }
    const P = C.periods.length;
    const desc = cl.items.length === 1
      ? `${cl.cut ? 'Перенос' : 'Вставка'}: ${DR.find(r => r.id === cl.items[0].srcId)?.name || ''} ${show(cl.items[0].v)} → ${per(Math.min(P - 1, base)).full}`
      : `${cl.cut ? 'Перенос' : 'Вставка'}: ${cl.items.length} ячеек`;
    mutate(desc, () => {
      if (cl.cut) cl.items.forEach(it => { const r = S.rows.find(z => z.id === it.srcId); if (r) vacate(r, C.periods.find(p => p.key === it.srcKey)); });
      cl.items.forEach(it => {
        const r = DR[R.r0 + it.dr], ni = base + it.dp;
        if (!r || ni < 0 || ni >= P) return;
        const p = per(ni);
        if (it.v == null) clearValue(r, p); else r.cells[p.key] = it.v;
        if (cl.cut) { if (it.done) r.done[p.key] = true; else delete r.done[p.key]; if (it.note) r.notes[p.key] = it.note; }
      });
    });
    if (cl.cut) clip = null;
  }
  function pasteInternal() { if (clip) applyClip(clip); }
  function pasteText(text) {
    if (!sel) return;
    if (clip && clip.text === text) { applyClip(clip); return; }
    const R = rect();
    const rows = text.replace(/\r/g, '').replace(/\n$/, '').split('\n').map(l => l.split('\t'));
    const single = rows.length === 1 && rows[0].length === 1;
    mutate(`Вставка из буфера: ${rows.length}×${rows[0].length}`, () => {
      if (single && (R.r1 > R.r0 || R.c1 > R.c0)) {
        const v = parseInput(rows[0][0]);
        rangeCells(R).forEach(x => setValue(DR[x.r], per(x.i), v));
        return;
      }
      const cols = []; for (let c = R.c0; c < VC.length; c++) if (VC[c].k === 'p') cols.push(c);
      rows.forEach((line, i) => {
        const r = DR[R.r0 + i]; if (!r) return;
        line.forEach((cell, j) => { const ci = cols[j]; if (ci != null) setValue(r, VC[ci].p, parseInput(cell)); });
      });
    });
  }

  // Перетаскивание выделения мышкой
  async function applyMove(R, dRow, dPer, copy) {
    const cells = rangeCells(R);
    if (!cells.length || (dRow === 0 && dPer === 0)) return;
    const P = C.periods.length;
    // регулярный платёж: этот раз или все
    if (!copy && cells.length === 1 && dRow === 0 && kindOf(cells[0].r, cells[0].i) === 'rule') {
      const ans = await ask('Регулярный платёж', `Перенести только этот раз или все платежи начиная с ${per(cells[0].i).full}?`,
        [{ t: 'Отмена', v: '' }, { t: 'Только этот', v: 'one' }, { t: 'Все следующие', v: 'all', cls: 'primary' }]);
      if (!ans) return;
      if (ans === 'all') {
        const r0 = DR[cells[0].r], i0 = cells[0].i, to = per(Math.max(0, Math.min(P - 1, i0 + dPer)));
        const ls = C.LS[r0.id] && C.LS[r0.id][i0];
        // траты под этот раз дохода едут вместе с ним
        shiftRule(r0, per(i0), to, ls ? () => {
          const d = to.idx - i0;
          ls.deps.forEach(dp => {
            const r = rowById(dp.row), ni = dp.i + d; if (!r || ni < 0 || ni >= P) return;
            const op = per(dp.i), np = per(ni), v = C.V[r.id][dp.i], done = !!r.done[op.key], note = r.notes[op.key] || '';
            vacate(r, op); r.cells[np.key] = v; if (done) r.done[np.key] = true; if (note) r.notes[np.key] = note;
            (r.links = r.links || {})[np.key] = { row: r0.id, key: to.key };
          });
        } : null);
        return;
      }
    }
    const items = cells.map(x => { const r = DR[x.r], p = per(x.i); return { x, r, p, v: dispVal(x.r, x.i), done: !!r.done[p.key], note: r.notes[p.key] || '', link: r.links && r.links[p.key] }; });
    // траты, которые ждут переносимый доход, едут вместе с ним (если их не тащат сами)
    const movedSet = new Set(items.map(it => it.r.id + '|' + it.x.i));
    const deps = [];
    if (!copy && dRow === 0) items.forEach(it => { const ls = C.LS[it.r.id] && C.LS[it.r.id][it.x.i]; if (ls) ls.deps.forEach(d => { if (!movedSet.has(d.row + '|' + d.i)) deps.push(d); }); });
    const one = items[0];
    const desc = items.length === 1
      ? `${copy ? 'Копия' : 'Перенос'}: ${one.r.name} ${show(one.v)} ${one.p.full} → ${DR[one.x.r + dRow]?.name !== one.r.name ? (DR[one.x.r + dRow]?.name || '') + ' ' : ''}${per(Math.max(0, Math.min(P - 1, one.x.i + dPer))).full}`
      : `${copy ? 'Копия' : 'Перенос'}: ${items.length} ячеек`;
    mutate(desc + (deps.length ? ` (+${deps.length} привязанных трат)` : ''), () => {
      const srcMap = {};
      if (!copy) items.forEach(it => vacate(it.r, it.p));
      items.forEach(it => {
        const nr = DR[it.x.r + dRow], ni = it.x.i + dPer;
        if (!nr || ni < 0 || ni >= P) return;
        const np = per(ni);
        if (it.v == null) clearValue(nr, np); else nr.cells[np.key] = it.v;
        if (!copy) {
          if (it.done) nr.done[np.key] = true; if (it.note) nr.notes[np.key] = it.note;
          if (it.link && nr.section === 'expense') (nr.links = nr.links || {})[np.key] = { ...it.link };
          srcMap[it.r.id + '|' + it.p.key] = { row: nr.id, key: np.key };
        }
      });
      deps.forEach(d => {
        const r = rowById(d.row), ni = d.i + dPer; if (!r || ni < 0 || ni >= P) return;
        const op = per(d.i), np = per(ni), it = { v: C.V[r.id][d.i], done: !!r.done[op.key], note: r.notes[op.key] || '', link: r.links && r.links[op.key] };
        vacate(r, op);
        r.cells[np.key] = it.v; if (it.done) r.done[np.key] = true; if (it.note) r.notes[np.key] = it.note;
        if (it.link) (r.links = r.links || {})[np.key] = { ...it.link };
      });
      // привязки, которые смотрели на перенесённый доход, — на его новое место
      S.rows.forEach(r => { if (r.links) Object.values(r.links).forEach(l => { const m = srcMap[l.row + '|' + l.key]; if (m) { l.row = m.row; l.key = m.key; } }); });
    });
    toast(copy ? 'Скопировано' : deps.length ? `Перенесено вместе с привязанными тратами (${deps.length}) · ⌘Z — отменить` : 'Перенесено · ⌘Z — отменить');
  }
  function shiftRule(r, from, to, extra) {
    const rule = ruleAt(r, from); if (!rule) return;
    const dMon = to.mo.num - from.mo.num;
    mutate(`${r.name}: регулярный платёж сдвинут с ${from.full} на ${to.full} и далее`, () => {
      const rr = r.rules.find(x => x.id === rule.id);
      const nw = { ...rr, id: uid(), day: to.dom, from: M.monthKey(M.monthNum(rr.from) <= from.mo.num ? to.mo.num : M.monthNum(rr.from) + dMon) };
      if (rr.to) nw.to = M.monthKey(M.monthNum(rr.to) + dMon);
      if (M.monthNum(rr.from) < from.mo.num) rr.to = M.monthKey(from.mo.num - 1);
      else r.rules.splice(r.rules.indexOf(rr), 1);
      r.rules.push(nw);
      if (extra) extra();
    });
  }
  function showDrop() {
    sheet.querySelectorAll('.drop').forEach(el => el.classList.remove('drop'));
    if (!drag || drag.mode !== 'move' || !drag.moved) return;
    // перекрестье едет за местом, куда упадёт активная ячейка
    const pf = periodOfCol(sel.c1), tc = pf == null ? null : PCI[pf + drag.dPer], tr = sel.r1 + drag.dRow;
    if (tc != null && tr >= 0 && tr < DR.length) paintCross(tr, tc);
    rangeCells(rect()).forEach(x => { const ci = PCI[x.i + drag.dPer]; if (ci == null) return; const el = cellEl(x.r + drag.dRow, ci); if (el) el.classList.add('drop'); });
  }

  /* ================= мышь / касания ================= */
  const cellFrom = t => { const el = t && t.closest && t.closest('.c[data-r]'); return el && sheet.contains(el) ? el : null; };
  sheet.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    if (linking) { e.preventDefault(); e.stopPropagation(); finishLink(cellFrom(e.target)); return; }
    const envBtn = e.target.closest && e.target.closest('.envb');
    if (envBtn) {
      e.preventDefault(); e.stopPropagation();
      if (editing) commitEdit(0, 0, true);
      const cel = cellFrom(envBtn); if (cel) { const ri = +cel.dataset.r, ci = +cel.dataset.c; setSel(ri, ci); openEnvelope(DR[ri].id, VC[ci].p.idx); }
      return;
    }
    const ckBtn = e.target.closest && e.target.closest('.ck');
    if (ckBtn) {
      e.preventDefault(); e.stopPropagation();
      if (editing) commitEdit(0, 0, true);
      const cel = cellFrom(ckBtn); if (cel) toggleCell(+cel.dataset.r, +cel.dataset.c);
      return;
    }
    const el = cellFrom(e.target); if (!el) return;
    if (editing && editing.el === el) return;
    if (editing) commitEdit(0, 0, true);
    const r = +el.dataset.r, c = +el.dataset.c, R = rect();
    e.preventDefault(); wrap.focus({ preventScroll: true });
    // за название статьи — перетащить строку выше/ниже (в своём разделе)
    if (VC[c].k === 'name' && !e.shiftKey && DR[r]) { setSel(r, c); drag = { mode: 'row', r, y: e.clientY, moved: false, to: null }; return; }
    if (document.activeElement && insp.contains(document.activeElement)) document.activeElement.blur();
    const inside = R && r >= R.r0 && r <= R.r1 && c >= R.c0 && c <= R.c1 && rangeCells(R).length && !e.shiftKey;
    if (inside) { drag = { mode: 'move', r, c, moved: false, dRow: 0, dPer: 0, x: e.clientX, y: e.clientY }; return; }
    setSel(r, c, e.shiftKey);
    drag = { mode: 'select' };
  });
  document.addEventListener('mousemove', e => {
    if (!drag) return;
    const t = document.elementFromPoint(e.clientX, e.clientY), el = cellFrom(t);
    if (drag.mode === 'select') { if (el) { sel.r1 = +el.dataset.r; sel.c1 = +el.dataset.c; paintSel(); } return; }
    if (drag.mode === 'row') {
      if (!drag.moved && Math.abs(e.clientY - drag.y) < 5) return;
      drag.moved = true; document.body.classList.add('moving-row');
      if (el) { const to = +el.dataset.r; drag.to = DR[to] && DR[to].section === DR[drag.r].section ? to : drag.to; }
      showRowDrop();
      return;
    }
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    drag.moved = true; document.body.classList.add('moving');
    if (el) { const p0 = periodOfCol(drag.c), p1 = periodOfCol(+el.dataset.c); if (p0 != null && p1 != null) { drag.dRow = +el.dataset.r - drag.r; drag.dPer = p1 - p0; } }
    showDrop();
  });
  document.addEventListener('mouseup', e => {
    if (!drag) return;
    const d = drag; drag = null; document.body.classList.remove('moving');
    if (d.mode === 'row') {
      document.body.classList.remove('moving-row'); showRowDrop();
      if (d.moved && d.to != null && d.to !== d.r) moveRowTo(d.r, d.to);
      return;
    }
    sheet.querySelectorAll('.drop').forEach(el => el.classList.remove('drop'));
    if (d.mode === 'select') { renderInspector(); return; }
    if (sel) paintCross(sel.r1, sel.c1);
    if (!d.moved) { setSel(d.r, d.c); return; }
    const R = rect();
    applyMove(R, d.dRow, d.dPer, e.altKey).then(() => {
      const a = PCI[periodOfCol(R.c0) + d.dPer], b = PCI[periodOfCol(R.c1) + d.dPer];
      if (a != null && b != null) { sel = { r0: R.r0 + d.dRow, c0: a, r1: R.r1 + d.dRow, c1: b }; paintSel(); renderInspector(); }
    });
  });
  sheet.addEventListener('dblclick', e => { if (e.target.closest('.ck')) return; const el = cellFrom(e.target); if (!el) return; setSel(+el.dataset.r, +el.dataset.c); startEdit(); });
  sheet.addEventListener('click', e => {
    if (e.target.closest('[data-life]')) { UI.lifeMerge = false; saveUI(); sel = null; render(); toast('Еда и бензин отдельно · свернуть обратно: Ещё → «Жизнь одной строкой»'); return; }
    const add = e.target.closest('[data-add],[data-addrow]');
    if (add) { addRow(add.dataset.add || add.dataset.addrow); return; }
    const mh = e.target.closest('.h1[data-mon]');
    if (mh) { const k = mh.dataset.mon; UI.collapsed[k] = !UI.collapsed[k]; saveUI(); sel = null; render(); }
  });
  sheet.addEventListener('contextmenu', e => {
    const el = cellFrom(e.target); if (!el) return;
    e.preventDefault();
    const r = +el.dataset.r, c = +el.dataset.c, R = rect();
    if (!(R && r >= R.r0 && r <= R.r1 && c >= R.c0 && c <= R.c1)) setSel(r, c);
    if (VC[c].k === 'name') openRowMenu(r, e.clientX, e.clientY);
    else if (VC[c].k === 'p') openCellMenu(e.clientX, e.clientY);
  });

  /* ================= шаг таблицы: по 5 дней ↔ по дням ================= */
  const isLifeAuto = r => r.auto === 'food' || r.auto === 'fuel';
  // 5 → 1: суммы уже лежат на первом дне пятидневки. Еду и бензин «пропуск»/ручная сумма
  // занимают всю пятидневку, поэтому остальные её дни помечаем пропуском — итоги не меняются.
  // Отпечаток ячейки пятидневки: по нему понимаем, трогали ли её после возврата на 5 дней.
  const cellSig = (r, k) => JSON.stringify([has(r.cells, k) ? r.cells[k] : '∅', !!r.done[k], r.notes[k] || '']);
  function toDays(s) {
    const { periods } = M.buildPeriods(s.settings, 5);
    const memo = s.dayMemo || {};
    for (const r of s.rows) {
      const rm = memo[r.id] || {};
      for (const p of periods) {
        // ячейку не меняли, пока были пятидневки — возвращаем всё ровно по тем дням, где оставил
        const m = rm[p.key];
        if (m && m.sig === cellSig(r, p.key)) {
          delete r.cells[p.key]; delete r.done[p.key]; delete r.notes[p.key];
          Object.assign(r.cells, m.cells); Object.assign(r.done, m.done); Object.assign(r.notes, m.notes);
          if (m.links) { if (r.links) delete r.links[p.key]; r.links = Object.assign(r.links || {}, m.links); }
          continue;
        }
        if (!isLifeAuto(r)) continue;
        const explicit = has(r.cells, p.key), done = !!r.done[p.key];
        for (let d = p.d + 1; d <= p.end; d++) {
          const k = M.iso(d);
          if (explicit && !has(r.cells, k)) r.cells[k] = null;
          if (done) r.done[k] = true;
        }
      }
    }
    delete s.dayMemo;
    s.settings.grain = 1;
  }
  // 1 → 5: всё, что было по дням внутри пятидневки, сводим в одну ячейку (сумма, факт, комментарии).
  function toFive(s) {
    const D1 = M.compute(s, TODAY); // текущий расчёт по дням
    const dayIdx = {}; D1.periods.forEach((p, i) => { dayIdx[p.key] = i; });
    const { periods } = M.buildPeriods(s.settings, 5);
    s.dayMemo = {};
    for (const r of s.rows) {
      for (const p of periods) {
        const keys = []; for (let d = p.d; d <= p.end; d++) keys.push(M.iso(d));
        // запоминаем, как было по дням, чтобы при следующем «по дням» вернуть на те же даты
        const pick = o => { const x = {}; keys.forEach(k => { if (has(o, k)) x[k] = o[k]; }); return x; };
        const mem = { cells: pick(r.cells), done: pick(r.done), notes: pick(r.notes), links: JSON.parse(JSON.stringify(pick(r.links || {}))) };
        const hasDayData = Object.keys(mem.cells).length + Object.keys(mem.done).length + Object.keys(mem.notes).length > 0;
        const ex = keys.filter(k => has(r.cells, k));
        const vals = keys.map(k => (dayIdx[k] != null ? D1.V[r.id][dayIdx[k]] : null));
        const nz = keys.map((k, j) => isNum(vals[j]) && vals[j] !== 0 ? k : null).filter(Boolean);
        const allDone = nz.length > 0 && nz.every(k => r.done[k]);
        const notes = keys.map(k => r.notes[k]).filter(Boolean);
        const simple = ex.length === 1 && ex[0] === p.key && !isLifeAuto(r);
        if (ex.length && !simple) {
          const total = Math.round(vals.reduce((a, v) => a + N(v), 0) * 100) / 100;
          const strs = ex.map(k => r.cells[k]).filter(v => typeof v === 'string');
          keys.forEach(k => delete r.cells[k]);
          if (total !== 0) { r.cells[p.key] = total; if (strs.length) notes.push('Может быть: ' + strs.join(', ')); }
          else if (strs.length) { r.cells[p.key] = strs[0]; if (strs.length > 1) notes.push('Ещё: ' + strs.slice(1).join(', ')); }
          else if (r.auto || r.rules.length) r.cells[p.key] = null;
        }
        keys.forEach(k => { delete r.done[k]; delete r.notes[k]; });
        if (allDone) r.done[p.key] = true;
        if (notes.length) r.notes[p.key] = notes.join('\n');
        if (hasDayData) { mem.sig = cellSig(r, p.key); (s.dayMemo[r.id] = s.dayMemo[r.id] || {})[p.key] = mem; }
      }
    }
    s.settings.grain = 5;
  }
  // после смены шага: ключи привязок — на периоды нового шага, доход ищем в той же пятидневке
  function fixLinks(s) {
    if (!s.rows.some(r => r.links && Object.keys(r.links).length)) return;
    const X = M.compute(s, TODAY), P = X.periods, five = M.buildPeriods(s.settings, 5).periods;
    const at = (list, d) => list.find(p => d >= p.d && d <= p.end) || null;
    const val = (id, i) => { const v = X.V[id] && X.V[id][i]; return isNum(v) ? v !== 0 : typeof v === 'string' && !!maybeAmount(v); };
    for (const r of s.rows) {
      if (!r.links) continue;
      const nl = {};
      for (const k of Object.keys(r.links)) {
        const l = r.links[k], pe = at(P, M.parseISO(k)); if (!pe) continue;
        const sd = M.parseISO(l.key), ps = at(P, sd);
        let sk = ps ? ps.key : l.key;
        if (ps && !val(l.row, ps.idx)) { const w = at(five, sd); if (w) { const q = P.find(p => p.d >= w.d && p.d <= w.end && val(l.row, p.idx)); if (q) sk = q.key; } }
        nl[pe.key] = { row: l.row, key: sk };
      }
      r.links = nl;
    }
  }
  function setGrain(g) {
    if (M.grainOf(S.settings) === g) return;
    if (editing) cancelEdit();
    hideNote(true); sel = null; clip = null;
    mutate(g === 1 ? 'Шаг таблицы: по дням' : 'Шаг таблицы: по 5 дней (дни сведены в пятидневки)', () => {
      // округление еды/бензина по дням чуть меняет «по факту» — «на руках» от этого меняться не должно
      const f0 = M.compute(S, TODAY).kpi.fact;
      if (g === 1) toDays(S); else toFive(S);
      fixLinks(S);
      const df = M.compute(S, TODAY).kpi.fact - f0, rc = S.recon[S.recon.length - 1];
      if (rc && df) { rc.fact += df; rc.adj = (rc.adj || 0) + df; }
    });
    // по дням таблица широкая: оставляем раскрытым только текущий месяц
    const cur = C.curIdx >= 0 ? per(C.curIdx).mo : C.months[0];
    UI.collapsed = {};
    C.months.forEach(mo => { if (g === 1 ? mo.key !== cur.key : mo.i < cur.i) UI.collapsed[mo.key] = true; });
    saveUI(); render(); scrollToToday();
    toast(g === 1 ? 'По дням · остальные месяцы свёрнуты — клик по названию месяца раскроет' : 'По 5 дней');
  }

  /* ================= строки ================= */
  function addRow(section, afterId) {
    const id = 'r' + Date.now().toString(36) + uid().slice(0, 3);
    const names = { income: 'Новый доход', deduct: 'Новое отчисление', expense: 'Новый расход' };
    if (query) { query = ''; $('search').value = ''; }
    mutate(`Добавлена статья (${section === 'income' ? 'доход' : section === 'deduct' ? 'отчисление' : 'расход'})`, () => {
      const nr = { id, name: names[section], type: section === 'expense' ? 'расход' : '', goal: null, section, auto: null, cells: {}, done: {}, notes: {}, rules: [] };
      let idx = afterId ? S.rows.findIndex(r => r.id === afterId) + 1 : -1;
      if (idx <= 0) { S.rows.forEach((r, i) => { if (r.section === section) idx = i + 1; }); if (idx < 0) idx = S.rows.length; }
      S.rows.splice(idx, 0, nr);
    });
    const ri = DR.findIndex(r => r.id === id);
    if (ri < 0) return;
    setSel(ri, 0); scrollToCell(ri, 0); startEdit();
  }
  function showRowDrop() {
    sheet.querySelectorAll('.rd-up,.rd-down').forEach(x => x.classList.remove('rd-up', 'rd-down'));
    if (!drag || drag.mode !== 'row' || !drag.moved || drag.to == null || drag.to === drag.r) return;
    const cls = drag.to < drag.r ? 'rd-up' : 'rd-down';
    sheet.querySelectorAll(`[data-r="${drag.to}"]`).forEach(x => x.classList.add(cls));
  }
  function moveRowTo(from, to) {
    const r = DR[from], tgt = DR[to]; if (!r || !tgt || r.section !== tgt.section) return;
    mutate(`«${r.name}» → ${to < from ? 'выше' : 'ниже'} «${tgt.name}»`, () => {
      S.rows.splice(S.rows.indexOf(r), 1);
      S.rows.splice(S.rows.indexOf(tgt) + (to > from ? 1 : 0), 0, r);
    });
    const ni = DR.findIndex(x => x.id === r.id); if (ni >= 0) setSel(ni, 0);
  }
  function moveRow(ri, dir) {
    const r = DR[ri], sib = DR[ri + dir]; if (!sib || sib.section !== r.section) return;
    mutate(`«${r.name}» ${dir < 0 ? 'выше' : 'ниже'}`, () => { const a = S.rows.indexOf(r), b = S.rows.indexOf(sib); S.rows[a] = sib; S.rows[b] = r; });
    setSel(ri + dir, 0);
  }
  async function deleteRow(ri) {
    const r = DR[ri], n = Object.keys(r.cells).length;
    const ok = await ask('Удалить статью?', `«${esc(r.name || 'без названия')}»${n ? ` и ${n} знач.` : ''}. Вернуть можно через ⌘Z.`, [{ t: 'Отмена', v: '' }, { t: 'Удалить', v: 'y', cls: 'danger' }]);
    if (!ok) return;
    mutate(`Удалена статья «${r.name}»`, () => { S.rows.splice(S.rows.indexOf(r), 1); });
    sel = null; paintSel(); renderInspector();
  }

  /* ================= меню ================= */
  const menu = $('menu');
  function openMenu(items, x, y) {
    menu.innerHTML = items.map((it, i) => (it === '-' ? '<hr>' : `<button data-i="${i}" class="${it.cls || ''}" ${it.dis ? 'disabled' : ''}>${it.t}</button>`)).join('');
    menu.hidden = false;
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(x, innerWidth - w - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, innerHeight - h - 8)) + 'px';
    menu.onclick = e => { const b = e.target.closest('button[data-i]'); if (!b) return; closeMenu(); items[+b.dataset.i].f(); };
  }
  const closeMenu = () => { menu.hidden = true; };
  document.addEventListener('mousedown', e => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); }, true);
  function openRowMenu(ri, x, y) {
    const r = DR[ri];
    openMenu([
      { t: 'Переименовать', f: () => { setSel(ri, 0); startEdit(); } },
      { t: 'Добавить статью ниже', f: () => addRow(r.section, r.id) },
      ...(r.section === 'expense' ? [{ t: r.type === 'проект' ? '✓ Проект (зелёная строка)' : 'Проект (зелёная строка)', f: () => mutate(`${r.name}: тип «${r.type === 'проект' ? 'расход' : 'проект'}»`, () => { r.type = r.type === 'проект' ? 'расход' : 'проект'; }) }] : []),
      { t: '↻ Регулярные платежи…', f: () => openRules(r, C.curIdx >= 0 ? per(C.curIdx) : per(0), true) },
      '-',
      { t: 'Поднять выше', f: () => moveRow(ri, -1) },
      { t: 'Опустить ниже', f: () => moveRow(ri, 1) },
      '-',
      { t: 'Удалить статью', cls: 'danger', f: () => deleteRow(ri) }
    ], x, y);
  }
  function linkItems(f) {
    if (f.r.section !== 'expense') {
      const ls = C.LS[f.r.id] && C.LS[f.r.id][f.i];
      const envIt = f.r.section === 'income' && incomeAmt(f.r.id, f.i) > 0 ? [{ t: '✉ Раскидать по конвертам…', f: () => openEnvelope(f.r.id, f.i) }] : [];
      return envIt.concat(ls ? [{ t: `🔗 Под этот доход: ${ls.deps.length} · ${fmtK(ls.used)} из ${fmtK(Math.abs(N(ls.amount)))}`, f: () => { const d = ls.deps[0]; goToCell(d.row, d.i); } }] : []);
    }
    const v = C.V[f.r.id][f.i], li = C.L[f.r.id] && C.L[f.r.id][f.i];
    if (li) return [
      ...(li.st !== 'orphan' ? [{ t: '🔗 Перейти к доходу', f: () => goToCell(li.row, li.j) }] : []),
      { t: '🔗 Привязать к другому доходу…', f: () => startLink(f) },
      { t: '🔗 Отвязать от дохода', f: () => unlink(f) }
    ];
    return isNum(v) && v < 0 ? [{ t: '🔗 Жду доход… (трата после него)', f: () => startLink(f) }] : [];
  }
  function openCellMenu(x, y) {
    const f = focusCell(); if (!f) return;
    const done = C.D[f.r.id][f.i];
    openMenu([
      { t: done ? '○ Вернуть в план' : '✓ Отметить фактом', f: toggleDone },
      { t: '✓ Весь период ' + f.p.full.replace(/ \d{4}$/, '') + ' — факт', f: () => markPeriodDone(f.i) },
      '-',
      { t: f.r.notes[f.p.key] ? '💬 Изменить комментарий' : '💬 Добавить комментарий', f: () => openNote(f.ri, f.ci, true) },
      { t: '↻ Сделать регулярным…', f: () => openRules(f.r, f.p) },
      ...linkItems(f),
      ...(has(f.r.cells, f.p.key) && producesHere(f.r, f.p) ? [{ t: f.r.auto ? '↺ Вернуть авто-расчёт' : '↺ Вернуть регулярный платёж', f: () => mutate(`${cellName(f.r, f.p)}: вернули ${f.r.auto ? 'авто-расчёт' : 'регулярный платёж'}`, () => { delete f.r.cells[f.p.key]; }) }] : []),
      '-',
      { t: '✂ Вырезать', f: () => { cutInternal(); renderInspector(); } },
      { t: 'Вставить', dis: !clip, f: pasteInternal },
      { t: 'Очистить', cls: 'danger', f: clearRange }
    ], x, y);
  }

  /* ================= диалоги ================= */
  const dlg = $('dlg');
  function modal(title, body, buttons, onOpen) {
    return new Promise(resolve => {
      dlg.innerHTML = `<form method="dialog" class="dlg"><div class="dlg-h">${title}</div><div class="dlg-b">${body}</div><div class="dlg-f">${buttons.map((b, i) => `<button type="submit" value="${i}" class="${b.cls || ''}" ${b.novalidate ? 'formnovalidate' : ''}>${b.t}</button>`).join('')}</div></form>`;
      const form = dlg.firstChild;
      let result = '';
      form.addEventListener('submit', e => {
        const i = e.submitter ? +e.submitter.value : -1;
        const b = buttons[i];
        if (b && b.check && !b.check(form)) { e.preventDefault(); return; }
        result = b ? b.v : '';
        if (b && b.read) result = b.read(form);
      });
      dlg.onclose = () => resolve(result);
      if (onOpen) onOpen(form);
      dlg.showModal();
    });
  }
  const ask = (title, text, buttons) => modal(esc(title), `<p>${text}</p>`, buttons.map(b => ({ ...b, novalidate: true })));

  /* ================= конверты: раскидать доход ================= */
  // доход: число или «может быть» (~20000)
  const incomeAmt = (rowId, i) => { const v = C.V[rowId] && C.V[rowId][i]; return isNum(v) ? v : typeof v === 'string' ? maybeAmount(v) : 0; };
  function nextIncomeIdx(i) {
    for (let j = i + 1; j < C.periods.length; j++) if (S.rows.some(r => r.section === 'income' && incomeAmt(r.id, j) > 0)) return j;
    return null;
  }
  // окно конверта: от этого дохода до следующего
  function envWindow(i) {
    const j = nextIncomeIdx(i), end = j == null ? per(C.periods.length - 1).end + 1 : per(j).d;
    return { j, end, days: Math.max(1, end - per(i).d) };
  }
  const dayWord = n => n % 10 === 1 && n % 100 !== 11 ? 'день' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'дня' : 'дней';
  const dShortD = d => new Date(d * M.DAY).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
  const envExpRows = () => S.rows.filter(r => r.section === 'expense' && !r.special && !(C.lifeOff && isLifeAuto(r)));
  const findLifeRow = () => envExpRows().find(r => r.envLife) || envExpRows().find(r => !r.auto && /^жизнь/i.test((r.name || '').trim()));

  async function openEnvelope(rowId, i) {
    const ir = rowById(rowId), ip = per(i), amount = incomeAmt(rowId, i);
    if (!ir || !(amount > 0)) { toast('В этой ячейке дохода нет суммы'); return; }
    const isMaybe = typeof C.V[rowId][i] === 'string';
    const W = envWindow(i), lastI = W.j == null ? C.periods.length - 1 : W.j - 1;
    const ls = C.LS[rowId] && C.LS[rowId][i];
    const rows = envExpRows();
    const lifeRow = findLifeRow();
    // конверты: уже привязанные траты + «Жизнь» + новые
    const env = (ls ? ls.deps : []).map(d => ({ row: d.row, i: d.i, amt: Math.abs(d.v), orig: Math.abs(d.v), dep: true }));
    if (!env.some(e => lifeRow && e.row === lifeRow.id)) env.push({ life: true, row: lifeRow ? lifeRow.id : null, name: 'Жизнь', amt: null });
    // траты в этом окне, которые ещё ни к чему не привязаны
    const loose = [];
    rows.forEach(r => { for (let k = i; k <= lastI; k++) { const v = C.V[r.id][k]; if (isNum(v) && v < 0 && !(C.L[r.id] && C.L[r.id][k])) loose.push({ row: r.id, i: k, v, on: false }); } });
    const lifeHint = Math.round((S.settings.foodPerDay || 0) * W.days / 100) * 100;
    const readAmt = s => { const v = parseInput(s); return isNum(v) ? Math.abs(v) : null; };
    const rowName = id => (rowById(id) || {}).name || '?';

    const body = `<div class="env-top"><span>${esc(ir.name)} · ${esc(ip.full)}${isMaybe ? ' · <i>пока «может быть»</i>' : ''}</span><b>${fmtMoney(amount)}</b></div>
      <div class="env-sub">до следующего дохода ${W.j == null ? 'конец плана' : dShortD(W.end)} · ${W.days} ${dayWord(W.days)}</div>
      <div class="env-list" id="envList"></div>
      <button type="button" class="env-add" id="envAdd">＋ конверт</button>
      <div id="envLoose"></div>
      <div class="env-free" id="envFree"></div>
      <datalist id="envRows">${rows.map(r => `<option value="${esc(r.name)}">`).join('')}</datalist>`;

    const res = await modal('Раскидать по конвертам', body, [
      { t: 'Отмена', v: '', novalidate: true },
      { t: 'Сохранить', cls: 'primary', novalidate: true, read: () => 'ok' }
    ], form => {
      const list = form.querySelector('#envList'), free = form.querySelector('#envFree'), lz = form.querySelector('#envLoose');
      const used = () => env.reduce((s, e) => s + (e.removed ? 0 : e.amt || 0), 0) + loose.reduce((s, l) => s + (l.on ? -l.v : 0), 0);
      const paintFree = () => {
        const f = amount - used(), pd = Math.floor(f / W.days);
        free.className = 'env-free' + (f < 0 ? ' bad' : f === 0 ? '' : ' good');
        free.innerHTML = f < 0
          ? `<span>Не хватает</span><b>${fmtMoney(-f)}</b><small>разложено больше, чем приходит</small>`
          : `<span>Свобода</span><b>${fmtMoney(f)}</b><small>на ${W.days} ${dayWord(W.days)} · ≈ ${fmtMoney(pd)} в день</small>`;
      };
      const paint = () => {
        list.innerHTML = env.map((e, n) => {
          if (e.removed) return '';
          const where = e.i != null && e.i !== i ? ` <small>${esc(shortP(e.i))}</small>` : '';
          const name = e.dep ? `<span class="nm">${esc(rowName(e.row))}${where}</span>`
            : e.life ? `<span class="nm">Жизнь <small>еда и мелочи${lifeHint ? ` · ${fmtMoney(Math.round(lifeHint / W.days))}/день ≈ ${fmtShort(lifeHint)}` : ''}</small></span>`
            : `<input class="nm-in" data-n="${n}" list="envRows" placeholder="статья (новая или из списка)" value="${esc(e.name || '')}">`;
          return `<div class="env-row">${name}<input class="amt" data-n="${n}" inputmode="decimal" placeholder="${e.life && lifeHint ? fmt(lifeHint) : 'сумма'}" value="${e.amt == null ? '' : fmt(e.amt)}"><button type="button" class="x" data-x="${n}" title="${e.dep ? 'Убрать трату' : 'Убрать'}">×</button></div>`;
        }).join('');
        lz.innerHTML = loose.length ? `<div class="env-loose"><b>Ещё траты до следующего дохода — не в конвертах</b>${loose.map((l, n) => `<label><input type="checkbox" data-l="${n}" ${l.on ? 'checked' : ''}> <span>${esc(rowName(l.row))}</span><small>${esc(shortP(l.i))}</small><em>${fmt(l.v)}</em></label>`).join('')}<small class="note">Отметь — и они пойдут из этого дохода.</small></div>` : '';
        paintFree();
      };
      form.addEventListener('input', e => {
        const t = e.target, n = +t.dataset.n;
        if (t.classList.contains('amt')) { env[n].amt = t.value.trim() === '' ? null : readAmt(t.value); paintFree(); }
        if (t.classList.contains('nm-in')) env[n].name = t.value;
        if (t.dataset.l != null) { loose[+t.dataset.l].on = t.checked; paintFree(); }
      });
      form.addEventListener('click', e => {
        const x = e.target.closest('[data-x]');
        if (x) { const n = +x.dataset.x; if (env[n].dep) env[n].removed = true; else env.splice(n, 1); paint(); }
        if (e.target.id === 'envAdd') { env.push({ name: '', amt: null }); paint(); const ins = list.querySelectorAll('.nm-in'); if (ins.length) ins[ins.length - 1].focus(); }
      });
      // Enter в поле — не закрывать окно, а перейти дальше
      form.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); const all = [...form.querySelectorAll('input:not([type=checkbox])')]; const k = all.indexOf(e.target); if (all[k + 1]) all[k + 1].focus(); } });
      paint();
      setTimeout(() => { const a = list.querySelector('.amt'); if (a) a.focus(); }, 0);
    });
    if (res !== 'ok') return;

    const link = { row: ir.id, key: ip.key };
    let added = 0, changed = 0;
    mutate(`Конверты: ${ir.name} ${fmtMoney(amount)} · ${ip.full}`, () => {
      const getRow = name => {
        const nm = (name || '').trim(); if (!nm) return null;
        let r = envExpRows().find(x => (x.name || '').trim().toLowerCase() === nm.toLowerCase() && !isLifeAuto(x));
        if (!r) {
          r = { id: 'r' + Date.now().toString(36) + uid().slice(0, 3), name: nm, type: 'расход', goal: null, section: 'expense', auto: null, cells: {}, done: {}, notes: {}, rules: [] };
          let idx = -1; S.rows.forEach((x, k) => { if (x.section === 'expense' && !x.special) idx = k + 1; });
          S.rows.splice(idx < 0 ? S.rows.length : idx, 0, r);
        }
        return r;
      };
      env.forEach(e => {
        if (e.dep) {
          const r = rowById(e.row), p = per(e.i); if (!r) return;
          if (e.removed || !e.amt) { vacate(r, p); changed++; }
          else if (e.amt !== e.orig) { r.cells[p.key] = -e.amt; changed++; }
          return;
        }
        if (!e.amt) return;
        const r = e.row ? rowById(e.row) : getRow(e.life ? 'Жизнь' : e.name); if (!r) return;
        if (e.life) r.envLife = true;
        // в той же ячейке уже есть непривязанная сумма — складываем
        const cur = C.V[r.id] ? C.V[r.id][i] : null, free0 = isNum(cur) && !(r.links && r.links[ip.key]) ? cur : 0;
        r.cells[ip.key] = free0 - e.amt;
        (r.links = r.links || {})[ip.key] = { ...link };
        added++;
      });
      loose.forEach(l => { if (!l.on) return; const r = rowById(l.row); (r.links = r.links || {})[per(l.i).key] = { ...link }; added++; });
    });
    toast(`Конверты сохранены${added ? ` · новых ${added}` : ''}${changed ? ` · изменено ${changed}` : ''}`);
  }

  // Настройки
  async function openSettings() {
    const s = S.settings;
    const body = `<div class="form">
      <label for="f_start">Первый месяц плана</label><input id="f_start" name="start" type="month" value="${s.start.slice(0, 7)}" required>
      <label for="f_months">Месяцев в плане</label><input id="f_months" name="months" type="number" min="1" max="60" value="${s.months}" required>
      <label for="f_food">Еда и мелочи, ₽ в день</label><input id="f_food" name="foodPerDay" type="number" step="any" value="${s.foodPerDay}">
      <label for="f_fuel">Бензин, ₽ в неделю</label><input id="f_fuel" name="fuelPerWeek" type="number" step="any" value="${s.fuelPerWeek}">
      <label for="f_life">Жизнь считать с</label><input id="f_life" name="lifeFrom" type="date" value="${s.lifeFrom}">
      <label for="f_pil">Подушка, % от дохода</label><input id="f_pil" name="pillow" type="number" step="any" value="${+(s.pillowRate * 100).toFixed(4)}">
      <label for="f_inv">Инвестиции, % от дохода</label><input id="f_inv" name="invest" type="number" step="any" value="${+(s.investRate * 100).toFixed(4)}">
      <label for="f_ded">Отчисления считать с</label><input id="f_ded" name="deductFrom" type="date" value="${s.deductFrom}">
      <label for="f_boss">«Босс» — платёж от, ₽</label><input id="f_boss" name="bossFrom" type="number" step="any" value="${s.bossFrom}">
      <label for="f_bc">Постоянная статья, если платежей от</label><input id="f_bc" name="bossMaxCount" type="number" min="1" value="${s.bossMaxCount}">
    </div><p class="note">Подушка и инвестиции начисляются, только если в ближайшие 30 дней остаток без отчислений не уходит в минус — как в таблице.</p>`;
    const f = await modal('Настройки расчёта', body, [{ t: 'Отмена', v: '', novalidate: true }, { t: 'Сохранить', v: 'ok', cls: 'primary', read: form => form }]);
    if (!f) return;
    const e = f.elements, num = (v, d) => { const x = parseFloat(v); return isFinite(x) ? x : d; };
    mutate('Изменены настройки расчёта', () => {
      s.start = e.start.value + '-01'; s.months = Math.max(1, Math.min(60, Math.round(num(e.months.value, s.months))));
      s.foodPerDay = num(e.foodPerDay.value, s.foodPerDay); s.fuelPerWeek = num(e.fuelPerWeek.value, s.fuelPerWeek);
      s.lifeFrom = e.lifeFrom.value || s.lifeFrom; s.deductFrom = e.deductFrom.value || s.deductFrom;
      s.pillowRate = num(e.pillow.value, s.pillowRate * 100) / 100; s.investRate = num(e.invest.value, s.investRate * 100) / 100;
      s.bossFrom = num(e.bossFrom.value, s.bossFrom); s.bossMaxCount = num(e.bossMaxCount.value, s.bossMaxCount);
    });
    toast('Настройки сохранены');
  }

  const dayLabel = d => (C.grain !== 1 && POS_DAYS.includes(d) ? POS_LABELS[POS_DAYS.indexOf(d)] : d + ' число');

  // Регулярные платежи
  async function openRules(r, p, listOnly) {
    let rules = clone(r.rules);
    const v = C.V[r.id][p.idx];
    const fromCell = !listOnly && !M.ruleFor(r, p);
    if (fromCell) rules.push({ id: uid(), amount: isNum(v) ? v : 0, day: p.dom, from: p.mo.key, to: '', every: 1 });
    if (!rules.length) rules.push({ id: uid(), amount: 0, day: p.dom, from: p.mo.key, to: '', every: 1 });
    // «Когда»: в режиме по дням — любое число месяца, по 5 дней — начало пятидневки
    const dayOpts = x => {
      const list = C.grain === 1 ? Array.from({ length: 31 }, (_, k) => [k + 1, (k + 1) + ' число']) : POS_DAYS.map((d, j) => [d, POS_LABELS[j]]);
      if (!list.some(([d]) => d === x.day)) list.push([x.day, x.day + ' число']);
      return list.map(([d, l]) => `<option value="${d}" ${d === x.day ? 'selected' : ''}>${l}</option>`).join('');
    };
    const firstMonth = C.months[0].key;
    const ruleHTML = (x, i) => `<div class="rule-card" data-i="${i}">
      <label>Сумма<input name="amount" inputmode="decimal" value="${x.amount}" required></label>
      <label>Когда<select name="day">${dayOpts(x)}</select></label>
      <label>С месяца<input name="from" type="month" value="${x.from}" min="${firstMonth}" required></label>
      <label>По (пусто — бессрочно)<input name="to" type="month" value="${x.to || ''}"></label>
      <label>Повтор<select name="every">${[[1, 'каждый месяц'], [2, 'раз в 2 мес'], [3, 'раз в квартал'], [6, 'раз в полгода'], [12, 'раз в год']].map(([n, l]) => `<option value="${n}" ${n === (x.every || 1) ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <button type="button" class="danger" data-del="${i}">Удалить</button>
      <div class="preview"></div></div>`;
    const read = form => [...form.querySelectorAll('.rule-card')].map(el => {
      const g = n => el.querySelector(`[name=${n}]`).value;
      const a = parseInput(g('amount'));
      return { id: rules[+el.dataset.i].id, amount: isNum(a) ? a : 0, day: +g('day'), from: g('from'), to: g('to'), every: +g('every') };
    });
    const body = `<p class="note">Статья: <b>${esc(r.name)}</b>. Сумма ставится сама в выбранный период. Ручное значение в ячейке важнее правила; Delete в такой ячейке пропускает один раз.</p>
      <div class="rules"></div>
      <p><button type="button" data-addrule>＋ Добавить правило</button></p>
      <label class="check"><input type="checkbox" name="cleanup" ${fromCell ? 'checked' : ''}> <span>Убрать ручные значения с той же суммой в месяцах правила — чтобы не было дублей</span></label>`;
    const draw = form => {
      const box = form.querySelector('.rules');
      box.innerHTML = rules.map(ruleHTML).join('');
      box.querySelectorAll('.rule-card').forEach(el => updatePreview(form, el));
    };
    const updatePreview = (form, el) => {
      const g = n => el.querySelector(`[name=${n}]`).value;
      const x = { day: +g('day'), from: g('from'), to: g('to'), every: +g('every') };
      if (!x.from) return;
      const hits = C.periods.filter(q => M.ruleHits(x, q) && q.end >= TODAY).slice(0, 4).map(q => q.full.replace(/ \d{4}$/, ''));
      el.querySelector('.preview').textContent = hits.length ? 'Ближайшие: ' + hits.join(', ') + '…' : 'В пределах плана не попадает ни разу';
    };
    const res = await modal('↻ Регулярные платежи', body, [
      { t: 'Отмена', v: '', novalidate: true },
      { t: 'Сохранить', cls: 'primary', read: form => ({ rules: read(form), cleanup: form.elements.cleanup.checked }) }
    ], form => {
      draw(form);
      form.addEventListener('click', e => {
        if (e.target.matches('[data-addrule]')) { rules = read(form).map((x, i) => ({ ...x, id: rules[i].id })); rules.push({ id: uid(), amount: 0, day: p.dom, from: p.mo.key, to: '', every: 1 }); draw(form); }
        const d = e.target.closest('[data-del]');
        if (d) { rules = read(form); rules.splice(+d.dataset.del, 1); draw(form); }
      });
      form.addEventListener('change', e => { const el = e.target.closest('.rule-card'); if (el) updatePreview(form, el); });
      form.addEventListener('input', e => { const el = e.target.closest('.rule-card'); if (el) updatePreview(form, el); });
    });
    if (!res) return;
    const valid = res.rules.filter(x => x.from && x.amount !== 0);
    let removed = 0;
    mutate(`${r.name}: регулярных платежей ${valid.length}${valid.length ? ' (' + valid.map(x => fmt(x.amount) + ' · ' + dayLabel(x.day)).join('; ') + ')' : ''}`, () => {
      r.rules = valid;
      if (res.cleanup) {
        C.periods.forEach(q => {
          const ex = has(r.cells, q.key) ? r.cells[q.key] : undefined;
          if (!isNum(ex)) return;
          if (valid.some(x => x.amount === ex && q.mo.num >= M.monthNum(x.from) && q.mo.num <= (x.to ? M.monthNum(x.to) : Infinity))) {
            const wasDone = r.done[q.key];
            delete r.cells[q.key]; removed++;
            const hit = valid.find(x => M.ruleHits(x, q));
            if (!hit) delete r.done[q.key]; else if (wasDone) r.done[q.key] = true;
          }
        });
      }
    });
    toast(removed ? `Сохранено · убрано дублей: ${removed}` : 'Сохранено');
  }

  // Сверка с реальным балансом
  async function openRecon() {
    const k = C.kpi;
    const hist = S.recon.slice(-8).reverse().map(x => `<div><time>${new Date(x.ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time><span>на картах ${fmtMoney(x.amount)}</span><span>по таблице ${fmtMoney(x.fact)}</span></div>`).join('');
    const body = `<div class="recon-grid">
        <label for="r_amt"><b>Сколько сейчас на руках</b><br><small>все карты + наличные</small></label><input id="r_amt" name="amount" inputmode="decimal" placeholder="0" required>
        <span>По таблице (всё, что отмечено ✓)</span><b>${fmtMoney(k.fact)}</b>
        <span>Разница</span><b id="r_diff">—</b>
      </div>
      <p class="note">От этой суммы считаются «Нужно заработать», «В день можно» и «Свобода». Минус в разнице — деньги, которые ушли мимо плана (кофе, такси, мелочи). ${C.overdue.length ? 'Сначала проверь прошедшее без ✓: ' + C.overdue.length + ' шт.' : ''} Разницу можно записать строкой «Корректировка» — тогда таблица сойдётся с реальностью.</p>
      ${hist ? `<div class="hist"><b>История</b>${hist}</div>` : ''}`;
    const readAmt = form => { const v = parseInput(form.elements.amount.value); return isNum(v) ? v : null; };
    const res = await modal('На руках', body, [
      { t: 'Отмена', v: '', novalidate: true },
      { t: 'Сохранить', cls: 'primary', check: f => readAmt(f) != null, read: f => ({ amount: readAmt(f), fix: false }) },
      { t: 'Сохранить и записать разницу',  check: f => readAmt(f) != null, read: f => ({ amount: readAmt(f), fix: true }) }
    ], form => {
      const inp = form.elements.amount;
      inp.addEventListener('input', () => {
        const a = readAmt(form);
        form.querySelector('#r_diff').textContent = a == null ? '—' : (a - k.fact > 0 ? '+' : '') + fmtMoney(a - k.fact);
      });
      setTimeout(() => inp.focus(), 0);
    });
    if (!res) return;
    const diff = Math.round(res.amount - k.fact);
    mutate(`Сверка: на картах ${fmtMoney(res.amount)}, по таблице ${fmtMoney(k.fact)}, разница ${fmtMoney(diff)}${res.fix && diff ? ' — записана корректировка' : ''}`, () => {
      S.recon.push({ ts: Date.now(), amount: res.amount, fact: k.fact });
      if (res.fix && diff) {
        let row = S.rows.find(r => r.special === 'adjust');
        if (!row) { row = { id: 'adj', special: 'adjust', name: 'Корректировка (сверка)', type: '', goal: null, section: 'expense', auto: null, cells: {}, done: {}, notes: {}, rules: [] }; S.rows.push(row); }
        const p = per(Math.max(0, C.curIdx));
        row.cells[p.key] = N(isNum(row.cells[p.key]) ? row.cells[p.key] : 0) + diff;
        row.done[p.key] = true;
        row.notes[p.key] = ((row.notes[p.key] ? row.notes[p.key] + '\n' : '') + `Сверка ${new Date().toLocaleDateString('ru-RU')}: ${diff > 0 ? '+' : ''}${fmt(diff)}`).trim();
      }
    });
    toast(diff === 0 ? 'Сходится ✅' : res.fix ? 'Разница записана в «Корректировка»' : 'Сверка сохранена');
  }

  // Журнал
  async function openLog() {
    const items = S.log.slice().reverse().slice(0, 400).map(x => `<div><time>${new Date(x.ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time><span>${esc(x.text)}</span></div>`).join('');
    await modal('Журнал изменений', items ? `<div class="log">${items}</div>` : '<p class="note">Пока пусто.</p>', [{ t: 'Закрыть', v: '' }]);
  }

  /* ================= график остатка ================= */
  const chartBox = $('chart'), svg = $('chartSvg'), tip = $('chartTip');
  let chartGeom = null;
  function drawChart() {
    if (!UI.chart) { chartBox.hidden = true; return; }
    chartBox.hidden = false;
    const w = svg.clientWidth, h = svg.clientHeight, P = C.periods.length;
    if (!w || !h || P < 2) return;
    const pad = { l: 46, r: 12, t: 12, b: 20 };
    const showOpt = !!C.kpi.maybeTotal;
    const all = C.r49.concat(showOpt ? C.r49o : []);
    let mn = Math.min(0, ...all), mx = Math.max(0, ...all);
    if (mx === mn) mx = mn + 1;
    const X = i => pad.l + (w - pad.l - pad.r) * i / (P - 1);
    const Y = v => pad.t + (h - pad.t - pad.b) * (mx - v) / (mx - mn);
    const path = arr => arr.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join('');
    const step = (() => { const raw = (mx - mn) / 3, e = Math.pow(10, Math.floor(Math.log10(raw))); return [1, 2, 5, 10].map(m => m * e).find(s => s >= raw) || raw; })();
    let g = '';
    for (let v = Math.ceil(mn / step) * step; v <= mx; v += step) {
      g += `<line x1="${pad.l}" x2="${w - pad.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="${v === 0 ? 'rgba(15,23,42,.28)' : 'rgba(15,23,42,.06)'}" stroke-width="1"/>`;
      g += `<text x="${pad.l - 6}" y="${Y(v) + 3}" text-anchor="end" font-size="10" fill="#a3a9b4">${fmtShort(v)}</text>`;
    }
    C.months.forEach(mo => { const i = mo.periods[0].idx; g += `<line x1="${X(i)}" x2="${X(i)}" y1="${pad.t}" y2="${h - pad.b}" stroke="rgba(15,23,42,.05)"/><text x="${X(i) + 3}" y="${h - 6}" font-size="10" fill="#a3a9b4">${MON3[mo.m]}</text>`; });
    const z = Y(0);
    const area = `M${X(0)} ${z}` + C.r49.map((v, i) => `L${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join('') + `L${X(P - 1)} ${z}Z`;
    g += `<defs><clipPath id="below"><rect x="0" y="${z}" width="${w}" height="${Math.max(0, h - z)}"/></clipPath><clipPath id="above"><rect x="0" y="0" width="${w}" height="${z}"/></clipPath></defs>`;
    g += `<defs><linearGradient id="gUp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22c55e" stop-opacity=".22"/><stop offset="1" stop-color="#22c55e" stop-opacity="0"/></linearGradient><linearGradient id="gDn" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#ef4444" stop-opacity=".22"/><stop offset="1" stop-color="#ef4444" stop-opacity=".03"/></linearGradient><linearGradient id="gLine" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#34d399"/><stop offset="1" stop-color="#a3e635"/></linearGradient></defs>`;
    g += `<path d="${area}" fill="url(#gDn)" clip-path="url(#below)"/><path d="${area}" fill="url(#gUp)" clip-path="url(#above)"/>`;
    if (showOpt) g += `<path d="${path(C.r49o)}" fill="none" stroke="#8b5cf6" stroke-width="1.3" stroke-dasharray="4 3" opacity=".7"/>`;
    g += `<path d="${path(C.r49)}" fill="none" stroke="#334155" stroke-width="1.6" stroke-linejoin="round"/>`;
    if (C.curIdx >= 0) g += `<line x1="${X(C.curIdx)}" x2="${X(C.curIdx)}" y1="${pad.t}" y2="${h - pad.b}" stroke="#fbbf24" stroke-width="1.5" stroke-dasharray="3 3"/>`;
    if (C.kpi.hole != null) g += `<circle cx="${X(C.kpi.hole)}" cy="${Y(C.r49[C.kpi.hole])}" r="4" fill="#ef4444" stroke="#fff" stroke-width="2"/>`;
    g += `<line id="chHover" x1="0" x2="0" y1="${pad.t}" y2="${h - pad.b}" stroke="rgba(15,23,42,.35)" stroke-width="1" visibility="hidden"/>`;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.innerHTML = g;
    chartGeom = { X, pad, w, P };
  }
  const chartIndex = e => {
    if (!chartGeom) return null;
    const r = svg.getBoundingClientRect(), x = e.clientX - r.left;
    const { pad, w, P } = chartGeom;
    return Math.max(0, Math.min(P - 1, Math.round((x - pad.l) / (w - pad.l - pad.r) * (P - 1))));
  };
  svg.addEventListener('mousemove', e => {
    const i = chartIndex(e); if (i == null) return;
    const ln = svg.querySelector('#chHover'); ln.setAttribute('x1', chartGeom.X(i)); ln.setAttribute('x2', chartGeom.X(i)); ln.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.innerHTML = `<b>${per(i).full}</b><br>остаток ${fmtMoney(C.r49[i])}${C.kpi.maybeTotal ? `<br>с «может быть» ${fmtMoney(C.r49o[i])}` : ''}<br>итог периода ${fmtMoney(C.r48[i])}`;
    const x = chartGeom.X(i);
    tip.style.left = Math.min(Math.max(4, x + 10), chartGeom.w - tip.offsetWidth - 4) + 'px';
  });
  svg.addEventListener('mouseleave', () => { tip.hidden = true; const ln = svg.querySelector('#chHover'); if (ln) ln.setAttribute('visibility', 'hidden'); });
  svg.addEventListener('click', e => { const i = chartIndex(e); if (i != null) goToPeriod(i); });

  /* ================= клавиатура и буфер ================= */
  const inField = t => t && t.closest && (t.closest('dialog') || t.closest('.inspector') || t.closest('.note-pop') || t.id === 'search');
  document.addEventListener('keydown', e => {
    const mod = e.metaKey || e.ctrlKey;
    if (editing) {
      if (e.key === 'Enter') { e.preventDefault(); commitEdit(e.shiftKey ? -1 : 1, 0); }
      else if (e.key === 'Tab') { e.preventDefault(); commitEdit(0, e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
      return;
    }
    if (inField(e.target)) return;
    if (!menu.hidden && e.key === 'Escape') { closeMenu(); return; }
    if (linking && e.key === 'Escape') { e.preventDefault(); stopLink(); toast('Привязка отменена'); return; }
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); return; }
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); $('search').focus(); return; }
    if (UI.view === 'flow') return;
    if (!sel) return;
    if ((mod && e.altKey && e.code === 'KeyM') || (e.shiftKey && e.key === 'F2')) { e.preventDefault(); const f = focusCell(); if (f) openNote(f.ri, f.ci, true); return; }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); sel = { r0: 0, c0: FIX, r1: DR.length - 1, c1: VC.length - 1 }; paintSel(); return; }
    if (mod) return;
    const mv = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (mv) { e.preventDefault(); setSel(sel.r1 + mv[0], sel.c1 + mv[1], e.shiftKey); scrollToCell(sel.r1, sel.c1); return; }
    if (e.key === 'Tab') { e.preventDefault(); setSel(sel.r1, sel.c1 + (e.shiftKey ? -1 : 1)); scrollToCell(sel.r1, sel.c1); return; }
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(); return; }
    if (e.key === ' ') { e.preventDefault(); toggleDone(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); clearRange(); return; }
    if (e.key === 'Escape') { sel = null; paintSel(); renderInspector(); return; }
    if (e.key.length === 1 && !e.altKey) {
      const c = VC[sel.c1];
      if (c && c.k === 'type') { e.preventDefault(); startEdit(); return; }
      if (c && ['name', 'goal', 'p'].includes(c.k)) { e.preventDefault(); startEdit(e.key); }
    }
  });
  document.addEventListener('copy', e => {
    if (editing || !sel || inField(e.target)) return;
    const R = rect(); clip = makeClip(R, false);
    e.clipboardData.setData('text/plain', clip.text); e.preventDefault(); toast('Скопировано');
  });
  document.addEventListener('cut', e => {
    if (editing || !sel || inField(e.target)) return;
    const R = rect(); clip = makeClip(R, true);
    e.clipboardData.setData('text/plain', clip.text); e.preventDefault(); toast('Вырезано — вставь в новое место');
    renderInspector();
  });
  document.addEventListener('paste', e => {
    if (editing || !sel || inField(e.target)) return;
    e.preventDefault(); pasteText(e.clipboardData.getData('text/plain'));
  });

  /* ================= лента денег =================
     Колонки — даты, когда приходят деньги. Под каждым доходом висят траты, которые
     оплачиваются из него (привязки). Плавающий доход — «может быть» с окном «до …»:
     пока не пришёл, его траты не в плане. Копилка — статья расходов с целью и сроком:
     взносы — обычные траты под доходами, итоговая покупка идёт из копилки. */
  const flow = $('flow');
  const isIncVal = v => (isNum(v) && v > 0) || (typeof v === 'string' && maybeAmount(v) > 0);
  const flowRows = () => S.rows.filter(r => r.section === 'expense' && !r.special && !isLifeAuto(r));
  const perOf = d => { const ps = C.periods; if (d < ps[0].d) return 0; for (let i = 0; i < ps.length; i++) if (d >= ps[i].d && d <= ps[i].end) return i; return ps.length - 1; };
  const isoD = d => M.iso(d);
  const winEnd = (r, i) => (r.win && r.win[per(i).key] ? M.parseISO(r.win[per(i).key]) : null);
  const money = v => (v < 0 ? '−' : '') + fmt(Math.abs(Math.round(v)));
  const goalOf = r => (r && r.goal && r.goal.target > 0 ? r.goal : null);

  function flowStops() {
    const inc = S.rows.filter(r => r.section === 'income');
    const ci = Math.max(0, C.curIdx), horizon = TODAY + (UI.flowMonths || 3) * 30.5;
    // начинаем с последнего дохода до сегодня; плавающие, что не пришли, — с запасом в два месяца
    let start = 0;
    for (let i = ci; i >= 0; i--) if (inc.some(r => isNum(C.V[r.id][i]) && C.V[r.id][i] > 0)) { start = i; break; }
    const map = new Map();
    C.periods.forEach((p, i) => {
      if (p.d > horizon) return;
      inc.forEach(r => {
        const v = C.V[r.id][i]; if (!isIncVal(v)) return;
        const maybe = typeof v === 'string', done = !!(r.done && r.done[p.key]);
        if (i < start && !(maybe && !done && p.d >= TODAY - 61)) return;
        if (!map.has(i)) map.set(i, { i, p, incs: [] });
        map.get(i).incs.push({ r, i, p, v, maybe, done, amt: incomeAmt(r.id, i), end: winEnd(r, i), ls: C.LS[r.id] && C.LS[r.id][i] });
      });
    });
    const stops = [...map.values()].sort((a, b) => a.i - b.i);
    if (!stops.length || stops[0].i > ci) stops.unshift({ i: ci, p: per(ci), incs: [], now: true });
    stops.forEach((s, k) => { s.to = k + 1 < stops.length ? stops[k + 1].i : Math.min(C.periods.length, perOf(horizon) + 1); });
    return stops;
  }
  // траты окна, которые ни к чему не привязаны
  function looseIn(from, to, first) {
    const out = [];
    flowRows().forEach(r => {
      for (let k = first ? Math.min(from, perOf(TODAY - 61)) : from; k < to; k++) {
        const v = C.V[r.id][k];
        if (!isNum(v) || v >= 0 || C.D[r.id][k]) continue;
        const li = C.L[r.id] && C.L[r.id][k];
        if (li && li.st !== 'orphan') continue;
        out.push({ row: r.id, i: k, v, orphan: !!li });
      }
    });
    return out.sort((a, b) => a.i - b.i);
  }
  const lifeIn = (from, to) => { let s = 0; S.rows.filter(isLifeAuto).forEach(r => { for (let k = from; k < to; k++) { const v = C.V[r.id][k]; if (isNum(v) && !C.D[r.id][k]) s += v; } }); return s; };

  function chipHTML(d, wait) {
    const r = rowById(d.row); if (!r) return '';
    const done = C.D[r.id][d.i], g = goalOf(r);
    const cls = ['fl-chip', done ? 'done' : '', wait ? 'wait' : '', d.orphan ? 'orphan' : '', g ? 'goal' : ''].join(' ');
    const note = r.notes[per(d.i).key];
    return `<div class="${cls}" draggable="true" data-row="${r.id}" data-i="${d.i}" title="${esc((note ? note + ' · ' : '') + 'перетащи на другой доход · клик — меню')}">
      <span class="fl-ck" data-ck="1">${done ? '✓' : ''}</span><span class="fl-nm">${g ? '→ ' : ''}${esc(r.name || 'без названия')}</span><span class="fl-dt">${shortP(d.i)}</span><b>${fmt(Math.abs(d.v))}</b></div>`;
  }

  function renderFlow() {
    if (UI.view !== 'flow') { flow.hidden = true; return; }
    flow.hidden = false;
    const stops = flowStops(), out = [];
    // панель
    out.push(`<div class="fl-bar"><button data-fa="inc">＋ доход</button><button data-fa="exp">＋ трата</button><button data-fa="goal">＋ копилка</button>
      <span class="fl-sp"></span><label class="fl-hz">вперёд на <select data-fa="hz">${[2, 3, 6, 12].map(m => `<option value="${m}"${(UI.flowMonths || 3) === m ? ' selected' : ''}>${m} мес</option>`).join('')}</select></label></div>`);
    // копилки
    const goals = S.rows.filter(r => goalOf(r));
    if (goals.length) out.push(`<div class="fl-goals">${goals.map(goalHTML).join('')}</div>`);
    // колонки
    out.push('<div class="fl-cols">');
    stops.forEach((s, k) => {
      const last = s.to - 1, end = per(Math.max(s.i, last)).end;
      const loose = looseIn(s.i, s.to, k === 0);
      const life = lifeIn(Math.max(s.i, Math.max(0, C.curIdx)), s.to);
      const realFree = s.incs.filter(x => !x.maybe).reduce((a, x) => a + x.amt - (x.ls ? x.ls.used : 0), 0) + life;
      const bal = C.r49[Math.max(s.i, last)];
      const today = s.i <= C.curIdx && s.to > C.curIdx;
      out.push(`<section class="fl-col${today ? ' now' : ''}" data-stop="${s.i}">
        <header class="fl-h"><b>${s.now ? 'Сейчас' : dShortD(s.p.d)}</b><span>${s.to > s.i + 1 || s.now ? 'до ' + dShortD(end + 1) : ''}</span></header>`);
      s.incs.forEach(x => {
        const late = x.maybe && !x.done && x.end != null && x.end < TODAY;
        const left = x.amt - (x.ls ? x.ls.used : 0);
        out.push(`<div class="fl-inc${x.maybe ? ' maybe' : ''}${x.done ? ' got' : ''}${late ? ' late' : ''}" data-src="${x.r.id}" data-si="${x.i}">
          <div class="fl-it"><span class="fl-nm">${esc(x.r.name)}</span><b>${x.maybe ? '~' : ''}${fmt(x.amt)}</b></div>
          <div class="fl-is">${x.done ? '✓ пришли' : x.maybe ? (x.end != null ? (late ? 'должны были до ' : 'жду до ') + dShortD(x.end) : 'может быть') : 'по плану'}
            <span class="fl-acts">${x.done ? '' : x.maybe ? '<button data-ia="got" class="primary">пришли</button>' : '<button data-ia="ck" title="Отметить: пришли">✓</button>'}<button data-ia="env" title="Раскидать по тратам">✉</button><button data-ia="more" title="Ещё">⋯</button></span></div>
          ${x.ls ? x.ls.deps.slice().sort((a, b) => a.i - b.i).map(d => chipHTML(d, x.maybe)).join('') : ''}
          <div class="fl-drop">перетащи сюда трату</div>
          <div class="fl-left ${x.maybe ? 'wait' : left < 0 ? 'bad' : 'ok'}">${x.maybe ? (x.ls ? 'траты ждут эти деньги' : '') : left < 0 ? `не хватает <b>${fmt(-left)}</b>` : `свободно <b>${fmt(left)}</b>`}</div>
        </div>`);
      });
      if (life) out.push(`<div class="fl-life" title="Еда и бензин считаются сами по дням · выключить — «Ещё»"><span>еда и бензин</span><b>${fmt(-life)}</b></div>`);
      // покупки из копилок в этом окне
      goals.forEach(r => { const g = goalOf(r), d = M.parseISO(g.due); if (d >= s.p.d && d <= end) { const st = goalStat(r); out.push(`<div class="fl-buy" title="Деньги берутся из копилки, остаток не трогают">копилка «${esc(r.name)}» → ${fmt(g.target)}${st.short > 0 ? ` · не хватит ${fmt(st.short)}` : ' ✓'}</div>`); } });
      if (loose.length) out.push(`<div class="fl-loose" data-loose="1"><div class="fl-lh">без источника · ${fmt(-loose.reduce((a, d) => a + d.v, 0))}</div>${loose.map(d => chipHTML(d)).join('')}</div>`);
      else out.push(`<div class="fl-loose empty" data-loose="1"></div>`);
      out.push(`<footer class="fl-f"><span>${s.incs.some(x => !x.maybe) ? (realFree < 0 ? `<em class="bad">не хватает ${fmt(-realFree)}</em>` : `свободно ${fmt(realFree)}`) : ''}</span><span title="Остаток по плану на конец окна" class="${isNum(bal) && bal < 0 ? 'bad' : ''}">остаток ${isNum(bal) ? money(bal) : '—'}</span></footer></section>`);
    });
    out.push('</div>');
    flow.innerHTML = out.join('');
  }

  /* ---------- копилки ---------- */
  function goalStat(r) {
    const g = goalOf(r), due = M.parseISO(g.due);
    let saved = +g.saved0 || 0, plan = 0;
    C.periods.forEach((p, i) => { if (p.d > due) return; const v = C.V[r.id][i]; if (!isNum(v) || v >= 0) return; if (C.D[r.id][i]) saved -= v; else plan -= v; });
    return { g, due, saved, plan, short: Math.max(0, g.target - saved - plan) };
  }
  function goalHTML(r) {
    const st = goalStat(r), t = st.g.target;
    const pS = Math.min(100, st.saved / t * 100), pP = Math.min(100 - pS, st.plan / t * 100);
    const passed = st.due < TODAY;
    return `<div class="fl-goal" data-goal="${r.id}"><div class="fl-gt"><b>${esc(r.name)}</b><span>${fmt(t)} к ${dShortD(st.due)}</span></div>
      <div class="fl-gbar"><i style="width:${pS}%"></i><em style="width:${pP}%"></em></div>
      <div class="fl-gs"><span>накоплено ${fmt(st.saved)}${st.plan ? ` · запланировано ${fmt(st.plan)}` : ''}</span>
      ${st.short > 0 ? `<span class="bad">${passed ? 'срок прошёл, ' : ''}не хватает ${fmt(st.short)}</span><button data-ga="split" class="primary">разложить</button>` : '<span class="ok">успеваешь ✓</span>'}<button data-ga="more" title="Ещё">⋯</button></div></div>`;
  }
  // доходы до срока, с которых можно откладывать: по одному на дату (самый крупный), ещё не пришедшие
  function goalIncomes(due) {
    const out = [];
    for (let i = Math.max(0, C.curIdx); i < C.periods.length && per(i).d <= due; i++) {
      let best = null;
      S.rows.forEach(r => { const v = C.V[r.id][i]; if (r.section === 'income' && isNum(v) && v > 0 && !(r.done && r.done[per(i).key]) && (!best || v > best.v)) best = { r, i, v }; });
      if (best) out.push(best);
    }
    return out;
  }
  async function splitGoal(r) {
    const st = goalStat(r), incs = goalIncomes(st.due);
    if (!incs.length) { toast('До срока копилки нет доходов с точной суммой'); return; }
    // по умолчанию — регулярные доходы (зарплаты): статья встречается до срока не меньше двух раз
    const cnt = {}; incs.forEach(x => { cnt[x.r.id] = (cnt[x.r.id] || 0) + 1; });
    const reg = incs.some(x => cnt[x.r.id] > 1), on = incs.map(x => !reg || cnt[x.r.id] > 1);
    const step = n => Math.ceil(st.short / Math.max(1, n) / 500) * 500;
    const res = await modal('Разложить «' + esc(r.name) + '»', `<p>Не хватает <b>${fmt(st.short)}</b> к ${dShortD(st.due)}. С каких доходов откладывать:</p>
      <div class="fl-incs">${incs.map((x, k) => `<label class="fl-chk"><input type="checkbox" name="i${k}"${on[k] ? ' checked' : ''}> ${dShortD(per(x.i).d)} · ${esc(x.r.name)} ${fmt(x.v)}</label>`).join('')}</div>
      <label class="fl-f2">С каждого откладывать <input name="a" value="${step(on.filter(Boolean).length)}" inputmode="numeric" required></label>`,
    [{ t: 'Отмена', v: '', novalidate: true }, { t: 'Разложить', cls: 'primary', read: f => ({ a: f.a.value, on: incs.map((x, k) => f['i' + k].checked) }) }],
    f => f.addEventListener('change', e => { if (e.target.type === 'checkbox') f.a.value = step(incs.filter((x, k) => f['i' + k].checked).length); }));
    if (!res) return;
    const a = Math.abs(parseInput(res.a)), pick = incs.filter((x, k) => res.on[k]);
    if (!(a > 0) || !pick.length) return;
    mutate(`Копилка «${r.name}»: по ${fmt(a)} с ${pick.length} доходов`, () => {
      let left = st.short;
      for (const x of pick) {
        if (left <= 0) break;
        const put = Math.min(a, left), k = per(x.i).key, cur = has(r.cells, k) && isNum(r.cells[k]) ? r.cells[k] : 0;
        r.cells[k] = cur - put; (r.links = r.links || {})[k] = { row: x.r.id, key: k }; left -= put;
      }
    });
  }
  async function editGoal(r) {
    const rows = flowRows(), g = r ? goalOf(r) || {} : {};
    const res = await modal(r ? 'Копилка «' + esc(r.name) + '»' : 'Новая копилка', `
      <label class="fl-f2">На что <input name="n" list="flRows" value="${esc(r ? r.name : '')}" ${r ? 'readonly' : ''} required placeholder="Цветы"></label>
      <datalist id="flRows">${rows.map(x => `<option value="${esc(x.name)}">`).join('')}</datalist>
      <label class="fl-f2">Сколько нужно <input name="t" value="${g.target || ''}" inputmode="numeric" required placeholder="200000"></label>
      <label class="fl-f2">К какой дате <input name="d" type="date" value="${g.due || ''}" required></label>
      <label class="fl-f2">Уже отложено <input name="s" value="${g.saved0 || ''}" inputmode="numeric" placeholder="0"></label>
      <p class="fl-hint">Взносы — траты этой статьи под доходами. Сама покупка в срок берётся из копилки и остаток не трогает.</p>`,
    [{ t: 'Отмена', v: '', novalidate: true }, { t: 'Сохранить', cls: 'primary', read: f => ({ n: f.n.value.trim(), t: f.t.value, d: f.d.value, s: f.s.value }) }]);
    if (!res || !res.n) return;
    const t = Math.abs(parseInput(res.t)); if (!(t > 0) || !res.d) { toast('Нужны сумма и дата'); return; }
    mutate(`Копилка «${res.n}»: ${fmt(t)} к ${res.d}`, () => {
      let row = r || rows.find(x => (x.name || '').trim().toLowerCase() === res.n.toLowerCase());
      if (!row) row = newRow('expense', res.n);
      row.goal = { target: t, due: res.d, saved0: Math.abs(parseInput(res.s)) || 0 };
    });
  }
  function newRow(section, name) {
    const nr = { id: 'r' + Date.now().toString(36) + uid().slice(0, 3), name, type: section === 'expense' ? 'расход' : '', goal: null, section, auto: null, cells: {}, done: {}, notes: {}, rules: [] };
    let idx = -1; S.rows.forEach((x, i) => { if (x.section === section) idx = i + 1; });
    S.rows.splice(idx < 0 ? S.rows.length : idx, 0, nr);
    return nr;
  }

  /* ---------- действия с ячейками ленты ---------- */
  // перенести значение статьи с одного периода на другой (вместе с ✓, комментарием, привязкой, окном)
  function moveCellKey(r, fromI, toI) {
    if (fromI === toI) return;
    const fp = per(fromI), tp = per(toI), v = C.V[r.id][fromI];
    const done = !!r.done[fp.key], note = r.notes[fp.key], link = r.links && r.links[fp.key], win = r.win && r.win[fp.key];
    vacate(r, fp); if (r.win) delete r.win[fp.key];
    const prev = has(r.cells, tp.key) ? r.cells[tp.key] : ruleAt(r, tp) ? ruleAt(r, tp).amount : null;
    r.cells[tp.key] = isNum(prev) && isNum(v) && prev !== 0 ? prev + v : v;
    if (done) r.done[tp.key] = true;
    if (note) r.notes[tp.key] = r.notes[tp.key] ? r.notes[tp.key] + '\n' + note : note;
    if (link) (r.links = r.links || {})[tp.key] = link;
    if (win) (r.win = r.win || {})[tp.key] = win;
    // доход переехал — траты под ним едут за ним, если оказались раньше денег
    if (r.section === 'income') {
      const deps = (C.LS[r.id] && C.LS[r.id][fromI] ? C.LS[r.id][fromI].deps : []);
      S.rows.forEach(x => { if (x.links) for (const k in x.links) if (x.links[k].row === r.id && x.links[k].key === fp.key) x.links[k].key = tp.key; });
      deps.forEach(d => { if (d.i < toI) { const dr = rowById(d.row); if (dr) moveCellKey(dr, d.i, toI); } });
    }
  }
  function linkTo(rowId, i, srcId, si) {
    const r = rowById(rowId), sr = rowById(srcId); if (!r || !sr) return;
    const li = C.L[rowId] && C.L[rowId][i];
    if (li && li.row === srcId && li.j === si) return;
    mutate(`${r.name} ${fmt(C.V[rowId][i])}: из ${sr.name} ${dShortD(per(si).d)}${i < si ? ' (сдвинута на дату дохода)' : ''}`, () => {
      let k = i;
      if (i < si) { moveCellKey(r, i, si); k = si; }
      (r.links = r.links || {})[per(k).key] = { row: srcId, key: per(si).key };
    });
  }
  function unlinkAt(rowId, i) { const r = rowById(rowId); if (r && r.links && r.links[per(i).key]) mutate(`${r.name}: отвязана от дохода`, () => { delete r.links[per(i).key]; }); }
  function toggleDoneAt(rowId, i) {
    const r = rowById(rowId), k = per(i).key, was = !!r.done[k];
    mutate(`${cellName(r, per(i))}: ${was ? 'вернули в план' : 'факт ✓'}`, () => { if (was) delete r.done[k]; else r.done[k] = true; });
    if (!was && r.section === 'income') readyToast([{ r, i }]);
  }
  async function askAmount(title, val) {
    const res = await modal(esc(title), `<label class="fl-f2">Сумма <input name="a" value="${val == null ? '' : val}" inputmode="numeric" required></label>`,
      [{ t: 'Отмена', v: '', novalidate: true }, { t: 'Готово', cls: 'primary', read: f => f.a.value }], f => setTimeout(() => f.a.select(), 30));
    if (!res) return null;
    const v = parseInput(res); return isNum(v) ? Math.abs(v) : null;
  }
  async function askDate(title, d, extra) {
    const res = await modal(esc(title), `<label class="fl-f2">Дата <input name="d" type="date" value="${isoD(d)}" required></label>${extra || ''}`,
      [{ t: 'Отмена', v: '', novalidate: true }, { t: 'Готово', cls: 'primary', read: f => f.d.value }]);
    return res ? M.parseISO(res) : null;
  }
  async function moveTo(rowId, i) {
    const r = rowById(rowId), d = await askDate('Перенести «' + r.name + '»', per(i).d); if (d == null) return;
    const to = perOf(d); if (to === i) return;
    mutate(`${r.name}: ${dShortD(per(i).d)} → ${dShortD(per(to).d)}`, () => moveCellKey(r, i, to));
  }
  async function gotMoney(r, i) {
    const a = await askAmount(`Пришли: ${r.name}`, incomeAmt(r.id, i)); if (a == null) return;
    const to = Math.max(0, C.curIdx);
    mutate(`${r.name}: пришли ${fmt(a)}`, () => {
      moveCellKey(r, i, to);
      const k = per(to).key; r.cells[k] = a; r.done[k] = true; if (r.win) delete r.win[k];
    });
    readyToast([{ r, i: to }]);
  }
  async function makeFloat(r, i) {
    const d = await askDate(`«${r.name}» — жду до`, winEnd(r, i) || per(i).end, '<p class="fl-hint">Сумма станет «может быть»: пока не придёт, траты под ней не в плане.</p>');
    if (d == null) return;
    const k = per(i).key, a = incomeAmt(r.id, i);
    mutate(`${r.name}: жду ~${fmt(a)} до ${dShortD(d)}`, () => { r.cells[k] = '~' + a; delete r.done[k]; (r.win = r.win || {})[k] = isoD(d); });
  }
  function incMenu(r, i, x, y) {
    const v = C.V[r.id][i], maybe = typeof v === 'string', done = !!r.done[per(i).key];
    openMenu([
      { t: '✉ Раскидать по тратам…', f: () => openEnvelope(r.id, i) },
      maybe ? { t: '✓ Пришли…', f: () => gotMoney(r, i) } : { t: done ? '○ Ещё не пришли' : '✓ Пришли', f: () => toggleDoneAt(r.id, i) },
      { t: '✎ Сумма…', f: async () => { const a = await askAmount(`${r.name} · ${per(i).full}`, incomeAmt(r.id, i)); if (a != null) mutate(`${r.name}: сумма ${fmt(a)}`, () => { r.cells[per(i).key] = maybe ? '~' + a : a; }); } },
      { t: '↔ Перенести на дату…', f: () => moveTo(r.id, i) },
      maybe ? { t: '◷ Жду до…', f: () => makeFloat(r, i) } : { t: '◷ Точной даты нет — жду до…', f: () => makeFloat(r, i) },
      ...(maybe ? [{ t: '● Точно придёт в эту дату', f: () => mutate(`${r.name}: точно ${fmt(incomeAmt(r.id, i))}`, () => { r.cells[per(i).key] = incomeAmt(r.id, i); if (r.win) delete r.win[per(i).key]; }) }] : []),
      '-',
      { t: '⊞ Показать в таблице', f: () => { setView('table'); goToCell(r.id, i); } },
      { t: 'Удалить доход', cls: 'danger', f: () => mutate(`${cellName(r, per(i))}: удалён`, () => { clearValue(r, per(i)); if (r.win) delete r.win[per(i).key]; }) }
    ], x, y);
  }
  function chipMenu(rowId, i, x, y) {
    const r = rowById(rowId), li = C.L[rowId] && C.L[rowId][i], done = C.D[rowId][i];
    openMenu([
      { t: done ? '○ Вернуть в план' : '✓ Оплачено', f: () => toggleDoneAt(rowId, i) },
      { t: '✎ Сумма…', f: async () => { const a = await askAmount(`${r.name} · ${per(i).full}`, Math.abs(C.V[rowId][i])); if (a != null) mutate(`${cellName(r, per(i))}: ${fmt(-a)}`, () => { r.cells[per(i).key] = -a; }); } },
      { t: '↔ Перенести на дату…', f: () => moveTo(rowId, i) },
      { t: '💬 Комментарий…', f: async () => { const res = await modal(esc(r.name), `<textarea name="t" rows="3" style="width:100%">${esc(r.notes[per(i).key] || '')}</textarea>`, [{ t: 'Отмена', v: null, novalidate: true }, { t: 'Сохранить', cls: 'primary', read: f => f.t.value }]); if (res != null && res !== '') mutate(`${cellName(r, per(i))}: комментарий`, () => { if (res.trim()) r.notes[per(i).key] = res.trim(); else delete r.notes[per(i).key]; }); } },
      { t: '🔗 Из какого дохода…', f: () => pickSource(rowId, i) },
      ...(li ? [{ t: '🔗 Отвязать от дохода', f: () => unlinkAt(rowId, i) }] : []),
      ...(goalOf(r) ? [] : [{ t: '◎ Сделать копилкой…', f: () => editGoal(r) }]),
      '-',
      { t: '⊞ Показать в таблице', f: () => { setView('table'); goToCell(rowId, i); } },
      { t: 'Удалить', cls: 'danger', f: () => mutate(`${cellName(r, per(i))}: удалено`, () => clearValue(r, per(i))) }
    ], x, y);
  }
  async function pickSource(rowId, i) {
    const r = rowById(rowId), li = C.L[rowId] && C.L[rowId][i], incs = flowStops().flatMap(s => s.incs);
    const res = await modal(esc(r.name) + ' ' + fmt(Math.abs(C.V[rowId][i])), `<label class="fl-f2">Из какого дохода <select name="s">${incs.map(x => `<option value="${x.r.id}|${x.i}"${li && li.row === x.r.id && li.j === x.i ? ' selected' : ''}>${dShortD(x.p.d)} · ${esc(x.r.name)} ${x.maybe ? '~' : ''}${fmt(x.amt)}</option>`).join('')}</select></label>
      <p class="fl-hint">Если доход позже траты — трата сдвинется на его дату.</p>`,
    [{ t: 'Отмена', v: '', novalidate: true }, { t: 'Привязать', cls: 'primary', read: f => f.s.value }]);
    if (!res) return;
    const [sid, sj] = res.split('|'); linkTo(rowId, i, sid, +sj);
  }
  // новый доход или трата
  async function addFlow(kind, srcId, si) {
    const isInc = kind === 'inc', rows = isInc ? S.rows.filter(r => r.section === 'income') : flowRows();
    const stops = isInc ? [] : flowStops().flatMap(s => s.incs.map(x => x));
    const res = await modal(isInc ? 'Новый доход' : 'Новая трата', `
      <label class="fl-f2">${isInc ? 'Откуда' : 'На что'} <input name="n" list="flRows2" required placeholder="${isInc ? 'Стас' : 'Зуб'}"></label>
      <datalist id="flRows2">${rows.map(x => `<option value="${esc(x.name)}">`).join('')}</datalist>
      <label class="fl-f2">Сумма <input name="a" inputmode="numeric" required placeholder="30000"></label>
      <label class="fl-f2">${isInc ? 'Когда' : 'Когда платить'} <input name="d" type="date" value="${isoD(TODAY)}" required></label>
      ${isInc ? `<label class="fl-chk"><input type="checkbox" name="fl"> Точной даты нет — жду до:</label><label class="fl-f2">&nbsp;<input name="e" type="date" value="${isoD(TODAY + 10)}"></label>`
        : `<label class="fl-f2">Из какого дохода <select name="s"><option value="">— пока ни из какого —</option>${stops.map(x => `<option value="${x.r.id}|${x.i}"${x.r.id === srcId && x.i === si ? ' selected' : ''}>${esc(x.r.name)} ${x.maybe ? '~' : ''}${fmt(x.amt)} · ${dShortD(x.p.d)}</option>`).join('')}</select></label>`}`,
    [{ t: 'Отмена', v: '', novalidate: true }, { t: 'Добавить', cls: 'primary', read: f => ({ n: f.n.value.trim(), a: f.a.value, d: f.d.value, fl: isInc && f.fl.checked, e: isInc ? f.e.value : '', s: isInc ? '' : f.s.value }) }]);
    if (!res || !res.n) return;
    const a = Math.abs(parseInput(res.a)); if (!(a > 0)) { toast('Нужна сумма'); return; }
    let i = perOf(M.parseISO(res.d));
    let src = null; if (res.s) { const [sid, sj] = res.s.split('|'); src = { row: sid, i: +sj }; if (i < src.i) i = src.i; }
    mutate(`${isInc ? 'Доход' : 'Трата'} «${res.n}» ${fmt(a)} · ${dShortD(per(i).d)}`, () => {
      const sec = isInc ? 'income' : 'expense';
      let r = rows.find(x => (x.name || '').trim().toLowerCase() === res.n.toLowerCase()) || newRow(sec, res.n);
      const k = per(i).key, cur = has(r.cells, k) ? r.cells[k] : null;
      if (isInc) { r.cells[k] = res.fl ? '~' + (a + (typeof cur === 'string' ? maybeAmount(cur) : 0)) : (isNum(cur) ? cur : 0) + a; if (res.fl && res.e) (r.win = r.win || {})[k] = res.e; }
      else { r.cells[k] = (isNum(cur) ? cur : 0) - a; if (src) (r.links = r.links || {})[k] = { row: src.row, key: per(src.i).key }; }
    });
  }

  flow.addEventListener('click', e => {
    const t = e.target;
    const fa = t.closest('[data-fa]'); if (fa && fa.tagName === 'BUTTON') { const k = fa.dataset.fa; if (k === 'goal') editGoal(); else addFlow(k); return; }
    const chip = t.closest('.fl-chip');
    if (chip) { const id = chip.dataset.row, i = +chip.dataset.i; if (t.closest('[data-ck]')) toggleDoneAt(id, i); else chipMenu(id, i, e.clientX, e.clientY); return; }
    const ib = t.closest('[data-ia]'), inc = t.closest('.fl-inc');
    if (ib && inc) {
      const r = rowById(inc.dataset.src), i = +inc.dataset.si, a = ib.dataset.ia;
      if (a === 'ck') toggleDoneAt(r.id, i); else if (a === 'got') gotMoney(r, i); else if (a === 'env') openEnvelope(r.id, i); else incMenu(r, i, e.clientX, e.clientY);
      return;
    }
    const gb = t.closest('[data-ga]'), gl = t.closest('.fl-goal');
    if (gb && gl) {
      const r = rowById(gl.dataset.goal);
      if (gb.dataset.ga === 'split') splitGoal(r);
      else openMenu([{ t: '✎ Изменить цель…', f: () => editGoal(r) }, { t: '⊞ Взносы в таблице', f: () => { setView('table'); goToCell(r.id, Math.max(0, C.curIdx)); } }, '-', { t: 'Убрать копилку (взносы останутся)', cls: 'danger', f: () => mutate(`«${r.name}» больше не копилка`, () => { r.goal = null; }) }], e.clientX, e.clientY);
    }
  });
  flow.addEventListener('change', e => { if (e.target.dataset.fa === 'hz') { UI.flowMonths = +e.target.value; saveUI(); renderFlow(); } });
  flow.addEventListener('contextmenu', e => {
    const chip = e.target.closest('.fl-chip'), inc = e.target.closest('.fl-inc');
    if (chip) { e.preventDefault(); chipMenu(chip.dataset.row, +chip.dataset.i, e.clientX, e.clientY); }
    else if (inc) { e.preventDefault(); incMenu(rowById(inc.dataset.src), +inc.dataset.si, e.clientX, e.clientY); }
  });
  // перетаскивание трат между доходами
  let fdrag = null;
  flow.addEventListener('dragstart', e => {
    const chip = e.target.closest && e.target.closest('.fl-chip'); if (!chip) return;
    fdrag = { row: chip.dataset.row, i: +chip.dataset.i };
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', chip.dataset.row);
    setTimeout(() => { chip.classList.add('dragging'); document.body.classList.add('fl-dragging'); }, 0);
  });
  flow.addEventListener('dragend', () => { fdrag = null; document.body.classList.remove('fl-dragging'); flow.querySelectorAll('.dragging,.over').forEach(x => x.classList.remove('dragging', 'over')); });
  const dropTarget = t => t.closest && (t.closest('.fl-inc') || t.closest('.fl-loose'));
  flow.addEventListener('dragover', e => {
    if (!fdrag) return; const z = dropTarget(e.target); if (!z) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    flow.querySelectorAll('.over').forEach(x => { if (x !== z) x.classList.remove('over'); }); z.classList.add('over');
  });
  flow.addEventListener('drop', e => {
    if (!fdrag) return; const z = dropTarget(e.target); if (!z) return;
    e.preventDefault(); const d = fdrag; fdrag = null;
    if (z.classList.contains('fl-inc')) linkTo(d.row, d.i, z.dataset.src, +z.dataset.si);
    else unlinkAt(d.row, d.i);
  });

  function setView(v) {
    UI.view = v; saveUI();
    document.body.classList.toggle('flowv', v === 'flow');
    $('bView').textContent = v === 'flow' ? '⊞ Таблица' : '☰ Лента';
    $('bView').title = v === 'flow' ? 'Открыть таблицу' : 'Открыть ленту денег';
    sel = null; render();
    if (v === 'table') scrollToToday(); else window.scrollTo({ left: 0 });
  }
  $('bView').onclick = () => setView(UI.view === 'flow' ? 'table' : 'flow');

  /* ================= кнопки шапки ================= */
  $('bUndo').onclick = doUndo;
  $('bRedo').onclick = doRedo;
  $('bToday').onclick = () => { if (UI.view === 'flow') { const n = flow.querySelector('.fl-col.now'); if (n) window.scrollTo({ left: Math.max(0, n.getBoundingClientRect().left + window.scrollX - 12), behavior: 'smooth' }); } else scrollToToday(); };
  let searchT;
  $('search').addEventListener('input', e => { clearTimeout(searchT); searchT = setTimeout(() => { query = e.target.value.trim().toLowerCase(); sel = null; render(); }, 120); });
  $('search').addEventListener('keydown', e => { if (e.key === 'Escape') { e.target.value = ''; query = ''; render(); wrap.focus(); } if (e.key === 'Enter' && DR.length) { setSel(0, 0); wrap.focus(); } });

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  const stamp = () => new Date().toISOString().slice(0, 10);
  $('bMore').onclick = e => {
    const b = e.currentTarget.getBoundingClientRect();
    openMenu([
      { t: (UI.chart ? '✓ ' : '') + 'График остатка', f: () => { UI.chart = !UI.chart; saveUI(); render(); } },
      { t: (UI.hideEmpty ? '✓ ' : '') + 'Скрыть пустые статьи', f: () => { UI.hideEmpty = !UI.hideEmpty; saveUI(); sel = null; render(); } },
      { t: (UI.svc ? '✓ ' : '') + 'Служебные строки', f: () => { UI.svc = !UI.svc; saveUI(); render(); } },
      { t: 'Развернуть все месяцы', f: () => { UI.collapsed = {}; saveUI(); render(); } },
      '-',
      { t: (C.grain === 5 ? '✓ ' : '') + 'Шаг: по 5 дней', f: () => setGrain(5) },
      { t: (C.grain === 1 ? '✓ ' : '') + 'Шаг: по дням', f: () => setGrain(1) },
      { t: (C.lifeOff ? '' : '✓ ') + 'Еда и бензин (авто-расчёт)', f: () => mutate(C.lifeOff ? 'Вернули еду и бензин' : 'Убрали еду и бензин', () => { S.settings.lifeOff = !S.settings.lifeOff; }) },
      ...(C.grain === 1 && !C.lifeOff ? [{ t: (UI.lifeMerge !== false ? '✓ ' : '') + 'Жизнь (еда + бензин) одной строкой', f: () => { UI.lifeMerge = UI.lifeMerge === false; saveUI(); sel = null; render(); } }] : []),
      '-',
      { t: '＋ Добавить расход', f: () => addRow('expense') },
      { t: '＋ Добавить доход', f: () => addRow('income') },
      '-',
      { t: 'Журнал изменений', f: openLog },
      { t: 'Настройки расчёта…', f: openSettings },
      '-',
      { t: 'Скачать data.js (положить в папку js/)', f: () => { download('data.js', '/* 3MLND: данные, сохранено ' + new Date().toLocaleString('ru-RU') + ' */\nwindow.MLND_SEED = ' + JSON.stringify(S, null, 1) + ';\n', 'text/javascript'); S.lastBackup = Date.now(); save(); renderTiles(); } },
      { t: 'Экспорт JSON (копия)', f: backupNow },
      { t: 'Импорт JSON / data.js…', f: () => $('fileIn').click() },
      { t: 'Экспорт CSV (для Google Таблиц)', f: exportCSV },
      '-',
      { t: 'Сбросить к данным из data.js', cls: 'danger', f: async () => { if (await ask('Сбросить данные?', 'Текущие данные заменятся данными из файла js/data.js. Вернуть можно через ⌘Z, пока страница открыта.', [{ t: 'Отмена', v: '' }, { t: 'Сбросить', v: 'y', cls: 'danger' }])) mutate('Сброс к data.js', () => { S = initFact(normalize(clone(window.MLND_SEED))); }); } }
    ], b.right - 240, b.bottom + 4);
  };
  $('fileIn').onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    f.text().then(t => {
      const j = t.trim().startsWith('{') ? t : t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1);
      const d = JSON.parse(j);
      if (!d.rows || !d.settings) throw new Error('в файле нет rows/settings');
      mutate('Импорт данных из ' + f.name, () => { S = initFact(normalize(d)); });
      toast('Импортировано');
    }).catch(err => alert('Не получилось импортировать: ' + err.message)).finally(() => { e.target.value = ''; });
  };
  function exportCSV() {
    const q = v => { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const P = C.periods;
    const lines = [['Статья', 'Тип', 'Цель', 'Итого', ...P.map(p => p.key)].map(q).join(',')];
    for (const r of S.rows) lines.push([r.name, r.type, r.goal, Math.round(C.tot[r.id]), ...P.map((p, i) => C.V[r.id][i])].map(q).join(','));
    lines.push(['Итог периода', '', '', '', ...C.r48].map(q).join(','));
    lines.push(['ОСТАТОК', '', '', '', ...C.r49].map(q).join(','));
    download('3MLND_' + stamp() + '.csv', '﻿' + lines.join('\n'), 'text/csv');
  }

  /* ================= прочее ================= */
  window.addEventListener('storage', e => { if (e.key === LS && e.newValue) { const s = safeJSON(e.newValue); if (s) { S = normalize(s); render(); } } });
  let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(render, 120); });
  mq.addEventListener('change', render);

  // «сегодня» берётся из часов компьютера; если вкладка пережила полночь — перечитываем страницу
  const dayCheck = () => { if (M.todayNum() !== TODAY && !editing && !popEdit) location.reload(); };
  setInterval(dayCheck, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) dayCheck(); });

  document.body.classList.toggle('flowv', UI.view === 'flow');
  $('bView').textContent = UI.view === 'flow' ? '⊞ Таблица' : '☰ Лента';
  render();
  if (UI.view !== 'flow') scrollToToday();
  wrap.focus({ preventScroll: true });
  window.__mlnd = { get S() { return S; }, get C() { return C; }, compute: () => M.compute(S, TODAY) };
})();
