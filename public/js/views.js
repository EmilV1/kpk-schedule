import {
  escapeHtml as e,
  icon,
  initials,
  shortPerson,
  pluralRu,
  normalize,
  hashString,
} from './util.js';
import {
  COLLEGE_TZ,
  addDays,
  collegeNow,
  computeLive,
  dayNumber,
  formatCountdown,
  formatDateFull,
  formatDateLong,
  formatRange,
  formatTime,
  isoWeekday,
  lessonEnd,
  lessonStart,
  lessonsForDate,
  monthName,
  nextStudyDay,
  sortLessons,
  startOfWeek,
  weekDates,
  weekdayShort,
  yearOf,
} from './time.js';
import { FLOORS, getFloor } from './floorplans.js';
import { formatFileSize, isImageType } from './note-files.js';

const SPECIALTY_ORDER = ['ПНК', 'ДО', 'ФК', 'АФК', 'ИСиП', 'ТЭ', 'КП', 'ПДО'];

const SPECIALTY_SHORT = {
  ПНК: 'ПНК',
  ДО: 'ДО',
  ФК: 'ФК',
  АФК: 'АФК',
  ИСиП: 'ИСиП',
  ТЭ: 'ТЭ',
  КП: 'КП',
  ПДО: 'ПДО',
};

const SPECIALTY_SHORT_NAME = {
  ПНК: 'Начальные классы',
  ДО: 'Дошкольное образование',
  ФК: 'Физическая культура',
  АФК: 'Адаптивная физкультура',
  ИСиП: 'Информационные системы',
  ТЭ: 'Техническая эксплуатация',
  КП: 'Коррекционная педагогика',
  ПДО: 'Педагогика доп. образования',
};

/* ------------------------------------------------------------------ */
/* Общие помощники                                                     */
/* ------------------------------------------------------------------ */

export function formatUpdated(iso, now = new Date()) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const dateFmt = new Intl.DateTimeFormat('ru-RU', {
    timeZone: COLLEGE_TZ,
    day: 'numeric',
    month: 'long',
  });
  const timeFmt = new Intl.DateTimeFormat('ru-RU', {
    timeZone: COLLEGE_TZ,
    hour: '2-digit',
    minute: '2-digit',
  });
  const keyFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: COLLEGE_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const dateKey = keyFmt.format(date);
  const today = collegeNow(now).date;
  let label = dateFmt.format(date);
  if (dateKey === today) label = 'сегодня';
  else if (dateKey === addDays(today, -1)) label = 'вчера';
  return `${label}, ${timeFmt.format(date)}`;
}

function courseLabel(group) {
  return group.course ? `${group.course} курс` : '';
}

function groupMeta(group) {
  const parts = [group.specialtyName];
  if (group.course) parts.push(`${group.course} курс`);
  return parts.filter(Boolean).join(' · ');
}

function subjectOf(lesson) {
  return (lesson && lesson.subject && lesson.subject.name) || 'Занятие';
}

function teacherNames(lesson) {
  return (lesson.teachers || []).map((t) => shortPerson(t.fio)).filter(Boolean);
}

function groupNames(lesson) {
  return (lesson.unionGroups || []).map((u) => u.group && u.group.name).filter(Boolean);
}

function peopleFor(lesson, mode) {
  const values = mode === 'teacher' ? groupNames(lesson) : teacherNames(lesson);
  return values.join(', ');
}

function lessonPeopleHTML(lesson, mode, weekStart) {
  if (mode === 'teacher') return e(groupNames(lesson).join(', '));
  const teachers = (lesson.teachers || []).filter((teacher) => teacher.fio);
  if (!teachers.length) return '';
  return teachers
    .map((teacher) => {
      const name = e(shortPerson(teacher.fio));
      if (!teacher.id) return name;
      const week = weekStart ? `/${weekStart}` : '';
      return `<a class="lesson__teacher-link" href="#/teacher/${teacher.id}${week}" title="Открыть расписание преподавателя">${name}</a>`;
    })
    .join(', ');
}

function cabinetOf(lesson) {
  return (lesson.cabinet && lesson.cabinet.name) || '';
}

function roomKey(value) {
  return normalize(value).replace(/[^a-zа-я0-9]/g, '');
}

function findRoomForCabinet(rooms, cabinetName) {
  if (!rooms || !cabinetName) return null;
  const target = roomKey(cabinetName);
  for (const floor of rooms.floors || []) {
    for (const room of floor.rooms || []) {
      if (room.cabinet && roomKey(room.cabinet) === target) {
        return { floor: floor.floor, id: room.id };
      }
    }
  }
  return null;
}

function lessonBadge(lesson) {
  const badges = [];
  if (lesson.replacementType && lesson.replacementType !== 'none') badges.push('замена');
  if (lesson.typeLesson && lesson.typeLesson.name) badges.push(lesson.typeLesson.name);
  const subgroups = [
    ...new Set(
      (lesson.unionGroups || [])
        .map((u) => u.subgroup)
        .filter((value) => value != null && value !== '')
        .map((value) => {
          if (typeof value === 'object') {
            if (value.order != null) return String(value.order);
            return String(value.name || '').replace(/[^\d]/g, '');
          }
          return String(value);
        })
        .filter(Boolean)
    ),
  ];
  if (subgroups.length) badges.push(`подгр. ${subgroups.join(', ')}`);
  return badges.join(' · ');
}

function subgroupLessonsBadge(lessons) {
  const badges = [];
  if (lessons.some((lesson) => lesson.replacementType && lesson.replacementType !== 'none')) {
    badges.push('замена');
  }
  const types = [
    ...new Set(lessons.map((lesson) => lesson.typeLesson?.name).filter(Boolean)),
  ];
  if (types.length) badges.push(types.join(' · '));
  return badges.join(' · ');
}

