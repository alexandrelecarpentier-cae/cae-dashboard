// Point d'entrée unique du Worker (Cloudflare Workers + assets binding).
// Toutes les routes /api/* sont gérées ici ; le reste (HTML, CSS, JS
// statiques) est servi depuis ./public via le binding ASSETS.
//
// NB architecture : ce projet est provisionné côté Cloudflare comme un
// Worker avec build Git ("Workers Builds", commande de déploiement
// `npx wrangler deploy`), pas comme un projet Pages — d'où ce point
// d'entrée unique plutôt qu'un dossier functions/ (convention Pages
// Functions, incompatible avec `wrangler deploy`).

import {
  RE_UUID,
  RE_CODE,
  RE_DATE,
  readClientId,
  runQuery,
  runCardQuery,
  requireConfig,
  jsonResponse,
  sanitizeFreeText,
} from './lib/metabase.js';
import { buildQueries, buildFacetsQuery, buildMissionsListQuery } from './lib/sql-client.js';
import {
  buildMissionDaysQuery,
  buildResolveMissionIdQuery,
} from './lib/sql-mission.js';
import { buildChallengeQueries } from './lib/sql-challenge.js';
import { buildSalarieQueries } from './lib/sql-salarie.js';
import { buildEmplacementQueries } from './lib/sql-emplacement.js';
import { buildMobilisationQueries, rdInfoQuery } from './lib/sql-mobilisation.js';
import { buildRdDashboardQueries } from './lib/sql-rd.js';
import { buildMissionSuiviQueries } from './lib/sql-mission-suivi.js';
import { buildReCollecteQueries } from './lib/sql-re-collecte.js';
import { buildRmCollecteQueries, buildRmListQuery, buildClientListQuery } from './lib/sql-rm-collecte.js';
import {
  buildSitePriveQueries,
  buildMissionListQuery as buildSitePriveMissionListQuery,
  buildClientListQuery as buildSitePriveClientListQuery,
  buildEmplacementListQuery as buildSitePriveEmplacementListQuery,
  buildVilleListQuery as buildSitePriveVilleListQuery,
  buildDepartementListQuery as buildSitePriveDepartementListQuery,
  buildCalendrierQuery as buildSitePriveCalendrierQuery,
} from './lib/sql-site-prive.js';
import {
  buildRhQueries,
  buildRecruteursParMissionQuery,
  buildClientListQuery as buildRhClientListQuery,
  buildMissionListQuery as buildRhMissionListQuery,
} from './lib/sql-rh.js';
import { buildDirectionQueries, buildClientListQuery as buildDirectionClientListQuery, buildSalariesContratActifQuery } from './lib/sql-direction.js';
import { isExcludedClient, buildMissionClientQuery, EXCLUDED_CLIENT_NAMES } from './lib/excluded-clients.js';
import { DIRECTION_SUIVI_SECTIONS, GRAINS as DIRECTION_SUIVI_GRAINS } from './lib/sql-direction-suivi.js';
import { buildAnneQueries, parseAnneParams, ANNE_SECTIONS } from './lib/sql-anne.js';
import { buildPlanningMissionsQuery, buildPlanningYearsQuery } from './lib/sql-planning.js';
import { isPlanningPath, guardPlanning, isAnnePath, guardAnne, isPlanningDashPath, guardPlanningDash, isDroitsPath, guardDroits } from './lib/planning-auth.js';
import { buildDroitsAccesQuery, flattenDroits } from './lib/sql-droits-acces.js';
import { handleRhSuivi, handleRhExport, handleRhValues } from './lib/rh-cards.js';
import { handleRrh } from './lib/rrh-api.js';
import { ajouterNomBanque } from './lib/banques.js';
import { buildQualiteSectionQuery, buildFilterListsQuery as buildQualiteFilterListsQuery, QUALITE_SECTIONS, STATUTS_DON as QUALITE_STATUTS_DON, STATUTS_MISSION as QUALITE_STATUTS_MISSION } from './lib/sql-qualite.js';

// Mode staging/prod (demande explicite, 9/2026) : un cookie posé côté
// navigateur par le petit widget présent sur chaque page (cf. public/*.html)
// bascule la base Metabase interrogée par TOUTES les routes /api/*, sans
// avoir à modifier chaque handler individuellement — on enrichit l'objet
// env transmis en aval d'un champ METABASE_DATABASE_ID que runQuery()
// (metabase.js) regarde en priorité sur la constante DATABASE_ID par
// défaut (3 = Production). 4 = Staging, cf. demande explicite de
// l'utilisateur (URL Metabase .../databases/4-staging).
const STAGING_DATABASE_ID = 4;
// Mode staging déclenché par un paramètre d'URL (?staging=1), présent sur
// la page du dashboard ET propagé automatiquement par le front à tous ses
// appels /api/* (cf. script injecté dans chaque page public/*.html).
// Le précédent mécanisme par cookie + bouton de bascule a été retiré
// (9/2026) : seul le lien direct avec paramètre reste, voir /all.
function resolveDatabaseId(url) {
  const v = url.searchParams.get('staging');
  return v === '1' || v === 'true' ? STAGING_DATABASE_ID : null;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (isAnnePath(url.pathname)) {
      const blocked = await guardAnne(request, env);
      if (blocked) return blocked;
    }
    if (isPlanningDashPath(url.pathname)) {
      const blocked = await guardPlanningDash(request, env);
      if (blocked) return blocked;
    }
    if (isDroitsPath(url.pathname)) {
      const blocked = await guardDroits(request, env);
      if (blocked) return blocked;
    }
    // /rh-export renommé en /rh-export-silae (08/12/2026) : les anciens liens sont redirigés
    if (/^\/rh-export(\.html)?\/?$/i.test(url.pathname)) {
      return Response.redirect(`${url.origin}/rh-export-silae${url.search}`, 301);
    }
    const stagingDbId = resolveDatabaseId(url);
    if (stagingDbId) env = { ...env, METABASE_DATABASE_ID: stagingDbId };
    try {
      if (url.pathname === '/api/client') return await handleClient(url, env);
      if (url.pathname === '/api/facets') return await handleFacets(url, env);
      if (url.pathname === '/api/client-missions') return await handleClientMissions(url, env);
      if (url.pathname === '/api/mission-days') return await handleMissionDays(url, env);
      if (url.pathname === '/api/rd') return await handleRdDashboard(url, env);
      if (url.pathname === '/api/mission-suivi') return await handleMissionSuivi(url, env);
      if (url.pathname === '/api/re-collecte') return await handleReCollecte(url, env);
      if (url.pathname === '/api/rm-collecte') return await handleRmCollecte(url, env, ctx);
      if (url.pathname === '/api/challenge') return await handleChallenge(env);
      if (url.pathname === '/api/salarie') return await handleSalarie(url, env);
      if (url.pathname === '/api/emplacement') return await handleEmplacement(url, env);
      if (url.pathname === '/api/site-prive') return await handleSitePrive(url, env);
      if (url.pathname === '/api/site-prive-calendrier') return await handleSitePriveCalendrier(url, env);
      if (url.pathname === '/api/assistant-site-prive') return await handleAssistantSitePrive(url, env);
      if (url.pathname === '/api/rh') return await handleRh(url, env);
      if (url.pathname === '/api/rrh') return await handleRrh(url, env);
      if (url.pathname === '/api/anne') return await handleAnne(url, env);
      if (url.pathname === '/api/planning') return await handlePlanning(url, env);
      if (url.pathname === '/api/direction') return await handleDirection(url, env);
      if (url.pathname === '/api/qualite') return await handleQualite(url, env);
      if (url.pathname === '/api/direction-salaries') return await handleDirectionSalaries(env);
      if (url.pathname === '/api/direction-suivi') return await handleDirectionSuivi(url, env, ctx);
      if (url.pathname === '/api/re-mobilisation') return await handleReMobilisation(url, env);
      if (url.pathname === '/api/rd-mobilisation') return await handleRdMobilisation(url, env);
      if (url.pathname === '/api/rm-missions') return await handleRmMissions(env);
      if (url.pathname === '/api/rh-suivi') return await handleRhSuivi(url, env);
      if (url.pathname === '/api/rh-export') return await handleRhExport(url, env);
      if (url.pathname === '/api/rh-values') return await handleRhValues(url, env);
      if (url.pathname === '/api/droits-acces') return await handleDroitsAcces(env);
      if (url.pathname === '/api/logo') return await handleLogo(url, env);
    } catch (err) {
      return jsonResponse({ error: 'worker_exception', message: String((err && err.stack) || err) }, 500);
    }
    if (isPlanningPath(url.pathname)) {
      const blocked = await guardPlanning(request, env);
      if (blocked) return blocked;
      const res = await env.ASSETS.fetch(request);
      const h = new Headers(res.headers);
      h.set('Cache-Control', 'private, no-store');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
    }
    return env.ASSETS.fetch(request);
  },
};

