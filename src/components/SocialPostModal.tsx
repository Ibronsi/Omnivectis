import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Copy,
  CheckCircle2,
  Download,
  Send,
  Loader2,
  Share2,
  Globe,
  ExternalLink,
  MessageSquare,
} from 'lucide-react';
import { CountryCode, MarketSignal, StrictOpportunity } from '../types/market';
import { GEO_PROFILES } from '../data/geoProfiles';
import {
  parseJsonResponse,
  safeCopyToClipboard,
  isSafeExternalUrl,
  triggerBlobDownload,
} from '../utils/api';

export type SocialPostSource =
  | { kind: 'signal'; signal: MarketSignal }
  | { kind: 'opportunity'; opportunity: StrictOpportunity };

interface SocialPostModalProps {
  source: SocialPostSource | null;
  countryCode: CountryCode;
  onClose: () => void;
}

const CTA_STORAGE_KEY = 'omnivectis_social_cta_v1';

const COUNTRY_HASHTAGS: Record<CountryCode, string> = {
  NER: '#Niger #Niamey #UEMOA #EntrepreneuriatNiger #PME',
  SEN: '#Senegal #Dakar #UEMOA #BusinessSenegal #PME',
  CIV: '#CotedIvoire #Abidjan #UEMOA #BusinessCIV #PME',
  FRA: '#France #Entrepreneuriat #PME #Opportunites #B2B',
  USA: '#Business #Entrepreneurship #B2B #MarketTrends',
};

function resolveCountryLabel(code?: CountryCode): { code: CountryCode; name: string } {
  const safeCode: CountryCode = code && GEO_PROFILES[code] ? code : 'NER';
  return {
    code: safeCode,
    name: GEO_PROFILES[safeCode].countryName,
  };
}

function buildFacebookPost(source: SocialPostSource, fallbackCountry: CountryCode, ctaLine: string): string {
  if (source.kind === 'signal') {
    const s = source.signal;
    const country = s.countryCode
      ? resolveCountryLabel(s.countryCode)
      : { code: fallbackCountry, name: 'Afrique & Marchés' };
    const lines: string[] = [
      `📍 ${country.name} · Veille économique « ${s.sectorName} » 👇`,
      `${s.headline}`,
      '',
    ];

    if (s.context) {
      lines.push(`Les faits à retenir :`, s.context.trim(), '');
    }

    if (s.immediateArbitragePlay) {
      lines.push(`💡 Comment en profiter concrètement sur le terrain :`, s.immediateArbitragePlay.trim(), '');
    }

    if (s.estimatedMarginImpact) {
      lines.push(`📊 Impact estimé dans le secteur : ${s.estimatedMarginImpact}`, '');
    }

    lines.push(
      `📌 Source : ${s.sourceName} (lien officiel en 1er commentaire 👇)`,
      '',
      `💬 Quel impact anticipez-vous dans votre activité ou votre secteur ? Partagez votre avis en commentaire !`,
      ''
    );

    if (ctaLine.trim()) {
      lines.push(ctaLine.trim(), '');
    }

    lines.push(
      s.countryCode
        ? COUNTRY_HASHTAGS[country.code] || '#Entrepreneuriat #Economie'
        : '#Economie #Afrique #Entrepreneuriat #PME #Marches'
    );
    return lines.join('\n');
  }

  const opp = source.opportunity;
  const country = resolveCountryLabel(opp.countryCode || fallbackCountry);
  const sourceNames =
    opp.sourceSignals && opp.sourceSignals.length > 0
      ? opp.sourceSignals.map((src) => src.sourceName).join(', ')
      : 'Sources économiques locales';

  const risksSummary =
    opp.risks && opp.risks.length > 0
      ? opp.risks.slice(0, 2).map((r) => `⚠️ ${r}`).join('\n')
      : '⚠️ Vérifiez toujours la demande locale auprès de vrais clients avant d’engager des frais.';

  const lines: string[] = [
    `📍 Entrepreneurs au ${country.name} : une piste concrète à étudier dès maintenant 👇`,
    `${opp.title}`,
    '',
    `Le besoin réel sur le terrain :`,
    opp.description.trim(),
    '',
    `Pourquoi la demande existe aujourd’hui :`,
    opp.whyItExists.trim(),
    '',
    `📊 Repères indicatifs (non garantis) :`,
    `• Potentiel mensuel estimé : ${opp.targetRevenueLocal || 'À ajuster selon votre capacité'}`,
    `• Marge brute indicative : ${opp.estimatedMargin || 'Variable selon l’exécution'}`,
    '',
    `Points de vigilance avant de démarrer :`,
    risksSummary,
    '',
    `📌 Sources vérifiées : ${sourceNames} (liens complets en 1er commentaire 👇)`,
    '',
    `💬 Qui aimerait le plan d’exécution détaillé pour démarrer étape par étape ? Dites « OUI » en commentaire !`,
    '',
  ];

  if (ctaLine.trim()) {
    lines.push(ctaLine.trim(), '');
  }

  lines.push(COUNTRY_HASHTAGS[country.code] || '#Entrepreneuriat #PME');
  return lines.join('\n');
}

