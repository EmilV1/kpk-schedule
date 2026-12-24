/**
 * Cloudflare Worker для сайта расписания КПК.
 *
 * Статика (HTML, CSS, JS, фото, шрифты) отдаётся через Workers Assets.
 * Worker обслуживает только /api/*:
 *   - /api/bootstrap       — готовый JSON из public/data/bootstrap.json
 *   - /api/schedule        — прокси к MSTimetable с кэшем 2 минуты
 *   - /api/teacher-schedule— то же для преподавателя
 *   - /api/refresh         — сброс кэша расписания (данные преподавателей обновляет GitHub Action)
 */

const PUBLICATION_ID = '01a058c16a6e7b1a8b8ae632e9e51329';
const API_ROOT = `https://site.mstimetables.ru/api/publications/${PUBLICATION_ID}`;
const CACHE_SECONDS = 120;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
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
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    try {
      if (url.pathname === '/api/health') {
        return json({
          ok: true,
          runtime: 'cloudflare-workers',
          time: new Date().toISOString(),
        });
      }

      if (url.pathname === '/api/bootstrap') {
        return await handleBootstrap(request, env);
      }

      if (url.pathname === '/api/schedule' || url.pathname === '/api/teacher-schedule') {
        return await handleLessons(request, env, ctx);
      }

      if (url.pathname === '/api/refresh') {
        return await handleRefresh(request, env);
      }

      if (url.pathname === '/api/rooms') {
        return await handleRooms(request, env, ctx);
      }

      if (url.pathname === '/api/widget') {
        return await handleWidget(request, env, ctx);
      }

      if (url.pathname === '/api/analytics/hit') {
        return await handleAnalyticsHit(request, env);
      }

      if (url.pathname === '/api/admin/stats') {
        return await handleAdminStats(request, env);
      }

      if (url.pathname.startsWith('/api/')) {
        return json({ error: 'Не найдено' }, 404);
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error('worker error', err);
      return json({ error: 'Внутренняя ошибка сервера' }, 500);
    }
  },
};

function json(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

async function handleBootstrap(request, env) {
  const assetUrl = new URL('/data/bootstrap.json', request.url);
  const asset = await env.ASSETS.fetch(
    new Request(assetUrl.toString(), {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
  );

  if (!asset.ok) {
    return json(
      { error: 'Данные ещё не собраны. Выполните npm run build:worker.' },
      503
    );
  }

  const body = await asset.text();
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=60',
      'x-content-type-options': 'nosniff',
    },
  });
}

