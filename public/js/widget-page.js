const params = new URLSearchParams(location.search);
const group = (params.get('group') || '').trim();
const rawTheme = params.get('theme');
const theme = rawTheme === 'light' || rawTheme === 'glass' ? rawTheme : 'dark';
document.documentElement.setAttribute('data-theme', theme);

const root = document.getElementById('widget-root');
let latestData = null;

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pluralMin(n) {
  const m = Math.abs(n) % 100;
  const m1 = m % 10;
  if (m > 10 && m < 20) return 'минут';
  if (m1 > 1 && m1 < 5) return 'минуты';
  if (m1 === 1) return 'минута';
  return 'минут';
}

function render(data) {
  if (!data || data.error) {
    root.innerHTML = `<div class="widget-card__loading">${esc(data?.error || 'Не удалось загрузить расписание')}</div>`;
    return;
  }

  root.href = data.siteUrl || '/';
  const kind = data.state || 'none';
  const isLive = kind === 'lesson' || kind === 'break' || kind === 'before';

  let remainingText = '';
  let progress = Number(data.progress) || 0;
  if (data.targetIso) {
    const diffSec = Math.max(0, Math.round((Date.parse(data.targetIso) - Date.now()) / 1000));
    const mins = Math.max(1, Math.ceil(diffSec / 60));
    remainingText = diffSec <= 0 ? 'сейчас' : `${mins} ${pluralMin(mins)}`;
    if (data.startIso && data.targetIso) {
      const total = Math.max(1, Date.parse(data.targetIso) - Date.parse(data.startIso));
      const elapsed = Math.max(0, Math.min(total, Date.now() - Date.parse(data.startIso)));
      progress = Math.max(3, Math.min(100, (elapsed / total) * 100));
    }
  } else if (data.remainingMin != null) {
    remainingText = `${data.remainingMin} ${pluralMin(data.remainingMin)}`;
  }

  root.innerHTML = `
    <div>
      <div class="w-top">
        <span class="w-day">
          <span class="w-dot w-dot--${esc(kind)}"></span>
          ${esc(data.weekday || 'РАСПИСАНИЕ')}
        </span>
        <span class="w-time">${esc(data.timeRange || data.group?.name || '')}</span>
      </div>
      <div class="w-main">
        <div class="w-subject">${esc(data.subject || 'Нет данных')}</div>
        ${data.cabinet ? `<span class="w-cab">${esc(data.cabinet)}</span>` : ''}
      </div>
      ${
        isLive
          ? `<div class="w-progress-wrap">
               <div class="w-timer-row">
                 <span class="w-label">${esc(data.label || 'До звонка')}</span>
                 <span class="w-countdown w-countdown--${esc(kind)}">${esc(remainingText)}</span>
               </div>
               <div class="w-track">
                 <div class="w-fill w-fill--${esc(kind)}" style="width:${progress.toFixed(1)}%"></div>
               </div>
             </div>`
          : `<div class="w-status">${esc(data.status || 'Хорошего дня!')}</div>`
      }
    </div>
    ${
      data.next?.subject
        ? `<div class="w-foot">
             <div class="w-next">
               <span class="w-next__lbl">Далее</span>
               <span class="w-next__subj">${esc(data.next.subject)}</span>
             </div>
             <span class="w-next__time">${esc(
               data.next.dateLabel ? `${data.next.dateLabel} · ${data.next.time || ''}` : data.next.time || ''
             )}</span>
           </div>`
        : ''
    }
  `;
}

async function fetchWidget() {
  if (!group) {
    render({ error: 'Не указана группа (?group=...)' });
    return;
  }
  try {
    const res = await fetch(`/api/widget?group=${encodeURIComponent(group)}`, {
      headers: { accept: 'application/json' },
    });
    const data = await res.json();
    latestData = data;
    render(data);
  } catch {
    if (!latestData) render({ error: 'Нет соединения с сервером' });
  }
}

fetchWidget();
setInterval(() => {
  if (latestData) render(latestData);
}, 15_000);
setInterval(fetchWidget, 120_000);
