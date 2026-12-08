'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { INK, LINE, PANEL, RED, YELLOW } from '@/lib/brand';

// The pay page polls verify (which asks Paytm) — the backend watcher also activates a payment if this page is closed
const POLL_MS = 3000;

interface Links {
  upi: string;
  paytm: string;
  phonepe: string;
  phonepeIntent: string;
  phonepePay: string;
  payee: string;
  vpa: string;
}

interface Order {
  txnId: string;
  status: string;
  amount: number;
  planName: string | null;
  expiresAt: string | null;
  links: Links;
  qr: string;
}

type Device = 'android' | 'ios' | 'desktop';

// Opens the PhonePe app on Android (Chrome sends the buyer to the Play Store if it isn't installed)
const PHONEPE_ANDROID = 'intent://#Intent;scheme=phonepe;package=com.phonepe.app;end';

function detectDevice(): Device {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
  return 'desktop';
}

async function qrFile(dataUrl: string, name: string): Promise<File> {
  const blob = await (await fetch(dataUrl)).blob();
  return new File([blob], name, { type: 'image/png' });
}

function downloadQr(dataUrl: string, name: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export default function UpiPayPage() {
  const params = useSearchParams();
  const txnId = params.get('txnId') ?? '';
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState('');
  const [device, setDevice] = useState<Device>('desktop');
  const [left, setLeft] = useState<number | null>(null);
  const [phonepeHint, setPhonepeHint] = useState(false);
  const doneRef = useRef(false);
  const busyRef = useRef(false);

  const toStatus = useCallback(() => {
    doneRef.current = true;
    window.location.replace(`/payment/status?txnId=${encodeURIComponent(txnId)}`);
  }, [txnId]);

  // Load the order (links + QR)
  useEffect(() => {
    if (!txnId) {
      window.location.replace('/subscription');
      return;
    }
    fetch(`/api/payment/upi/order?txnId=${encodeURIComponent(txnId)}`, { cache: 'no-store' })
      .then(async (r) => {
        if (r.status === 401) {
          window.location.href = '/auth';
          return;
        }
        const data = await r.json();
        if (!data.success) {
          setError('Order nahi mila. Wapas jaakar dobara try karo.');
          return;
        }
        if (data.data.status !== 'pending') {
          toStatus();
          return;
        }
        setDevice(detectDevice());
        setOrder(data.data);
      })
      .catch(() => setError('Network issue. Page reload karo.'));
  }, [txnId, toStatus]);

  // Ask the server (→ Paytm) whether the order is paid
  const verify = useCallback(async () => {
    if (doneRef.current || busyRef.current || !txnId) return;
    busyRef.current = true;
    try {
      const res = await fetch('/api/payment/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ txnId }),
      });
      if (res.status === 401) {
        window.location.href = '/auth';
        return;
      }
      const data = await res.json();
      // Paid (cookies refreshed) or settled as failed — the status page shows the result and cleans up
      if (data.success || data.message !== 'Payment not completed yet') toStatus();
    } catch {
      // Transient — next poll retries
    } finally {
      busyRef.current = false;
    }
  }, [txnId, toStatus]);

  useEffect(() => {
    if (!order) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') verify();
    }, POLL_MS);
    // Coming back from the UPI app → check right away
    const onVisible = () => document.visibilityState === 'visible' && verify();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [order, verify]);

  // Countdown; when it runs out the status page takes over (it keeps checking for a late payment)
  useEffect(() => {
    if (!order?.expiresAt) return;
    const end = new Date(order.expiresAt).getTime();
    const tick = () => {
      const s = Math.max(0, Math.floor((end - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) toStatus();
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [order, toStatus]);

  const qrName = `pay-${txnId}.png`;

  // PhonePe does not take UPI intents for this merchant QR, but it scans a QR image from the gallery.
  // Android: save the QR and open PhonePe straight away (a web page can't hand an image to one app directly).
  // iOS: a saved data-URL image doesn't reach Photos, so the share sheet ("Save Image" / PhonePe) is used there.
  const payPhonePe = async () => {
    if (!order) return;
    setPhonepeHint(true);
    if (device === 'ios') {
      await shareQr();
      return;
    }
    downloadQr(order.qr, qrName);
    // Give the download a moment to start, still inside the tap's user-activation window
    setTimeout(() => {
      window.location.href = PHONEPE_ANDROID;
    }, 600);
  };

  // Share sheet with the QR image — the buyer picks PhonePe (or any UPI app) and it scans the image
  const shareQr = async () => {
    if (!order) return;
    try {
      const file = await qrFile(order.qr, qrName);
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: `Pay ₹${order.amount}` });
        return;
      }
    } catch (e) {
      // User closed the share sheet — they can tap again
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
    downloadQr(order.qr, qrName);
    setTimeout(() => {
      window.location.href = order.links.phonepe;
    }, 600);
  };

  const back = () => {
    window.location.href = '/subscription';
  };

  if (error) {
    return (
      <Shell>
        <p className="m-0 text-white text-lg font-bold">{error}</p>
        <button onClick={back} className="mt-5 w-full h-12 rounded-md text-[14px] font-extrabold cursor-pointer" style={{ background: YELLOW, color: INK, border: 0 }}>
          Wapas jao
        </button>
      </Shell>
    );
  }

  if (!order) {
    return (
      <Shell>
        <div className="w-10 h-10 rounded-full border-[3px] mx-auto animate-spin" style={{ borderColor: `${YELLOW} transparent ${YELLOW} ${YELLOW}` }} />
      </Shell>
    );
  }

  const mobile = device !== 'desktop';
  const mm = left !== null ? String(Math.floor(left / 60)).padStart(2, '0') : '--';
  const ss = left !== null ? String(left % 60).padStart(2, '0') : '--';

  return (
    <Shell>
      <p className="m-0 text-[11px] font-extrabold uppercase tracking-[.22em]" style={{ color: RED }}>
        UPI se pay karo
      </p>
      <p className="k-display m-0 mt-2 text-[44px] leading-none text-white">₹{order.amount}</p>
      {order.planName && <p className="m-0 mt-1 text-[13px] text-white/60">{order.planName}</p>}
      <p className="m-0 mt-3 inline-flex items-center gap-2 rounded-md px-2.5 py-1 text-[12px] font-semibold text-white/80" style={{ border: `1px solid ${LINE}` }}>
        <span className="w-2 h-2 rounded-full animate-pulse" style={{ background: YELLOW }} />
        Payment ka wait ho raha hai · <span className="tabular-nums">{mm}:{ss}</span>
      </p>

      {/* Only Paytm and PhonePe can pay this merchant QR — say so before the buyer opens another app */}
      <div
        className="mt-4 rounded-lg px-3 py-2.5 flex items-center justify-center gap-2 flex-wrap text-[13px] font-extrabold text-white"
        style={{ background: `${YELLOW}14`, border: `1.5px solid ${YELLOW}` }}
      >
        <span aria-hidden style={{ color: YELLOW }}>⚠</span>
        Sirf
        <span className="rounded px-1.5 py-1 bg-white"><PhonePeMark size={13} color={PHONEPE_PURPLE} /></span>
        aur
        <span className="rounded px-1.5 py-1 bg-white"><PaytmMark size={14} /></span>
        support karta hai
      </div>

      {/* QR — always shown: scan from another phone, or save it for PhonePe */}
      <div className="mt-4 mx-auto w-[236px] rounded-xl bg-white p-2.5" style={{ boxShadow: `0 0 0 3px ${YELLOW}33` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={order.qr} alt={`UPI QR for ₹${order.amount}`} width={216} height={216} className="block w-full h-auto" />
        <div className="mt-1.5 flex items-center justify-center gap-2 border-t border-black/10 pt-2">
          <PaytmMark size={15} />
          <span className="text-[11px] font-semibold text-black/40">ya</span>
          <PhonePeMark size={14} color={PHONEPE_PURPLE} />
        </div>
      </div>
      <p className="m-0 mt-2.5 text-[12px] text-white/60">
        QR scan karo · {order.links.payee}
      </p>
      <button
        onClick={() => downloadQr(order.qr, qrName)}
        className="mt-1.5 text-[12px] font-bold underline cursor-pointer bg-transparent border-0"
        style={{ color: YELLOW }}
      >
        QR download karo
      </button>

      {mobile && (
        <>
          <div className="mt-4 flex items-center gap-3 text-[11px] font-bold uppercase tracking-[.18em] text-white/40">
            <span className="h-px flex-1" style={{ background: LINE }} /> Ya seedha app se <span className="h-px flex-1" style={{ background: LINE }} />
          </div>
          <div className="mt-3 flex flex-col gap-2.5">
            <a
              href={order.links.paytm}
              className="w-full h-14 rounded-lg inline-flex items-center justify-center gap-2 no-underline cursor-pointer"
              style={{ background: '#fff', border: `2px solid ${PAYTM_SKY}`, boxShadow: `0 4px 14px ${PAYTM_SKY}40` }}
            >
              <PaytmMark size={22} />
              <span className="text-[14px] font-extrabold" style={{ color: PAYTM_NAVY }}>se pay karo</span>
            </a>
            <button
              type="button"
              onClick={payPhonePe}
              className="w-full h-14 rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
              style={{ background: PHONEPE_PURPLE, border: 0, boxShadow: `0 4px 14px ${PHONEPE_PURPLE}66` }}
            >
              <PhonePeMark size={20} color="#fff" />
              <span className="text-[14px] font-extrabold text-white">se pay karo</span>
            </button>
            {phonepeHint && (
              <p className="m-0 rounded-md px-3 py-2 text-left text-[12px] leading-snug text-white/75" style={{ background: `${PHONEPE_PURPLE}26`, border: `1px dashed ${PHONEPE_PURPLE}` }}>
                {device === 'ios' ? (
                  <>Share list mein <b>PhonePe</b> chuno — ya <b>Save Image</b> karke PhonePe → <b>Scan</b> → gallery icon → QR chuno.</>
                ) : (
                  <>
                    QR gallery mein save ho gaya. PhonePe mein <b>Scan</b> → gallery icon → sabse naya QR chuno.{' '}
                    <button type="button" onClick={shareQr} className="p-0 bg-transparent border-0 underline font-bold cursor-pointer" style={{ color: YELLOW }}>
                      PhonePe nahi khula? Share karo
                    </button>
                  </>
                )}
              </p>
            )}
            {process.env.NODE_ENV !== 'production' && (
              // Dev-only: does PhonePe accept a direct intent for this VPA? If yes, the PhonePe button can skip the QR
              <div className="rounded-md px-3 py-2 text-left" style={{ border: `1px dashed ${RED}` }}>
                <p className="m-0 mb-2 text-[11px] font-bold uppercase tracking-wider" style={{ color: RED }}>Test: PhonePe direct</p>
                <div className="flex gap-2">
                  <a href={order.links.phonepeIntent} className="flex-1 h-10 rounded-md text-[12px] font-bold inline-flex items-center justify-center no-underline text-white" style={{ border: `1px solid ${LINE}` }}>
                    A: upi intent
                  </a>
                  <a href={order.links.phonepePay} className="flex-1 h-10 rounded-md text-[12px] font-bold inline-flex items-center justify-center no-underline text-white" style={{ border: `1px solid ${LINE}` }}>
                    B: phonepe://pay
                  </a>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      <p className="m-0 mt-5 text-[11px] leading-snug text-white/40">
        Amount change mat karna. Pay karne ke baad isi page pe wapas aao — subscription apne aap active ho jayegi.
      </p>
      <button onClick={back} className="mt-3 text-[12px] cursor-pointer bg-transparent border-0 text-white/45 underline">
        Cancel karke wapas jao
      </button>
    </Shell>
  );
}

// Brand colours, used for text wordmarks (no logo files)
const PAYTM_NAVY = '#002E6E';
const PAYTM_SKY = '#00BAF2';
const PHONEPE_PURPLE = '#5F259F';

function PaytmMark({ size }: { size: number }) {
  return (
    <span className="font-black lowercase leading-none tracking-tight" style={{ fontSize: size, fontFamily: 'Arial, Helvetica, sans-serif' }} aria-label="Paytm">
      <span style={{ color: PAYTM_NAVY }}>pay</span>
      <span style={{ color: PAYTM_SKY }}>tm</span>
    </span>
  );
}

function PhonePeMark({ size, color }: { size: number; color: string }) {
  return (
    <span className="font-extrabold leading-none tracking-tight" style={{ fontSize: size, color, fontFamily: 'Arial, Helvetica, sans-serif' }} aria-label="PhonePe">
      PhonePe
    </span>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="k-body min-h-[100dvh] flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-xl px-5 py-7 text-center" style={{ background: PANEL, border: `1px solid ${LINE}`, borderTop: `3px solid ${YELLOW}` }}>
        {children}
      </div>
    </div>
  );
}