function scrollToTopIfNeeded() {
  if (window.scrollY > 40) window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ------------------------------------------------------------------ */
/* Скелетоны и ошибки                                                  */
/* ------------------------------------------------------------------ */

export function skeletonView() {
  return `
    <div class="page-head">
      <div>
        <div class="skeleton skel-head"></div>
        <div class="skeleton skel-sub"></div>
      </div>
    </div>
    <div class="skeleton skel-live"></div>
    <div class="skel-grid">
      ${Array.from({ length: 6 }, () => '<div class="skeleton skel-col"></div>').join('')}
    </div>
    <div style="height:60px"></div>
  `;
}

export function errorView(message, { retry = true } = {}) {
  return `
    <div class="teachers-empty" style="padding-top:90px">
      ${icon('alert')}
      <strong>Не удалось загрузить данные</strong>
      <p>${e(message || 'Проверьте подключение к сети и попробуйте ещё раз.')}</p>
      ${retry ? `<button class="btn btn--primary" data-retry>${icon('refresh')} Повторить</button>` : ''}
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Выбор группы                                                        */
/* ------------------------------------------------------------------ */

export function filterGroups(groups, { query = '', specialty = 'all', favorites = [] } = {}) {
  const q = normalize(query);
  return groups.filter((group) => {
    if (specialty === 'fav') {
      if (!favorites.includes(group.name)) return false;
    } else if (specialty !== 'all' && group.specialtyKey !== specialty) {
      return false;
    }
    if (!q) return true;
    return normalize(
      `${group.name} ${group.specialtyName} ${group.specialtyKey} ${group.course || ''} курс`
    ).includes(q);
  });
}

export function specialtyChips(groups, { active = 'all', favorites = [] } = {}) {
  const counts = new Map();
  for (const group of groups) {
    counts.set(group.specialtyKey, (counts.get(group.specialtyKey) || 0) + 1);
  }
  const keys = [...counts.keys()].sort(
    (a, b) => SPECIALTY_ORDER.indexOf(a) - SPECIALTY_ORDER.indexOf(b)
  );
  const chips = [
    `<button class="chip ${active === 'all' ? 'is-active' : ''}" data-specialty="all" type="button">Все <span class="chip__count">${groups.length}</span></button>`,
  ];
  if (favorites.length) {
    chips.push(
      `<button class="chip ${active === 'fav' ? 'is-active' : ''}" data-specialty="fav" type="button">${icon('star')} Избранное <span class="chip__count">${favorites.length}</span></button>`
    );
  }
  for (const key of keys) {
    chips.push(
      `<button class="chip ${active === key ? 'is-active' : ''}" data-specialty="${e(key)}" type="button" title="${e(groups.find((g) => g.specialtyKey === key)?.specialtyName || key)}">${e(SPECIALTY_SHORT[key] || key)} <span class="chip__count">${counts.get(key)}</span></button>`
    );
  }
  return chips.join('');
}

export function groupOptionHTML(group, { currentName = '', favorites = [] } = {}) {
  const isFav = favorites.includes(group.name);
  const isCurrent = group.name === currentName;
  return `
    <div class="group-option ${isCurrent ? 'is-current' : ''}" data-group="${e(group.name)}" role="button" tabindex="0" aria-label="Открыть расписание группы ${e(group.name)}">
      <div class="group-option__main">
        <div class="group-option__code">${e(group.name)}</div>
        <div class="group-option__meta">${e(SPECIALTY_SHORT_NAME[group.specialtyKey] || group.specialtyName)}</div>
      </div>
      <span class="group-option__course">${e(group.course ? `${group.course} курс` : group.specialtyKey || '')}</span>
      <span class="group-option__star ${isFav ? 'is-fav' : ''}" data-fav="${e(group.name)}" role="button" tabindex="0" aria-label="${isFav ? 'Убрать из избранного' : 'Добавить в избранное'}" title="${isFav ? 'Убрать из избранного' : 'В избранное'}">${icon('star')}</span>
      ${isCurrent ? `<span class="group-option__check">${icon('check')}</span>` : ''}
    </div>
  `;
}

export function groupListHTML(groups, options = {}) {
  if (!groups.length) {
    return `<div class="picker__empty">Ничего не нашлось. Попробуйте другой запрос.</div>`;
  }
  return groups.map((group) => groupOptionHTML(group, options)).join('');
}

function groupSearchHTML(query) {
  return `
    <div class="search">
      ${icon('search')}
      <input class="search__input" id="group-search" type="search" value="${e(query)}"
        placeholder="Группа, специальность или курс" autocomplete="off" spellcheck="false"
        aria-label="Поиск группы" />
    </div>
  `;
}

export function welcomeView(state) {
  const groups = state.groups;
  const favorites = state.favorites || [];
  const filtered = filterGroups(groups, {
    query: state.pickerQuery,
    specialty: state.pickerSpecialty,
    favorites,
  });
  const specialties = new Set(groups.map((group) => group.specialtyKey));
  return `
    <section class="welcome">
      <div class="welcome__hero">
        <span class="welcome__badge">${icon('sparkle')} Расписание в реальном времени</span>
        <h1 class="welcome__title">Какое расписание <span class="accent">открыть?</span></h1>
        <p class="welcome__text">Выберите группу — покажем уроки на неделю, подсветим тот, что идёт сейчас, и посчитаем время до звонка.</p>
      </div>

      <div class="welcome__panel">
        <div class="welcome__panel-head">
          <span class="welcome__panel-title">Группы колледжа</span>
          <span class="welcome__hint">${groups.length} ${pluralRu(groups.length, ['группа', 'группы', 'групп'])} · ${specialties.size} ${pluralRu(specialties.size, ['специальность', 'специальности', 'специальностей'])}</span>
        </div>
        <div class="picker__search">${groupSearchHTML(state.pickerQuery)}</div>
        <div class="picker__chips">${specialtyChips(groups, { active: state.pickerSpecialty, favorites })}</div>
        <div class="picker__list" id="group-list">${groupListHTML(filtered, { favorites })}</div>
      </div>

      <div class="welcome__features">
        <span class="feature">${icon('clock')} Текущий урок и перемена</span>
        <span class="feature">${icon('users')} ${state.teachers.filter((t) => t.photo).length} фото преподавателей</span>
        <span class="feature">${icon('refresh')} Данные с официального сайта</span>
      </div>
    </section>
  `;
}

export function pickerModalHTML(state) {
  const favorites = state.favorites || [];
  const filtered = filterGroups(state.groups, {
    query: state.pickerQuery,
    specialty: state.pickerSpecialty,
    favorites,
  });
  return `
    <div class="modal" data-modal="picker">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel picker" role="dialog" aria-modal="true" aria-labelledby="picker-title">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="picker__head">
          <h2 class="picker__title" id="picker-title">Выберите группу</h2>
          <p class="picker__sub">${state.groups.length} групп · ${new Set(state.groups.map((g) => g.specialtyKey)).size} специальностей</p>
        </div>
        <div class="picker__search">${groupSearchHTML(state.pickerQuery)}</div>
        <div class="picker__chips">${specialtyChips(state.groups, { active: state.pickerSpecialty, favorites })}</div>
        <div class="picker__list" id="group-list">${groupListHTML(filtered, { currentName: state.group?.name, favorites })}</div>
        <div class="picker__foot">
          <span>Расписание обновляется автоматически</span>
          <span id="picker-count">${filtered.length} ${pluralRu(filtered.length, ['группа', 'группы', 'групп'])}</span>
        </div>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Live-баннер                                                         */
/* ------------------------------------------------------------------ */

function liveProgress(live, now) {
  if (live.kind === 'lesson' || live.kind === 'break') {
    const total = live.totalSeconds || 1;
    const elapsed = Math.max(0, Math.min(total, now.seconds - live.startMin * 60));
    return Math.max(2, Math.min(100, (elapsed / total) * 100));
  }
  return 0;
}

function liveRemaining(live, now) {
  if (live.targetSeconds != null) return live.targetSeconds - now.seconds;
  return 0;
}

function liveMetaParts(lesson, mode) {
  const parts = [];
  if (lesson.lessonNumber) parts.push(`${lesson.lessonNumber} урок`);
  if (lesson.startTime && lesson.endTime) parts.push(`${lesson.startTime}–${lesson.endTime}`);
  const cabinet = cabinetOf(lesson);
  if (cabinet) parts.push(cabinet);
  const people = peopleFor(lesson, mode);
  if (people) parts.push(people);
  return parts;
}

function liveSnowHTML() {
  return `
    <div class="live__snow" aria-hidden="true">
      <svg class="live__snow-svg" viewBox="0 0 1000 44" preserveAspectRatio="none" focusable="false">
        <path
          class="live__snow-back"
          d="M0,26 C35,8 88,6 142,15 C198,24 248,6 314,12 C378,18 424,5 496,13 C568,21 618,4 692,13 C756,21 816,7 882,12 C936,16 974,10 1000,26 L1000,30 L0,30 Z"
        />
        <path
          class="live__snow-front"
          d="M0,24 C22,12 64,10 108,16 C158,23 202,9 266,15 C326,21 378,8 446,16 C512,24 568,9 638,16 C704,23 764,9 834,15 C896,21 948,11 1000,24 C996,33 980,34 964,29 C948,24 934,37 912,34 C892,31 878,24 854,28 C828,32 812,41 786,35 C762,29 748,24 720,29 C692,34 676,38 648,31 C624,25 604,26 580,33 C556,40 532,33 508,28 C482,23 462,36 436,34 C412,32 396,24 370,28 C342,32 324,40 296,33 C272,27 254,25 228,31 C202,37 182,36 158,29 C136,23 118,35 92,33 C68,31 52,25 28,29 C14,31 4,30 0,24 Z"
        />
      </svg>
    </div>
  `;
}

export function liveBannerHTML(live, { mode = 'group', isCurrentWeek = true, lessons = [] } = {}) {
  const now = collegeNow();
  const progress = liveProgress(live, now);
  const countdown = formatCountdown(liveRemaining(live, now));

  let className = 'live';
  let status = '';
  let title = '';
  let meta = [];
  let label = '';
  let dot = true;
  let countdownValue = countdown;
  let showTime = true;

  if (live.kind === 'lesson') {
    const lesson = live.current[0];
    className += ' live--lesson';
    status = live.current.length > 1 ? 'Идут уроки' : 'Сейчас идёт';
    title = subjectOf(lesson);
    if (live.current.length > 1) title += ` + ещё ${live.current.length - 1}`;
    meta = liveMetaParts(lesson, mode);
    label = 'до конца урока';
  } else if (live.kind === 'break') {
    className += ' live--break';
    status = 'Перемена';
    title = `Следующий урок — ${subjectOf(live.next)}`;
    meta = liveMetaParts(live.next, mode).slice(1, 4);
    label = 'до звонка';
  } else if (live.kind === 'before') {
    className += ' live--before';
    status = 'Скоро начало';
    title = subjectOf(live.next);
    meta = liveMetaParts(live.next, mode);
    label = 'до начала';
  } else if (live.kind === 'after') {
    className += ' live--after';
    status = 'На сегодня всё';
    title = 'Занятия закончились';
    const next = nextStudyDay(lessons, now.date);
    meta = [
      `Последний урок — ${subjectOf(live.previous)}`,
      `до ${live.previous.endTime}`,
      next ? `Следующий учебный день — ${formatDateFull(next.date)}` : '',
    ].filter(Boolean);
    showTime = false;
  } else {
    className += ' live--none';
    status = 'Свободный день';
    const next = nextStudyDay(lessons, now.date);
    const weekend = [6, 7].includes(isoWeekday(now.date));
    title = weekend ? 'Сегодня выходной' : 'Сегодня занятий нет';
    meta = next
      ? [`Ближайшие уроки — ${formatDateFull(next.date)}`, `${next.lessons.length} ${pluralRu(next.lessons.length, ['урок', 'урока', 'уроков'])}`]
      : ['Хорошего дня!'];
    showTime = false;
  }

  const jump = !isCurrentWeek
    ? `<button class="live__jump" type="button" data-week="today">К текущей неделе ${icon('arrow-right')}</button>`
    : '';

  return `
    <section class="${className}" id="live-banner" data-live-kind="${live.kind}">
      ${liveSnowHTML()}
      <div class="live__chrome" aria-hidden="true">
        <div class="live__glow"></div>
        <div class="live__progress"><span data-progress style="width:${progress}%"></span></div>
      </div>
      <div class="live__main">
        <div class="live__status">${dot ? '<span class="pulse" aria-hidden="true"></span>' : ''}${e(status)}</div>
        <h2 class="live__title">${e(title)}</h2>
        <p class="live__meta">
          ${meta
            .map((part) => `<span>${e(part)}</span>`)
            .join('<span class="dot" aria-hidden="true"></span>')}
        </p>
        ${jump}
      </div>
      ${
        showTime
          ? `<div class="live__time">
               <div class="live__count" data-countdown>${e(countdownValue)}</div>
               <div class="live__label">${e(label)}</div>
             </div>`
          : ''
      }
    </section>
  `;
}

/* ------------------------------------------------------------------ */
/* Заметки и ДЗ к урокам                                               */
/* ------------------------------------------------------------------ */

export function lessonNoteKey(groupId, lesson) {
  const subId = subgroupOf(lesson)?.id || '';
  const subject = normalize(subjectOf(lesson));
  return [
    String(groupId || ''),
    String(lesson.date || ''),
    String(lesson.startTime || lesson.lessonNumber || ''),
    String(subId),
    subject,
  ].join('|');
}

export function hasNoteContent(note) {
  return Boolean(note && (note.text || (Array.isArray(note.files) && note.files.length)));
}

function lessonNoteFilesChipsHTML(files) {
  const list = Array.isArray(files) ? files : [];
  if (!list.length) return '';
  const visible = list.slice(0, 2);
  const rest = list.length - visible.length;
  return `
    <span class="lesson-note__files">
      ${visible
        .map(
          (file) =>
            `<span class="lesson-note__file-chip" title="${e(file.name)}">${icon(
              isImageType(file.type, file.name) ? 'paperclip' : 'file',
              'icon--sm'
            )}<span>${e(file.name)}</span></span>`
        )
        .join('')}
      ${rest > 0 ? `<span class="lesson-note__file-chip lesson-note__file-chip--more">+${rest}</span>` : ''}
    </span>
  `;
}

export function noteAttachmentsListHTML(files = [], previewUrls = {}) {
  const list = Array.isArray(files) ? files : [];
  if (!list.length) return '';
  return list
    .map((file) => {
      const id = String(file.id || '');
      const name = String(file.name || 'Файл');
      const size = formatFileSize(file.size);
      const isImg = isImageType(file.type, name);
      const url = previewUrls && previewUrls[id];
      const leading = isImg
        ? `<button class="note-file__thumb" type="button" data-note-file-view="${e(id)}" title="Открыть фото">
             ${url ? `<img src="${e(url)}" alt="${e(name)}" />` : icon('file', 'icon--sm')}
           </button>`
        : `<span class="note-file__icon" aria-hidden="true">${icon('file', 'icon--sm')}</span>`;
      const metaInner = isImg
        ? `<button class="note-file__name-btn" type="button" data-note-file-view="${e(id)}" title="Открыть фото">${e(name)}</button>`
        : `<span class="note-file__name" title="${e(name)}">${e(name)}</span>`;
      return `
        <div class="note-file" data-note-file-id="${e(id)}">
          ${leading}
          <div class="note-file__meta">
            ${metaInner}
            <span class="note-file__size">${e(size)}</span>
          </div>
          <div class="note-file__actions">
            <button class="note-file__btn" type="button" data-note-file-download="${e(id)}" aria-label="Скачать ${e(name)}" title="Скачать">
              ${icon('download', 'icon--sm')}
            </button>
            <button class="note-file__btn note-file__btn--danger" type="button" data-note-file-remove="${e(id)}" aria-label="Удалить ${e(name)}" title="Удалить">
              ${icon('x', 'icon--sm')}
            </button>
          </div>
        </div>
      `;
    })
    .join('');
}

export function noteLightboxHTML({ url, name, id } = {}) {
  return `
    <div class="note-lightbox" role="dialog" aria-modal="true" aria-label="${e(name || 'Фото')}">
      <div class="note-lightbox__backdrop" data-close-lightbox></div>
      <div class="note-lightbox__bar">
        <span class="note-lightbox__name" title="${e(name || '')}">${e(name || 'Фото')}</span>
        <div class="note-lightbox__actions">
          ${
            id
              ? `<button class="btn btn--ghost btn--sm note-lightbox__btn" type="button" data-note-file-download="${e(id)}">${icon('download', 'icon--sm')}<span>Скачать</span></button>`
              : ''
          }
          <button class="note-file__btn note-lightbox__close" type="button" data-close-lightbox aria-label="Закрыть просмотр">${icon('x')}</button>
        </div>
      </div>
      <div class="note-lightbox__stage" data-close-lightbox>
        <img src="${e(url || '')}" alt="${e(name || 'Фото')}" />
      </div>
    </div>
  `;
}

function lessonNoteSlotHTML(lesson, { mode = 'group', groupId = null, notes = null } = {}) {
  if (mode !== 'group' || !groupId) return '';
  const key = lessonNoteKey(groupId, lesson);
  const note = notes && notes[key];
  const lessonId = String(lesson.id);

  if (hasNoteContent(note)) {
    const important = Boolean(note.important);
    return `
      <button
        class="lesson-note is-filled ${important ? 'is-important' : ''}"
        type="button"
        data-open-note="${e(lessonId)}"
        title="Редактировать заметку"
      >
        ${important ? '<span class="lesson-note__badge">важно</span>' : ''}
        <span class="lesson-note__body">
          <span class="lesson-note__content">
            ${note.text ? `<span class="lesson-note__text">${e(note.text)}</span>` : ''}
            ${lessonNoteFilesChipsHTML(note.files)}
          </span>
          <span class="lesson-note__action" aria-hidden="true">${icon('edit', 'icon--sm')}</span>
        </span>
      </button>
    `;
  }

  return `
    <button
      class="lesson-note lesson-note--empty"
      type="button"
      data-open-note="${e(lessonId)}"
      aria-label="Добавить ДЗ или заметку к уроку ${e(subjectOf(lesson))}"
    >
      <span class="lesson-note__placeholder">ДЗ или заметка…</span>
      <span class="lesson-note__plus" aria-hidden="true">${icon('plus', 'icon--sm')}</span>
    </button>
  `;
}

export function noteModalHTML({ lesson, note = null, nextDateLabel = '', files = [], previewUrls = {} } = {}) {
  if (!lesson) return '';
  const isEdit = hasNoteContent(note);
  const subject = subjectOf(lesson);
  const time =
    lesson.startTime && lesson.endTime
      ? `${lesson.startTime}–${lesson.endTime}`
      : `${formatTime(lessonStart(lesson))}–${formatTime(lessonEnd(lesson))}`;
  const dateText = lesson.date ? `${weekdayShort(lesson.date, true)}, ${formatDateFull(lesson.date)}` : '';
  const meta = [dateText, time].filter(Boolean).join(' · ');
  const text = isEdit ? note.text || '' : '';
  const important = Boolean(isEdit && note.important);
  const fileList = Array.isArray(files) ? files : isEdit && Array.isArray(note.files) ? note.files : [];

  return `
    <div class="modal" data-modal="lesson-note">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel note-modal" role="dialog" aria-modal="true" aria-labelledby="note-modal-title">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="note-modal__head">
          <div class="note-modal__subject">${e(subject)}</div>
          <h2 class="note-modal__title" id="note-modal-title">${isEdit ? 'Редактировать заметку' : 'ДЗ / заметка к уроку'}</h2>
          ${meta ? `<p class="note-modal__meta">${e(meta)}</p>` : ''}
        </div>

        <div class="note-modal__field">
          <label class="sr-only" for="note-text">Текст заметки или домашнего задания</label>
          <textarea
            id="note-text"
            class="note-modal__textarea"
            rows="3"
            maxlength="500"
            placeholder="Например, выполнить практику №1"
          >${e(text)}</textarea>
        </div>

        <div class="note-files">
          <label class="note-upload" for="note-file-input">
            ${icon('paperclip', 'icon--sm')}
            <span class="note-upload__text">Прикрепить фото или файл</span>
            <span class="note-upload__hint">до 5 файлов, до 15 МБ</span>
            <input id="note-file-input" type="file" multiple hidden />
          </label>
          <div id="note-files-list" class="note-files__list">${noteAttachmentsListHTML(fileList, previewUrls)}</div>
        </div>

        <label class="note-switch" for="note-important">
          <span class="note-switch__copy">
            <span class="note-switch__label">Важно</span>
            <span class="note-switch__hint">Выделит заметку красной рамкой и меткой «Важно»</span>
          </span>
          <span class="note-switch__control">
            <input
              type="checkbox"
              id="note-important"
              class="note-switch__input"
              ${important ? 'checked' : ''}
            />
            <span class="note-switch__track" aria-hidden="true"></span>
          </span>
        </label>

        ${
          !isEdit && nextDateLabel
            ? `<p class="note-modal__next-hint">Следующий урок: <strong>${e(nextDateLabel)}</strong></p>`
            : ''
        }

        <div class="note-modal__actions ${isEdit ? 'note-modal__actions--edit' : ''}">
          ${
            isEdit
              ? `
                <button class="btn btn--primary" type="button" data-note-save="current">Сохранить</button>
                <button class="btn btn--danger" type="button" data-note-delete>${icon('trash', 'icon--sm')}<span>Удалить</span></button>
              `
              : `
                <button class="btn btn--primary" type="button" data-note-save="next">На следующий урок</button>
                <button class="btn btn--ghost" type="button" data-note-save="current">На текущий урок</button>
              `
          }
        </div>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Уроки и неделя                                                      */
/* ------------------------------------------------------------------ */

function lessonCardHTML(
  lesson,
  { mode = 'group', liveIds = new Set(), today = false, rooms = null, weekStart = null, groupId = null, notes = null } = {}
) {
  const id = String(lesson.id);
  const isNow = liveIds.has(id);
  const isPast = today && !isNow && lessonEnd(lesson) <= collegeNow().minutes;
  const badge = lessonBadge(lesson);
  const people = lessonPeopleHTML(lesson, mode, weekStart);
  const cabinet = cabinetOf(lesson);
  const subject = subjectOf(lesson);
  const time =
    lesson.startTime && lesson.endTime
      ? `${lesson.startTime}–${lesson.endTime}`
      : `${formatTime(lessonStart(lesson))}–${formatTime(lessonEnd(lesson))}`;

  const metaRows = [];
  if (cabinet) metaRows.push(cabinetRowHTML(cabinet, rooms));

  return `
    <article class="lesson ${isNow ? 'is-now' : ''} ${isPast ? 'is-past' : ''}" data-lesson-id="${e(id)}" aria-current="${isNow ? 'true' : 'false'}">
      <span class="lesson__live">сейчас</span>
      <div class="lesson__top">
        <span class="lesson__num">${e(lesson.lessonNumber || '')}</span>
        <span class="lesson__time">${e(time)}</span>
        ${badge ? `<span class="lesson__badge">${e(badge)}</span>` : ''}
      </div>
      <h3 class="lesson__subject" title="${e(subject)}">${e(subject)}</h3>
      ${metaRows.length ? `<div class="lesson__meta">${metaRows.join('')}</div>` : ''}
      ${
        people
          ? `<div class="lesson__teacher">${people}</div>`
          : `<div class="lesson__teacher lesson__teacher--muted">${mode === 'teacher' ? 'Группа не указана' : 'Преподаватель не указан'}</div>`
      }
      ${lessonNoteSlotHTML(lesson, { mode, groupId, notes })}
    </article>
  `;
}

function subgroupOf(lesson) {
  return (lesson.unionGroups || []).find((union) => union.subgroup)?.subgroup || null;
}

function subgroupLabel(lesson) {
  const subgroup = subgroupOf(lesson);
  if (!subgroup) return '';
  const name = (subgroup.name || '').trim();
  if (/^Группа\s*\d+$/i.test(name)) return name.replace(/^Группа\s*/i, 'Группа ');
  if (name) return name;
  return subgroup.order ? `Подгруппа ${subgroup.order}` : 'Подгруппа';
}

function subgroupKey(lesson) {
  // Подгруппы могут изучать разные предметы, но начинаются одновременно.
  // Поэтому объединяем по дате и времени начала урока.
  return [lesson.date, lesson.startTime].join('|');
}

function groupDayLessons(lessons, mode = 'group') {
  const sorted = sortLessons(lessons);
  if (mode !== 'group') return sorted.map((lesson) => ({ lessons: [lesson] }));

  const grouped = new Map();
  const items = [];
  for (const lesson of sorted) {
    const subgroup = subgroupOf(lesson);
    if (!subgroup) {
      items.push({ lessons: [lesson] });
      continue;
    }
    const key = subgroupKey(lesson);
    let item = grouped.get(key);
    if (!item) {
      item = { lessons: [] };
      grouped.set(key, item);
      items.push(item);
    }
    item.lessons.push(lesson);
  }

  return items.map((item) => {
    const subgroupIds = new Set(item.lessons.map((lesson) => subgroupOf(lesson)?.id));
    return subgroupIds.size >= 2 ? item : { lessons: [item.lessons[0]] };
  });
}

function cabinetRowHTML(cabinet, rooms, wrapperClass = 'lesson__meta-row') {
  if (!cabinet) return '';
  const room = findRoomForCabinet(rooms, cabinet);
  if (room) {
    return `<a class="${wrapperClass} lesson__room-link" href="#/map/${room.floor}/${room.id}" title="Показать ${e(
      cabinet
    )} на карте">${icon('pin')}<span>${e(cabinet)}</span>${icon(
      'arrow-right',
      'icon--sm'
    )}</a>`;
  }
  return `<div class="${wrapperClass}">${icon('pin')}<span>${e(cabinet)}</span></div>`;
}

function subgroupLessonCardHTML(
  lessons,
  { liveIds = new Set(), today = false, rooms = null, weekStart = null, groupId = null, notes = null } = {}
) {
  const first = lessons[0];
  const ids = lessons.map((lesson) => String(lesson.id));
  const isNow = ids.some((id) => liveIds.has(id));
  const endMinute = Math.max(...lessons.map((lesson) => lessonEnd(lesson)));
  const isPast = today && !isNow && endMinute <= collegeNow().minutes;
  const badge = subgroupLessonsBadge(lessons);
  const subjects = new Set(lessons.map((lesson) => subjectOf(lesson)));
  const differentSubjects = subjects.size > 1;
  const subject = differentSubjects ? 'По подгруппам' : subjectOf(first);
  const time =
    first.startTime
      ? `${first.startTime}–${formatTime(endMinute)}`
      : `${formatTime(lessonStart(first))}–${formatTime(endMinute)}`;

  const subgroups = lessons
    .map((lesson) => {
      const cabinet = cabinetOf(lesson);
      const room = findRoomForCabinet(rooms, cabinet);
      const cabinetHTML = cabinet
        ? room
          ? `<a class="lesson__subgroup-cabinet lesson__room-link" href="#/map/${room.floor}/${room.id}" title="Показать ${e(
              cabinet
            )} на карте">${icon('pin')}<span>${e(cabinet)}</span>${icon(
              'arrow-right',
              'icon--sm'
            )}</a>`
          : `<span class="lesson__subgroup-cabinet">${icon('pin')}<span>${e(cabinet)}</span></span>`
        : '';
      const teacher = lessonPeopleHTML(lesson, 'group', weekStart);
      return `
        <div class="lesson__subgroup">
          <div class="lesson__subgroup-head">
            <span class="lesson__subgroup-label">${e(subgroupLabel(lesson))}</span>
            ${cabinetHTML}
          </div>
          ${
            differentSubjects
              ? `<div class="lesson__subgroup-subject">${e(subjectOf(lesson))}</div>`
              : ''
          }
          <div class="lesson__subgroup-teacher">${
            teacher || 'Преподаватель не указан'
          }</div>
          ${lessonNoteSlotHTML(lesson, { mode: 'group', groupId, notes })}
        </div>
      `;
    })
    .join('');

  return `
    <article class="lesson lesson--subgroups ${isNow ? 'is-now' : ''} ${
      isPast ? 'is-past' : ''
    }" data-lesson-id="${e(ids[0])}" aria-current="${isNow ? 'true' : 'false'}">
      <span class="lesson__live">сейчас</span>
      <div class="lesson__top">
        <span class="lesson__num">${e(first.lessonNumber || '')}</span>
        <span class="lesson__time">${e(time)}</span>
        ${badge ? `<span class="lesson__badge">${e(badge)}</span>` : ''}
      </div>
      <h3 class="lesson__subject" title="${e(subject)}">${e(subject)}</h3>
      <div class="lesson__subgroups">${subgroups}</div>
    </article>
  `;
}

function gapDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const parts = [];
  if (hours) parts.push(`${hours} ${pluralRu(hours, ['час', 'часа', 'часов'])}`);
  if (rest) parts.push(`${rest} мин.`);
  return parts.join(' ');
}

function lessonGapHTML(start, end, minutes) {
  return `
    <div class="lesson-gap" role="note" aria-label="Окно ${gapDuration(minutes)}">
      <span class="lesson-gap__icon">${icon('clock')}</span>
      <span class="lesson-gap__body">
        <span class="lesson-gap__title">Окно</span>
        <span class="lesson-gap__meta">${formatTime(start)}–${formatTime(end)} · ${gapDuration(minutes)}</span>
      </span>
    </div>
  `;
}

function dayLessonsHTML(lessons, options) {
  const items = groupDayLessons(lessons, options.mode);
  const parts = [];
  items.forEach((item, index) => {
    const first = item.lessons[0];
    const itemEnd = Math.max(...item.lessons.map((lesson) => lessonEnd(lesson)));
    parts.push(
      item.lessons.length > 1
        ? subgroupLessonCardHTML(item.lessons, options)
        : lessonCardHTML(first, options)
    );
    const next = items[index + 1];
    if (!next) return;
    const nextStart = lessonStart(next.lessons[0]);
    const gap = nextStart - itemEnd;
    if (gap >= 30) parts.push(lessonGapHTML(itemEnd, nextStart, gap));
  });
  return parts.join('');
}

function dayColumnHTML(dateKey, lessons, { mode, liveIds, mobileDay, rooms, weekStart, groupId = null, notes = null, attendance = null }) {
  const now = collegeNow();
  const isToday = dateKey === now.date;
  const isMobileActive = mobileDay === dateKey;
  const count = groupDayLessons(lessons, mode).length;
  const attBadge = mode === 'group' && attendance ? dayAttendanceBadgeHTML(dateKey, attendance) : '';
  return `
    <section class="day-col ${isToday ? 'is-today' : ''} ${isMobileActive ? 'is-mobile-active' : ''}" data-day="${dateKey}">
      <header class="day-col__head">
        <span class="day-col__name">${e(weekdayShort(dateKey))}</span>
        <span class="day-col__date">${dayNumber(dateKey)}</span>
        ${attBadge}
        <span class="day-col__count">${count}</span>
      </header>
      <div class="day-col__body">
        ${
          count
            ? dayLessonsHTML(lessons, {
                mode,
                liveIds,
                today: isToday,
                rooms,
                weekStart,
                groupId,
                notes,
              })
            : `<div class="empty-day">${icon('inbox')}<span>Нет уроков</span></div>`
        }
      </div>
    </section>
  `;
}

function dayTabsHTML(dates, lessons, { mobileDay, mode }) {
  const now = collegeNow();
  return `
    <div class="day-tabs" role="tablist" aria-label="Дни недели">
      ${dates
        .map((dateKey) => {
          const count = groupDayLessons(lessonsForDate(lessons, dateKey), mode).length;
          return `
            <button class="day-tab ${dateKey === mobileDay ? 'is-active' : ''} ${dateKey === now.date ? 'is-today' : ''}" type="button" role="tab" aria-selected="${dateKey === mobileDay}" data-day-tab="${dateKey}">
              <span class="day-tab__name">${e(weekdayShort(dateKey, true))}</span>
              <span class="day-tab__date">${dayNumber(dateKey)}</span>
              <span class="day-tab__count">${count ? `${count} ${pluralRu(count, ['урок', 'урока', 'уроков'])}` : '—'}</span>
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

export function weekNavHTML(state) {
  const now = collegeNow();
  const isCurrent = state.weekStart === startOfWeek(now.date);
  return `
    <div class="week-nav" aria-label="Навигация по неделям">
      <button class="week-nav__btn" type="button" data-week="-1" aria-label="Предыдущая неделя">${icon('chevron-left')}</button>
      <div class="week-nav__label">
        <strong>${e(formatRange(state.weekStart))}</strong>
        <span>${isCurrent ? 'текущая неделя' : `${yearOf(state.weekStart)} год`}</span>
      </div>
      <button class="week-nav__btn" type="button" data-week="1" aria-label="Следующая неделя">${icon('chevron-right')}</button>
      <button class="week-nav__today" type="button" data-week="today">Сегодня</button>
    </div>
  `;
}

export function scheduleView(state) {
  const group = state.group;
  const now = collegeNow();
  const isCurrentWeek = state.weekStart === startOfWeek(now.date);
  const lessons = state.schedule?.lessons || [];
  const liveLessons = state.liveSchedule?.lessons || lessons;
  const live = computeLive(liveLessons, now);
  const liveIds =
    isCurrentWeek && live.kind === 'lesson'
      ? new Set(live.current.map((lesson) => String(lesson.id)))
      : new Set();

  let dates = weekDates(state.weekStart).slice(0, 6);
  const hasSunday = lessons.some((lesson) => lesson.date === weekDates(state.weekStart)[6]);
  if (hasSunday) dates = weekDates(state.weekStart);

  let mobileDay = state.mobileDay;
  if (!mobileDay || !dates.includes(mobileDay)) {
    mobileDay = dates.includes(now.date)
      ? now.date
      : dates.find((date) => lessonsForDate(lessons, date).length) || dates[0];
  }

  const loading = state.scheduleLoading && !state.schedule;
  const error = state.scheduleError && !state.schedule;
  const liveReady = isCurrentWeek
    ? Boolean(state.schedule)
    : Boolean(state.liveSchedule && state.liveWeekStart === startOfWeek(now.date));

  return `
    <div class="page-head">
      <div>
        <div class="eyebrow">${e(state.meta.institution.shortName)} · ${e(group.specialtyName)}</div>
        <h1 class="page-head__title">
          Расписание
          <button class="group-chip" type="button" data-open-picker aria-label="Сменить группу">
            ${icon('users')} ${e(group.name)} ${icon('chevron-down', 'icon--sm')}
          </button>
        </h1>
        <p class="page-head__sub">
          ${e(groupMeta(group))}
          <span class="dot" aria-hidden="true"></span>
          <span>${e(formatRange(state.weekStart))} ${yearOf(state.weekStart)}</span>
          ${
            state.schedule?.stale
              ? `<span class="dot" aria-hidden="true"></span><span style="color:var(--warn)">данные могли устареть</span>`
              : ''
          }
        </p>
      </div>
      <div class="page-head__actions">
        ${attendanceQuickButtonHTML(state.attendance)}
        ${weekNavHTML(state)}
      </div>
    </div>

    ${
      error
        ? errorView(state.scheduleError)
        : `${
            liveReady
              ? liveBannerHTML(live, { mode: 'group', isCurrentWeek, lessons: liveLessons })
              : '<div class="skeleton skel-live"></div>'
          }
          ${
            loading
              ? `<div class="skel-grid">${Array.from({ length: 6 }, () => '<div class="skeleton skel-col"></div>').join('')}</div>`
              : `<div class="week">
                   ${dayTabsHTML(dates, lessons, { mobileDay, mode: 'group' })}
                   <div class="week__grid">
                     ${dates
                       .map((dateKey) =>
                         dayColumnHTML(dateKey, lessonsForDate(lessons, dateKey), {
                           mode: 'group',
                           liveIds,
                           mobileDay,
                           rooms: state.rooms,
                           weekStart: state.weekStart,
                           groupId: group.id,
                           notes: state.notes,
                           attendance: state.attendance,
                         })
                       )
                       .join('')}
                   </div>
                 </div>`
          }`
    }
  `;
}

/* ------------------------------------------------------------------ */
/* Преподаватели                                                       */
/* ------------------------------------------------------------------ */

export function teacherFilterOptions(teachers) {
  const departments = [...new Set(teachers.map((t) => t.department).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, 'ru')
  );
  return departments;
}

export function filterTeachers(teachers, { query = '', mode = 'all', department = 'all' } = {}) {
  const q = normalize(query);
  return teachers.filter((teacher) => {
    if (mode === 'photo' && !teacher.photo) return false;
    if (mode === 'profile' && !teacher.hasProfile) return false;
    if (mode === 'schedule' && teacher.hasProfile) return false;
    if (department !== 'all' && teacher.department !== department) return false;
    if (!q) return true;
    const haystack = normalize(
      `${teacher.fio} ${teacher.position} ${teacher.department} ${(teacher.disciplines || []).join(' ')}`
    );
    return q.split(' ').every((part) => haystack.includes(part));
  });
}

function teacherCardHTML(teacher) {
  const photo = teacher.photo
    ? `<img src="${e(teacher.photo)}" alt="${e(teacher.fio)}" loading="lazy" decoding="async" />`
    : `<span class="teacher-card__initials">${e(initials(teacher.fio))}</span>`;
  return `
    <button class="teacher-card ${teacher.hasProfile ? '' : 'teacher-card--no-profile'}" type="button" data-teacher="${e(teacher.id)}" aria-label="${e(teacher.fio)}, ${e(teacher.position)}">
      <div class="teacher-card__photo">
        ${photo}
        <span class="teacher-card__arrow" aria-hidden="true">${icon('arrow-right')}</span>
      </div>
      <div class="teacher-card__body">
        <h3 class="teacher-card__name">${e(teacher.fio)}</h3>
        <p class="teacher-card__role">${e(teacher.position || 'Преподаватель')}</p>
        ${
          teacher.department
            ? `<span class="teacher-card__dept">${e(teacher.department)}</span>`
            : !teacher.hasProfile
              ? `<span class="teacher-card__dept">по расписанию</span>`
              : ''
        }
      </div>
    </button>
  `;
}

export function teacherGridHTML(state) {
  const filtered = filterTeachers(state.teachers, state.filters);
  if (!filtered.length) {
    return `
      <div class="teachers-empty">
        ${icon('search')}
        <strong>Никого не нашли</strong>
        <p>Попробуйте изменить запрос или сбросить фильтры.</p>
        <button class="btn btn--ghost btn--sm" type="button" data-reset-teacher-filters>Сбросить фильтры</button>
      </div>
    `;
  }
  return `<div class="teacher-grid" id="teacher-grid">${filtered.map(teacherCardHTML).join('')}</div>`;
}

export function teacherCounts(teachers) {
  return {
    all: teachers.length,
    photo: teachers.filter((teacher) => teacher.photo).length,
    profile: teachers.filter((teacher) => teacher.hasProfile).length,
    schedule: teachers.filter((teacher) => !teacher.hasProfile).length,
  };
}

export function teachersView(state) {
  const counts = teacherCounts(state.teachers);
  const departments = teacherFilterOptions(state.teachers);
  const filtered = filterTeachers(state.teachers, state.filters);
  const filters = state.filters;

  return `
    <div class="page-head">
      <div>
        <div class="eyebrow">Педагогический состав</div>
        <h1 class="page-head__title">Преподаватели</h1>
        <p class="page-head__sub">
          ${counts.profile} ${pluralRu(counts.profile, ['карточка', 'карточки', 'карточек'])} с сайта колледжа
          <span class="dot" aria-hidden="true"></span>
          <span>${counts.photo} ${pluralRu(counts.photo, ['фото', 'фото', 'фото'])}</span>
          <span class="dot" aria-hidden="true"></span>
          <span>${counts.all} ${pluralRu(counts.all, ['преподаватель', 'преподавателя', 'преподавателей'])}</span>
        </p>
      </div>
    </div>

    <div class="teachers-toolbar">
      <div class="search">
        ${icon('search')}
        <input class="search__input" id="teacher-search" type="search" value="${e(filters.query)}"
          placeholder="ФИО, должность или кафедра" autocomplete="off" spellcheck="false"
          aria-label="Поиск преподавателя" />
        <button class="search__clear" type="button" data-clear-teacher-search aria-label="Очистить" ${filters.query ? '' : 'hidden'}>${icon('x')}</button>
      </div>
      <div class="chips" role="group" aria-label="Фильтры преподавателей">
        <button class="chip ${filters.mode === 'all' ? 'is-active' : ''}" type="button" data-teacher-mode="all">Все <span class="chip__count">${counts.all}</span></button>
        <button class="chip ${filters.mode === 'photo' ? 'is-active' : ''}" type="button" data-teacher-mode="photo">С фото <span class="chip__count">${counts.photo}</span></button>
        <button class="chip ${filters.mode === 'profile' ? 'is-active' : ''}" type="button" data-teacher-mode="profile">Карточки колледжа <span class="chip__count">${counts.profile}</span></button>
      </div>
      <select class="select" id="department-filter" aria-label="Кафедра">
        <option value="all" ${filters.department === 'all' ? 'selected' : ''}>Все кафедры</option>
        ${departments
          .map(
            (department) =>
              `<option value="${e(department)}" ${filters.department === department ? 'selected' : ''}>${e(department)}</option>`
          )
          .join('')}
      </select>
    </div>

    <p class="teachers-count" id="teachers-count">${filtered.length} ${pluralRu(filtered.length, ['преподаватель', 'преподавателя', 'преподавателей'])}</p>
    <div id="teacher-grid-wrap">${teacherGridHTML(state)}</div>
  `;
}

export function teacherModalHTML(teacher) {
  if (!teacher) return '';
  const facts = [
    ['Образование', teacher.educationLevel],
    ['Квалификация', teacher.qualification],
    ['Специализация', teacher.specialization],
    ['Общий стаж', teacher.totalExperience],
    ['Педагогический стаж', teacher.teachingExperience],
    ['Стаж в должности', teacher.positionExperience],
  ].filter(([, value]) => value);

  const disciplines = (teacher.disciplines || []).filter(Boolean);

  return `
    <div class="modal" data-modal="teacher">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel route-modal" role="dialog" aria-modal="true" aria-labelledby="teacher-modal-name">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="profile">
          <div class="profile__photo">
            ${
              teacher.photo
                ? `<img src="${e(teacher.photo)}" alt="${e(teacher.fio)}" />`
                : `<span class="profile__initials">${e(initials(teacher.fio))}</span>`
            }
          </div>
          <div class="profile__main">
            <h2 class="profile__name" id="teacher-modal-name">${e(teacher.fio)}</h2>
            <p class="profile__role">${e(teacher.position || 'Преподаватель')}</p>
            ${teacher.department ? `<span class="profile__dept">${icon('users')} ${e(teacher.department)}</span>` : ''}

            ${
              facts.length
                ? `<div class="profile__facts">
                     ${facts
                       .map(
                         ([label, value]) => `
                         <div class="fact">
                           <div class="fact__label">${e(label)}</div>
                           <div class="fact__value">${e(value)}</div>
                         </div>`
                       )
                       .join('')}
                   </div>`
                : ''
            }

            ${
              disciplines.length
                ? `<div class="profile__section">
                     <div class="profile__section-title">${icon('book')} Дисциплины</div>
                     <p class="profile__text">${e(disciplines.join(' · '))}</p>
                   </div>`
                : ''
            }

            ${
              teacher.awards
                ? `<div class="profile__section">
                     <details class="profile__details">
                       <summary>${icon('award')} Награды и звания ${icon('chevron-down', 'icon--sm')}</summary>
                       <p class="profile__text">${e(teacher.awards)}</p>
                     </details>
                   </div>`
                : ''
            }

            <div class="profile__actions">
              ${
                teacher.scheduleId
                  ? `<button class="btn btn--primary" type="button" data-teacher-schedule="${e(teacher.scheduleId)}">${icon('calendar')} Расписание преподавателя</button>`
                  : ''
              }
              ${
                teacher.pageUrl
                  ? `<a class="btn btn--ghost" href="${e(teacher.pageUrl)}" target="_blank" rel="noopener noreferrer">${icon('external')} Страница на edu.tatar.ru</a>`
                  : ''
              }
            </div>

            <p class="profile__note">
              ${
                teacher.hasProfile
                  ? 'Данные и фотография — с официального сайта колледжа edu.tatar.ru.'
                  : 'Карточка на сайте колледжа не найдена, поэтому показано только имя из расписания.'
              }
            </p>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Расписание преподавателя                                            */
/* ------------------------------------------------------------------ */

export function teacherScheduleView(state) {
  const teacher = state.teacher;
  if (!teacher) {
    return errorView('Преподаватель не найден в справочнике.', { retry: false });
  }
  const now = collegeNow();
  const lessons = state.teacherSchedule?.lessons || [];
  const liveLessons = state.teacherLiveSchedule?.lessons || lessons;
  const isCurrentWeek = state.weekStart === startOfWeek(now.date);
  const live = computeLive(liveLessons, now);
  const liveIds =
    isCurrentWeek && live.kind === 'lesson'
      ? new Set(live.current.map((lesson) => String(lesson.id)))
      : new Set();

  let dates = weekDates(state.weekStart).slice(0, 6);
  if (lessons.some((lesson) => lesson.date === weekDates(state.weekStart)[6])) {
    dates = weekDates(state.weekStart);
  }

  let mobileDay = state.mobileDay;
  if (!mobileDay || !dates.includes(mobileDay)) {
    mobileDay = dates.includes(now.date)
      ? now.date
      : dates.find((date) => lessonsForDate(lessons, date).length) || dates[0];
  }

  const loading = state.teacherLoading && !state.teacherSchedule;
  const error = state.teacherError && !state.teacherSchedule;
  const liveReady = isCurrentWeek
    ? Boolean(state.teacherSchedule)
    : Boolean(
        state.teacherLiveSchedule &&
          state.teacherLiveWeekStart === startOfWeek(now.date)
      );

  return `
    <div class="page-head">
      <div>
        <a class="btn btn--ghost btn--sm page-head__back" href="#/teachers">${icon('chevron-left')} Все преподаватели</a>
        <div class="eyebrow">Расписание преподавателя</div>
        <h1 class="page-head__title">
          <span class="page-avatar">
            ${teacher.photo ? `<img src="${e(teacher.photo)}" alt="" />` : e(initials(teacher.fio))}
          </span>
          ${e(teacher.fio)}
        </h1>
        <p class="page-head__sub">
          ${e(teacher.position || 'Преподаватель')}
          ${teacher.department ? `<span class="dot" aria-hidden="true"></span><span>${e(teacher.department)}</span>` : ''}
          <span class="dot" aria-hidden="true"></span>
          <span>${e(formatRange(state.weekStart))} ${yearOf(state.weekStart)}</span>
        </p>
      </div>
      <div class="page-head__actions">${weekNavHTML(state)}</div>
    </div>

    ${
      error
        ? errorView(state.teacherError)
        : `${
            liveReady
              ? liveBannerHTML(live, { mode: 'teacher', isCurrentWeek, lessons: liveLessons })
              : '<div class="skeleton skel-live"></div>'
          }
          ${
            loading
              ? `<div class="skel-grid">${Array.from({ length: 6 }, () => '<div class="skeleton skel-col"></div>').join('')}</div>`
              : `<div class="week">
                   ${dayTabsHTML(dates, lessons, { mobileDay, mode: 'teacher' })}
                   <div class="week__grid">
                     ${dates
                       .map((dateKey) =>
                         dayColumnHTML(dateKey, lessonsForDate(lessons, dateKey), {
                           mode: 'teacher',
                           liveIds,
                           mobileDay,
                           rooms: state.rooms,
                           weekStart: state.weekStart,
                         })
                       )
                       .join('')}
                   </div>
                 </div>`
          }`
    }
  `;
}

/* ------------------------------------------------------------------ */
/* Карта кабинетов                                                     */
/* ------------------------------------------------------------------ */

const MAP_STATUS_LABEL = {
  busy: 'Занят',
  free: 'Свободен',
  scheduled: 'Есть уроки',
  'no-data': 'Нет данных',
  unknown: 'Нет данных',
};

function roomLabel(room) {
  const raw = Array.isArray(room.label) ? room.label.join(' ') : room.label;
  return raw.startsWith('№') ? `Каб. ${raw}` : raw;
}

function roomStatusData(data, roomId) {
  return data && data.rooms ? data.rooms[roomId] || null : null;
}

function statusClass(status) {
  return ['busy', 'free', 'scheduled', 'no-data'].includes(status) ? status : 'unknown';
}

function mapRoomLabel(room, fontSize) {
  const lines = Array.isArray(room.label) ? room.label : [room.label];
  const cx = room.x + room.w / 2;
  const cy = room.y + room.h / 2;
  const size = room.smallText ? 10 : fontSize;

  if (room.vertical && !Array.isArray(room.label)) {
    return `<text class="map-room__label" x="${cx}" y="${cy}" font-size="${size}" text-anchor="middle" dominant-baseline="middle" transform="rotate(-90 ${cx} ${cy})">${e(
      lines[0]
    )}</text>`;
  }

  if (lines.length === 1) {
    return `<text class="map-room__label" x="${cx}" y="${cy}" font-size="${size}" text-anchor="middle" dominant-baseline="middle">${e(
      lines[0]
    )}</text>`;
  }

  const startY = cy - ((lines.length - 1) * 13) / 2;
  return `<text class="map-room__label" x="${cx}" y="${startY}" font-size="${size}" text-anchor="middle" dominant-baseline="middle">${lines
    .map((line, index) => `<tspan x="${cx}" dy="${index === 0 ? 0 : 14}">${e(line)}</tspan>`)
    .join('')}</text>`;
}

function mapDecor(item) {
  if (item.type === 'stairs') {
    let lines = '';
    for (let index = 1; index < 7; index += 1) {
      const y = item.y + (item.h / 7) * index;
      lines += `<line x1="${item.x + 10}" y1="${y}" x2="${item.x + item.w - 10}" y2="${y}" />`;
    }
    return `<g class="map-stairs"><rect x="${item.x}" y="${item.y}" width="${item.w}" height="${item.h}" />${lines}</g>`;
  }
  if (item.type === 'void') {
    return `<rect class="map-void" x="${item.x}" y="${item.y}" width="${item.w}" height="${item.h}" />`;
  }
  if (item.type === 'entrance') {
    return `<g class="map-entrance"><rect x="${item.x}" y="${item.y}" width="${item.w}" height="${item.h}" /><text x="${
      item.x + item.w / 2
    }" y="${item.y + item.h / 2}" text-anchor="middle" dominant-baseline="middle">ВХОД</text><rect x="${
      item.x + item.w / 2 - 22
    }" y="${item.y + item.h + 4}" width="44" height="7" /></g>`;
  }
  if (item.type === 'small') {
    const cx = item.x + item.w / 2;
    const cy = item.y + item.h / 2;
    const tone = item.tone ? ` is-${item.tone}` : '';
    return `<g class="map-small${tone}"><rect x="${item.x}" y="${item.y}" width="${item.w}" height="${item.h}" /><text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="middle">${e(
      item.label
    )}</text></g>`;
  }
  if (item.type === 'divider') {
    const cx = item.x + item.w / 2;
    const cy = item.y + item.h / 2;
    return `<g class="map-divider"><rect x="${item.x}" y="${item.y}" width="${item.w}" height="${item.h}" /><text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="middle" transform="rotate(-90 ${cx} ${cy})">${e(
      item.label
    )}</text></g>`;
  }
  return '';
}

function mapSVG(floor, data, selectedRoom) {
  const decor = (floor.decor || []).map(mapDecor).join('');
  const rooms = floor.rooms
    .map((room) => {
      const status = roomStatusData(data, room.id);
      const statusKey = statusClass(status ? status.status : 'unknown');
      const isSelected = room.id === selectedRoom;
      const label = roomLabel(room);
      const aria = `${label}: ${MAP_STATUS_LABEL[statusKey] || 'Нет данных'}`;
      const dotX = room.x + room.w - 8;
      const dotY = room.y + 8;
      const tone = room.tone ? `is-tone-${room.tone}` : '';
      return `<g class="map-room is-${statusKey} ${isSelected ? 'is-selected' : ''} ${tone}" data-room-id="${room.id}" tabindex="0" role="button" aria-label="${e(
        aria
      )}" aria-pressed="${isSelected}">
        <title>${e(label)} · ${e(MAP_STATUS_LABEL[statusKey] || 'Нет данных')}</title>
        <rect x="${room.x}" y="${room.y}" width="${room.w}" height="${room.h}" />
        <circle class="map-room__dot" cx="${dotX}" cy="${dotY}" r="3.4" />
        ${mapRoomLabel(room, room.vertical ? 12 : 13)}
      </g>`;
    })
    .join('');

  return `<svg class="map-svg" viewBox="0 0 1000 560" role="img" aria-label="Схема кабинетов: ${e(
    floor.title
  )}">
    <rect class="map-shell" x="50" y="30" width="900" height="500" rx="5" />
    ${decor}
    ${rooms}
  </svg>`;
}

function mapDateLabel(dateKey) {
  const now = collegeNow();
  if (dateKey === now.date) return 'Сегодня';
  if (dateKey === addDays(now.date, 1)) return 'Завтра';
  return `${weekdayShort(dateKey)}, ${formatDateLong(dateKey)}`;
}

function mapLessonHTML(lesson) {
  const groups = (lesson.groups || [])
    .map(
      (group) =>
        `<a class="room-group" href="#/group/${encodeURIComponent(group.name)}/${startOfWeek(
          lesson.date
        )}">${e(group.name)}</a>`
    )
    .join(', ');
  const teachers = (lesson.teachers || []).map((teacher) => shortPerson(teacher.fio)).join(', ');
  return `<div class="room-lesson">
    <div class="room-lesson__time">${e(mapDateLabel(lesson.date))} · ${e(lesson.startTime)}–${e(
      lesson.endTime
    )} · ${e(lesson.lessonNumber)} урок</div>
    <h4 class="room-lesson__subject">${e(lesson.subject)}</h4>
    ${groups ? `<p class="room-lesson__groups">${groups}</p>` : ''}
    ${teachers ? `<p class="room-lesson__teacher">${e(teachers)}</p>` : ''}
    ${lesson.replacement ? `<span class="room-lesson__badge">${e(lesson.replacement)}</span>` : ''}
  </div>`;
}

function roomPanelLoadingHTML(floor, room, date) {
  return `<div class="map-panel__head">
      <div>
        <div class="eyebrow">${e(floor.title)}</div>
        <h2>${e(roomLabel(room))}</h2>
        <p>${e(mapDateLabel(date))} · загружаем данные…</p>
      </div>
    </div>
    <div class="map-panel__note">${icon('clock')}<p>Проверяем расписание кабинета на выбранный день.</p></div>`;
}

function roomPanelHTML(floor, room, status, date) {
  if (!room) {
    return `<div class="map-panel__empty">
      ${icon('map')}
      <h3>Выберите кабинет</h3>
      <p>Нажмите на комнату на схеме или на номер ниже — покажем расписание кабинета на выбранный день.</p>
    </div>`;
  }

  const statusKey = statusClass(status ? status.status : 'unknown');
  const statusLabel = MAP_STATUS_LABEL[statusKey] || 'Нет данных';
  const cabinet = (status && status.cabinet) || room.cabinet || '';
  const current = (status && status.current) || [];
  const next = status && status.next;
  const dayLessons = (status && status.lessons) || [];
  const isToday = status ? status.isToday !== false : date === collegeNow().date;
  const dateLabel = mapDateLabel((status && status.date) || date);

  const head = `<div class="map-panel__head">
      <div>
        <div class="eyebrow">${e(floor.title)}</div>
        <h2>${e(roomLabel(room))}</h2>
        <p>${cabinet ? e(cabinet) : 'Кабинет вне расписания'} <span class="dot" aria-hidden="true"></span> ${e(
          dateLabel
        )}</p>
      </div>
      <span class="status-pill is-${statusKey}"><span class="status-pill__dot"></span>${e(
        statusLabel
      )}</span>
    </div>`;

  const noData = `<div class="map-panel__note">${icon('inbox')}<p>${
    status && status.note
      ? e(status.note)
      : 'Для этого кабинета нет данных о занятиях в расписании.'
  }</p></div>`;

  if (statusKey === 'no-data') return head + noData;

  if (!isToday) {
    return `${head}
      <div class="room-section">
        <div class="room-section__title">${icon('calendar')} ${e(dateLabel)}</div>
        ${
          dayLessons.length
            ? dayLessons.map(mapLessonHTML).join('')
            : `<p class="map-panel__muted">${
                status && status.note ? e(status.note) : 'На этот день уроков нет'
              }</p>`
        }
      </div>`;
  }

  return `${head}
    ${
      current.length
        ? `<div class="room-section">
             <div class="room-section__title">${icon('clock')} Сейчас идёт</div>
             ${current.map(mapLessonHTML).join('')}
           </div>`
        : statusKey === 'free'
          ? `<div class="room-section">
               <div class="room-section__title">${icon('clock')} Сейчас</div>
               <p class="room-free">Кабинет свободен</p>
             </div>`
          : ''
    }

    ${
      statusKey !== 'no-data'
        ? `<div class="room-section">
             <div class="room-section__title">${icon('calendar')} Ближайший урок</div>
             ${
               next
                 ? mapLessonHTML(next)
                 : `<p class="map-panel__muted">${
                     status && status.note
                       ? e(status.note)
                       : 'На ближайшие дни уроков нет'
                   }</p>`
             }
           </div>`
        : ''
    }`;
}

function floorTabsHTML(currentFloor) {
  return `<div class="floor-tabs" role="tablist" aria-label="Этажи">
    ${FLOORS.map(
      (floor) =>
        `<button class="floor-tab ${floor.floor === currentFloor ? 'is-active' : ''}" type="button" role="tab" aria-selected="${
          floor.floor === currentFloor
        }" data-floor="${floor.floor}">
          <span class="floor-tab__num">${floor.floor}</span>
          <span>этаж</span>
        </button>`
    ).join('')}
  </div>`;
}

function mapDatesHTML(selectedDate) {
  const now = collegeNow();
  const dates = Array.from({ length: 7 }, (_, index) => addDays(now.date, index));
  return `<div class="map-dates" role="tablist" aria-label="Дата расписания кабинетов">
    ${dates
      .map((date) => {
        const name =
          date === now.date
            ? 'Сегодня'
            : date === addDays(now.date, 1)
              ? 'Завтра'
              : weekdayShort(date, true);
        return `<button class="map-date ${
          date === selectedDate ? 'is-active' : ''
        }" type="button" role="tab" aria-selected="${date === selectedDate}" data-map-date="${date}" aria-label="${e(
          mapDateLabel(date)
        )}">
          <span class="map-date__name">${e(name)}</span>
          <span class="map-date__num">${dayNumber(date)}</span>
        </button>`;
      })
      .join('')}
  </div>`;
}

function roomChipsHTML(floor, data, selectedRoom) {
  return `<div class="map-chips">
    ${floor.rooms
      .map((room) => {
        const status = roomStatusData(data, room.id);
        const statusKey = statusClass(status ? status.status : 'unknown');
        return `<button class="room-chip is-${statusKey} ${
          room.id === selectedRoom ? 'is-active' : ''
        }" type="button" data-room-id="${room.id}">
          <span class="room-chip__dot"></span>${e(roomLabel(room))}
        </button>`;
      })
      .join('')}
  </div>`;
}

