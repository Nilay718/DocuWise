export const escapeHtml = (unsafe = '') => (
  String(unsafe || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
);

const wrapHtmlEmail = ({ preheader, title, greetingName, introParagraphs, ctaLabel, ctaUrl, fallbackUrl, footerNote }) => {
  const safeTitle = escapeHtml(title);
  const safePreheader = escapeHtml(preheader);
  const safeGreeting = greetingName ? `Hello ${escapeHtml(greetingName)},` : 'Hello,';
  const safeFooter = escapeHtml(footerNote || 'DocuWise Account Security');

  const bodyBlocks = (introParagraphs || [])
    .map(
      (line) =>
        `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#3D352B;">${escapeHtml(line)}</p>`
    )
    .join('\n');

  const ctaSection = ctaUrl && ctaLabel
    ? `
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;">
        <tr>
          <td align="left" style="border-radius:8px;background-color:#1E40AF;">
            <a href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener noreferrer"
               style="display:inline-block;padding:12px 22px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;color:#FDFBF7;text-decoration:none;border-radius:8px;">
              ${escapeHtml(ctaLabel)}
            </a>
          </td>
        </tr>
      </table>
      ${
        fallbackUrl
          ? `<p style="margin:0 0 16px 0;font-size:12px;line-height:1.5;color:#7B7266;word-break:break-all;">
              If the button does not work, copy and paste this link into your browser:<br />
              <span style="color:#1E40AF;">${escapeHtml(fallbackUrl)}</span>
            </p>`
          : ''
      }`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeTitle}</title>
</head>
<body style="margin:0;padding:0;background-color:#F7F4EE;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${safePreheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F7F4EE;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#FDFBF7;border:1px solid #E5DFD3;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:20px 28px;border-bottom:1px solid #EFE9DF;background-color:#F7F4EE;">
              <span style="font-size:17px;font-weight:700;letter-spacing:-0.01em;color:#1F1B16;">DocuWise</span>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 16px 0;font-size:20px;font-weight:600;color:#1F1B16;line-height:1.3;">${safeTitle}</h1>
              <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#3D352B;">${safeGreeting}</p>
              ${bodyBlocks}
              ${ctaSection}
              <p style="margin:18px 0 0 0;padding-top:16px;border-top:1px solid #EFE9DF;font-size:12px;line-height:1.5;color:#7B7266;">${safeFooter}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

const formatTextEmail = ({ greetingName, paragraphs, actionLabel, actionUrl, footerNote }) => {
  const lines = [
    greetingName ? `Hello ${String(greetingName).trim()},` : 'Hello,',
    '',
    ...(paragraphs || []),
  ];
  if (actionUrl) {
    lines.push('', `${actionLabel || 'Action link'}: ${actionUrl}`);
  }
  lines.push('', '---', footerNote || 'DocuWise Account Security');
  return lines.join('\n');
};

export const renderAuthEmailTemplate = ({
  type,
  name = '',
  actionUrl = '',
  expiryMinutes = 15,
  expiryHours = 24,
  timestamp = new Date(),
}) => {
  const safeDisplayTime = (timestamp instanceof Date ? timestamp : new Date(timestamp)).toUTCString();

  if (type === 'email_verification') {
    const subject = 'Verify your DocuWise email address';
    const ttlNote = `This verification link is valid for ${expiryHours} hour${Number(expiryHours) === 1 ? '' : 's'} and can only be used once.`;
    const paragraphs = [
      'Confirm your email address to activate and secure your DocuWise workspace.',
      ttlNote,
      'If you did not create a DocuWise account, you can safely ignore this message.',
    ];
    return {
      subject,
      html: wrapHtmlEmail({
        preheader: 'Confirm your email address for your DocuWise account.',
        title: 'Verify your email address',
        greetingName: name,
        introParagraphs: paragraphs,
        ctaLabel: 'Verify Email Address',
        ctaUrl: actionUrl,
        fallbackUrl: actionUrl,
        footerNote: 'You received this transactional security email because an account verification was requested for your email address.',
      }),
      text: formatTextEmail({
        greetingName: name,
        paragraphs,
        actionLabel: 'Verify your email',
        actionUrl,
        footerNote: 'If you did not create a DocuWise account, ignore this email.',
      }),
    };
  }

  if (type === 'password_reset') {
    const subject = 'Reset your DocuWise password';
    const ttlNote = `This password reset link expires in ${expiryMinutes} minute${Number(expiryMinutes) === 1 ? '' : 's'} and can only be used once.`;
    const paragraphs = [
      'We received a request to reset the password for your DocuWise account.',
      ttlNote,
      'If you did not request a password reset, you can safely ignore this message and your password will remain unchanged.',
    ];
    return {
      subject,
      html: wrapHtmlEmail({
        preheader: 'Reset your DocuWise account password using this single-use link.',
        title: 'Reset your password',
        greetingName: name,
        introParagraphs: paragraphs,
        ctaLabel: 'Reset Password',
        ctaUrl: actionUrl,
        fallbackUrl: actionUrl,
        footerNote: 'For your security, all active sessions will be signed out once your password is reset.',
      }),
      text: formatTextEmail({
        greetingName: name,
        paragraphs,
        actionLabel: 'Reset your password',
        actionUrl,
        footerNote: 'If you did not request a reset, no action is needed.',
      }),
    };
  }

  if (type === 'password_reset_confirmation') {
    const subject = 'Your DocuWise password was reset';
    const paragraphs = [
      `The password for your DocuWise account was successfully reset on ${safeDisplayTime}.`,
      'All previously active sessions and refresh tokens have been revoked for your protection.',
      'If you did not perform this change, contact your workspace administrator immediately.',
    ];
    return {
      subject,
      html: wrapHtmlEmail({
        preheader: 'Security alert: your DocuWise password has been reset.',
        title: 'Password reset confirmed',
        greetingName: name,
        introParagraphs: paragraphs,
        footerNote: 'Security confirmation notice from DocuWise.',
      }),
      text: formatTextEmail({
        greetingName: name,
        paragraphs,
        footerNote: 'Security confirmation notice from DocuWise.',
      }),
    };
  }

  if (type === 'password_change_confirmation') {
    const subject = 'Your DocuWise password was changed';
    const paragraphs = [
      `The password for your DocuWise account was updated on ${safeDisplayTime}.`,
      'All active sessions were signed out so you can re-authenticate with your updated credentials.',
      'If you did not make this change, use Forgot Password immediately to secure your account.',
    ];
    return {
      subject,
      html: wrapHtmlEmail({
        preheader: 'Security alert: your DocuWise account password was changed.',
        title: 'Password updated',
        greetingName: name,
        introParagraphs: paragraphs,
        footerNote: 'Security confirmation notice from DocuWise.',
      }),
      text: formatTextEmail({
        greetingName: name,
        paragraphs,
        footerNote: 'Security confirmation notice from DocuWise.',
      }),
    };
  }

  throw new Error(`Unsupported auth email template type: "${type}"`);
};
