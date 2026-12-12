export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';
export const DEFAULT_LOCALE = 'en-US';

const TIMEZONE_FORMAT_RE = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/;
const LOCALE_FORMAT_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export const isValidTimeZone = (value) => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 100 || !TIMEZONE_FORMAT_RE.test(trimmed)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
};

export const isValidLocale = (value) => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 35 || !LOCALE_FORMAT_RE.test(trimmed)) {
    return false;
  }
  try {
    return Intl.getCanonicalLocales(trimmed).length > 0;
  } catch {
    return false;
  }
};

export const resolveSafeTimeZone = (rawTimeZone) => {
  if (typeof rawTimeZone === 'string') {
    const trimmed = rawTimeZone.trim();
    if (isValidTimeZone(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_TIME_ZONE;
};

export const resolveSafeLocale = (rawLocale) => {
  if (typeof rawLocale === 'string') {
    const trimmed = rawLocale.trim();
    if (isValidLocale(trimmed)) {
      try {
        return Intl.getCanonicalLocales(trimmed)[0] || DEFAULT_LOCALE;
      } catch {
        return DEFAULT_LOCALE;
      }
    }
  }
  return DEFAULT_LOCALE;
};

export const formatLocalDateKey = (dateValue, timeZone = DEFAULT_TIME_ZONE) => {
  const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(date.getTime())) return '';
  const safeZone = resolveSafeTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  if (!map.year || !map.month || !map.day) return '';
  return `${map.year}-${map.month}-${map.day}`;
};

/**
 * Resolve current server clock into validated user timezone/locale via Node.js Intl.
 * Never trusts client-supplied current date or time values.
 */
export const resolveServerTimeContext = (clientTimeContext = null, serverNow = new Date()) => {
  const now = serverNow instanceof Date && !Number.isNaN(serverNow.getTime()) ? serverNow : new Date();
  const timeZone = resolveSafeTimeZone(clientTimeContext?.timeZone);
  const locale = resolveSafeLocale(clientTimeContext?.locale);

  const localDate = formatLocalDateKey(now, timeZone);
  const weekday = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: 'long',
  }).format(now);
  const localTime = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(now);

  return {
    utc_timestamp: now.toISOString(),
    local_date: localDate,
    weekday,
    local_time: localTime,
    time_zone: timeZone,
    locale,
  };
};
