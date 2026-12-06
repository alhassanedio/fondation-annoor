import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabase';

const SASPAY_BASE_URL = 'https://api.saspay.me/api/v1';
const DEFAULT_APP_URL = 'https://fondation-annoor.vercel.app';

const VALID_CI_NETWORKS = new Set(['moov_ci', 'mtn_ci', 'orange_ci', 'wave_ci']);

function normalizePhone(rawPhone: unknown): string | undefined {
  if (typeof rawPhone !== 'string') return undefined;
  const cleaned = rawPhone.replace(/[^\d+]/g, '').trim();
  if (!cleaned) return undefined;

  if (cleaned.startsWith('+')) {
    return cleaned;
  }
  if (cleaned.startsWith('225') && cleaned.length >= 11) {
    return `+${cleaned}`;
  }
  if (cleaned.length === 10 && cleaned.startsWith('0')) {
    return `+225${cleaned}`;
  }
  return cleaned;
}

function resolveNetworkCode(rawProvider: unknown): string {
  const p = String(rawProvider || '').toLowerCase().trim();
  if (VALID_CI_NETWORKS.has(p)) return p;

  switch (p) {
    case 'wave':
      return 'wave_ci';
    case 'orange':
    case 'om':
      return 'orange_ci';
    case 'mtn':
      return 'mtn_ci';
    case 'moov':
      return 'moov_ci';
    default:
      return 'wave_ci';
  }
}

// Réseaux où le client DOIT être redirigé vers une page de paiement (pas de push USSD).
const REDIRECT_NETWORKS = new Set(['wave_ci']);

const URL_FIELD_CANDIDATES = [
  'checkout_url',
  'payment_url',
  'redirect_url',
  'wave_launch_url',
  'launch_url',
  'deeplink',
  'deep_link',
  'url',
  'link',
];