export function buildingsView(state) {
  return `
    <div class="page-head">
      <div>
        <div class="eyebrow">${e(state.meta.institution.shortName)} · корпуса</div>
        <h1 class="page-head__title">Карта кабинетов</h1>
        <p class="page-head__sub">Выберите здание, чтобы посмотреть схему этажей</p>
      </div>
    </div>

    <div class="building-grid">
      <div class="building-card is-soon" role="group" aria-label="1 здание — скоро">
        <span class="building-card__badge">Скоро</span>
        <span class="building-card__icon">${icon('map')}</span>
        <span class="building-card__num">1</span>
        <h2>1 здание</h2>
        <p>Схема первого здания появится позже. Хотите помочь с ней?</p>
        <a
          class="building-card__help"
          href="https://t.me/schedulekpk_bot"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Написать в Telegram, чтобы помочь со схемой 1 здания"
        >${icon('send', 'icon--sm')} Напишите нам в Telegram</a>
        <span class="building-card__note">В разработке</span>
      </div>

      <a class="building-card is-ready" href="#/map/1">
        <span class="building-card__badge">4 этажа</span>
        <span class="building-card__icon">${icon('map')}</span>
        <span class="building-card__num">2</span>
        <h2>2 здание</h2>
        <p>Кабинеты 1–45, спортзал, актовый зал, столовая</p>
        <span class="building-card__note">Открыть карту ${icon('arrow-right', 'icon--sm')}</span>
      </a>
    </div>
  `;
}

