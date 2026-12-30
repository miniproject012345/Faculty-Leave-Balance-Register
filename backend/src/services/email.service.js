const nodemailer = require('nodemailer');

const DEFAULT_SENDER_NAME = 'Faculty Leave Register';
const HTTP_TIMEOUT_MS = 15000;

/**
 * Determines which email transport provider is currently configured.
 * Priority: Brevo HTTPS API (port 443) -> Resend HTTPS API (port 443) -> Gmail SMTP (port 587).
 * Render Free Web Services block outbound SMTP ports 25/465/587, so HTTPS APIs are preferred.
 * @returns {'brevo' | 'resend' | 'smtp' | 'none'}
 */
const getEmailProvider = () => {
  if ((process.env.BREVO_API_KEY || '').trim()) return 'brevo';
  if ((process.env.RESEND_API_KEY || '').trim()) return 'resend';
  const user = (process.env.EMAIL_USER || '').trim();
  const pass = (process.env.EMAIL_PASS || '').trim();
  if (user && pass) return 'smtp';
  return 'none';
};

/**
 * Validates whether any email delivery provider is configured
 */
const isEmailConfigured = () => getEmailProvider() !== 'none';

/**
 * Resolves the sender email address (EMAIL_FROM preferred, falling back to EMAIL_USER)
 */
const getSenderAddress = () => {
  const from = (process.env.EMAIL_FROM || '').trim();
  if (from) return from;
  return (process.env.EMAIL_USER || '').trim();
};

/**
 * Parses a sender string like "Name <email@example.com>" or "email@example.com"
 */
const parseSender = (rawSender, fallbackName = DEFAULT_SENDER_NAME) => {
  const match = rawSender.match(/^"?([^"<]+?)"?\s*<([^>]+)>$/);
  if (match) {
    return { name: match[1].trim() || fallbackName, email: match[2].trim() };
  }
  return { name: fallbackName, email: rawSender.trim() };
};

/**
 * Sends an email via Brevo Transactional HTTPS API (port 443 - works on Render free tier).
 * Supports any recipient using a single verified sender address (including Gmail).
 */