// Cherche le lien de paiement où que SasPay l'ait placé dans sa réponse.
function findPaymentUrl(root: unknown): string | undefined {
  const objectsToScan: Record<string, any>[] = [];
  if (root && typeof root === 'object') {
    const r = root as Record<string, any>;
    objectsToScan.push(r);
    if (r.data && typeof r.data === 'object') objectsToScan.push(r.data);
    for (const nested of ['payment', 'checkout', 'next_action', 'instructions']) {
      if (r.data?.[nested] && typeof r.data[nested] === 'object') objectsToScan.push(r.data[nested]);
      if (r[nested] && typeof r[nested] === 'object') objectsToScan.push(r[nested]);
    }
  }

  for (const obj of objectsToScan) {
    for (const field of URL_FIELD_CANDIDATES) {
      const v = obj[field];
      if (typeof v === 'string' && /^(https?:\/\/|wave:\/\/)/i.test(v.trim())) {
        return v.trim();
      }
    }
  }

  // Dernier recours : un lien écrit dans le texte des instructions.
  for (const obj of objectsToScan) {
    const instr = obj.instructions;
    if (typeof instr === 'string') {
      const m = instr.match(/(https?:\/\/[^\s"'<>]+|wave:\/\/[^\s"'<>]+)/i);
      if (m) return m[1];
    }
  }
  return undefined;
}

function extractInstructions(root: unknown): string | null {
  if (!root || typeof root !== 'object') return null;
  const r = root as Record<string, any>;
  const instr = r.data?.instructions ?? r.instructions;
  if (typeof instr === 'string' && instr.trim()) return instr.trim();
  if (Array.isArray(instr)) return instr.filter((x) => typeof x === 'string').join('\n') || null;
  return null;
}

function splitName(fullName: string): { first_name: string; last_name: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first_name: 'Donateur', last_name: 'An-Noor' };
  if (parts.length === 1) return { first_name: parts[0], last_name: 'Donateur' };
  return {
    first_name: parts[0],
    last_name: parts.slice(1).join(' '),
  };
}

function resolveCleanAppUrl(): string {
  const raw = (process.env.NEXT_PUBLIC_APP_URL || '').trim();
  if (!raw) return DEFAULT_APP_URL;

  const mdMatch = raw.match(/\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/);
  const urlMatch = mdMatch ? [mdMatch[1]] : raw.match(/https?:\/\/[^\s\]()"\']+/g);

  if (!urlMatch || urlMatch.length === 0) return DEFAULT_APP_URL;

  const candidate = urlMatch[urlMatch.length - 1].replace(/\/+$/, '');
  if (!candidate || candidate.includes('localhost') || candidate.includes('127.0.0.1')) {
    return DEFAULT_APP_URL;
  }

  return candidate;
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { amount, donorName, isAnonymous, email, phone, provider, message, otp } = body;

    const numericAmount = Number(amount);
    if (!amount || Number.isNaN(numericAmount) || numericAmount < 200) {
      return NextResponse.json(
        { error: 'Montant invalide (minimum 200 FCFA).' },
        { status: 400 }
      );
    }

    const intAmount = Math.round(numericAmount);
    const formattedAmount = intAmount.toFixed(2);
    const supabase = getSupabaseAdmin();
    const transactionId = `ANNOOR-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const idempotencyKey = randomUUID();

    const saspayApiKey = process.env.SASPAY_API_KEY?.trim();
    const hasSasPay = Boolean(saspayApiKey);
    const resolvedDonorName = isAnonymous ? 'Anonyme' : donorName?.trim() || 'Donateur An-Noor';
    const normalizedPhone = normalizePhone(phone);
    const networkCode = resolveNetworkCode(provider);

    const { error: dbError } = await supabase.from('donations').insert([
      {
        transaction_id: transactionId,
        type: 'financial',
        donor_name: resolvedDonorName,
        is_anonymous: Boolean(isAnonymous),
        email: email?.trim() || null,
        phone: normalizedPhone || phone?.trim() || null,
        amount: intAmount,
        provider: networkCode,
        message: message?.trim() || null,
        status: hasSasPay ? 'PENDING' : 'COMPLETED',
      },
    ]);

    if (dbError) {
      return NextResponse.json(
        { error: `Erreur base de données : ${dbError.message}` },
        { status: 500 }
      );
    }

    if (!hasSasPay) {
      return NextResponse.json({
        payment_url: '/?status=success',
        transaction_id: transactionId,
        mode: 'simulation',
      });
    }

    if (!normalizedPhone) {
      await supabase
        .from('donations')
        .update({ status: 'FAILED' })
        .eq('transaction_id', transactionId);

      return NextResponse.json(
        { error: 'Un numéro de téléphone valide est requis pour le paiement mobile.' },
        { status: 400 }
      );
    }

    if (networkCode === 'orange_ci' && (!otp || !String(otp).trim())) {
      await supabase
        .from('donations')
        .update({ status: 'FAILED' })
        .eq('transaction_id', transactionId);

      return NextResponse.json(
        { error: 'Pour Orange Money CI, composez #144*82# puis saisissez le code OTP.' },
        { status: 400 }
      );
    }

    const { first_name, last_name } = splitName(resolvedDonorName);
    const appUrl = resolveCleanAppUrl();

    const softpayPayload: Record<string, unknown> = {
      amount: formattedAmount,
      currency: 'XOF',
      country: 'CI',
      network: networkCode,
      return_url: `${appUrl}/?status=success`,
      description: `Don Fondation An-Noor (${transactionId})`,
      customer: {
        email: email?.trim() || 'donateur@fondation-annoor.org',
        first_name,
        last_name,
        phone: normalizedPhone,
      },
      metadata: {
        transaction_id: transactionId,
        is_anonymous: Boolean(isAnonymous),
      },
    };

    if (typeof otp === 'string' && otp.trim()) {
      softpayPayload.otp = otp.trim();
    }

    const saspayRes = await fetch(`${SASPAY_BASE_URL}/payments/softpay/`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${saspayApiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(softpayPayload),
    });

    const rawText = await saspayRes.text();
    let saspayJson: unknown = null;
    try {
      saspayJson = rawText ? JSON.parse(rawText) : null;
    } catch {
      saspayJson = { raw: rawText };
    }

    if (!saspayRes.ok) {
      const parsedObj =
        typeof saspayJson === 'object' && saspayJson !== null
          ? (saspayJson as Record<string, any>)
          : null;

      const apiMessage =
        parsedObj?.error?.message ||
        parsedObj?.message ||
        parsedObj?.detail ||
        `Erreur SasPay (${saspayRes.status})`;

      console.error(
        'SasPay softpay error:',
        JSON.stringify({
          status: saspayRes.status,
          softpayPayload,
          saspayJson,
        })
      );

      await supabase
        .from('donations')
        .update({ status: 'FAILED' })
        .eq('transaction_id', transactionId);

      return NextResponse.json(
        {
          error: apiMessage,
          code: saspayRes.status,
          saspay_error: saspayJson,
        },
        { status: saspayRes.status >= 400 && saspayRes.status < 600 ? saspayRes.status : 502 }
      );
    }

    const rootObj =
      typeof saspayJson === 'object' && saspayJson !== null
        ? (saspayJson as Record<string, any>)
        : {};
    const paymentData = rootObj?.data ?? rootObj;
    const checkoutUrl = findPaymentUrl(rootObj);
    const instructions = extractInstructions(rootObj);
    const saspayPaymentId: string | undefined = paymentData?.id;
    const remoteStatus = String(paymentData?.status || 'PENDING').toUpperCase();

    // Trace complète de la réponse SasPay (sans la clé API) pour diagnostiquer.
    console.log(
      'SasPay softpay response:',
      JSON.stringify({ network: networkCode, status: saspayRes.status, saspayJson })
    );

    if (saspayPaymentId) {
      await supabase
        .from('donations')
        .update({ saspay_reference: String(saspayPaymentId) })
        .eq('transaction_id', transactionId);
    }

    // SasPay a refusé tout de suite malgré une réponse HTTP OK.
    if (remoteStatus === 'FAILED' || remoteStatus === 'CANCELLED') {
      await supabase
        .from('donations')
        .update({ status: 'FAILED' })
        .eq('transaction_id', transactionId);

      return NextResponse.json(
        {
          error:
            paymentData?.message ||
            'Le paiement a été refusé par l’opérateur. Vérifiez le numéro et réessayez.',
        },
        { status: 402 }
      );
    }

    // Wave n'envoie jamais de demande sur le téléphone : sans lien, le client ne peut pas payer.
    // On ne laisse donc pas le site afficher « validez sur votre téléphone ».
    if (REDIRECT_NETWORKS.has(networkCode) && !checkoutUrl) {
      console.error(
        'SasPay: aucun lien de paiement renvoyé pour un réseau à redirection',
        JSON.stringify({ network: networkCode, saspayJson })
      );

      await supabase
        .from('donations')
        .update({ status: 'FAILED' })
        .eq('transaction_id', transactionId);

      return NextResponse.json(
        {
          error:
            'Le lien de paiement Wave n’a pas pu être généré. Réessayez dans un instant ou choisissez un autre moyen de paiement.',
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      payment_url: checkoutUrl || null,
      transaction_id: transactionId,
      payment_id: saspayPaymentId ?? null,
      status: remoteStatus,
      instructions,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erreur serveur inattendue.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}