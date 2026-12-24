'use strict';

/**
 * Небольшой сервер без внешних зависимостей:
 *  - отдаёт статику из public/
 *  - проксирует расписание MSTimetable с кэшем
 *  - раз в несколько часов обновляет справочник преподавателей
 */

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const { API_ROOT, DATA_DIR, refreshAll } = require('./lib/scrape');

const ANALYTICS_FILE = path.join(DATA_DIR, 'analytics.json');
const DEFAULT_ADMIN_HASH = '58496f3c28516340014895f519986e64fbe20bf1f5a7760887059a5d844761a8';
const ALLOWED_ROUTES = new Set([
  'schedule',
  'teachers',
  'map',
  'buildings',
  'session',
  'attendance',
  'welcome',
  'teacher',
]);
const VISITOR_ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;

const ROOT = path.resolve(__dirname);
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4173);
const HOST =
  process.env.HOST ||
  (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const COLLEGE_TZ = 'Europe/Moscow';

const SCHEDULE_TTL_MS = 2 * 60 * 1000;
const TEACHERS_REFRESH_MS = 6 * 60 * 60 * 1000;
const CACHE_FILE = path.join(DATA_DIR, 'schedule-cache.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const scheduleCache = new Map(); // key -> { data, fetchedAt }
let cacheDirty = false;
let cacheSaveTimer = null;

/* ------------------------------------------------------------------ */
/* Данные                                                              */
/* ------------------------------------------------------------------ */

let bootstrapCache = null; // { meta, groups, teachers, mtimeMs }
let bootstrapPromise = null;

async function readBootstrap(force = false) {
  if (!force && bootstrapCache) return bootstrapCache;
  if (bootstrapPromise) return bootstrapPromise;
  bootstrapPromise = (async () => {
    const files = ['meta.json', 'groups.json', 'teachers.json'].map((name) =>
      path.join(DATA_DIR, name)
    );
    const [metaRaw, groupsRaw, teachersRaw] = await Promise.all(
      files.map((file) => fsp.readFile(file, 'utf8'))
    );
    const meta = JSON.parse(metaRaw);
    const groups = JSON.parse(groupsRaw);
    const teachers = JSON.parse(teachersRaw);
    const rooms = JSON.parse(
      await fsp.readFile(path.join(DATA_DIR, 'rooms.json'), 'utf8')
    );
    bootstrapCache = {
      meta,
      groups,
      teachers,
      rooms,
      mtimeMs: Date.now(),
    };
    return bootstrapCache;
  })();
  try {
    return await bootstrapPromise;
  } finally {
    bootstrapPromise = null;
  }
}

function invalidateBootstrap() {
  bootstrapCache = null;
}

/* ------------------------------------------------------------------ */
/* Кэш расписания                                                      */
/* ------------------------------------------------------------------ */

function cacheKey(kind, id, start, end) {
  return `${kind}:${id}:${start}:${end}`;
}

function rememberSchedule(key, data) {
  const entry = { data, fetchedAt: Date.now() };
  scheduleCache.set(key, entry);
  if (scheduleCache.size > 400) {
    const oldest = [...scheduleCache.entries()]
      .sort((a, b) => a[1].fetchedAt - b[1].fetchedAt)
      .slice(0, 100);
    for (const [k] of oldest) scheduleCache.delete(k);
  }
  cacheDirty = true;
  scheduleCacheSave();
}

function scheduleCacheSave() {
  if (cacheSaveTimer) return;
  cacheSaveTimer = setTimeout(async () => {
    cacheSaveTimer = null;
    if (!cacheDirty) return;
    cacheDirty = false;
    try {
      const snapshot = {};
      const entries = [...scheduleCache.entries()].sort((a, b) => b[1].fetchedAt - a[1].fetchedAt);
      for (const [key, value] of entries.slice(0, 150)) snapshot[key] = value;
      await fsp.mkdir(DATA_DIR, { recursive: true });
      const tmp = `${CACHE_FILE}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify({ savedAt: Date.now(), entries: snapshot }), 'utf8');
      await fsp.rename(tmp, CACHE_FILE);
    } catch (err) {
      console.warn('[server] Не удалось сохранить кэш расписания:', err.message);
    }
  }, 4000);
}

async function loadScheduleCache() {
  try {
    const raw = JSON.parse(await fsp.readFile(CACHE_FILE, 'utf8'));
    const entries = raw && raw.entries ? raw.entries : {};
    for (const [key, value] of Object.entries(entries)) {
      if (value && value.data && value.fetchedAt) scheduleCache.set(key, value);
    }
    if (scheduleCache.size) {
      console.log(`[server] Загружен кэш расписания: ${scheduleCache.size} записей`);
    }
  } catch {
    /* кэша ещё нет */
  }
}

/* ------------------------------------------------------------------ */
/* Запросы к MSTimetable                                               */
/* ------------------------------------------------------------------ */

async function fetchUpstream(pathname) {
  const url = API_ROOT + pathname;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          accept: 'application/json',
          'user-agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function getSchedule(kind, id, start, end, { fresh = false } = {}) {
  const key = cacheKey(kind, id, start, end);
  const cached = scheduleCache.get(key);
  const now = Date.now();

  if (!fresh && cached && now - cached.fetchedAt < SCHEDULE_TTL_MS) {
    return { ...cached.data, cached: true, fetchedAt: new Date(cached.fetchedAt).toISOString() };
  }

  try {
    const upstream = await fetchUpstream(
      `/${kind === 'teacher' ? 'teachers' : 'groups'}/${id}/lessons?startDate=${start}&endDate=${end}`
    );
    rememberSchedule(key, upstream);
    return { ...upstream, cached: false, fetchedAt: new Date().toISOString() };
  } catch (err) {
    if (cached) {
      console.warn(`[server] MSTimetable недоступен, отдаю кэш (${err.message})`);
      return {
        ...cached.data,
        cached: true,
        stale: true,
        fetchedAt: new Date(cached.fetchedAt).toISOString(),
        warning: 'Источник временно недоступен — показаны последние загруженные данные.',
      };
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* HTTP-утилиты                                                        */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload, { compress = true } = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  const headers = {
    'content-type': MIME['.json'],
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
  let out = body;
  if (compress && body.length > 1024 && /gzip/.test(res.req.headers['accept-encoding'] || '')) {
    out = zlib.gzipSync(body);
    headers['content-encoding'] = 'gzip';
  }
  headers['content-length'] = out.length;
  res.writeHead(status, headers);
  res.end(out);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function applyBaseHeaders(res) {
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('x-frame-options', 'SAMEORIGIN');
  res.setHeader(
    'content-security-policy',
    [
      "default-src 'self'",
      "img-src 'self' data: blob:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      "font-src 'self'",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'self'",
    ].join('; ')
  );
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value) {
  if (!DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function daysBetween(start, end) {
  return (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000;
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* API карты кабинетов                                                 */
/* ------------------------------------------------------------------ */

const roomsCache = new Map();
const MOSCOW_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: COLLEGE_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function moscowNow() {
  const parts = {};
  for (const part of MOSCOW_PARTS.formatToParts(new Date())) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const hours = Number(parts.hour) % 24;
  const minutes = Number(parts.minute);
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: hours * 60 + minutes,
    timeText: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`,
  };
}

function datePlusDays(date, days) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function normalizeCabinetName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]/g, '');
}

function roomLessonStart(lesson) {
  if (Number.isFinite(lesson.startTimeMin)) return lesson.startTimeMin;
  const [hours, minutes] = String(lesson.startTime || '0:0').split(':').map(Number);
  return hours * 60 + minutes;
}

function roomLessonEnd(lesson) {
  if (Number.isFinite(lesson.endTimeMin)) return lesson.endTimeMin;
  const [hours, minutes] = String(lesson.endTime || '0:0').split(':').map(Number);
  return hours * 60 + minutes;
}

function summarizeRoomLesson(lesson) {
  const groups = [];
  const groupSeen = new Set();
  for (const union of lesson.unionGroups || []) {
    const group = union.group;
    if (group && !groupSeen.has(group.id)) {
      groupSeen.add(group.id);
      groups.push({ id: group.id, name: group.name });
    }
  }
  const teachers = [];
  const teacherSeen = new Set();
  for (const teacher of lesson.teachers || []) {
    if (!teacherSeen.has(teacher.id)) {
      teacherSeen.add(teacher.id);
      teachers.push({ id: teacher.id, fio: teacher.fio });
    }
  }
  return {
    id: lesson.id,
    date: lesson.date,
    lessonNumber: lesson.lessonNumber,
    startTime: lesson.startTime,
    endTime: lesson.endTime,
    subject: lesson.subject ? lesson.subject.name : 'Урок',
    groups,
    teachers,
    replacement:
      lesson.replacementType && lesson.replacementType !== 'none' ? 'замена' : null,
  };
}

function buildRoomStatus(entry, now, date = now.date) {
  const isToday = date === now.date;
  const base = {
    cabinet: entry.room.cabinet || null,
    cabinetId: entry.cabinet ? entry.cabinet.id : null,
    status: 'no-data',
    date,
    isToday,
    current: [],
    next: null,
    lessons: [],
    note: entry.note || '',
  };
  if (!entry.room.cabinet || !entry.cabinet || !entry.lessons) return base;

  const lessons = entry.lessons.slice().sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return roomLessonStart(a) - roomLessonStart(b);
  });
  const dayLessons = lessons.filter((lesson) => lesson.date === date);
  if (!isToday) {
    return {
      ...base,
      status: dayLessons.length ? 'scheduled' : 'free',
      lessons: dayLessons.map(summarizeRoomLesson),
      note: dayLessons.length ? '' : 'На этот день уроков нет',
    };
  }

  const current = lessons.filter(
    (lesson) =>
      lesson.date === now.date &&
      roomLessonStart(lesson) <= now.minutes &&
      now.minutes < roomLessonEnd(lesson)
  );
  const upcoming = lessons.filter(
    (lesson) =>
      lesson.date > now.date ||
      (lesson.date === now.date && roomLessonStart(lesson) > now.minutes)
  );

  let next = null;
  if (current.length) {
    const maxEnd = Math.max(...current.map(roomLessonEnd));
    next =
      lessons.find(
        (lesson) =>
          lesson.date > now.date ||
          (lesson.date === now.date && roomLessonStart(lesson) >= maxEnd)
      ) || null;
  } else {
    next = upcoming[0] || null;
  }

  return {
    ...base,
    status: current.length ? 'busy' : 'free',
    current: current.map(summarizeRoomLesson),
    next: next ? summarizeRoomLesson(next) : null,
    lessons: dayLessons.map(summarizeRoomLesson),
    note: !next
      ? current.length
        ? 'На ближайшие дни уроков больше нет'
        : 'На ближайшие дни уроков нет'
      : '',
  };
}

