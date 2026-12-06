import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';

const SASPAY_BASE_URL = 'https://api.saspay.me/api/v1';

const COMPLETED_STATUSES = new Set([
  'SUCCESS',
  'SUCCEEDED',
  'COMPLETED',
  'COMPLETE',
  'PAID',
]);

const FAILED_STATUSES = new Set([
  'FAILED',
  'FAIL',
  'CANCELLED',
  'CANCELED',
  'EXPIRED',
  'DECLINED',
  'REJECTED',
]);

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const transactionId = searchParams.get('transaction_id')?.trim();

    if (!transactionId) {
      return NextResponse.json({ error: 'transaction_id manquant.' }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: donation, error } = await supabase
      .from('donations')
      .select('transaction_id, status, saspay_reference, amount, provider')
      .eq('transaction_id', transactionId)
      .single();

    if (error || !donation) {
      return NextResponse.json(
        { error: error?.message || 'Transaction introuvable.' },
        { status: error ? 500 : 404 }
      );
    }

    if (donation.status === 'COMPLETED' || donation.status === 'FAILED') {
      return NextResponse.json({
        transaction_id: donation.transaction_id,
        status: donation.status,
      });
    }

    const saspayApiKey = process.env.SASPAY_API_KEY?.trim();
    const referenceToVerify = donation.saspay_reference?.trim() || donation.transaction_id;

    if (saspayApiKey && referenceToVerify) {
      try {
        const verifyRes = await fetch(
          `${SASPAY_BASE_URL}/payments/${encodeURIComponent(referenceToVerify)}/verify/`,
          {
            headers: {
              Authorization: `Bearer ${saspayApiKey}`,
              'Content-Type': 'application/json',
            },
            cache: 'no-store',
          }
        );

        if (verifyRes.ok) {
          const verifyJson = await verifyRes.json();
          const paymentData = verifyJson?.data ?? verifyJson;
          const remoteStatus = String(
            paymentData?.status || paymentData?.payment_status || paymentData?.state || ''
          )
            .toUpperCase()
            .trim();
          const remoteSaspayId = paymentData?.id ? String(paymentData.id) : null;

          if (COMPLETED_STATUSES.has(remoteStatus)) {
            await supabase
              .from('donations')
              .update({
                status: 'COMPLETED',
                ...(remoteSaspayId && !donation.saspay_reference
                  ? { saspay_reference: remoteSaspayId }
                  : {}),
              })
              .eq('transaction_id', transactionId);

            return NextResponse.json({
              transaction_id: transactionId,
              status: 'COMPLETED',
            });
          }

          if (FAILED_STATUSES.has(remoteStatus)) {
            await supabase
              .from('donations')
              .update({
                status: 'FAILED',
                ...(remoteSaspayId && !donation.saspay_reference
                  ? { saspay_reference: remoteSaspayId }
                  : {}),
              })
              .eq('transaction_id', transactionId);

            return NextResponse.json({
              transaction_id: transactionId,
              status: 'FAILED',
            });
          }
        }
      } catch (err) {
        console.error('Erreur vérification SasPay:', err);
      }
    }

    return NextResponse.json({
      transaction_id: donation.transaction_id,
      status: donation.status,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erreur serveur inattendue.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}