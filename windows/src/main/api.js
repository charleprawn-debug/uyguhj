'use strict';
const { isObject, str } = require('./util');
const pkg = require('../../package.json');

const API_BASE_URL = 'https://uyguhj.onrender.com/api/v1';
const DESKTOP_CLIENT_PLATFORM = 'desktop-browser';
const DESKTOP_APP_VERSION_CODE = Number(pkg && pkg.versionCode) || 7;

class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

/**
 * privA API client. Mirrors the Android BrowserApi contract:
 * { data: ... } envelope, Bearer access token, POST /auth/refresh
 * { refreshToken } -> { accessToken, refreshToken } on 401 (one retry),
 * and X-Client-Platform / X-App-Version-Code for mandatory update enforcement.
 */
class ApiClient {
  constructor(options) {
    const opts = options || {};
    this.baseUrl = (opts.baseUrl || API_BASE_URL).replace(/\/+$/, '');
    this.getAuth = opts.getAuth || (() => null);
    this.setAuth = opts.setAuth || (() => {});
    this.onAuthExpired = opts.onAuthExpired || (() => {});
    this.onUpdateRequired = opts.onUpdateRequired || (() => {});
    this.versionCode = Number(opts.versionCode) || DESKTOP_APP_VERSION_CODE;
    this.refreshing = null;
  }

  async request(path, options) {
    const opts = options || {};
    const method = opts.method || 'GET';
    const authenticated = opts.authenticated !== false;
    const timeoutMs = opts.timeoutMs || 30000;
    const startedAt = Date.now();
    const auth = this.getAuth() || {};
    const headers = {
      Accept: 'application/json',
      'X-Client-Platform': DESKTOP_CLIENT_PLATFORM,
      'X-App-Version-Code': String(this.versionCode),
    };
    if (authenticated && auth.accessToken) headers.Authorization = 'Bearer ' + auth.accessToken;
    let body;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      body = JSON.stringify(opts.body);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    let raw = '';
    try {
      response = await fetch(this.baseUrl + path, { method, headers, body, signal: controller.signal });
      raw = await response.text();
    } catch (error) {
      if (error && error.name === 'AbortError') {
        throw new ApiError(0, 'انتهت مهلة الاتصال بالخادم. تحقق من الإنترنت وحاول مجددًا.');
      }
      throw new ApiError(0, 'تعذّر الاتصال بالخادم. تحقق من الإنترنت وحاول مجددًا.');
    } finally {
      clearTimeout(timer);
    }
    let json = {};
    if (raw) {
      try { json = JSON.parse(raw); } catch (_) { json = {}; }
    }
    if (response.status === 401 && authenticated && opts.allowRefresh !== false) {
      const refreshed = await this.refreshSession();
      if (refreshed) {
        // The retry shares the original deadline instead of doubling it.
        const remaining = timeoutMs - (Date.now() - startedAt);
        if (remaining <= 0) {
          throw new ApiError(0, 'انتهت مهلة الاتصال بالخادم. تحقق من الإنترنت وحاول مجددًا.');
        }
        return this.request(path, Object.assign({}, opts, {
          allowRefresh: false, timeoutMs: remaining,
        }));
      }
      this.onAuthExpired();
      throw new ApiError(401, 'انتهت الجلسة. سجّل الدخول من جديد.');
    }
    if (!response.ok) {
      const serverCode = isObject(json.error) ? str(json.error.code, 80) : '';
      const serverMessage = isObject(json.error) ? str(json.error.message, 500) : '';
      if (response.status === 426 || serverCode === 'APP_UPDATE_REQUIRED') {
        const updateInfo = {
          required: true,
          minVersionCode: Number(json.error && json.error.minVersionCode) || 0,
          currentVersionCode: Number(json.error && json.error.currentVersionCode) || this.versionCode,
          updateUrl: isObject(json.error) ? str(json.error.updateUrl, 1000) : '',
          message: serverMessage || 'هذه النسخة من المتصفح لم تعد مدعومة. يُرجى تحميل وتثبيت أحدث نسخة للمتابعة.',
        };
        try { this.onUpdateRequired(updateInfo); } catch (_) {}
        throw new ApiError(426, updateInfo.message, 'APP_UPDATE_REQUIRED');
      }
      let message;
      if (response.status === 401) message = 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
      else if (response.status === 409) message = serverMessage || 'هذا الحساب موجود مسبقًا. سجّل الدخول بدلًا من ذلك.';
      else if (response.status === 400 && path === '/auth/register') message = 'تحقق من الاسم والبريد الإلكتروني وكلمة المرور (8 أحرف على الأقل).';
      else if (response.status === 404) message = serverMessage || 'العنصر المطلوب غير موجود على الخادم.';
      else if (response.status === 413) message = 'البيانات أكبر من الحد المسموح به على الخادم.';
      // Wallet errors (e.g. "transfer verified but balance not updated") must reach the user.
      else if (response.status === 503 && path.startsWith('/me/wallet') && serverMessage) message = serverMessage;
      else if (response.status >= 500) message = 'خطأ في الخادم (' + response.status + '). حاول بعد قليل.';
      else message = serverMessage || ('تعذر إتمام الطلب (' + response.status + '). حاول مجددًا.');
      throw new ApiError(response.status, message, serverCode);
    }
    return json;
  }

