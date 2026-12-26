import { $, $$, escapeHtml as e, storage, debounce, normalize } from './util.js';
import { api } from './api.js';
import {
  addDays,
  collegeNow,
  computeLive,
  formatCountdown,
  formatDateFull,
  lessonStart,
  liveSignature,
  startOfWeek,
  weekdayShort,
} from './time.js';
import {
  adminLoginModalHTML,
  adminPanelModalHTML,
  attendanceEntryModalHTML,
  attendanceView,
  buildingsView,
  errorView,
  filterGroups,
  filterTeachers,
  footerHTML,
  groupListHTML,
  hasNoteContent,
  lessonNoteKey,
  mapView,
  noteAttachmentsListHTML,
  noteLightboxHTML,
  noteModalHTML,
  pickerModalHTML,
  scheduleView,
  sessionGradeModalHTML,
  sessionView,
  sickLeaveModalHTML,
  skeletonView,
  specialtyChips,
  teacherGridHTML,
  teacherModalHTML,
  teacherScheduleView,
  teachersView,
  UPDATE_SLIDES,
  updateModalHTML,
  welcomeView,
  widgetModalHTML,
  winterBallModalHTML,
} from './views.js';
import { buildScriptableCode } from './widget-script.js';

import {
  NOTE_MAX_FILES,
  NOTE_MAX_FILE_SIZE,
  deleteNoteFiles,
  getNoteFile,
  isImageType,
  putNoteFile,
} from './note-files.js';

const CURRENT_WEEK_KEY = 'kpk:group';
const FAVORITES_KEY = 'kpk:favorites';
const NOTES_KEY = 'kpk:lesson-notes';
const SESSION_GRADES_KEY = 'kpk:session-grades';
const ATTENDANCE_KEY = 'kpk:attendance';
const SEEN_UPDATES_KEY = 'kpk:seen-updates';
const VISITOR_ID_KEY = 'kpk:visitor-id';
const WINTER_BALL_PROMO_ENABLED = false;
const WINTER_BALL_DISMISSED_KEY = 'kpk:winter-ball-dismissed-at';
const WINTER_BALL_TTL_MS = 2 * 24 * 60 * 60 * 1000;

function loadObjectStorage(key) {
  const raw = storage.get(key, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function loadAttendance() {
  const raw = loadObjectStorage(ATTENDANCE_KEY);
  const entries =
    raw.entries && typeof raw.entries === 'object' && !Array.isArray(raw.entries)
      ? raw.entries
      : {};
  const sickLeaves = Array.isArray(raw.sickLeaves) ? raw.sickLeaves : [];
  return { entries, sickLeaves };
}

const state = {
  ready: false,
  bootstrapError: null,
  meta: null,
  groups: [],
  teachers: [],
  rooms: null,
  route: { name: 'welcome' },
  group: null,
  weekStart: null,
  schedule: null,
  scheduleLoading: false,
  scheduleError: null,
  liveSchedule: null,
  liveWeekStart: null,
  teacher: null,
  teacherSchedule: null,
  teacherLoading: false,
  teacherError: null,
  teacherLiveSchedule: null,
  teacherLiveWeekStart: null,
  map: {
    floor: 1,
    date: null,
    selectedRoom: null,
    data: {},
    loadedAt: {},
    loading: false,
    error: null,
  },
  filters: { query: '', mode: 'all', department: 'all' },
  pickerQuery: '',
  pickerSpecialty: 'all',
  favorites: Array.isArray(storage.get(FAVORITES_KEY, [])) ? storage.get(FAVORITES_KEY, []) : [],
  notes: loadObjectStorage(NOTES_KEY),
  sessionGrades: loadObjectStorage(SESSION_GRADES_KEY),
  attendance: loadAttendance(),
  attendanceMonth: null,
  session: {
    data: {},
    loading: false,
    error: null,
    activeItem: null,
  },
  activeNoteLesson: null,
  noteDraft: null,
  noteSaving: false,
  adminPassword: null,
  activeUpdateSlides: null,
  widgetModal: { os: 'ios', theme: 'dark', groupName: '' },
  mobileDay: null,
  syncing: false,
  stale: false,
  liveSig: null,
};

let routeToken = 0;
let mapRequest = 0;
let liveTimer = null;
let autoRefreshTimer = null;
let lastFocused = null;
let brandClickCount = 0;
let brandClickTimer = null;
let lastTrackKey = '';
let lastTrackAt = 0;

function getVisitorId() {
  let vid = storage.get(VISITOR_ID_KEY, '');
  if (typeof vid !== 'string' || !/^[a-zA-Z0-9_-]{6,64}$/.test(vid)) {
    vid = `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    storage.set(VISITOR_ID_KEY, vid);
  }
  return vid;
}

function trackVisit(routeName = state.route?.name || 'schedule') {
  const group = state.group?.name || null;
  const key = `${routeName}|${group || ''}`;
  const now = Date.now();
  if (key === lastTrackKey && now - lastTrackAt < 30_000) return;
  lastTrackKey = key;
  lastTrackAt = now;
  const device = window.matchMedia && window.matchMedia('(max-width: 760px)').matches ? 'mobile' : 'desktop';
  api.trackHit({
    vid: getVisitorId(),
    route: routeName,
    group,
    device,
    theme: currentTheme(),
  });
}

/* ------------------------------------------------------------------ */
/* Тема                                                                */
/* ------------------------------------------------------------------ */

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0b0f1a' : '#f4f5fa');
  const button = $('#theme-toggle');
  if (button) {
    button.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#i-${theme === 'dark' ? 'sun' : 'moon'}"></use></svg>`;
    button.setAttribute(
      'aria-label',
      theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'
    );
  }
}

function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  storage.set('kpk:theme', next);
}

/* ------------------------------------------------------------------ */
/* Маршруты                                                            */
/* ------------------------------------------------------------------ */

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function isDateKey(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value || '');
}

