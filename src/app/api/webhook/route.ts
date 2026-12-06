import { NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabase';

const MAX_TIMESTAMP_AGE_SECONDS = 300;

function isTimestampFresh(timestampHeader: string | null): boolean {
  if (!timestampHeader) return true;
  const trimmed = timestampHeader.trim();
  const numeric = Number(trimmed);
  let tsMs: number;

  if (!Number.isNaN(numeric) && numeric > 0) {
    // Supporte secondes ou millisecondes
    tsMs = numeric > 1e12 ? numeric : numeric * 1000;
  } else {
    const parsed = Date.parse(trimmed);
    if (Number.isNaN(parsed)) return false;
    tsMs = parsed;
  }

  const ageSeconds = Math.abs(Date.now() - tsMs) / 1000;
  return ageSeconds <= MAX_TIMESTAMP_AGE_SECONDS;
}

function verifySignature(
  rawBody: string,
  signatureHeader: string | null,
  timestampHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader) return false;
  if (!isTimestampFresh(timestampHeader)) return false;

  const cleanedSig = signatureHeader.replace(/^sha256=/i, '').trim();
  const payloadToSign = timestampHeader ? `${timestampHeader.trim()}.${rawBody}` : rawBody;

  const expectedHex = createHmac('sha256', secret).update(payloadToSign).digest('hex');
  const expectedBase64 = createHmac('sha256', secret).update(payloadToSign).digest('base64');

  const candidates = [expectedHex, expectedBase64];

  for (const expected of candidates) {
    try {
      const a = Buffer.from(cleanedSig);
      const b = Buffer.from(expected);
      if (a.length === b.length && timingSafeEqual(a, b)) {
        return true;
      }
    } catch {
      // Essaie le format suivant
    }
  }

  return false;
}

export async function POST(req: Request) {
  try {
    const rawBody = await req.text();
    const webhookSecret = process.env.SASPAY_WEBHOOK_SECRET?.trim();

    if (webhookSecret) {
      const sig =
        req.headers.get('x-webhook-signature') ||
        req.headers.get('x-saspay-signature') ||
        req.headers.get('signature');
      const timestamp =
        req.headers.get('x-webhook-timestamp') ||
        req.headers.get('x-saspay-timestamp') ||
        req.headers.get('timestamp');

      if (!verifySignature(rawBody, sig, timestamp, webhookSecret)) {
        return NextResponse.json({ error: 'Signature invalide.' }, { status: 401 });
      }
    }

    const payload = JSON.parse(rawBody);
    const eventType = String(payload?.event || payload?.type || '').toLowerCase();
    const data = payload?.data ?? payload;

    const saspayId = data?.id ? String(data.id) : null;
    const internalTxId = data?.metadata?.transaction_id
      ? String(data.metadata.transaction_id)
      : null;
    const rawStatus = String(data?.status || '').toUpperCase();

    let nextStatus: 'COMPLETED' | 'FAILED' | null = null;

    if (
      eventType.includes('succeed') ||
      eventType.includes('complet') ||
      eventType.includes('paid') ||
      rawStatus === 'SUCCESS' ||
      rawStatus === 'SUCCEEDED' ||
      rawStatus === 'COMPLETED'
    ) {
      nextStatus = 'COMPLETED';
    } else if (
      eventType.includes('fail') ||
      eventType.includes('cancel') ||
      eventType.includes('expir') ||
      rawStatus === 'FAILED' ||
      rawStatus === 'CANCELLED' ||
      rawStatus === 'EXPIRED'
    ) {
      nextStatus = 'FAILED';
    }

    if (!nextStatus) {
      return NextResponse.json({ received: true, ignored: true });
    }

    const supabase = getSupabaseAdmin();

    if (internalTxId) {
      await supabase
        .from('donations')
        .update({
          status: nextStatus,
          ...(saspayId ? { saspay_reference: saspayId } : {}),
        })
        .eq('transaction_id', internalTxId);
    } else if (saspayId) {
      await supabase
        .from('donations')
        .update({ status: nextStatus })
        .eq('saspay_reference', saspayId);
    }

    return NextResponse.json({ received: true, status: nextStatus });
  } catch (err: unknown) {
    console.error('Erreur webhook SasPay:', err);
    return NextResponse.json({ error: 'Webhook invalide.' }, { status: 400 });
  }
}