export function mapView(state) {
  const map = state.map || { floor: 1, date: null, data: {}, selectedRoom: null };
  const floor = getFloor(map.floor);
  const date = map.date || collegeNow().date;
  const dataKey = `${floor.floor}:${date}`;
  const data = map.data ? map.data[dataKey] : null;
  const selectedRoom = map.selectedRoom
    ? floor.rooms.find((room) => room.id === map.selectedRoom)
    : null;
  const selectedStatus = selectedRoom ? roomStatusData(data, selectedRoom.id) : null;
  const loading = map.loading && !data;
  const error = map.error && !data;

  return `
    <div class="page-head">
      <div>
        <a class="btn btn--ghost btn--sm page-head__back" href="#/map">${icon(
          'chevron-left'
        )} Все здания</a>
        <div class="eyebrow">${e(state.meta.institution.shortName)} · корпус</div>
        <h1 class="page-head__title">Карта кабинетов</h1>
        <p class="page-head__sub">
          ${data ? e(data.building || '2 здание') : '2 здание'}
          <span class="dot" aria-hidden="true"></span>
          <span>${e(mapDateLabel(date))}</span>
        </p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost btn--sm" type="button" data-map-refresh>
          ${icon('refresh')} Обновить
        </button>
      </div>
    </div>

    ${floorTabsHTML(floor.floor)}
    ${mapDatesHTML(date)}

    ${
      error
        ? errorView(map.error)
        : `<div class="map-layout">
             <section class="map-card">
               <div class="map-card__head">
                 <div>
                   <h2>Схема кабинетов · ${e(floor.title)}</h2>
                   <p>${data ? `${e(mapDateLabel(date))} · обновлено в ${e(data.now)}` : 'Загружаем расписание…'}</p>
                 </div>
                 <div class="map-legend">
                   <span><i class="legend-dot is-free"></i>Свободен</span>
                   <span><i class="legend-dot is-busy"></i>Занят</span>
                   <span><i class="legend-dot is-scheduled"></i>Есть уроки</span>
                   <span><i class="legend-dot is-no-data"></i>Нет данных</span>
                 </div>
               </div>
               ${
                 loading
                   ? `<div class="map-skeleton"><div class="skeleton"></div></div>`
                   : `<div class="map-canvas">${mapSVG(floor, data, map.selectedRoom)}</div>
                      <p class="map-scroll-hint">Схему можно прокручивать вбок ${icon('arrow-right')}</p>`
               }
               ${roomChipsHTML(floor, data, map.selectedRoom)}
             </section>
             <aside class="map-panel">${
               selectedRoom && !data
                 ? roomPanelLoadingHTML(floor, selectedRoom, date)
                 : roomPanelHTML(floor, selectedRoom, selectedStatus, date)
             }</aside>
           </div>`
    }
  `;
}

