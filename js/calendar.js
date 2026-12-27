// 入力カレンダー（ホーム・履歴で共通）。日付ごとの入力の有無を一目で確認し、日付をタップして確認・入力する。
import { h } from './ui.js';
import { shiftDay } from './period.js';

const WD = ['日', '月', '火', '水', '木', '金', '土'];
const dow = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)).getUTCDay(); };

/** 金額の短縮表記（カレンダーの狭いマス用）。12,345 → 1.2万 */
export function shortAmount(n) {
  const a = Math.round(Number(n) || 0);
  if (a >= 100000) return Math.round(a / 10000) + '万';
  if (a >= 10000) return (Math.round(a / 1000) / 10) + '万';
  return String(a);
}

/**
 * @param {{from:string,to:string}} period 表示する期間（yyyy-MM-dd）
 * @param {Object<string, number|{n:number, amt?:number}>} info 日付 → 入力件数（または {n, amt}）
 * @param {(date:string)=>void} onPick 日付タップ時
 * @param {{compact?:boolean, todayStr?:string}} opts compact: 件数・金額を出さず ● のみ
 */
export function buildCalendar(period, info, onPick, { compact = false, todayStr = '' } = {}) {
  const cells = [];
  for (let i = 0; i < dow(period.from); i++) cells.push(h('span', { class: 'cal-pad', 'aria-hidden': 'true' }));
  for (let d = period.from; d <= period.to; d = shiftDay(d, 1)) {
    const raw = info ? info[d] : null;
    const v = raw == null ? null : typeof raw === 'number' ? { n: raw } : raw;
    const [, m, dd] = d.split('-').map(Number);
    cells.push(h('button', {
      type: 'button',
      class: 'cal-day' + (v && v.n ? ' has' : '') + (d === todayStr ? ' today' : '') + (todayStr && d > todayStr ? ' future' : ''),
      'aria-label': `${m}月${dd}日　${v && v.n ? v.n + '件の入力' : '入力なし'}`,
      onclick: () => onPick(d)
    },
    h('span', { class: 'cal-num' }, String(dd)),
    v && v.n ? h('span', { class: 'cal-mark' }, compact ? '●' : (v.amt ? shortAmount(v.amt) : v.n + '件')) : null));
  }
  return h('div', { class: 'cal' + (compact ? ' compact' : '') },
    WD.map((w, i) => h('span', { class: 'cal-wd' + (i === 0 ? ' sun' : i === 6 ? ' sat' : ''), 'aria-hidden': 'true' }, w)),
    cells);
}
