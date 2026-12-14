import nodemailer from 'nodemailer';
import type { EmailOutboxEntry, ReservationInquiry } from '../src/types';
import { getAdminNotifyEmail as getConfiguredNotifyEmail, getAppName } from './config';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getAdminNotifyEmail(): string {
  return getConfiguredNotifyEmail();
}

export function isSmtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

export async function dispatchInquiryEmail(
  inquiry: ReservationInquiry,
  roomLabel?: string | null,
  businessName = getAppName()
): Promise<{ emailStatus: 'sent_smtp' | 'logged_preview' | 'failed'; outboxEntry: Omit<EmailOutboxEntry, 'id' | 'createdAt'> }> {
  const recipient = getAdminNotifyEmail();
  const typeLabel =
    inquiry.inquiryType === 'appointment'
      ? 'Viewing Appointment'
      : inquiry.inquiryType === 'reservation'
      ? 'Unit Reservation Request'
      : 'Service Inquiry';

  const subject = `[${businessName}] New ${typeLabel} (${inquiry.referenceCode}) from ${inquiry.fullName}`;

  const scheduleLine =
    inquiry.preferredDate || inquiry.preferredTime
      ? `Preferred Schedule: ${inquiry.preferredDate || 'Flexible'} ${inquiry.preferredTime || ''}`.trim()
      : 'Preferred Schedule: Not specified';

  const bodyText = [
    `Reference: ${inquiry.referenceCode}`,
    `Type: ${typeLabel}`,
    roomLabel ? `Unit / Listing: ${roomLabel}` : 'Unit / Listing: General Residence Inquiry',
    inquiry.serviceTopic ? `Service Topic: ${inquiry.serviceTopic}` : null,
    scheduleLine,
    '',
    `From: ${inquiry.fullName}`,
    `Email: ${inquiry.email}`,
    `Phone: ${inquiry.phone}`,
    '',
    'Message:',
    inquiry.message,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  const html = `
    <div style="font-family: 'DM Sans', Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #3B2A22; border: 1px solid #EBE1D4; border-radius: 16px; overflow: hidden; background: #FFFFFF;">
      <div style="background: #3B2A22; color: #FFFFFF; padding: 20px 24px;">
        <div style="font-size: 12px; letter-spacing: 0.08em; color: #D49A5A; text-transform: uppercase; font-weight: 600;">${escapeHtml(businessName)} Notification</div>
        <h2 style="font-family: 'Lora', Georgia, serif; margin: 6px 0 0; font-size: 20px;">${escapeHtml(typeLabel)} · ${escapeHtml(inquiry.referenceCode)}</h2>
      </div>
      <div style="padding: 24px; background: #FFFFFF;">
        <p style="margin: 0 0 12px;"><strong>Sender:</strong> ${escapeHtml(inquiry.fullName)} (${escapeHtml(inquiry.email)} · ${escapeHtml(inquiry.phone)})</p>
        ${roomLabel ? `<p style="margin: 0 0 12px;"><strong>Selected Unit:</strong> ${escapeHtml(roomLabel)}</p>` : ''}
        ${inquiry.serviceTopic ? `<p style="margin: 0 0 12px;"><strong>Service Topic:</strong> ${escapeHtml(inquiry.serviceTopic)}</p>` : ''}
        <p style="margin: 0 0 12px;"><strong>${escapeHtml(scheduleLine)}</strong></p>
        <div style="margin-top: 16px; padding: 14px; background: #FBF8F3; border: 1px solid #EBE1D4; border-radius: 10px;">
          <div style="font-size: 12px; color: #8A6249; margin-bottom: 6px;">Message</div>
          <div style="white-space: pre-wrap; line-height: 1.5; color: #3B2A22;">${escapeHtml(inquiry.message)}</div>
        </div>
      </div>
    </div>
  `;

  if (isSmtpConfigured() && recipient) {
    try {
      const port = Number(process.env.SMTP_PORT || 587);
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: port === 465,
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      });

      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: recipient,
        replyTo: inquiry.email,
        subject,
        text: bodyText,
        html,
      });

      return {
        emailStatus: 'sent_smtp',
        outboxEntry: {
          to: recipient,
          replyTo: inquiry.email,
          subject,
          bodyText,
          deliveryMode: 'smtp',
          status: 'sent',
        },
      };
    } catch (err) {
      console.error('SMTP dispatch failed, falling back to preview outbox log:', err);
      return {
        emailStatus: 'logged_preview',
        outboxEntry: {
          to: recipient,
          replyTo: inquiry.email,
          subject,
          bodyText,
          deliveryMode: 'preview_log',
          status: 'logged',
        },
      };
    }
  }

  return {
    emailStatus: 'logged_preview',
    outboxEntry: {
      to: recipient,
      replyTo: inquiry.email,
      subject,
      bodyText,
      deliveryMode: 'preview_log',
      status: 'logged',
    },
  };
}

