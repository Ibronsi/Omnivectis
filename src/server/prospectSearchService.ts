import { CountryCode, GroundingSourceLink, ProspectSignalType } from '../types/market.ts';

export interface HarvestedProspectCandidate {
  sourceKind: 'worldbank_tender' | 'worldbank_award' | 'news' | 'osm_business';
  companyName: string;
  sectorOrActivity: string;
  location: string;
  signalType: ProspectSignalType;
  detectedSituation: string;
  publicContact: string;
  websiteUrl: string;
  sourceTitle: string;
  sourceUrl: string;
  seedCategory?: string;
  keywordHits: number;
  relevanceScore: number;
}

const WB_COUNTRY_MAP: Record<CountryCode, string> = {
  NER: 'NE',
  SEN: 'SN',
  CIV: 'CI',
  FRA: 'FR',
  USA: 'US',
};

const COUNTRY_LABEL_MAP: Record<CountryCode, string> = {
  NER: 'Niger',
  SEN: 'Sénégal',
  CIV: "Côte d'Ivoire",
  FRA: 'France',
  USA: 'États-Unis',
};

const FRENCH_STOP_WORDS = new Set([
  'pour', 'avec', 'dans', 'sans', 'sous', 'chez', 'entre', 'vers', 'afin',
  'creation', 'création', 'mise', 'place', 'gestion', 'service', 'services',
  'plateforme', 'solution', 'solutions', 'offre', 'offres', 'idee', 'idée',
  'business', 'entreprise', 'entreprises', 'societe', 'société', 'pme',
  'locale', 'locales', 'local', 'locaux', 'leger', 'legere', 'légère',
  'légers', 'saas', 'b2b', 'b2c', 'digital', 'digitale', 'numerique',
  'numérique', 'aide', 'aider', 'vous', 'votre', 'vos', 'notre', 'leur',
  'leurs', 'cette', 'sont', 'etre', 'être', 'faire', 'plus', 'tres', 'très',
  'tout', 'tous', 'toutes', 'une', 'des', 'les', 'aux', 'par', 'sur', 'est',
  'qui', 'que', 'quoi', 'dont', 'mais', 'donc', 'alors', 'comme', 'pack',
  'visibilite', 'visibilité', 'logiciel', 'application', 'appli', 'outil',
  'outils', 'suivi', 'systeme', 'système', 'automatisation', 'prospection',
  'client', 'clients', 'rapide', 'temps', 'reel', 'réel', 'destockage',
  'déstockage', 'fabricant', 'fabricants', 'europeen', 'européen',
  'europeens', 'européens', 'gerant', 'gérant', 'souhaitant', 'permettant',
  'activite', 'activites', 'lié', 'lies', 'toute', 'cote', 'côté',
]);

// Maps French noun/adjective forms typed by users to concrete searchable directory/POI terms
const WORD_CANONICAL_MAP: Record<string, string> = {
  restauration: 'restaurant',
  restaurants: 'restaurant',
  restaurateur: 'restaurant',
  hotellerie: 'hotel',
  hotels: 'hotel',
  hebergement: 'hotel',
  pharmacies: 'pharmacie',
  cliniques: 'clinique',
  hopitaux: 'hopital',
  supermarches: 'supermarche',
  boulangeries: 'boulangerie',
  patisseries: 'boulangerie',
  boutiques: 'boutique',
  magasins: 'magasin',
  transports: 'transport',
  transporteur: 'transport',
  transporteurs: 'transport',
  livraisons: 'livraison',
  livreur: 'livraison',
  livreurs: 'livraison',
  coursier: 'livraison',
  coursiers: 'livraison',
  voyages: 'voyage',
  immobiliers: 'immobilier',
  agricoles: 'agriculture',
  comptables: 'comptable',
  banques: 'banque',
  assurances: 'assurance',
};