// ---------------------------------------------------------------
// /api/client — dashboard client (client.html)
// ---------------------------------------------------------------
const CLIENT_TRANCHES_AGE = ['18-20', '21-25', '26-35', '36-50', '50 et +', 'Autre'];

function readClientParams(url) {
  const { id_client, error } = readClientId(url);
  if (error) return { error };

  const p = { id_client };
  const q = url.searchParams;

  for (const key of ['code_mission_cae', 'code_mission_asso', 'statut_mission']) {
    const v = q.get(key);
    if (v) {
      if (!RE_CODE.test(v)) return { error: `${key} invalide` };
      p[key] = v;
    }
  }

  for (const key of ['debut_mission', 'fin_mission', 'date_min', 'date_max']) {
    const v = q.get(key);
    if (v) {
      if (!RE_DATE.test(v)) return { error: `${key} invalide (format attendu AAAA-MM-JJ)` };
      p[key] = v;
    }
  }

  const jour = q.get('jour_semaine');
  if (jour) {
    const n = Number(jour);
    if (!Number.isInteger(n) || n < 1 || n > 7) return { error: 'jour_semaine invalide (1=lundi..7=dimanche)' };
    p.jour_semaine = n;
  }

  // type_mission / format : valeurs réelles hétérogènes en base (variantes
  // accentuées, legacy typos comme "site_prive"/"sites_privees") — pas de
  // whitelist figée ici, les options du filtre sont peuplées côté front à
  // partir des missions réelles du client (cf. buildMissionsListQuery) ;
  // sanitizeFreeText suffit à neutraliser toute valeur malveillante.
  for (const key of ['emplacement', 'type_mission', 'format']) {
    const v = q.get(key);
    if (v) {
      const r = sanitizeFreeText(v);
      if (r.error) return { error: `${key} invalide` };
      p[key] = r.value;
    }
  }

  const missionIds = q.get('mission_ids');
  if (missionIds) {
    const ids = [...new Set(missionIds.split(',').map((v) => v.trim()).filter(Boolean))];
    for (const id of ids) {
      if (!RE_UUID.test(id)) return { error: 'mission_ids invalide' };
    }
    p.mission_ids = ids;
  }

  // civilite / tranche_age : filtres de "croisement" activés en cliquant
  // respectivement sur le camembert genre et le graphe tranche d'âge
  // (cf. client.html) — whitelist stricte, les valeurs alimentent
  // directement du SQL interpolé côté sql-client.js.
  const civilite = q.get('civilite');
  if (civilite) {
    if (!['monsieur', 'madame'].includes(civilite)) return { error: 'civilite invalide' };
    p.civilite = civilite;
  }

  const trancheAge = q.get('tranche_age');
  if (trancheAge) {
    if (!CLIENT_TRANCHES_AGE.includes(trancheAge)) return { error: 'tranche_age invalide' };
    p.tranche_age = trancheAge;
  }

  return { params: p };
}