const sendViaBrevo = async ({ toEmail, subject, text, html, replyTo, label }) => {
  const apiKey = (process.env.BREVO_API_KEY || '').trim();
  const rawSender = getSenderAddress();
  if (!rawSender) {
    console.error(`❌ [Brevo Config Error] Missing EMAIL_FROM (or EMAIL_USER) for ${label}`);
    return {
      success: false,
      provider: 'brevo',
      error: 'EMAIL_SENDER_MISSING',
      message: 'Sender email address is not configured. Set EMAIL_FROM in Render environment variables.',
    };
  }

  const sender = parseSender(rawSender);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);

  try {
    const payload = {
      sender,
      to: [{ email: toEmail }],
      subject,
      textContent: text,
      htmlContent: html,
      ...(replyTo ? { replyTo: parseSender(replyTo) } : {}),
    };

    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const bodyText = await res.text();
    let data = {};
    try {
      data = bodyText ? JSON.parse(bodyText) : {};
    } catch {
      data = {};
    }

    if (!res.ok) {
      const apiMsg = data?.message || data?.code || `HTTP ${res.status}`;
      console.error(`❌ [Brevo Delivery Error] status=${res.status} recipient=${toEmail} label=${label} msg=${apiMsg}`);
      return {
        success: false,
        provider: 'brevo',
        error: res.status === 401 ? 'EMAIL_AUTH_FAILED' : 'BREVO_DELIVERY_FAILED',
        message: `Failed to deliver email via Brevo API (${res.status}): ${apiMsg}`,
      };
    }

    const messageId = data?.messageId || null;
    console.log(`📧 [Email Sent via Brevo HTTPS] label=${label} to=${toEmail} messageId=${messageId || 'n/a'}`);
    return {
      success: true,
      provider: 'brevo',
      messageId,
      accepted: [toEmail],
      rejected: [],
      response: `Brevo HTTPS ${res.status}`,
    };
  } catch (error) {
    const isTimeout = error?.name === 'AbortError';
    console.error(`❌ [Brevo Delivery Error] code=${isTimeout ? 'TIMEOUT' : error?.code || 'FETCH_ERROR'} recipient=${toEmail} label=${label} msg=${error?.message}`);
    return {
      success: false,
      provider: 'brevo',
      error: isTimeout ? 'EMAIL_TIMEOUT' : 'BREVO_DELIVERY_FAILED',
      message: isTimeout
        ? 'Brevo email API request timed out.'
        : `Failed to deliver email via Brevo API: ${error.message}`,
    };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Sends an email via Resend HTTPS API (port 443 - works on Render free tier).
 */
const sendViaResend = async ({ toEmail, subject, text, html, replyTo, label }) => {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const rawSender = getSenderAddress() || `${DEFAULT_SENDER_NAME} <onboarding@resend.dev>`;
  const sender = parseSender(rawSender);
  const formattedFrom = `${sender.name} <${sender.email}>`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);

  try {
    const payload = {
      from: formattedFrom,
      to: [toEmail],
      subject,
      text,
      html,
      ...(replyTo ? { reply_to: parseSender(replyTo).email } : {}),
    };

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const bodyText = await res.text();
    let data = {};
    try {
      data = bodyText ? JSON.parse(bodyText) : {};
    } catch {
      data = {};
    }

    if (!res.ok) {
      const apiMsg = data?.message || data?.name || `HTTP ${res.status}`;
      console.error(`❌ [Resend Delivery Error] status=${res.status} recipient=${toEmail} label=${label} msg=${apiMsg}`);
      return {
        success: false,
        provider: 'resend',
        error: res.status === 401 || res.status === 403 ? 'EMAIL_AUTH_FAILED' : 'RESEND_DELIVERY_FAILED',
        message: `Failed to deliver email via Resend API (${res.status}): ${apiMsg}`,
      };
    }

    const messageId = data?.id || null;
    console.log(`📧 [Email Sent via Resend HTTPS] label=${label} to=${toEmail} messageId=${messageId || 'n/a'}`);
    return {
      success: true,
      provider: 'resend',
      messageId,
      accepted: [toEmail],
      rejected: [],
      response: `Resend HTTPS ${res.status}`,
    };
  } catch (error) {
    const isTimeout = error?.name === 'AbortError';
    console.error(`❌ [Resend Delivery Error] code=${isTimeout ? 'TIMEOUT' : error?.code || 'FETCH_ERROR'} recipient=${toEmail} label=${label} msg=${error?.message}`);
    return {
      success: false,
      provider: 'resend',
      error: isTimeout ? 'EMAIL_TIMEOUT' : 'RESEND_DELIVERY_FAILED',
      message: isTimeout
        ? 'Resend email API request timed out.'
        : `Failed to deliver email via Resend API: ${error.message}`,
    };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Creates Nodemailer transporter for Gmail SMTP (local development / paid Render fallback)
 */
const createTransporter = () => {
  const user = (process.env.EMAIL_USER || '').trim();
  const pass = (process.env.EMAIL_PASS || '').replace(/\s+/g, '');
  if (!user || !pass) {
    return null;
  }

  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false, // Upgraded via STARTTLS with strict TLS certificate verification
    auth: {
      user,
      pass,
    },
    tls: {
      rejectUnauthorized: true, // Strict TLS verification enforced
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
};

/**
 * Unified email dispatcher: routes to Brevo HTTPS API -> Resend HTTPS API -> Gmail SMTP fallback.
 */
const deliverEmail = async ({ toEmail, subject, text, html, label = 'email' }) => {
  const provider = getEmailProvider();
  if (provider === 'none') {
    console.warn('⚠️ [Email Service Warning] No email provider configured (set BREVO_API_KEY, RESEND_API_KEY, or EMAIL_USER/EMAIL_PASS).');
    return {
      success: false,
      provider: 'none',
      error: 'EMAIL_CONFIG_MISSING',
      message: 'Email delivery is not configured on this server. Set BREVO_API_KEY (recommended for Render) and EMAIL_FROM.',
    };
  }

  const replyTo = getSenderAddress() || undefined;

  if (provider === 'brevo') {
    return sendViaBrevo({ toEmail, subject, text, html, replyTo, label });
  }

  if (provider === 'resend') {
    return sendViaResend({ toEmail, subject, text, html, replyTo, label });
  }

  // Fallback: Gmail SMTP (port 587)
  const transporter = createTransporter();
  const senderEmail = (process.env.EMAIL_USER || '').trim();
  const mailOptions = {
    from: `"${DEFAULT_SENDER_NAME}" <${senderEmail}>`,
    to: toEmail,
    replyTo: senderEmail,
    subject,
    priority: 'high',
    headers: {
      'X-Priority': '1',
      'X-MSMail-Priority': 'High',
      Importance: 'high',
      'X-Mailer': 'Faculty Leave Management System',
    },
    text,
    html,
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    const wasAccepted = Array.isArray(info.accepted) && info.accepted.some(
      (addr) => addr.toLowerCase() === toEmail.toLowerCase()
    );

    if (!wasAccepted) {
      console.error(`\n❌ [SMTP Recipient Rejected] label=${label} to=${toEmail} rejected:`, info.rejected);
      return {
        success: false,
        provider: 'smtp',
        error: 'RECIPIENT_NOT_ACCEPTED',
        message: `SMTP server did not accept recipient address: ${toEmail}`,
        accepted: info.accepted,
        rejected: info.rejected,
        response: info.response,
      };
    }

    console.log(`\n📧 [Email Sent via SMTP] label=${label} to=${toEmail} messageId=${info.messageId}`);
    return {
      success: true,
      provider: 'smtp',
      messageId: info.messageId,
      accepted: info.accepted,
      rejected: info.rejected,
      response: info.response,
    };
  } catch (error) {
    const safeCode = error?.code || 'SMTP_ERROR';
    console.error(`\n❌ [SMTP Delivery Error] code=${safeCode} label=${label} recipient=${toEmail} msg=${error?.message || 'Unknown error'}`);
    return {
      success: false,
      provider: 'smtp',
      error: safeCode === 'EAUTH' ? 'SMTP_AUTH_FAILED' : safeCode === 'ETIMEDOUT' ? 'SMTP_TIMEOUT' : 'SMTP_DELIVERY_FAILED',
      message: `Failed to deliver ${label} (${safeCode}): ${error.message}`,
    };
  }
};

/**
 * Dispatches a password reset OTP email using real Gmail SMTP
 * @param {string} toEmail - Recipient email address
 * @param {string} otp - 6-digit plain text OTP
 * @returns {Promise<{ success: boolean, messageId?: string, accepted?: string[], rejected?: string[], response?: string, error?: string, message?: string }>}
 */
const sendPasswordResetOtp = async (toEmail, otp) => {
  return deliverEmail({
    toEmail,
    subject: 'Faculty Leave Register - Password Reset OTP',
    text: `Hello,

You have requested to reset your password for the Faculty Leave Balance Register portal.

Your 6-digit verification code is: ${otp}

This code will expire in 5 minutes.

SECURITY NOTICE:
- Do not share this OTP with anyone under any circumstances.
- College administrators will never ask for your verification code.
- If you did not request this password reset, please ignore this email; your account remains secure.

Sincerely,
Faculty Leave Balance Register Administration`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
        <div style="background-color: #142B4A; padding: 24px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 700;">Faculty Leave Balance Register</h1>
          <p style="color: #94a3b8; margin: 4px 0 0 0; font-size: 13px;">Academic Administration Portal</p>
        </div>
        <div style="padding: 32px 28px; color: #1e293b; line-height: 1.6;">
          <p style="margin-top: 0; font-size: 15px;">Hello,</p>
          <p style="font-size: 14px; color: #475569;">
            We received a request to reset the password for your institutional account associated with this email address.
          </p>
          <div style="background-color: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 20px; text-align: center; margin: 24px 0;">
            <span style="font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 1px; color: #64748b; display: block; margin-bottom: 8px;">Your Verification Code (OTP)</span>
            <span style="font-size: 32px; font-weight: 800; font-family: monospace; letter-spacing: 6px; color: #142B4A; display: inline-block;">${otp}</span>
            <p style="font-size: 12px; color: #e11d48; margin: 10px 0 0 0; font-weight: 600;">⏱️ Valid for 5 minutes only</p>
          </div>
          <div style="background-color: #fff1f2; border-left: 4px solid #f43f5e; padding: 12px 16px; border-radius: 4px; margin: 20px 0; font-size: 13px; color: #9f1239;">
            <strong>Security Notice:</strong> Never share this code with anyone. College staff will never request your verification code.
          </div>
          <p style="font-size: 13px; color: #64748b; margin-bottom: 0;">
            If you did not request a password reset, you can safely ignore this email. Your password will not change until you verify this code.
          </p>
        </div>
        <div style="background-color: #f1f5f9; padding: 16px; text-align: center; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0;">
          © ${new Date().getFullYear()} College Administration & Faculty Affairs. All rights reserved.
        </div>
      </div>
    `,
    label: 'password reset OTP',
  });
};

/**
 * Dispatches an automated unapplied absence reminder email using real Gmail SMTP
 * @param {Object} options
 * @param {string} options.toEmail - Recipient faculty email address
 * @param {string} options.facultyName - Name of the faculty member
 * @param {string} options.absenceDateFormatted - Formatted date string (e.g. 15 Jan 2026)
 * @param {number} options.reminderNumber - Sequential reminder number (1, 2, 3...)
 * @param {number} options.attemptNumber - Delivery attempt number for this reminder (1, 2, 3)
 * @returns {Promise<{ success: boolean, messageId?: string, accepted?: string[], rejected?: string[], response?: string, error?: string }>}
 */
const sendAbsenceReminderEmail = async ({
  toEmail,
  facultyName,
  absenceDateFormatted,
  reminderNumber,
  attemptNumber,
}) => {
  const portalBaseUrl = (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/+$/, '');

  return deliverEmail({
    toEmail,
    subject: `Reminder #${reminderNumber}: Action Required - Unapplied Absence on ${absenceDateFormatted}`,
    text: `Dear ${facultyName},

This is an automated notification (Reminder #${reminderNumber}) regarding your recorded absence on ${absenceDateFormatted}.

Our records indicate that no formal leave application has been submitted for this date.

Please log in to the Faculty Leave Balance Register portal as soon as possible and submit a regular leave application:
Portal: ${portalBaseUrl}/leave/apply

If you have already submitted an application, this reminder cadence will automatically resolve.

Sincerely,
Office of the Principal & Academic Administration
Faculty Leave Balance Register`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
        <div style="background-color: #142B4A; padding: 24px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 700;">Faculty Leave Balance Register</h1>
          <p style="color: #94a3b8; margin: 4px 0 0 0; font-size: 13px;">Academic Administration Portal</p>
        </div>
        <div style="padding: 32px 28px; color: #1e293b; line-height: 1.6;">
          <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 12px 16px; border-radius: 4px; margin-bottom: 20px; font-size: 14px; color: #92400e;">
            <strong>Reminder #${reminderNumber}:</strong> Action required for unapplied absence.
          </div>
          <p style="margin-top: 0; font-size: 15px;">Dear <strong>${facultyName}</strong>,</p>
          <p style="font-size: 14px; color: #475569;">
            Institutional attendance records indicate an unapplied absence recorded for your profile on <strong>${absenceDateFormatted}</strong>.
          </p>
          <div style="background-color: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px 20px; margin: 20px 0;">
            <p style="margin: 0; font-size: 13px; color: #64748b;">Recorded Absence Date</p>
            <p style="margin: 4px 0 0 0; font-size: 18px; font-weight: 700; color: #142B4A;">${absenceDateFormatted}</p>
          </div>
          <p style="font-size: 14px; color: #475569;">
            Please log in to submit your formal leave application to regularize this absence:
          </p>
          <div style="text-align: center; margin: 24px 0;">
            <a href="${portalBaseUrl}/leave/apply" style="background-color: #142B4A; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; font-size: 14px; display: inline-block;">Submit Leave Application</a>
          </div>
          <p style="font-size: 12px; color: #64748b; margin-bottom: 0;">
            Note: Once your application is submitted, reminder notifications will automatically stop. Reminders repeat every 48 hours until regularized.
          </p>
        </div>
        <div style="background-color: #f8fafc; padding: 16px; text-align: center; border-top: 1px solid #e2e8f0; font-size: 12px; color: #94a3b8;">
          Faculty Leave Balance Register • Academic Administration System
        </div>
      </div>
    `,
    label: 'absence reminder email',
  });
};

/**
 * Dispatches login credentials with a temporary password to a newly registered faculty member
 * @param {Object} options
 * @param {string} options.toEmail - Recipient registered email address
 * @param {string} options.facultyName - Full name of the faculty member
 * @param {string} options.temporaryPassword - Generated plain text temporary password (NEVER logged)
 * @returns {Promise<{ success: boolean, messageId?: string, accepted?: string[], rejected?: string[], response?: string, error?: string, message?: string }>}
 */
const sendFacultyCredentialsEmail = async ({
  toEmail,
  facultyName,
  temporaryPassword,
}) => {
  return deliverEmail({
    toEmail,
    subject: 'Faculty Account Created – Login Credentials',
    text: `Dear ${facultyName},

Your account on the Faculty Leave Balance Register portal has been created by the Principal.

Here are your login credentials:
- Registered Email: ${toEmail}
- Temporary Password: ${temporaryPassword}

IMPORTANT:
- Please log in and change your temporary password as soon as possible.
- You will be required to set a new permanent password during your first login.
- Do not share your login credentials with anyone.

Sincerely,
Office of the Principal & Academic Administration
Faculty Leave Balance Register`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
        <div style="background-color: #142B4A; padding: 24px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 700;">Faculty Leave Balance Register</h1>
          <p style="color: #94a3b8; margin: 4px 0 0 0; font-size: 13px;">Academic Administration Portal</p>
        </div>
        <div style="padding: 32px 28px; color: #1e293b; line-height: 1.6;">
          <p style="margin-top: 0; font-size: 15px;">Dear <strong>${facultyName}</strong>,</p>
          <p style="font-size: 14px; color: #475569;">
            Your institutional account on the <strong>Faculty Leave Balance Register</strong> portal has been created by the Principal. You can sign in using the credentials below:
          </p>
          <div style="background-color: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 18px 20px; margin: 24px 0;">
            <p style="margin: 0 0 10px 0; font-size: 13px; color: #475569;">
              <strong style="color: #142B4A;">Registered Email:</strong> ${toEmail}
            </p>
            <p style="margin: 0; font-size: 13px; color: #475569;">
              <strong style="color: #142B4A;">Temporary Password:</strong>
              <span style="font-family: monospace; font-size: 15px; font-weight: 700; color: #142B4A; background-color: #e2e8f0; padding: 2px 8px; border-radius: 4px;">${temporaryPassword}</span>
            </p>
          </div>
          <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 12px 16px; border-radius: 4px; margin: 20px 0; font-size: 13px; color: #92400e;">
            <strong>Action Required:</strong> Please log in and change your temporary password as soon as possible. You will be required to set a new permanent password on your first login.
          </div>
          <p style="font-size: 12px; color: #64748b; margin-bottom: 0;">
            For your security, do not share your login credentials with anyone.
          </p>
        </div>
        <div style="background-color: #f1f5f9; padding: 16px; text-align: center; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0;">
          © ${new Date().getFullYear()} College Administration & Faculty Affairs. All rights reserved.
        </div>
      </div>
    `,
    label: 'credentials email',
  });
};

/**
 * Dispatches a work adjustment notification email to the assigned faculty/HOD substitute
 * @param {Object} options
 * @param {string} options.toEmail - Recipient registered email address (Faculty B)
 * @param {string} options.recipientName - Full name of the assigned substitute (Faculty B)
 * @param {string} options.applicantName - Full name of the applicant (Faculty A)
 * @param {string} options.applicantEmployeeId - Employee/Staff ID of the applicant
 * @param {string} options.applicantDepartment - Department of the applicant
 * @param {string} options.applicationId - Leave application ID (e.g. LA-2026-0001)
 * @param {string} options.category - Leave category (e.g. CASUAL)
 * @param {string} options.startDate - Formatted leave start date
 * @param {string} options.endDate - Formatted leave end date
 * @param {Array<{ date: string, classDetails: string }>} options.adjustments - Grouped adjustment entries for this recipient
 * @returns {Promise<{ success: boolean, messageId?: string, accepted?: string[], rejected?: string[], response?: string, error?: string, message?: string }>}
 */
const sendAdjustmentNotificationEmail = async ({
  toEmail,
  recipientName,
  applicantName,
  applicantEmployeeId,
  applicantDepartment,
  applicationId,
  category,
  startDate,
  endDate,
  adjustments = [],
}) => {
  const textLines = adjustments.map(
    (adj, idx) => `  ${idx + 1}. Date: ${adj.date} | Class / Lab Details: ${adj.classDetails}`
  ).join('\n');

  const htmlRows = adjustments.map(
    (adj) => `
      <tr>
        <td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-size: 13px; color: #334155; white-space: nowrap;">${adj.date}</td>
        <td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-size: 13px; color: #1e293b; font-weight: 500;">${adj.classDetails}</td>
      </tr>
    `
  ).join('');

  const dateRangeText = startDate === endDate ? startDate : `${startDate} to ${endDate}`;

  return deliverEmail({
    toEmail,
    subject: 'Work Adjustment Assigned – Faculty Leave Register',
    text: `Dear ${recipientName},

${applicantName} (${applicantEmployeeId}) has assigned work adjustment(s) to you while applying for leave on the Faculty Leave Balance Register portal.

Leave Details:
- Application ID: ${applicationId}
- Applicant: ${applicantName} (${applicantEmployeeId})
- Department: ${applicantDepartment}
- Leave Category: ${category}
- Leave Date(s): ${dateRangeText}

Assigned Class / Lab Adjustment(s):
${textLines}

Please note these details in your schedule. If you have any conflict, please coordinate with ${applicantName} or the Head of Department.

Sincerely,
Faculty Leave Balance Register Administration`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
        <div style="background-color: #142B4A; padding: 24px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 700;">Faculty Leave Balance Register</h1>
          <p style="color: #94a3b8; margin: 4px 0 0 0; font-size: 13px;">Academic Administration Portal</p>
        </div>
        <div style="padding: 32px 28px; color: #1e293b; line-height: 1.6;">
          <p style="margin-top: 0; font-size: 15px;">Dear <strong>${recipientName}</strong>,</p>
          <p style="font-size: 14px; color: #475569;">
            <strong>${applicantName}</strong> (${applicantEmployeeId}) has assigned the following work adjustment(s) to you while applying for leave.
          </p>
          <div style="background-color: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px 20px; margin: 20px 0; font-size: 13px; color: #334155;">
            <p style="margin: 0 0 6px 0;"><strong style="color: #142B4A;">Application ID:</strong> ${applicationId}</p>
            <p style="margin: 0 0 6px 0;"><strong style="color: #142B4A;">Applicant:</strong> ${applicantName} (${applicantEmployeeId})</p>
            <p style="margin: 0 0 6px 0;"><strong style="color: #142B4A;">Department:</strong> ${applicantDepartment}</p>
            <p style="margin: 0 0 6px 0;"><strong style="color: #142B4A;">Leave Category:</strong> ${category}</p>
            <p style="margin: 0;"><strong style="color: #142B4A;">Leave Date(s):</strong> ${dateRangeText}</p>
          </div>
          <h2 style="font-size: 14px; color: #142B4A; margin: 20px 0 8px 0;">Assigned Class / Lab Adjustment(s)</h2>
          <table style="width: 100%; border-collapse: collapse; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
            <thead>
              <tr style="background-color: #f1f5f9;">
                <th style="padding: 8px 12px; text-align: left; font-size: 12px; color: #475569; border-bottom: 1px solid #e2e8f0;">Date</th>
                <th style="padding: 8px 12px; text-align: left; font-size: 12px; color: #475569; border-bottom: 1px solid #e2e8f0;">Class / Lab Details</th>
              </tr>
            </thead>
            <tbody>
              ${htmlRows}
            </tbody>
          </table>
          <p style="font-size: 13px; color: #475569; margin: 20px 0 0 0;">
            Please note these details in your schedule. If you have any conflict, please coordinate with <strong>${applicantName}</strong> or the Head of Department.
          </p>
        </div>
        <div style="background-color: #f1f5f9; padding: 16px; text-align: center; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0;">
          © ${new Date().getFullYear()} College Administration & Faculty Affairs. All rights reserved.
        </div>
      </div>
    `,
    label: 'adjustment notification email',
  });
};

/**
 * Verifies configured email provider status without exposing secrets
 */
const verifyEmailConfig = async () => {
  const provider = getEmailProvider();
  if (provider === 'none') {
    return {
      configured: false,
      ready: false,
      provider: 'none',
      message: 'No email provider configured (set BREVO_API_KEY, RESEND_API_KEY, or EMAIL_USER/EMAIL_PASS)',
    };
  }

  if (provider === 'brevo') {
    const hasSender = Boolean(getSenderAddress());
    return {
      configured: true,
      ready: hasSender,
      provider: 'brevo',
      message: hasSender
        ? 'Brevo HTTPS API is configured (port 443, Render-compatible)'
        : 'BREVO_API_KEY is set, but EMAIL_FROM (or EMAIL_USER) is missing',
    };
  }

  if (provider === 'resend') {
    return {
      configured: true,
      ready: true,
      provider: 'resend',
      message: 'Resend HTTPS API is configured (port 443, Render-compatible)',
    };
  }

  try {
    const transporter = createTransporter();
    await transporter.verify();
    return {
      configured: true,
      ready: true,
      provider: 'smtp',
      message: 'Gmail SMTP server is ready to deliver messages',
    };
  } catch (error) {
    return {
      configured: true,
      ready: false,
      provider: 'smtp',
      message: error.message,
    };
  }
};

module.exports = {
  getEmailProvider,
  isEmailConfigured,
  verifyEmailConfig,
  sendPasswordResetOtp,
  sendAbsenceReminderEmail,
  sendFacultyCredentialsEmail,
  sendAdjustmentNotificationEmail,
};
