// ---------------------------------------------------------------
// /api/rh-suivi et /api/rh-export — onglets du "Dashboard RH" Metabase (id 39)
//   rh-suivi  : Acompte et saisie, Commande Swile, Check RH paie, Expiration identité
//   rh-export : Export de paie, Export DPAE (valeurs au format Silae : silae-format.js)
// Chaque onglet = une ou plusieurs cartes du dashboard, appelées avec les
// filtres du dashboard (cf. runDashcardQuery). Pas de SQL du projet ici : la
// logique reste celle des cartes Metabase (source de vérité unique).
// ---------------------------------------------------------------
import { runDashcardQuery, fetchDashboardParamValues, requireConfig, jsonResponse } from './metabase.js';
import { EXCLUDED_CLIENT_NAMES } from './excluded-clients.js';
import { formatSilae, newSilaeContext, silaeNote } from './silae-format.js';
import { addPrimeByod } from './byod.js';
import { applyRrhCozlab, applyRrhAbsences, applyRrhHeuresTravaillees, filterRrhClient } from './rrh-cozlab.js';
import { addRrhCheckIds } from './rrh-check.js';

// Filtres du dashboard 39 : id Metabase + type + forme de la valeur attendue.
const FILTERS = {
  date: { id: '5c991c36', type: 'date/all-options', list: false },
  code: { id: 'c00e6f0c', type: 'string/contains', list: true },
  nom: { id: '8201c7ff', type: 'string/=', list: true },
  client: { id: 'ff6d4236', type: 'string/=', list: true },
  tr: { id: '712d205c', type: 'string/=', list: true },
};

// dashcard = id de la carte dans le dashboard, card = id de la question.
// filters = filtres du dashboard réellement branchés sur cette carte.
const TABS = {
  suivi: {
    acompte: { cards: [{ title: 'Acompte et saisie', dashcard: 686, card: 552, filters: ['date', 'nom', 'code'] }] },
    swile: { cards: [{ title: 'Commande Swile', dashcard: 355, card: 278, filters: ['date', 'tr', 'nom'] }] },
    check: { cards: [{ title: 'Check RH paie', dashcard: 644, card: 519, filters: ['date', 'code', 'client', 'nom'] }] },
    identite: {
      cards: [{ title: 'Expiration identité', dashcard: 687, card: 553, filters: [], postFilters: ['nom'] }],
      note: "Liste les salariés qui sont planifiés sur une mission dans les 50 prochains jours et dont la date de validité du document renseigné dans le dossier est vide ou expire dans les 30 prochains jours.",
    },
  },
  export: {
    paie: {
      cards: [
        // la carte n'a que le filtre date : mission (colonne « Codes analytiques ») et salarié sont appliqués après coup
        { title: 'Export de paie', dashcard: 351, card: 290, filters: ['date'], postFilters: ['nom', 'code:Codes analytiques'] },
        // feuille 2 : absences des salariés présents sur la feuille 1 (mêmes filtres mission / salarié), d'où le restrictTo
        { title: 'Absences (export paie 2)', dashcard: 665, card: 540, filters: ['date', 'client'], restrictTo: { from: 0, key: 'matricule', fromKey: 'Matricule' } },
      ],
    },
    dpae: { cards: [{ title: 'Export DPAE', dashcard: 502, card: 384, filters: ['date', 'code'], postFilters: ['nom'] }] },
  },
};

const RE_DATE_PRESET = /^(today|yesterday|past7days|past30days|thisweek|lastweek|thismonth|lastmonth|thisyear|lastyear)$/;
const RE_DATE_RANGE = /^\d{4}-\d{2}-\d{2}(~\d{4}-\d{2}-\d{2})?$/;
const RE_CODE_MISSION = /^[A-Za-z0-9_-]{1,30}$/;

function readFilterValue(url, key) {
  const raw = url.searchParams.get(key);
  if (raw == null || raw === '') return { value: null };
  if (key === 'date') {
    if (!RE_DATE_PRESET.test(raw) && !RE_DATE_RANGE.test(raw)) return { error: 'date invalide' };
    return { value: raw };
  }
  if (key === 'code') {
    if (!RE_CODE_MISSION.test(raw)) return { error: 'code mission invalide' };
    return { value: raw };
  }
  const v = String(raw).trim().slice(0, 100);
  // Ces valeurs partent dans un paramètre Metabase structuré (pas dans du SQL),
  // on écarte seulement les caractères de contrôle.
  if (/[\u0000-\u001f]/.test(v)) return { error: `${key} invalide` };
  return { value: v };
}

function buildParameters(url, filterKeys) {
  const parameters = [];
  for (const key of filterKeys) {
    const { value, error } = readFilterValue(url, key);
    if (error) return { error };
    if (value == null) continue;
    const f = FILTERS[key];
    parameters.push({ id: f.id, type: f.type, value: f.list ? [value] : value });
  }
  return { parameters };
}

