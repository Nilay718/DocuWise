export const formatFileSize = (bytes) => {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

export const parseValidDate = (dateValue) => {
  if (dateValue === null || dateValue === undefined || dateValue === '') return null;
  const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
  return Number.isNaN(date.getTime()) ? null : date;
};

const getLocalDateParts = (dateValue, timeZone) => {
  const date = parseValidDate(dateValue);
  if (!date) return null;
  const baseOpts = { year: 'numeric', month: '2-digit', day: '2-digit' };
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', timeZone ? { ...baseOpts, timeZone } : baseOpts).formatToParts(date);
  } catch {
    parts = new Intl.DateTimeFormat('en-US', baseOpts).formatToParts(date);
  }
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  if (!map.year || !map.month || !map.day) return null;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    key: `${map.year}-${map.month}-${map.day}`,
  };
};

const shiftDateKey = (parts, deltaDays) => {
  const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const formatRelativeDayLabel = (deltaDays, locale) => {
  try {
    const rtf = new Intl.RelativeTimeFormat(locale || undefined, { numeric: 'auto' });
    const raw = rtf.format(deltaDays, 'day');
    return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '';
  } catch {
    return deltaDays === 0 ? 'Today' : deltaDays === -1 ? 'Yesterday' : '';
  }
};

const formatWithTzFallback = (date, options, locale) => {
  try {
    return new Intl.DateTimeFormat(locale || undefined, options).format(date);
  } catch {
    const { timeZone: _ignored, ...safeOpts } = options || {};
    return new Intl.DateTimeFormat(locale || undefined, safeOpts).format(date);
  }
};

export const getLocalDateKey = (dateValue, timeZone) => {
  return getLocalDateParts(dateValue, timeZone)?.key || '';
};

export const formatChatMessageTime = (dateValue, { timeZone, locale } = {}) => {
  const date = parseValidDate(dateValue);
  if (!date) return '';
  return formatWithTzFallback(
    date,
    { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) },
    locale
  );
};

export const formatChatDateSeparator = (dateValue, { now = new Date(), timeZone, locale } = {}) => {
  const date = parseValidDate(dateValue);
  const dateParts = getLocalDateParts(date, timeZone);
  if (!date || !dateParts) return '';

  const todayParts = getLocalDateParts(now, timeZone);
  if (todayParts) {
    if (dateParts.key === todayParts.key) {
      return formatRelativeDayLabel(0, locale);
    }
    if (dateParts.key === shiftDateKey(todayParts, -1)) {
      return formatRelativeDayLabel(-1, locale);
    }
  }

  const sameYear = Boolean(todayParts && dateParts.year === todayParts.year);
  return formatWithTzFallback(
    date,
    {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
      ...(timeZone ? { timeZone } : {}),
    },
    locale
  );
};

export const formatSidebarActivity = (dateValue, { now = new Date(), timeZone, locale } = {}) => {
  const date = parseValidDate(dateValue);
  const dateParts = getLocalDateParts(date, timeZone);
  if (!date || !dateParts) return '';

  const todayParts = getLocalDateParts(now, timeZone);
  if (todayParts) {
    if (dateParts.key === todayParts.key) {
      return formatChatMessageTime(date, { timeZone, locale });
    }
    if (dateParts.key === shiftDateKey(todayParts, -1)) {
      return formatRelativeDayLabel(-1, locale);
    }
  }

  const sameYear = Boolean(todayParts && dateParts.year === todayParts.year);
  return formatWithTzFallback(
    date,
    {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
      ...(timeZone ? { timeZone } : {}),
    },
    locale
  );
};

export const formatDate = (dateString) => {
  const date = parseValidDate(dateString);
  if (!date) return '';
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date);
};

export const truncateText = (text, maxLength = 50) => {
  if (!text) return '';
  if (text.length <= maxLength) return text;
  return text.substring(0, maxLength) + '...';
};
