const nodemailer = require('nodemailer');

/** Sends transactional email over SMTP. Stays switched off until SMTP_* is set in .env. */
class MailService {
  constructor() {
    const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS } = process.env;
    this.isReady = Boolean(SMTP_HOST && SMTP_USER && SMTP_PASS);
    if (!this.isReady) {
      console.warn('[Mail Service] SMTP_HOST/SMTP_USER/SMTP_PASS missing. Email codes are disabled.');
      return;
    }
    const port = Number(SMTP_PORT) || 587;
    this.transport = nodemailer.createTransport({
      host: SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS }
    });
  }

  /** Returns true only when the mail server accepted the message. */
  async sendResetCode(to, code) {
    if (!this.isReady) return false;
    try {
      await this.transport.sendMail({
        from: process.env.MAIL_FROM || process.env.SMTP_USER,
        to,
        subject: `${code} is your Perfect Bandhan password code`,
        text: `Your Perfect Bandhan password reset code is ${code}. It works for 10 minutes.\n\nIf you did not ask for this, ignore this email. Your password has not changed.`
      });
      return true;
    } catch (err) {
      console.error('[Mail Service] Sending failed:', err.message);
      return false;
    }
  }
}

module.exports = new MailService();