function buildFacebookFirstComment(source: SocialPostSource): string {
  if (source.kind === 'signal') {
    const s = source.signal;
    return [
      `🔗 Source officielle à consulter : ${s.sourceName}`,
      s.sourceUrl,
      '',
      `👉 Enregistrez ce post pour y revenir plus tard et abonnez-vous pour recevoir les prochains signaux économiques.`,
    ].join('\n');
  }

  const opp = source.opportunity;
  const links =
    opp.sourceSignals && opp.sourceSignals.length > 0
      ? opp.sourceSignals.map((src) => `• ${src.sourceName} : ${src.sourceUrl}`).join('\n')
      : '• Sources économiques collectées dans la veille locale.';

  return [
    `🔗 Sources officielles utilisées pour cette analyse :`,
    links,
    '',
    `👉 Besoin d’en discuter ou d’adapter cette idée à votre ville ? Écrivez-nous en message privé.`,
  ].join('\n');
}

function buildWebArticle(source: SocialPostSource, fallbackCountry: CountryCode, ctaLine: string): string {
  const year = new Date().getFullYear();
  const today = new Date().toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  if (source.kind === 'signal') {
    const s = source.signal;
    const country = resolveCountryLabel(s.countryCode || fallbackCountry);
    return [
      `# ${s.headline} : ce que ça change au ${country.name} (${year})`,
      '',
      `*Analyse économique · ${country.name} · Secteur : ${s.sectorName} · Publié le ${today}*`,
      '',
      `**L’essentiel en bref :** ${s.context?.trim() || s.headline}`,
      '',
      `## 1. Analyse du signal économique`,
      s.context?.trim() || s.headline,
      '',
      `## 2. Comment les PME et entrepreneurs locaux peuvent agir`,
      s.immediateArbitragePlay?.trim() ||
        `Ce signal ouvre une piste d’adaptation immédiate pour les prestataires et commerçants opérant au ${country.name}.`,
      '',
      s.estimatedMarginImpact ? `**Repère d’impact estimé :** ${s.estimatedMarginImpact}\n` : '',
      `## 3. À retenir avant d’agir`,
      `- Vérifiez comment ce changement touche directement vos clients actuels.`,
      `- Testez une offre simple sans immobiliser de capital inutile.`,
      '',
      `## Source officielle et vérification`,
      `- **Média / Institution :** ${s.sourceName}`,
      `- **Lien d’origine :** [${s.sourceUrl}](${s.sourceUrl})`,
      `- **Niveau d’urgence observé :** ${s.urgency}`,
      '',
      ctaLine.trim() ? `---\n\n${ctaLine.trim()}` : '',
    ]
      .filter((part, idx, arr) => !(part === '' && arr[idx - 1] === ''))
      .join('\n');
  }

  const opp = source.opportunity;
  const country = resolveCountryLabel(opp.countryCode || fallbackCountry);
  const sourcesMd =
    opp.sourceSignals && opp.sourceSignals.length > 0
      ? opp.sourceSignals.map((src) => `- **${src.sourceName}** — [${src.headline}](${src.sourceUrl})`).join('\n')
      : '- Signaux économiques locaux vérifiés';

  const risksMd =
    opp.risks && opp.risks.length > 0
      ? opp.risks.map((r) => `- ${r}`).join('\n')
      : '- Valider la demande auprès de 5 à 10 clients locaux avant d’investir.';

  const invalidationMd =
    opp.invalidationTriggers && opp.invalidationTriggers.length > 0
      ? opp.invalidationTriggers.map((t) => `- ${t}`).join('\n')
      : '- Évolution réglementaire ou baisse de la demande locale.';

  return [
    `# ${opp.title} : guide terrain et opportunité au ${country.name} (${year})`,
    '',
    `*Dossier pratique · ${country.name} · Modèle ${opp.type} · Mis à jour le ${today}*`,
    '',
    `**L’essentiel en bref :** ${opp.description.trim()}`,
    '',
    `## 1. Pourquoi cette opportunité existe maintenant`,
    opp.whyItExists.trim(),
    '',
    `## 2. Repères économiques indicatifs`,
    `- **Objectif de revenu mensuel (estimation indicative) :** ${opp.targetRevenueLocal || 'À définir selon l’échelle'}`,
    `- **Marge brute indicative :** ${opp.estimatedMargin || 'Variable selon l’exécution'}`,
    `- **Niveau de confiance des signaux :** ${opp.confidenceLevel}`,
    '',
    `> *Note de transparence : ces ordres de grandeur sont des estimations indicatives et non des revenus garantis. Le résultat réel dépend de votre prospection et de votre exécution terrain.*`,
    '',
    `## 3. Risques majeurs et conditions de réussite`,
    risksMd,
    '',
    `### Quand renoncer ou ajuster l’offre`,
    invalidationMd,
    '',
    `## 4. Sources économiques vérifiées`,
    sourcesMd,
    '',
    ctaLine.trim() ? `---\n\n${ctaLine.trim()}` : '',
  ]
    .filter((part, idx, arr) => !(part === '' && arr[idx - 1] === ''))
    .join('\n');
}