export const WINTER_BALL_URL = 'https://winter-ball.kpk-college.workers.dev/';

export const UPDATE_SLIDES = [
  {
    id: 'notes',
    icon: 'sparkle',
    title: 'Личные заметки и ДЗ к урокам',
    text: 'Теперь к любому уроку можно записать домашнее задание или заметку, отметить важное красной рамкой и сразу добавить на следующий урок. Все записи хранятся только у вас на устройстве.',
    gif: '/images/notes-demo.gif',
    alt: 'Демонстрация добавления заметки к уроку',
  },
  {
    id: 'session',
    icon: 'graduation',
    title: 'Новый раздел «Сессия»',
    text: 'В шапке рядом с «Картой» появился раздел «Сессия»: все экзамены, зачёты и диф. зачёты вашей группы в одном месте. Отмечайте оценки и автоматы — карточки меняют цвет и сохраняют прогресс.',
    gif: '/images/session-demo.gif',
    alt: 'Демонстрация раздела Сессия и выбора оценок',
  },
  {
    id: 'attendance',
    icon: 'attendance',
    title: 'Учёт пропусков и больничных',
    text: 'Отмечайте пропущенные уроки (1 ч = 1 урок, лимит 15 ч/мес) прямо из расписания или в новом разделе «Пропуски». Счётчик меняет цвет от зелёного до бордового, а справки, заявления и больничные не идут в лимит.',
    gif: '/images/attendance-demo.gif',
    alt: 'Демонстрация раздела Пропуски и больничных',
  },
  {
    id: 'note-files',
    icon: 'paperclip',
    title: 'Фото и файлы в заметках к урокам',
    text: 'Теперь к любому ДЗ или заметке можно прикрепить фото доски, конспект или документ (до 5 файлов по 15 МБ). Фотографии открываются на весь экран, файлы можно скачать — всё хранится только у вас на устройстве.',
    gif: '/images/note-files-demo.gif',
    alt: 'Демонстрация прикрепления фото и файлов к заметке',
  },
];

/**
 * Одноразовое модальное окно с анонсом только непросмотренных обновлений сайта.
 */
export function updateModalHTML(slides = UPDATE_SLIDES, step = 0) {
  const list = Array.isArray(slides) && slides.length ? slides : UPDATE_SLIDES;
  const total = list.length;
  const index = Math.max(0, Math.min(total - 1, Number(step) || 0));
  const slide = list[index];
  const isLast = index === total - 1;

  return `
    <div class="modal" data-modal="site-update">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel update-modal" role="dialog" aria-modal="true" aria-labelledby="update-modal-title">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="promo-modal__head">
          <div class="promo-modal__badge" aria-hidden="true">${icon(slide.icon)}</div>
          <span class="promo-modal__eyebrow">Обновление сайта</span>
          ${
            total > 1
              ? `<span class="update-modal__counter" aria-label="Шаг ${index + 1} из ${total}">${index + 1}/${total}</span>`
              : ''
          }
        </div>
        <h2 class="promo-modal__title" id="update-modal-title">${e(slide.title)}</h2>
        <p class="promo-modal__text">${e(slide.text)}</p>
        <div class="update-modal__media">
          <img
            src="${e(slide.gif)}"
            alt="${e(slide.alt)}"
            width="600"
            height="360"
          />
        </div>
        <div class="update-modal__actions ${index > 0 ? 'update-modal__actions--split' : ''}">
          ${
            index > 0
              ? `<button class="btn btn--ghost" type="button" data-update-step="${index - 1}">Назад</button>`
              : ''
          }
          ${
            isLast
              ? `<button class="btn btn--primary" type="button" data-close-modal>Хорошо</button>`
              : `<button class="btn btn--primary" type="button" data-update-step="${index + 1}">Далее</button>`
          }
        </div>
      </div>
    </div>
  `;
}

/**
 * Модальное окно-приглашение на неофициальный сайт поиска пары на зимний бал.
 */
