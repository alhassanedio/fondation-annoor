'use client';

import React, { useState, useEffect } from 'react';
import {
  Heart,
  Share2,
  CheckCircle2,
  Package,
  Coins,
  Calendar,
  Phone,
  ArrowLeft,
  ShieldCheck,
  Truck,
  MapPin,
} from 'lucide-react';
import { supabase, Donation } from '@/lib/supabase';

const GOAL_AMOUNT = 500000;
const QUICK_AMOUNTS = [1000, 2000, 5000, 10000, 20000, 50000];
const NATURE_TAGS = [
  'Sacs de Riz',
  'Dattes',
  'Sucre / Lait / Thé',
  'Huile végétale',
  'Jus & Boissons',
  'Mignardises',
  'Packs d’eau',
];

const PROVIDERS = [
  { id: 'wave_ci', name: 'Wave', sub: 'Mobile Money CI', icon: '/icons/wave.jpg' },
  { id: 'orange_ci', name: 'Orange Money', sub: 'OTP #144*82# requis', icon: '/icons/orange.jpg' },
  { id: 'mtn_ci', name: 'MTN MoMo', sub: 'Mobile Money CI', icon: '/icons/mtn.jpg' },
  { id: 'moov_ci', name: 'Moov Money', sub: 'Mobile Money CI', icon: '/icons/moov.jpg' },
];

type PaymentFlowState = 'IDLE' | 'SUBMITTING' | 'WAITING_PHONE';