async function handleRoomsApi(req, res, url) {
  if (req.method !== 'GET') return sendError(res, 405, 'Метод не поддерживается');
  const floor = Number(url.searchParams.get('floor') || 1);
  if (![1, 2, 3, 4].includes(floor)) {
    return sendError(res, 400, 'Некорректный этаж');
  }

  const now = moscowNow();
  const requestedDate = url.searchParams.get('date');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate || '') ? requestedDate : now.date;
  const isToday = date === now.date;
  const fresh = url.searchParams.get('fresh') === '1';
  const cacheKey = `${floor}:${date}`;
  const cached = roomsCache.get(cacheKey);
  if (!fresh && cached && Date.now() - cached.fetchedAt < SCHEDULE_TTL_MS) {
    return sendJson(res, 200, { ...cached.data, cached: true });
  }

  let config;
  try {
    config = JSON.parse(await fsp.readFile(path.join(DATA_DIR, 'rooms.json'), 'utf8'));
  } catch {
    return sendError(res, 503, 'Нет data/rooms.json');
  }
  const floorConfig = (config.floors || []).find((item) => Number(item.floor) === floor);
  if (!floorConfig) return sendError(res, 404, 'Этаж не найден');

  try {
    const cabinets = await fetchUpstream('/cabinets');
    const byName = new Map(
      (cabinets || []).map((cabinet) => [normalizeCabinetName(cabinet.name), cabinet])
    );
    const end = isToday ? datePlusDays(date, 3) : date;

    const entries = await Promise.all(
      floorConfig.rooms.map(async (room) => {
        if (!room.cabinet) {
          return { room, cabinet: null, lessons: null, note: 'Кабинет не используется в расписании' };
        }
        const cabinet = byName.get(normalizeCabinetName(room.cabinet));
        if (!cabinet) {
          return { room, cabinet: null, lessons: null, note: 'Кабинет не найден в расписании' };
        }
        try {
          const data = await fetchUpstream(
            `/cabinets/${cabinet.id}/lessons?startDate=${date}&endDate=${end}`
          );
          return { room, cabinet, lessons: data.lessons || [], note: '' };
        } catch {
          return { room, cabinet, lessons: null, note: 'Не удалось получить данные' };
        }
      })
    );

    const rooms = {};
    for (const entry of entries) rooms[entry.room.id] = buildRoomStatus(entry, now, date);
    const payload = {
      floor,
      building: config.building || '',
      date,
      isToday,
      now: now.timeText,
      updatedAt: new Date().toISOString(),
      rooms,
    };
    roomsCache.set(cacheKey, { data: payload, fetchedAt: Date.now() });
    return sendJson(res, 200, payload);
  } catch (err) {
    console.error('[server] rooms:', err);
    return sendError(res, 502, 'Не удалось получить данные кабинетов');
  }
}