function parseRoute() {
  const raw = (location.hash || '').replace(/^#\/?/, '');
  const segments = raw.split('/').filter(Boolean).map(decodeSegment);
  if (segments[0] === 'group' && segments[1]) {
    return { name: 'group', groupName: segments[1], week: isDateKey(segments[2]) ? segments[2] : null };
  }
  if (segments[0] === 'teacher' && segments[1]) {
    return { name: 'teacher', teacherId: segments[1], week: isDateKey(segments[2]) ? segments[2] : null };
  }
  if (segments[0] === 'teachers') return { name: 'teachers' };
  if (segments[0] === 'session') return { name: 'session' };
  if (segments[0] === 'attendance') return { name: 'attendance' };
  if (segments[0] === 'map') {
    if (!segments[1]) return { name: 'buildings' };
    const floor = Number(segments[1]);
    if (![1, 2, 3, 4].includes(floor)) return { name: 'buildings' };
    return { name: 'map', floor, room: segments[2] || null };
  }
  if (segments[0] === 'schedule') return { name: 'schedule' };
  return { name: 'welcome' };
}

function navigate(hash) {
  if (location.hash === hash) {
    applyRoute();
  } else {
    location.hash = hash;
  }
}

function currentMonday() {
  return startOfWeek(collegeNow().date);
}

function groupHash(group, weekStart) {
  return `#/group/${encodeURIComponent(group.name)}/${weekStart}`;
}

function teacherHash(teacher, weekStart) {
  return `#/teacher/${teacher.scheduleId}/${weekStart}`;
}

/* ------------------------------------------------------------------ */
/* Рендер                                                              */
/* ------------------------------------------------------------------ */

let lastNavSection = '';
let navIndicatorReady = false;

function syncNavIndicator(immediate = false) {
  const nav = $('.nav');
  const indicator = nav?.querySelector('.nav__indicator');
  if (!nav || !indicator) return;
  const activeLink = nav.querySelector('.nav__link.is-active');
  if (!activeLink || getComputedStyle(indicator).display === 'none') {
    indicator.classList.remove('is-visible');
    return;
  }

  const x = activeLink.offsetLeft;
  const w = activeLink.offsetWidth;
  if (immediate || !navIndicatorReady) {
    indicator.style.transition = 'none';
    indicator.style.width = `${w}px`;
    indicator.style.transform = `translateX(${x}px)`;
    indicator.classList.add('is-visible');
    void indicator.offsetWidth;
    indicator.style.transition = '';
    navIndicatorReady = true;
    return;
  }

  indicator.style.width = `${w}px`;
  indicator.style.transform = `translateX(${x}px)`;
  indicator.classList.add('is-visible');
}

function updateHeader() {
  const navMap = {
    schedule: 'schedule',
    teacher: 'teachers',
    teachers: 'teachers',
    map: 'map',
    buildings: 'map',
    session: 'session',
    attendance: 'attendance',
  };
  const active = navMap[state.route.name] || '';
  const sectionChanged = Boolean(lastNavSection && active && lastNavSection !== active);
  for (const link of $$('[data-nav]')) {
    const isNowActive = link.dataset.nav === active;
    link.classList.toggle('is-active', isNowActive);
    if (isNowActive) {
      link.setAttribute('aria-current', 'page');
      if (sectionChanged) {
        link.classList.remove('is-switching');
        void link.offsetWidth;
        link.classList.add('is-switching');
        clearTimeout(link._switchTimer);
        link._switchTimer = setTimeout(() => link.classList.remove('is-switching'), 460);
      }
    } else {
      link.removeAttribute('aria-current');
      link.classList.remove('is-switching');
    }
  }
  syncNavIndicator(false);
  if (sectionChanged) {
    const app = $('#app');
    if (app) {
      app.classList.remove('is-nav-transition');
      void app.offsetWidth;
      app.classList.add('is-nav-transition');
      clearTimeout(app._navAnimTimer);
      app._navAnimTimer = setTimeout(() => app.classList.remove('is-nav-transition'), 340);
    }
  }
  lastNavSection = active;

  const pill = $('#group-pill');
  if (pill) {
    if ((state.route.name === 'schedule' || state.route.name === 'session') && state.group) {
      pill.hidden = false;
      const label = $('#group-pill-label');
      if (label) label.textContent = state.group.name;
      pill.setAttribute('aria-label', `Сменить группу, сейчас ${state.group.name}`);
    } else {
      pill.hidden = true;
    }
  }

  const brand = $('#brand-link');
  if (brand) brand.setAttribute('href', '#/schedule');
}

function updateTitle() {
  if (!state.ready) {
    document.title = 'Расписание занятий — Казанский педагогический колледж';
    return;
  }
  if (state.route.name === 'schedule' && state.group) {
    document.title = `${state.group.name} — расписание · КПК`;
  } else if (state.route.name === 'teachers') {
    document.title = 'Преподаватели — КПК';
  } else if (state.route.name === 'map') {
    document.title = 'Карта кабинетов — КПК';
  } else if (state.route.name === 'buildings') {
    document.title = 'Карта кабинетов — выбор здания · КПК';
  } else if (state.route.name === 'session') {
    document.title = state.group ? `${state.group.name} — сессия · КПК` : 'Сессия — КПК';
  } else if (state.route.name === 'attendance') {
    document.title = 'Пропуски — КПК';
  } else if (state.route.name === 'teacher' && state.teacher) {
    document.title = `${state.teacher.fio} — расписание · КПК`;
  } else {
    document.title = 'Расписание занятий — Казанский педагогический колледж';
  }
}

function getLiveLessons() {
  if (state.route.name === 'teacher') {
    if (state.teacherLiveSchedule && state.teacherLiveWeekStart === currentMonday()) {
      return state.teacherLiveSchedule.lessons || [];
    }
    if (state.weekStart === currentMonday()) return state.teacherSchedule?.lessons || [];
    return [];
  }
  if (state.route.name === 'schedule') {
    if (state.liveSchedule && state.liveWeekStart === currentMonday()) {
      return state.liveSchedule.lessons || [];
    }
    if (state.weekStart === currentMonday()) return state.schedule?.lessons || [];
  }
  return [];
}

function render() {
  const app = $('#app');
  if (!app) return;

  let view = '';
  if (!state.ready) {
    view = state.bootstrapError
      ? errorView(state.bootstrapError, { retry: true })
      : skeletonView();
  } else if (state.bootstrapError) {
    view = errorView(state.bootstrapError, { retry: true });
  } else if (state.route.name === 'welcome') {
    view = welcomeView(state);
  } else if (state.route.name === 'teachers') {
    view = teachersView(state);
  } else if (state.route.name === 'map') {
    view = mapView(state);
  } else if (state.route.name === 'buildings') {
    view = buildingsView(state);
  } else if (state.route.name === 'session') {
    view = sessionView(state);
  } else if (state.route.name === 'attendance') {
    view = attendanceView(state);
  } else if (state.route.name === 'teacher') {
    view = teacherScheduleView(state);
  } else if (state.route.name === 'schedule' && state.group) {
    view = scheduleView(state);
  } else {
    view = welcomeView(state);
  }

  app.innerHTML = `<div class="view">${view}</div>` + (state.ready && state.meta ? footerHTML(state) : '');
  updateHeader();
  updateTitle();

  const now = collegeNow();
  state.liveSig = liveSignature(computeLive(getLiveLessons(), now), now);
}

/* ------------------------------------------------------------------ */
/* Загрузка расписания                                                 */
/* ------------------------------------------------------------------ */

async function loadSchedule(token) {
  if (!state.group) return;
  const start = state.weekStart;
  const end = addDays(start, 6);
  state.scheduleLoading = true;
  state.scheduleError = null;
  render();

  try {
    const data = await api.schedule(state.group.id, start, end);
    if (token !== routeToken) return;
    state.schedule = data;
    state.scheduleLoading = false;
    state.stale = Boolean(data.stale);
    if (start === currentMonday()) {
      state.liveSchedule = data;
      state.liveWeekStart = start;
    }
    render();
    if (start !== currentMonday()) ensureLiveWeek(token);
  } catch (err) {
    if (token !== routeToken) return;
    state.scheduleLoading = false;
    state.scheduleError = err.message || 'Не удалось загрузить расписание';
    render();
  }
}

async function ensureLiveWeek(token) {
  if (!state.group) return;
  const monday = currentMonday();
  if (state.liveSchedule && state.liveWeekStart === monday) return;
  try {
    const data = await api.schedule(state.group.id, monday, addDays(monday, 6));
    if (token !== routeToken) return;
    state.liveSchedule = data;
    state.liveWeekStart = monday;
    render();
  } catch {
    /* баннер просто останется без данных */
  }
}

async function loadTeacherSchedule(token) {
  if (!state.teacher || !state.teacher.scheduleId) return;
  const start = state.weekStart;
  const end = addDays(start, 6);
  state.teacherLoading = true;
  state.teacherError = null;
  render();

  try {
    const data = await api.teacherSchedule(state.teacher.scheduleId, start, end);
    if (token !== routeToken) return;
    state.teacherSchedule = data;
    state.teacherLoading = false;
    if (start === currentMonday()) {
      state.teacherLiveSchedule = data;
      state.teacherLiveWeekStart = start;
    }
    render();
    if (start !== currentMonday()) ensureTeacherLive(token);
  } catch (err) {
    if (token !== routeToken) return;
    state.teacherLoading = false;
    state.teacherError = err.message || 'Не удалось загрузить расписание преподавателя';
    render();
  }
}

async function ensureTeacherLive(token) {
  if (!state.teacher || !state.teacher.scheduleId) return;
  const monday = currentMonday();
  if (state.teacherLiveSchedule && state.teacherLiveWeekStart === monday) return;
  try {
    const data = await api.teacherSchedule(state.teacher.scheduleId, monday, addDays(monday, 6));
    if (token !== routeToken) return;
    state.teacherLiveSchedule = data;
    state.teacherLiveWeekStart = monday;
    render();
  } catch {
    /* ignore */
  }
}

async function loadRooms(floor, { fresh = false, silent = false, date = state.map.date } = {}) {
  const targetDate = date || collegeNow().date;
  const key = `${floor}:${targetDate}`;
  const existing = state.map.data[key];
  if (!fresh && existing && Date.now() - (state.map.loadedAt[key] || 0) < 120_000) {
    return;
  }

  const request = ++mapRequest;
  state.map.loading = true;
  state.map.error = null;
  if (!silent) render();

  try {
    const data = await api.rooms(floor, { fresh, date: targetDate });
    if (request !== mapRequest) return;
    if (
      state.route.name !== 'map' ||
      state.map.floor !== floor ||
      (state.map.date || collegeNow().date) !== targetDate
    ) {
      return;
    }
    state.map.data[key] = data;
    state.map.loadedAt[key] = Date.now();
    state.map.loading = false;
    render();
  } catch (err) {
    if (request !== mapRequest) return;
    if (
      state.route.name !== 'map' ||
      state.map.floor !== floor ||
      (state.map.date || collegeNow().date) !== targetDate
    ) {
      return;
    }
    state.map.loading = false;
    state.map.error = err.message || 'Не удалось загрузить карту';
    render();
  }
}

/* ------------------------------------------------------------------ */
/* Сессия                                                              */
/* ------------------------------------------------------------------ */

function sessionDateWindows() {
  const today = collegeNow().date;
  const [y, m] = today.split('-').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

  const start1 = `${y}-${pad(m)}-01`;
  const end1 = `${y}-${pad(m)}-${pad(lastDay(y, m))}`;

  const nextMonth = m === 12 ? 1 : m + 1;
  const nextYear = m === 12 ? y + 1 : y;
  const start2 = `${nextYear}-${pad(nextMonth)}-01`;
  const end2 = `${nextYear}-${pad(nextMonth)}-${pad(lastDay(nextYear, nextMonth))}`;

  return [
    [start1, end1],
    [start2, end2],
  ];
}

function classifySessionType(lesson) {
  const raw = normalize(lesson?.typeLesson?.name || '');
  if (!raw) return null;
  if (raw.includes('экзамен')) return { kind: 'exam', kindLabel: 'Экзамен' };
  if (raw.includes('диф')) return { kind: 'diff', kindLabel: 'Диф. зачёт' };
  if (raw.includes('зачет')) return { kind: 'credit', kindLabel: 'Зачёт' };
  return null;
}

function extractSessionItems(groupId, lessons) {
  const byKey = new Map();
  for (const lesson of lessons || []) {
    const info = classifySessionType(lesson);
    if (!info) continue;
    const subject = (lesson.subject && lesson.subject.name) || 'Предмет';
    const id = `${groupId}|${info.kind}|${normalize(subject)}`;
    let item = byKey.get(id);
    if (!item) {
      item = {
        id,
        groupId,
        subject,
        kind: info.kind,
        kindLabel: info.kindLabel,
        date: lesson.date || '',
        startTime: lesson.startTime || '',
        endTime: lesson.endTime || '',
        cabinets: [],
        teachers: [],
      };
      byKey.set(id, item);
    } else if (lesson.date && (!item.date || lesson.date < item.date)) {
      item.date = lesson.date;
      item.startTime = lesson.startTime || item.startTime;
      item.endTime = lesson.endTime || item.endTime;
    } else if (lesson.date === item.date) {
      if (lesson.startTime && (!item.startTime || lesson.startTime < item.startTime)) {
        item.startTime = lesson.startTime;
      }
      if (lesson.endTime && (!item.endTime || lesson.endTime > item.endTime)) {
        item.endTime = lesson.endTime;
      }
    }

    const cab = lesson.cabinet && lesson.cabinet.name;
    if (cab && !item.cabinets.includes(cab)) item.cabinets.push(cab);
    for (const t of lesson.teachers || []) {
      if (t?.fio && !item.teachers.includes(t.fio)) item.teachers.push(t.fio);
    }
  }

  return [...byKey.values()].sort((a, b) => {
    const cmpDate = String(a.date || '').localeCompare(String(b.date || ''));
    if (cmpDate !== 0) return cmpDate;
    return String(a.startTime || '').localeCompare(String(b.startTime || ''));
  });
}

async function loadSession(group, { fresh = false, token = routeToken } = {}) {
  if (!group) return;
  const cached = state.session.data[group.id];
  if (!fresh && cached) {
    state.session.loading = false;
    state.session.error = null;
    render();
    return;
  }

  state.session.loading = true;
  state.session.error = null;
  render();

  try {
    const windows = sessionDateWindows();
    const settled = await Promise.allSettled(
      windows.map(([start, end]) => api.schedule(group.id, start, end, { fresh }))
    );
    if (token !== routeToken || state.route.name !== 'session' || state.group?.id !== group.id) {
      return;
    }

    const fulfilled = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    if (!fulfilled.length) {
      const firstErr = settled.find((r) => r.status === 'rejected')?.reason;
      throw firstErr || new Error('Не удалось загрузить данные сессии');
    }

    const allLessons = fulfilled.flatMap((res) => res?.lessons || []);
    const items = extractSessionItems(group.id, allLessons);
    const partialFailure = fulfilled.length < windows.length;
    if (!partialFailure || items.length) {
      state.session.data[group.id] = {
        items,
        fetchedAt: new Date().toISOString(),
      };
    }
    state.session.loading = false;
    state.session.error = null;
    render();
  } catch (err) {
    if (token !== routeToken) return;
    state.session.loading = false;
    state.session.error = err.message || 'Не удалось загрузить данные сессии';
    render();
  }
}

function openSessionGradeModal(itemId) {
  if (!state.group) return;
  const items = state.session.data[state.group.id]?.items || [];
  const item = items.find((it) => it.id === itemId);
  if (!item) return;
  state.session.activeItem = item;
  const currentGrade = state.sessionGrades[item.id] || null;
  openModal(sessionGradeModalHTML({ item, currentGrade }));
}

function setSessionGrade(grade) {
  const item = state.session.activeItem;
  if (!item) return;
  state.sessionGrades[item.id] = grade;
  storage.set(SESSION_GRADES_KEY, state.sessionGrades);
  closeModal();
  render();
}

function clearSessionGrade() {
  const item = state.session.activeItem;
  if (!item) return;
  delete state.sessionGrades[item.id];
  storage.set(SESSION_GRADES_KEY, state.sessionGrades);
  closeModal();
  render();
  showToast('Оценка сброшена');
}

/* ------------------------------------------------------------------ */
/* Посещаемость и пропуски                                             */
/* ------------------------------------------------------------------ */

function persistAttendance() {
  storage.set(ATTENDANCE_KEY, state.attendance);
}

function lessonsCountOnDate(dateKey) {
  const lessons = state.schedule?.lessons || state.liveSchedule?.lessons || [];
  if (!lessons.length) return 0;
  const slots = new Set();
  for (const lesson of lessons) {
    if (lesson.date === dateKey) {
      slots.add(`${lesson.startTime || lesson.lessonNumber}`);
    }
  }
  return slots.size;
}

function openAttendanceModal(dateKey = null) {
  const targetDate = isDateKey(dateKey) ? dateKey : collegeNow().date;
  const existing = state.attendance.entries[targetDate] || null;
  const dayLessonsCount = lessonsCountOnDate(targetDate);
  const coveredBySick = state.attendance.sickLeaves.find(
    (item) => item.start <= targetDate && targetDate <= item.end
  );
  openModal(
    attendanceEntryModalHTML({
      date: targetDate,
      entry: existing,
      dayLessonsCount,
      coveredBySick,
      showFullLink: state.route.name !== 'attendance',
    })
  );
}

function saveAttendanceEntry() {
  const dateInput = $('#att-date');
  const hoursInput = $('#att-hours');
  const noteInput = $('#att-note');
  const reasonBtn = $('.att-reason-btn.is-selected');

  const date = (dateInput?.value || '').trim();
  const hours = Number(hoursInput?.value || 0);
  const reason = reasonBtn?.dataset.attReason || 'unexcused';
  const note = (noteInput?.value || '').trim();

  if (!isDateKey(date)) {
    showToast('Выберите корректную дату', 'error');
    dateInput?.focus();
    return;
  }
  if (!Number.isInteger(hours) || hours < 1 || hours > 16) {
    showToast('Укажите количество часов от 1 до 16', 'error');
    hoursInput?.focus();
    return;
  }

  state.attendance.entries[date] = {
    hours,
    reason,
    note,
    updatedAt: Date.now(),
  };
  persistAttendance();
  if (state.route.name === 'attendance') {
    state.attendanceMonth = date.slice(0, 7);
  }
  closeModal();
  render();
  showToast('Пропуск сохранён');
}

function deleteAttendanceEntry(dateKey) {
  const key = isDateKey(dateKey) ? dateKey : ($('#att-date')?.value || '').trim();
  if (!key || !state.attendance.entries[key]) return;
  delete state.attendance.entries[key];
  persistAttendance();
  closeModal();
  render();
  showToast('Запись о пропуске удалена');
}

function openSickLeaveModal() {
  const today = collegeNow().date;
  openModal(sickLeaveModalHTML({ start: today, end: today }));
}

function saveSickLeave() {
  const start = ($('#sick-start')?.value || '').trim();
  const end = ($('#sick-end')?.value || '').trim();
  const type = $('.sick-type-btn.is-selected')?.dataset.sickType || 'medical';
  const note = ($('#sick-note')?.value || '').trim();

  if (!isDateKey(start) || !isDateKey(end)) {
    showToast('Укажите даты начала и конца периода', 'error');
    return;
  }
  if (end < start) {
    showToast('Дата окончания не может быть раньше начала', 'error');
    return;
  }

  state.attendance.sickLeaves.push({
    id: `sl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    start,
    end,
    type,
    note,
  });
  state.attendance.sickLeaves.sort((a, b) => b.start.localeCompare(a.start));
  persistAttendance();
  if (state.route.name === 'attendance') {
    state.attendanceMonth = start.slice(0, 7);
  }
  closeModal();
  render();
  showToast(type === 'statement' ? 'Период по заявлению добавлен' : 'Больничный добавлен');
}

function deleteSickLeave(id) {
  const before = state.attendance.sickLeaves.length;
  state.attendance.sickLeaves = state.attendance.sickLeaves.filter((item) => item.id !== id);
  if (state.attendance.sickLeaves.length === before) return;
  persistAttendance();
  render();
  showToast('Период удалён');
}

function shiftAttendanceMonth(direction) {
  const todayMonth = collegeNow().date.slice(0, 7);
  if (direction === 'current') {
    state.attendanceMonth = todayMonth;
    render();
    return;
  }
  const current = state.attendanceMonth || todayMonth;
  const [y, m] = current.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + Number(direction), 1));
  state.attendanceMonth = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  render();
}

/* ------------------------------------------------------------------ */
/* Применение маршрута                                                 */
/* ------------------------------------------------------------------ */

async function openGroup(group, week, token, { replaceUrl = false } = {}) {
  const start = week ? startOfWeek(week) : currentMonday();
  const groupChanged = !state.group || state.group.id !== group.id;
  const weekChanged = state.weekStart !== start;

  state.group = group;
  state.weekStart = start;
  state.route = { name: 'schedule' };
  storage.set(CURRENT_WEEK_KEY, group.name);

  if (groupChanged || weekChanged) {
    state.schedule = null;
    state.scheduleLoading = true;
    state.scheduleError = null;
    state.mobileDay = null;
    if (groupChanged) {
      state.liveSchedule = null;
      state.liveWeekStart = null;
    }
  }

  const hash = groupHash(group, start);
  if (replaceUrl && location.hash !== hash) {
    history.replaceState(null, '', hash);
  }
  render();
  await loadSchedule(token);
}

async function applyRoute() {
  if (!state.ready) return;
  const token = ++routeToken;
  const route = parseRoute();
  closeModal();

  if (route.name === 'welcome' || route.name === 'schedule') {
    const savedName = storage.get(CURRENT_WEEK_KEY, null);
    const saved = state.groups.find((group) => group.name === savedName);
    if (saved) {
      await openGroup(saved, null, token, { replaceUrl: true });
    } else {
      state.route = { name: 'welcome' };
      state.group = null;
      render();
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    return;
  }

  if (route.name === 'group') {
    const group =
      state.groups.find((item) => item.name === route.groupName) ||
      state.groups.find((item) => String(item.id) === route.groupName);
    if (!group) {
      showToast('Группа не найдена — выберите другую', 'error');
      state.route = { name: 'welcome' };
      state.group = null;
      render();
      return;
    }
    await openGroup(group, route.week, token, { replaceUrl: true });
    window.scrollTo({ top: 0, behavior: 'auto' });
    return;
  }

  if (route.name === 'teachers') {
    state.route = { name: 'teachers' };
    render();
    window.scrollTo({ top: 0, behavior: 'auto' });
    return;
  }

  if (route.name === 'buildings') {
    state.route = { name: 'buildings' };
    render();
    window.scrollTo({ top: 0, behavior: 'auto' });
    return;
  }

  if (route.name === 'session') {
    state.route = { name: 'session' };
    if (!state.group) {
      const savedName = storage.get(CURRENT_WEEK_KEY, null);
      state.group = state.groups.find((group) => group.name === savedName) || null;
    }
    render();
    window.scrollTo({ top: 0, behavior: 'auto' });
    if (state.group) {
      await loadSession(state.group, { token });
    }
    return;
  }

  if (route.name === 'attendance') {
    state.route = { name: 'attendance' };
    if (!state.attendanceMonth) {
      state.attendanceMonth = collegeNow().date.slice(0, 7);
    }
    render();
    window.scrollTo({ top: 0, behavior: 'auto' });
    return;
  }

  if (route.name === 'map') {
    state.route = { name: 'map' };
    if ([1, 2, 3, 4].includes(route.floor)) state.map.floor = route.floor;
    state.map.date = state.map.date || collegeNow().date;
    state.map.selectedRoom = route.room || null;
    state.map.error = null;
    render();
    window.scrollTo({ top: 0, behavior: 'auto' });
    await loadRooms(state.map.floor, { date: state.map.date });
    return;
  }

  if (route.name === 'teacher') {
    const teacher = state.teachers.find(
      (item) =>
        String(item.scheduleId) === route.teacherId ||
        String(item.id) === route.teacherId ||
        (item.scheduleIds || []).map(String).includes(route.teacherId)
    );
    if (!teacher || !teacher.scheduleId) {
      showToast('Преподаватель не найден в расписании', 'error');
      navigate('#/teachers');
      return;
    }
    const start = route.week ? startOfWeek(route.week) : currentMonday();
    state.teacher = teacher;
    state.route = { name: 'teacher' };
    state.weekStart = start;
    state.teacherSchedule = null;
    state.teacherLiveSchedule = null;
    state.teacherLiveWeekStart = null;
    state.teacherLoading = true;
    state.teacherError = null;
    state.mobileDay = null;
    const hash = teacherHash(teacher, start);
    if (location.hash !== hash) history.replaceState(null, '', hash);
    render();
    window.scrollTo({ top: 0, behavior: 'auto' });
    await loadTeacherSchedule(token);
  }
}

/* ------------------------------------------------------------------ */
/* Модалки                                                             */
/* ------------------------------------------------------------------ */

function openModal(html) {
  const root = $('#modal-root');
  if (!root) return;
  lastFocused = document.activeElement;
  root.innerHTML = html;
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => {
    const target = $('.picker .search__input') || $('#note-text') || $('.modal__close');
    if (target) target.focus({ preventScroll: true });
  });
}

function revokeNotePreviewUrls(draft) {
  if (!draft || !draft.previewUrls) return;
  for (const url of Object.values(draft.previewUrls)) {
    if (url) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }
  }
  draft.previewUrls = {};
}

function closeModal() {
  const root = $('#modal-root');
  const activeModal = root ? root.querySelector('.modal') : null;
  if (activeModal?.dataset.modal === 'winter-ball') {
    storage.set(WINTER_BALL_DISMISSED_KEY, Date.now());
  } else if (activeModal?.dataset.modal === 'site-update') {
    markUpdatesSeen(state.activeUpdateSlides || UPDATE_SLIDES);
    state.activeUpdateSlides = null;
  }
  const hadModal = Boolean(activeModal);
  revokeNotePreviewUrls(state.noteDraft);
  if (root) root.innerHTML = '';
  document.body.style.overflow = '';
  state.activeNoteLesson = null;
  state.noteDraft = null;
  state.noteSaving = false;
  if (activeModal?.dataset.modal === 'admin-panel' || activeModal?.dataset.modal === 'admin-login') {
    state.adminPassword = null;
  }
  state.session.activeItem = null;
  if (hadModal && lastFocused && document.contains(lastFocused)) {
    lastFocused.focus({ preventScroll: true });
  }
  lastFocused = null;
}

function lessonSubgroupId(lesson) {
  return (lesson.unionGroups || []).find((u) => u.subgroup)?.subgroup?.id || null;
}

function lessonSubjectNorm(lesson) {
  return normalize((lesson && lesson.subject && lesson.subject.name) || '');
}

function findNextLessonInList(lessons, sourceLesson) {
  const targetSubject = lessonSubjectNorm(sourceLesson);
  if (!targetSubject) return null;
  const sourceDate = String(sourceLesson.date || '');
  const sourceSubId = lessonSubgroupId(sourceLesson);

  const candidates = (lessons || [])
    .filter((item) => {
      if (lessonSubjectNorm(item) !== targetSubject) return false;
      return String(item.date || '') > sourceDate;
    })
    .sort((a, b) => {
      const cmpDate = String(a.date || '').localeCompare(String(b.date || ''));
      if (cmpDate !== 0) return cmpDate;
      return lessonStart(a) - lessonStart(b);
    });

  if (!candidates.length) return null;
  if (sourceSubId != null) {
    const sameSub = candidates.find((item) => {
      const subId = lessonSubgroupId(item);
      return subId === sourceSubId || subId == null;
    });
    if (sameSub) return sameSub;
  }
  return candidates[0];
}

async function findNextSubjectLesson(sourceLesson) {
  const inCurrentWeek = findNextLessonInList(state.schedule?.lessons || [], sourceLesson);
  if (inCurrentWeek) return inCurrentWeek;
  if (!state.group || !state.weekStart) return null;

  for (let offset = 1; offset <= 3; offset++) {
    const nextWeekStart = addDays(state.weekStart, offset * 7);
    try {
      const data = await api.schedule(state.group.id, nextWeekStart, addDays(nextWeekStart, 6));
      const match = findNextLessonInList(data?.lessons || [], sourceLesson);
      if (match) return match;
    } catch {
      /* пробуем следующую неделю */
    }
  }
  return null;
}

function draftFilesList(draft) {
  if (!draft) return [];
  return [...draft.existing, ...draft.pending.map((item) => item.meta)];
}

function refreshNoteFilesUI() {
  const listEl = $('#note-files-list');
  if (!listEl || !state.noteDraft) return;
  listEl.innerHTML = noteAttachmentsListHTML(draftFilesList(state.noteDraft), state.noteDraft.previewUrls);
}

function generateNoteFileId() {
  return `nf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function handleNoteFilesSelected(fileList) {
  if (!state.noteDraft || !fileList || !fileList.length) return;
  const draft = state.noteDraft;
  const files = Array.from(fileList);
  let added = 0;

  for (const file of files) {
    if (draft.existing.length + draft.pending.length >= NOTE_MAX_FILES) {
      showToast(`Можно прикрепить не более ${NOTE_MAX_FILES} файлов`, 'error');
      break;
    }
    if (file.size > NOTE_MAX_FILE_SIZE) {
      showToast(`Файл «${file.name}» больше 15 МБ`, 'error');
      continue;
    }
    const id = generateNoteFileId();
    const meta = {
      id,
      name: file.name || 'Файл',
      type: file.type || '',
      size: file.size || 0,
    };
    if (isImageType(meta.type, meta.name)) {
      draft.previewUrls[id] = URL.createObjectURL(file);
    }
    draft.pending.push({ id, meta, blob: file });
    added++;
  }

  const input = $('#note-file-input');
  if (input) input.value = '';
  if (added) refreshNoteFilesUI();
}

function removeNoteDraftFile(fileId) {
  const draft = state.noteDraft;
  if (!draft || !fileId) return;

  const pendingIdx = draft.pending.findIndex((item) => item.id === fileId);
  if (pendingIdx >= 0) {
    draft.pending.splice(pendingIdx, 1);
    if (draft.previewUrls[fileId]) {
      URL.revokeObjectURL(draft.previewUrls[fileId]);
      delete draft.previewUrls[fileId];
    }
    refreshNoteFilesUI();
    return;
  }

  const existingIdx = draft.existing.findIndex((item) => item.id === fileId);
  if (existingIdx >= 0) {
    draft.existing.splice(existingIdx, 1);
    if (!draft.removedIds.includes(fileId)) draft.removedIds.push(fileId);
    if (draft.previewUrls[fileId]) {
      URL.revokeObjectURL(draft.previewUrls[fileId]);
      delete draft.previewUrls[fileId];
    }
    refreshNoteFilesUI();
  }
}

async function resolveDraftFileBlob(fileId) {
  const draft = state.noteDraft;
  if (!draft || !fileId) return null;
  const pending = draft.pending.find((item) => item.id === fileId);
  if (pending) return { blob: pending.blob, meta: pending.meta };
  const existing = draft.existing.find((item) => item.id === fileId);
  if (existing) {
    const blob = await getNoteFile(fileId);
    return blob ? { blob, meta: existing } : null;
  }
  return null;
}

async function viewNoteFile(fileId) {
  const draft = state.noteDraft;
  const root = $('#modal-root');
  if (!draft || !root || !fileId) return;

  const meta = draftFilesList(draft).find((item) => item.id === fileId);
  if (!meta) return;

  let url = draft.previewUrls[fileId];
  if (!url) {
    const found = await resolveDraftFileBlob(fileId);
    if (!found) {
      showToast('Файл не найден в хранилище', 'error');
      return;
    }
    url = URL.createObjectURL(found.blob);
    if (state.noteDraft !== draft) {
      URL.revokeObjectURL(url);
      return;
    }
    draft.previewUrls[fileId] = url;
  }

  closeNoteLightbox();
  root.insertAdjacentHTML('beforeend', noteLightboxHTML({ url, name: meta.name, id: fileId }));
}

function closeNoteLightbox() {
  const box = $('.note-lightbox');
  if (box) box.remove();
}

async function downloadNoteFile(fileId) {
  const found = await resolveDraftFileBlob(fileId);
  if (!found) {
    showToast('Не удалось загрузить файл', 'error');
    return;
  }
  const url = URL.createObjectURL(found.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = found.meta.name || 'file';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openNoteModal(lessonId) {
  if (!state.group || !state.schedule) return;
  const lesson = (state.schedule.lessons || []).find((item) => String(item.id) === String(lessonId));
  if (!lesson) return;
  const key = lessonNoteKey(state.group.id, lesson);
  const note = state.notes[key] || null;
  const nextInWeek = findNextLessonInList(state.schedule.lessons || [], lesson);
  const nextDateLabel = nextInWeek
    ? `${weekdayShort(nextInWeek.date, true)}, ${formatDateFull(nextInWeek.date)}`
    : '';
  const existingFiles = Array.isArray(note?.files) ? note.files.map((f) => ({ ...f })) : [];
  const draft = { existing: existingFiles, pending: [], removedIds: [], previewUrls: {} };

  state.activeNoteLesson = lesson;
  state.noteDraft = draft;
  state.noteSaving = false;
  openModal(noteModalHTML({ lesson, note, nextDateLabel, files: existingFiles, previewUrls: draft.previewUrls }));

  const imageFiles = existingFiles.filter((file) => isImageType(file.type, file.name));
  if (imageFiles.length) {
    Promise.all(
      imageFiles.map(async (file) => {
        const blob = await getNoteFile(file.id);
        if (!blob || state.noteDraft !== draft || !draft.existing.some((it) => it.id === file.id)) return;
        draft.previewUrls[file.id] = URL.createObjectURL(blob);
      })
    ).then(() => {
      if (state.noteDraft === draft) refreshNoteFilesUI();
    });
  }
}

async function saveLessonNote(targetMode) {
  if (state.noteSaving || !state.group || !state.activeNoteLesson) return;
  const textarea = $('#note-text');
  const text = (textarea?.value || '').trim();
  const important = Boolean($('#note-important')?.checked);
  const draft = state.noteDraft || { existing: [], pending: [], removedIds: [], previewUrls: {} };
  const keptExisting = draft.existing.map((f) => ({ ...f }));
  const pendingItems = draft.pending.slice();
  const finalFiles = [...keptExisting, ...pendingItems.map((item) => ({ ...item.meta }))];

  if (!text && !finalFiles.length) {
    showToast('Введите текст заметки или прикрепите файл', 'error');
    textarea?.focus();
    return;
  }

  const lesson = state.activeNoteLesson;
  const currentKey = lessonNoteKey(state.group.id, lesson);
  const isEdit = hasNoteContent(state.notes[currentKey]);

  state.noteSaving = true;
  const nextBtn = $('[data-note-save="next"]');
  const currentBtn = $('[data-note-save="current"]');
  const originalNextLabel = nextBtn?.textContent || 'На следующий урок';
  const originalCurrentLabel = currentBtn?.textContent || 'На текущий урок';
  if (nextBtn) {
    nextBtn.disabled = true;
    if (targetMode === 'next') nextBtn.textContent = 'Ищем урок…';
  }
  if (currentBtn) {
    currentBtn.disabled = true;
    if (targetMode === 'current' && pendingItems.length) currentBtn.textContent = 'Сохраняем…';
  }

  try {
    for (const item of pendingItems) {
      await putNoteFile(item.id, item.blob);
    }

    if (targetMode === 'current') {
      if (draft.removedIds.length) await deleteNoteFiles(draft.removedIds);
      state.notes[currentKey] = {
        text,
        important,
        files: finalFiles,
        updatedAt: Date.now(),
      };
      storage.set(NOTES_KEY, state.notes);
      closeModal();
      render();
      showToast(isEdit ? 'Заметка сохранена' : 'Заметка добавлена на текущий урок');
      return;
    }

    const nextLesson = await findNextSubjectLesson(lesson);
    if (!nextLesson) {
      if (pendingItems.length) await deleteNoteFiles(pendingItems.map((item) => item.id));
      showToast('Следующий урок не найден — добавьте на текущий', 'error');
      return;
    }
    const nextKey = lessonNoteKey(state.group.id, nextLesson);
    const existing = state.notes[nextKey];
    const mergedText =
      existing?.text && text ? `${existing.text}\n${text}` : existing?.text || text;
    const mergedFiles = [...(Array.isArray(existing?.files) ? existing.files : []), ...finalFiles];
    state.notes[nextKey] = {
      text: mergedText,
      important: Boolean(existing?.important || important),
      files: mergedFiles,
      updatedAt: Date.now(),
    };
    storage.set(NOTES_KEY, state.notes);
    const dateLabel = `${weekdayShort(nextLesson.date, true)}, ${formatDateFull(nextLesson.date)}`;
    closeModal();
    render();
    showToast(`Добавлено на следующий урок (${dateLabel})`);
  } catch (err) {
    showToast(err?.message || 'Не удалось сохранить файлы', 'error');
  } finally {
    state.noteSaving = false;
    if (nextBtn && document.contains(nextBtn)) {
      nextBtn.disabled = false;
      nextBtn.textContent = originalNextLabel;
    }
    if (currentBtn && document.contains(currentBtn)) {
      currentBtn.disabled = false;
      currentBtn.textContent = originalCurrentLabel;
    }
  }
}

function deleteLessonNote() {
  if (!state.group || !state.activeNoteLesson) return;
  const key = lessonNoteKey(state.group.id, state.activeNoteLesson);
  const existing = state.notes[key];
  if (existing) {
    const fileIds = (Array.isArray(existing.files) ? existing.files : []).map((f) => f.id);
    if (fileIds.length) deleteNoteFiles(fileIds);
    delete state.notes[key];
    storage.set(NOTES_KEY, state.notes);
  }
  closeModal();
  render();
  showToast('Заметка удалена');
}

function openWinterBallModal() {
  openModal(winterBallModalHTML());
}

function openWidgetModal() {
  const isAndroid = /android/i.test(navigator.userAgent || '');
  state.widgetModal = {
    os: isAndroid ? 'android' : 'ios',
    theme: currentTheme(),
    groupName: state.group?.name || state.groups[0]?.name || '921-ИСиП',
  };
  renderWidgetModal();
}

function renderWidgetModal() {
  openModal(
    widgetModalHTML({
      ...state.widgetModal,
      groups: state.groups,
      origin: location.origin,
    })
  );
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => fallbackCopy(text)
    );
  }
  return Promise.resolve(fallbackCopy(text));
}

function getSeenUpdateIds() {
  const saved = storage.get(SEEN_UPDATES_KEY, []);
  const set = new Set(Array.isArray(saved) ? saved : []);
  if (storage.get('kpk:update-notes-seen', false)) {
    set.add('notes');
  }
  if (storage.get('kpk:update-v2-seen', false)) {
    set.add('notes');
    set.add('session');
  }
  return set;
}

function markUpdatesSeen(slides) {
  const set = getSeenUpdateIds();
  for (const slide of slides || []) {
    if (slide?.id) set.add(slide.id);
  }
  storage.set(SEEN_UPDATES_KEY, [...set]);
}

/**
 * Показывает одноразовое окно только с непросмотренными обновлениями сайта.
 */
function maybeOpenUpdateModal() {
  if ($('.modal')) return false;
  const seen = getSeenUpdateIds();
  const unseen = UPDATE_SLIDES.filter((slide) => !seen.has(slide.id));
  if (!unseen.length) return false;
  state.activeUpdateSlides = unseen;
  openModal(updateModalHTML(unseen, 0));
  return true;
}

function goUpdateModalStep(step) {
  const root = $('#modal-root');
  const slides = state.activeUpdateSlides || UPDATE_SLIDES;
  if (!root || !slides.length) return;
  root.innerHTML = updateModalHTML(slides, step);
  requestAnimationFrame(() => {
    const btn = root.querySelector('.update-modal__actions .btn--primary');
    if (btn) btn.focus({ preventScroll: true });
  });
}

/**
 * Показывает приглашение на сайт зимнего бала, если с последнего закрытия прошло больше 2 дней.
 */
function maybeOpenWinterBallModal() {
  if (!WINTER_BALL_PROMO_ENABLED) return;
  if ($('.modal')) return;
  const dismissedAt = Number(storage.get(WINTER_BALL_DISMISSED_KEY, 0)) || 0;
  if (Date.now() - dismissedAt < WINTER_BALL_TTL_MS) return;
  openWinterBallModal();
}

function openPicker() {
  if (!state.ready) return;
  state.pickerQuery = '';
  state.pickerSpecialty = 'all';
  openModal(pickerModalHTML(state));
}

function openTeacherModal(id) {
  const teacher = state.teachers.find((item) => item.id === id);
  if (!teacher) return;
  openModal(teacherModalHTML(teacher));
}

function refreshGroupUI() {
  const list = $('#group-list');
  if (!list) return;
  const filtered = filterGroups(state.groups, {
    query: state.pickerQuery,
    specialty: state.pickerSpecialty,
    favorites: state.favorites,
  });
  list.innerHTML = groupListHTML(filtered, {
    currentName: state.group?.name,
    favorites: state.favorites,
  });

  const chips = $('.welcome__panel .picker__chips') || $('.picker .picker__chips');
  if (chips) {
    chips.innerHTML = specialtyChips(state.groups, {
      active: state.pickerSpecialty,
      favorites: state.favorites,
    });
  }

  const count = $('#picker-count');
  if (count) count.textContent = `${filtered.length} групп`;
}

function toggleFavorite(name) {
  const set = new Set(state.favorites);
  if (set.has(name)) set.delete(name);
  else set.add(name);
  state.favorites = [...set];
  storage.set(FAVORITES_KEY, state.favorites);
  if (state.pickerSpecialty === 'fav' && !state.favorites.length) {
    state.pickerSpecialty = 'all';
  }
  refreshGroupUI();
}

/* ------------------------------------------------------------------ */
/* Действия                                                            */
/* ------------------------------------------------------------------ */

function selectGroup(name) {
  const group = state.groups.find((item) => item.name === name);
  if (!group) return;
  storage.set(CURRENT_WEEK_KEY, group.name);
  closeModal();
  if (state.route.name === 'session') {
    state.group = group;
    trackVisit('session');
    render();
    loadSession(group, { token: routeToken });
    return;
  }
  const hash = groupHash(group, currentMonday());
  if (location.hash === hash) applyRoute();
  else location.hash = hash;
}

function goWeek(direction) {
  const now = collegeNow();
  let target;
  if (direction === 'today') {
    target = startOfWeek(now.date);
  } else {
    target = addDays(state.weekStart, 7 * Number(direction));
  }
  if (state.route.name === 'teacher' && state.teacher) {
    navigate(teacherHash(state.teacher, target));
  } else if (state.group) {
    navigate(groupHash(state.group, target));
  }
}

async function refreshData() {
  if (state.syncing) return;
  state.syncing = true;
  render();
  let refreshWarning = '';
  try {
    try {
      await api.refresh();
    } catch (err) {
      refreshWarning = err.message || '';
    }
    const bootstrap = await api.bootstrap();
    state.meta = bootstrap.meta;
    state.groups = bootstrap.groups;
    state.teachers = bootstrap.teachers;
    state.rooms = bootstrap.rooms || state.rooms;
    if (state.group) {
      state.group =
        state.groups.find((item) => item.id === state.group.id) || state.group;
    }
    if (state.route.name === 'teacher' && state.teacher) {
      state.teacher =
        state.teachers.find((item) => item.id === state.teacher.id) || state.teacher;
    }

    if (state.route.name === 'schedule' && state.group) {
      const data = await api.schedule(
        state.group.id,
        state.weekStart,
        addDays(state.weekStart, 6),
        { fresh: true }
      );
      state.schedule = data;
      state.stale = Boolean(data.stale);
      if (state.weekStart === currentMonday()) {
        state.liveSchedule = data;
        state.liveWeekStart = state.weekStart;
      }
    } else if (state.route.name === 'teacher' && state.teacher) {
      const data = await api.teacherSchedule(
        state.teacher.scheduleId,
        state.weekStart,
        addDays(state.weekStart, 6),
        { fresh: true }
      );
      state.teacherSchedule = data;
      if (state.weekStart === currentMonday()) {
        state.teacherLiveSchedule = data;
        state.teacherLiveWeekStart = state.weekStart;
      }
    } else if (state.route.name === 'map') {
      await loadRooms(state.map.floor, { fresh: true });
    } else if (state.route.name === 'session' && state.group) {
      await loadSession(state.group, { fresh: true });
    }
    state.stale = false;
    showToast(
      refreshWarning ? 'Расписание обновлено, справочник — из кэша' : 'Данные обновлены'
    );
  } catch (err) {
    showToast(err.message || 'Не удалось обновить данные', 'error');
  } finally {
    state.syncing = false;
    render();
  }
}

function updateTeacherGrid() {
  const wrap = $('#teacher-grid-wrap');
  if (!wrap) return;
  wrap.innerHTML = teacherGridHTML(state);
  const filtered = filterTeachers(state.teachers, state.filters);
  const count = $('#teachers-count');
  if (count) {
    const forms = ['преподаватель', 'преподавателя', 'преподавателей'];
    const n = filtered.length;
    const mod10 = n % 10;
    const mod100 = n % 100;
    let word = forms[2];
    if (mod10 === 1 && mod100 !== 11) word = forms[0];
    else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) word = forms[1];
    count.textContent = `${n} ${word}`;
  }
  const clear = $('[data-clear-teacher-search]');
  if (clear) clear.hidden = !state.filters.query;
}

const handleTeacherSearch = debounce(() => updateTeacherGrid(), 110);

/* ------------------------------------------------------------------ */
/* Тосты                                                               */
/* ------------------------------------------------------------------ */

function showToast(message, type = 'info') {
  const root = $('#toast-root');
  if (!root) return;
  const node = document.createElement('div');
  node.className = `toast ${type === 'error' ? 'toast--error' : ''}`;
  node.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#i-${type === 'error' ? 'alert' : 'check'}"></use></svg><span>${e(message)}</span>`;
  root.appendChild(node);
  setTimeout(() => {
    node.classList.add('is-leaving');
    setTimeout(() => node.remove(), 220);
  }, 3200);
}

const SHARE_DISMISSED_KEY = 'kpk:share-dismissed-at';
const SHARE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function copyShareLink() {
  const link = `${location.origin}/`;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(link).then(
      () => true,
      () => fallbackCopy(link)
    );
  }
  return Promise.resolve(fallbackCopy(link));
}

function fallbackCopy(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

function setupShareBanner() {
  const banner = $('#share-banner');
  if (!banner) return;
  const dismissedAt = Number(storage.get(SHARE_DISMISSED_KEY, 0)) || 0;
  if (Date.now() - dismissedAt < SHARE_TTL_MS) return;

  banner.hidden = false;
  requestAnimationFrame(() => banner.classList.add('is-visible'));

  const copyButton = banner.querySelector('[data-share-copy]');
  const closeButton = banner.querySelector('[data-share-close]');

  copyButton?.addEventListener('click', async () => {
    const copied = await copyShareLink();
    showToast(copied ? 'Ссылка скопирована' : 'Не удалось скопировать ссылку', copied ? 'info' : 'error');
  });

  closeButton?.addEventListener('click', () => {
    storage.set(SHARE_DISMISSED_KEY, Date.now());
    banner.classList.remove('is-visible');
    banner.classList.add('is-hiding');
    setTimeout(() => {
      banner.hidden = true;
      banner.classList.remove('is-hiding');
    }, 220);
  });
}

/**
 * Лёгкий ненавязчивый снегопад на фоне (уважает prefers-reduced-motion и скрытие вкладки).
 */
function setupSnowfall() {
  const canvas = $('#ny-snow');
  if (!canvas) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let width = 0;
  let height = 0;
  let flakes = [];
  let rafId = 0;
  let lastTs = 0;

  function makeFlake(randomY = false) {
    return {
      x: Math.random() * width,
      y: randomY ? Math.random() * height : -8 - Math.random() * 24,
      r: 1.2 + Math.random() * 2.1,
      vy: 14 + Math.random() * 22,
      vx: -6 + Math.random() * 12,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.25 + Math.random() * 0.45,
    };
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const targetCount = width < 640 ? 24 : 38;
    if (flakes.length < targetCount) {
      while (flakes.length < targetCount) flakes.push(makeFlake(true));
    } else if (flakes.length > targetCount) {
      flakes.length = targetCount;
    }
  }

  function frame(ts) {
    if (document.hidden) {
      rafId = 0;
      lastTs = 0;
      return;
    }
    const dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.05) : 0.016;
    lastTs = ts;

    ctx.clearRect(0, 0, width, height);
    const dark = currentTheme() === 'dark';
    const rgb = dark ? '226, 239, 255' : '118, 152, 214';

    for (const f of flakes) {
      f.phase += dt * 0.9;
      f.y += f.vy * dt;
      f.x += (f.vx + Math.sin(f.phase) * 9) * dt;

      if (f.y > height + 10) {
        f.y = -8;
        f.x = Math.random() * width;
      } else if (f.x < -10) {
        f.x = width + 8;
      } else if (f.x > width + 10) {
        f.x = -8;
      }

      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${rgb}, ${(dark ? f.alpha : f.alpha * 0.65).toFixed(2)})`;
      ctx.fill();
    }

    rafId = requestAnimationFrame(frame);
  }

  function start() {
    if (!rafId && !document.hidden) {
      lastTs = 0;
      rafId = requestAnimationFrame(frame);
    }
  }

  resize();
  window.addEventListener('resize', debounce(resize, 180));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) start();
  });
  start();
}

/* ------------------------------------------------------------------ */
/* Живой таймер                                                        */
/* ------------------------------------------------------------------ */

function updateCountdowns(live, now) {
  const count = $('[data-countdown]');
  if (count) {
    if (live.kind === 'lesson' || live.kind === 'break' || live.kind === 'before') {
      count.textContent = formatCountdown(live.targetSeconds - now.seconds);
    }
  }
  const progress = $('[data-progress]');
  if (progress && (live.kind === 'lesson' || live.kind === 'break')) {
    const total = live.totalSeconds || 1;
    const elapsed = Math.max(0, Math.min(total, now.seconds - live.startMin * 60));
    progress.style.width = `${Math.max(2, Math.min(100, (elapsed / total) * 100))}%`;
  }
}

function tick() {
  if (!state.ready) return;
  if (state.route.name !== 'schedule' && state.route.name !== 'teacher') return;

  const now = collegeNow();
  const lessons = getLiveLessons();
  const live = computeLive(lessons, now);
  const signature = liveSignature(live, now);

  if (signature !== state.liveSig) {
    if (!document.querySelector('.modal')) {
      state.liveSig = signature;
      render();
    } else {
      updateCountdowns(live, now);
    }
  } else {
    updateCountdowns(live, now);
  }
}

async function autoRefresh() {
  if (!state.ready || state.syncing) return;
  if (document.querySelector('.modal')) return;
  if (state.route.name === 'schedule' && state.group && state.weekStart === currentMonday()) {
    try {
      const data = await api.schedule(
        state.group.id,
        state.weekStart,
        addDays(state.weekStart, 6)
      );
      state.schedule = data;
      state.liveSchedule = data;
      state.liveWeekStart = state.weekStart;
      state.stale = Boolean(data.stale);
      render();
    } catch {
      /* тихо игнорируем */
    }
  } else if (
    state.route.name === 'teacher' &&
    state.teacher &&
    state.weekStart === currentMonday()
  ) {
    try {
      const data = await api.teacherSchedule(
        state.teacher.scheduleId,
        state.weekStart,
        addDays(state.weekStart, 6)
      );
      state.teacherSchedule = data;
      state.teacherLiveSchedule = data;
      state.teacherLiveWeekStart = state.weekStart;
      render();
    } catch {
      /* ignore */
    }
  } else if (state.route.name === 'map') {
    await loadRooms(state.map.floor, { silent: true });
  }
}

/* ------------------------------------------------------------------ */
/* События                                                             */
/* ------------------------------------------------------------------ */

function openAdminLoginModal(error = '') {
  openModal(adminLoginModalHTML({ error }));
  requestAnimationFrame(() => {
    const input = $('#admin-password');
    if (input) input.focus({ preventScroll: true });
  });
}

async function submitAdminLogin(password) {
  const pwd = String(password || '');
  if (!pwd) {
    openAdminLoginModal('Введите пароль');
    return;
  }
  openModal(adminLoginModalHTML({ loading: true }));
  try {
    const stats = await api.adminStats(pwd);
    state.adminPassword = pwd;
    openModal(adminPanelModalHTML(stats));
  } catch (err) {
    openAdminLoginModal(err?.message || 'Неверный пароль');
  }
}

async function refreshAdminStats() {
  if (!state.adminPassword) return;
  try {
    const stats = await api.adminStats(state.adminPassword);
    if ($('[data-modal="admin-panel"]')) {
      openModal(adminPanelModalHTML(stats));
      showToast('Статистика обновлена');
    }
  } catch (err) {
    showToast(err?.message || 'Не удалось обновить статистику', 'error');
  }
}

function onDocumentClick(event) {
  const target = event.target;

  const brandLink = target.closest('#brand-link');
  if (brandLink) {
    brandClickCount++;
    clearTimeout(brandClickTimer);
    brandClickTimer = setTimeout(() => {
      brandClickCount = 0;
    }, 2500);
    if (brandClickCount >= 2) {
      event.preventDefault();
    }
    if (brandClickCount >= 15) {
      brandClickCount = 0;
      clearTimeout(brandClickTimer);
      openAdminLoginModal();
      return;
    }
    if (brandClickCount >= 2) return;
  }

  const adminRefreshBtn = target.closest('[data-admin-refresh]');
  if (adminRefreshBtn) {
    refreshAdminStats();
    return;
  }

  const closeLightbox = target.closest('[data-close-lightbox]');
  if (closeLightbox) {
    closeNoteLightbox();
    return;
  }

  const removeNoteFileBtn = target.closest('[data-note-file-remove]');
  if (removeNoteFileBtn) {
    removeNoteDraftFile(removeNoteFileBtn.dataset.noteFileRemove);
    return;
  }

  const viewNoteFileBtn = target.closest('[data-note-file-view]');
  if (viewNoteFileBtn) {
    viewNoteFile(viewNoteFileBtn.dataset.noteFileView);
    return;
  }

  const downloadNoteFileBtn = target.closest('[data-note-file-download]');
  if (downloadNoteFileBtn) {
    downloadNoteFile(downloadNoteFileBtn.dataset.noteFileDownload);
    return;
  }

  const closeButton = target.closest('[data-close-modal]');
  if (closeButton) {
    closeModal();
    return;
  }

  const updateStepButton = target.closest('[data-update-step]');
  if (updateStepButton) {
    goUpdateModalStep(Number(updateStepButton.dataset.updateStep));
    return;
  }

  const winterBallVisit = target.closest('[data-winter-ball-visit]');
  if (winterBallVisit) {
    closeModal();
    return;
  }

  const openNoteButton = target.closest('[data-open-note]');
  if (openNoteButton) {
    openNoteModal(openNoteButton.dataset.openNote);
    return;
  }

  const saveNoteButton = target.closest('[data-note-save]');
  if (saveNoteButton) {
    saveLessonNote(saveNoteButton.dataset.noteSave);
    return;
  }

  const deleteNoteButton = target.closest('[data-note-delete]');
  if (deleteNoteButton) {
    deleteLessonNote();
    return;
  }

  const sessionItemButton = target.closest('[data-session-item]');
  if (sessionItemButton) {
    openSessionGradeModal(sessionItemButton.dataset.sessionItem);
    return;
  }

  const sessionGradeButton = target.closest('[data-session-grade]');
  if (sessionGradeButton) {
    setSessionGrade(sessionGradeButton.dataset.sessionGrade);
    return;
  }

  const sessionClearButton = target.closest('[data-session-clear]');
  if (sessionClearButton) {
    clearSessionGrade();
    return;
  }

  const openAttendanceButton = target.closest('[data-open-attendance]');
  if (openAttendanceButton) {
    openAttendanceModal(openAttendanceButton.dataset.openAttendance || null);
    return;
  }

  const attHoursChip = target.closest('[data-att-hours]');
  if (attHoursChip) {
    const input = $('#att-hours');
    if (input) input.value = attHoursChip.dataset.attHours;
    for (const btn of $$('[data-att-hours]')) {
      btn.classList.toggle('is-selected', btn === attHoursChip);
    }
    return;
  }

  const attReasonBtn = target.closest('[data-att-reason]');
  if (attReasonBtn) {
    for (const btn of $$('[data-att-reason]')) {
      btn.classList.toggle('is-selected', btn === attReasonBtn);
    }
    return;
  }

  const attSaveBtn = target.closest('[data-att-save]');
  if (attSaveBtn) {
    saveAttendanceEntry();
    return;
  }

  const attDeleteBtn = target.closest('[data-att-delete]');
  if (attDeleteBtn) {
    deleteAttendanceEntry(attDeleteBtn.dataset.attDelete || null);
    return;
  }

  const openSickBtn = target.closest('[data-open-sick-leave]');
  if (openSickBtn) {
    openSickLeaveModal();
    return;
  }

  const sickTypeBtn = target.closest('[data-sick-type]');
  if (sickTypeBtn) {
    for (const btn of $$('[data-sick-type]')) {
      btn.classList.toggle('is-selected', btn === sickTypeBtn);
    }
    return;
  }

  const sickSaveBtn = target.closest('[data-sick-save]');
  if (sickSaveBtn) {
    saveSickLeave();
    return;
  }

  const sickDeleteBtn = target.closest('[data-sick-delete]');
  if (sickDeleteBtn) {
    deleteSickLeave(sickDeleteBtn.dataset.sickDelete);
    return;
  }

  const attMonthBtn = target.closest('[data-att-month]');
  if (attMonthBtn) {
    shiftAttendanceMonth(attMonthBtn.dataset.attMonth);
    return;
  }

  const teacherScheduleButton = target.closest('[data-teacher-schedule]');
  if (teacherScheduleButton) {
    const id = teacherScheduleButton.dataset.teacherSchedule;
    const teacher = state.teachers.find((item) => String(item.scheduleId) === String(id));
    if (teacher) {
      closeModal();
      navigate(teacherHash(teacher, currentMonday()));
    }
    return;
  }

  const favorite = target.closest('[data-fav]');
  if (favorite) {
    event.preventDefault();
    event.stopPropagation();
    toggleFavorite(favorite.dataset.fav);
    return;
  }

  const groupRow = target.closest('[data-group]');
  if (groupRow) {
    selectGroup(groupRow.dataset.group);
    return;
  }

  const specialty = target.closest('[data-specialty]');
  if (specialty) {
    state.pickerSpecialty = specialty.dataset.specialty;
    refreshGroupUI();
    return;
  }

  const weekButton = target.closest('[data-week]');
  if (weekButton && !weekButton.disabled) {
    goWeek(weekButton.dataset.week);
    return;
  }

  const dayTab = target.closest('[data-day-tab]');
  if (dayTab) {
    state.mobileDay = dayTab.dataset.dayTab;
    for (const tab of $$('.day-tab')) {
      const active = tab.dataset.dayTab === state.mobileDay;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    for (const column of $$('.day-col')) {
      column.classList.toggle('is-mobile-active', column.dataset.day === state.mobileDay);
    }
    return;
  }

  const dateButton = target.closest('[data-map-date]');
  if (dateButton) {
    const date = dateButton.dataset.mapDate;
    if (date && date !== state.map.date) {
      state.map.date = date;
      state.map.selectedRoom = null;
      state.map.error = null;
      render();
      loadRooms(state.map.floor, { date });
    }
    return;
  }

  const floorButton = target.closest('[data-floor]');
  if (floorButton) {
    const floor = Number(floorButton.dataset.floor);
    if ([1, 2, 3, 4].includes(floor) && floor !== state.map.floor) {
      state.map.floor = floor;
      state.map.selectedRoom = null;
      state.map.error = null;
      history.replaceState(null, '', `#/map/${floor}`);
      render();
      loadRooms(floor);
    }
    return;
  }

  const mapRefresh = target.closest('[data-map-refresh]');
  if (mapRefresh) {
    loadRooms(state.map.floor, { fresh: true });
    return;
  }

  const roomButton = target.closest('[data-room-id]');
  if (roomButton) {
    state.map.selectedRoom = roomButton.dataset.roomId;
    render();
    return;
  }

  const teacherCard = target.closest('[data-teacher]');
  if (teacherCard) {
    openTeacherModal(teacherCard.dataset.teacher);
    return;
  }

  const mode = target.closest('[data-teacher-mode]');
  if (mode) {
    state.filters.mode = mode.dataset.teacherMode;
    render();
    return;
  }

  const clearSearch = target.closest('[data-clear-teacher-search]');
  if (clearSearch) {
    state.filters.query = '';
    const input = $('#teacher-search');
    if (input) input.value = '';
    updateTeacherGrid();
    return;
  }

  const resetFilters = target.closest('[data-reset-teacher-filters]');
  if (resetFilters) {
    state.filters = { query: '', mode: 'all', department: 'all' };
    render();
    return;
  }

  const retry = target.closest('[data-retry]');
  if (retry) {
    retryData();
    return;
  }

  const refresh = target.closest('[data-refresh]');
  if (refresh) {
    refreshData();
    return;
  }

  const openPickerButton = target.closest('[data-open-picker]');
  if (openPickerButton) {
    openPicker();
    return;
  }

  const openWinterBallButton = target.closest('[data-open-winter-ball]');
  if (openWinterBallButton) {
    openWinterBallModal();
    return;
  }

  const openWidgetButton = target.closest('[data-open-widget]');
  if (openWidgetButton) {
    openWidgetModal();
    return;
  }

  const widgetOsBtn = target.closest('[data-widget-os]');
  if (widgetOsBtn) {
    state.widgetModal.os = widgetOsBtn.dataset.widgetOs === 'android' ? 'android' : 'ios';
    renderWidgetModal();
    return;
  }

  const widgetThemeBtn = target.closest('[data-widget-theme]');
  if (widgetThemeBtn) {
    const nextTheme = widgetThemeBtn.dataset.widgetTheme;
    state.widgetModal.theme = nextTheme === 'light' || nextTheme === 'glass' ? nextTheme : 'dark';
    renderWidgetModal();
    return;
  }

  const copyScriptBtn = target.closest('[data-widget-copy-script]');
  if (copyScriptBtn) {
    const code = buildScriptableCode({
      origin: location.origin,
      groupName: state.widgetModal.groupName,
      theme: state.widgetModal.theme,
    });
    copyText(code).then((ok) =>
      showToast(ok ? 'Скрипт для Scriptable скопирован' : 'Не удалось скопировать скрипт', ok ? 'info' : 'error')
    );
    return;
  }

  const copyWidgetUrlBtn = target.closest('[data-widget-copy-url]');
  if (copyWidgetUrlBtn) {
    const url = `${location.origin}/widget.html?group=${encodeURIComponent(state.widgetModal.groupName)}&theme=${state.widgetModal.theme}`;
    copyText(url).then((ok) =>
      showToast(ok ? 'Ссылка на виджет скопирована' : 'Не удалось скопировать ссылку', ok ? 'info' : 'error')
    );
    return;
  }

  if (target.closest('#group-pill')) {
    openPicker();
    return;
  }

  if (target.closest('#theme-toggle')) {
    toggleTheme();
    return;
  }
}

function onDocumentInput(event) {
  const target = event.target;
  if (target.id === 'group-search') {
    state.pickerQuery = target.value;
    refreshGroupUI();
  } else if (target.id === 'teacher-search') {
    state.filters.query = target.value;
    handleTeacherSearch();
  }
}

function onDocumentChange(event) {
  const target = event.target;
  if (target.id === 'department-filter') {
    state.filters.department = target.value;
    state.filters.query = $('#teacher-search')?.value ?? state.filters.query;
    updateTeacherGrid();
  } else if (target.id === 'note-file-input') {
    handleNoteFilesSelected(target.files);
  } else if (target.id === 'widget-group-select') {
    state.widgetModal.groupName = target.value;
    renderWidgetModal();
  }
}

function onDocumentKeydown(event) {
  if (event.key === 'Escape') {
    if ($('.note-lightbox')) {
      closeNoteLightbox();
      return;
    }
    if ($('.modal')) closeModal();
    return;
  }

  if ($('.modal') && event.key === 'Tab') {
    const focusable = $$(
      '.modal button:not([disabled]), .modal a[href], .modal input, .modal select, .modal textarea, .modal [tabindex="0"]'
    ).filter((element) => element.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
    return;
  }

  const favoriteTarget = event.target.closest('[data-fav]');
  if (favoriteTarget && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    toggleFavorite(favoriteTarget.dataset.fav);
    return;
  }

  const groupTarget = event.target.closest('.group-option');
  if (groupTarget && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    selectGroup(groupTarget.dataset.group);
    return;
  }

  const roomTarget = event.target.closest('[data-room-id]');
  if (roomTarget && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    state.map.selectedRoom = roomTarget.dataset.roomId;
    render();
    return;
  }

  if (event.target.id === 'group-search') {
    const options = $$('#group-list .group-option');
    if (!options.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      let index = options.findIndex((option) => option.classList.contains('is-active'));
      if (index < 0) index = event.key === 'ArrowDown' ? -1 : 0;
      index =
        event.key === 'ArrowDown'
          ? (index + 1) % options.length
          : (index - 1 + options.length) % options.length;
      options.forEach((option) => option.classList.remove('is-active'));
      options[index].classList.add('is-active');
      options[index].scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const active = options.find((option) => option.classList.contains('is-active')) || options[0];
      if (active) selectGroup(active.dataset.group);
    }
  }
}

function retryData() {
  if (state.bootstrapError) {
    state.bootstrapError = null;
    state.ready = false;
    render();
    init();
    return;
  }
  applyRoute();
}

/* ------------------------------------------------------------------ */
/* Инициализация                                                       */
/* ------------------------------------------------------------------ */

async function init() {
  applyTheme(currentTheme());
  setupSnowfall();
  setupShareBanner();
  render();

  try {
    const data = await api.bootstrap();
    state.meta = data.meta;
    state.groups = data.groups || [];
    state.teachers = data.teachers || [];
    state.rooms = data.rooms || null;
    state.ready = true;
    state.bootstrapError = null;
    await applyRoute();
    trackVisit(state.route.name);
    if (!maybeOpenUpdateModal()) {
      maybeOpenWinterBallModal();
    }

    if (!liveTimer) liveTimer = setInterval(tick, 1000);
    if (!autoRefreshTimer) autoRefreshTimer = setInterval(autoRefresh, 120000);
  } catch (err) {
    state.bootstrapError = err.message || 'Не удалось загрузить данные';
    state.ready = false;
    render();
  }
}

function onDocumentSubmit(event) {
  if (event.target?.id === 'admin-login-form') {
    event.preventDefault();
    const pwd = $('#admin-password')?.value || '';
    submitAdminLogin(pwd);
  }
}

document.addEventListener('click', onDocumentClick);
document.addEventListener('submit', onDocumentSubmit);
document.addEventListener('input', onDocumentInput);
document.addEventListener('change', onDocumentChange);
document.addEventListener('keydown', onDocumentKeydown);

window.addEventListener('hashchange', () => {
  applyRoute().then(() => trackVisit(state.route.name));
});

window.addEventListener('resize', () => {
  syncNavIndicator(true);
});

init();