// Domain + adjacent-buyer expansions: captures both operators AND commercial clients who need the solution
const SECTOR_EXPANSIONS: { triggers: string[]; terms: string[] }[] = [
  {
    triggers: [
      'livraison', 'colis', 'coursier', 'expedition', 'expédition', 'dispatch',
      'repas', 'commande', 'commandes', 'delivery', 'trajetflow', 'lastmile',
    ],
    terms: ['livraison', 'restaurant', 'hotel', 'supermarche', 'pharmacie', 'boulangerie', 'transport', 'logistique'],
  },
  {
    triggers: [
      'trajet', 'trajets', 'transport', 'logistique', 'flotte', 'fret',
      'transit', 'camion', 'bus', 'taxi', 'vehicule', 'véhicule',
      'mobilite', 'mobilité', 'routier', 'passager', 'passagers',
      'fleet', 'logistics',
    ],
    terms: ['transport', 'logistique', 'transit', 'voyage', 'livraison', 'supermarche', 'hotel', 'restaurant'],
  },
  {
    triggers: [
      'restaurant', 'restauration', 'traiteur', 'fast', 'food', 'cafe', 'café', 'repas',
    ],
    terms: ['restaurant', 'boulangerie', 'hotel', 'supermarche', 'traiteur'],
  },
  {
    triggers: [
      'hotel', 'hôtel', 'hotellerie', 'hôtellerie', 'hebergement', 'hébergement', 'tourisme', 'auberge',
    ],
    terms: ['hotel', 'restaurant', 'voyage', 'tourisme'],
  },
  {
    triggers: [
      'sante', 'santé', 'clinique', 'hopital', 'hôpital', 'pharmacie',
      'medical', 'médical', 'medecin', 'médecin', 'laboratoire', 'patient',
      'patients', 'dentaire', 'cabinet',
    ],
    terms: ['clinique', 'hopital', 'pharmacie', 'medical', 'laboratoire'],
  },
  {
    triggers: [
      'solaire', 'energie', 'énergie', 'electricite', 'électricité',
      'photovoltaique', 'photovoltaïque', 'panneau', 'batterie', 'cleantech',
      'climat', 'groupe', 'electrogene',
    ],
    terms: ['solaire', 'energie', 'electrique', 'photovoltaique'],
  },
  {
    triggers: [
      'btp', 'construction', 'immobilier', 'batiment', 'bâtiment', 'travaux',
      'chantier', 'architecture', 'genie', 'génie', 'ciment', 'materiaux',
    ],
    terms: ['construction', 'btp', 'immobilier', 'genie', 'ingenierie', 'batiment'],
  },
  {
    triggers: [
      'commerce', 'boutique', 'magasin', 'supermarche', 'supermarché',
      'grossiste', 'distribution', 'import', 'export', 'negoce', 'négoce',
      'stock', 'marchandise', 'textile', 'vetement', 'vêtement', 'retail',
    ],
    terms: ['supermarche', 'commerce', 'distribution', 'import', 'magasin', 'boutique', 'negoce'],
  },
  {
    triggers: [
      'finance', 'comptable', 'comptabilite', 'comptabilité', 'audit',
      'banque', 'assurance', 'microfinance', 'tresorerie', 'trésorerie',
      'facture', 'fiscal', 'crsm', 'csrd',
    ],
    terms: ['comptable', 'audit', 'finance', 'banque', 'assurance', 'microfinance'],
  },
  {
    triggers: [
      'agriculture', 'agritech', 'agricole', 'ferme', 'elevage', 'élevage',
      'intrant', 'intrants', 'semence', 'engrais', 'recolte', 'récolte', 'agro',
    ],
    terms: ['agriculture', 'agro', 'ferme', 'elevage', 'cooperative'],
  },
  {
    triggers: [
      'whatsapp', 'maps', 'marketing', 'communication', 'agence', 'publicite',
      'publicité', 'web', 'site', 'informatique', 'reseaux', 'réseaux',
    ],
    terms: ['restaurant', 'hotel', 'clinique', 'pharmacie', 'supermarche', 'agence', 'boutique'],
  },
];

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeAscii(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function extractSearchTerms(
  text: string,
  extraBuyerCategories: string[] = []
): {
  explicitTerms: string[];
  sectorTerms: string[];
  allMatchTerms: string[];
} {
  const normalized = normalizeAscii(text).replace(/[^a-z0-9\s]/g, ' ');
  const tokens = normalized
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !FRENCH_STOP_WORDS.has(w))
    .map((w) => WORD_CANONICAL_MAP[w] || w);

  const explicitTerms = Array.from(new Set(tokens)).slice(0, 10);

  const sectorTermsSet = new Set<string>();
  for (const cat of extraBuyerCategories) {
    const normCat = normalizeAscii(cat).replace(/[^a-z0-9\s]/g, ' ').trim();
    if (normCat.length >= 3) {
      for (const part of normCat.split(/\s+/)) {
        if (part.length >= 3 && !FRENCH_STOP_WORDS.has(part)) {
          sectorTermsSet.add(WORD_CANONICAL_MAP[part] || part);
        }
      }
    }
  }

  for (const cluster of SECTOR_EXPANSIONS) {
    const matched = cluster.triggers.some((trig) => {
      const nTrig = normalizeAscii(trig);
      return tokens.some((tok) => tok === nTrig || tok.includes(nTrig) || nTrig.includes(tok));
    });
    if (matched) {
      for (const term of cluster.terms) {
        sectorTermsSet.add(term);
      }
    }
  }

  const sectorTerms = Array.from(sectorTermsSet).slice(0, 12);
  // Prioritize user-explicit terms + expanded sector/adjacent-buyer terms without losing either
  const allMatchTerms = Array.from(new Set([...explicitTerms, ...sectorTerms])).slice(0, 20);
  return { explicitTerms, sectorTerms, allMatchTerms };
}