// Les cartes ne permettent pas de filtrer les clients exclus en amont : quand
// une colonne "Clients → Nom" est présente, on écarte ces lignes après coup
// (même logique que /api/rm-missions).
// Via le dashboard, la carte « Export Paie 2 » renvoie les noms de colonnes affichés (« Type Absence → Code », « Absences → Fin: Jour »,
// « … → Matricule »…) et non code / fin / debut / libelle / matricule : on les ramène aux noms attendus par le format Silae.
function normalizeAbsenceKeys(rows) {
  if (!Array.isArray(rows)) return [];
  const map = (k) => {
    if (['code', 'VALEUR', 'fin', 'debut', 'libelle', 'matricule'].includes(k)) return k;
    const l = k.toLowerCase();
    if (/matricule/.test(l)) return 'matricule';
    if (/fin(\b|:)/.test(l)) return 'fin';
    if (/deb/.test(l)) return 'debut';
    if (/libell/.test(l)) return 'libelle';
    if (/code/.test(l)) return 'code';
    if (/valeur/.test(l)) return 'VALEUR';
    return k;
  };
  return rows.map((r) => Object.fromEntries(Object.entries(r || {}).map(([k, v]) => [map(k), v])));
}

function dropExcludedClients(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.filter((r) => !(r && EXCLUDED_CLIENT_NAMES.includes(r['Clients → Nom'])));
}

// keys : 'nom' (tous les mots saisis doivent figurer dans la ligne, dans n'importe quel ordre : « dupont jean » trouve « Jean DUPONT »)
// ou 'code:<colonne>' (contient, sur une colonne précise).
function applyPostFilters(rows, url, keys) {
  if (!keys || !keys.length) return rows;
  let out = rows;
  for (const spec of keys) {
    const [key, col] = spec.split(':');
    const { value } = readFilterValue(url, key);
    if (value == null) continue;
    const needle = String(value).toLowerCase();
    if (col) { out = out.filter((r) => r && r[col] != null && String(r[col]).toLowerCase().includes(needle)); continue; }
    const tokens = needle.split(/\s+/).filter(Boolean);
    out = out.filter((r) => { const txt = Object.values(r || {}).filter((x) => x != null).join(' ').toLowerCase(); return tokens.every((t) => txt.includes(t)); });
  }
  return out;
}

