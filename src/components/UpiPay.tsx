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
  gpay: string;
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
  const [showQr, setShowQr] = useState(false);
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

  // PhonePe does not take intents for merchant QRs, but it scans a QR image: share the image straight to PhonePe,
  // or (no share support) save it and open PhonePe so the buyer picks it from the gallery
  const payPhonePe = async () => {
    if (!order) return;
    setPhonepeHint(true);
    try {
      const file = await qrFile(order.qr, qrName);
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: `Pay ₹${order.amount}` });
        return;
      }
    } catch (e) {
      // User closed the share sheet — leave the hint up, they can tap again
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
    downloadQr(order.qr, qrName);
    setTimeout(() => {
      window.location.href = order.links.phonepe;
    }, 700);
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

  const qrBlock = (
    <div className="mt-4">
      <div className="mx-auto w-[220px] rounded-lg bg-white p-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={order.qr} alt={`UPI QR for ₹${order.amount}`} width={204} height={204} className="block w-full h-auto" />
      </div>
      <p className="m-0 mt-2 text-[12px] text-white/55">Kisi bhi UPI app se scan karo · {order.links.payee}</p>
      <button
        onClick={() => downloadQr(order.qr, qrName)}
        className="mt-2 text-[12px] font-bold underline cursor-pointer bg-transparent border-0"
        style={{ color: YELLOW }}
      >
        QR download karo
      </button>
    </div>
  );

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

      {mobile ? (
        <>
          <div className="mt-5 flex flex-col gap-2.5">
            <AppButton href={order.links.paytm} primary label="Paytm se pay karo" />
            <AppButton onClick={payPhonePe} label="PhonePe se pay karo" />
            {phonepeHint && (
              <p className="m-0 -mt-1 rounded-md px-3 py-2 text-left text-[12px] leading-snug text-white/75" style={{ background: 'rgba(250,204,21,.08)', border: `1px dashed ${YELLOW}` }}>
                Share list mein <b>PhonePe</b> chuno — QR apne aap scan ho jayega. Share na khule to QR gallery mein save ho gaya hai:
                PhonePe → <b>Scan</b> → gallery icon → QR chuno.
              </p>
            )}
            <AppButton href={device === 'ios' ? order.links.gpay : order.links.upi} label={device === 'ios' ? 'Google Pay se pay karo' : 'GPay / koi bhi UPI app'} />
          </div>
          <button
            onClick={() => setShowQr((v) => !v)}
            className="mt-4 text-[12px] font-bold underline cursor-pointer bg-transparent border-0 text-white/60"
          >
            {showQr ? 'QR chhupao' : 'Dusre phone se scan karna hai? QR dikhao'}
          </button>
          {showQr && qrBlock}
        </>
      ) : (
        qrBlock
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

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="k-body min-h-[100dvh] flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-xl px-5 py-7 text-center" style={{ background: PANEL, border: `1px solid ${LINE}`, borderTop: `3px solid ${YELLOW}` }}>
        {children}
      </div>
    </div>
  );
}

function AppButton({ href, onClick, label, primary }: { href?: string; onClick?: () => void; label: string; primary?: boolean }) {
  const cls = 'w-full h-12 rounded-md text-[14px] font-extrabold cursor-pointer inline-flex items-center justify-center no-underline';
  const style = primary
    ? { background: YELLOW, color: INK, border: 0, boxShadow: `4px 4px 0 ${RED}` }
    : { background: 'transparent', color: '#fff', border: `1.5px solid ${LINE}` };
  return href ? (
    <a href={href} className={cls} style={style}>
      {label}
    </a>
  ) : (
    <button type="button" onClick={onClick} className={cls} style={style}>
      {label}
    </button>
  );
}