function countKeywordMatches(haystack: string, matchTerms: string[]): number {
  if (!haystack || matchTerms.length === 0) return 0;
  const norm = normalizeAscii(haystack);
  let hits = 0;
  for (const kw of matchTerms) {
    if (kw.length >= 3 && norm.includes(kw)) {
      hits += 1;
    }
  }
  return hits;
}

function parseAwardedBidders(noticeTextHtml: string): { name: string; contact: string }[] {
  if (!noticeTextHtml) return [];
  const plain = decodeXmlEntities(
    noticeTextHtml
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  );
  const idx = plain.search(/Awarded Bidder\(s\)|Name and Address of|Soumissionnaire\(s\) retenu\(s\)/i);
  if (idx === -1) return [];
  const slice = plain.slice(idx, idx + 1500);
  const lines = slice
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const results: { name: string; contact: string }[] = [];
  for (let i = 1; i < lines.length && results.length < 3; i++) {
    const line = lines[i];
    if (/^(Evaluated|Rejected|Bid Price|Contract Signature|Country:|Duration)/i.test(line)) continue;
    const firmMatch = line.match(/^([A-Z0-9][A-Za-z0-9À-ÿ\s.&,'\-/()]{2,60}?)\s*(?:\(\d+\))?$/);
    if (firmMatch) {
      const name = firmMatch[1].trim();
      if (name.length >= 3 && !/^(Name|Address|Country|Tel|BP|Awarded)/i.test(name)) {
        const nextLine = lines[i + 1] || '';
        const telMatch = (line + ' ' + nextLine).match(/(?:T[ée]l|Phone|Tel)\s*[:.]?\s*([+()\d\s\-./]{7,24})/i);
        results.push({
          name,
          contact: telMatch ? telMatch[1].trim() : '',
        });
      }
    }
  }
  return results;
}

async function harvestWorldBankProcurement(
  countryCode: CountryCode,
  cityOrZone: string,
  matchTerms: string[],
  signalFocus: string
): Promise<HarvestedProspectCandidate[]> {
  const wbCode = WB_COUNTRY_MAP[countryCode] || 'NE';
  const countryName = COUNTRY_LABEL_MAP[countryCode] || 'Niger';
  const candidates: HarvestedProspectCandidate[] = [];

  try {
    const urls = [
      `https://search.worldbank.org/api/v2/procnotices?format=json&rows=15&project_ctry_code=${wbCode}&notice_type=Invitation%20for%20Bids`,
      `https://search.worldbank.org/api/v2/procnotices?format=json&rows=15&project_ctry_code=${wbCode}&notice_type=Request%20for%20Expression%20of%20Interest`,
      `https://search.worldbank.org/api/v2/procnotices?format=json&rows=15&project_ctry_code=${wbCode}`,
    ];

    const responses = await Promise.allSettled(
      urls.map((u) =>
        fetch(u, { signal: AbortSignal.timeout(5500) }).then((r) => (r.ok ? r.json() : null))
      )
    );

    const seenIds = new Set<string>();
    const notices: any[] = [];
    for (const res of responses) {
      if (res.status === 'fulfilled' && Array.isArray(res.value?.procnotices)) {
        for (const n of res.value.procnotices) {
          if (n?.id && !seenIds.has(n.id)) {
            seenIds.add(n.id);
            notices.push(n);
          }
        }
      }
    }

    for (const n of notices) {
      const noticeUrl = `https://projects.worldbank.org/en/projects-operations/procurement-detail/${n.id}`;
      const desc = decodeXmlEntities(String(n.bid_description || n.project_name || '')).slice(0, 260);
      const dateLabel = n.noticedate ? ` (${n.noticedate})` : '';
      const isAward = String(n.notice_type || '').toLowerCase().includes('award');

      if (isAward) {
        const winners = parseAwardedBidders(String(n.notice_text || ''));
        for (const w of winners) {
          const keywordHits = countKeywordMatches(`${w.name} ${desc} ${n.project_name || ''}`, matchTerms);
          const relevanceScore =
            keywordHits > 0
              ? keywordHits * 10 + (signalFocus === 'expansion' ? 5 : 3) + (w.contact ? 2 : 0)
              : signalFocus === 'appel_offres'
              ? 2
              : 1;
          candidates.push({
            sourceKind: 'worldbank_award',
            companyName: decodeXmlEntities(w.name),
            sectorOrActivity: decodeXmlEntities(String(n.project_name || 'Marchés & Exécution de projets')).slice(0, 80),
            location: decodeXmlEntities(`${cityOrZone || countryName}`),
            signalType: 'expansion',
            detectedSituation: `Attributaire d’un contrat officiel${dateLabel} : ${desc}`,
            publicContact: decodeXmlEntities(w.contact),
            websiteUrl: '',
            sourceTitle: `Banque Mondiale · Attribution ${n.id}`,
            sourceUrl: noticeUrl,
            seedCategory: 'marches_publics',
            keywordHits,
            relevanceScore,
          });
        }
      } else {
        const orgName = decodeXmlEntities(String(n.contact_organization || n.project_name || ''));
        if (!orgName || orgName.length < 3) continue;
        const contactParts = [
          typeof n.contact_email === 'string' ? n.contact_email.trim() : '',
          typeof n.contact_phone_no === 'string' ? n.contact_phone_no.trim() : '',
        ].filter(Boolean);
        const publicContact = contactParts[0] || '';
        const keywordHits = countKeywordMatches(`${orgName} ${desc} ${n.project_name || ''}`, matchTerms);
        const relevanceScore =
          keywordHits > 0
            ? keywordHits * 10 + (signalFocus === 'appel_offres' ? 6 : 3) + (publicContact ? 2 : 0)
            : signalFocus === 'appel_offres'
            ? 2
            : 1;
        candidates.push({
          sourceKind: 'worldbank_tender',
          companyName: orgName,
          sectorOrActivity: decodeXmlEntities(String(n.project_name || 'Projet / Appel d’offres')).slice(0, 80),
          location: decodeXmlEntities(String(n.contact_address || cityOrZone || countryName)).slice(0, 90),
          signalType: 'appel_offres',
          detectedSituation: `${n.notice_type || 'Avis de marché'}${dateLabel} : ${desc}`,
          publicContact,
          websiteUrl:
            typeof n.contact_web_url === 'string' && /^https?:\/\//i.test(n.contact_web_url)
              ? n.contact_web_url.trim()
              : '',
          sourceTitle: `Banque Mondiale · Avis ${n.id}`,
          sourceUrl: noticeUrl,
          seedCategory: 'marches_publics',
          keywordHits,
          relevanceScore,
        });
      }
    }
  } catch {
    // non-fatal
  }

  return candidates;
}

function unwrapArticleUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.includes('bing.com') && parsed.searchParams.get('url')) {
      const target = parsed.searchParams.get('url')!;
      if (/^https?:\/\//i.test(target)) return target;
    }
  } catch {
    // keep rawUrl
  }
  return rawUrl;
}

function parseRssItems(xml: string): { title: string; link: string; source: string; pubDate: string }[] {
  const items: { title: string; link: string; source: string; pubDate: string }[] = [];
  const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
  for (const block of itemMatches.slice(0, 15)) {
    const title = decodeXmlEntities(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '');
    const rawLink = decodeXmlEntities(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '');
    const link = unwrapArticleUrl(rawLink);
    const source = decodeXmlEntities(block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || 'Presse économique');
    const pubDate = decodeXmlEntities(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '');
    if (title && /^https?:\/\//i.test(link)) {
      items.push({ title, link, source, pubDate });
    }
  }
  return items;
}

async function harvestNewsSignals(
  countryCode: CountryCode,
  cityOrZone: string,
  queryTerms: string[],
  matchTerms: string[],
  signalFocus: string
): Promise<HarvestedProspectCandidate[]> {
  const countryName = COUNTRY_LABEL_MAP[countryCode] || 'Niger';
  const focusTerm =
    signalFocus === 'appel_offres'
      ? '"appel d\'offres" OR marché'
      : signalFocus === 'recrutement'
      ? 'recrutement OR "recrute" OR emploi'
      : signalFocus === 'expansion'
      ? 'investissement OR lancement OR ouverture OR extension'
      : 'entreprise OR société OR PME OR projet';
  const topicTerm = queryTerms.slice(0, 5).join(' OR ');
  const googleQuery = `${cityOrZone || countryName}${topicTerm ? ` (${topicTerm})` : ''} (${focusTerm})`;
  const bingQuery = `"${countryName}"${topicTerm ? ` (${topicTerm})` : ' entreprise PME'}`;

  const feedUrls = [
    `https://news.google.com/rss/search?q=${encodeURIComponent(googleQuery)}&hl=fr&gl=FR&ceid=FR:fr`,
    `https://www.bing.com/news/search?q=${encodeURIComponent(bingQuery)}&format=rss`,
  ];

  const countryNorm = normalizeAscii(countryName);
  const cityToken = normalizeAscii((cityOrZone.split(',')[0] || '').trim());

  const candidates: HarvestedProspectCandidate[] = [];
  const results = await Promise.allSettled(
    feedUrls.map((u) =>
      fetch(u, { signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.text() : ''))
    )
  );

  for (const res of results) {
    if (res.status !== 'fulfilled' || !res.value) continue;
    const items = parseRssItems(res.value);
    for (const item of items) {
      const cleanTitle = item.title.replace(/\s+-\s+[^-]+$/, '').trim();
      const titleNorm = normalizeAscii(cleanTitle);
      const mentionsLocation =
        titleNorm.includes(countryNorm) || (cityToken.length >= 3 && titleNorm.includes(cityToken));
      if (!mentionsLocation) continue;

      const keywordHits = countKeywordMatches(cleanTitle, matchTerms);
      if (matchTerms.length > 0 && keywordHits === 0) continue;

      candidates.push({
        sourceKind: 'news',
        companyName: cleanTitle.slice(0, 95),
        sectorOrActivity: `Actualité économique · ${item.source}`,
        location: cityOrZone || countryName,
        signalType:
          signalFocus === 'recrutement'
            ? 'recrutement'
            : signalFocus === 'appel_offres'
            ? 'appel_offres'
            : 'publication',
        detectedSituation: `${cleanTitle}${item.pubDate ? ` (${item.pubDate.slice(0, 16)})` : ''}`,
        publicContact: '',
        websiteUrl: '',
        sourceTitle: `${item.source}`,
        sourceUrl: item.link,
        seedCategory: 'presse',
        keywordHits,
        relevanceScore: keywordHits * 8 + 4,
      });
    }
  }

  return candidates;
}

const EXCLUDED_OSM_CATEGORIES = new Set([
  'highway',
  'boundary',
  'place',
  'natural',
  'waterway',
  'landuse',
  'railway',
]);

const EXCLUDED_OSM_TYPES = new Set([
  'bus_stop',
  'crossing',
  'traffic_signals',
  'residential',
  'tertiary',
  'secondary',
  'primary',
  'place_of_worship',
  'mosque',
  'church',
  'cemetery',
  'park',
  'playground',
  'government',
  'police',
  'post_box',
]);

const GENERIC_NON_DISTINCT_NAMES = new Set([
  'restaurant',
  'hotel',
  'hôtel',
  'boulangerie',
  'pharmacie',
  'supermarche',
  'supermarché',
  'boutique',
  'magasin',
  'clinique',
  'station',
  'transport',
  'agence',
]);

async function harvestOsmBusinesses(
  countryCode: CountryCode,
  cityOrZone: string,
  explicitTerms: string[],
  sectorTerms: string[],
  matchTerms: string[]
): Promise<HarvestedProspectCandidate[]> {
  const countryName = COUNTRY_LABEL_MAP[countryCode] || 'Niger';
  const zone = cityOrZone || countryName;

  // Put sectorTerms + explicitTerms in interleaved order so neither pushes the other out
  const interleavedSeeds: string[] = [];
  const maxLen = Math.max(explicitTerms.length, sectorTerms.length);
  for (let i = 0; i < maxLen; i++) {
    if (explicitTerms[i]) interleavedSeeds.push(explicitTerms[i]);
    if (sectorTerms[i]) interleavedSeeds.push(sectorTerms[i]);
  }
  const querySeeds = Array.from(new Set(interleavedSeeds)).slice(0, 8);
  const queries =
    querySeeds.length > 0
      ? querySeeds.map((term) => `${term} ${zone}`)
      : [`entreprise ${zone}`, `societe ${zone}`, `agence ${zone}`];

  const candidates: HarvestedProspectCandidate[] = [];
  const seenOsm = new Set<string>();

  const results = await Promise.allSettled(
    queries.map((q, queryIdx) =>
      fetch(
        `https://nominatim.openstreetmap.org/search?format=jsonv2&extratags=1&addressdetails=1&limit=15&q=${encodeURIComponent(q)}`,
        {
          headers: { 'User-Agent': 'OmniVectis/1.0 (business-intelligence)' },
          signal: AbortSignal.timeout(5500),
        }
      )
        .then((r) => (r.ok ? r.json() : []))
        .then((places) => ({ seedTerm: querySeeds[queryIdx] || '', places }))
    )
  );

  for (const res of results) {
    if (res.status !== 'fulfilled' || !Array.isArray(res.value?.places)) continue;
    const { seedTerm, places } = res.value;

    for (const place of places) {
      const name = String(place?.name || '').trim();
      if (!name || name.length < 2) continue;
      if (GENERIC_NON_DISTINCT_NAMES.has(name.toLowerCase())) continue;
      if (EXCLUDED_OSM_CATEGORIES.has(String(place?.category || '').toLowerCase())) continue;
      if (EXCLUDED_OSM_TYPES.has(String(place?.type || '').toLowerCase())) continue;
      if (/en construction|rond[- ]point|carrefour|avenue|boulevard/i.test(name)) continue;

      const key = name.toLowerCase();
      if (seenOsm.has(key)) continue;
      seenOsm.add(key);

      const extras = place?.extratags || {};
      const phone = String(extras['contact:phone'] || extras.phone || '').trim();
      const email = String(extras['contact:email'] || extras.email || '').trim();
      const website = String(extras['contact:website'] || extras.website || '').trim();
      const validWebsite = /^https?:\/\//i.test(website) ? website : '';
      const publicContact = email || phone || '';

      const categoryLabel = [place.category, place.type]
        .filter(Boolean)
        .join(' / ')
        .replace(/_/g, ' ');
      const addrCity =
        place?.address?.city ||
        place?.address?.town ||
        place?.address?.state ||
        zone;
      const osmUrl =
        place?.osm_type && place?.osm_id
          ? `https://www.openstreetmap.org/${place.osm_type}/${place.osm_id}`
          : 'https://www.openstreetmap.org/';

      const directHits = countKeywordMatches(`${name} ${categoryLabel} ${place.display_name || ''}`, matchTerms);
      const isBusinessPoi = ['office', 'amenity', 'shop', 'tourism', 'craft', 'company'].includes(
        String(place?.category || '').toLowerCase()
      );
      const effectiveHits = directHits > 0 ? directHits : seedTerm && isBusinessPoi ? 1 : 0;
      if (effectiveHits === 0) continue;

      const relevanceScore =
        directHits * 10 +
        (isBusinessPoi ? 8 : 4) +
        (publicContact ? 3 : 0) +
        (validWebsite ? 2 : 0);

      candidates.push({
        sourceKind: 'osm_business',
        companyName: name,
        sectorOrActivity: categoryLabel || 'Entreprise / Établissement local',
        location: `${addrCity}, ${countryName}`,
        signalType: 'entreprise_locale',
        detectedSituation: `Établissement local actif (${categoryLabel || 'entreprise'}) : ${String(place.display_name || name).slice(0, 180)}`,
        publicContact,
        websiteUrl: validWebsite,
        sourceTitle: `OpenStreetMap · ${name}`,
        sourceUrl: osmUrl,
        seedCategory: seedTerm || 'local',
        keywordHits: effectiveHits,
        relevanceScore,
      });
    }
  }

  return candidates;
}

function interleaveByCategory(sorted: HarvestedProspectCandidate[]): HarvestedProspectCandidate[] {
  const buckets = new Map<string, HarvestedProspectCandidate[]>();
  for (const item of sorted) {
    const key = item.seedCategory || item.sourceKind;
    const list = buckets.get(key) || [];
    list.push(item);
    buckets.set(key, list);
  }

  const diversified: HarvestedProspectCandidate[] = [];
  let added = true;
  while (added && diversified.length < 24) {
    added = false;
    for (const [, list] of buckets.entries()) {
      const next = list.shift();
      if (next) {
        diversified.push(next);
        added = true;
        if (diversified.length >= 24) break;
      }
    }
  }
  return diversified;
}

export async function harvestRealProspectCandidates(params: {
  opportunityTitle: string;
  offerDescription: string;
  countryCode: CountryCode;
  cityOrZone: string;
  signalFocus: string;
  extraBuyerCategories?: string[];
}): Promise<{
  candidates: HarvestedProspectCandidate[];
  groundingSources: GroundingSourceLink[];
}> {
  const { explicitTerms, sectorTerms, allMatchTerms } = extractSearchTerms(
    `${params.opportunityTitle} ${params.offerDescription}`,
    params.extraBuyerCategories || []
  );
  const newsQueryTerms = sectorTerms.length > 0 ? sectorTerms : explicitTerms;

  const [wbList, newsList, osmList] = await Promise.all([
    harvestWorldBankProcurement(params.countryCode, params.cityOrZone, allMatchTerms, params.signalFocus),
    harvestNewsSignals(params.countryCode, params.cityOrZone, newsQueryTerms, allMatchTerms, params.signalFocus),
    harvestOsmBusinesses(params.countryCode, params.cityOrZone, explicitTerms, sectorTerms, allMatchTerms),
  ]);

  const allCollected = [...osmList, ...newsList, ...wbList];
  const strictlyRelevant = allCollected.filter((c) => c.keywordHits > 0);

  const pool =
    strictlyRelevant.length > 0
      ? strictlyRelevant
      : params.signalFocus === 'appel_offres'
      ? wbList
      : [];

  const sorted = pool.sort((a, b) => b.relevanceScore - a.relevanceScore);

  const normalizeOrgKey = (name: string) =>
    normalizeAscii(name).replace(/[^a-z0-9]/g, '').trim();

  const uniqueCandidates: HarvestedProspectCandidate[] = [];
  const seenOrgKeys = new Set<string>();
  for (const c of sorted) {
    const key = normalizeOrgKey(c.companyName);
    if (!key || seenOrgKeys.has(key)) continue;
    seenOrgKeys.add(key);
    uniqueCandidates.push(c);
  }

  const combined = interleaveByCategory(uniqueCandidates).slice(0, 24);

  const groundingSources: GroundingSourceLink[] = [];
  const seenUris = new Set<string>();
  for (const c of combined) {
    if (c.sourceUrl && !seenUris.has(c.sourceUrl)) {
      seenUris.add(c.sourceUrl);
      groundingSources.push({ title: c.sourceTitle, uri: c.sourceUrl });
    }
  }

  return {
    candidates: combined,
    groundingSources: groundingSources.slice(0, 8),
  };
}
