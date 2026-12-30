class WhatsAppService {
  constructor() {
    this.isReady = false;
  }

  initialize() {
    console.log('[WhatsApp Service] ⚠️  WhatsApp disabled — running in LOG-ONLY mode.');
  }

  async sendOtp(phone, _otp) {
    // WhatsApp disabled — never print plaintext OTPs to logs
    const maskedPhone = String(phone).slice(-4).padStart(String(phone).length, '*');
    console.log(`[OTP LOG] WhatsApp disabled; OTP request skipped for ${maskedPhone}`);
    return false;
  }

  async sendCustomMessage(phone, message) {
    console.log(`[MSG LOG] +91 ${phone}: "${message}"`);
    return true;
  }

  get status() {
    return 'log-only';
  }
}

module.exports = new WhatsAppService();
