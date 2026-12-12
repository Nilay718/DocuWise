const ONBOARDING_STORAGE_PREFIX = 'docuwise:onboarding_completed:';
const completedUsersMemory = new Set();

export const getOnboardingUserKey = (user) => {
  if (!user || typeof user !== 'object') return null;
  const rawId = user._id ?? user.id;
  if (rawId !== undefined && rawId !== null) {
    const normalizedId = String(rawId).trim();
    if (normalizedId) return normalizedId;
  }
  if (typeof user.email === 'string' && user.email.trim()) {
    return user.email.trim().toLowerCase();
  }
  return null;
};

export const hasCompletedOnboarding = (user) => {
  const userKey = getOnboardingUserKey(user);
  if (!userKey) return false;
  if (completedUsersMemory.has(userKey)) return true;

  if (typeof window === 'undefined') return false;
  try {
    const stored = window.localStorage.getItem(`${ONBOARDING_STORAGE_PREFIX}${userKey}`);
    if (stored === 'true') {
      completedUsersMemory.add(userKey);
      return true;
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return false;
};

export const markOnboardingCompleted = (user) => {
  const userKey = getOnboardingUserKey(user);
  if (!userKey) return false;

  completedUsersMemory.add(userKey);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(`${ONBOARDING_STORAGE_PREFIX}${userKey}`, 'true');
    } catch {
      // Fallback to in-memory set if localStorage is unavailable
    }
  }
  return true;
};

export const needsOnboarding = (user) => {
  if (!user || user.role === 'admin') return false;
  const userKey = getOnboardingUserKey(user);
  if (!userKey) return false;
  return !hasCompletedOnboarding(user);
};

export const getPostAuthRoute = (user) => {
  if (user?.role === 'admin') return '/admin';
  if (needsOnboarding(user)) return '/welcome';
  return '/';
};