  async refreshSession() {
    if (this.refreshing) return this.refreshing;
    const auth = this.getAuth() || {};
    if (!auth.refreshToken) return false;
    this.refreshing = (async () => {
      try {
        const json = await this.request('/auth/refresh', {
          method: 'POST',
          body: { refreshToken: auth.refreshToken },
          authenticated: false,
          allowRefresh: false,
          timeoutMs: 20000,
        });
        const data = isObject(json.data) ? json.data : {};
        if (!data.accessToken) return false;
        this.setAuth({
          accessToken: data.accessToken,
          refreshToken: data.refreshToken || auth.refreshToken,
        });
        return true;
      } catch (_) {
        return false;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  async login(email, password) {
    const json = await this.request('/auth/login', {
      method: 'POST',
      body: { email: str(email, 320).trim(), password: String(password || '') },
      authenticated: false,
    });
    return isObject(json.data) ? json.data : {};
  }

  async register(name, email, password, referralCode = '') {
    const invite = str(referralCode, 16).trim().toUpperCase();
    await this.request('/auth/register', {
      method: 'POST',
      body: {
        email: str(email, 320).trim(),
        password: String(password || ''),
        fullName: str(name, 200).trim(),
        ...(invite ? { referralCode: invite } : {}),
      },
      authenticated: false,
    });
    // The API confirms new accounts at creation; tokens come from /auth/login.
    return this.login(email, password);
  }

  async loadReferrals() {
    const json = await this.request('/me/referrals');
    if (!isObject(json.data)) throw new ApiError(0, 'تعذر تحميل بيانات الإحالات.');
    return json.data;
  }

  async requestWithdrawal(methodId, amount, address, clientRequestId) {
    return this.request('/me/referrals/withdrawals', {
      method: 'POST', body: { methodId, amount, address, clientRequestId },
    });
  }

  async loadSubscriptionOverview() {
    const json = await this.request('/me/subscription-overview');
    if (!isObject(json.data)) throw new ApiError(0, 'تعذر تحميل بيانات الباقات والاشتراك.');
    return json.data;
  }

  async purchasePlan(planId) {
    return this.request('/me/subscription-plans/' + encodeURIComponent(planId) + '/activate', {
      method: 'POST', body: {}, timeoutMs: 60000,
    });
  }

  async createWalletTopup(methodCode, amount) {
    const json = await this.request('/me/wallet/top-up/requests', {
      method: 'POST', body: { methodCode, amount },
    });
    return isObject(json.data) ? json.data : {};
  }

  async verifyWalletTopup(requestId, transactionReference) {
    return this.request('/me/wallet/top-up/requests/' + encodeURIComponent(requestId) + '/verify', {
      method: 'POST', body: { transactionReference }, timeoutMs: 60000,
    });
  }

  async listAccountProxies() {
    const json = await this.request('/me/proxies');
    const rows = Array.isArray(json.data) ? json.data : [];
    return rows.map((row) => {
      const location = isObject(row.location)
        ? [row.location.country_name, row.location.country, row.location.city]
            .map((v) => str(v, 120)).filter(Boolean)
            .filter((v, i, a) => a.indexOf(v) === i).join(' · ')
        : str(row.location, 200);
      const protocol = str(row.protocol, 20).toLowerCase() === 'http' ? 'http' : 'socks5';
      const host = str(row.host, 255);
      const port = Number(row.port) || 0;
      const status = str(row.status, 40) || 'active';
      return {
        id: str(row.id, 128),
        label: [location, host ? host + ':' + port : '', status].filter(Boolean).join(' · '),
        protocol,
        host,
        port,
        // Credentials are never truncated silently; an over-long value is
        // rejected with a clear error when the profile is saved/probed.
        username: typeof row.username === 'string' ? row.username : '',
        password: typeof row.password === 'string' ? row.password : '',
        status,
      };
    }).filter((proxy) => proxy.id && proxy.host && proxy.port >= 1 && proxy.port <= 65535);
  }

  async listBrowserProfiles() {
    const json = await this.request('/me/browser-profiles', { timeoutMs: 60000 });
    const data = isObject(json.data) ? json.data : {};
    return {
      profiles: Array.isArray(data.profiles) ? data.profiles : [],
      deletedIds: Array.isArray(data.deletedIds) ? data.deletedIds.map((id) => str(id, 128)).filter(Boolean) : [],
    };
  }

  async upsertBrowserProfile(id, body) {
    const json = await this.request('/me/browser-profiles/' + encodeURIComponent(id), {
      method: 'PUT',
      body,
      timeoutMs: 60000,
    });
    return isObject(json.data) ? json.data : {};
  }

  async deleteBrowserProfile(id) {
    const json = await this.request('/me/browser-profiles/' + encodeURIComponent(id), { method: 'DELETE' });
    return isObject(json.data) ? json.data : {};
  }

  /**
   * Desktop profile state. Returns null when the server has no state yet
   * (404). platform 'windows' is the shared desktop slot (Windows and
   * Linux share one state per profile) — a protocol constant, not the
   * host OS; do not change it per-platform.
   */
  async getProfileState(id, knownRevision) {
    const params = new URLSearchParams({ platform: 'windows' });
    if (knownRevision > 0) params.set('knownRevision', String(knownRevision));
    try {
      const json = await this.request(
        '/me/browser-profiles/' + encodeURIComponent(id) + '/state?' + params.toString(),
        { timeoutMs: 30000 },
      );
      return isObject(json.data) ? json.data : {};
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  async checkDesktopVersion(versionCode) {
    const code = Number(versionCode) || this.versionCode;
    const json = await this.request(
      '/app/desktop-browser/version?versionCode=' + encodeURIComponent(String(code)),
      { authenticated: false, allowRefresh: false, timeoutMs: 15000 },
    );
    const data = isObject(json.data) ? json.data : {};
    return {
      required: data.updateRequired === true,
      minVersionCode: Number(data.minVersionCode) || 1,
      currentVersionCode: code,
      updateUrl: str(data.updateUrl, 1000),
      message: str(data.message, 500) ||
        'هذه النسخة من المتصفح لم تعد مدعومة. يُرجى تحميل وتثبيت أحدث نسخة للمتابعة.',
    };
  }

  async putProfileState(id, body) {
    const json = await this.request('/me/browser-profiles/' + encodeURIComponent(id) + '/state', {
      method: 'PUT',
      body,
      timeoutMs: 60000,
    });
    return isObject(json.data) ? json.data : {};
  }
}

module.exports = {
  ApiClient,
  ApiError,
  API_BASE_URL,
  DESKTOP_CLIENT_PLATFORM,
  DESKTOP_APP_VERSION_CODE,
};
