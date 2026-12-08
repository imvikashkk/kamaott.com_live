// Server-only client for Paytm for Business UPI (the merchant's own Paytm QR / UPI ID — no PG onboarding needed).
// Flow: initiate creates an order whose id is sent as the UPI `tr` (transaction ref) → browser goes to /payment/upi,
// which shows a QR plus app buttons (Paytm intent, PhonePe via QR image share, any-UPI intent) → the buyer pays
// to the merchant VPA → Paytm's merchant-status API, queried with MID + ORDERID (= tr), reports the payment.
// The watcher and /api/payment/verify both ask that API, so the amount and status always come from Paytm, never the browser.
import crypto from 'crypto';
import { isTestEnv } from './appEnv';
import { generateSignature, paramString } from './paytm';
import type { GatewayOrderStatus } from './gateway';

const DEFAULT_STATUS_URL = 'https://securegw.paytm.in/merchant-status/getTxnStatus';

const cfg = () => ({
  mid: (process.env.PAYTM_UPI_MID ?? '').trim(),
  vpa: (process.env.PAYTM_UPI_VPA ?? '').trim(),
  name: (process.env.PAYTM_UPI_NAME ?? '').trim() || 'Merchant',
  // Optional: merchant category code from the Paytm QR (mc=…); some UPI apps trust merchant VPAs more with it
  mc: (process.env.PAYTM_UPI_MC ?? '').trim(),
  // Optional: if set, CHECKSUMHASH is sent with the status query (needed only on accounts that enforce it)
  key: (process.env.PAYTM_UPI_MERCHANT_KEY ?? '').trim(),
  statusUrl: (process.env.PAYTM_UPI_STATUS_URL ?? '').trim() || DEFAULT_STATUS_URL,
});

// How long the pay page counts down — the watcher keeps checking a little past this (EXPIRY_GRACE_MS)
export const PAYTM_UPI_TTL_MS = 15 * 60 * 1000;

export interface PaytmUpiOrder {
  orderId: string;
  paymentId: string;
  amount: number;
  redirectUrl: string;
  expiresAt: string;
}

// Alphanumeric only: the id travels inside the UPI link as `tr` and Paytm looks the payment up by it
function newOrderId(userId: number): string {
  const prefix = isTestEnv ? 'KT' : 'KS';
  return `${prefix}${userId}T${Date.now()}${crypto.randomInt(100, 999)}`;
}

export function createPaytmUpiOrder(
  amount: number,
  customer: { userId: number; mobile: string },
): PaytmUpiOrder | { error: string } {
  const c = cfg();
  if (!c.mid || !c.vpa) {
    console.error('Paytm UPI env missing (PAYTM_UPI_MID / PAYTM_UPI_VPA)');
    return { error: 'Payment init failed' };
  }
  const orderId = newOrderId(customer.userId);
  return {
    orderId,
    paymentId: '',
    amount,
    // Relative: the pay page is on this site, so it works on whatever host the buyer is on (localhost, LAN IP, live)
    redirectUrl: `/payment/upi?txnId=${encodeURIComponent(orderId)}`,
    expiresAt: new Date(Date.now() + PAYTM_UPI_TTL_MS).toISOString(),
  };
}

// The UPI params every app understands; tr = our order id is what ties the payment back to the order
function upiQuery(orderId: string, amount: number): string {
  const c = cfg();
  const p = new URLSearchParams({
    pa: c.vpa,
    pn: c.name,
    am: Number(amount).toFixed(2),
    cu: 'INR',
    tr: orderId,
    tn: orderId,
    ...(c.mc ? { mc: c.mc } : {}),
  });
  // URLSearchParams writes a space as '+' (some UPI apps show it literally) and '@' as %40 (some apps don't decode pa)
  return p.toString().replace(/\+/g, '%20').replace(/%40/g, '@');
}

export interface PaytmUpiLinks {
  // Generic UPI link — encoded in the QR
  upi: string;
  // Opens Paytm straight on the payment screen (Android + iOS)
  paytm: string;
  // Opens PhonePe's home — used after the QR image is saved, so the buyer scans it from the gallery
  phonepe: string;
  // Experimental direct PhonePe intents (dev-only test buttons) — PhonePe may refuse them for merchant VPAs
  phonepeIntent: string;
  phonepePay: string;
  payee: string;
  vpa: string;
}

export function paytmUpiLinks(orderId: string, amount: number): PaytmUpiLinks {
  const q = upiQuery(orderId, amount);
  const c = cfg();
  return {
    upi: `upi://pay?${q}`,
    paytm: `paytmmp://cash_wallet?${q}&featuretype=money_transfer`,
    phonepe: 'phonepe://',
    phonepeIntent: `intent://pay?${q}#Intent;scheme=upi;package=com.phonepe.app;end`,
    phonepePay: `phonepe://pay?${q}`,
    payee: c.name,
    vpa: c.vpa,
  };
}

// merchant-status/getTxnStatus: STATUS TXN_SUCCESS | TXN_FAILURE | PENDING; RESPCODE 334 = no payment with this ORDERID yet
export async function getPaytmUpiOrderStatus(orderId: string): Promise<GatewayOrderStatus | null> {
  const c = cfg();
  if (!c.mid) return null;
  const params: Record<string, string> = { MID: c.mid, ORDERID: orderId };
  if (c.key) params.CHECKSUMHASH = generateSignature(paramString(params), c.key);

  const jsonData = JSON.stringify(params);
  const headers = { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; PaymentStatus/1.0)' };
  // The endpoint takes JsonData as a form field (POST) or a query param (GET) — try POST, fall back to GET
  const attempts: (() => Promise<Response>)[] = [
    () =>
      fetch(c.statusUrl, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ JsonData: jsonData }).toString(),
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
      }),
    () =>
      fetch(`${c.statusUrl}?JsonData=${encodeURIComponent(jsonData)}`, {
        headers,
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
      }),
  ];

  try {
    let d: Record<string, unknown> | null = null;
    for (const attempt of attempts) {
      const res = await attempt();
      const text = await res.text();
      try {
        const parsed = JSON.parse(text);
        if (res.ok && parsed && typeof parsed === 'object') {
          d = parsed;
          break;
        }
      } catch {
        // not JSON (e.g. an Akamai "Access Denied" page) — fall through
      }
      console.error('Paytm UPI status failed:', res.status, text.slice(0, 200).replace(/\s+/g, ' '));
    }
    if (!d) return null;
    const status = String(d.STATUS ?? '').toUpperCase();
    const respCode = String(d.RESPCODE ?? '');
    // A success must be for this merchant and this order — anything else is treated as not paid
    const ours = String(d.MID ?? '') === c.mid && String(d.ORDERID ?? '') === orderId;
    const paid = status === 'TXN_SUCCESS' && ours;
    if (status === 'TXN_SUCCESS' && !ours) console.error('Paytm UPI status MID/ORDERID mismatch:', orderId, d.MID, d.ORDERID);
    const amt = parseFloat(String(d.TXNAMOUNT ?? ""));
    return {
      paid,
      // The buyer can retry from the same QR after a failed attempt, so a failure is never final here:
      // the order stays pending until it is paid or expires.
      failed: false,
      status: paid ? 'SUCCESS' : status === 'TXN_FAILURE' && respCode !== '334' ? 'FAILED' : 'PENDING',
      gatewayTxnId: d.TXNID ? String(d.TXNID) : d.BANKTXNID ? String(d.BANKTXNID) : null,
      amount: Number.isFinite(amt) && amt > 0 ? amt : null,
      raw: d,
    };
  } catch (err) {
    console.error('Paytm UPI status error:', err);
    return null;
  }
}