function isValidDate(value) {
  if (!DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

async function handleLessons(request, env, ctx) {
  if (request.method !== 'GET') {
    return json({ error: 'Метод не поддерживается' }, 405);
  }

  const url = new URL(request.url);
  const isTeacher = url.pathname === '/api/teacher-schedule';
  const id = Number(url.searchParams.get('id'));
  const start = url.searchParams.get('start') || '';
  const end = url.searchParams.get('end') || '';
  const fresh = url.searchParams.get('fresh') === '1';

  if (!Number.isInteger(id) || id <= 0 || id > 1_000_000) {
    return json({ error: 'Некорректный идентификатор' }, 400);
  }
  if (!isValidDate(start) || !isValidDate(end)) {
    return json({ error: 'Некорректные даты' }, 400);
  }

  const span =
    (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000;
  if (span < 0 || span > 31) {
    return json({ error: 'Диапазон дат должен быть от 0 до 31 дня' }, 400);
  }

  const kind = isTeacher ? 'teachers' : 'groups';
  const cache = caches.default;
  const cacheUrl = new URL(request.url);
  cacheUrl.search = `?id=${id}&start=${start}&end=${end}`;
  const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });

  if (fresh) {
    await cache.delete(cacheKey);
  } else {
    const cached = await cache.match(cacheKey);
    if (cached) {
      try {
        const data = await cached.json();
        return json(
          { ...data, cached: true },
          200,
          { 'cache-control': `public, max-age=${CACHE_SECONDS}` }
        );
      } catch {
        /* повреждённый кэш — идём в источник */
      }
    }
  }

  const upstreamUrl =
    `${API_ROOT}/${kind}/${id}/lessons` +
    `?startDate=${encodeURIComponent(start)}&endDate=${encodeURIComponent(end)}`;

  let upstream;
  try {
    upstream = await fetch(upstreamUrl, {
      headers: {
        accept: 'application/json',
        'accept-language': 'ru-RU,ru;q=0.9,en;q=0.8',
        'user-agent': USER_AGENT,
        referer: 'https://site.mstimetables.ru/',
      },
      cf: { cacheTtl: 60, cacheEverything: true },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    return json({ error: 'Источник расписания недоступен' }, 502);
  }

  if (!upstream.ok) {
    return json(
      { error: `Источник расписания вернул ${upstream.status}` },
      502
    );
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    return json({ error: 'Источник вернул некорректный JSON' }, 502);
  }

  const payload = { ...data, cached: false, fetchedAt: new Date().toISOString() };
  const response = json(payload, 200, {
    'cache-control': `public, max-age=${CACHE_SECONDS}, s-maxage=${CACHE_SECONDS}`,
  });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}

async function handleRefresh(request, env) {
  if (request.method !== 'POST') {
    return json({ error: 'Используйте POST' }, 405);
  }

  const assetUrl = new URL('/data/bootstrap.json', request.url);
  const asset = await env.ASSETS.fetch(
    new Request(assetUrl.toString(), {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
  );

  if (!asset.ok) {
    return json({ error: 'Данные ещё не собраны' }, 503);
  }

  let data;
  try {
    data = await asset.json();
  } catch {
    return json({ error: 'Некорректный bootstrap.json' }, 500);
  }

  return json({
    ...(data.meta || {}),
    refreshedAt: new Date().toISOString(),
    note: 'Расписание запрашивается заново. Данные преподавателей обновляются GitHub Action.',
  });
}

/* ------------------------------------------------------------------ */
/* Карта кабинетов                                                     */
/* ------------------------------------------------------------------ */

async function handleRooms(request, env, ctx) {
  if (request.method !== 'GET') {
    return json({ error: 'Метод не поддерживается' }, 405);
  }

  const url = new URL(request.url);
  const floor = Number(url.searchParams.get('floor') || 1);
  if (![1, 2, 3, 4].includes(floor)) {
    return json({ error: 'Некорректный этаж' }, 400);
  }

  const now = collegeNowParts();
  const requestedDate = url.searchParams.get('date');
  const date = DATE_RE.test(requestedDate || '') ? requestedDate : now.date;
  const isToday = date === now.date;
  const end = isToday ? addDays(date, 3) : date;
  const fresh = url.searchParams.get('fresh') === '1';
  const cache = caches.default;
  const cacheUrl = new URL(request.url);
  cacheUrl.search = `?floor=${floor}&date=${date}&v=3`;
  const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });

  if (fresh) {
    await cache.delete(cacheKey);
  } else {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const config = await loadRoomConfig(env, request.url);
  const floorConfig = (config.floors || []).find((item) => Number(item.floor) === floor);
  if (!floorConfig) {
    return json({ error: 'Этаж не найден' }, 404);
  }

  let cabinets;
  try {
    cabinets = await fetchCabinets();
  } catch {
    return json({ error: 'Не удалось получить список кабинетов' }, 502);
  }

  const byName = new Map(
    cabinets.map((cabinet) => [normalizeCabinetName(cabinet.name), cabinet])
  );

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
        const data = await fetchCabinetLessons(cabinet.id, date, end);
        return { room, cabinet, lessons: data.lessons || [], note: '' };
      } catch {
        return { room, cabinet, lessons: null, note: 'Не удалось получить данные' };
      }
    })
  );

  const rooms = {};
  for (const entry of entries) {
    rooms[entry.room.id] = buildRoomStatus(entry, now, date);
  }

  const payload = {
    floor,
    building: config.building || '',
    date,
    isToday,
    now: now.timeText,
    updatedAt: new Date().toISOString(),
    rooms,
  };
  const response = json(payload, 200, {
    'cache-control': `public, max-age=${CACHE_SECONDS}`,
  });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}