function readJsonBody(req, limitBytes = 16384) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sha256HexLocal(str) {
  return crypto.createHash('sha256').update(String(str || '')).digest('hex');
}

function verifyAdminPasswordLocal(password) {
  if (!password) return false;
  const given = Buffer.from(sha256HexLocal(password), 'hex');
  const expectedHex = process.env.ADMIN_PASSWORD
    ? sha256HexLocal(process.env.ADMIN_PASSWORD)
    : DEFAULT_ADMIN_HASH;
  const expected = Buffer.from(expectedHex, 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

let analyticsState = null;

function loadAnalyticsLocal() {
  if (analyticsState) return analyticsState;
  try {
    const raw = JSON.parse(fs.readFileSync(ANALYTICS_FILE, 'utf8'));
    analyticsState = {
      visitors: raw.visitors && typeof raw.visitors === 'object' ? raw.visitors : {},
      dailyVisitors: raw.dailyVisitors && typeof raw.dailyVisitors === 'object' ? raw.dailyVisitors : {},
      dailyRoutes: raw.dailyRoutes && typeof raw.dailyRoutes === 'object' ? raw.dailyRoutes : {},
    };
  } catch {
    analyticsState = { visitors: {}, dailyVisitors: {}, dailyRoutes: {} };
  }
  return analyticsState;
}

async function saveAnalyticsLocal() {
  if (!analyticsState) return;
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    await fsp.writeFile(ANALYTICS_FILE, JSON.stringify(analyticsState), 'utf8');
  } catch (err) {
    console.error('[server] analytics save:', err);
  }
}

async function handleAnalyticsHitLocal(req, res) {
  if (req.method !== 'POST') return sendError(res, 405, 'Используйте POST');
  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendError(res, 400, 'Некорректный JSON');
  }

  const vid = String(body?.vid || '').trim();
  if (!VISITOR_ID_RE.test(vid)) return sendError(res, 400, 'Некорректный идентификатор');

  const rawRoute = String(body?.route || 'schedule').trim().toLowerCase();
  const route = ALLOWED_ROUTES.has(rawRoute) ? rawRoute : 'schedule';
  const rawDevice = String(body?.device || '').trim().toLowerCase();
  const device = rawDevice === 'mobile' || rawDevice === 'desktop' ? rawDevice : null;
  const rawTheme = String(body?.theme || '').trim().toLowerCase();
  const theme = rawTheme === 'dark' || rawTheme === 'light' ? rawTheme : null;
  const rawGroup = typeof body?.group === 'string' ? body.group.trim().slice(0, 40) : '';
  const group = rawGroup || null;

  const today = moscowNow().date;
  const nowIso = new Date().toISOString();
  const data = loadAnalyticsLocal();

  const existing = data.visitors[vid];
  if (existing) {
    existing.last_seen = nowIso;
    existing.last_date = today;
    if (group) existing.last_group = group;
    if (device) existing.device = device;
    if (theme) existing.theme = theme;
    existing.visits = (existing.visits || 0) + 1;
  } else {
    data.visitors[vid] = {
      vid,
      first_seen: nowIso,
      first_date: today,
      last_seen: nowIso,
      last_date: today,
      last_group: group,
      device,
      theme,
      visits: 1,
    };
  }

  if (!data.dailyVisitors[today]) data.dailyVisitors[today] = {};
  data.dailyVisitors[today][vid] = (data.dailyVisitors[today][vid] || 0) + 1;

  if (!data.dailyRoutes[today]) data.dailyRoutes[today] = {};
  data.dailyRoutes[today][route] = (data.dailyRoutes[today][route] || 0) + 1;

  await saveAnalyticsLocal();
  return sendJson(res, 200, { ok: true });
}