export const SocialPostModal: React.FC<SocialPostModalProps> = ({
  source,
  countryCode,
  onClose,
}) => {
  const [format, setFormat] = useState<'facebook' | 'web'>('facebook');
  const [ctaLine, setCtaLine] = useState<string>(() => {
    try {
      return (
        localStorage.getItem(CTA_STORAGE_KEY) ||
        '📩 Écrivez-nous en message privé ou sur WhatsApp pour recevoir les prochains dossiers.'
      );
    } catch {
      return '📩 Écrivez-nous en message privé ou sur WhatsApp pour recevoir les prochains dossiers.';
    }
  });
  const [draftText, setDraftText] = useState<string>('');
  const [firstCommentDraft, setFirstCommentDraft] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);
  const [copiedComment, setCopiedComment] = useState<boolean>(false);
  const [queueing, setQueueing] = useState<boolean>(false);
  const [queuedOk, setQueuedOk] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const generatedText = useMemo(() => {
    if (!source) return '';
    return format === 'facebook'
      ? buildFacebookPost(source, countryCode, ctaLine)
      : buildWebArticle(source, countryCode, ctaLine);
  }, [source, format, countryCode, ctaLine]);

  const generatedFirstComment = useMemo(() => {
    if (!source) return '';
    return buildFacebookFirstComment(source);
  }, [source]);

  useEffect(() => {
    setDraftText(generatedText);
    setCopied(false);
    setQueuedOk(false);
    setErrorMsg(null);
  }, [generatedText]);

  useEffect(() => {
    setFirstCommentDraft(generatedFirstComment);
    setCopiedComment(false);
  }, [generatedFirstComment]);

  useEffect(() => {
    try {
      localStorage.setItem(CTA_STORAGE_KEY, ctaLine);
    } catch {
      // ignore
    }
  }, [ctaLine]);

  useEffect(() => {
    if (!source) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [source, onClose]);

  if (!source) return null;

  const sourceTitle =
    source.kind === 'signal' ? source.signal.headline : source.opportunity.title;
  const sourceCountry =
    source.kind === 'signal'
      ? source.signal.countryCode || countryCode
      : source.opportunity.countryCode || countryCode;
  const sourceLinks =
    source.kind === 'signal'
      ? [{ label: source.signal.sourceName, url: source.signal.sourceUrl }]
      : (source.opportunity.sourceSignals || []).map((s) => ({
          label: s.sourceName,
          url: s.sourceUrl,
        }));

  const handleCopy = async () => {
    const ok = await safeCopyToClipboard(draftText);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleCopyComment = async () => {
    const ok = await safeCopyToClipboard(firstCommentDraft);
    if (ok) {
      setCopiedComment(true);
      setTimeout(() => setCopiedComment(false), 2000);
    }
  };

  const handleDownload = () => {
    const ext = format === 'facebook' ? 'txt' : 'md';
    const prefix = format === 'facebook' ? 'post-facebook' : 'article-web';
    const content =
      format === 'facebook'
        ? `${draftText}\n\n--- 1ER COMMENTAIRE À ÉPINGLER ---\n${firstCommentDraft}`
        : draftText;
    triggerBlobDownload(
      content,
      `omnivectis-${prefix}-${new Date().toISOString().split('T')[0]}.${ext}`,
      'text/plain;charset=utf-8'
    );
  };

  const handleQueueValidation = async () => {
    if (!draftText.trim()) return;
    setQueueing(true);
    setErrorMsg(null);
    setQueuedOk(false);
    try {
      const fullPayload =
        format === 'facebook'
          ? `${draftText}\n\n--- 1er Commentaire (Liens sources) ---\n${firstCommentDraft}`
          : draftText;
      const res = await fetch('/api/validation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `${format === 'facebook' ? 'Post Facebook' : 'Article Web'} · ${sourceTitle.slice(0, 75)}`,
          category: 'marketing_post',
          contentPayload: fullPayload,
          sourceOpportunityTitle: sourceTitle,
          countryCode: sourceCountry,
          deliveryChannel: 'none',
        }),
      });
      const data = await parseJsonResponse(res);
      if (!res.ok) {
        throw new Error(data?.error || 'Impossible d’enregistrer dans À Valider & Journal.');
      }
      setQueuedOk(true);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de la mise en file éditoriale.');
    } finally {
      setQueueing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-950/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="social-post-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl max-h-[90vh] flex flex-col bg-white dark:bg-[#141720] border border-stone-200 dark:border-white/[0.1] rounded-2xl shadow-xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-stone-200/80 dark:border-white/[0.08] flex items-start justify-between gap-4 shrink-0">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-xs text-blue-700 dark:text-blue-400 font-semibold">
              <Share2 className="w-3.5 h-3.5 shrink-0" />
              <span>Export Éditorial Sourcé</span>
              <span aria-hidden="true" className="text-stone-300 dark:text-stone-600">·</span>
              <span className="text-stone-500 dark:text-stone-400 font-normal">
                {source.kind === 'signal' ? 'Signal économique' : 'Opportunité'}
              </span>
            </div>
            <h2
              id="social-post-modal-title"
              className="font-display text-lg font-semibold text-stone-900 dark:text-stone-100 truncate"
            >
              {sourceTitle}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer la fenêtre"
            className="cursor-pointer p-2 rounded-xl text-stone-500 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-white/[0.08] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {/* Format Toggle + Meta */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-1 bg-[#F2EFE9] dark:bg-[#0D1017] rounded-xl border border-stone-200 dark:border-white/[0.08] text-xs self-start">
              <button
                type="button"
                onClick={() => setFormat('facebook')}
                className={`cursor-pointer px-3.5 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                  format === 'facebook'
                    ? 'bg-blue-700 dark:bg-blue-600 text-white shadow-xs'
                    : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                }`}
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Post Facebook (Portée max)</span>
              </button>
              <button
                type="button"
                onClick={() => setFormat('web')}
                className={`cursor-pointer px-3.5 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                  format === 'web'
                    ? 'bg-blue-700 dark:bg-blue-600 text-white shadow-xs'
                    : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                }`}
              >
                <Globe className="w-3.5 h-3.5" />
                <span>Article Site Web (.md)</span>
              </button>
            </div>

            <span className="text-[11px] text-stone-500 dark:text-stone-400">
              {draftText.length} caractères ·{' '}
              {format === 'facebook'
                ? 'Sans lien dans le post (anti-pénalité algorithme)'
                : 'Structure SEO BLUF'}
            </span>
          </div>

          <div className="px-3.5 py-2.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/25 border border-amber-200/80 dark:border-amber-500/25 text-[11.5px] text-amber-900 dark:text-amber-200 leading-relaxed">
            <strong>Règle éditoriale avant publication :</strong> utilisez cet aperçu comme base factuelle, reformulez l’extrait média avec vos propres mots (droit de citation) et vérifiez que le sujet concerne bien l’économie ou votre audience avant de publier.
          </div>

          {/* Customizable CTA (Saved in localStorage) */}
          <div className="space-y-1.5">
            <label
              htmlFor="social-cta-input"
              className="text-xs font-medium text-stone-700 dark:text-stone-300 block"
            >
              Votre appel à l’action (WhatsApp, MP ou consigne — mémorisé automatiquement)
            </label>
            <input
              id="social-cta-input"
              type="text"
              value={ctaLine}
              onChange={(e) => setCtaLine(e.target.value)}
              placeholder="Ex: Écrivez-nous sur WhatsApp au +227... (évitez les URL dans le post Facebook)"
              className="w-full bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs rounded-xl px-3.5 py-2 focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600"
            />
          </div>

          {/* Editable Main Post / Article */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label
                htmlFor="social-post-textarea"
                className="font-semibold text-stone-900 dark:text-stone-100"
              >
                {format === 'facebook'
                  ? '1. Texte principal du post Facebook (à copier)'
                  : 'Article prêt pour votre site web (modifiable librement)'}
              </label>
              <button
                type="button"
                onClick={() => setDraftText(generatedText)}
                className="cursor-pointer text-[11px] text-blue-700 dark:text-blue-400 hover:underline"
              >
                Réinitialiser le modèle
              </button>
            </div>
            <textarea
              id="social-post-textarea"
              rows={format === 'facebook' ? 11 : 13}
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              className="w-full bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-800 dark:text-stone-200 text-xs sm:text-[13px] rounded-xl p-4 leading-relaxed focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600 font-sans"
            />
          </div>

          {/* Link-in-First-Comment Box for Facebook */}
          {format === 'facebook' && (
            <div className="pt-3 border-t border-stone-200/80 dark:border-white/[0.08] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="social-comment-textarea"
                  className="text-xs font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-1.5"
                >
                  <MessageSquare className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                  <span>2. Premier commentaire à épingler (contient les liens sources)</span>
                </label>

                <button
                  type="button"
                  onClick={handleCopyComment}
                  className="cursor-pointer px-3 py-1 text-xs font-medium text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-500/30 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap"
                >
                  {copiedComment ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Commentaire copié !</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copier le 1er commentaire</span>
                    </>
                  )}
                </button>
              </div>
              <textarea
                id="social-comment-textarea"
                rows={4}
                value={firstCommentDraft}
                onChange={(e) => setFirstCommentDraft(e.target.value)}
                className="w-full bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-800 dark:text-stone-200 text-xs rounded-xl p-3 leading-relaxed focus:outline-none focus:bg-white dark:focus:bg-[#161A24] focus:border-blue-600 font-sans"
              />
            </div>
          )}

          {/* Verified Sources Strip */}
          {sourceLinks.length > 0 && (
            <div className="pt-2 border-t border-stone-200/80 dark:border-white/[0.08] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px]">
              <span className="font-semibold text-stone-700 dark:text-stone-300">
                Sources citées :
              </span>
              {sourceLinks
                .filter((lnk) => isSafeExternalUrl(lnk.url))
                .map((lnk, idx) => (
                  <a
                    key={idx}
                    href={lnk.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline"
                  >
                    <span>{lnk.label}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                ))}
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 text-rose-900 dark:text-rose-200 text-xs">
              {errorMsg}
            </div>
          )}

          {queuedOk && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-200 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
              <span>Publication enregistrée dans À Valider & Journal pour suivi éditorial.</span>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 border-t border-stone-200/80 dark:border-white/[0.08] bg-[#F8F7F4] dark:bg-[#0D1017] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownload}
              className="cursor-pointer px-3.5 py-2 text-xs font-medium text-stone-700 dark:text-stone-200 bg-white dark:bg-[#141720] hover:bg-[#EFECE6] dark:hover:bg-white/[0.08] border border-stone-200 dark:border-white/[0.1] rounded-xl transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Télécharger ({format === 'facebook' ? '.txt' : '.md'})</span>
            </button>

            <button
              type="button"
              disabled={queueing}
              onClick={handleQueueValidation}
              className="cursor-pointer px-3.5 py-2 text-xs font-medium text-stone-700 dark:text-stone-200 bg-white dark:bg-[#141720] hover:bg-[#EFECE6] dark:hover:bg-white/[0.08] border border-stone-200 dark:border-white/[0.1] disabled:opacity-50 rounded-xl transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              {queueing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>Enregistrer dans À Valider</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleCopy}
            className="cursor-pointer px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-xl transition-colors flex items-center gap-2 whitespace-nowrap shadow-xs"
          >
            {copied ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Copié dans le presse-papiers !</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>
                  {format === 'facebook' ? 'Copier le post Facebook' : 'Copier l’article Web'}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