export default function FondationAnNoorPage() {
  const [view, setView] = useState<'campaign' | 'donate'>('campaign');
  const [donationTab, setDonationTab] = useState<'financial' | 'nature'>('financial');
  const [feedFilter, setFeedFilter] = useState<'all' | 'financial' | 'nature'>('all');

  const [donations, setDonations] = useState<Donation[]>([]);
  const [loading, setLoading] = useState(false);
  const [paymentFlowState, setPaymentFlowState] = useState<PaymentFlowState>('IDLE');
  const [pendingTxId, setPendingTxId] = useState<string | null>(null);
  const [paymentInstructions, setPaymentInstructions] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);

  // États formulaire Financier (saisie libre)
  const [amountInput, setAmountInput] = useState<string>('5000');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [donorName, setDonorName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [provider, setProvider] = useState('wave_ci');
  const [message, setMessage] = useState('');

  // États formulaire Don en Nature
  const [selectedItems, setSelectedItems] = useState<string[]>(['Dattes']);
  const [natureDetails, setNatureDetails] = useState('');
  const [logisticsMode, setLogisticsMode] = useState<'dropoff' | 'pickup'>('dropoff');

  const numericAmount = Number(amountInput) || 0;

  // Chargement initial + écoute Realtime Supabase
  useEffect(() => {
    fetchDonations();

    const params = new URLSearchParams(window.location.search);
    if (params.get('status') === 'success') {
      setSuccessBanner('BarakAllahu fikoum ! Votre contribution financière a bien été enregistrée.');
      window.history.replaceState({}, '', '/');
    }

    const channel = supabase
      .channel('realtime-donations')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'donations' },
        () => {
          fetchDonations();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  // Polling lorsque Softpay pousse directement sur le téléphone (sans payment_url)
  useEffect(() => {
    if (paymentFlowState !== 'WAITING_PHONE' || !pendingTxId) return;

    let attempts = 0;
    const maxAttempts = 40; // ~2 minutes (40 x 3s)

    const interval = setInterval(async () => {
      attempts += 1;
      try {
        const res = await fetch(
          `/api/donate/status?transaction_id=${encodeURIComponent(pendingTxId)}`,
          { cache: 'no-store' }
        );
        if (!res.ok) return;

        const data = await res.json();
        if (data.status === 'COMPLETED') {
          clearInterval(interval);
          setPaymentFlowState('IDLE');
          setPendingTxId(null);
          setOtp('');
          await fetchDonations();
          setSuccessBanner(
            'BarakAllahu fikoum ! Votre paiement Mobile Money a bien été confirmé.'
          );
          setView('campaign');
        } else if (data.status === 'FAILED') {
          clearInterval(interval);
          setPaymentFlowState('IDLE');
          setPendingTxId(null);
          alert('Le paiement a été refusé ou annulé sur votre téléphone.');
        } else if (attempts >= maxAttempts) {
          clearInterval(interval);
          setPaymentFlowState('IDLE');
          setPendingTxId(null);
          alert(
            'Délai de confirmation dépassé. Si vous avez validé sur votre téléphone, la liste sera mise à jour automatiquement.'
          );
        }
      } catch {
        // Ignorer une erreur réseau ponctuelle pendant le polling
      }
    }, 3000);

    return () => clearInterval(interval);
  }, [paymentFlowState, pendingTxId]);

  async function fetchDonations() {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL) return;
    const { data, error } = await supabase
      .from('donations')
      .select('*')
      .eq('status', 'COMPLETED')
      .order('created_at', { ascending: false });

    if (!error && data) {
      setDonations(data as Donation[]);
    }
  }

  const totalCollected = donations
    .filter((d) => d.type === 'financial')
    .reduce((sum, d) => sum + (d.amount || 0), 0);

  const progressPercent = Math.min(100, Math.round((totalCollected / GOAL_AMOUNT) * 100));

  const filteredDonations = donations.filter((d) =>
    feedFilter === 'all' ? true : d.type === feedFilter
  );

  const toggleNatureTag = (tag: string) => {
    setSelectedItems((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  // Soumission Don Financier (Softpay)
  const handleFinancialSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (numericAmount < 200) {
      alert('Veuillez saisir un montant valide (minimum 200 FCFA).');
      return;
    }
    if (!isAnonymous && !donorName.trim()) {
      alert('Veuillez renseigner votre nom ou cocher la contribution anonyme.');
      return;
    }
    if (!phone.trim()) {
      alert('Veuillez saisir votre numéro Mobile Money.');
      return;
    }
    if (provider === 'orange_ci' && !otp.trim()) {
      alert('Composez #144*82# sur votre téléphone et saisissez le code OTP reçu.');
      return;
    }

    setLoading(true);
    setPaymentFlowState('SUBMITTING');

    try {
      const res = await fetch('/api/donate/financial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: numericAmount,
          donorName: isAnonymous ? 'Anonyme' : donorName.trim(),
          isAnonymous,
          email,
          phone: phone.trim(),
          provider,
          otp: provider === 'orange_ci' ? otp.trim() : undefined,
          message,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        alert(data.error || 'Erreur lors de l’initialisation du paiement.');
        setPaymentFlowState('IDLE');
        return;
      }

      if (data.payment_url) {
        window.location.href = data.payment_url;
        return;
      }

      // Push direct sur le téléphone du donateur -> attente confirmation
      setPaymentInstructions(typeof data.instructions === 'string' ? data.instructions : null);
      setPendingTxId(data.transaction_id || null);
      setPaymentFlowState('WAITING_PHONE');
    } catch {
      alert('Impossible de contacter le serveur de paiement.');
      setPaymentFlowState('IDLE');
    } finally {
      setLoading(false);
    }
  };

  // Soumission Don en Nature
  const handleNatureSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!donorName.trim() || !phone.trim() || selectedItems.length === 0) {
      alert('Veuillez indiquer votre nom, téléphone et au moins un type de vivre.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/donate/nature', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          donorName: isAnonymous ? 'Anonyme' : donorName.trim(),
          isAnonymous,
          phone,
          natureItems: selectedItems,
          natureDetails,
          logisticsMode,
          message,
        }),
      });

      const data = await res.json();
      if (res.ok) {
        setSuccessBanner(
          'Votre promesse de don en nature a été enregistrée ! L’équipe Fondation An-Noor vous contactera rapidement.'
        );
        setView('campaign');
      } else {
        alert(data.error || 'Erreur lors de l’enregistrement.');
      }
    } catch {
      alert('Erreur réseau.');
    } finally {
      setLoading(false);
    }
  };

  const shareOnWhatsApp = () => {
    const text = encodeURIComponent(
      `🌙 Solidarité avec la *Fondation An-Noor* !\nParticipez à la collecte de repas, bouillie, thé, jus et mignardises (dons en nature jusqu'au 05 fév. 2027 & dons financiers jusqu'au 08 fév. 2027) :\n${window.location.href}`
    );
    window.open(`https://wa.me/?text=${text}`, '_blank');
  };

  const copyLink = () => {
    navigator.clipboard.writeText(window.location.href);
    alert('Lien de la cagnotte copié !');
  };

  return (
    <div className="min-h-screen bg-[#FAF8F5] text-slate-900 font-sans pb-16">
      {/* Barre supérieure */}
      <header className="sticky top-0 z-30 bg-[#0B1D3A] text-white px-4 py-3 shadow-md">
        <div className="max-w-lg mx-auto flex items-center justify-between">
          {view === 'donate' ? (
            <button
              onClick={() => {
                setPaymentFlowState('IDLE');
                setPendingTxId(null);
                setView('campaign');
              }}
              className="flex items-center gap-2 text-sm font-medium text-amber-300 hover:text-amber-200"
            >
              <ArrowLeft className="w-4 h-4" />
              Retour à la cagnotte
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#D99B26] animate-pulse" />
              <span className="font-bold tracking-wide text-sm uppercase">Fondation An-Noor</span>
            </div>
          )}
          <a
            href="tel:+2250759306264"
            className="text-xs bg-white/10 hover:bg-white/20 px-2.5 py-1 rounded-full flex items-center gap-1.5"
          >
            <Phone className="w-3 h-3 text-[#D99B26]" />
            <span>07 59 30 62 64</span>
          </a>
        </div>
      </header>

      <main className="max-w-lg mx-auto px-4 pt-5">
        {successBanner && (
          <div className="mb-4 p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-medium">{successBanner}</p>
            </div>
            <button onClick={() => setSuccessBanner(null)} className="text-xs text-emerald-700 underline">
              Fermer
            </button>
          </div>
        )}

        {view === 'campaign' ? (
          <div className="space-y-5">
            {/* Image de la Bannière de la Fondation en tête */}
            <div className="rounded-3xl overflow-hidden bg-white shadow-md border border-slate-200/80">
              <div className="relative w-full aspect-[16/9]">
                <img
                  src="/banniere-an-noor.jpg"
                  alt="Appel aux dons - Fondation An-Noor"
                  className="w-full h-full object-cover"
                />
              </div>

              {/* Description & Objectifs */}
              <div className="p-5 space-y-4">
                <div>
                  <h1 className="text-xl font-extrabold text-[#0B1D3A]">FONDATION AN-NOOR</h1>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Parrains, amis, parents, connaissances et membres de la fondation
                  </p>
                </div>

                <div className="bg-[#FAF8F5] rounded-2xl p-3.5 border border-slate-200/70 space-y-1.5 text-xs text-slate-700">
                  <p className="font-bold text-[#0B1D3A] uppercase tracking-wider text-[11px]">
                    Objectif de l&apos;opération
                  </p>
                  <p>• Distribuer des repas consistants pour la rupture du jeûne</p>
                  <p>• Distribuer de la bouillie, du thé, du jus et des mignardises</p>
                </div>

                {/* Échéances */}
                <div className="grid grid-cols-2 gap-3 text-xs pt-1">
                  <div className="flex items-start gap-2 bg-amber-50/70 p-3 rounded-xl border border-amber-200/60">
                    <Package className="w-4 h-4 text-[#D99B26] shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-[#0B1D3A]">Dons en nature</p>
                      <p className="text-slate-600">Jusqu&apos;au 05 Fév. 2027</p>
                    </div>
                  </div>
                  <div className="flex items-start gap-2 bg-[#0B1D3A]/5 p-3 rounded-xl border border-slate-200/80">
                    <Coins className="w-4 h-4 text-[#D99B26] shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-[#0B1D3A]">Dons financiers</p>
                      <p className="text-slate-600">Jusqu&apos;au 08 Fév. 2027</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Carte Progression Cagnotte */}
            <div className="bg-white rounded-3xl p-6 shadow-sm border border-slate-200/80 space-y-4">
              <div>
                <div className="text-3xl font-extrabold text-[#0B1D3A]">
                  {totalCollected.toLocaleString('fr-FR')} F CFA
                </div>
                <p className="text-sm text-slate-500 mt-0.5">
                  collectés sur <span className="font-semibold text-slate-700">500 000 F CFA</span>
                </p>
              </div>

              {/* Barre de progression */}
              <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#0B1D3A] to-[#D99B26] rounded-full transition-all duration-500"
                  style={{ width: `${Math.max(progressPercent, totalCollected > 0 ? 4 : 0)}%` }}
                />
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="font-bold text-[#0B1D3A]">{progressPercent}% atteint</span>
                <span className="text-slate-500">
                  {donations.length} contributeur{donations.length > 1 ? 's' : ''}
                </span>
              </div>

              <div className="flex items-center gap-2 text-xs font-medium text-amber-700 bg-amber-50 px-3 py-2 rounded-xl">
                <Calendar className="w-4 h-4 shrink-0" />
                <span>Clôture : 05 fév. 2027 (Nature) · 08 fév. 2027 (Financier)</span>
              </div>

              {/* Boutons d'action principaux */}
              <div className="grid grid-cols-1 gap-2.5 pt-1">
                <button
                  onClick={() => {
                    setDonationTab('financial');
                    setView('donate');
                  }}
                  className="w-full py-3.5 px-5 rounded-2xl bg-[#0B1D3A] hover:bg-[#132C54] text-white font-bold text-base shadow-md transition flex items-center justify-center gap-2"
                >
                  <Heart className="w-5 h-5 text-[#D99B26] fill-[#D99B26]" />
                  Je contribue (Financier)
                </button>

                <button
                  onClick={() => {
                    setDonationTab('nature');
                    setView('donate');
                  }}
                  className="w-full py-3 px-5 rounded-2xl bg-amber-50 hover:bg-amber-100 text-[#0B1D3A] border border-[#D99B26]/40 font-semibold text-sm transition flex items-center justify-center gap-2"
                >
                  <Package className="w-4 h-4 text-[#D99B26]" />
                  Déclarer un don en nature (Vivres & autres)
                </button>
              </div>

              {/* Partage */}
              <div className="pt-2 border-t border-slate-100 text-center space-y-2.5">
                <p className="text-xs text-slate-400 font-medium">Partager cette cagnotte</p>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    onClick={copyLink}
                    className="py-2.5 px-4 rounded-xl border border-slate-200 hover:bg-slate-50 text-sm font-medium text-slate-700 flex items-center justify-center gap-2"
                  >
                    <Share2 className="w-4 h-4" />
                    Partager
                  </button>
                  <button
                    onClick={shareOnWhatsApp}
                    className="py-2.5 px-4 rounded-xl border border-emerald-200 bg-emerald-50/60 hover:bg-emerald-50 text-sm font-semibold text-emerald-700 flex items-center justify-center gap-2"
                  >
                    WhatsApp
                  </button>
                </div>
              </div>
            </div>

            {/* Contacts directs */}
            <div className="bg-white rounded-2xl p-4 border border-slate-200/80 flex items-center justify-between text-xs text-slate-600">
              <span>Infoline & Dépôts directs :</span>
              <div className="font-bold text-[#0B1D3A]">07 59 30 62 64 · 07 02 77 32 44</div>
            </div>

            {/* Liste des contributeurs */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-bold text-base text-[#0B1D3A]">
                  Contributions ({filteredDonations.length})
                </h2>
                <div className="flex gap-1 bg-slate-200/60 p-1 rounded-xl text-xs">
                  {(['all', 'financial', 'nature'] as const).map((tab) => (
                    <button
                      key={tab}
                      onClick={() => setFeedFilter(tab)}
                      className={`px-2.5 py-1 rounded-lg font-medium transition ${
                        feedFilter === tab
                          ? 'bg-white text-[#0B1D3A] shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab === 'all' ? 'Tous' : tab === 'financial' ? 'Financier' : 'Nature'}
                    </button>
                  ))}
                </div>
              </div>

              {filteredDonations.length === 0 ? (
                <div className="bg-white rounded-2xl p-6 text-center border border-slate-200/80 text-sm text-slate-500">
                  Soyez parmi les premiers à soutenir l&apos;action de la Fondation An-Noor.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredDonations.map((don) => (
                    <div
                      key={don.id}
                      className="bg-white rounded-2xl p-4 border border-slate-200/80 flex items-start justify-between gap-3"
                    >
                      <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-full bg-[#0B1D3A]/10 text-[#0B1D3A] font-bold flex items-center justify-center shrink-0 text-sm">
                          {don.is_anonymous ? '?' : don.donor_name.charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <div className="font-semibold text-sm text-slate-900">
                            {don.is_anonymous ? 'Anonyme' : don.donor_name}
                          </div>
                          <div className="text-xs text-slate-400">
                            {new Date(don.created_at).toLocaleDateString('fr-FR', {
                              day: 'numeric',
                              month: 'short',
                            })}
                          </div>
                          {don.type === 'nature' && don.nature_items && (
                            <div className="flex flex-wrap gap-1 mt-1.5">
                              {don.nature_items.map((item) => (
                                <span
                                  key={item}
                                  className="text-[11px] bg-amber-50 text-amber-800 border border-amber-200 px-2 py-0.5 rounded-full"
                                >
                                  {item}
                                </span>
                              ))}
                            </div>
                          )}
                          {don.message && (
                            <p className="text-xs text-slate-600 mt-1.5 italic">&ldquo;{don.message}&rdquo;</p>
                          )}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        {don.type === 'financial' ? (
                          <span className="font-bold text-sm text-[#0B1D3A]">
                            {don.amount.toLocaleString('fr-FR')} F
                          </span>
                        ) : (
                          <span className="text-xs font-semibold text-amber-700 bg-amber-100 px-2.5 py-1 rounded-full">
                            Don Nature
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* VUE TUNNEL DE CONTRIBUTION (FINANCIER / NATURE) */
          <div className="space-y-4">
            <div>
              <h1 className="text-xl font-extrabold text-[#0B1D3A]">Faire une contribution</h1>
              <p className="text-xs text-slate-500">Fondation An-Noor · Opération Solidarité</p>
            </div>

            {/* Sélecteur d'onglet Financier vs Nature */}
            <div className="grid grid-cols-2 gap-2 bg-slate-200/70 p-1.5 rounded-2xl">
              <button
                type="button"
                onClick={() => setDonationTab('financial')}
                className={`py-2.5 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition ${
                  donationTab === 'financial'
                    ? 'bg-[#0B1D3A] text-white shadow'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Coins className="w-4 h-4 text-[#D99B26]" />
                Don Financier
              </button>
              <button
                type="button"
                onClick={() => setDonationTab('nature')}
                className={`py-2.5 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition ${
                  donationTab === 'nature'
                    ? 'bg-[#0B1D3A] text-white shadow'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Package className="w-4 h-4 text-[#D99B26]" />
                Don en Nature
              </button>
            </div>

            {donationTab === 'financial' ? (
              paymentFlowState === 'WAITING_PHONE' ? (
                <div className="bg-white rounded-3xl p-6 border border-amber-200 shadow-sm text-center space-y-3">
                  <div className="mx-auto h-12 w-12 animate-spin rounded-full border-4 border-[#D99B26] border-t-transparent" />
                  <h2 className="text-lg font-extrabold text-[#0B1D3A]">
                    Validez le paiement sur votre téléphone
                  </h2>
                  <p className="text-xs text-slate-600">
                    Une demande de{' '}
                    <span className="font-bold text-[#0B1D3A]">
                      {numericAmount.toLocaleString('fr-FR')} FCFA
                    </span>{' '}
                    a été envoyée au <span className="font-semibold">{phone}</span>.
                  </p>
                  {paymentInstructions && (
                    <p className="text-xs text-slate-700 bg-amber-50 border border-amber-200 rounded-xl p-3 whitespace-pre-line text-left">
                      {paymentInstructions}
                    </p>
                  )}
                  {pendingTxId && (
                    <p className="text-[11px] text-slate-400">Référence : {pendingTxId}</p>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPaymentFlowState('IDLE');
                      setPendingTxId(null);
                    }}
                    className="mt-2 text-xs font-semibold text-slate-600 underline hover:text-[#0B1D3A]"
                  >
                    Annuler ou modifier le numéro
                  </button>
                </div>
              ) : (
                <form onSubmit={handleFinancialSubmit} className="space-y-4">
                  {/* Montant libre + raccourcis */}
                  <div className="bg-white rounded-3xl p-5 border border-slate-200/80 space-y-4">
                    <label className="block text-sm font-bold text-slate-800">
                      Montant de la contribution * (min. 200 FCFA)
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        required
                        placeholder="Saisissez votre montant"
                        value={amountInput}
                        onChange={(e) => {
                          const onlyDigits = e.target.value.replace(/\D/g, '');
                          setAmountInput(onlyDigits);
                        }}
                        className="w-full text-2xl font-extrabold text-[#0B1D3A] border border-slate-300 rounded-2xl px-4 py-3.5 pr-16 focus:outline-none focus:border-[#0B1D3A]"
                      />
                      <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                        FCFA
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      {QUICK_AMOUNTS.map((val) => (
                        <button
                          type="button"
                          key={val}
                          onClick={() => setAmountInput(String(val))}
                          className={`py-2 rounded-xl text-sm font-semibold border transition ${
                            numericAmount === val
                              ? 'bg-[#0B1D3A] text-white border-[#0B1D3A]'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {val.toLocaleString('fr-FR')}
                        </button>
                      ))}
                    </div>

                    <label className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isAnonymous}
                        onChange={(e) => setIsAnonymous(e.target.checked)}
                        className="w-4 h-4 accent-[#0B1D3A]"
                      />
                      <span className="text-xs text-slate-700">
                        Contribuer de façon anonyme (votre nom ne sera pas affiché)
                      </span>
                    </label>

                    {!isAnonymous && (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Nom complet *
                        </label>
                        <input
                          type="text"
                          required={!isAnonymous}
                          placeholder="Votre nom"
                          value={donorName}
                          onChange={(e) => setDonorName(e.target.value)}
                          className="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Numéro Mobile Money *
                        </label>
                        <input
                          type="tel"
                          required
                          placeholder="+225 07 XX XX XX XX"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          className="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Email (optionnel)
                        </label>
                        <input
                          type="email"
                          placeholder="email@exemple.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          className="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Paiement sécurisé Mobile Money uniquement */}
                  <div className="bg-white rounded-3xl p-5 border border-slate-200/80 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-slate-800">Paiement sécurisé</span>
                      <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      {PROVIDERS.map((p) => (
                        <button
                          type="button"
                          key={p.id}
                          onClick={() => setProvider(p.id)}
                          className={`p-3.5 rounded-2xl border text-left transition flex flex-col items-center justify-center gap-1.5 ${
                            provider === p.id
                              ? 'border-[#0B1D3A] bg-[#0B1D3A]/5 ring-2 ring-[#0B1D3A]/20'
                              : 'border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <div className="w-12 h-12 rounded-xl overflow-hidden flex items-center justify-center bg-white border border-slate-100 shadow-xs">
                            <img
                              src={p.icon}
                              alt={p.name}
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="text-xs font-bold text-slate-900 mt-0.5">{p.name}</div>
                          <div className="text-[10px] text-slate-400">{p.sub}</div>
                        </button>
                      ))}
                    </div>

                    {provider === 'orange_ci' && (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 space-y-1.5">
                        <label className="block text-xs font-bold text-[#0B1D3A]">
                          Code OTP Orange Money *
                        </label>
                        <p className="text-[11px] text-slate-700">
                          Composez <span className="font-bold">#144*82#</span> sur votre téléphone
                          Orange puis saisissez le code reçu.
                        </p>
                        <input
                          type="text"
                          required
                          placeholder="Ex: 4829"
                          value={otp}
                          onChange={(e) => setOtp(e.target.value)}
                          className="w-full bg-white border border-amber-300 rounded-xl px-3.5 py-2 text-sm"
                        />
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1 mt-2">
                        Message de soutien (optionnel)
                      </label>
                      <textarea
                        rows={2}
                        placeholder="Un mot d'encouragement ou une invocation..."
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        className="w-full border border-slate-300 rounded-xl px-3.5 py-2 text-sm"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full py-3.5 rounded-2xl bg-[#0B1D3A] hover:bg-[#132C54] disabled:opacity-50 text-white font-bold text-base shadow-md transition"
                    >
                      {loading
                        ? 'Traitement en cours...'
                        : `Contribuer ${numericAmount.toLocaleString('fr-FR')} FCFA`}
                    </button>
                  </div>
                </form>
              )
            ) : (
              /* FORMULAIRE DON EN NATURE */
              <form onSubmit={handleNatureSubmit} className="bg-white rounded-3xl p-5 border border-slate-200/80 space-y-4">
                <div>
                  <label className="block text-sm font-bold text-slate-800 mb-2">
                    Que souhaitez-vous offrir ? *
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {NATURE_TAGS.map((tag) => {
                      const active = selectedItems.includes(tag);
                      return (
                        <button
                          type="button"
                          key={tag}
                          onClick={() => toggleNatureTag(tag)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                            active
                              ? 'bg-[#0B1D3A] text-white border-[#0B1D3A]'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {active ? '✓ ' : '+ '}
                          {tag}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Quantités / Détails précis
                  </label>
                  <input
                    type="text"
                    placeholder="Ex: 2 sacs de riz de 25kg, 3 cartons de dattes..."
                    value={natureDetails}
                    onChange={(e) => setNatureDetails(e.target.value)}
                    className="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Mode de remise (avant le 05 Février 2027)
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setLogisticsMode('dropoff')}
                      className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                        logisticsMode === 'dropoff'
                          ? 'border-[#0B1D3A] bg-[#0B1D3A]/5 text-[#0B1D3A]'
                          : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      <MapPin className="w-4 h-4 shrink-0 text-[#D99B26]" />
                      Je dépose le don
                    </button>
                    <button
                      type="button"
                      onClick={() => setLogisticsMode('pickup')}
                      className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                        logisticsMode === 'pickup'
                          ? 'border-[#0B1D3A] bg-[#0B1D3A]/5 text-[#0B1D3A]'
                          : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      <Truck className="w-4 h-4 shrink-0 text-[#D99B26]" />
                      À récupérer chez moi
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Votre nom complet *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Votre nom"
                    value={donorName}
                    onChange={(e) => setDonorName(e.target.value)}
                    className="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Numéro WhatsApp / Téléphone *
                  </label>
                  <input
                    type="tel"
                    required
                    placeholder="+225 07 XX XX XX XX"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3.5 rounded-2xl bg-[#D99B26] hover:bg-[#c58a1d] text-[#0B1D3A] font-extrabold text-base shadow-md transition"
                >
                  {loading ? 'Enregistrement...' : 'Enregistrer mon don en nature'}
                </button>
              </form>
            )}
          </div>
        )}
      </main>
    </div>
  );
}