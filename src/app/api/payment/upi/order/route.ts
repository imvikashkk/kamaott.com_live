import { NextRequest, NextResponse } from 'next/server';
import QRCode from 'qrcode';
import pool from '@/lib/db';
import { verifyUserToken } from '@/lib/userAuth';
import { paytmUpiLinks } from '@/lib/paytmUpi';

export const dynamic = 'force-dynamic';

// Everything the /payment/upi page needs for one order: amount, countdown, the app links and the QR.
// Built from the stored order, so the amount in the links is always the plan price saved at initiate.
export async function GET(req: NextRequest) {
  const txnId = req.nextUrl.searchParams.get('txnId') ?? '';
  if (!txnId) return NextResponse.json({ success: false, message: 'txnId required' }, { status: 400 });

  const r = await pool.query(
    `SELECT p.user_id, p.status, p.amount, pl.name AS plan_name,
            p.gateway_response->>'gateway' AS gateway, p.gateway_response->>'expiresAt' AS expires_at
     FROM payments p LEFT JOIN plans pl ON pl.id = p.plan_id
     WHERE p.txn_id = $1`,
    [txnId],
  );
  const pay = r.rows[0];
  if (!pay || pay.gateway !== 'paytmupi') {
    return NextResponse.json({ success: false, message: 'Order not found' }, { status: 404 });
  }
  if (verifyUserToken(req.cookies.get('mr_token')?.value) !== pay.user_id) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
  }

  const amount = Number(pay.amount);
  const links = paytmUpiLinks(txnId, amount);
  const qr = await QRCode.toDataURL(links.upi, { errorCorrectionLevel: 'M', margin: 2, width: 480 });

  return NextResponse.json(
    {
      success: true,
      data: {
        txnId,
        status: pay.status,
        amount,
        planName: pay.plan_name ?? null,
        expiresAt: pay.expires_at,
        links,
        qr,
      },
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
