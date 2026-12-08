// Which payment gateway new orders go to: PAYMENT_GATEWAY=sabpaisa (default) | payu | paytm | paytmupi | ba — read at boot, restart after changing.
// Existing orders keep the gateway they were created with (payments.gateway_response->>'gateway'),
// so switching never strands an order that is still being paid.
// ba = our own gateway hosted on bhaktiamrit.org (lib/bagateway.ts)
// paytmupi = Paytm for Business UPI QR / intent, no PG needed (lib/paytmUpi.ts)
export type Gateway = 'sabpaisa' | 'payu' | 'paytm' | 'paytmupi' | 'ba';

export const GATEWAYS: readonly Gateway[] = ['sabpaisa', 'payu', 'paytm', 'paytmupi', 'ba'];

export function activeGateway(): Gateway {
  return gatewayOf((process.env.PAYMENT_GATEWAY ?? '').trim().toLowerCase());
}

export function gatewayOf(v: unknown): Gateway {
  return v === 'payu' || v === 'paytm' || v === 'paytmupi' || v === 'ba' ? v : 'sabpaisa';
}

export const GATEWAY_LABEL: Record<Gateway, string> = { sabpaisa: 'SabPaisa', payu: 'PayU', paytm: 'Paytm', paytmupi: 'Paytm UPI', ba: 'BA Gateway' };

// Normalised order status every gateway client returns
export interface GatewayOrderStatus {
  paid: boolean;
  failed: boolean;
  status: string;
  gatewayTxnId: string | null;
  amount: number | null;
  raw: object;
}
