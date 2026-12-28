import config from '../config';
import { getPlatformSetting } from './platformSettings';

type Json = Record<string, unknown>;
type Verification = { ok: boolean; reason?: string; externalRef?: string; raw?: Json; chainAmount?: number; chainTime?: string; providerError?: string };

const normalize = (value: unknown) => String(value ?? '').trim().replace(/[\s-]/g, '').toUpperCase();
const decimal = (value: unknown): number | null => {
  const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
  return Number.isFinite(parsed) ? parsed : null;
};
const dateValue = (tx: Json) => tx.date ?? tx.created_at ?? tx.timestamp ?? tx.datetime;

async function request(params: Record<string, string>): Promise<{ ok: boolean; body?: Json; reason?: string }> {
  if (!config.payments.syria.token) return { ok: false, reason: 'not_configured' };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.payments.syria.timeoutMs);
  try {
    const url = new URL(config.payments.syria.baseUrl);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    const response = await fetch(url, { headers: { 'X-Api-Key': config.payments.syria.token, Accept: 'application/json', 'User-Agent': 'ProxyPlatform-PaymentVerifier/1.0' }, signal: controller.signal });
    const body = await response.json() as Json;
    if (!response.ok || body.success !== true) return { ok: false, reason: 'provider_error' };
    return { ok: true, body };
  } catch {
    return { ok: false, reason: 'network_error' };
  } finally { clearTimeout(timeout); }
}

export async function verifySyriatel(amount: number, reference: string, createdAt: string): Promise<Verification> {
  const query = config.payments.syria.query.trim();
  if (!query) return { ok: false, reason: 'not_configured' };
  const result = await request({ resource: 'syriatel', action: 'find_tx', tx: normalize(reference), gsm: query, period: '7' });
  if (!result.ok) return { ok: false, reason: result.reason };
  const payload = (result.body?.data ?? {}) as Json;
  if (payload.found !== true || typeof payload.transaction !== 'object' || !payload.transaction) return { ok: false, reason: 'not_found' };
  const tx = payload.transaction as Json;
  const txAmount = decimal(tx.amount ?? tx.net);
  const txRef = normalize(tx.transaction_no ?? tx.tx ?? tx.id);
  if (txAmount !== Math.trunc(amount) || txRef !== normalize(reference)) return { ok: false, reason: 'amount_or_reference_mismatch' };
  if (!withinWindow(dateValue(tx), createdAt)) return { ok: false, reason: 'outside_time_window' };
  return { ok: true, externalRef: txRef, raw: { source: 'api_syria', transaction: tx } };
}

/** Looks a TXID up among the incoming USDT transfers of the platform wallet (GET resource=usdt&action=find_tx). */
export async function verifyUsdtBep20(amount: number, reference: string, address: string, createdAt: string): Promise<Verification> {
  const apiKey = await getPlatformSetting('syria_api_key') || config.payments.syria.token;
  const baseUrl = await getPlatformSetting('syria_api_base_url') || config.payments.syria.baseUrl || 'https://apisyria.com/api/v1';
  const wallet = address.trim().toLowerCase();
  if (!apiKey || !wallet) return { ok: false, reason: 'not_configured' };
  const txid = reference.toLowerCase();
  const result = await requestWithCredentials(baseUrl, apiKey, { resource: 'usdt', action: 'find_tx', network: 'bep20', address: address.trim(), tx: txid });
  if (!result.ok) return { ok: false, reason: result.reason, providerError: result.error };
  const payload = (result.body?.data ?? {}) as Json;
  const transfers = (Array.isArray(payload.transactions) ? payload.transactions as Json[] : []).filter((tx) =>
    String(tx.txid ?? '').toLowerCase() === txid
    && String(tx.to ?? '').toLowerCase() === wallet
    && normalize(tx.token) === 'USDT'
    && normalize(tx.network) === 'BEP20');
  if (!transfers.length) return { ok: false, reason: 'not_found' };
  // One transaction can carry several transfers to the wallet.
  const received = transfers.reduce((sum, tx) => sum + (decimal(tx.amount) ?? 0), 0);
  const chainAmount = Math.round(received * 1e8) / 1e8;
  const chainTime = syriaTime(transfers[0].datetime);
  const found = { chainAmount, chainTime: chainTime === null ? undefined : new Date(chainTime).toISOString() };
  // Exact match: the last decimals are what ties a transfer to one request.
  if (Math.abs(chainAmount - amount) > 1e-8) return { ok: false, reason: 'amount_mismatch', ...found };
  // Only transfers sent after this request was opened (and within 6 hours) are credited automatically.
  const minutes = chainTime === null ? NaN : (chainTime - Date.parse(createdAt)) / 60000;
  if (!(minutes >= -10 && minutes <= 360)) return { ok: false, reason: 'outside_time_window', ...found };
  return { ok: true, externalRef: txid, raw: { source: 'api_syria', network: 'BEP20', transactions: transfers }, ...found };
}