async function handleAdminStatsLocal(req, res) {
  if (req.method !== 'POST') return sendError(res, 405, 'Используйте POST');
  let body = {};
  try {
    body = await readJsonBody(req);
  } catch {
    /* allow bearer header fallback */
  }
  const auth = req.headers.authorization || '';
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const password = typeof body?.password === 'string' && body.password ? body.password : bearer;

  if (!verifyAdminPasswordLocal(password)) {
    return sendError(res, 401, 'Неверный пароль');
  }

  const data = loadAnalyticsLocal();
  const today = moscowNow().date;
  const onlineSince = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const weekStart = datePlusDays(today, -6);
  const monthStart = datePlusDays(today, -29);

  const visitorsList = Object.values(data.visitors);
  const totalUnique = visitorsList.length;
  const newToday = visitorsList.filter((v) => v.first_date === today).length;
  const onlineNow = visitorsList.filter((v) => v.last_seen >= onlineSince).length;

  const todayMap = data.dailyVisitors[today] || {};
  const todayUnique = Object.keys(todayMap).length;
  const todayHits = Object.values(todayMap).reduce((sum, n) => sum + (Number(n) || 0), 0);

  const weekSet = new Set();
  const monthSet = new Set();
  for (const [day, map] of Object.entries(data.dailyVisitors)) {
    if (day >= monthStart) {
      for (const vid of Object.keys(map)) {
        monthSet.add(vid);
        if (day >= weekStart) weekSet.add(vid);
      }
    }
  }

  const dailySeries = [];
  for (let i = 13; i >= 0; i--) {
    const day = datePlusDays(today, -i);
    const map = data.dailyVisitors[day] || {};
    const hits = Object.values(map).reduce((sum, n) => sum + (Number(n) || 0), 0);
    dailySeries.push({ day, unique: Object.keys(map).length, hits });
  }

  const groupCounts = {};
  const devices = { mobile: 0, desktop: 0 };
  const themes = { dark: 0, light: 0 };
  for (const v of visitorsList) {
    if (v.last_group) groupCounts[v.last_group] = (groupCounts[v.last_group] || 0) + 1;
    if (v.device === 'mobile' || v.device === 'desktop') devices[v.device]++;
    if (v.theme === 'dark' || v.theme === 'light') themes[v.theme]++;
  }
  const topGroups = Object.entries(groupCounts)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const routeCounts = {};
  for (const [day, map] of Object.entries(data.dailyRoutes)) {
    if (day >= monthStart) {
      for (const [route, hits] of Object.entries(map)) {
        routeCounts[route] = (routeCounts[route] || 0) + (Number(hits) || 0);
      }
    }
  }
  const routes = Object.entries(routeCounts)
    .map(([route, hits]) => ({ route, hits }))
    .sort((a, b) => b.hits - a.hits);

  return sendJson(res, 200, {
    totalUnique,
    todayUnique,
    todayHits,
    newToday,
    returningToday: Math.max(0, todayUnique - newToday),
    onlineNow,
    weekUnique: weekSet.size,
    monthUnique: monthSet.size,
    dailySeries,
    topGroups,
    routes,
    devices,
    themes,
    storage: 'local-file',
    updatedAt: new Date().toISOString(),
  });
}