async function handleClient(url, env) {
  const { params, error } = readClientParams(url);
  if (error) return jsonResponse({ error }, 400);

  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const queries = buildQueries(params);

  try {
    const entries = Object.entries(queries);
    const results = await Promise.all(entries.map(([, sql]) => runQuery(env, sql)));
    const payload = Object.fromEntries(entries.map(([key], i) => [key, results[i]]));
    payload.kpis = payload.kpis[0] || null;
    payload.info = payload.info[0] || null;
    return jsonResponse(payload);
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

async function handleFacets(url, env) {
  const { id_client, error } = readClientId(url);
  if (error) return jsonResponse({ error }, 400);

  const p = { id_client };
  for (const key of ['code_mission_cae', 'code_mission_asso', 'statut_mission']) {
    const v = url.searchParams.get(key);
    if (v) {
      if (!RE_CODE.test(v)) return jsonResponse({ error: `${key} invalide` }, 400);
      p[key] = v;
    }
  }

  const missionIds = url.searchParams.get('mission_ids');
  if (missionIds) {
    const ids = [...new Set(missionIds.split(',').map((v) => v.trim()).filter(Boolean))];
    for (const id of ids) {
      if (!RE_UUID.test(id)) return jsonResponse({ error: 'mission_ids invalide' }, 400);
    }
    p.mission_ids = ids;
  }

  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  try {
    const rows = await runQuery(env, buildFacetsQuery(p));
    const villes = [...new Set(rows.map((r) => r.ville_emplacement).filter(Boolean))].sort();
    const emplacements = [...new Set(rows.map((r) => r.nom_emplacement).filter(Boolean))].sort();
    return jsonResponse({ villes, emplacements });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

async function handleClientMissions(url, env) {
  const { id_client, error } = readClientId(url);
  if (error) return jsonResponse({ error }, 400);

  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  try {
    const rows = await runQuery(env, buildMissionsListQuery(id_client));
    return jsonResponse(rows);
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/mission-days
// ---------------------------------------------------------------

// Vrai si la mission appartient à un client exclu (cf. excluded-clients.js).
// Utilisé partout où un id_mission arrive directement depuis l'URL (lien,
// favori...) sans passer par une liste qui filtrerait déjà ces clients.
async function missionIsExcluded(env, id_mission, allowTest = false, allowMobilisation = false) {
  const rows = await runQuery(env, buildMissionClientQuery(id_mission));
  if (!rows[0]) return false;
  if (!allowMobilisation && rows[0].type_offre === 'mobilisation') return true;
  return isExcludedClient(rows[0].client_id, { allowTest });
}

// Résout id_mission à partir des paramètres d'URL : accepte soit id_mission
// (UUID direct, cas normal — lien fourni depuis client.html/salarie.html/
// etc.), soit code_mission (résolu via une requête Metabase — cas de la
// modale ouverte depuis rm.html, qui ne connaît que le code puisque la
// question Metabase "Missions en cours" n'expose pas l'id).
async function resolveMissionId(url, env, allowTest = false) {
  const idParam = url.searchParams.get('id_mission') || '';
  if (idParam) {
    if (!RE_UUID.test(idParam)) return { error: 'id_mission invalide' };
    try {
      if (await missionIsExcluded(env, idParam, allowTest)) return { error: 'mission introuvable', notFound: true };
    } catch (e) {
      return { error: String(e.message || e), upstream: true };
    }
    return { id_mission: idParam };
  }

  const codeParam = url.searchParams.get('code_mission') || '';
  if (!codeParam) return { error: 'id_mission ou code_mission manquant' };
  if (!RE_CODE.test(codeParam)) return { error: 'code_mission invalide' };

  try {
    const rows = await runQuery(env, buildResolveMissionIdQuery(codeParam));
    if (!rows[0] || !rows[0].id) return { error: 'mission introuvable pour ce code_mission', notFound: true };
    if (await missionIsExcluded(env, rows[0].id, allowTest)) return { error: 'mission introuvable', notFound: true };
    return { id_mission: rows[0].id };
  } catch (e) {
    return { error: String(e.message || e), upstream: true };
  }
}

async function handleMissionDays(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const { id_mission, error, notFound, upstream } = await resolveMissionId(url, env);
  if (error) return jsonResponse({ error }, upstream ? 502 : notFound ? 404 : 400);

  try {
    const rows = await runQuery(env, buildMissionDaysQuery(id_mission));
    return jsonResponse(rows.map((r) => r.date));
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/rd — dashboard terrain RD (vue d'équipe sur une mission)
// ---------------------------------------------------------------
async function handleRdDashboard(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const resolved = await resolveMissionId(url, env, true);
  if (resolved.error) return jsonResponse({ error: resolved.error }, resolved.upstream ? 502 : resolved.notFound ? 404 : 400);
  const { id_mission } = resolved;

  const id_utilisateur = url.searchParams.get('id_utilisateur') || '';
  if (id_utilisateur && !RE_UUID.test(id_utilisateur)) {
    return jsonResponse({ error: 'id_utilisateur invalide' }, 400);
  }

  const date_from = url.searchParams.get('date_from') || '';
  const date_to = url.searchParams.get('date_to') || '';
  if (date_from && !RE_DATE.test(date_from)) return jsonResponse({ error: 'date_from invalide' }, 400);
  if (date_to && !RE_DATE.test(date_to)) return jsonResponse({ error: 'date_to invalide' }, 400);
  const dateRange = date_from && date_to ? { from: date_from, to: date_to } : null;

  const queries = buildRdDashboardQueries(id_mission, id_utilisateur || null, dateRange);

  try {
    const [info, roster, table, age, gender, bulletins, suspects] = await Promise.all([
      runQuery(env, queries.info),
      runQuery(env, queries.roster),
      runQuery(env, queries.table),
      runQuery(env, queries.age),
      runQuery(env, queries.gender),
      runQuery(env, queries.bulletins),
      runQuery(env, queries.suspects),
    ]);

    const suspectsByRd = {};
    let suspectsTotal = 0;
    suspects.forEach((r) => {
      const n = Number(r.bs_suspects) || 0;
      suspectsByRd[r.utilisateur_id] = n;
      suspectsTotal += n;
    });
    table.forEach((r) => {
      r.bs_suspects = r.rd === 'TOTAL' ? suspectsTotal : (suspectsByRd[r.utilisateur_id] || 0);
    });

    return jsonResponse({
      info: info[0] || null,
      roster,
      table,
      age,
      gender,
      bulletins,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/mission-suivi — dashboard "Suivi de mission" (mission.html) :
// tendance hebdomadaire, table d'équipe complète, pies, bulletins/jour,
// et fil par journée (stats + commentaires + suspects en détail).
// id_utilisateur optionnel : filtre le fil/les graphes sur un seul RD
// (roster et table restent toujours vue d'équipe, comme /rd les affiche
// déjà pour la sélection du RD dans le sélecteur de la page).
// ---------------------------------------------------------------
async function handleMissionSuivi(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const resolved = await resolveMissionId(url, env);
  if (resolved.error) return jsonResponse({ error: resolved.error }, resolved.upstream ? 502 : resolved.notFound ? 404 : 400);
  const { id_mission } = resolved;

  const id_utilisateur = url.searchParams.get('id_utilisateur') || '';
  if (id_utilisateur && !RE_UUID.test(id_utilisateur)) {
    return jsonResponse({ error: 'id_utilisateur invalide' }, 400);
  }

  const date_from = url.searchParams.get('date_from') || '';
  const date_to = url.searchParams.get('date_to') || '';
  if (date_from && !RE_DATE.test(date_from)) return jsonResponse({ error: 'date_from invalide' }, 400);
  if (date_to && !RE_DATE.test(date_to)) return jsonResponse({ error: 'date_to invalide' }, 400);
  const dateRange = date_from && date_to ? { from: date_from, to: date_to } : null;

  const queries = buildMissionSuiviQueries(id_mission, id_utilisateur || null, dateRange);

  try {
    const [info, roster, table, weekly, age, gender, bulletins, suspects, dayStats, dayComments, daySuspects] = await Promise.all([
      runQuery(env, queries.info),
      runQuery(env, queries.roster),
      runQuery(env, queries.table),
      runQuery(env, queries.weekly),
      runQuery(env, queries.age),
      runQuery(env, queries.gender),
      runQuery(env, queries.bulletins),
      runQuery(env, queries.suspects),
      runQuery(env, queries.dayStats),
      runQuery(env, queries.dayComments),
      runQuery(env, queries.daySuspects),
    ]);

    const suspectsByRd = {};
    let suspectsTotal = 0;
    suspects.forEach((r) => {
      const n = Number(r.bs_suspects) || 0;
      suspectsByRd[r.utilisateur_id] = n;
      suspectsTotal += n;
    });
    table.forEach((r) => {
      r.bs_suspects = r.rd === 'TOTAL' ? suspectsTotal : (suspectsByRd[r.utilisateur_id] || 0);
    });

    return jsonResponse({
      info: info[0] || null,
      roster,
      table,
      weekly,
      age,
      gender,
      bulletins,
      dayStats,
      dayComments,
      daySuspects,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/re-collecte — dashboard "RE — Collecte" (re-collecte.html) :
// vue d'équipe complète sur une mission (suivi hebdo, table équipe,
// pies, bulletins/jour) + liste détaillée des bulletins suspects
// (dons annulés inclus). id_utilisateur optionnel filtre les
// graphes/KPIs/la liste suspects sur un seul RD ; la table d'équipe
// reste toujours complète (le sélecteur RD filtre côté frontend,
// comme sur /mission).
// ---------------------------------------------------------------
async function handleReCollecte(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const resolved = await resolveMissionId(url, env, true);
  if (resolved.error) return jsonResponse({ error: resolved.error }, resolved.upstream ? 502 : resolved.notFound ? 404 : 400);
  const { id_mission } = resolved;

  const id_utilisateur = url.searchParams.get('id_utilisateur') || '';
  if (id_utilisateur && !RE_UUID.test(id_utilisateur)) {
    return jsonResponse({ error: 'id_utilisateur invalide' }, 400);
  }

  const date_from = url.searchParams.get('date_from') || '';
  const date_to = url.searchParams.get('date_to') || '';
  if (date_from && !RE_DATE.test(date_from)) return jsonResponse({ error: 'date_from invalide' }, 400);
  if (date_to && !RE_DATE.test(date_to)) return jsonResponse({ error: 'date_to invalide' }, 400);
  const dateRange = date_from && date_to ? { from: date_from, to: date_to } : null;

  const queries = buildReCollecteQueries(id_mission, id_utilisateur || null, dateRange);

  try {
    const [info, roster, table, weekly, age, gender, bulletins, suspects, suspectsList, objectif, contrats] = await Promise.all([
      runQuery(env, queries.info),
      runQuery(env, queries.roster),
      runQuery(env, queries.table),
      runQuery(env, queries.weekly),
      runQuery(env, queries.age),
      runQuery(env, queries.gender),
      runQuery(env, queries.bulletins),
      runQuery(env, queries.suspects),
      runQuery(env, queries.suspectsList),
      runQuery(env, queries.objectif),
      runQuery(env, queries.contrats),
    ]);

    const contratByRd = {};
    contrats.forEach((c) => { contratByRd[c.utilisateur_id] = c; });
    table.forEach((r) => {
      const c = contratByRd[r.utilisateur_id];
      r.contrat_debut = c ? c.contrat_debut : null;
      r.contrat_fin = c ? c.contrat_fin : null;
    });

    const suspectsByRd = {};
    let suspectsTotal = 0;
    suspects.forEach((r) => {
      const n = Number(r.bs_suspects) || 0;
      suspectsByRd[r.utilisateur_id] = n;
      suspectsTotal += n;
    });
    table.forEach((r) => {
      r.bs_suspects = r.rd === 'TOTAL' ? suspectsTotal : (suspectsByRd[r.utilisateur_id] || 0);
    });

    return jsonResponse({
      info: info[0] || null,
      roster,
      table,
      weekly,
      age,
      gender,
      bulletins,
      suspectsList,
      objectif: objectif[0] || null,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/rm-collecte — dashboard "RM — Collecte" (rm-collecte.html) : vue
// cross-missions filtrée par RM (id_rm) et/ou association (id_client),
// sur une plage de dates optionnelle (missions "en cours" par
// chevauchement d'intervalle si aucune plage n'est fournie — sinon
// bornée à aujourd'hui côté bulletins suspects). Contrairement aux
// autres dashboards de ce fichier, il n'y a pas de mission cible fixe :
// pas de resolveMissionId ici.
// ---------------------------------------------------------------
async function handleRmCollecte(url, env, ctx) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const id_rm = url.searchParams.get('id_rm') || '';
  if (id_rm && !id_rm.split(',').every((x) => RE_UUID.test(x))) return jsonResponse({ error: 'id_rm invalide' }, 400);

  const id_client = url.searchParams.get('id_client') || '';
  if (id_client && !RE_UUID.test(id_client)) return jsonResponse({ error: 'id_client invalide' }, 400);

  // Filtre mission unique, activé par un clic sur une ligne de la table
  // "Suivi des missions" côté rm-collecte.html (demande explicite).
  const id_mission = url.searchParams.get('id_mission') || '';
  if (id_mission && !RE_UUID.test(id_mission)) return jsonResponse({ error: 'id_mission invalide' }, 400);

  const date_from = url.searchParams.get('date_from') || '';
  const date_to = url.searchParams.get('date_to') || '';
  if (date_from && !RE_DATE.test(date_from)) return jsonResponse({ error: 'date_from invalide' }, 400);
  if (date_to && !RE_DATE.test(date_to)) return jsonResponse({ error: 'date_to invalide' }, 400);
  const dateRange = date_from && date_to ? { from: date_from, to: date_to } : null;

  const queries = buildRmCollecteQueries(id_rm || null, id_client || null, dateRange, id_mission || null);

  // Mode par section (?section=missions|age|gender|suspects|suiviJour|fpe|salaries|lists) :
  // le front lance les sections en parallèle et affiche chacune dès qu'elle
  // arrive (au lieu d'attendre la plus lente, la liste des suspects). Cache
  // Cloudflare : 2 min (1 h si la période est entièrement passée ; 1 h pour
  // les listes RM / associations, qui changent rarement).
  const section = url.searchParams.get('section') || '';
  if (section) {
    const builders = {
      missions: () => queries.missions, age: () => queries.age, gender: () => queries.gender,
      suspects: () => queries.suspectsList, suiviJour: () => queries.suiviJour, fpe: () => queries.fpe,
      salaries: () => queries.salaries,
    };
    if (section !== 'lists' && !builders[section]) return jsonResponse({ error: 'section invalide' }, 400);
    const today = new Date().toISOString().slice(0, 10);
    const ttl = date_to && date_to < today ? 3600 : 120;
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    const keyUrl = new URL(url.toString());
    keyUrl.searchParams.delete('refresh');
    keyUrl.searchParams.sort();
    const cacheKey = new Request(keyUrl.toString());
    if (cache && url.searchParams.get('refresh') !== '1') {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    }
    try {
      let body;
      if (section === 'lists') {
        const [rmList, clientList] = await Promise.all([runQuery(env, buildRmListQuery(id_client || null, dateRange)), runQuery(env, buildClientListQuery(id_rm || null, dateRange))]);
        body = { rmList, clientList };
      } else {
        body = { rows: await runQuery(env, builders[section]()) };
      }
      const res = new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=' + ttl },
      });
      if (cache && ctx) ctx.waitUntil(cache.put(cacheKey, res.clone()));
      return res;
    } catch (e) {
      return jsonResponse({ error: String(e.message || e) }, 502);
    }
  }

  try {
    const [missions, age, gender, suspectsList, suiviJour, fpe, salaries, rmList, clientList] = await Promise.all([
      runQuery(env, queries.missions),
      runQuery(env, queries.age),
      runQuery(env, queries.gender),
      runQuery(env, queries.suspectsList),
      runQuery(env, queries.suiviJour),
      runQuery(env, queries.fpe),
      runQuery(env, queries.salaries),
      runQuery(env, buildRmListQuery(id_client || null, dateRange)),
      runQuery(env, buildClientListQuery(id_rm || null, dateRange)),
    ]);

    return jsonResponse({ missions, age, gender, suspectsList, suiviJour, fpe: fpe[0] || null, salaries, rmList, clientList });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/direction-suivi — dashboard "Suivi Direction" (direction-suivi.html),
// repris du dashboard Metabase « Direction » (id 41). UNE section par appel
// (?section=kpis|periode|clients|missions|recruteurs|statuts|transmissions|
// depots|facturation|facturation_detail) : le front les charge en parallèle
// et en différé (au scroll / à l'ouverture de l'onglet) pour que chaque
// bloc s'affiche dès que sa requête est terminée.
// Période : date_from / date_to (AAAA-MM-JJ, optionnels = tout) ; grain =
// découpage de l'évolution (year|month|week|day).
// Cache : réponses mises en cache côté Cloudflare (caches.default) — 2 min
// pour une période en cours, 1 h pour une période entièrement passée ; le
// paramètre refresh=1 contourne la lecture du cache (bouton d'actualisation).
// ---------------------------------------------------------------
async function handleDirectionSuivi(url, env, ctx) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const section = url.searchParams.get('section') || '';
  const build = DIRECTION_SUIVI_SECTIONS[section];
  if (!build) return jsonResponse({ error: 'section invalide' }, 400);

  const date_from = url.searchParams.get('date_from') || '';
  const date_to = url.searchParams.get('date_to') || '';
  if (date_from && !RE_DATE.test(date_from)) return jsonResponse({ error: 'date_from invalide' }, 400);
  if (date_to && !RE_DATE.test(date_to)) return jsonResponse({ error: 'date_to invalide' }, 400);
  if (date_from && date_to && date_from > date_to) return jsonResponse({ error: 'période invalide' }, 400);

  const grain = url.searchParams.get('grain') || 'month';
  if (!DIRECTION_SUIVI_GRAINS.includes(grain)) return jsonResponse({ error: 'grain invalide' }, 400);

  const id_client = url.searchParams.get('id_client') || '';
  if (section === 'facturation_detail') {
    if (!RE_UUID.test(id_client)) return jsonResponse({ error: 'id_client manquant ou invalide' }, 400);
    if (isExcludedClient(id_client)) return jsonResponse({ error: 'client non disponible' }, 400);
  }

  const params = {
    date_from: date_from || null,
    date_to: date_to || null,
    grain,
    id_client: id_client || null,
  };

  const today = new Date().toISOString().slice(0, 10);
  const ttl = date_to && date_to < today ? 3600 : 120;

  const keyUrl = new URL(url.toString());
  keyUrl.searchParams.delete('refresh');
  keyUrl.searchParams.sort();
  const cacheKey = new Request(keyUrl.toString());
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const bypass = url.searchParams.get('refresh') === '1';

  if (cache && !bypass) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  try {
    const rows = await runQuery(env, build(params));
    const res = new Response(JSON.stringify({ rows, generated_at: new Date().toISOString() }), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` },
    });
    if (cache && ctx && ctx.waitUntil) ctx.waitUntil(cache.put(cacheKey, res.clone()));
    return res;
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/site-prive — dashboard "Site privé" (site-prive.html) : pilotage
// agrégé de tous les emplacements de type "prive", avec breakdowns par
// typologie et par enseigne, filtrable par mission / client / emplacement.
// Pas de mission cible fixe : pas de resolveMissionId ici, comme sur
// /api/rm-collecte.
// ---------------------------------------------------------------
async function handleSitePrive(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const id_mission = url.searchParams.get('id_mission') || '';
  if (id_mission && !RE_UUID.test(id_mission)) return jsonResponse({ error: 'id_mission invalide' }, 400);

  const id_client = url.searchParams.get('id_client') || '';
  if (id_client && !RE_UUID.test(id_client)) return jsonResponse({ error: 'id_client invalide' }, 400);

  const id_emplacement = url.searchParams.get('id_emplacement') || '';
  if (id_emplacement && !RE_UUID.test(id_emplacement)) return jsonResponse({ error: 'id_emplacement invalide' }, 400);

  const date_from = url.searchParams.get('date_from') || '';
  const date_to = url.searchParams.get('date_to') || '';
  if (date_from && !RE_DATE.test(date_from)) return jsonResponse({ error: 'date_from invalide' }, 400);
  if (date_to && !RE_DATE.test(date_to)) return jsonResponse({ error: 'date_to invalide' }, 400);

  // ville : valeur libre (nom de ville réel en base) choisie dans un menu
  // alimenté par buildVilleListQuery — sanitizeFreeText suffit à neutraliser
  // toute valeur malveillante (même convention que emplacement/type_mission
  // sur /client, cf. readClientParams).
  const villeRaw = url.searchParams.get('ville') || '';
  let ville = null;
  if (villeRaw) {
    const r = sanitizeFreeText(villeRaw);
    if (r.error) return jsonResponse({ error: 'ville invalide' }, 400);
    ville = r.value;
  }

  // departement : 2 ou 3 caractères alphanumériques (cf. departementSqlExpr
  // dans sql-site-prive.js) — whitelist par regex, plus strict qu'un simple
  // sanitizeFreeText puisque le format attendu est connu et fixe.
  const departement = url.searchParams.get('departement') || '';
  if (departement && !/^[0-9]{2,3}$/.test(departement)) {
    return jsonResponse({ error: 'departement invalide' }, 400);
  }

  // format : whitelist stricte (site_prive | hybride) — ce dashboard ne
  // couvre de toute façon jamais que ces deux formats (cf. filtersClause
  // dans sql-site-prive.js), ce paramètre ne fait que restreindre encore
  // à l'un des deux quand l'utilisateur le choisit explicitement.
  const format = url.searchParams.get('format') || '';
  if (format && !['site_prive', 'hybride'].includes(format)) {
    return jsonResponse({ error: 'format invalide' }, 400);
  }

  const queries = buildSitePriveQueries({
    id_mission: id_mission || null,
    id_client: id_client || null,
    id_emplacement: id_emplacement || null,
    ville: ville || null,
    departement: departement || null,
    format: format || null,
    date_from: date_from || null,
    date_to: date_to || null,
  });

  try {
    const [
      globalStats, parTypologie, parEnseigne, parMission, classementSp, emplacementsActivite,
      tauxParJour, tauxParSemaine, tauxParMois,
      missionList, clientList, emplacementList, villeList, departementList,
    ] = await Promise.all([
      runQuery(env, queries.globalStats),
      runQuery(env, queries.parTypologie),
      runQuery(env, queries.parEnseigne),
      runQuery(env, queries.parMission),
      runQuery(env, queries.classementSp),
      runQuery(env, queries.emplacementsActivite),
      runQuery(env, queries.tauxParJour),
      runQuery(env, queries.tauxParSemaine),
      runQuery(env, queries.tauxParMois),
      runQuery(env, buildSitePriveMissionListQuery()),
      runQuery(env, buildSitePriveClientListQuery()),
      runQuery(env, buildSitePriveEmplacementListQuery()),
      runQuery(env, buildSitePriveVilleListQuery()),
      runQuery(env, buildSitePriveDepartementListQuery()),
    ]);

    return jsonResponse({
      globalStats: globalStats[0] || null,
      parTypologie,
      parEnseigne,
      parMission,
      classementSp,
      emplacementsActivite,
      tauxParJour,
      tauxParSemaine,
      tauxParMois,
      missionList,
      clientList,
      emplacementList,
      villeList,
      departementList,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/site-prive-calendrier — onglet "Roadbook" (ex-Calendrier) de /site-prive :
// emplacements disponibles par jour pour UNE mission (champ
// jours_disponibles de emplacements_missions). Mission obligatoire.
// ---------------------------------------------------------------
async function handleSitePriveCalendrier(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const id_mission = url.searchParams.get('id_mission') || '';
  if (!id_mission) return jsonResponse({ error: 'id_mission requis' }, 400);
  if (!RE_UUID.test(id_mission)) return jsonResponse({ error: 'id_mission invalide' }, 400);

  const id_emplacement = url.searchParams.get('id_emplacement') || '';
  if (id_emplacement && !RE_UUID.test(id_emplacement)) return jsonResponse({ error: 'id_emplacement invalide' }, 400);

  const id_client = url.searchParams.get('id_client') || '';
  if (id_client && !RE_UUID.test(id_client)) return jsonResponse({ error: 'id_client invalide' }, 400);

  const format = url.searchParams.get('format') || '';
  if (format && !['site_prive', 'hybride'].includes(format)) {
    return jsonResponse({ error: 'format invalide' }, 400);
  }

  const villeRaw = url.searchParams.get('ville') || '';
  let ville = null;
  if (villeRaw) {
    const r = sanitizeFreeText(villeRaw);
    if (r.error) return jsonResponse({ error: 'ville invalide' }, 400);
    ville = r.value;
  }

  const departement = url.searchParams.get('departement') || '';
  if (departement && !/^[0-9]{2,3}$/.test(departement)) {
    return jsonResponse({ error: 'departement invalide' }, 400);
  }

  try {
    const jours = await runQuery(env, buildSitePriveCalendrierQuery({
      id_mission,
      id_emplacement: id_emplacement || null,
      id_client: id_client || null,
      format: format || null,
      ville: ville || null,
      departement: departement || null,
    }));
    return jsonResponse({ jours });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/assistant-site-prive — version restreinte de /site-prive à
// destination des ASP (assistant(e)s site privé), demande explicite 9/2026.
// Réutilise buildSitePriveQueries (même fichier sql-site-prive.js, mêmes
// formules) mais :
// - AUCUN filtre association/ville/département n'est lu depuis l'URL (même
//   si un client les envoyait, ils seraient ignorés) : id_client/ville/
//   departement sont toujours passés à null, donc filtersClause() ne les
//   applique jamais ici — restriction appliquée côté serveur, pas
//   seulement côté UI.
// - Seul un sous-ensemble des requêtes construites est exécuté/retourné :
//   pas de parMission (récap global toutes missions confondues) ni de
//   clientList/villeList/departementList (listes qui alimenteraient des
//   filtres qu'on ne veut pas leur donner).
// - emplacementsActivite inclut nb_rd/nb_re (recruteurs vs responsable
//   d'équipe) pour un pointage rapide de l'effectif par site sans ouvrir
//   les diagrammes de la mission.
// ---------------------------------------------------------------
async function handleAssistantSitePrive(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const id_mission = url.searchParams.get('id_mission') || '';
  if (id_mission && !RE_UUID.test(id_mission)) return jsonResponse({ error: 'id_mission invalide' }, 400);

  const id_emplacement = url.searchParams.get('id_emplacement') || '';
  if (id_emplacement && !RE_UUID.test(id_emplacement)) return jsonResponse({ error: 'id_emplacement invalide' }, 400);

  const date_from = url.searchParams.get('date_from') || '';
  const date_to = url.searchParams.get('date_to') || '';
  if (date_from && !RE_DATE.test(date_from)) return jsonResponse({ error: 'date_from invalide' }, 400);
  if (date_to && !RE_DATE.test(date_to)) return jsonResponse({ error: 'date_to invalide' }, 400);

  // Pas de mission sélectionnée : aucune donnée de performance, seulement les
  // listes qui alimentent les filtres.
  if (!id_mission) {
    try {
      const [missionList, emplacementList] = await Promise.all([
        runQuery(env, buildSitePriveMissionListQuery()),
        runQuery(env, buildSitePriveEmplacementListQuery()),
      ]);
      return jsonResponse({ requiresMission: true, missionList, emplacementList });
    } catch (e) {
      return jsonResponse({ error: String(e.message || e) }, 502);
    }
  }

  const queries = buildSitePriveQueries({
    id_mission: id_mission || null,
    id_client: null,
    id_emplacement: id_emplacement || null,
    ville: null,
    departement: null,
    date_from: date_from || null,
    date_to: date_to || null,
  });

  try {
    const [
      globalStats, parTypologie, parEnseigne, classementSp, emplacementsActivite,
      tauxParJour, tauxParSemaine, tauxParMois,
      missionList, emplacementList, missionInfo,
    ] = await Promise.all([
      runQuery(env, queries.globalStats),
      runQuery(env, queries.parTypologie),
      runQuery(env, queries.parEnseigne),
      runQuery(env, queries.classementSp),
      runQuery(env, queries.emplacementsActivite),
      runQuery(env, queries.tauxParJour),
      runQuery(env, queries.tauxParSemaine),
      runQuery(env, queries.tauxParMois),
      runQuery(env, buildSitePriveMissionListQuery()),
      runQuery(env, buildSitePriveEmplacementListQuery()),
      runQuery(env, `select code_mission, code_mission_client, date_debut, date_fin, type_mission, format, ville_principale from missions where id = '${id_mission}'`),
    ]);

    return jsonResponse({
      info: missionInfo[0] || null,
      globalStats: globalStats[0] || null,
      parTypologie,
      parEnseigne,
      classementSp,
      emplacementsActivite,
      tauxParJour,
      tauxParSemaine,
      tauxParMois,
      missionList,
      emplacementList,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/rh — dashboard "RH" (rh.html) : taux réel / taux d'absence / taux
// de complétion des lots (présence, emplacement) par mission, avec un
// détail optionnel par recruteur pour une mission choisie (id_mission).
// Comme /rm-collecte et /site-prive, pas de mission cible fixe : les
// filtres association/statut/période définissent le périmètre de la vue
// d'ensemble ; id_mission ne sert qu'à ouvrir le détail par recruteur en
// plus (pas à filtrer le tableau missions lui-même).
// ---------------------------------------------------------------
const RH_STATUTS_MISSION = ['en_cours', 'terminee', 'en_attente', 'annulee'];

async function handleRh(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const id_client = url.searchParams.get('id_client') || '';
  if (id_client && !RE_UUID.test(id_client)) return jsonResponse({ error: 'id_client invalide' }, 400);

  const statut_mission = url.searchParams.get('statut_mission') || '';
  if (statut_mission && !RH_STATUTS_MISSION.includes(statut_mission)) {
    return jsonResponse({ error: 'statut_mission invalide' }, 400);
  }

  const date_from = url.searchParams.get('date_from') || '';
  const date_to = url.searchParams.get('date_to') || '';
  if (date_from && !RE_DATE.test(date_from)) return jsonResponse({ error: 'date_from invalide' }, 400);
  if (date_to && !RE_DATE.test(date_to)) return jsonResponse({ error: 'date_to invalide' }, 400);

  const id_mission = url.searchParams.get('id_mission') || '';
  if (id_mission && !RE_UUID.test(id_mission)) return jsonResponse({ error: 'id_mission invalide' }, 400);

  const queries = buildRhQueries({
    id_client: id_client || null,
    statut_mission: statut_mission || null,
    date_from: date_from || null,
    date_to: date_to || null,
  });

  try {
    const [
      globalStats, missionsOverview, clientList, missionList,
      fpe, recrutementsParJour, recrutementsParSemaine, recrutementsParMois, completionEquipe,
      fpeParJour, fpeParSemaine, fpeParMois,
      candidaturesParJour, candidaturesParSemaine, candidaturesParMois,
    ] = await Promise.all([
      runQuery(env, queries.globalStats),
      runQuery(env, queries.missionsOverview),
      runQuery(env, buildRhClientListQuery()),
      runQuery(env, buildRhMissionListQuery()),
      runQuery(env, queries.fpe),
      runQuery(env, queries.recrutementsParJour),
      runQuery(env, queries.recrutementsParSemaine),
      runQuery(env, queries.recrutementsParMois),
      runQuery(env, queries.completionEquipe),
      runQuery(env, queries.fpeParJour),
      runQuery(env, queries.fpeParSemaine),
      runQuery(env, queries.fpeParMois),
      runQuery(env, queries.candidaturesParJour),
      runQuery(env, queries.candidaturesParSemaine),
      runQuery(env, queries.candidaturesParMois),
    ]);

    let recruteurs = null;
    if (id_mission) {
      if (await missionIsExcluded(env, id_mission)) {
        return jsonResponse({ error: 'mission introuvable' }, 404);
      }
      const dateRange = date_from && date_to ? { from: date_from, to: date_to } : null;
      recruteurs = await runQuery(env, buildRecruteursParMissionQuery(id_mission, dateRange));
    }

    return jsonResponse({
      globalStats: globalStats[0] || null,
      missionsOverview,
      clientList,
      missionList,
      recruteurs,
      fpe: fpe[0] || null,
      recrutementsParJour,
      recrutementsParSemaine,
      recrutementsParMois,
      completionEquipe,
      fpeParJour,
      fpeParSemaine,
      fpeParMois,
      candidaturesParJour,
      candidaturesParSemaine,
      candidaturesParMois,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// /api/anne — dashboard "Anne" (anne.html) : tous les indicateurs de
// NOTE-INDICATEURS.md, filtrables/regroupables sur les mêmes dimensions.
// Un onglet = une section (?section=...). Requêtes exécutées l'une après
// l'autre (saturation du pool Metabase).
// ---------------------------------------------------------------
async function handleAnne(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const section = url.searchParams.get('section') || 'core';
  if (!ANNE_SECTIONS.includes(section)) return jsonResponse({ error: 'section invalide' }, 400);

  const p = parseAnneParams(url);
  if (p.error) return jsonResponse({ error: p.error }, 400);

  const queries = buildAnneQueries(section, p);
  try {
    const out = {};
    for (const [name, sql] of Object.entries(queries)) out[name] = await runQuery(env, sql);
    return jsonResponse({ section, group: p.group, ...out });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/direction — dashboard "Direction" (direction.html) : sous-ensemble
// calculable des KPI COMEX du fichier "KPIs Direction" fourni par
// l'utilisateur (le reste — objectifs financiers, seuils "idéal"/"besoin",
// grille de lancement, outils non connectés — est affiché côté front comme
// "non disponible", sans requête associée ici). Mêmes filtres que /rh
// (association / statut mission / période), pas de mission cible fixe.
// ---------------------------------------------------------------
const DIRECTION_STATUTS_MISSION = ['en_cours', 'terminee', 'en_attente', 'annulee'];

async function handleDirection(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const id_client = url.searchParams.get('id_client') || '';
  if (id_client && !RE_UUID.test(id_client)) return jsonResponse({ error: 'id_client invalide' }, 400);

  const statut_mission = url.searchParams.get('statut_mission') || '';
  if (statut_mission && !DIRECTION_STATUTS_MISSION.includes(statut_mission)) {
    return jsonResponse({ error: 'statut_mission invalide' }, 400);
  }

  const date_from = url.searchParams.get('date_from') || '';
  const date_to = url.searchParams.get('date_to') || '';
  if (date_from && !RE_DATE.test(date_from)) return jsonResponse({ error: 'date_from invalide' }, 400);
  if (date_to && !RE_DATE.test(date_to)) return jsonResponse({ error: 'date_to invalide' }, 400);

  const queries = buildDirectionQueries({
    id_client: id_client || null,
    statut_mission: statut_mission || null,
    date_from: date_from || null,
    date_to: date_to || null,
  });

  try {
    const [globalStats, effectif, fpe, objectifMissions, clientList] = await Promise.all([
      runQuery(env, queries.globalStats),
      runQuery(env, queries.effectif),
      runQuery(env, queries.fpe),
      runQuery(env, queries.objectifMissions),
      runQuery(env, buildDirectionClientListQuery()),
    ]);

    return jsonResponse({
      globalStats: globalStats[0] || null,
      effectif: effectif[0] || null,
      fpe: fpe[0] || null,
      objectifMissions,
      clientList,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/qualite — dashboard Qualité (qualite.html), reprise du dashboard
// Metabase 42. ?section=kpis|qualite|transmission|statuts|types|dons|actifs
// (+ lists=1 pour les listes des filtres). Cf. sql-qualite.js.
// ---------------------------------------------------------------
async function handleQualite(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);
  const q = url.searchParams;

  const section = q.get('section') || 'kpis';
  if (!QUALITE_SECTIONS.includes(section)) return jsonResponse({ error: 'section invalide' }, 400);

  const p = {};
  for (const key of ['date_from', 'date_to']) {
    const v = q.get(key);
    if (v) {
      if (!RE_DATE.test(v)) return jsonResponse({ error: `${key} invalide (format attendu AAAA-MM-JJ)` }, 400);
      p[key] = v;
    }
  }
  for (const key of ['id_client', 'id_mission', 'rm_id', 're_id']) {
    const v = q.get(key);
    if (v) {
      if (!RE_UUID.test(v)) return jsonResponse({ error: `${key} invalide` }, 400);
      p[key] = v;
    }
  }
  if (p.id_client && isExcludedClient(p.id_client)) return jsonResponse({ error: 'client non disponible' }, 400);
  const statutMission = q.get('statut_mission');
  if (statutMission) {
    if (!QUALITE_STATUTS_MISSION.includes(statutMission)) return jsonResponse({ error: 'statut_mission invalide' }, 400);
    p.statut_mission = statutMission;
  }
  const statutDon = q.get('statut_don');
  if (statutDon) {
    if (!QUALITE_STATUTS_DON.includes(statutDon)) return jsonResponse({ error: 'statut_don invalide' }, 400);
    p.statut_don = statutDon;
  }
  const recruteur = q.get('recruteur');
  if (recruteur) {
    const r = sanitizeFreeText(recruteur.trim(), 60);
    if (r.error) return jsonResponse({ error: 'recruteur invalide' }, 400);
    if (r.value) p.recruteur = r.value.replace(/[%_\\]/g, '');
  }
  // Onglet Liste des dons : uniquement les dons bloqués.
  if (q.get('bloque') === '1') p.bloque = true;

  try {
    const [rows, lists] = await Promise.all([
      runQuery(env, buildQualiteSectionQuery(section, p)),
      q.get('lists') === '1' ? runQuery(env, buildQualiteFilterListsQuery()) : Promise.resolve(null),
    ]);
    // Onglet Dons : nom de la banque à partir du code banque (cf. banques.js).
    if (section === 'dons') ajouterNomBanque(rows);
    return jsonResponse({ section, rows, lists });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// /api/direction-salaries — onglet "Salariés sous contrat" de /direction :
// liste des salariés avec un contrat actif (en cours ou à venir), hors FRGEN.
async function handleDirectionSalaries(env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);
  try {
    const salaries = await runQuery(env, buildSalariesContratActifQuery());
    return jsonResponse({ salaries });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/challenge
// ---------------------------------------------------------------
// ---------------------------------------------------------------
// /api/planning — dashboard /planning (liste des missions + Gantt)
// ---------------------------------------------------------------
async function handlePlanning(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const raw = url.searchParams.get('annee');
  const annee = raw ? Number(raw) : new Date().getFullYear();
  if (!Number.isInteger(annee) || annee < 2015 || annee > 2100) return jsonResponse({ error: 'annee invalide' }, 400);

  try {
    // Séquentiel (cf. platform-gotchas : requêtes parallèles = saturation du pool Metabase).
    const missions = await runQuery(env, buildPlanningMissionsQuery(annee));
    const annees = (await runQuery(env, buildPlanningYearsQuery())).map((r) => r.annee);
    return jsonResponse({ annee, annees, missions });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

async function handleChallenge(env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const queries = buildChallengeQueries();

  try {
    const [hourlyTop, dailyTop, weeklyTop, weeklyTeams, ageMoyenTop, activeRecruteurs] = await Promise.all([
      runQuery(env, queries.hourlyTop),
      runQuery(env, queries.dailyTop),
      runQuery(env, queries.weeklyTop),
      runQuery(env, queries.weeklyTeams),
      runQuery(env, queries.ageMoyenTop),
      runQuery(env, queries.activeRecruteurs),
    ]);
    return jsonResponse({ hourlyTop, dailyTop, weeklyTop, weeklyTeams, ageMoyenTop, activeRecruteurs });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/droits-acces — droits des administrateurs CozApp (droit-acces-cozapp.html)
// Protégée par mot de passe (guardDroits). Chargée à chaque appel, sans cache :
// le bouton "Recharger" de la page relit la base à la demande.
// ---------------------------------------------------------------
async function handleDroitsAcces(env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);
  try {
    const rows = await runQuery(env, buildDroitsAccesQuery());
    const admins = rows.map((r) => {
      const droits = flattenDroits(r.droits);
      return { email: r.email, maj: r.maj, nb: Object.values(droits).filter(Boolean).length, droits };
    });
    admins.sort((a, b) => b.nb - a.nb || String(a.email).localeCompare(String(b.email)));
    return jsonResponse({ admins });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/salarie, /api/salarie-recherche
// ---------------------------------------------------------------
async function handleSalarie(url, env) {
  const id_utilisateur = url.searchParams.get('id_utilisateur') || '';
  if (!RE_UUID.test(id_utilisateur)) {
    return jsonResponse({ error: 'id_utilisateur manquant ou invalide' }, 400);
  }

  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  const queries = buildSalarieQueries(id_utilisateur);

  try {
    const [identite, missions, performance, resume, profil] = await Promise.all([
      runQuery(env, queries.identite),
      runQuery(env, queries.missions),
      runQuery(env, queries.performance),
      runQuery(env, queries.resume),
      runQuery(env, queries.profil),
    ]);

    const perfByMission = new Map(performance.map((p) => [p.mission_id, p]));
    const missionsAvecPerf = missions.map((m) => ({
      ...m,
      ...(perfByMission.get(m.mission_id) || {
        bs_reel: 0, heures_rue: 0, heures_remuneration: 0, nb_lots: 0,
        taux_reel: null, ratio_h: null,
        don_moyen: null, pct_moins_25: null, score_qualite: null,
        age_median: null, nb_hommes: 0, nb_femmes: 0, nb_autre_genre: 0,
      }),
    }));

    return jsonResponse({
      identite: identite[0] || null,
      missions: missionsAvecPerf,
      resume: resume[0] || null,
      profil: profil[0] || null,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/emplacement
// ---------------------------------------------------------------
async function handleEmplacement(url, env) {
  const id_emplacement = url.searchParams.get('id_emplacement') || '';
  if (!RE_UUID.test(id_emplacement)) {
    return jsonResponse({ error: 'id_emplacement manquant ou invalide' }, 400);
  }

  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  // Filtre de période optionnel (demande explicite, 10/2026) sur la date des lots.
  const date_from = url.searchParams.get('date_from') || '';
  const date_to = url.searchParams.get('date_to') || '';
  if (date_from && !RE_DATE.test(date_from)) return jsonResponse({ error: 'date_from invalide' }, 400);
  if (date_to && !RE_DATE.test(date_to)) return jsonResponse({ error: 'date_to invalide' }, 400);
  const dateRange = date_from && date_to ? { from: date_from, to: date_to } : null;

  const queries = buildEmplacementQueries(id_emplacement, dateRange);

  try {
    const [info, missions, globalStats, tauxParJourSemaine, tauxParMois, horairesBs] = await Promise.all([
      runQuery(env, queries.info),
      runQuery(env, queries.missions),
      runQuery(env, queries.globalStats),
      runQuery(env, queries.tauxParJourSemaine),
      runQuery(env, queries.tauxParMois),
      runQuery(env, queries.horairesBs),
    ]);
    return jsonResponse({
      info: info[0] || null,
      missions,
      globalStats: globalStats[0] || null,
      tauxParJourSemaine,
      tauxParMois,
      horairesBs,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/re-mobilisation, /api/rd-mobilisation
// ---------------------------------------------------------------
async function handleReMobilisation(url, env) {
  const id_mission = url.searchParams.get('mission_id') || '';
  if (!RE_UUID.test(id_mission)) {
    return jsonResponse({ error: 'mission_id manquant ou invalide' }, 400);
  }

  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  try {
    if (await missionIsExcluded(env, id_mission, true, true)) return jsonResponse({ error: 'mission introuvable' }, 404);
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }

  const queries = buildMobilisationQueries(id_mission, null);

  try {
    const [info, logementsGlobal, statut, tauxRencontre, habitations, parRd] = await Promise.all([
      runQuery(env, queries.info),
      runQuery(env, queries.logementsGlobal),
      runQuery(env, queries.statut),
      runQuery(env, queries.tauxRencontre),
      runQuery(env, queries.habitations),
      runQuery(env, queries.parRd),
    ]);
    return jsonResponse({
      info: info[0] || null,
      logementsGlobal: logementsGlobal[0] || null,
      statut,
      tauxRencontre: tauxRencontre[0] || null,
      habitations,
      parRd,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

async function handleRdMobilisation(url, env) {
  const id_mission = url.searchParams.get('mission_id') || '';
  const id_utilisateur = url.searchParams.get('user_id') || '';
  if (!RE_UUID.test(id_mission)) {
    return jsonResponse({ error: 'mission_id manquant ou invalide' }, 400);
  }
  if (!RE_UUID.test(id_utilisateur)) {
    return jsonResponse({ error: 'user_id manquant ou invalide' }, 400);
  }

  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  try {
    if (await missionIsExcluded(env, id_mission, true, true)) return jsonResponse({ error: 'mission introuvable' }, 404);
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }

  const queries = buildMobilisationQueries(id_mission, id_utilisateur);

  try {
    const [info, rd, logementsGlobal, statut, tauxRencontre, habitations] = await Promise.all([
      runQuery(env, queries.info),
      runQuery(env, rdInfoQuery(id_utilisateur)),
      runQuery(env, queries.logementsGlobal),
      runQuery(env, queries.statut),
      runQuery(env, queries.tauxRencontre),
      runQuery(env, queries.habitations),
    ]);
    return jsonResponse({
      info: info[0] || null,
      rd: rd[0] || null,
      logementsGlobal: logementsGlobal[0] || null,
      statut,
      tauxRencontre: tauxRencontre[0] || null,
      habitations,
    });
  } catch (e) {
    return jsonResponse({ error: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/rm-missions
// ---------------------------------------------------------------
const CARD_MISSIONS_EN_COURS = 514;

async function handleRmMissions(env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);

  try {
    const data = await runCardQuery(env, CARD_MISSIONS_EN_COURS);
    // Cette carte est une question Metabase déjà construite (pas du SQL
    // qu'on contrôle ici) : on filtre les clients exclus après coup, sur le
    // nom affiché par la colonne "Clients → Nom" (cf. excluded-clients.js).
    const filtered = Array.isArray(data)
      ? data.filter((row) => !EXCLUDED_CLIENT_NAMES.includes(row && row['Clients → Nom']))
      : data;
    return new Response(JSON.stringify(filtered), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    return jsonResponse({ error: 'metabase_error', message: String(e.message || e) }, 502);
  }
}

// ---------------------------------------------------------------
// /api/logo — logo client via URL S3 pré-signée (Scaleway Object Storage)
// ---------------------------------------------------------------
const S3_BUCKET = 'captive-cae-production';
const S3_REGION = 'fr-par';
const S3_HOST = `${S3_BUCKET}.s3.${S3_REGION}.scw.cloud`;
const LOGO_CACHE_TTL = 1800;
const LOGO_URL_EXPIRES = 3600;

async function handleLogo(url, env) {
  const configError = requireConfig(env);
  if (configError) return jsonResponse({ error: configError }, 500);
  if (!env.SCW_ACCESS_KEY || !env.SCW_SECRET_KEY) {
    return jsonResponse(
      { error: 'missing_s3_credentials', message: 'SCW_ACCESS_KEY / SCW_SECRET_KEY ne sont pas configurées sur ce Worker.' },
      500
    );
  }

  const clientNameRaw = url.searchParams.get('client');
  if (!clientNameRaw) return jsonResponse({ error: 'missing_client' }, 400);
  const sanitized = sanitizeFreeText(clientNameRaw, 200);
  if (!sanitized || sanitized.error) return jsonResponse({ error: 'client invalide' }, 400);

  const cache = caches.default;
  const cacheKey = new Request(`https://cache.internal/logo/${encodeURIComponent(clientNameRaw)}`);
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  // logo_url_source (colonne directe sur clients, ex.
  // "gallery/2025-01-27/logosnsm....jpg") est la source privilégiée —
  // vérifié empiriquement : la clé pointe vers un objet du même bucket S3
  // (captive-cae-production), juste non public (403 sans signature), donc
  // signable avec presignS3GetUrl comme l'ancienne clé ActiveStorage.
  // Repli sur l'attachment ActiveStorage (clients.logo) pour les clients
  // qui n'ont pas encore de logo_url_source renseigné.
  const sql = `
    SELECT c.logo_url_source, b.key AS legacy_key
    FROM public.clients c
    LEFT JOIN public.active_storage_attachments a ON a.record_id = c.id AND a.record_type = 'Client' AND a.name = 'logo'
    LEFT JOIN public.active_storage_blobs b ON b.id = a.blob_id
    WHERE c.nom = '${sanitized.value}'
    LIMIT 1`;

  let rows;
  try {
    rows = await runQuery(env, sql);
  } catch (e) {
    return jsonResponse({ error: 'metabase_error', message: String(e.message || e) }, 502);
  }

  const row = rows[0];
  const key = row && (row.logo_url_source || row.legacy_key);
  if (!key) {
    return jsonResponse({ error: 'logo_not_found', client: clientNameRaw }, 404);
  }

  const signedUrl = await presignS3GetUrl(env, key, LOGO_URL_EXPIRES);
  const cacheable = new Response(null, {
    status: 302,
    headers: { Location: signedUrl, 'Cache-Control': `public, max-age=${LOGO_CACHE_TTL}` },
  });
  await cache.put(cacheKey, cacheable.clone());
  return cacheable;
}

async function presignS3GetUrl(env, objectKey, expiresSeconds) {
  const accessKey = env.SCW_ACCESS_KEY;
  const secretKey = env.SCW_SECRET_KEY;

  const now = new Date();
  const amzdate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const datestamp = amzdate.slice(0, 8);
  const credentialScope = `${datestamp}/${S3_REGION}/s3/aws4_request`;
  const canonicalURI = '/' + objectKey.split('/').map(encodeURIComponent).join('/');

  const queryParams = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKey}/${credentialScope}`,
    'X-Amz-Date': amzdate,
    'X-Amz-Expires': String(expiresSeconds),
    'X-Amz-SignedHeaders': 'host',
  };
  const canonicalQuerystring = Object.keys(queryParams)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k])}`)
    .join('&');

  const canonicalHeaders = `host:${S3_HOST}\n`;
  const canonicalRequest = ['GET', canonicalURI, canonicalQuerystring, canonicalHeaders, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzdate, credentialScope, await sha256Hex(canonicalRequest)].join('\n');

  const kDate = await hmacRaw('AWS4' + secretKey, datestamp);
  const kRegion = await hmacRaw(kDate, S3_REGION);
  const kService = await hmacRaw(kRegion, 's3');
  const kSigning = await hmacRaw(kService, 'aws4_request');
  const signature = await hmacHex(kSigning, stringToSign);

  return `https://${S3_HOST}${canonicalURI}?${canonicalQuerystring}&X-Amz-Signature=${signature}`;
}

async function sha256Hex(message) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(message));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function hmacRaw(key, message) {
  const keyData = typeof key === 'string' ? new TextEncoder().encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey('raw', keyData, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(message)));
}
async function hmacHex(key, message) {
  const raw = await hmacRaw(key, message);
  return [...raw].map((b) => b.toString(16).padStart(2, '0')).join('');
}