async function loadRoomConfig(env, baseUrl) {
  const assetUrl = new URL('/data/rooms.json', baseUrl);
  const asset = await env.ASSETS.fetch(
    new Request(assetUrl.toString(), {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
  );
  if (!asset.ok) throw new Error('rooms.json не найден');
  return asset.json();
}

async function fetchCabinets() {
  const response = await fetch(`${API_ROOT}/cabinets`, {
    headers: {
      accept: 'application/json',
      'user-agent': USER_AGENT,
      referer: 'https://site.mstimetables.ru/',
    },
    cf: { cacheTtl: 3600, cacheEverything: true },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`cabinets HTTP ${response.status}`);
  const data = await response.json();
  return Array.isArray(data) ? data : [];
}

async function fetchCabinetLessons(cabinetId, start, end) {
  const response = await fetch(
    `${API_ROOT}/cabinets/${cabinetId}/lessons` +
      `?startDate=${encodeURIComponent(start)}&endDate=${encodeURIComponent(end)}`,
    {
      headers: {
        accept: 'application/json',
        'user-agent': USER_AGENT,
        referer: 'https://site.mstimetables.ru/',
      },
      cf: { cacheTtl: 60, cacheEverything: true },
      signal: AbortSignal.timeout(15000),
    }
  );
  if (!response.ok) throw new Error(`cabinet lessons HTTP ${response.status}`);
  return response.json();
}

function normalizeCabinetName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]/g, '');
}

function collegeNowParts() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = {};
  for (const part of formatter.formatToParts(new Date())) {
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

function addDays(date, days) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function lessonStart(lesson) {
  return Number.isFinite(lesson.startTimeMin)
    ? lesson.startTimeMin
    : Number(String(lesson.startTime || '0:0').split(':')[0]) * 60 +
        Number(String(lesson.startTime || '0:0').split(':')[1]);
}

function lessonEnd(lesson) {
  return Number.isFinite(lesson.endTimeMin)
    ? lesson.endTimeMin
    : Number(String(lesson.endTime || '0:0').split(':')[0]) * 60 +
        Number(String(lesson.endTime || '0:0').split(':')[1]);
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

  if (!entry.room.cabinet || !entry.cabinet || !entry.lessons) {
    return base;
  }

  const lessons = entry.lessons.slice().sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return lessonStart(a) - lessonStart(b);
  });

  const dayLessons = lessons.filter((lesson) => lesson.date === date);
  if (!isToday) {
    return {
      ...base,
      status: dayLessons.length ? 'scheduled' : 'free',
      lessons: dayLessons.map(summarizeLesson),
      note: dayLessons.length ? '' : 'На этот день уроков нет',
    };
  }

  const current = lessons.filter(
    (lesson) =>
      lesson.date === now.date &&
      lessonStart(lesson) <= now.minutes &&
      now.minutes < lessonEnd(lesson)
  );

  const upcoming = lessons.filter(
    (lesson) =>
      lesson.date > now.date ||
      (lesson.date === now.date && lessonStart(lesson) > now.minutes)
  );

  let next = null;
  if (current.length) {
    const maxEnd = Math.max(...current.map(lessonEnd));
    next =
      lessons.find(
        (lesson) =>
          lesson.date > now.date ||
          (lesson.date === now.date && lessonStart(lesson) >= maxEnd)
      ) || null;
  } else {
    next = upcoming[0] || null;
  }

  return {
    ...base,
    status: current.length ? 'busy' : 'free',
    current: current.map(summarizeLesson),
    next: next ? summarizeLesson(next) : null,
    lessons: dayLessons.map(summarizeLesson),
    note: !next
      ? current.length
        ? 'На ближайшие дни уроков больше нет'
        : 'На ближайшие дни уроков нет'
      : '',
  };
}

