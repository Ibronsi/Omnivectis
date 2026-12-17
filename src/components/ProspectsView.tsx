import React, { useState, useEffect, useMemo } from 'react';
import {
  Search,
  Building2,
  ExternalLink,
  Send,
  Trash2,
  Loader2,
  CheckCircle2,
  Download,
  Globe,
  AlertTriangle,
  Rocket,
  Save,
  Copy,
  Sparkles,
  FileCheck2,
  MapPin,
} from 'lucide-react';
import {
  CountryCode,
  ProspectSignalType,
  ProspectStatus,
  RealProspect,
  SavedBlueprintRecord,
  StrictOpportunity,
} from '../types/market';
import { GEO_PROFILES } from '../data/geoProfiles';
import { subscribeLiveEvent } from '../utils/liveStream';
import { ActiveTab } from './Header';
import {
  parseJsonResponse,
  safeCopyToClipboard,
  isSafeExternalUrl,
  triggerBlobDownload,
} from '../utils/api';

interface ProspectsViewProps {
  countryCode: CountryCode;
  initialOfferTitle?: string;
  initialOfferDescription?: string;
  initialOfferNonce?: number;
  onNavigateTab?: (tab: ActiveTab) => void;
  onOpenLaunchpadForOffer?: (title: string) => void;
}

const DEFAULT_ZONE_BY_COUNTRY: Record<CountryCode, string> = {
  NER: 'Niamey, Niger',
  SEN: 'Dakar, Sénégal',
  CIV: "Abidjan, Côte d'Ivoire",
  FRA: 'Paris / Île-de-France, France',
  USA: 'New York / Austin, USA',
};

const SIGNAL_TYPE_LABELS: Record<ProspectSignalType, string> = {
  appel_offres: 'Appel d’offres / Marché',
  recrutement: 'Recrutement / Nouveau pôle',
  expansion: 'Expansion / Projet lancé',
  publication: 'Publication / Besoin exprimé',
  entreprise_locale: 'Entreprise locale active',
};

const STATUS_LABELS: Record<ProspectStatus, string> = {
  a_contacter: 'À contacter',
  en_validation: 'En validation',
  contacte: 'Contacté',
  client_gagne: 'Client gagné',
  ignore: 'Ignoré',
};

const STATUS_STYLE: Record<ProspectStatus, string> = {
  a_contacter: 'text-blue-700 dark:text-blue-400',
  en_validation: 'text-amber-700 dark:text-amber-400',
  contacte: 'text-stone-700 dark:text-stone-300',
  client_gagne: 'text-emerald-700 dark:text-emerald-400',
  ignore: 'text-stone-400 dark:text-stone-500',
};