const WIDGET_WEEKDAYS = [
  'ВОСКРЕСЕНЬЕ',
  'ПОНЕДЕЛЬНИК',
  'ВТОРНИК',
  'СРЕДА',
  'ЧЕТВЕРГ',
  'ПЯТНИЦА',
  'СУББОТА',
];

function widgetTimeMin(value, fallback) {
  if (typeof fallback === 'number' && Number.isFinite(fallback)) return fallback;
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
}

function widgetMoscowIso(dateKey, totalMinutes) {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${dateKey}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+03:00`;
}

function widgetShortDateRu(dateKey) {
  const dt = new Date(`${dateKey}T12:00:00Z`);
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  })
    .format(dt)
    .replace('.', '');
}

async function handleWidgetLocal(req, res, url) {
  res.setHeader('access-control-allow-origin', '*');
  const query = (url.searchParams.get('group') || '').trim();
  if (!query) return sendError(res, 400, 'Не указана группа');

  let bootstrap;
  try {
    bootstrap = await readBootstrap();
  } catch {
    return sendError(res, 503, 'Данные не найдены');
  }
  const qLower = query.toLowerCase();
  const group = (bootstrap.groups || []).find(
    (g) => String(g.name || '').toLowerCase() === qLower || String(g.id) === query
  );
  if (!group) return sendError(res, 404, `Группа «${query}» не найдена`);

  const now = moscowNow();
  const today = now.date;
  const nowMin = now.minutes;
  const end = datePlusDays(today, 6);
  const origin = `http://${req.headers.host || `127.0.0.1:${PORT}`}`;

  let data;
  try {
    data = await getSchedule('group', group.id, today, end);
  } catch {
    return sendError(res, 502, 'Источник расписания недоступен');
  }
  const lessons = data.lessons || [];
  const weekdayIdx = new Date(`${today}T12:00:00Z`).getUTCDay();
  const weekday = WIDGET_WEEKDAYS[weekdayIdx] || 'СЕГОДНЯ';
  const siteUrl = `${origin}/#/group/${encodeURIComponent(group.name)}`;

  const todayLessons = lessons
    .filter((l) => l.date === today)
    .slice()
    .sort((a, b) => widgetTimeMin(a.startTime, a.startTimeMin) - widgetTimeMin(b.startTime, b.startTimeMin));

  const formatNext = (lesson, dateLabel = '') =>
    lesson
      ? {
          subject: lesson.subject?.name || 'Урок',
          time: lesson.startTime || '',
          cabinet: lesson.cabinet?.name || '',
          dateLabel,
        }
      : null;

  const findNextFutureLesson = () => {
    const future = lessons
      .filter((l) => l.date > today)
      .slice()
      .sort((a, b) => {
        const cmp = String(a.date || '').localeCompare(String(b.date || ''));
        if (cmp !== 0) return cmp;
        return widgetTimeMin(a.startTime, a.startTimeMin) - widgetTimeMin(b.startTime, b.startTimeMin);
      });
    if (!future.length) return null;
    const label = future[0].date === datePlusDays(today, 1) ? 'Завтра' : widgetShortDateRu(future[0].date);
    return formatNext(future[0], label);
  };

  const slots = [];
  for (const lesson of todayLessons) {
    const start = widgetTimeMin(lesson.startTime, lesson.startTimeMin);
    const endMin = widgetTimeMin(lesson.endTime, lesson.endTimeMin);
    const last = slots[slots.length - 1];
    if (last && last.start === start) {
      last.end = Math.max(last.end, endMin);
      last.items.push(lesson);
    } else {
      slots.push({ start, end: endMin, items: [lesson] });
    }
  }

  const curIdx = slots.findIndex((s) => nowMin >= s.start && nowMin < s.end);
  if (curIdx >= 0) {
    const cur = slots[curIdx];
    const primary = cur.items[0];
    const nextSlot = slots[curIdx + 1];
    const total = Math.max(1, cur.end - cur.start);
    const progress = Math.max(3, Math.min(100, ((nowMin - cur.start) / total) * 100));
    return sendJson(res, 200, {
      group: { id: group.id, name: group.name },
      weekday,
      state: 'lesson',
      status: 'Идёт урок',
      timeRange: `${primary.startTime || ''} – ${primary.endTime || ''}`.trim(),
      subject: primary.subject?.name || 'Урок',
      cabinet: primary.cabinet?.name || '',
      label: 'До звонка',
      remainingMin: Math.max(1, cur.end - nowMin),
      startIso: widgetMoscowIso(today, cur.start),
      targetIso: widgetMoscowIso(today, cur.end),
      progress: Math.round(progress),
      next: nextSlot ? formatNext(nextSlot.items[0]) : findNextFutureLesson(),
      siteUrl,
      updatedAt: new Date().toISOString(),
    });
  }

  const upIdx = slots.findIndex((s) => s.start > nowMin);
  if (upIdx > 0) {
    const prev = slots[upIdx - 1];
    const next = slots[upIdx];
    const nextLesson = next.items[0];
    const afterSlot = slots[upIdx + 1];
    const total = Math.max(1, next.start - prev.end);
    const progress = Math.max(3, Math.min(100, ((nowMin - prev.end) / total) * 100));
    return sendJson(res, 200, {
      group: { id: group.id, name: group.name },
      weekday,
      state: 'break',
      status: 'Перемена',
      timeRange: `${nextLesson.startTime || ''} – ${nextLesson.endTime || ''}`.trim(),
      subject: nextLesson.subject?.name || 'Следующий урок',
      cabinet: nextLesson.cabinet?.name || '',
      label: 'До начала',
      remainingMin: Math.max(1, next.start - nowMin),
      startIso: widgetMoscowIso(today, prev.end),
      targetIso: widgetMoscowIso(today, next.start),
      progress: Math.round(progress),
      next: afterSlot ? formatNext(afterSlot.items[0]) : findNextFutureLesson(),
      siteUrl,
      updatedAt: new Date().toISOString(),
    });
  }

  if (upIdx === 0) {
    const first = slots[0];
    const firstLesson = first.items[0];
    const afterSlot = slots[1];
    return sendJson(res, 200, {
      group: { id: group.id, name: group.name },
      weekday,
      state: 'before',
      status: 'Скоро начало',
      timeRange: `${firstLesson.startTime || ''} – ${firstLesson.endTime || ''}`.trim(),
      subject: firstLesson.subject?.name || 'Первый урок',
      cabinet: firstLesson.cabinet?.name || '',
      label: 'До начала',
      remainingMin: Math.max(1, first.start - nowMin),
      startIso: widgetMoscowIso(today, Math.max(0, first.start - 60)),
      targetIso: widgetMoscowIso(today, first.start),
      progress: Math.max(3, Math.min(98, ((60 - (first.start - nowMin)) / 60) * 100)),
      next: afterSlot ? formatNext(afterSlot.items[0]) : findNextFutureLesson(),
      siteUrl,
      updatedAt: new Date().toISOString(),
    });
  }

  if (slots.length > 0) {
    return sendJson(res, 200, {
      group: { id: group.id, name: group.name },
      weekday,
      state: 'after',
      status: 'Хорошего вечера!',
      timeRange: '',
      subject: 'Занятия закончились',
      cabinet: '',
      label: '',
      remainingMin: null,
      startIso: null,
      targetIso: null,
      progress: 100,
      next: findNextFutureLesson(),
      siteUrl,
      updatedAt: new Date().toISOString(),
    });
  }

  return sendJson(res, 200, {
    group: { id: group.id, name: group.name },
    weekday,
    state: 'none',
    status: weekdayIdx === 0 || weekdayIdx === 6 ? 'Сегодня выходной' : 'Сегодня занятий нет',
    timeRange: '',
    subject: weekdayIdx === 0 || weekdayIdx === 6 ? 'Выходной' : 'Занятий нет',
    cabinet: '',
    label: '',
    remainingMin: null,
    startIso: null,
    targetIso: null,
    progress: 0,
    next: findNextFutureLesson(),
    siteUrl,
    updatedAt: new Date().toISOString(),
  });
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;

  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, uptime: process.uptime() });
  }

  if (pathname === '/api/bootstrap') {
    try {
      const data = await readBootstrap();
      return sendJson(res, 200, {
        ...data,
        serverTime: new Date().toISOString(),
        timezone: COLLEGE_TZ,
      });
    } catch (err) {
      console.error('[server] bootstrap:', err);
      return sendError(res, 503, 'Данные ещё не собраны. Запустите: node lib/scrape.js');
    }
  }

  if (pathname === '/api/refresh') {
    if (req.method !== 'POST') return sendError(res, 405, 'Используйте POST');
    const origin = req.headers.origin;
    if (origin) {
      const allowed = [`http://${req.headers.host}`, `https://${req.headers.host}`];
      if (!allowed.includes(origin)) return sendError(res, 403, 'Доступ запрещён');
    }
    if (refreshing) return sendJson(res, 409, { error: 'Обновление уже выполняется' });
    if (Date.now() - lastManualRefresh < 30_000) {
      try {
        const data = await readBootstrap();
        return sendJson(res, 200, { ...data.meta, skipped: true });
      } catch {
        return sendError(res, 503, 'Данные ещё не собраны');
      }
    }
    lastManualRefresh = Date.now();
    try {
      const result = await runManualRefresh();
      return sendJson(res, 200, result.meta);
    } catch (err) {
      console.error('[server] refresh:', err);
      return sendError(res, 502, 'Не удалось обновить данные с сайтов');
    }
  }

  if (pathname === '/api/rooms') {
    return await handleRoomsApi(req, res, url);
  }

  if (pathname === '/api/analytics/hit') {
    return await handleAnalyticsHitLocal(req, res);
  }

  if (pathname === '/api/admin/stats') {
    return await handleAdminStatsLocal(req, res);
  }

  if (pathname === '/api/widget') {
    return await handleWidgetLocal(req, res, url);
  }

  if (pathname === '/api/schedule' || pathname === '/api/teacher-schedule') {    const kind = pathname === '/api/teacher-schedule' ? 'teacher' : 'group';
    const id = Number(url.searchParams.get('id'));
    const start = url.searchParams.get('start') || '';
    const end = url.searchParams.get('end') || '';
    const fresh = url.searchParams.get('fresh') === '1';

    if (!Number.isInteger(id) || id <= 0 || id > 1_000_000) {
      return sendError(res, 400, 'Некорректный идентификатор');
    }
    if (!isValidDate(start) || !isValidDate(end)) {
      return sendError(res, 400, 'Некорректные даты');
    }
    const span = daysBetween(start, end);
    if (span < 0 || span > 31) {
      return sendError(res, 400, 'Диапазон дат должен быть от 0 до 31 дня');
    }

    // Для недели нормализуем к понедельник–воскресенье.
    try {
      const data = await getSchedule(kind, id, start, end, { fresh });
      return sendJson(res, 200, { ...data, serverTime: new Date().toISOString() });
    } catch (err) {
      console.error('[server] schedule:', err);
      return sendError(res, 502, 'Не удалось получить расписание с site.mstimetables.ru');
    }
  }

  return sendError(res, 404, 'Не найдено');
}