export function winterBallModalHTML() {
  return `
    <div class="modal" data-modal="winter-ball">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel promo-modal" role="dialog" aria-modal="true" aria-labelledby="winter-ball-title">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="promo-modal__head">
          <div class="promo-modal__badge" aria-hidden="true">${icon('snowflake')}</div>
          <span class="promo-modal__eyebrow">Зимний бал · КПК</span>
        </div>
        <h2 class="promo-modal__title" id="winter-ball-title">Поиск пары на зимний бал</h2>
        <p class="promo-modal__text">
          Появился неофициальный сайт для поиска пары на зимний бал. Загляните туда и посоветуйте его друзьям и одногруппникам!
        </p>
        <div class="promo-modal__actions">
          <a
            class="btn btn--primary"
            href="${WINTER_BALL_URL}"
            target="_blank"
            rel="noopener noreferrer"
            data-winter-ball-visit
          >${icon('external', 'icon--sm')}<span>Посетить</span></a>
          <button class="btn btn--ghost" type="button" data-close-modal>Закрыть</button>
        </div>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Сессия                                                              */
/* ------------------------------------------------------------------ */

const SESSION_GRADE_META = {
  auto: { label: 'Автомат', tone: 'green', passed: true },
  5: { label: '5', tone: 'green', passed: true },
  pass: { label: 'Сдал', tone: 'green', passed: true },
  4: { label: '4', tone: 'blue', passed: true },
  3: { label: '3', tone: 'amber', passed: true },
  2: { label: '2', tone: 'red', passed: false },
  fail: { label: 'Не сдал', tone: 'red', passed: false },
};

export function sessionGradeModalHTML({ item, currentGrade = null } = {}) {
  if (!item) return '';
  const isCredit = item.kind === 'credit';
  const options = isCredit
    ? [
        { value: 'pass', label: 'Сдал', tone: 'green' },
        { value: 'fail', label: 'Не сдал', tone: 'red' },
        { value: 'auto', label: 'Автомат', tone: 'green' },
      ]
    : [
        { value: '2', label: '2', tone: 'red' },
        { value: '3', label: '3', tone: 'amber' },
        { value: '4', label: '4', tone: 'blue' },
        { value: '5', label: '5', tone: 'green' },
        { value: 'auto', label: 'Автомат', tone: 'green' },
      ];

  const dateText = item.date
    ? `${weekdayShort(item.date, true)}, ${formatDateFull(item.date)}`
    : '';
  const timeText =
    item.startTime && item.endTime ? `${item.startTime}–${item.endTime}` : item.startTime || '';
  const meta = [item.kindLabel, dateText, timeText].filter(Boolean).join(' · ');

  return `
    <div class="modal" data-modal="session-grade">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel grade-modal" role="dialog" aria-modal="true" aria-labelledby="grade-modal-title">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="grade-modal__head">
          <span class="session-kind session-kind--${e(item.kind)}">${e(item.kindLabel)}</span>
          <h2 class="grade-modal__title" id="grade-modal-title">${e(item.subject)}</h2>
          ${meta ? `<p class="grade-modal__meta">${e(meta)}</p>` : ''}
        </div>

        <p class="grade-modal__prompt">Выберите результат:</p>
        <div class="grade-picker ${isCredit ? 'grade-picker--credit' : 'grade-picker--exam'}">
          ${options
            .map(
              (opt) => `
                <button
                  class="grade-opt grade-opt--${opt.tone} ${currentGrade === opt.value ? 'is-selected' : ''}"
                  type="button"
                  data-session-grade="${opt.value}"
                >${e(opt.label)}</button>
              `
            )
            .join('')}
        </div>

        ${
          currentGrade
            ? `<div class="grade-modal__foot">
                 <button class="btn btn--ghost btn--sm" type="button" data-session-clear>Сбросить оценку</button>
               </div>`
            : ''
        }
      </div>
    </div>
  `;
}

export function sessionView(state) {
  const group = state.group;
  if (!group) {
    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">${e(state.meta.institution.shortName)} · Аттестация</div>
          <h1 class="page-head__title">Сессия</h1>
          <p class="page-head__sub">Выберите группу, чтобы увидеть список экзаменов и зачётов</p>
        </div>
      </div>
      <div class="session-empty">
        ${icon('graduation')}
        <h2>Группа ещё не выбрана</h2>
        <p>Выберите вашу группу — мы подгрузим экзамены, зачёты и диф. зачёты из расписания.</p>
        <button class="btn btn--primary" type="button" data-open-picker>Выбрать группу</button>
      </div>
    `;
  }

  const entry = state.session.data[group.id];
  const loading = state.session.loading && !entry;
  const error = state.session.error && !entry;
  const items = entry?.items || [];
  const grades = state.sessionGrades || {};

  const passedCount = items.filter((item) => SESSION_GRADE_META[grades[item.id]]?.passed).length;
  const examsCount = items.filter((item) => item.kind === 'exam').length;
  const diffCount = items.filter((item) => item.kind === 'diff').length;
  const creditCount = items.filter((item) => item.kind === 'credit').length;

  const summaryParts = [];
  if (examsCount) summaryParts.push(`${examsCount} ${pluralRu(examsCount, ['экзамен', 'экзамена', 'экзаменов'])}`);
  if (diffCount) summaryParts.push(`${diffCount} ${pluralRu(diffCount, ['диф. зачёт', 'диф. зачёта', 'диф. зачётов'])}`);
  if (creditCount) summaryParts.push(`${creditCount} ${pluralRu(creditCount, ['зачёт', 'зачёта', 'зачётов'])}`);

  return `
    <div class="page-head">
      <div>
        <div class="eyebrow">${e(state.meta.institution.shortName)} · ${e(group.specialtyName)}</div>
        <h1 class="page-head__title">
          Сессия
          <button class="group-chip" type="button" data-open-picker aria-label="Сменить группу">
            ${icon('users')} ${e(group.name)} ${icon('chevron-down', 'icon--sm')}
          </button>
        </h1>
        <p class="page-head__sub">
          ${e(groupMeta(group))}
          ${
            items.length
              ? `<span class="dot" aria-hidden="true"></span><span>Сдано ${passedCount} из ${items.length}</span>`
              : ''
          }
        </p>
      </div>
    </div>

    ${
      error
        ? errorView(state.session.error, { retry: true })
        : loading
          ? `<div class="session-list">
               ${Array.from({ length: 4 }, () => '<div class="skeleton skel-session"></div>').join('')}
             </div>`
          : !items.length
            ? `<div class="session-empty">
                 ${icon('graduation')}
                 <h2>Пока нет данных по сессии</h2>
                 <p>В расписании группы ${e(group.name)} на ближайшие два месяца пока не отмечены экзамены и зачёты.</p>
               </div>`
            : `
              <div class="session-summary">
                <div class="session-summary__stats">
                  <strong>Прогресс: ${passedCount} из ${items.length}</strong>
                  ${summaryParts.length ? `<span>${e(summaryParts.join(' · '))}</span>` : ''}
                </div>
                <div class="session-summary__bar" aria-hidden="true">
                  <span style="width:${Math.round((passedCount / items.length) * 100)}%"></span>
                </div>
              </div>

              <div class="session-list">
                ${items
                  .map((item) => {
                    const gradeKey = grades[item.id] || null;
                    const gradeMeta = gradeKey ? SESSION_GRADE_META[gradeKey] : null;
                    const dateText = item.date
                      ? `${weekdayShort(item.date, true)}, ${formatDateFull(item.date)}`
                      : '';
                    const timeText =
                      item.startTime && item.endTime
                        ? `${item.startTime}–${item.endTime}`
                        : item.startTime || '';
                    const teachersText = item.teachers.map((t) => shortPerson(t)).join(', ');
                    const cabText = item.cabinets.join(', ');
                    const metaItems = [dateText, timeText, cabText, teachersText].filter(Boolean);

                    return `
                      <button
                        class="session-card ${gradeMeta ? `is-graded grade--${gradeMeta.tone}` : ''}"
                        type="button"
                        data-session-item="${e(item.id)}"
                      >
                        <div class="session-card__main">
                          <div class="session-card__top">
                            <span class="session-kind session-kind--${e(item.kind)}">${e(item.kindLabel)}</span>
                          </div>
                          <h3 class="session-card__subject">${e(item.subject)}</h3>
                          ${
                            metaItems.length
                              ? `<div class="session-card__meta">
                                   ${metaItems
                                     .map((part) => `<span>${e(part)}</span>`)
                                     .join('<span class="dot" aria-hidden="true"></span>')}
                                 </div>`
                              : ''
                          }
                        </div>
                        <div class="session-card__side">
                          ${
                            gradeMeta
                              ? `<span class="session-grade session-grade--${gradeMeta.tone}">${e(gradeMeta.label)}</span>`
                              : `<span class="session-grade session-grade--empty">Оценка</span>`
                          }
                        </div>
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            `
    }
  `;
}

/* ------------------------------------------------------------------ */
/* Посещаемость и пропуски                                             */
/* ------------------------------------------------------------------ */

const ATTENDANCE_LIMIT = 15;
const MONTH_NAMES_NOM = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
];

const REASON_LABELS = {
  unexcused: 'Без причины',
  medical: 'Со справкой',
  statement: 'По заявлению',
};

function attendanceTone(unexcusedHours) {
  const h = Number(unexcusedHours) || 0;
  if (h <= 0) return { tone: 'neutral', label: 'Пропусков нет' };
  if (h <= 10) return { tone: 'green', label: 'В пределах нормы' };
  if (h <= 14) return { tone: 'yellow', label: 'Близко к лимиту' };
  if (h <= 20) return { tone: 'red', label: 'Лимит 15 ч превышен' };
  return { tone: 'maroon', label: 'Критически много' };
}

function findSickLeaveForDate(sickLeaves, dateKey) {
  return (sickLeaves || []).find((item) => item.start <= dateKey && dateKey <= item.end) || null;
}

function monthDaysRange(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  const totalDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const days = [];
  for (let d = 1; d <= totalDays; d++) {
    days.push(`${y}-${pad(m)}-${pad(d)}`);
  }
  return { year: y, month: m, totalDays, days };
}

function computeMonthAttendance(attendance, monthKey) {
  const entries = attendance?.entries || {};
  const sickLeaves = attendance?.sickLeaves || [];
  const { days } = monthDaysRange(monthKey);

  let unexcusedHours = 0;
  let excusedHours = 0;
  let sickDays = 0;
  const monthEntries = [];

  for (const dateKey of days) {
    const sick = findSickLeaveForDate(sickLeaves, dateKey);
    if (sick) sickDays++;

    const entry = entries[dateKey];
    if (entry && entry.hours > 0) {
      const effectiveExcused = Boolean(sick) || entry.reason !== 'unexcused';
      if (effectiveExcused) {
        excusedHours += Number(entry.hours) || 0;
      } else {
        unexcusedHours += Number(entry.hours) || 0;
      }
      monthEntries.push({
        date: dateKey,
        hours: Number(entry.hours) || 0,
        reason: entry.reason || 'unexcused',
        note: entry.note || '',
        coveredBySick: sick,
        effectiveExcused,
      });
    }
  }

  monthEntries.sort((a, b) => b.date.localeCompare(a.date));
  const toneInfo = attendanceTone(unexcusedHours);
  return {
    unexcusedHours,
    excusedHours,
    sickDays,
    entries: monthEntries,
    ...toneInfo,
  };
}

function attendanceQuickButtonHTML(attendance) {
  const monthKey = collegeNow().date.slice(0, 7);
  const stats = computeMonthAttendance(attendance, monthKey);
  return `
    <button
      class="att-quick-btn att-tone--${stats.tone}"
      type="button"
      data-open-attendance
      title="Отметить пропуск за день (лимит 15 ч/мес)"
    >
      ${icon('attendance', 'icon--sm')}
      <span class="att-quick-btn__label">Пропуски</span>
      <strong class="att-quick-btn__val">${stats.unexcusedHours}/${ATTENDANCE_LIMIT} ч</strong>
    </button>
  `;
}

function dayAttendanceBadgeHTML(dateKey, attendance) {
  const sick = findSickLeaveForDate(attendance?.sickLeaves || [], dateKey);
  const entry = attendance?.entries?.[dateKey];
  if (!sick && !entry) return '';
  if (sick) {
    return `<button class="day-att-pill day-att-pill--excused" type="button" data-open-attendance="${e(dateKey)}" title="${sick.type === 'statement' ? 'По заявлению' : 'На больничном'}">${sick.type === 'statement' ? 'Заявл.' : 'Больн.'}</button>`;
  }
  const excused = entry.reason !== 'unexcused';
  return `<button class="day-att-pill ${excused ? 'day-att-pill--excused' : 'day-att-pill--unexcused'}" type="button" data-open-attendance="${e(dateKey)}" title="${e(REASON_LABELS[entry.reason] || '')}: ${entry.hours} ч">${excused ? `${entry.hours} ч ✓` : `-${entry.hours} ч`}</button>`;
}

export function attendanceEntryModalHTML({
  date,
  entry = null,
  dayLessonsCount = 0,
  coveredBySick = null,
  showFullLink = false,
} = {}) {
  const isEdit = Boolean(entry);
  const hours = entry ? entry.hours : dayLessonsCount > 0 ? Math.min(dayLessonsCount, 6) : 2;
  const reason = entry ? entry.reason : 'unexcused';
  const note = entry ? entry.note || '' : '';

  const hourPresets = [1, 2, 3, 4, 6];
  if (dayLessonsCount > 0 && !hourPresets.includes(dayLessonsCount)) {
    hourPresets.push(dayLessonsCount);
    hourPresets.sort((a, b) => a - b);
  }

  return `
    <div class="modal" data-modal="attendance-entry">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel att-modal" role="dialog" aria-modal="true" aria-labelledby="att-modal-title">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="att-modal__head">
          <div class="att-modal__eyebrow">Посещаемость · 1 ч = 1 урок</div>
          <h2 class="att-modal__title" id="att-modal-title">${isEdit ? 'Редактировать пропуск' : 'Отметить пропуск'}</h2>
        </div>

        ${
          coveredBySick
            ? `<div class="att-modal__notice">
                 Эта дата попадает в период (${e(formatDateFull(coveredBySick.start))} – ${e(formatDateFull(coveredBySick.end))}), поэтому в лимит 15 ч она не засчитывается.
               </div>`
            : ''
        }

        <div class="att-form">
          <div class="att-field">
            <label class="att-field__label" for="att-date">Дата</label>
            <input class="att-input" type="date" id="att-date" value="${e(date)}" />
          </div>

          <div class="att-field">
            <label class="att-field__label" for="att-hours">Количество пропущенных уроков (часов)</label>
            <div class="att-chips">
              ${hourPresets
                .map(
                  (h) => `
                    <button
                      class="att-chip ${hours === h ? 'is-selected' : ''}"
                      type="button"
                      data-att-hours="${h}"
                    >${h} ч${dayLessonsCount > 0 && h === dayLessonsCount ? ' · весь день' : ''}</button>
                  `
                )
                .join('')}
            </div>
            <input class="att-input att-input--num" type="number" id="att-hours" min="1" max="16" value="${hours}" />
          </div>

          <div class="att-field">
            <span class="att-field__label">Причина</span>
            <div class="att-reasons">
              <button class="att-reason-btn ${reason === 'unexcused' ? 'is-selected' : ''}" type="button" data-att-reason="unexcused">
                <strong>Без причины</strong>
                <span>идёт в счётчик</span>
              </button>
              <button class="att-reason-btn ${reason === 'medical' ? 'is-selected' : ''}" type="button" data-att-reason="medical">
                <strong>Со справкой</strong>
                <span>не считается</span>
              </button>
              <button class="att-reason-btn ${reason === 'statement' ? 'is-selected' : ''}" type="button" data-att-reason="statement">
                <strong>По заявлению</strong>
                <span>не считается</span>
              </button>
            </div>
          </div>

          <div class="att-field">
            <label class="att-field__label" for="att-note">Комментарий <span class="att-field__opt">(необязательно)</span></label>
            <input class="att-input" type="text" id="att-note" maxlength="140" placeholder="Например, проспал первые 2 урока" value="${e(note)}" />
          </div>
        </div>

        <div class="att-modal__actions">
          <button class="btn btn--primary" type="button" data-att-save>Сохранить</button>
          ${
            isEdit
              ? `<button class="btn btn--danger" type="button" data-att-delete="${e(date)}">${icon('trash', 'icon--sm')}<span>Удалить</span></button>`
              : ''
          }
        </div>

        ${
          showFullLink
            ? `<div class="att-modal__foot">
                 <a class="att-modal__link" href="#/attendance" data-close-modal>
                   Открыть календарь пропусков и больничных ${icon('arrow-right', 'icon--sm')}
                 </a>
               </div>`
            : ''
        }
      </div>
    </div>
  `;
}

export function sickLeaveModalHTML({ start, end } = {}) {
  return `
    <div class="modal" data-modal="sick-leave">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel att-modal" role="dialog" aria-modal="true" aria-labelledby="sick-modal-title">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="att-modal__head">
          <div class="att-modal__eyebrow">Уважительный период</div>
          <h2 class="att-modal__title" id="sick-modal-title">Больничный или заявление</h2>
          <p class="att-modal__sub">Дни в этом диапазоне не учитываются в месячном лимите 15 ч.</p>
        </div>

        <div class="att-form">
          <div class="att-date-row">
            <div class="att-field">
              <label class="att-field__label" for="sick-start">С какого числа</label>
              <input class="att-input" type="date" id="sick-start" value="${e(start)}" />
            </div>
            <div class="att-field">
              <label class="att-field__label" for="sick-end">По какое число</label>
              <input class="att-input" type="date" id="sick-end" value="${e(end)}" />
            </div>
          </div>

          <div class="att-field">
            <span class="att-field__label">Основание</span>
            <div class="att-reasons att-reasons--two">
              <button class="sick-type-btn is-selected" type="button" data-sick-type="medical">
                <strong>Больничный (справка)</strong>
                <span>медицинская справка</span>
              </button>
              <button class="sick-type-btn" type="button" data-sick-type="statement">
                <strong>По заявлению</strong>
                <span>семейные обстоятельства</span>
              </button>
            </div>
          </div>

          <div class="att-field">
            <label class="att-field__label" for="sick-note">Комментарий <span class="att-field__opt">(необязательно)</span></label>
            <input class="att-input" type="text" id="sick-note" maxlength="140" placeholder="Например, ОРВИ, справка №12" />
          </div>
        </div>

        <div class="att-modal__actions">
          <button class="btn btn--primary" type="button" data-sick-save>Добавить период</button>
          <button class="btn btn--ghost" type="button" data-close-modal>Отмена</button>
        </div>
      </div>
    </div>
  `;
}

function periodDaysCount(start, end) {
  const diff = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);
  return Math.max(1, diff + 1);
}

export function attendanceView(state) {
  const now = collegeNow();
  const monthKey = state.attendanceMonth || now.date.slice(0, 7);
  const { year, month, days } = monthDaysRange(monthKey);
  const monthTitle = `${MONTH_NAMES_NOM[month - 1]} ${year}`;
  const isCurrentMonth = monthKey === now.date.slice(0, 7);

  const attendance = state.attendance || { entries: {}, sickLeaves: [] };
  const stats = computeMonthAttendance(attendance, monthKey);
  const pct = Math.min(100, Math.round((stats.unexcusedHours / ATTENDANCE_LIMIT) * 100));

  // Построение календарной сетки Пн–Вс
  const firstWeekday = isoWeekday(days[0]); // 1..7 (Пн..Вс)
  const leadingBlanks = firstWeekday - 1;
  const cells = [];
  for (let i = 0; i < leadingBlanks; i++) {
    cells.push('<div class="att-cal__blank" aria-hidden="true"></div>');
  }
  for (const dateKey of days) {
    const dayNum = Number(dateKey.slice(8, 10));
    const isToday = dateKey === now.date;
    const isWeekend = [6, 7].includes(isoWeekday(dateKey));
    const sick = findSickLeaveForDate(attendance.sickLeaves, dateKey);
    const entry = attendance.entries[dateKey];

    let cellClass = 'att-cal__day';
    let badge = '';
    if (isToday) cellClass += ' is-today';
    if (isWeekend) cellClass += ' is-weekend';
    if (sick) {
      cellClass += ' is-sick';
      badge = `<span class="att-cal__tag att-cal__tag--sick">${sick.type === 'statement' ? 'Заявл.' : 'Больн.'}</span>`;
    } else if (entry && entry.hours > 0) {
      if (entry.reason === 'unexcused') {
        cellClass += ' is-unexcused';
        badge = `<span class="att-cal__tag att-cal__tag--unexcused">-${entry.hours} ч</span>`;
      } else {
        cellClass += ' is-excused';
        badge = `<span class="att-cal__tag att-cal__tag--excused">${entry.hours} ч · ${entry.reason === 'medical' ? 'спр.' : 'заяв.'}</span>`;
      }
    }

    cells.push(`
      <button class="${cellClass}" type="button" data-open-attendance="${dateKey}">
        <span class="att-cal__num">${dayNum}</span>
        ${badge}
      </button>
    `);
  }

  return `
    <div class="page-head">
      <div>
        <div class="eyebrow">${e(state.meta.institution.shortName)} · Посещаемость</div>
        <h1 class="page-head__title">Пропуски</h1>
        <p class="page-head__sub">Личный учёт пропущенных уроков (1 ч = 1 урок, лимит ${ATTENDANCE_LIMIT} ч в месяц)</p>
      </div>
      <div class="page-head__actions">
        <div class="week-nav" aria-label="Выбор месяца">
          <button class="week-nav__btn" type="button" data-att-month="-1" aria-label="Предыдущий месяц">${icon('chevron-left')}</button>
          <div class="week-nav__label">
            <strong>${e(monthTitle)}</strong>
            <span>${isCurrentMonth ? 'текущий месяц' : 'архив / план'}</span>
          </div>
          <button class="week-nav__btn" type="button" data-att-month="1" aria-label="Следующий месяц">${icon('chevron-right')}</button>
          <button class="week-nav__today" type="button" data-att-month="current">Сейчас</button>
        </div>
      </div>
    </div>

    <section class="att-hero att-tone--${stats.tone}">
      <div class="att-hero__top">
        <div>
          <span class="att-status-pill att-tone--${stats.tone}">${e(stats.label)}</span>
          <div class="att-hero__count">
            <strong>${stats.unexcusedHours}</strong>
            <span>/ ${ATTENDANCE_LIMIT} ч</span>
          </div>
          <p class="att-hero__sub">Неуважительных за ${e(monthTitle.toLowerCase())}</p>
        </div>
        <div class="att-hero__actions">
          <button class="btn btn--primary" type="button" data-open-attendance>${icon('plus', 'icon--sm')}<span>Отметить пропуск</span></button>
          <button class="btn btn--ghost" type="button" data-open-sick-leave>Больничный / период</button>
        </div>
      </div>

      <div class="att-hero__bar" aria-hidden="true">
        <span style="width:${pct}%"></span>
      </div>

      <div class="att-hero__meta">
        <div class="att-stat">
          <span>По уважительной (справка / заявление)</span>
          <strong>${stats.excusedHours} ч</strong>
        </div>
        <div class="att-stat">
          <span>Дней на больничном / по заявлению</span>
          <strong>${stats.sickDays} дн.</strong>
        </div>
        <div class="att-legend">
          <span class="att-dot att-dot--green">1–10</span>
          <span class="att-dot att-dot--yellow">11–14</span>
          <span class="att-dot att-dot--red">15–20</span>
          <span class="att-dot att-dot--maroon">21+</span>
        </div>
      </div>
    </section>

    <div class="att-grid">
      <section class="att-card">
        <div class="att-card__head">
          <h2>Календарь · ${e(monthTitle)}</h2>
          <span class="att-card__hint">Нажмите на день, чтобы отметить пропуск</span>
        </div>
        <div class="att-cal__weekdays" aria-hidden="true">
          <span>Пн</span><span>Вт</span><span>Ср</span><span>Чт</span><span>Пт</span><span>Сб</span><span>Вс</span>
        </div>
        <div class="att-cal__grid">${cells.join('')}</div>
      </section>

      <div class="att-side">
        <section class="att-card">
          <div class="att-card__head">
            <h2>Больничные и заявления</h2>
            <button class="btn btn--soft btn--sm" type="button" data-open-sick-leave>${icon('plus', 'icon--sm')} Добавить</button>
          </div>
          ${
            attendance.sickLeaves.length
              ? `<div class="att-periods">
                   ${attendance.sickLeaves
                     .map((item) => {
                       const countDays = periodDaysCount(item.start, item.end);
                       return `
                         <div class="att-period">
                           <div class="att-period__info">
                             <div class="att-period__dates">
                               ${e(formatDateFull(item.start))} — ${e(formatDateFull(item.end))}
                               <span class="att-period__days">${countDays} ${pluralRu(countDays, ['день', 'дня', 'дней'])}</span>
                             </div>
                             <div class="att-period__meta">
                               <span class="att-pill att-pill--excused">${item.type === 'statement' ? 'По заявлению' : 'Больничный'}</span>
                               ${item.note ? `<span>${e(item.note)}</span>` : ''}
                             </div>
                           </div>
                           <button class="icon-btn att-period__del" type="button" data-sick-delete="${e(item.id)}" aria-label="Удалить период" title="Удалить период">
                             ${icon('trash', 'icon--sm')}
                           </button>
                         </div>
                       `;
                     })
                     .join('')}
                 </div>`
              : `<p class="att-card__empty">Нет добавленных периодов. Добавьте даты больничного или заявления — эти дни не будут засчитываться в лимит 15 ч.</p>`
          }
        </section>

        <section class="att-card">
          <div class="att-card__head">
            <h2>Записи за месяц</h2>
            <span class="att-card__hint">${stats.entries.length} ${pluralRu(stats.entries.length, ['день', 'дня', 'дней'])}</span>
          </div>
          ${
            stats.entries.length
              ? `<div class="att-log">
                   ${stats.entries
                     .map(
                       (item) => `
                         <button class="att-log__row" type="button" data-open-attendance="${e(item.date)}">
                           <div class="att-log__main">
                             <div class="att-log__date">${e(weekdayShort(item.date, true))}, ${e(formatDateFull(item.date))}</div>
                             <div class="att-log__meta">
                               <span class="att-pill ${item.effectiveExcused ? 'att-pill--excused' : 'att-pill--unexcused'}">
                                 ${item.coveredBySick ? 'Больничный' : e(REASON_LABELS[item.reason] || 'Без причины')}
                               </span>
                               ${item.note ? `<span class="att-log__note">${e(item.note)}</span>` : ''}
                             </div>
                           </div>
                           <strong class="att-log__hours ${item.effectiveExcused ? 'is-excused' : ''}">${item.hours} ч</strong>
                         </button>
                       `
                     )
                     .join('')}
                 </div>`
              : `<p class="att-card__empty">В этом месяце пропусков пока не отмечено.</p>`
          }
        </section>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Виджет на экран телефона (iOS / Android)                            */
/* ------------------------------------------------------------------ */

export function widgetModalHTML({ os = 'ios', theme = 'dark', groupName = '', groups = [], origin = '' } = {}) {
  const safeOrigin = String(origin || location.origin).replace(/\/+$/, '');
  const selectedGroup = groupName || (groups[0]?.name || '921-ИСиП');
  const isIos = os !== 'android';
  const safeTheme = theme === 'light' || theme === 'glass' ? theme : 'dark';
  const isLight = safeTheme === 'light';
  const isGlass = safeTheme === 'glass';
  const widgetPageUrl = `${safeOrigin}/widget.html?group=${encodeURIComponent(selectedGroup)}&theme=${safeTheme}`;

  return `
    <div class="modal" data-modal="widget-setup">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel widget-modal" role="dialog" aria-modal="true" aria-labelledby="widget-modal-title">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="promo-modal__head">
          <div class="promo-modal__badge" aria-hidden="true">${icon('widget')}</div>
          <span class="promo-modal__eyebrow">Виджет на рабочий стол</span>
        </div>
        <h2 class="promo-modal__title" id="widget-modal-title">Расписание на экране телефона</h2>
        <p class="promo-modal__text">
          Показывает текущий урок, кабинет, время до звонка с полосой прогресса и следующий предмет. Расписание и замены обновляются сами.
        </p>

        <div class="widget-controls">
          <div class="widget-tabs" role="tablist" aria-label="Платформа">
            <button
              class="widget-tab ${isIos ? 'is-active' : ''}"
              type="button"
              role="tab"
              aria-selected="${isIos}"
              data-widget-os="ios"
            >iPhone (iOS)</button>
            <button
              class="widget-tab ${!isIos ? 'is-active' : ''}"
              type="button"
              role="tab"
              aria-selected="${!isIos}"
              data-widget-os="android"
            >Android</button>
          </div>

          <div class="widget-tabs widget-tabs--theme" role="tablist" aria-label="Тема виджета">
            <button
              class="widget-tab ${safeTheme === 'dark' ? 'is-active' : ''}"
              type="button"
              role="tab"
              aria-selected="${safeTheme === 'dark'}"
              data-widget-theme="dark"
            >${icon('moon', 'icon--sm')}<span>Тёмная</span></button>
            <button
              class="widget-tab ${isLight ? 'is-active' : ''}"
              type="button"
              role="tab"
              aria-selected="${isLight}"
              data-widget-theme="light"
            >${icon('sun', 'icon--sm')}<span>Светлая</span></button>
            <button
              class="widget-tab ${isGlass ? 'is-active' : ''}"
              type="button"
              role="tab"
              aria-selected="${isGlass}"
              data-widget-theme="glass"
            >${icon('sparkle', 'icon--sm')}<span>Прозрачная</span></button>
          </div>
        </div>

        <div class="widget-group-row">
          <label class="att-field__label" for="widget-group-select">Ваша группа</label>
          <select id="widget-group-select" class="att-input widget-select">
            ${(groups || [])
              .map(
                (g) =>
                  `<option value="${e(g.name)}" ${g.name === selectedGroup ? 'selected' : ''}>${e(g.name)}</option>`
              )
              .join('')}
          </select>
        </div>

        <div class="widget-preview is-${safeTheme}" aria-label="Предпросмотр виджета">
          <div class="wp-top">
            <span class="wp-day"><span class="wp-dot"></span>ПОНЕДЕЛЬНИК</span>
            <span class="wp-time">08:50 – 09:35</span>
          </div>
          <div class="wp-main">
            <span class="wp-subject">Информатика</span>
            <span class="wp-cab">Кабинет 22</span>
          </div>
          <div class="wp-timer-row">
            <span class="wp-lbl">До звонка</span>
            <span class="wp-count">12 минут</span>
          </div>
          <div class="wp-track"><div class="wp-fill"></div></div>
          <div class="wp-foot">
            <span><strong>Далее</strong>&nbsp; Математика</span>
            <span>09:40</span>
          </div>
        </div>

        ${
          isIos
            ? `
              <div class="widget-actions">
                <button class="btn btn--primary" type="button" data-widget-copy-script>
                  ${icon('copy', 'icon--sm')}<span>Скопировать скрипт</span>
                </button>
                <a
                  class="btn btn--ghost"
                  href="https://apps.apple.com/app/scriptable/id1405459188"
                  target="_blank"
                  rel="noopener noreferrer"
                >${icon('download', 'icon--sm')}<span>Scriptable (App Store)</span></a>
              </div>
              <ol class="widget-steps">
                <li><strong>Установите приложение Scriptable</strong> из App Store по кнопке выше (бесплатно).</li>
                <li>Нажмите <strong>«Скопировать скрипт»</strong>, откройте Scriptable и нажмите <strong>«+»</strong> снизу по центру экрана.</li>
                <li>Вставьте скопированный код в редактор (скрипт сохраняется автоматически). По желанию нажмите на название сверху, чтобы переименовать его, например в «Расписание КПК», и вернитесь назад по стрелочке.</li>
                <li>Перейдите на рабочий стол iPhone, зажмите пустое место → <strong>«Править» → «Добавить виджет»</strong> (или <strong>«+»</strong> вверху слева) → выберите <strong>Scriptable</strong> (средний размер) → <strong>«Добавить виджет»</strong> → нажмите на него (или зажмите → <strong>«Изменить виджет»</strong>) и в поле <em>Script</em> выберите созданный скрипт.</li>
              </ol>
              <p class="widget-note">
                ${
                  isGlass
                    ? 'Для прозрачной/стеклянной темы iPhone убрана сплошная заливка фона и плашки кабинета (вместо неё — тонкая обводка), чтобы текст не скрывался белым блоком.'
                    : `Подсказка: чтобы сменить группу потом, просто впишите её название (например, <code>${e(selectedGroup)}</code>) в поле <em>Parameter</em> в настройках виджета — пересоздавать скрипт не нужно.`
                }
              </p>
            `
            : `
              <div class="widget-actions">
                <button class="btn btn--primary" type="button" data-widget-copy-url>
                  ${icon('copy', 'icon--sm')}<span>Скопировать ссылку</span>
                </button>
                <a
                  class="btn btn--ghost"
                  href="${e(widgetPageUrl)}"
                  target="_blank"
                  rel="noopener noreferrer"
                >${icon('external', 'icon--sm')}<span>Предпросмотр</span></a>
              </div>
              <div class="widget-downloads">
                <span class="widget-downloads__label">Приложения из Google Play:</span>
                <div class="widget-downloads__links">
                  <a
                    class="btn btn--soft btn--sm"
                    href="https://play.google.com/store/apps/details?id=com.webwidget.app"
                    target="_blank"
                    rel="noopener noreferrer"
                  >${icon('download', 'icon--sm')} AnyWidget</a>
                  <a
                    class="btn btn--soft btn--sm"
                    href="https://play.google.com/store/apps/details?id=com.websitewidget.app"
                    target="_blank"
                    rel="noopener noreferrer"
                  >${icon('download', 'icon--sm')} WebsiteWidget</a>
                </div>
              </div>
              <ol class="widget-steps">
                <li><strong>Установите</strong> бесплатное приложение <strong>AnyWidget</strong> или <strong>WebsiteWidget</strong> из Google Play по ссылкам выше.</li>
                <li>Нажмите <strong>«Скопировать ссылку»</strong> — в ней уже сохранены ваша группа (<code>${e(selectedGroup)}</code>) и выбранная тема.</li>
                <li>Добавьте виджет приложения на рабочий стол Android и вставьте скопированную ссылку в настройки URL.</li>
                <li>Укажите интервал автообновления (например, 10–15 минут) и сохраните — готово!</li>
              </ol>
            `
        }
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Админ-панель и статистика                                           */
/* ------------------------------------------------------------------ */

const ROUTE_LABELS = {
  schedule: 'Расписание',
  teachers: 'Преподаватели',
  teacher: 'Расписание преподавателя',
  map: 'Карта этажей',
  buildings: 'Выбор здания',
  session: 'Сессия',
  attendance: 'Пропуски',
  welcome: 'Выбор группы',
};

export function adminLoginModalHTML({ error = '', loading = false } = {}) {
  return `
    <div class="modal" data-modal="admin-login">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel admin-login" role="dialog" aria-modal="true" aria-labelledby="admin-login-title">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="admin-login__head">
          <div class="promo-modal__badge" aria-hidden="true">${icon('sparkle')}</div>
          <div>
            <div class="promo-modal__eyebrow">Служебный вход</div>
            <h2 class="admin-login__title" id="admin-login-title">Админ-панель</h2>
          </div>
        </div>
        <form id="admin-login-form" class="admin-login__form" novalidate>
          <label class="att-field__label" for="admin-password">Пароль администратора</label>
          <input
            class="att-input"
            type="password"
            id="admin-password"
            autocomplete="current-password"
            placeholder="Введите пароль"
            required
          />
          ${error ? `<p class="admin-login__error" role="alert">${e(error)}</p>` : ''}
          <button class="btn btn--primary admin-login__submit" type="submit" ${loading ? 'disabled' : ''}>
            ${loading ? 'Проверяем…' : 'Войти'}
          </button>
        </form>
      </div>
    </div>
  `;
}

export function adminPanelModalHTML(stats, { loading = false } = {}) {
  const s = stats || {};
  const series = Array.isArray(s.dailySeries) ? s.dailySeries : [];
  const maxUnique = Math.max(1, ...series.map((d) => Number(d.unique) || 0));

  const topGroups = Array.isArray(s.topGroups) ? s.topGroups : [];
  const maxGroupCount = Math.max(1, ...topGroups.map((g) => Number(g.count) || 0));

  const routes = Array.isArray(s.routes) ? s.routes : [];
  const maxRouteHits = Math.max(1, ...routes.map((r) => Number(r.hits) || 0));

  const mobileCount = Number(s.devices?.mobile) || 0;
  const desktopCount = Number(s.devices?.desktop) || 0;
  const deviceTotal = Math.max(1, mobileCount + desktopCount);

  const darkCount = Number(s.themes?.dark) || 0;
  const lightCount = Number(s.themes?.light) || 0;
  const themeTotal = Math.max(1, darkCount + lightCount);

  const storageLabel = s.storage === 'cloudflare-d1' ? 'Cloudflare D1' : 'Локальный файл';
  const updated = s.updatedAt ? formatUpdated(s.updatedAt) : '—';

  return `
    <div class="modal" data-modal="admin-panel">
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel admin-modal" role="dialog" aria-modal="true" aria-labelledby="admin-panel-title">
        <button class="modal__close" type="button" data-close-modal aria-label="Закрыть">${icon('x')}</button>
        <div class="admin-head">
          <div>
            <div class="admin-head__eyebrow">
              <span>Статистика сайта</span>
              <span class="admin-badge">${e(storageLabel)}</span>
            </div>
            <h2 class="admin-head__title" id="admin-panel-title">Админ-панель</h2>
            <p class="admin-head__sub">Обновлено: ${e(updated)}</p>
          </div>
          <button class="btn btn--soft btn--sm admin-refresh" type="button" data-admin-refresh ${loading ? 'disabled' : ''}>
            ${icon('refresh', 'icon--sm')}
            <span>${loading ? 'Обновляем…' : 'Обновить'}</span>
          </button>
        </div>

        <div class="admin-kpis">
          <div class="admin-kpi">
            <span class="admin-kpi__label">За всё время</span>
            <strong class="admin-kpi__val">${Number(s.totalUnique) || 0}</strong>
            <span class="admin-kpi__hint">уникальных</span>
          </div>
          <div class="admin-kpi">
            <span class="admin-kpi__label">Сегодня</span>
            <strong class="admin-kpi__val">${Number(s.todayUnique) || 0}</strong>
            <span class="admin-kpi__hint">+${Number(s.newToday) || 0} новых</span>
          </div>
          <div class="admin-kpi admin-kpi--online">
            <span class="admin-kpi__label">Онлайн (15 мин)</span>
            <strong class="admin-kpi__val">${Number(s.onlineNow) || 0}</strong>
            <span class="admin-kpi__hint">сейчас на сайте</span>
          </div>
          <div class="admin-kpi">
            <span class="admin-kpi__label">За 7 дней</span>
            <strong class="admin-kpi__val">${Number(s.weekUnique) || 0}</strong>
            <span class="admin-kpi__hint">уникальных</span>
          </div>
          <div class="admin-kpi">
            <span class="admin-kpi__label">За 30 дней</span>
            <strong class="admin-kpi__val">${Number(s.monthUnique) || 0}</strong>
            <span class="admin-kpi__hint">уникальных</span>
          </div>
          <div class="admin-kpi">
            <span class="admin-kpi__label">Просмотров сегодня</span>
            <strong class="admin-kpi__val">${Number(s.todayHits) || 0}</strong>
            <span class="admin-kpi__hint">вернулись: ${Number(s.returningToday) || 0}</span>
          </div>
        </div>

        <section class="admin-section">
          <h3 class="admin-section__title">Активность за 14 дней</h3>
          <div class="admin-chart" role="img" aria-label="График уникальных пользователей за последние 14 дней">
            ${series
              .map((item) => {
                const u = Number(item.unique) || 0;
                const h = Number(item.hits) || 0;
                const pct = u > 0 ? Math.max(8, Math.round((u / maxUnique) * 100)) : 3;
                const dayLabel = item.day ? Number(item.day.slice(8, 10)) : '';
                return `
                  <div class="admin-chart__col" title="${e(item.day)}: ${u} уник., ${h} просм.">
                    <span class="admin-chart__num">${u > 0 ? u : ''}</span>
                    <div class="admin-chart__track">
                      <div class="admin-chart__bar ${u === 0 ? 'is-empty' : ''}" style="height:${pct}%"></div>
                    </div>
                    <span class="admin-chart__day">${dayLabel}</span>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>

        <div class="admin-columns">
          <section class="admin-section">
            <h3 class="admin-section__title">Популярные группы</h3>
            ${
              topGroups.length
                ? `<div class="admin-bar-list">
                     ${topGroups
                       .map((g) => {
                         const pct = Math.max(4, Math.round((g.count / maxGroupCount) * 100));
                         return `
                           <div class="admin-bar-row">
                             <div class="admin-bar-row__top">
                               <strong>${e(g.name)}</strong>
                               <span>${g.count}</span>
                             </div>
                             <div class="admin-bar-row__track"><span style="width:${pct}%"></span></div>
                           </div>
                         `;
                       })
                       .join('')}
                   </div>`
                : `<p class="admin-empty">Пока нет данных по группам</p>`
            }
          </section>

          <div class="admin-stack">
            <section class="admin-section">
              <h3 class="admin-section__title">Разделы за 30 дней</h3>
              ${
                routes.length
                  ? `<div class="admin-bar-list">
                       ${routes
                         .map((r) => {
                           const pct = Math.max(4, Math.round((r.hits / maxRouteHits) * 100));
                           const label = ROUTE_LABELS[r.route] || r.route;
                           return `
                             <div class="admin-bar-row">
                               <div class="admin-bar-row__top">
                                 <span>${e(label)}</span>
                                 <strong>${r.hits}</strong>
                               </div>
                               <div class="admin-bar-row__track admin-bar-row__track--soft"><span style="width:${pct}%"></span></div>
                             </div>
                           `;
                         })
                         .join('')}
                     </div>`
                  : `<p class="admin-empty">Пока нет данных по разделам</p>`
              }
            </section>

            <section class="admin-section admin-split">
              <div>
                <h3 class="admin-section__title">Устройства</h3>
                <div class="admin-mini-stat">
                  <span>Телефон</span>
                  <strong>${mobileCount} (${Math.round((mobileCount / deviceTotal) * 100)}%)</strong>
                </div>
                <div class="admin-mini-stat">
                  <span>Компьютер</span>
                  <strong>${desktopCount} (${Math.round((desktopCount / deviceTotal) * 100)}%)</strong>
                </div>
              </div>
              <div>
                <h3 class="admin-section__title">Темы</h3>
                <div class="admin-mini-stat">
                  <span>Тёмная</span>
                  <strong>${darkCount} (${Math.round((darkCount / themeTotal) * 100)}%)</strong>
                </div>
                <div class="admin-mini-stat">
                  <span>Светлая</span>
                  <strong>${lightCount} (${Math.round((lightCount / themeTotal) * 100)}%)</strong>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Футер                                                               */
/* ------------------------------------------------------------------ */

export function footerHTML(state) {
  const mapDate = state.map?.date || collegeNow().date;
  const mapData = state.map ? state.map.data[`${state.map.floor}:${mapDate}`] : null;
  const stamp =
    state.route.name === 'schedule' && state.schedule?.fetchedAt
      ? state.schedule.fetchedAt
      : state.route.name === 'teacher' && state.teacherSchedule?.fetchedAt
        ? state.teacherSchedule.fetchedAt
        : state.route.name === 'map' && mapData?.updatedAt
          ? mapData.updatedAt
          : state.meta?.updatedAt;
  const updated = formatUpdated(stamp);
  const label =
    state.route.name === 'map'
      ? 'Карта обновлена'
      : state.route.name === 'buildings'
        ? 'Карта кабинетов'
        : state.route.name === 'schedule' || state.route.name === 'teacher'
          ? 'Расписание обновлено'
          : 'Справочник обновлён';
  return `
    <footer class="footer">
      <div class="footer__left">
        <span class="footer__brand">КПК · Расписание</span>
        <span class="sync">
          <span class="sync__dot ${state.syncing ? 'is-loading' : state.stale ? 'is-stale' : ''}"></span>
          ${state.syncing ? 'Обновляем…' : `${label} ${updated}`}
        </span>
      </div>
      <div class="footer__links">
        <a
          class="btn btn--soft btn--sm footer__feedback"
          href="https://t.me/schedulekpk_bot"
          target="_blank"
          rel="noopener noreferrer"
          title="Написать в Telegram: ошибка или идея"
          aria-label="Сообщить об ошибке или предложить идею в Telegram"
        >${icon('send', 'icon--sm')} Ошибка или идея</a>
        <a href="${e(state.meta.publicationUrl)}" target="_blank" rel="noopener noreferrer">Источник расписания ${icon('external', 'icon--sm')}</a>
        <a href="${e(state.meta.sourceUrl)}" target="_blank" rel="noopener noreferrer">Сайт колледжа ${icon('external', 'icon--sm')}</a>
        <button class="btn btn--ghost btn--sm" type="button" data-refresh ${state.syncing ? 'disabled' : ''}>${icon('refresh', 'icon--sm')} Обновить</button>
      </div>
    </footer>
  `;
}

export { courseLabel, groupMeta, scrollToTopIfNeeded };
