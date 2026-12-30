export const MIN_PASSWORD_LENGTH = 8;

export const validatePasswordUpdate = ({ newPassword, confirmPassword }) => {
  const pw = typeof newPassword === 'string' ? newPassword : '';
  if (pw.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` };
  }
  if (pw.length > 128) {
    return { valid: false, error: 'Password must be 128 characters or fewer' };
  }
  if (pw !== confirmPassword) {
    return { valid: false, error: 'Passwords do not match' };
  }
  return { valid: true, error: null };
};

export const validateResetPassword = ({ token, newPassword, confirmPassword }) => {
  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!trimmedToken || trimmedToken.length < 16) {
    return { valid: false, error: 'A valid reset token is required' };
  }
  return validatePasswordUpdate({ newPassword, confirmPassword });
};

export const extractTokenParam = (search = '') => {
  try {
    const params = new URLSearchParams(search);
    return (params.get('token') || '').trim();
  } catch {
    return '';
  }
};