/* ------------------------------------------------------------------ */
/* Статика                                                             */
/* ------------------------------------------------------------------ */

const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg', '.txt', '.webmanifest']);

async function serveStatic(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return sendError(res, 400, 'Некорректный путь');
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  if (pathname === '/index.html') pathname = '/index.html';

  const filePath = path.join(PUBLIC_DIR, pathname);
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    return sendError(res, 403, 'Доступ запрещён');
  }

  let stat;
  try {
    stat = await fsp.stat(resolved);
    if (!stat.isFile()) throw new Error('not a file');
  } catch {
    return sendError(res, 404, 'Файл не найден');
  }

  const ext = path.extname(resolved).toLowerCase();
  const etag = `W/"${stat.size}-${stat.mtimeMs.toString(36)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag });
    return res.end();
  }

  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    etag,
    'x-content-type-options': 'nosniff',
    'cache-control':
      ext === '.html' || ext === '.css' || ext === '.js' || ext === '.webmanifest'
        ? 'no-cache'
        : ext === '.woff2' || ext === '.jpg' || ext === '.jpeg' || ext === '.png'
          ? 'public, max-age=86400'
          : 'public, max-age=3600',
  };

  let body = await fsp.readFile(resolved);
  if (
    COMPRESSIBLE.has(ext) &&
    body.length > 1024 &&
    /gzip/.test(req.headers['accept-encoding'] || '')
  ) {
    body = zlib.gzipSync(body);
    headers['content-encoding'] = 'gzip';
    headers.vary = 'accept-encoding';
  }
  headers['content-length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/* ------------------------------------------------------------------ */
/* Сервер                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  try {
    applyBaseHeaders(res);
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const allowedPost =
        req.method === 'POST' &&
        (url.pathname === '/api/refresh' ||
          url.pathname === '/api/analytics/hit' ||
          url.pathname === '/api/admin/stats');
      if (!allowedPost) return sendError(res, 405, 'Метод не поддерживается');
    }

    if (url.pathname.startsWith('/api/')) {
      return await handleApi(req, res, url);
    }
    return await serveStatic(req, res, url);
  } catch (err) {
    console.error('[server] Необработанная ошибка:', err);
    if (!res.headersSent) sendError(res, 500, 'Внутренняя ошибка сервера');
    else res.end();
  }
});

/* ------------------------------------------------------------------ */
/* Фоновое обновление                                                  */
/* ------------------------------------------------------------------ */

let refreshing = false;
let lastManualRefresh = 0;

async function runManualRefresh() {
  refreshing = true;
  const started = Date.now();
  try {
    const result = await refreshAll({ quiet: true });
    invalidateBootstrap();
    console.log(
      `[server] Ручное обновление за ${((Date.now() - started) / 1000).toFixed(1)} с: ` +
        `${result.meta.counts.teachers} преподавателей, ${result.meta.counts.photos} фото`
    );
    return result;
  } finally {
    refreshing = false;
  }
}
async function backgroundRefresh(reason) {
  if (refreshing) return;
  refreshing = true;
  const started = Date.now();
  console.log(`[server] Обновляю данные (${reason})…`);
  try {
    const result = await refreshAll({ quiet: true });
    invalidateBootstrap();
    console.log(
      `[server] Данные обновлены за ${((Date.now() - started) / 1000).toFixed(1)} с: ` +
        `${result.meta.counts.teachers} преподавателей, ${result.meta.counts.photos} фото`
    );
  } catch (err) {
    console.error('[server] Не удалось обновить данные:', err.message);
  } finally {
    refreshing = false;
  }
}

async function dataAgeHours() {
  try {
    const meta = JSON.parse(await fsp.readFile(path.join(DATA_DIR, 'meta.json'), 'utf8'));
    return (Date.now() - Date.parse(meta.updatedAt)) / 3600000;
  } catch {
    return Infinity;
  }
}

async function start() {
  await loadScheduleCache();

  try {
    await readBootstrap();
  } catch {
    console.log('[server] Нет собранных данных, запускаю первичный сбор…');
    await backgroundRefresh('первый запуск');
  }

  const age = await dataAgeHours();
  if (age > 12) {
    setTimeout(() => backgroundRefresh('данные устарели'), 1500);
  }

  setInterval(() => backgroundRefresh('плановое обновление'), TEACHERS_REFRESH_MS).unref();

  server.listen(PORT, HOST, () => {
    console.log(`\n  Расписание КПК → http://${HOST}:${PORT}\n`);
  });
}

if (require.main === module) {
  start().catch((err) => {
    console.error('[server] Не удалось запустить:', err);
    process.exit(1);
  });
}

module.exports = { server, start };