export const ProspectsView: React.FC<ProspectsViewProps> = ({
  countryCode,
  initialOfferTitle = '',
  initialOfferDescription = '',
  initialOfferNonce = 0,
  onNavigateTab,
  onOpenLaunchpadForOffer,
}) => {
  const currentProfile = GEO_PROFILES[countryCode] || GEO_PROFILES.NER;

  const [opportunityTitle, setOpportunityTitle] = useState<string>(
    initialOfferTitle || 'Pack visibilité WhatsApp Business, Google Maps et prospection pour PME'
  );
  const [offerDescription, setOfferDescription] = useState<string>(initialOfferDescription || '');
  const [cityOrZone, setCityOrZone] = useState<string>(
    DEFAULT_ZONE_BY_COUNTRY[countryCode] || 'Niamey, Niger'
  );
  const [signalFocus, setSignalFocus] = useState<string>('all');

  const [prospects, setProspects] = useState<RealProspect[]>([]);
  const [savedOpportunities, setSavedOpportunities] = useState<StrictOpportunity[]>([]);
  const [savedBlueprints, setSavedBlueprints] = useState<SavedBlueprintRecord[]>([]);

  const [loadingList, setLoadingList] = useState<boolean>(true);
  const [searching, setSearching] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [queuedNotice, setQueuedNotice] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<'all' | ProspectStatus>('all');
  const [searchText, setSearchText] = useState<string>('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [queueingId, setQueueingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Local editable drafts keyed by prospect id
  const [draftContacts, setDraftContacts] = useState<Record<string, string>>({});
  const [draftSubjects, setDraftSubjects] = useState<Record<string, string>>({});
  const [draftPitches, setDraftPitches] = useState<Record<string, string>>({});
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    if (initialOfferTitle) {
      setOpportunityTitle(initialOfferTitle);
    }
    if (initialOfferDescription !== undefined) {
      setOfferDescription(initialOfferDescription);
    }
    if (initialOfferNonce > 0) {
      setErrorMsg(null);
      setSuccessNotice(null);
      setQueuedNotice(null);
    }
  }, [initialOfferTitle, initialOfferDescription, initialOfferNonce]);

  useEffect(() => {
    setCityOrZone(DEFAULT_ZONE_BY_COUNTRY[countryCode] || currentProfile.countryName);
    setErrorMsg(null);
    setSuccessNotice(null);
    setQueuedNotice(null);
  }, [countryCode, currentProfile.countryName]);

  const hydrateDrafts = (list: RealProspect[]) => {
    setDraftContacts((prev) => {
      const next = { ...prev };
      list.forEach((p) => {
        if (next[p.id] === undefined) next[p.id] = p.publicContact || '';
      });
      return next;
    });
    setDraftSubjects((prev) => {
      const next = { ...prev };
      list.forEach((p) => {
        if (next[p.id] === undefined) next[p.id] = p.suggestedSubject || '';
      });
      return next;
    });
    setDraftPitches((prev) => {
      const next = { ...prev };
      list.forEach((p) => {
        if (next[p.id] === undefined) next[p.id] = p.suggestedPitch || '';
      });
      return next;
    });
    setDraftNotes((prev) => {
      const next = { ...prev };
      list.forEach((p) => {
        if (next[p.id] === undefined) next[p.id] = p.notes || '';
      });
      return next;
    });
  };

  useEffect(() => {
    let cancelled = false;
    setLoadingList(true);
    setSavedOpportunities([]);
    Promise.allSettled([
      fetch('/api/prospects').then((r) => (r.ok ? parseJsonResponse(r) : null)),
      fetch(`/api/opportunities?countryCode=${countryCode}`).then((r) => (r.ok ? parseJsonResponse(r) : null)),
      fetch('/api/blueprints').then((r) => (r.ok ? parseJsonResponse(r) : null)),
    ])
      .then(([prosRes, oppRes, bpRes]) => {
        if (cancelled) return;
        if (prosRes.status === 'fulfilled' && Array.isArray(prosRes.value?.prospects)) {
          setProspects(prosRes.value.prospects);
          hydrateDrafts(prosRes.value.prospects);
        }
        if (oppRes.status === 'fulfilled' && Array.isArray(oppRes.value?.opportunities)) {
          setSavedOpportunities(oppRes.value.opportunities);
        }
        if (bpRes.status === 'fulfilled' && Array.isArray(bpRes.value?.blueprints)) {
          setSavedBlueprints(bpRes.value.blueprints);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingList(false);
      });

    const unsub = subscribeLiveEvent<{ kind?: string; prospects?: RealProspect[] }>(
      'workspace_updated',
      (payload) => {
        if (payload?.kind === 'prospects' && Array.isArray(payload.prospects)) {
          setProspects(payload.prospects);
          hydrateDrafts(payload.prospects);
        }
      }
    );
    return () => {
      cancelled = true;
      unsub();
    };
  }, [countryCode]);

  const handleDiscover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!opportunityTitle.trim()) return;

    setSearching(true);
    setErrorMsg(null);
    setSuccessNotice(null);
    setQueuedNotice(null);

    try {
      const res = await fetch('/api/prospects/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          opportunityTitle: opportunityTitle.trim(),
          offerDescription: offerDescription.trim(),
          countryCode,
          cityOrZone: cityOrZone.trim(),
          signalFocus,
        }),
      });
      const data = await parseJsonResponse(res);
      if (!res.ok) {
        throw new Error(data?.error || `Erreur serveur HTTP ${res.status}`);
      }
      if (Array.isArray(data?.prospects)) {
        setProspects(data.prospects);
        hydrateDrafts(data.prospects);
      }
      const createdCount = Array.isArray(data?.created) ? data.created.length : 0;
      const modeLabel =
        data?.discoveryMode === 'google_search_grounding'
          ? 'via Google Search en direct'
          : 'via Banque Mondiale, OpenStreetMap & presse économique en direct';
      setSuccessNotice(
        `${createdCount} entreprise(s) ou organisation(s) réelle(s) identifiée(s) ${modeLabel} et enregistrée(s).`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Impossible de rechercher des entreprises réelles pour le moment.');
    } finally {
      setSearching(false);
    }
  };

  const handlePatchProspect = async (
    id: string,
    patch: Partial<
      Pick<RealProspect, 'status' | 'publicContact' | 'suggestedSubject' | 'suggestedPitch' | 'notes'>
    >
  ) => {
    setSavingId(id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/prospects/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await parseJsonResponse(res);
      if (!res.ok) {
        throw new Error(data?.error || 'Erreur lors de la mise à jour du prospect.');
      }
      if (data?.prospect) {
        setProspects((prev) => prev.map((p) => (p.id === id ? data.prospect : p)));
      }
      setSavedId(id);
      setTimeout(() => {
        setSavedId((curr) => (curr === id ? null : curr));
      }, 2000);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de la sauvegarde.');
    } finally {
      setSavingId(null);
    }
  };

  const handleDeleteProspect = async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    setConfirmDeleteId(null);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/prospects/${id}`, { method: 'DELETE' });
      const data = await parseJsonResponse(res);
      if (!res.ok) {
        throw new Error(data?.error || 'Impossible de supprimer ce prospect.');
      }
      if (Array.isArray(data?.prospects)) {
        setProspects(data.prospects);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de la suppression du prospect.');
    }
  };

  const handleQueueForValidation = async (prospect: RealProspect) => {
    const contactValue = (draftContacts[prospect.id] ?? prospect.publicContact ?? '').trim();
    const subjectValue = (draftSubjects[prospect.id] ?? prospect.suggestedSubject ?? '').trim();
    const pitchValue = (draftPitches[prospect.id] ?? prospect.suggestedPitch ?? '').trim();
    const notesValue = (draftNotes[prospect.id] ?? prospect.notes ?? '').trim();

    if (!pitchValue) {
      setErrorMsg('Le message d’approche ne peut pas être vide.');
      return;
    }

    setQueueingId(prospect.id);
    setErrorMsg(null);
    setQueuedNotice(null);

    try {
      const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactValue);
      const looksLikePhone = /^\+?[0-9\s\-().]{7,}$/.test(contactValue);
      const resolvedChannel = looksLikeEmail ? 'email' : looksLikePhone ? 'whatsapp' : 'none';
      const resolvedSubject = subjectValue || `Proposition · ${prospect.opportunityTitle}`;

      // 1. Add to validation queue first so prospect status only updates on success
      const res = await fetch('/api/validation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `Prospection · ${prospect.companyName}`,
          category: 'prospection_message',
          targetRecipient: contactValue,
          contentPayload: subjectValue ? `Objet : ${subjectValue}\n\n${pitchValue}` : pitchValue,
          sourceOpportunityTitle: prospect.opportunityTitle,
          countryCode: prospect.countryCode || countryCode,
          deliveryChannel: resolvedChannel,
          deliveryTarget: contactValue,
          deliverySubject: resolvedSubject,
        }),
      });
      const data = await parseJsonResponse(res);
      if (!res.ok) {
        throw new Error(data?.error || 'Impossible d’ajouter le message à la file de validation.');
      }

      // 2. Persist contact/pitch/notes edits and move prospect status to en_validation
      const patchRes = await fetch(`/api/prospects/${prospect.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          publicContact: contactValue,
          suggestedSubject: subjectValue,
          suggestedPitch: pitchValue,
          notes: notesValue,
          status: 'en_validation',
        }),
      });
      const patchData = await parseJsonResponse(patchRes).catch(() => ({}));

      setProspects((prev) =>
        prev.map((p) =>
          p.id === prospect.id
            ? patchData?.prospect || {
                ...p,
                publicContact: contactValue,
                suggestedSubject: subjectValue,
                suggestedPitch: pitchValue,
                notes: notesValue,
                status: 'en_validation',
              }
            : p
        )
      );
      setQueuedNotice(
        `Message pour « ${prospect.companyName} » envoyé dans À Valider & Journal pour relecture avant expédition.`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de la mise en file de validation.');
    } finally {
      setQueueingId(null);
    }
  };

  const handleCopyPitch = async (prospect: RealProspect) => {
    const subjectValue = draftSubjects[prospect.id] ?? prospect.suggestedSubject ?? '';
    const pitchValue = draftPitches[prospect.id] ?? prospect.suggestedPitch ?? '';
    const text = subjectValue ? `${subjectValue}\n\n${pitchValue}` : pitchValue;
    const ok = await safeCopyToClipboard(text);
    if (ok) {
      setCopiedId(prospect.id);
      setTimeout(() => setCopiedId(null), 1800);
    }
  };

  const filteredProspects = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return prospects.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        p.companyName.toLowerCase().includes(q) ||
        p.sectorOrActivity.toLowerCase().includes(q) ||
        p.location.toLowerCase().includes(q) ||
        p.detectedSituation.toLowerCase().includes(q) ||
        p.opportunityTitle.toLowerCase().includes(q)
      );
    });
  }, [prospects, statusFilter, searchText]);

  const handleExportCsv = () => {
    const escapeCell = (val: string) => `"${String(val || '').replace(/"/g, '""')}"`;
    const headers = [
      'Entreprise',
      'Secteur',
      'Localisation',
      'Signal',
      'Situation détectée',
      'Pourquoi contacter',
      'Contact public',
      'Site web',
      'Source',
      'Statut',
      'Offre liée',
    ];
    const rows = filteredProspects.map((p) => [
      escapeCell(p.companyName),
      escapeCell(p.sectorOrActivity),
      escapeCell(p.location),
      escapeCell(SIGNAL_TYPE_LABELS[p.signalType] || p.signalType),
      escapeCell(p.detectedSituation),
      escapeCell(p.whyTheyNeedYou),
      escapeCell(draftContacts[p.id] ?? p.publicContact),
      escapeCell(p.websiteUrl),
      escapeCell(p.sourceUrl),
      escapeCell(STATUS_LABELS[p.status] || p.status),
      escapeCell(p.opportunityTitle),
    ]);
    const csv = '\uFEFF' + [headers.map(escapeCell).join(';'), ...rows.map((r) => r.join(';'))].join('\n');
    triggerBlobDownload(
      csv,
      `omnivectis-prospects-${new Date().toISOString().split('T')[0]}.csv`,
      'text/csv;charset=utf-8;'
    );
  };

  const counts = useMemo(() => {
    return {
      total: prospects.length,
      toContact: prospects.filter((p) => p.status === 'a_contacter').length,
      contactedOrWon: prospects.filter(
        (p) => p.status === 'contacte' || p.status === 'client_gagne' || p.status === 'en_validation'
      ).length,
      won: prospects.filter((p) => p.status === 'client_gagne').length,
    };
  }, [prospects]);

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="border-b border-stone-200/80 dark:border-white/[0.08] pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
            Prospection Réelle Sourcée · {currentProfile.countryName}
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-stone-900 dark:text-stone-100 tracking-tight">
            Entreprises & Clients Réels à Contacter
          </h1>
          <p className="text-sm text-stone-600 dark:text-stone-400 max-w-3xl leading-relaxed">
            Identifiez en direct (Google Search, appels d’offres Banque Mondiale, annuaires OpenStreetMap et presse
            économique) de vraies entreprises, ONG ou institutions dont l’activité ou les marchés montrent un besoin
            concret pour votre idée — avec leurs sources vérifiables et un message d’approche prêt à valider.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {prospects.length > 0 && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="cursor-pointer px-3.5 py-2 text-xs font-medium text-stone-700 dark:text-stone-200 bg-white dark:bg-[#141720] hover:bg-[#EFECE6] dark:hover:bg-white/[0.08] border border-stone-200 dark:border-white/[0.1] rounded-xl transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exporter CSV</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08]">
          <span className="text-xs text-stone-500 dark:text-stone-400 block">Entreprises identifiées</span>
          <span className="text-2xl font-display font-semibold text-stone-900 dark:text-stone-100 tabular-nums mt-1 block">
            {counts.total}
          </span>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08]">
          <span className="text-xs text-stone-500 dark:text-stone-400 block">À contacter</span>
          <span className="text-2xl font-display font-semibold text-blue-700 dark:text-blue-400 tabular-nums mt-1 block">
            {counts.toContact}
          </span>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08]">
          <span className="text-xs text-stone-500 dark:text-stone-400 block">En cours / Contactés</span>
          <span className="text-2xl font-display font-semibold text-amber-700 dark:text-amber-400 tabular-nums mt-1 block">
            {counts.contactedOrWon}
          </span>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08]">
          <span className="text-xs text-stone-500 dark:text-stone-400 block">Clients gagnés</span>
          <span className="text-2xl font-display font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1 block">
            {counts.won}
          </span>
        </div>
      </div>

      {/* Search Form Card */}
      <div className="bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-stone-200/80 dark:border-white/[0.08] pb-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-stone-900 dark:text-stone-100">
            <Globe className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <span>Rechercher des entreprises réelles via Google Search</span>
          </div>
          <span className="text-[11px] text-stone-500 dark:text-stone-400">
            Zéro invention : seuls les contacts explicitement publics sont affichés
          </span>
        </div>

        {/* Quick-Pick from Saved Opportunities / Blueprints */}
        {(savedOpportunities.length > 0 || savedBlueprints.length > 0) && (
          <div className="space-y-2">
            <span className="text-[11.5px] font-medium text-stone-500 dark:text-stone-400 block">
              Charger une de vos idées enregistrées :
            </span>
            <div className="flex flex-wrap gap-2">
              {savedOpportunities.slice(0, 4).map((opp) => (
                <button
                  key={opp.id}
                  type="button"
                  onClick={() => {
                    setOpportunityTitle(opp.title);
                    setOfferDescription(opp.description);
                  }}
                  className="cursor-pointer px-3 py-1.5 text-xs font-medium text-stone-700 dark:text-stone-200 bg-[#F6F4EF] dark:bg-[#0D1017] hover:bg-[#EAE5DC] dark:hover:bg-white/[0.08] border border-stone-200 dark:border-white/[0.08] rounded-lg transition-colors truncate max-w-xs"
                  title={opp.title}
                >
                  {opp.title}
                </button>
              ))}
              {savedBlueprints.slice(0, 2).map((bp) => (
                <button
                  key={bp.id}
                  type="button"
                  onClick={() => {
                    setOpportunityTitle(bp.niche);
                    setOfferDescription(bp.blueprint?.executiveSummary || '');
                  }}
                  className="cursor-pointer px-3 py-1.5 text-xs font-medium text-stone-700 dark:text-stone-200 bg-[#F6F4EF] dark:bg-[#0D1017] hover:bg-[#EAE5DC] dark:hover:bg-white/[0.08] border border-stone-200 dark:border-white/[0.08] rounded-lg transition-colors truncate max-w-xs"
                  title={bp.niche}
                >
                  {bp.niche}
                </button>
              ))}
            </div>
          </div>
        )}

        <form onSubmit={handleDiscover} className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          <div className="lg:col-span-5 space-y-1.5">
            <label className="text-xs font-medium text-stone-700 dark:text-stone-300 block">
              Idée, produit ou service que vous voulez proposer
            </label>
            <input
              type="text"
              required
              value={opportunityTitle}
              onChange={(e) => setOpportunityTitle(e.target.value)}
              placeholder="Ex: Courtage de fret retour, gestion WhatsApp Business pour cliniques..."
              className="w-full bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs rounded-xl px-3.5 py-2.5 focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600 dark:focus:border-blue-500"
            />
          </div>

          <div className="lg:col-span-3 space-y-1.5">
            <label className="text-xs font-medium text-stone-700 dark:text-stone-300 block">
              Ville ou zone géographique
            </label>
            <input
              type="text"
              value={cityOrZone}
              onChange={(e) => setCityOrZone(e.target.value)}
              placeholder="Ex: Niamey, Maradi, Zinder, Niger"
              className="w-full bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs rounded-xl px-3.5 py-2.5 focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600 dark:focus:border-blue-500"
            />
          </div>

          <div className="lg:col-span-2 space-y-1.5">
            <label className="text-xs font-medium text-stone-700 dark:text-stone-300 block">
              Situation recherchée
            </label>
            <select
              value={signalFocus}
              onChange={(e) => setSignalFocus(e.target.value)}
              className="w-full bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs rounded-xl px-3 py-2.5 focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600 dark:focus:border-blue-500 cursor-pointer"
            >
              <option value="all">Tous les signaux</option>
              <option value="entreprise_locale">Entreprises locales du secteur</option>
              <option value="appel_offres">Appels d’offres & Marchés</option>
              <option value="publication">Publications & Besoins</option>
              <option value="recrutement">Recrutements actifs</option>
              <option value="expansion">Entreprises en expansion</option>
            </select>
          </div>

          <div className="lg:col-span-2">
            <button
              type="submit"
              disabled={searching}
              className="cursor-pointer w-full py-2.5 px-4 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 rounded-xl transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {searching ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Recherche...</span>
                </>
              ) : (
                <>
                  <Search className="w-3.5 h-3.5" />
                  <span>Trouver des clients</span>
                </>
              )}
            </button>
          </div>

          <div className="lg:col-span-12 space-y-1.5">
            <label className="text-xs font-medium text-stone-700 dark:text-stone-300 block">
              Précisions sur votre offre ou client idéal (optionnel)
            </label>
            <input
              type="text"
              value={offerDescription}
              onChange={(e) => setOfferDescription(e.target.value)}
              placeholder="Ex: Logiciel TrajetFlow pour sociétés de transport, logistique, livraison, agences de voyage ou flottes BTP..."
              className="w-full bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs rounded-xl px-3.5 py-2 focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600 dark:focus:border-blue-500"
            />
            <p className="text-[11px] text-stone-500 dark:text-stone-400">
              Astuce : pour un produit externe (ex. TrajetFlow), incluez 2 à 3 mots du secteur cible (ex. transport, logistique, livraison, clinique, BTP) afin d’écarter les projets publics hors-sujet.
            </p>
          </div>
        </form>
      </div>

      {/* Notices */}
      {errorMsg && (
        <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 text-rose-900 dark:text-rose-200 text-xs flex items-start gap-3 overflow-hidden">
          <AlertTriangle className="w-4 h-4 text-rose-700 dark:text-rose-400 shrink-0 mt-0.5" />
          <span className="min-w-0 break-words leading-relaxed">{errorMsg}</span>
        </div>
      )}

      {successNotice && (
        <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-200 text-xs flex items-center gap-3">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
          <span>{successNotice}</span>
        </div>
      )}

      {queuedNotice && (
        <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-200 text-xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <FileCheck2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <span>{queuedNotice}</span>
          </div>
          {onNavigateTab && (
            <button
              type="button"
              onClick={() => onNavigateTab('validation')}
              className="cursor-pointer font-semibold underline hover:text-emerald-950 dark:hover:text-emerald-100 shrink-0"
            >
              Ouvrir À Valider & Journal →
            </button>
          )}
        </div>
      )}

      {/* Filter & Search Bar */}
      {prospects.length > 0 && (
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F2EFE9] dark:bg-[#0D1017] rounded-xl border border-stone-200 dark:border-white/[0.08] text-xs">
            {(
              [
                ['all', 'Tous'],
                ['a_contacter', 'À contacter'],
                ['en_validation', 'En validation'],
                ['contacte', 'Contactés'],
                ['client_gagne', 'Clients gagnés'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`cursor-pointer px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                  statusFilter === key
                    ? 'bg-blue-700 dark:bg-blue-600 text-white font-medium'
                    : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Filtrer par entreprise, ville, situation..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-white dark:bg-[#141720] border border-stone-200 dark:border-white/[0.08] rounded-xl text-stone-900 dark:text-stone-100 focus:outline-none focus:border-blue-600"
            />
          </div>
        </div>
      )}

      {/* Loading / Empty / List */}
      {loadingList || searching ? (
        <div className="p-12 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl text-center space-y-3">
          <Loader2 className="w-7 h-7 text-blue-700 dark:text-blue-400 animate-spin mx-auto" />
          <p className="font-display text-sm font-semibold text-stone-900 dark:text-stone-100">
            {searching
              ? `Recherche en direct d’entreprises réelles sur « ${cityOrZone} »...`
              : 'Chargement de vos prospects enregistrés...'}
          </p>
          <p className="text-xs text-stone-500 dark:text-stone-400 max-w-md mx-auto">
            Analyse des appels d’offres, annonces publiques, recrutements et sites d’entreprises correspondant à votre offre.
          </p>
        </div>
      ) : filteredProspects.length === 0 ? (
        <div className="p-12 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.12] border-dashed rounded-2xl text-center space-y-4">
          <div className="w-11 h-11 rounded-xl bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] flex items-center justify-center mx-auto text-blue-700 dark:text-blue-400">
            <Building2 className="w-5 h-5" />
          </div>
          <div className="max-w-lg mx-auto space-y-1.5">
            <h3 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100">
              {prospects.length === 0
                ? 'Aucune entreprise recherchée pour l’instant'
                : 'Aucun prospect ne correspond à ce filtre'}
            </h3>
            <p className="text-xs text-stone-600 dark:text-stone-400 leading-relaxed">
              {prospects.length === 0
                ? 'Indiquez l’idée ou le service que vous souhaitez vendre ci-dessus (ex. au Niger ou dans votre ville), puis cliquez sur « Trouver des clients » pour obtenir une liste d’entreprises réelles à contacter avec leurs sources web.'
                : 'Modifiez votre recherche texte ou changez l’onglet de statut ci-dessus.'}
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {filteredProspects.map((prospect) => {
            const contactDraft = draftContacts[prospect.id] ?? prospect.publicContact ?? '';
            const subjectDraft = draftSubjects[prospect.id] ?? prospect.suggestedSubject ?? '';
            const pitchDraft = draftPitches[prospect.id] ?? prospect.suggestedPitch ?? '';
            const notesDraft = draftNotes[prospect.id] ?? prospect.notes ?? '';

            return (
              <article
                key={prospect.id}
                className="bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl p-6 space-y-5"
              >
                {/* Top Meta + Company Name + Status Control */}
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
                      <span className="font-medium text-blue-700 dark:text-blue-400">
                        {SIGNAL_TYPE_LABELS[prospect.signalType] || prospect.signalType}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{prospect.sectorOrActivity}</span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3" />
                        {prospect.location}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {new Date(prospect.createdAt).toLocaleDateString('fr-FR')}
                      </span>
                    </div>

                    <h2 className="font-display text-lg font-semibold text-stone-900 dark:text-stone-100">
                      {prospect.companyName}
                    </h2>

                    <p className="text-xs text-stone-500 dark:text-stone-400">
                      Offre ciblée : <span className="text-stone-700 dark:text-stone-300 font-medium">{prospect.opportunityTitle}</span>
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <select
                      value={prospect.status}
                      onChange={(e) =>
                        handlePatchProspect(prospect.id, { status: e.target.value as ProspectStatus })
                      }
                      aria-label={`Statut de ${prospect.companyName}`}
                      className={`text-xs font-semibold bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] rounded-xl px-3 py-2 cursor-pointer focus:outline-none focus:border-blue-600 ${STATUS_STYLE[prospect.status]}`}
                    >
                      <option value="a_contacter">À contacter</option>
                      <option value="en_validation">En validation</option>
                      <option value="contacte">Contacté</option>
                      <option value="client_gagne">Client gagné</option>
                      <option value="ignore">Ignoré</option>
                      {!['a_contacter', 'en_validation', 'contacte', 'client_gagne', 'ignore'].includes(
                        prospect.status
                      ) &&
                        prospect.status && (
                          <option value={prospect.status}>{prospect.status}</option>
                        )}
                    </select>

                    {confirmDeleteId === prospect.id ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDeleteProspect(prospect.id)}
                          className="cursor-pointer px-2.5 py-1.5 text-[11px] font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg transition-colors"
                        >
                          Confirmer
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="cursor-pointer px-2 py-1.5 text-[11px] font-medium text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 rounded-lg"
                        >
                          Annuler
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleDeleteProspect(prospect.id)}
                        className="cursor-pointer p-2 text-stone-400 hover:text-rose-700 dark:hover:text-rose-400 rounded-xl hover:bg-stone-100 dark:hover:bg-white/[0.06] transition-colors"
                        title="Supprimer ce prospect"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Situation + Why + Verified Sources */}
                <div className="border-t border-stone-200/80 dark:border-white/[0.08] pt-4 grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
                  <div className="space-y-2">
                    <div className="font-semibold text-stone-900 dark:text-stone-100">
                      Publication ou situation réelle détectée
                    </div>
                    <p className="text-stone-700 dark:text-stone-300 leading-relaxed">
                      {prospect.detectedSituation}
                    </p>
                    <div className="pt-1 font-semibold text-stone-900 dark:text-stone-100">
                      Pourquoi leur proposer votre idée maintenant
                    </div>
                    <p className="text-stone-700 dark:text-stone-300 leading-relaxed">
                      {prospect.whyTheyNeedYou}
                    </p>
                  </div>

                  {/* Verified Source Links + Public Contact Field */}
                  <div className="space-y-3">
                    <div className="font-semibold text-stone-900 dark:text-stone-100">
                      Sources & Coordonnées vérifiables
                    </div>

                    <div className="space-y-1.5 divide-y divide-stone-200/70 dark:divide-white/[0.06]">
                      {isSafeExternalUrl(prospect.sourceUrl) && (
                        <a
                          href={prospect.sourceUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="py-1.5 flex items-center justify-between gap-2 text-blue-700 dark:text-blue-400 hover:underline"
                        >
                          <span className="truncate font-medium">
                            {prospect.sourceTitle || prospect.sourceUrl}
                          </span>
                          <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                        </a>
                      )}
                      {isSafeExternalUrl(prospect.websiteUrl) && prospect.websiteUrl !== prospect.sourceUrl && (
                        <a
                          href={prospect.websiteUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="py-1.5 flex items-center justify-between gap-2 text-stone-700 dark:text-stone-300 hover:underline"
                        >
                          <span className="truncate">Site officiel : {prospect.websiteUrl}</span>
                          <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                        </a>
                      )}
                      {prospect.groundingSources &&
                        prospect.groundingSources
                          .filter(
                            (g) =>
                              isSafeExternalUrl(g.uri) &&
                              g.uri !== prospect.sourceUrl &&
                              g.uri !== prospect.websiteUrl
                          )
                          .slice(0, 2)
                          .map((g, idx) => (
                            <a
                              key={idx}
                              href={g.uri}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="py-1.5 flex items-center justify-between gap-2 text-stone-500 dark:text-stone-400 hover:text-blue-700 dark:hover:text-blue-400"
                            >
                              <span className="truncate">{g.title || g.uri}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          ))}
                    </div>

                    <div className="pt-1 space-y-2.5">
                      <div className="space-y-1.5">
                        <label className="text-[11.5px] font-medium text-stone-600 dark:text-stone-400 block">
                          Contact destinataire (e-mail ou téléphone WhatsApp vérifié)
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={contactDraft}
                            onChange={(e) =>
                              setDraftContacts((prev) => ({ ...prev, [prospect.id]: e.target.value }))
                            }
                            placeholder="Aucun contact public trouvé — collez l'e-mail/tél depuis la source"
                            className="flex-1 bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs rounded-xl px-3 py-2 focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600"
                          />
                          <button
                            type="button"
                            disabled={savingId === prospect.id}
                            onClick={() =>
                              handlePatchProspect(prospect.id, {
                                publicContact: contactDraft,
                                suggestedSubject: subjectDraft,
                                suggestedPitch: pitchDraft,
                                notes: notesDraft,
                              })
                            }
                            className={`cursor-pointer px-3 py-2 text-xs font-medium rounded-xl border transition-colors flex items-center gap-1.5 shrink-0 ${
                              savedId === prospect.id
                                ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-500/30'
                                : 'text-stone-700 dark:text-stone-200 bg-[#F6F4EF] dark:bg-[#0D1017] hover:bg-[#EAE5DC] dark:hover:bg-white/[0.08] border-stone-200 dark:border-white/[0.08]'
                            }`}
                            title="Enregistrer les modifications"
                          >
                            {savedId === prospect.id ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Enregistré</span>
                              </>
                            ) : (
                              <>
                                <Save className="w-3.5 h-3.5" />
                                <span>{savingId === prospect.id ? '...' : 'Enregistrer'}</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11.5px] font-medium text-stone-600 dark:text-stone-400 block">
                          Notes de suivi (interlocuteur, retour d’appel, relance)
                        </label>
                        <input
                          type="text"
                          value={notesDraft}
                          onChange={(e) =>
                            setDraftNotes((prev) => ({ ...prev, [prospect.id]: e.target.value }))
                          }
                          placeholder="Ex: Standard joint le 12/05, relancer le directeur administratif..."
                          className="w-full bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs rounded-xl px-3 py-1.5 focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Editable Outreach Message + Actions */}
                <div className="border-t border-stone-200/80 dark:border-white/[0.08] pt-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                      <span>Message d’approche personnalisé (éditable avant envoi)</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyPitch(prospect)}
                      className="cursor-pointer text-xs text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 flex items-center gap-1"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>{copiedId === prospect.id ? 'Copié !' : 'Copier le message'}</span>
                    </button>
                  </div>

                  <input
                    type="text"
                    value={subjectDraft}
                    onChange={(e) =>
                      setDraftSubjects((prev) => ({ ...prev, [prospect.id]: e.target.value }))
                    }
                    placeholder="Objet du message"
                    className="w-full bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs font-medium rounded-xl px-3.5 py-2 focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600"
                  />

                  <textarea
                    rows={4}
                    value={pitchDraft}
                    onChange={(e) =>
                      setDraftPitches((prev) => ({ ...prev, [prospect.id]: e.target.value }))
                    }
                    className="w-full bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-800 dark:text-stone-200 text-xs rounded-xl px-3.5 py-2.5 leading-relaxed focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    {onOpenLaunchpadForOffer ? (
                      <button
                        type="button"
                        onClick={() => onOpenLaunchpadForOffer(prospect.opportunityTitle)}
                        className="cursor-pointer px-3.5 py-2 text-xs font-medium text-stone-700 dark:text-stone-200 bg-[#F6F4EF] dark:bg-[#0D1017] hover:bg-[#EAE5DC] dark:hover:bg-white/[0.08] border border-stone-200 dark:border-white/[0.08] rounded-xl transition-colors flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Rocket className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                        <span>Préparer contrat & facture</span>
                      </button>
                    ) : (
                      <div />
                    )}

                    <button
                      type="button"
                      disabled={queueingId === prospect.id}
                      onClick={() => handleQueueForValidation(prospect)}
                      className="cursor-pointer px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 rounded-xl transition-colors flex items-center gap-2 whitespace-nowrap"
                    >
                      {queueingId === prospect.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {queueingId === prospect.id
                          ? 'Mise en file...'
                          : 'Envoyer à À Valider & Journal'}
                      </span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