export async function sendPasswordResetEmail(
  recipientEmail: string,
  resetUrl: string,
  businessName = getAppName()
): Promise<Omit<EmailOutboxEntry, 'id' | 'createdAt'>> {
  const subject = `[${businessName}] Password reset request`;
  const bodyText = [
    `Hello,`,
    '',
    `We received a request to reset the password for your ${businessName} account.`,
    `Open this one-time link within 30 minutes to set a new password:`,
    resetUrl,
    '',
    `If you did not request this, you can safely ignore this message.`,
  ].join('\n');

  const html = `
    <div style="font-family: 'DM Sans', Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #3B2A22; border: 1px solid #EBE1D4; border-radius: 16px; overflow: hidden; background: #FFFFFF;">
      <div style="background: #3B2A22; color: #FFFFFF; padding: 18px 24px;">
        <h2 style="font-family: 'Lora', Georgia, serif; margin: 0; font-size: 18px;">${escapeHtml(businessName)} — Password Reset</h2>
      </div>
      <div style="padding: 24px; background: #FFFFFF;">
        <p style="margin: 0 0 12px;">We received a request to reset your account password. This one-time link expires in 30 minutes.</p>
        <p style="margin: 16px 0;"><a href="${escapeHtml(resetUrl)}" style="display: inline-block; background: #3B2A22; color: #FFFFFF; padding: 10px 18px; border-radius: 10px; text-decoration: none; font-weight: 600;">Reset password</a></p>
        <p style="margin: 16px 0 0; font-size: 13px; color: #3B2A22;">If you did not request a password reset, you may ignore this email.</p>
      </div>
    </div>
  `;

  if (isSmtpConfigured()) {
    try {
      const port = Number(process.env.SMTP_PORT || 587);
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: port === 465,
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      });
      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: recipientEmail,
        subject,
        text: bodyText,
        html,
      });
      return {
        to: recipientEmail,
        replyTo: null,
        subject,
        bodyText,
        deliveryMode: 'smtp',
        status: 'sent',
      };
    } catch (err) {
      console.error('Password reset SMTP failed, falling back to preview log:', err);
    }
  }

  return {
    to: recipientEmail,
    replyTo: null,
    subject,
    bodyText,
    deliveryMode: 'preview_log',
    status: 'logged',
  };
}

export async function sendVerificationCodeEmail(
  recipientEmail: string,
  code: string,
  purpose: 'register' | 'google',
  businessName = getAppName()
): Promise<Omit<EmailOutboxEntry, 'id' | 'createdAt'>> {
  const actionLabel = purpose === 'google' ? 'Google sign-in verification' : 'Email account verification';
  const subject = `[${businessName}] Your verification code: ${code}`;
  const bodyText = [
    `Hello,`,
    '',
    `Use this 6-digit verification code to complete your ${actionLabel} for ${businessName}:`,
    '',
    `    ${code}`,
    '',
    `This code expires in 10 minutes. Never share this code with anyone.`,
    `If you did not request this, you can safely ignore this message.`,
  ].join('\n');

  const html = `
    <div style="font-family: 'DM Sans', Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #3B2A22; border: 1px solid #EBE1D4; border-radius: 16px; overflow: hidden; background: #FFFFFF;">
      <div style="background: #3B2A22; color: #FFFFFF; padding: 18px 24px;">
        <div style="font-size: 11px; letter-spacing: 0.08em; color: #D49A5A; text-transform: uppercase; font-weight: 600;">${escapeHtml(actionLabel)}</div>
        <h2 style="font-family: 'Lora', Georgia, serif; margin: 6px 0 0; font-size: 20px;">${escapeHtml(businessName)}</h2>
      </div>
      <div style="padding: 24px; background: #FFFFFF;">
        <p style="margin: 0 0 14px; font-size: 15px; line-height: 1.5;">Enter this 6-digit verification code to verify your email address and continue:</p>
        <div style="margin: 16px 0; padding: 16px 20px; background: #F3EADF; border: 1px solid #EBE1D4; border-radius: 10px; text-align: center;">
          <span style="font-family: 'DM Mono', monospace; font-size: 28px; font-weight: 700; letter-spacing: 0.25em; color: #3B2A22;">${escapeHtml(code)}</span>
        </div>
        <p style="margin: 14px 0 0; font-size: 13px; color: #3B2A22;">This code expires in 10 minutes. If you did not request this verification, you may safely ignore this message.</p>
      </div>
    </div>
  `;

  if (isSmtpConfigured()) {
    try {
      const port = Number(process.env.SMTP_PORT || 587);
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: port === 465,
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      });
      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: recipientEmail,
        subject,
        text: bodyText,
        html,
      });
      return {
        to: recipientEmail,
        replyTo: null,
        subject,
        bodyText,
        deliveryMode: 'smtp',
        status: 'sent',
      };
    } catch (err) {
      console.error('Verification code SMTP failed, falling back to preview log:', err);
    }
  }

  return {
    to: recipientEmail,
    replyTo: null,
    subject,
    bodyText,
    deliveryMode: 'preview_log',
    status: 'logged',
  };
}
