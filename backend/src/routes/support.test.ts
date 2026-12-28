import { parseTelegram, parseWhatsapp, supportLinks } from '../services/support';

jest.mock('../services/platformSettings', () => ({}));

describe('support accounts', () => {
  it('accepts the usual ways of writing a WhatsApp number', () => {
    for (const input of ['+963 944 000 000', '00963944000000', 'https://wa.me/963944000000']) {
      expect(parseWhatsapp(input)).toBe('963944000000');
    }
    expect(parseWhatsapp('0944000000')).toBeNull();
    expect(parseWhatsapp('https://evil.example/963944000000')).toBeNull();
    expect(parseWhatsapp('')).toBe('');
  });

  it('accepts a Telegram username, link or number and nothing else', () => {
    expect(parseTelegram('@priva_support')).toBe('priva_support');
    expect(parseTelegram('https://t.me/priva_support/')).toBe('priva_support');
    expect(parseTelegram('+963 944 000 000')).toBe('+963944000000');
    expect(parseTelegram('https://evil.example/x')).toBeNull();
    expect(parseTelegram('ab')).toBeNull();
  });

  it('only builds WhatsApp and Telegram links', () => {
    expect(supportLinks({ whatsapp: '963944000000', telegram: '' })).toEqual({ whatsapp: 'https://wa.me/963944000000', telegram: null });
  });
});
