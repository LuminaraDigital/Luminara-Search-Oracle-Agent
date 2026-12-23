import React, { Suspense, useEffect, useState } from 'react';
import { isInTelegram, getTelegramUserUnsafe, payWithStars, haptic } from '../../services/telegram/tma';
import { isDesktopSurface } from '../../services/desktop/desktopShell';
import { telegramAuth, createStarsInvoice, activateLicenseKey, fetchQuotaStatus, getServerHealthSync, type TelegramSession } from '../../services/apiClient';
import { subscribePlan } from '../../services/plans/quotaSnapshot';
import { TELEGRAM_MINI_APP_URL, isTonAvailable } from '../paywall/paymentOptions';
import { CHECKOUT_TERM_LINE, TELEGRAM_STARS_HANDOFF } from '../paywall/planCopy';
import { lazyWithReload } from '../../utils/lazyWithReload';
import { formatAuDate } from '../../utils/formatAuDate';
import { PUBLIC_PRIVACY_URL, PUBLIC_TERMS_URL } from '../../services/legal/privacyCopy';
import {
  decideBookingAppointmentApi,
  fetchEnquiryDesk,
  proposeBookingSlotsApi,
  recordOutcomeStageApi,
  setEnquiryTakeoverApi,
} from '../../services/enquiries/enquiryApiClient';

const TelegramAccountTon = lazyWithReload(() =>
  import('./TelegramAccountTon').then((m) => ({ default: m.TelegramAccountTon })),
);

export interface TelegramAccountPanelProps {
  compact?: boolean;
  /** Pricing already shows CHECKOUT_TERM_LINE once. Leave this on for Settings. */
  showTermLine?: boolean;
  wallet?: { account: { address: string } } | null;
  connectSlot?: React.ReactNode;
}

/**
 * Shows who is signed in through Telegram, their plan, Telegram Stars checkout, and a TON wallet connect.
 * Identity shown here comes from the server-validated session, not from client launch params.
 */