function summarizeLesson(lesson) {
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

/* ------------------------------------------------------------------ */
/* Аналитика и админ-панель                                            */
/* ------------------------------------------------------------------ */

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(String(str || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqualStr(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyAdminPassword(password, env) {
  if (!password) return false;
  const given = await sha256Hex(password);
  const expected = env?.ADMIN_PASSWORD ? await sha256Hex(env.ADMIN_PASSWORD) : DEFAULT_ADMIN_HASH;
  return timingSafeEqualStr(given, expected);
}

async function handleAnalyticsHit(request, env) {
  if (request.method !== 'POST') {
    return json({ error: 'Используйте POST' }, 405);
  }
  if (!env?.DB) {
    return json({ ok: true, skipped: true });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Некорректный JSON' }, 400);
  }

  const vid = String(body?.vid || '').trim();
  if (!VISITOR_ID_RE.test(vid)) {
    return json({ error: 'Некорректный идентификатор' }, 400);
  }

  const rawRoute = String(body?.route || 'schedule').trim().toLowerCase();
  const route = ALLOWED_ROUTES.has(rawRoute) ? rawRoute : 'schedule';
  const rawDevice = String(body?.device || '').trim().toLowerCase();
  const device = rawDevice === 'mobile' || rawDevice === 'desktop' ? rawDevice : null;
  const rawTheme = String(body?.theme || '').trim().toLowerCase();
  const theme = rawTheme === 'dark' || rawTheme === 'light' ? rawTheme : null;
  const rawGroup = typeof body?.group === 'string' ? body.group.trim().slice(0, 40) : '';
  const group = rawGroup || null;

  const today = collegeNowParts().date;
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO visitors (vid, first_seen, first_date, last_seen, last_date, last_group, device, theme, visits)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT(vid) DO UPDATE SET
         last_seen = excluded.last_seen,
         last_date = excluded.last_date,
         last_group = COALESCE(excluded.last_group, visitors.last_group),
         device = COALESCE(excluded.device, visitors.device),
         theme = COALESCE(excluded.theme, visitors.theme),
         visits = visitors.visits + 1`
    ).bind(vid, nowIso, today, nowIso, today, group, device, theme),
    env.DB.prepare(
      `INSERT INTO daily_visitors (day, vid, hits)
       VALUES (?, ?, 1)
       ON CONFLICT(day, vid) DO UPDATE SET hits = daily_visitors.hits + 1`
    ).bind(today, vid),
    env.DB.prepare(
      `INSERT INTO daily_routes (day, route, hits)
       VALUES (?, ?, 1)
       ON CONFLICT(day, route) DO UPDATE SET hits = daily_routes.hits + 1`
    ).bind(today, route),
  ]);

  return json({ ok: true });
}

async function handleAdminStats(request, env) {
  if (request.method !== 'POST') {
    return json({ error: 'Используйте POST' }, 405);
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    /* allow bearer header fallback */
  }
  const auth = request.headers.get('authorization') || '';
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const password = typeof body?.password === 'string' && body.password ? body.password : bearer;

  if (!(await verifyAdminPassword(password, env))) {
    return json({ error: 'Неверный пароль' }, 401);
  }

  if (!env?.DB) {
    return json({ error: 'База статистики D1 не подключена' }, 503);
  }

  const today = collegeNowParts().date;
  const onlineSince = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const weekStart = addDays(today, -6);
  const monthStart = addDays(today, -29);
  const chartStart = addDays(today, -13);

  const [
    totalRow,
    todayRow,
    newTodayRow,
    onlineRow,
    weekRow,
    monthRow,
    dailyRes,
    groupsRes,
    routesRes,
    devicesRes,
    themesRes,
  ] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS c FROM visitors').first(),
    env.DB.prepare('SELECT COUNT(*) AS u, COALESCE(SUM(hits), 0) AS h FROM daily_visitors WHERE day = ?')
      .bind(today)
      .first(),
    env.DB.prepare('SELECT COUNT(*) AS c FROM visitors WHERE first_date = ?').bind(today).first(),
    env.DB.prepare('SELECT COUNT(*) AS c FROM visitors WHERE last_seen >= ?').bind(onlineSince).first(),
    env.DB.prepare('SELECT COUNT(DISTINCT vid) AS c FROM daily_visitors WHERE day >= ?')
      .bind(weekStart)
      .first(),
    env.DB.prepare('SELECT COUNT(DISTINCT vid) AS c FROM daily_visitors WHERE day >= ?')
      .bind(monthStart)
      .first(),
    env.DB.prepare(
      'SELECT day, COUNT(*) AS u, SUM(hits) AS h FROM daily_visitors WHERE day >= ? GROUP BY day ORDER BY day ASC'
    )
      .bind(chartStart)
      .all(),
    env.DB.prepare(
      "SELECT last_group AS name, COUNT(*) AS count FROM visitors WHERE last_group IS NOT NULL AND last_group != '' GROUP BY last_group ORDER BY count DESC LIMIT 8"
    ).all(),
    env.DB.prepare(
      'SELECT route, SUM(hits) AS hits FROM daily_routes WHERE day >= ? GROUP BY route ORDER BY hits DESC'
    )
      .bind(monthStart)
      .all(),
    env.DB.prepare(
      "SELECT device, COUNT(*) AS count FROM visitors WHERE device IN ('mobile', 'desktop') GROUP BY device"
    ).all(),
    env.DB.prepare(
      "SELECT theme, COUNT(*) AS count FROM visitors WHERE theme IN ('dark', 'light') GROUP BY theme"
    ).all(),
  ]);

  const dailyMap = new Map();
  for (const row of dailyRes?.results || []) {
    dailyMap.set(row.day, { unique: Number(row.u) || 0, hits: Number(row.h) || 0 });
  }
  const dailySeries = [];
  for (let i = 13; i >= 0; i--) {
    const day = addDays(today, -i);
    const val = dailyMap.get(day) || { unique: 0, hits: 0 };
    dailySeries.push({ day, unique: val.unique, hits: val.hits });
  }

  const devices = { mobile: 0, desktop: 0 };
  for (const row of devicesRes?.results || []) {
    if (row.device === 'mobile' || row.device === 'desktop') {
      devices[row.device] = Number(row.count) || 0;
    }
  }

  const themes = { dark: 0, light: 0 };
  for (const row of themesRes?.results || []) {
    if (row.theme === 'dark' || row.theme === 'light') {
      themes[row.theme] = Number(row.count) || 0;
    }
  }

  const todayUnique = Number(todayRow?.u) || 0;
  const newToday = Number(newTodayRow?.c) || 0;

  return json({
    totalUnique: Number(totalRow?.c) || 0,
    todayUnique,
    todayHits: Number(todayRow?.h) || 0,
    newToday,
    returningToday: Math.max(0, todayUnique - newToday),
    onlineNow: Number(onlineRow?.c) || 0,
    weekUnique: Number(weekRow?.c) || 0,
    monthUnique: Number(monthRow?.c) || 0,
    dailySeries,
    topGroups: (groupsRes?.results || []).map((r) => ({
      name: r.name,
      count: Number(r.count) || 0,
    })),
    routes: (routesRes?.results || []).map((r) => ({
      route: r.route,
      hits: Number(r.hits) || 0,
    })),
    devices,
    themes,
    storage: 'cloudflare-d1',
    updatedAt: new Date().toISOString(),
  });
}

/* ------------------------------------------------------------------ */
/* Виджет для iOS (Scriptable) и Android (Web Widget)                  */
/* ------------------------------------------------------------------ */

const WIDGET_WEEKDAYS = [
  'ВОСКРЕСЕНЬЕ',
  'ПОНЕДЕЛЬНИК',
  'ВТОРНИК',
  'СРЕДА',
  'ЧЕТВЕРГ',
  'ПЯТНИЦА',
  'СУББОТА',
];

function lessonTimeMin(value, fallback) {
  if (typeof fallback === 'number' && Number.isFinite(fallback)) return fallback;
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
}

function moscowIso(dateKey, totalMinutes) {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${dateKey}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+03:00`;
}

function shortDateRu(dateKey) {
  const dt = new Date(`${dateKey}T12:00:00Z`);
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  })
    .format(dt)
    .replace('.', '');
}

function buildWidgetPayload(group, lessons, now, origin) {
  const today = now.date;
  const nowMin = now.minutes;
  const weekdayIdx = new Date(`${today}T12:00:00Z`).getUTCDay();
  const weekday = WIDGET_WEEKDAYS[weekdayIdx] || 'СЕГОДНЯ';
  const siteUrl = `${origin}/#/group/${encodeURIComponent(group.name)}`;

  const todayLessons = (lessons || [])
    .filter((l) => l.date === today)
    .slice()
    .sort((a, b) => lessonTimeMin(a.startTime, a.startTimeMin) - lessonTimeMin(b.startTime, b.startTimeMin));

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
    const future = (lessons || [])
      .filter((l) => l.date > today)
      .slice()
      .sort((a, b) => {
        const cmp = String(a.date || '').localeCompare(String(b.date || ''));
        if (cmp !== 0) return cmp;
        return lessonTimeMin(a.startTime, a.startTimeMin) - lessonTimeMin(b.startTime, b.startTimeMin);
      });
    if (!future.length) return null;
    const label = future[0].date === addDays(today, 1) ? 'Завтра' : shortDateRu(future[0].date);
    return formatNext(future[0], label);
  };

  // Группируем одновременные уроки подгрупп в слоты
  const slots = [];
  for (const lesson of todayLessons) {
    const start = lessonTimeMin(lesson.startTime, lesson.startTimeMin);
    const end = lessonTimeMin(lesson.endTime, lesson.endTimeMin);
    const last = slots[slots.length - 1];
    if (last && last.start === start) {
      last.end = Math.max(last.end, end);
      last.items.push(lesson);
    } else {
      slots.push({ start, end, items: [lesson] });
    }
  }

  const currentIdx = slots.findIndex((s) => nowMin >= s.start && nowMin < s.end);
  if (currentIdx >= 0) {
    const cur = slots[currentIdx];
    const primary = cur.items[0];
    const nextSlot = slots[currentIdx + 1];
    const total = Math.max(1, cur.end - cur.start);
    const progress = Math.max(3, Math.min(100, ((nowMin - cur.start) / total) * 100));
    return {
      group: { id: group.id, name: group.name },
      weekday,
      state: 'lesson',
      status: 'Идёт урок',
      timeRange: `${primary.startTime || ''} – ${primary.endTime || ''}`.trim(),
      subject: primary.subject?.name || 'Урок',
      cabinet: primary.cabinet?.name || '',
      label: 'До звонка',
      remainingMin: Math.max(1, cur.end - nowMin),
      startIso: moscowIso(today, cur.start),
      targetIso: moscowIso(today, cur.end),
      progress: Math.round(progress),
      next: nextSlot ? formatNext(nextSlot.items[0]) : findNextFutureLesson(),
      siteUrl,
      updatedAt: new Date().toISOString(),
    };
  }

  const upcomingIdx = slots.findIndex((s) => s.start > nowMin);
  if (upcomingIdx > 0) {
    // Перемена между уроками
    const prev = slots[upcomingIdx - 1];
    const next = slots[upcomingIdx];
    const nextLesson = next.items[0];
    const afterSlot = slots[upcomingIdx + 1];
    const total = Math.max(1, next.start - prev.end);
    const progress = Math.max(3, Math.min(100, ((nowMin - prev.end) / total) * 100));
    return {
      group: { id: group.id, name: group.name },
      weekday,
      state: 'break',
      status: 'Перемена',
      timeRange: `${nextLesson.startTime || ''} – ${nextLesson.endTime || ''}`.trim(),
      subject: nextLesson.subject?.name || 'Следующий урок',
      cabinet: nextLesson.cabinet?.name || '',
      label: 'До начала',
      remainingMin: Math.max(1, next.start - nowMin),
      startIso: moscowIso(today, prev.end),
      targetIso: moscowIso(today, next.start),
      progress: Math.round(progress),
      next: afterSlot ? formatNext(afterSlot.items[0]) : findNextFutureLesson(),
      siteUrl,
      updatedAt: new Date().toISOString(),
    };
  }

  if (upcomingIdx === 0) {
    // До первого урока
    const first = slots[0];
    const firstLesson = first.items[0];
    const afterSlot = slots[1];
    return {
      group: { id: group.id, name: group.name },
      weekday,
      state: 'before',
      status: 'Скоро начало',
      timeRange: `${firstLesson.startTime || ''} – ${firstLesson.endTime || ''}`.trim(),
      subject: firstLesson.subject?.name || 'Первый урок',
      cabinet: firstLesson.cabinet?.name || '',
      label: 'До начала',
      remainingMin: Math.max(1, first.start - nowMin),
      startIso: moscowIso(today, Math.max(0, first.start - 60)),
      targetIso: moscowIso(today, first.start),
      progress: Math.max(3, Math.min(98, ((60 - (first.start - nowMin)) / 60) * 100)),
      next: afterSlot ? formatNext(afterSlot.items[0]) : findNextFutureLesson(),
      siteUrl,
      updatedAt: new Date().toISOString(),
    };
  }

  if (slots.length > 0) {
    return {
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
    };
  }

  return {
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
  };
}

async function handleWidget(request, env, ctx) {
  if (request.method !== 'GET') {
    return json({ error: 'Метод не поддерживается' }, 405);
  }
  const url = new URL(request.url);
  const query = (url.searchParams.get('group') || '').trim();
  if (!query) {
    return json({ error: 'Не указана группа' }, 400, { 'access-control-allow-origin': '*' });
  }

  const assetUrl = new URL('/data/bootstrap.json', request.url);
  const asset = await env.ASSETS.fetch(
    new Request(assetUrl.toString(), { headers: { accept: 'application/json' } })
  );
  if (!asset.ok) {
    return json({ error: 'Данные не найдены' }, 503, { 'access-control-allow-origin': '*' });
  }
  const bootstrap = await asset.json();
  const qLower = query.toLowerCase();
  const group = (bootstrap.groups || []).find(
    (g) => String(g.name || '').toLowerCase() === qLower || String(g.id) === query
  );
  if (!group) {
    return json({ error: `Группа «${query}» не найдена` }, 404, {
      'access-control-allow-origin': '*',
    });
  }

  const now = collegeNowParts();
  const start = now.date;
  const end = addDays(start, 6);

  const cache = caches.default;
  const cacheKey = new Request(
    `${url.origin}/api/schedule?id=${group.id}&start=${start}&end=${end}`,
    { method: 'GET' }
  );

  let lessons = [];
  const cached = await cache.match(cacheKey);
  if (cached) {
    try {
      const data = await cached.json();
      lessons = data.lessons || [];
    } catch {
      /* ignore */
    }
  } else {
    const upstreamUrl =
      `${API_ROOT}/groups/${group.id}/lessons` +
      `?startDate=${encodeURIComponent(start)}&endDate=${encodeURIComponent(end)}`;
    const upstream = await fetch(upstreamUrl, {
      headers: {
        accept: 'application/json',
        'accept-language': 'ru-RU,ru;q=0.9,en;q=0.8',
        'user-agent': USER_AGENT,
        referer: 'https://site.mstimetables.ru/',
      },
      cf: { cacheTtl: 60, cacheEverything: true },
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      return json({ error: 'Источник расписания недоступен' }, 502, {
        'access-control-allow-origin': '*',
      });
    }
    const data = await upstream.json();
    lessons = data.lessons || [];
    const cacheResp = json({ ...data, fetchedAt: new Date().toISOString() }, 200, {
      'cache-control': `public, max-age=${CACHE_SECONDS}, s-maxage=${CACHE_SECONDS}`,
    });
    ctx.waitUntil(cache.put(cacheKey, cacheResp));
  }

  const payload = buildWidgetPayload(group, lessons, now, url.origin);
  return json(payload, 200, {
    'access-control-allow-origin': '*',
    'cache-control': 'public, max-age=60',
  });
}

