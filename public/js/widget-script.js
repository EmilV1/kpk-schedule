/**
 * Генератор готового JavaScript-скрипта для приложения Scriptable (iOS).
 */
export function buildScriptableCode({ origin, groupName, theme = 'dark' }) {
  const safeOrigin = String(origin || 'https://kpk-schedule.kpk-college.workers.dev').replace(/\/+$/, '');
  const safeGroup = String(groupName || '921-ИСиП').trim();
  const safeTheme = theme === 'light' || theme === 'glass' ? theme : 'dark';

  return `// Виджет расписания КПК для Scriptable (iOS)
// Создано на ${safeOrigin}
// Группу можно сменить здесь или в настройках виджета iOS -> Parameter

const GROUP = (args.widgetParameter || ${JSON.stringify(safeGroup)}).trim();
const THEME = ${JSON.stringify(safeTheme)}; // "dark", "light" или "glass" (прозрачная тема iOS)
const API_BASE = ${JSON.stringify(safeOrigin)};

const PALETTES = {
  dark: {
    bgTop: '#121828',
    bgBottom: '#1b1f3a',
    text: '#eef2fb',
    soft: '#c5cde0',
    muted: '#94a0b8',
    accent: '#7c7cff',
    accent2: '#a78bfa',
    success: '#34d399',
    warn: '#fbbf24',
    pillBg: '#1e2840',
    pillBorder: null,
    pillBorderAlpha: 1,
    track: '#25314d',
    trackAlpha: 1,
  },
  light: {
    bgTop: '#ffffff',
    bgBottom: '#eef0fb',
    text: '#101426',
    soft: '#3b4256',
    muted: '#697089',
    accent: '#4f46e5',
    accent2: '#8b5cf6',
    success: '#0f9f6e',
    warn: '#b45309',
    pillBg: '#ecedff',
    pillBorder: null,
    pillBorderAlpha: 1,
    track: '#dde2f0',
    trackAlpha: 1,
  },
  glass: {
    bgTop: null,
    bgBottom: null,
    text: '#ffffff',
    soft: '#f1f5f9',
    muted: '#e2e8f0',
    accent: '#ffffff',
    accent2: '#ffffff',
    success: '#ffffff',
    warn: '#ffffff',
    pillBg: null,
    pillBorder: '#ffffff',
    pillBorderAlpha: 0.65,
    track: '#ffffff',
    trackAlpha: 0.28,
  },
};

const p = PALETTES[THEME] || PALETTES.dark;
const isGlass = THEME === 'glass';

async function loadData() {
  const url = API_BASE + '/api/widget?group=' + encodeURIComponent(GROUP);
  const req = new Request(url);
  req.timeoutInterval = 12;
  return await req.loadJSON();
}

function drawProgressBar(progress, barColor) {
  const width = 620;
  const height = 22;
  const dc = new DrawContext();
  dc.size = new Size(width, height);
  dc.opaque = false;
  dc.respectScreenScale = true;

  const trackH = 8;
  const y = (height - trackH) / 2;

  const trackPath = new Path();
  trackPath.addRoundedRect(new Rect(0, y, width, trackH), 4, 4);
  dc.addPath(trackPath);
  dc.setFillColor(new Color(p.track, p.trackAlpha == null ? 1 : p.trackAlpha));
  dc.fillPath();

  const ratio = Math.max(0.03, Math.min(1, Number(progress || 0) / 100));
  const fillW = Math.max(12, Math.round(width * ratio));
  const fillPath = new Path();
  fillPath.addRoundedRect(new Rect(0, y, fillW, trackH), 4, 4);
  dc.addPath(fillPath);
  dc.setFillColor(new Color(barColor));
  dc.fillPath();

  // Светящаяся точка на конце полосы
  const cx = Math.min(width - 9, Math.max(9, fillW));
  dc.setFillColor(new Color(barColor, 0.32));
  dc.fillEllipse(new Rect(cx - 10, height / 2 - 10, 20, 20));
  dc.setFillColor(new Color(barColor));
  dc.fillEllipse(new Rect(cx - 6, height / 2 - 6, 12, 12));

  return dc.getImage();
}

function buildWidget(data) {
  const w = new ListWidget();
  if (isGlass) {
    w.backgroundColor = new Color('#000000', 0);
  } else {
    const grad = new LinearGradient();
    grad.colors = [new Color(p.bgTop), new Color(p.bgBottom)];
    grad.locations = [0, 1];
    grad.startPoint = new Point(0, 0);
    grad.endPoint = new Point(1, 1);
    w.backgroundGradient = grad;
  }
  w.setPadding(14, 16, 14, 16);
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);
  if (data.siteUrl) w.url = data.siteUrl;

  const statusColor =
    data.state === 'lesson' ? p.success : data.state === 'break' ? p.warn : p.accent;

  // Верхняя строка: точка + день недели | время урока
  const top = w.addStack();
  top.centerAlignContent();

  const dot = top.addText('●');
  dot.font = Font.boldSystemFont(9);
  dot.textColor = new Color(statusColor);
  top.addSpacer(6);

  const dayText = top.addText(data.weekday || 'РАСПИСАНИЕ');
  dayText.font = Font.boldSystemFont(11);
  dayText.textColor = new Color(p.soft);

  top.addSpacer();

  if (data.timeRange) {
    const timeText = top.addText(data.timeRange);
    timeText.font = Font.semiboldSystemFont(11);
    timeText.textColor = new Color(p.muted);
  } else if (data.group && data.group.name) {
    const gText = top.addText(data.group.name);
    gText.font = Font.semiboldSystemFont(11);
    gText.textColor = new Color(p.muted);
  }

  w.addSpacer(6);

  // Основная строка: предмет | кабинет
  const mid = w.addStack();
  mid.centerAlignContent();

  const subj = mid.addText(data.subject || 'Нет данных');
  subj.font = Font.boldSystemFont(20);
  subj.textColor = new Color(p.text);
  subj.lineLimit = 2;
  subj.minimumScaleFactor = 0.72;

  if (data.cabinet) {
    mid.addSpacer(8);
    const pill = mid.addStack();
    if (p.pillBg) {
      pill.backgroundColor = new Color(p.pillBg);
    } else {
      pill.borderWidth = 1.25;
      pill.borderColor = new Color(p.pillBorder || p.soft, p.pillBorderAlpha == null ? 0.65 : p.pillBorderAlpha);
    }
    pill.cornerRadius = 10;
    pill.setPadding(5, 9, 5, 9);
    const cab = pill.addText(data.cabinet);
    cab.font = Font.semiboldSystemFont(11);
    cab.textColor = new Color(p.soft);
    cab.lineLimit = 1;
  }

  w.addSpacer(8);

  // Строка таймера + прогресс-бар
  if (data.state === 'lesson' || data.state === 'break' || data.state === 'before') {
    const timerRow = w.addStack();
    timerRow.centerAlignContent();

    const lbl = timerRow.addText(data.label || 'До звонка');
    lbl.font = Font.mediumSystemFont(11);
    lbl.textColor = new Color(p.muted);

    timerRow.addSpacer();

    if (data.targetIso) {
      const target = new Date(data.targetIso);
      const count = timerRow.addDate(target);
      count.applyRelativeStyle();
      count.font = Font.boldSystemFont(13);
      count.textColor = new Color(statusColor);
    } else if (data.remainingMin != null) {
      const count = timerRow.addText(data.remainingMin + ' мин');
      count.font = Font.boldSystemFont(13);
      count.textColor = new Color(statusColor);
    }

    w.addSpacer(4);
    const img = drawProgressBar(data.progress || 0, statusColor);
    const barImg = w.addImage(img);
    barImg.imageSize = new Size(310, 11);
    barImg.resizable = true;
  } else {
    const statusText = w.addText(data.status || 'Хорошего дня!');
    statusText.font = Font.mediumSystemFont(12);
    statusText.textColor = new Color(p.muted);
  }

  w.addSpacer();

  // Нижняя строка: Далее — предмет | время
  if (data.next && data.next.subject) {
    const foot = w.addStack();
    foot.centerAlignContent();

    const nextLbl = foot.addText('Далее');
    nextLbl.font = Font.mediumSystemFont(11);
    nextLbl.textColor = new Color(p.muted);
    foot.addSpacer(6);

    const nextSubj = foot.addText(data.next.subject);
    nextSubj.font = Font.semiboldSystemFont(12);
    nextSubj.textColor = new Color(p.text);
    nextSubj.lineLimit = 1;

    foot.addSpacer();

    const rightLabel = data.next.dateLabel
      ? data.next.dateLabel + ' · ' + (data.next.time || '')
      : data.next.time || '';
    if (rightLabel) {
      const nt = foot.addText(rightLabel);
      nt.font = Font.mediumSystemFont(11);
      nt.textColor = new Color(p.muted);
    }
  }

  return w;
}

function buildErrorWidget(msg) {
  const w = new ListWidget();
  w.backgroundColor = isGlass ? new Color('#000000', 0) : new Color(p.bgTop);
  w.setPadding(16, 16, 16, 16);
  const title = w.addText('Расписание КПК');
  title.font = Font.boldSystemFont(15);
  title.textColor = new Color(p.text);
  w.addSpacer(6);
  const body = w.addText(msg);
  body.font = Font.regularSystemFont(12);
  body.textColor = new Color(p.muted);
  return w;
}

let widget;
try {
  const data = await loadData();
  if (data && data.error) {
    widget = buildErrorWidget(data.error);
  } else {
    widget = buildWidget(data);
  }
} catch (err) {
  widget = buildErrorWidget('Не удалось загрузить расписание. Проверьте интернет.');
}

if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  widget.presentMedium();
}
Script.complete();
`;
}