async function handleRhCards(url, env, group) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const tabKey = url.searchParams.get('tab') || '';
  const tab = Object.prototype.hasOwnProperty.call(TABS[group], tabKey) ? TABS[group][tabKey] : null;
  if (!tab) return jsonResponse({ error: 'onglet inconnu' }, 400);

  try {
    // 1) cartes autonomes, 2) cartes dépendantes (restrictTo) : appelées ensuite, sur le mois de paie des lignes de la carte de départ
    const results = new Array(tab.cards.length);
    const raw = [];
    const post = (c) => [...new Set([...(c.postFilters || []), ...(c.filters.includes('nom') ? ['nom'] : [])])];
    const indep = tab.cards.map((c, i) => [c, i]).filter(([c]) => !c.restrictTo);
    const calls = [];
    for (const [c] of indep) {
      // le filtre « nom » des cartes est une égalité exacte : on le remplace par une recherche partielle appliquée après coup
      const { parameters, error } = buildParameters(url, c.filters.filter((k) => k !== 'nom'));
      if (error) return jsonResponse({ error }, 400);
      calls.push(runDashcardQuery(env, c.dashcard, c.card, parameters, tabKey === 'paie'));
    }
    const first = await Promise.all(calls);
    indep.forEach(([c, i], k) => { results[i] = first[k]; raw[i] = applyPostFilters(dropExcludedClients(first[k]), url, post(c)); });
    // Export de paie : +0,60 € par jour travaillé en prime exceptionnelle si charte BYOD acceptée (cf. byod.js)
    // /rrh (src=rrh) : filtre client aussi sur la feuille 1 (la carte 290 ne l'a pas), pour que les deux onglets portent sur les mêmes missions
    if (group === 'export' && tabKey === 'paie' && raw[0] && url.searchParams.get('src') === 'rrh') raw[0] = await filterRrhClient(env, raw[0], readFilterValue(url, 'client').value);
    let byodDebug = null;
    if (group === 'export' && tabKey === 'paie' && raw[0]) { const b = await addPrimeByod(env, raw[0], url, { rrh: url.searchParams.get('src') === 'rrh' }); raw[0] = b.rows; byodDebug = b.dbg; }
    // /rrh seulement (src=rrh) : mutuelle et primes de mission lues dans CozLab (cf. rrh-cozlab.js)
    if (group === 'export' && tabKey === 'paie' && raw[0] && url.searchParams.get('src') === 'rrh') raw[0] = await applyRrhCozlab(env, raw[0], url);
    const rrhCtx = {}; // absences par salarié / mission / mois (feuille 2), pour les heures travaillées
    for (let i = 0; i < tab.cards.length; i++) {
      const c = tab.cards[i];
      if (!c.restrictTo) continue;
      const src = raw[c.restrictTo.from] || [];
      if (!src.length) { results[i] = []; raw[i] = []; continue; }
      // période : exactement celle choisie dans le filtre de la page
      const { parameters, error } = buildParameters(url, c.filters);
      if (error) return jsonResponse({ error }, 400);
      const res = normalizeAbsenceKeys(await runDashcardQuery(env, c.dashcard, c.card, parameters, tabKey === 'paie'));
      results[i] = res;
      const ids = new Set(src.map((r) => String(r[c.restrictTo.fromKey] ?? '').trim()));
      raw[i] = applyPostFilters(dropExcludedClients(res), url, post(c)).filter((r) => ids.has(String(r[c.restrictTo.key] ?? '').trim()));
      // /rrh seulement : mêmes missions que la feuille 1, retard 000 => 630, séries « 1-1 », heures maladie alignées (cf. rrh-cozlab.js)
      if (group === 'export' && tabKey === 'paie' && url.searchParams.get('src') === 'rrh') raw[i] = await applyRrhAbsences(env, raw[i], raw[0], url, rrhCtx);
    }
    // /rrh, /arh, /drh (src=rrh) : « Heures travaillées » (heures réelles, +1 h RE sur 4 jours/semaine) et heures complémentaires 25 % / 50 % (seuils 35 h / 43 h par semaine), colonnes N à U retirées
    if (group === 'export' && tabKey === 'paie' && raw[0] && url.searchParams.get('src') === 'rrh') raw[0] = await applyRrhHeuresTravaillees(env, raw[0], url, rrhCtx);
    // /rrh (src=rrh), Check RH paie : id du lot et de la mission pour les liens vers l'admin CozApp (cf. rrh-check.js)
    if (group === 'suivi' && tabKey === 'check' && raw[0] && url.searchParams.get('src') === 'rrh') raw[0] = await addRrhCheckIds(env, raw[0]);
    // /rh-export-silae : valeurs converties au format Silae (cf. silae-format.js), après tous les filtres.
    // l'onglet Export de paie reprend tel quel le format du dashboard Metabase (pas de conversion Silae)
    // /rrh (src=rrh) : l'onglet DPAE garde les valeurs de la carte 384, sans codes Silae (08/12/2026)
    const silae = group === 'export' && tabKey !== 'paie' && url.searchParams.get('src') !== 'rrh' ? newSilaeContext() : null;
    const tables = tab.cards.map((c, i) => {
      const rows = raw[i];
      return {
        title: c.title,
        filters: c.filters,
        rows: silae ? formatSilae(tabKey, c.title, rows, silae) : rows,
        applied: [...c.filters, ...(c.postFilters || [])],
      };
    });
    const note = [tab.note, silae && silaeNote(silae)].filter(Boolean).join(' ') || null;
    return jsonResponse({ tab: tabKey, note, tables, generated_at: new Date().toISOString(), ...(url.searchParams.get('debug') === '1' ? { byod_debug: byodDebug } : {}) });
  } catch (e) {
    return jsonResponse({ error: 'metabase_error', message: String(e.message || e) }, 502);
  }
}

export function handleRhSuivi(url, env) {
  return handleRhCards(url, env, 'suivi');
}

export function handleRhExport(url, env) {
  return handleRhCards(url, env, 'export');
}

// /api/rh-values?param=client|tr|nom&q=... — options des filtres (menus et
// autocomplétion du nom) lues sur les filtres du dashboard Metabase.
export async function handleRhValues(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const key = url.searchParams.get('param') || '';
  if (!['client', 'tr', 'nom'].includes(key)) return jsonResponse({ error: 'param invalide' }, 400);
  let q = (url.searchParams.get('q') || '').trim().slice(0, 50);
  if (/[\u0000-\u001f/?#]/.test(q)) return jsonResponse({ error: 'q invalide' }, 400);
  if (key === 'nom' && q.length < 2) return jsonResponse({ values: [] });
  if (key !== 'nom') q = '';

  try {
    let values = await fetchDashboardParamValues(env, FILTERS[key].id, q || null);
    if (key === 'client') values = values.filter((v) => !EXCLUDED_CLIENT_NAMES.includes(v));
    return jsonResponse({ values: values.slice(0, 200) });
  } catch (e) {
    return jsonResponse({ error: 'metabase_error', message: String(e.message || e) }, 502);
  }
}