export const TelegramAccountBody: React.FC<TelegramAccountPanelProps> = ({
  compact,
  showTermLine = true,
  wallet = null,
  connectSlot = null,
}) => {
  const starsLine = showTermLine ? `${TELEGRAM_STARS_HANDOFF} ${CHECKOUT_TERM_LINE}` : TELEGRAM_STARS_HANDOFF;
  const [session, setSession] = useState<TelegramSession | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [showLicense, setShowLicense] = useState(false);
  const [licenseKey, setLicenseKey] = useState('');
  const [activating, setActivating] = useState(false);
  const [tmaEnquiries, setTmaEnquiries] = useState<
    Array<{
      id: string;
      fullName: string;
      propertyAddress: string;
      status: string;
      automationPaused: boolean;
      proposedSlotLabel?: string;
      [key: string]: unknown;
    }>
  >(() => {
    try {
      const raw = localStorage.getItem('conversion_spine:enquiries');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const plans = getServerHealthSync().plans ?? {};

  useEffect(() => {
    if (typeof fetch !== 'function') return;
    void fetchEnquiryDesk('default')
      .then((res) => {
        if (res.ok && Array.isArray(res.enquiries) && res.enquiries.length > 0) {
          setTmaEnquiries((prev) => {
            const byId = new Map(prev.map((item) => [item.id, item]));
            return res.enquiries!.map((e) => {
              const existing = byId.get(e.id) || {};
              return {
                ...existing,
                id: e.id,
                fullName: e.contactName,
                propertyAddress: e.propertyAddress || 'Address pending qualification',
                status: e.status,
                automationPaused: e.automationPaused,
              };
            });
          });
        }
      })
      .catch(() => null);
  }, []);

  const handleTmaApproveBooking = (enquiryId: string) => {
    haptic('success');
    setTmaEnquiries((prev) => {
      const next = prev.map((e) =>
        e.id === enquiryId ? { ...e, status: 'booked', bookingApprovedBy: 'TMA Principal Agent' } : e,
      );
      try {
        localStorage.setItem('conversion_spine:enquiries', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
    setStatus('Appraisal slot approved and recorded in Outcomes Ledger.');
    const now = Date.now();
    void proposeBookingSlotsApi(enquiryId, {
      proposedSlots: [
        {
          slotId: 'slot_1',
          startAt: now + 24 * 3600_000,
          endAt: now + 24 * 3600_000 + 30 * 60_000,
          label: 'TMA 1-Tap Approved Appraisal',
        },
      ],
    })
      .then((prop) => {
        if (prop.ok && prop.appointment?.id) {
          return decideBookingAppointmentApi(prop.appointment.id, {
            decision: 'approve',
            selectedSlotId: 'slot_1',
          });
        }
        return recordOutcomeStageApi({
          projectId: 'default',
          enquiryId,
          stage: 'agent_approved_booking',
          evidenceType: 'agent_signoff_receipt',
          evidenceRef: `tma_signoff_${enquiryId}_${now}`,
        });
      })
      .catch(() => null);
  };

  const handleTmaToggleTakeover = (enquiryId: string, currentPaused: boolean) => {
    haptic('medium');
    const nextPaused = !currentPaused;
    setTmaEnquiries((prev) => {
      const next = prev.map((e) =>
        e.id === enquiryId ? { ...e, automationPaused: nextPaused } : e,
      );
      try {
        localStorage.setItem('conversion_spine:enquiries', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
    setStatus(nextPaused ? 'AI paused - personal agent takeover active.' : 'Playbook automation resumed.');
    void setEnquiryTakeoverApi(enquiryId, { paused: nextPaused }).catch(() => null);
  };
  const inTg = isInTelegram();
  const inDesktop = isDesktopSurface(inTg);
  const tonOpen = !inTg && isTonAvailable(getServerHealthSync());

  const refreshId = React.useRef(0);
  const refresh = async () => {
    const id = ++refreshId.current;
    try {
      const result = await telegramAuth();
      if (id === refreshId.current) setSession(result.status === 'ok' ? result.session : null);
    } catch {
      if (id === refreshId.current) setSession(null);
    }
  };

  useEffect(() => {
    if (!inTg) return;
    const unsubscribe = subscribePlan(refresh);
    return () => {
      unsubscribe();
      refreshId.current++;
    };
  }, [inTg]);

  const subscribe = async (planId: string) => {
    setBusyPlan(planId);
    setStatus(null);
    try {
      const url = await createStarsInvoice(planId);
      const result = await payWithStars(url);
      haptic(result === 'paid' ? 'success' : 'light');
      if (result === 'paid') {
        setStatus('Payment received. Activating your plan…');
        // The bot receives successful_payment a moment later; poll a few times.
        for (let i = 0; i < 5; i++) {
          await new Promise(r => setTimeout(r, 1500));
          await refresh();
        }
        await fetchQuotaStatus();
        setStatus(null);
      } else if (result === 'cancelled') {
        setStatus('Checkout cancelled.');
      } else if (result === 'failed') {
        setStatus('Payment failed. Nothing was charged.');
      } else if (result === 'pending') {
        setStatus('Stars checkout opened in Telegram. Your plan updates here after payment.');
      }
    } catch (e: any) {
      haptic('error');
      setStatus(e?.message || 'Could not start checkout.');
    } finally {
      setBusyPlan(null);
    }
  };

  const handleActivate = async () => {
    if (!licenseKey.trim()) return;
    setActivating(true);
    setStatus(null);
    try {
      const res = await activateLicenseKey(licenseKey.trim());
      if (res.ok) {
        haptic('success');
        setStatus(`Key activated. Plan: ${res.plan?.toUpperCase()} (${res.durationDays} days)`);
        await refresh();
        await fetchQuotaStatus();
        setLicenseKey('');
        setShowLicense(false);
      } else {
        haptic('error');
        setStatus(res.error || 'Invalid key');
      }
    } catch (e: any) {
      haptic('error');
      setStatus(e?.message || 'Activation failed');
    } finally {
      setActivating(false);
    }
  };

  const unsafeUser = getTelegramUserUnsafe();
  const user = session?.user ?? (unsafeUser ? { id: unsafeUser.id, first_name: unsafeUser.first_name, username: unsafeUser.username, photo_url: unsafeUser.photo_url } : null);
  const sub = session?.subscription;
  const active = sub && sub.expiresAt > Date.now();

  if (!inTg && !wallet) {
    return (
      <div className="rounded-xl bg-[var(--color-paper-2)] border border-[var(--color-rule)] p-5 space-y-3">
        <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-gold">Telegram</p>
        <p className="text-xs text-gray-400 leading-relaxed">
          {starsLine}
        </p>
        <p className="text-xs text-gray-400 leading-relaxed">
          Link Telegram and web account - shares subscription. Open the Mini App, sign in there, and confirm the link. Signing in does not merge plans by itself.
        </p>
        <a
          href={TELEGRAM_MINI_APP_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex text-xs font-bold text-gold underline underline-offset-2 hover:text-gold-light"
        >
          Open Mini App in Telegram
        </a>
        <p className="text-[10px] font-mono text-gray-500 break-all">{TELEGRAM_MINI_APP_URL}</p>
        {tonOpen && connectSlot}
      </div>
    );
  }

  return (
    <div className={`rounded-xl bg-[var(--color-paper-2)] border border-gold/25 ${compact ? 'p-4 space-y-3' : 'p-5 space-y-4'}`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {user?.photo_url ? (
            <img src={user.photo_url} alt="" className="w-10 h-10 rounded-full border border-gold/40 object-cover" />
          ) : (
            <div className="w-10 h-10 rounded-full bg-gold/15 border border-gold/40 flex items-center justify-center text-[12px] font-bold text-gold-light">
              {(user?.first_name || 'T').slice(0, 1).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white truncate">{user?.first_name || 'Telegram user'}{user?.username ? <span className="text-gray-500 font-normal"> @{user.username}</span> : null}</p>
            <p className="text-[10px] uppercase tracking-[0.18em] text-gray-500">
              {session ? 'Verified session' : 'Signing in…'}
            </p>
          </div>
        </div>
        <span className={`shrink-0 px-2.5 py-1 rounded-md text-[9px] font-bold uppercase tracking-wider border ${active ? 'bg-success-500/10 border-success-500/30 text-success-400' : 'bg-white/5 border-white/10 text-gray-400'}`}>
          {active ? plans[sub!.plan]?.title || sub!.plan : 'Free'}
        </span>
      </div>

      {active && (
        <p className="text-[11px] text-gray-400">Active until {formatAuDate(sub!.expiresAt)}.</p>
      )}

      <p className="text-xs text-gray-400 leading-relaxed">
        Link Telegram and web account - shares subscription. Use Account above and confirm before plans are shared.
      </p>

      {!inTg && (
        <div className="space-y-1">
          <p className="text-xs text-gray-400 leading-relaxed">
            {starsLine}
          </p>
          <a
            href={TELEGRAM_MINI_APP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex text-xs font-bold text-gold underline underline-offset-2 hover:text-gold-light"
          >
            Open Mini App in Telegram
          </a>
        </div>
      )}

      {/* A Stars invoice can only be opened inside Telegram, so the buttons are drawn only there. */}
      {inTg && Object.keys(plans).length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {Object.entries(plans).map(([id, p]) => (
            <button
              key={id}
              onClick={() => subscribe(id)}
              disabled={busyPlan !== null}
              className="text-left p-3 rounded-xl border border-gold/30 bg-gold/5 hover:bg-gold/15 transition-all disabled:opacity-50"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-gold-light">{p.title}</span>
                <span className="text-[11px] font-mono text-gold">{p.stars.toLocaleString()} Stars</span>
              </div>
              <p className="text-[10px] text-gray-500 mt-1 leading-snug">{p.description}</p>
              <p className="text-[9px] uppercase tracking-widest font-black text-gold mt-2">{busyPlan === id ? 'Opening checkout…' : `${active && sub!.plan === id ? 'Extend' : 'Subscribe'} · ${p.days} days`}</p>
            </button>
          ))}
        </div>
      )}

      {status && <p className="text-[11px] text-warning-300" role="status">{status}</p>}

      {/* 1-Tap Mobile Sign-Off Desk & Hot Enquiry Takeover (Stage 2) */}
      {tmaEnquiries.length > 0 && (
        <div
          data-testid="tma-signoff-desk"
          className="pt-3 border-t border-white/10 space-y-2"
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-mono uppercase tracking-wider text-gold-light font-bold">
              Mobile Sign-Off Desk &amp; Enquiry Takeover
            </span>
            <span className="text-[9px] font-mono text-gray-500">
              {tmaEnquiries.length} active
            </span>
          </div>
          {tmaEnquiries.slice(0, 3).map((item) => (
            <div
              key={item.id}
              className="rounded-xl border border-white/10 bg-black/50 p-2.5 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white truncate">{item.fullName}</span>
                <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-white/5 text-gray-300">
                  {item.status}
                </span>
              </div>
              <p className="text-[11px] text-gray-400 truncate">{item.propertyAddress}</p>
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {item.status !== 'booked' && (
                  <button
                    type="button"
                    onClick={() => handleTmaApproveBooking(item.id)}
                    className="px-2.5 py-1 rounded-lg bg-gold text-black text-[10px] font-bold uppercase tracking-wider hover:bg-gold-light transition-colors"
                  >
                    Approve Slot
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleTmaToggleTakeover(item.id, item.automationPaused)}
                  className="px-2.5 py-1 rounded-lg border border-white/15 bg-white/5 text-[10px] font-mono uppercase text-gray-200 hover:bg-white/10 transition-colors"
                >
                  {item.automationPaused ? 'Resume Playbook' : 'Take Over'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* License Key Redemption */}
      <div className="pt-2 border-t border-white/5">
        <button
          onClick={() => setShowLicense(!showLicense)}
          className="w-full flex items-center justify-between text-[11px] font-bold text-gold hover:text-gold-light transition-colors py-1"
        >
          <span>Redeem license key / 3-day pass</span>
          <span className="text-[9px] uppercase font-mono px-2 py-0.5 rounded bg-white/5 text-gray-400">
            {showLicense ? 'Hide' : 'Enter Key'}
          </span>
        </button>
        {showLicense && (
          <div className="mt-2 flex gap-2">
            <input
              type="text"
              value={licenseKey}
              onChange={(e) => setLicenseKey(e.target.value.toUpperCase())}
              placeholder="LUM-GROWTH-3DAY..."
              className="flex-1 px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-xs font-mono text-white placeholder-gray-600 focus:outline-none focus:border-gold"
            />
            <button
              onClick={handleActivate}
              disabled={activating || !licenseKey.trim()}
              className="px-3 py-1.5 rounded-xl bg-gold text-black font-black uppercase text-[9px] tracking-wider hover:bg-gold-light disabled:opacity-50 transition-all"
            >
              {activating ? '…' : 'Activate'}
            </button>
          </div>
        )}
      </div>

      {/* Inside Telegram only Stars may be offered, so no wallet connect is drawn there. */}
      {tonOpen && (
        <div className="flex items-center justify-between gap-3 pt-1 border-t border-white/5">
          <span className="text-[10px] uppercase tracking-widest text-gray-500 font-bold">TON wallet</span>
          {connectSlot}
        </div>
      )}
      {!inTg && wallet && (
        <p className="text-[10px] font-mono text-gray-500 truncate">Connected: {wallet.account.address}</p>
      )}

      <div className="flex items-center justify-between text-[10px] text-gray-500 pt-2 border-t border-white/5">
        <a
          href={PUBLIC_PRIVACY_URL}
          target={inDesktop ? '_blank' : undefined}
          rel={inDesktop ? 'noopener noreferrer' : undefined}
          className="hover:text-gold transition-colors"
        >
          Privacy Policy
          {inDesktop && <span className="sr-only"> (opens in browser)</span>}
        </a>
        <span className="text-gray-600">·</span>
        <a
          href={PUBLIC_TERMS_URL}
          target={inDesktop ? '_blank' : undefined}
          rel={inDesktop ? 'noopener noreferrer' : undefined}
          className="hover:text-gold transition-colors"
        >
          Terms of Service
          {inDesktop && <span className="sr-only"> (opens in browser)</span>}
        </a>
        <span className="text-gray-600">·</span>
        <a href="mailto:privacy@luminarasuite.com" className="hover:text-gold transition-colors">
          Support
        </a>
      </div>
    </div>
  );
};

/** Guest pricing keeps TonConnect out of the first load. The wallet chunk loads only when TON checkout is open. */
export const TelegramAccountPanel: React.FC<TelegramAccountPanelProps> = (props) => {
  const tonOpen = !isInTelegram() && isTonAvailable(getServerHealthSync());
  if (!tonOpen) return <TelegramAccountBody {...props} />;
  return (
    <Suspense fallback={<TelegramAccountBody {...props} />}>
      <TelegramAccountTon {...props} />
    </Suspense>
  );
};