/** API SYRIA reports `datetime` as Syria time (UTC+03:00) without a zone. */
function syriaTime(value: unknown): number | null {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/.exec(String(value ?? '').trim());
  const time = match ? Date.parse(`${match[1]}T${match[2]}+03:00`) : NaN;
  return Number.isFinite(time) ? time : null;
}

async function requestWithCredentials(baseUrl: string, apiKey: string, params: Record<string, string>): Promise<{ ok: boolean; body?: Json; reason?: string; error?: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.payments.syria.timeoutMs);
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.hostname !== 'apisyria.com') return { ok: false, reason: 'not_configured' };
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    const response = await fetch(url, { headers: { 'X-Api-Key': apiKey, Accept: 'application/json', 'User-Agent': 'ProxyPlatform-PaymentVerifier/1.0' }, signal: controller.signal });
    const body = await response.json() as Json;
    if (!response.ok || body.success !== true) return { ok: false, reason: 'provider_error', error: `${response.status} ${String(body.error ?? '')}`.trim().slice(0, 200) };
    return { ok: true, body };
  } catch {
    return { ok: false, reason: 'network_error' };
  } finally { clearTimeout(timeout); }
}

export async function verifyShamCash(amount: number, currency: string, reference: string, address: string, createdAt: string): Promise<Verification> {
  if (!address.trim()) return { ok: false, reason: 'not_configured' };
  const result = await request({ resource: 'shamcash', action: 'find_tx', tx: normalize(reference), account_address: address.trim() });
  if (!result.ok) return { ok: false, reason: result.reason };
  const payload = (result.body?.data ?? {}) as Json;
  if (payload.found !== true || typeof payload.transaction !== 'object' || !payload.transaction) return { ok: false, reason: 'not_found' };
  const tx = payload.transaction as Json;
  const txAmount = decimal(tx.amount ?? tx.value);
  const txCurrency = normalize(tx.currency ?? tx.currency_code);
  const txRef = normalize(tx.tran_id ?? tx.transaction_no ?? tx.tx);
  if (txAmount !== amount || txCurrency !== normalize(currency) || txRef !== normalize(reference)) return { ok: false, reason: 'amount_currency_or_reference_mismatch' };
  if (!withinWindow(dateValue(tx), createdAt)) return { ok: false, reason: 'outside_time_window' };
  return { ok: true, externalRef: txRef, raw: { source: 'api_syria', transaction: tx } };
}

function withinWindow(value: unknown, createdAt: string): boolean {
  if (!value) return true;
  const txTime = Date.parse(String(value).replace(' ', 'T'));
  const createdTime = Date.parse(createdAt);
  if (!Number.isFinite(txTime) || !Number.isFinite(createdTime)) return true;
  const diff = Math.abs(txTime - createdTime) / 60000;
  return diff <= 360;
}
