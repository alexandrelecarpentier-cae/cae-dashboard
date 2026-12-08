import { isExcludedClient } from './excluded-clients.js';

export const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RE_CODE = /^[A-Za-z0-9_-]{1,30}$/;
export const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const GENRES = ['monsieur', 'madame'];
export const TRANCHES_AGE = ['18-20', '21-25', '26-35', '36-50', '50 et +'];
export const DATABASE_ID = 3; // base "Production" dans Metabase (4 = Staging — cf. mode staging/prod, index.js)

// Point de passage unique pour /api/client, /api/facets et
// /api/client-missions (toutes appellent readClientId) : un client exclu
// (cf. excluded-clients.js) ne doit jamais être consultable, même via un
// lien direct connaissant son id_client.
export function readClientId(url) {
  const id_client = url.searchParams.get('id_client') || '';
  if (!RE_UUID.test(id_client)) return { error: 'id_client manquant ou invalide' };
  if (isExcludedClient(id_client)) return { error: 'client non disponible' };
  return { id_client };
}

// Pour les valeurs libres (ville, nom d'emplacement) : accents et apostrophes
// autorisés (données réelles type "INTERMARCHÉ GRADIGNAN", "L'Isle-Adam"),
// mais on échappe les apostrophes pour l'injection dans une chaîne SQL
// littérale, et on rejette tout ce qui ressemble à une tentative d'évasion
// (commentaires SQL, points-virgules).
export function sanitizeFreeText(value, maxLen = 100) {
  if (!value) return null;
  const v = String(value).slice(0, maxLen);
  if (/(--|\/\*|\*\/|;)/.test(v)) return { error: 'valeur invalide' };
  return { value: v.replace(/'/g, "''") };
}

export async function runQuery(env, sql) {
  // env.METABASE_DATABASE_ID est posé par index.js quand l'URL contient
  // ?staging=1 — sinon on reste sur la base Production par défaut.
  const database = env.METABASE_DATABASE_ID || DATABASE_ID;
  const res = await fetch(`${env.METABASE_URL}/api/dataset`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.METABASE_API_KEY,
    },
    body: JSON.stringify({
      database,
      type: 'native',
      native: { query: sql },
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Metabase ${res.status}: ${text.slice(0, 300)}`);
  }

  const json = await res.json();
  // Metabase répond 202 même quand la requête échoue (droits, SQL...) : on remonte l'erreur au lieu d'un résultat vide
  if (json.error || json.status === 'failed') throw new Error(`Metabase (base ${database}) : ${String(json.error || 'échec de la requête').slice(0, 300)}`);
  const cols = (json.data?.cols || []).map((c) => c.name);
  const rows = json.data?.rows || [];
  return rows.map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}

// SQL natif sur une base Metabase précise (ignore le mode staging) — utilisé
// pour lire la base « CozLab Production » (id 15), cf. byod.js.
export const COZLAB_DATABASE_ID = 15;
export async function runQueryOnDatabase(env, database, sql) {
  return runQuery({ ...env, METABASE_DATABASE_ID: database }, sql);
}

// Interroge une question Metabase déjà construite par son ID (au lieu de SQL
// natif) — utilisé pour la vue RM globale, qui reprend telle quelle la
// question Metabase "Missions en cours" (id 514, toutes missions tous
// clients confondus) plutôt que de réécrire cette agrégation en SQL.
// NB : une carte Metabase est liée à sa propre base au moment de sa
// création — le mode staging (paramètre ?staging=1, cf. index.js) n'a donc
// aucun effet ici, contrairement à runQuery(). /rm reste toujours branché
// sur la carte 514 de Production.
export async function runCardQuery(env, cardId, missionId) {
  const payload = {};
  if (missionId) {
    payload.parameters = [
      { type: 'id', target: ['variable', ['template-tag', 'mission_id']], value: missionId },
    ];
  }
  const res = await fetch(`${env.METABASE_URL}/api/card/${cardId}/query/json`, {
    method: 'POST',
    headers: { 'x-api-key': env.METABASE_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Metabase ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json();
}

// Interroge une carte du dashboard Metabase "Dashboard RH" (id 39) en passant
// par son dashcard, pour pouvoir appliquer les filtres du dashboard (date,
// code mission, salarié, client, TR attribué) — utilisé par /rh-suivi et
// /rh-export-silae, qui reprennent le contenu de certains onglets de ce dashboard.
// Comme pour runCardQuery : ces cartes sont liées à la base Production, le
// mode staging (?staging=1) n'a aucun effet ici. L'endpoint /query/json n'est
// pas plafonné à 2000 lignes (contrairement à l'affichage dans Metabase).
export const RH_DASHBOARD_ID = 39;

export async function runDashcardQuery(env, dashcardId, cardId, parameters, formatRows = false) {
  const res = await fetch(
    `${env.METABASE_URL}/api/dashboard/${RH_DASHBOARD_ID}/dashcard/${dashcardId}/card/${cardId}/query/json`,
    {
      method: 'POST',
      headers: { 'x-api-key': env.METABASE_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parameters: parameters || [], format_rows: !!formatRows }),
    },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Metabase ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json();
}

// Valeurs proposées par un filtre du dashboard (liste complète ou recherche).
export async function fetchDashboardParamValues(env, paramId, query) {
  const base = `${env.METABASE_URL}/api/dashboard/${RH_DASHBOARD_ID}/params/${paramId}`;
  const url = query ? `${base}/search/${encodeURIComponent(query)}` : `${base}/values`;
  const res = await fetch(url, { headers: { 'x-api-key': env.METABASE_API_KEY } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Metabase ${res.status}: ${text.slice(0, 300)}`);
  }
  const json = await res.json();
  return (json.values || []).map((v) => (Array.isArray(v) ? v[0] : v)).filter((v) => v != null && v !== '');
}

export function requireConfig(env) {
  if (!env.METABASE_URL || !env.METABASE_API_KEY) {
    return 'Configuration serveur incomplète (METABASE_URL / METABASE_API_KEY manquants)';
  }
  return null;
}

export function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
