// ---------------------------------------------------------------
// Prime BYOD dans l'export de paie (/api/rh-export?tab=paie, /rrh)
// Règle (Alex, 12/2026) : charte BYOD acceptée => 15 € par mois au prorata
// des jours travaillés, ajoutés à la colonne « Prime Exceptionnelle ».
//   - jours travaillés = jours de mission avec recruteur présent et heures
//     rémunérées > 0 (même définition que la carte 290), comptés à partir du
//     jour de signature de la charte ;
//   - forfait par jour travaillé : 15 € / 21 jours = 0,714… € par jour
//     (TAUX_JOUR), sans plafond mensuel, arrondi à 2 décimales par ligne ;
//   - calculé ligne par ligne : chaque mission reçoit sa part selon ses
//     propres jours (mission 1 => jours 1, mission 2 => jours 2).
//   - /rrh (src=rrh) — périodes (Alex, 11/12/2026) : la prime court à partir d'une charte
//     acceptée et s'arrête au jour d'une charte refusée (le jour du refus n'est
//     plus payé) ; une nouvelle charte acceptée la relance. Les jours travaillés
//     avant le refus restent payés. Chartes non signées (choix vide) ignorées ;
//     aucune charte = pas de prime ;
//   - /rh-export-silae garde l'ancienne règle : début = première charte acceptée
//     après le dernier refus ou charte non signée ; si la plus récente n'est pas
//     acceptée, pas de prime ;
//   - réglage employees.byod_preference (CozLab) prioritaire : « toujours »
//     = prime sur tous les jours travaillés, « jamais » = aucune prime.
// Le choix accepte / refuse n'existe que dans la base « CozLab Production »
// (db 15, table byod_charters) : la carte 290 (db 3) ne peut pas la lire,
// d'où cet ajout côté Worker. Rapprochement salarié : employees.cozapp_uid
// (CozLab) = utilisateur_id (Production) ; la ligne d'export est retrouvée par matricule.
// ---------------------------------------------------------------
import { runQueryOnDatabase, COZLAB_DATABASE_ID, DATABASE_ID, RE_UUID } from './metabase.js';

export const PRIME_BYOD = 15;
export const JOURS_REFERENCE = 21;
export const TAUX_JOUR = PRIME_BYOD / JOURS_REFERENCE;
const COL = 'Prime Exceptionnelle';
const RE_MAT = /^[0-9A-Za-z_-]{1,20}$/;

const SQL_CHARTES = `
SELECT e.cozapp_uid AS uid, b.choice, b.signed_at
FROM byod_charters b
JOIN employees e ON e.id = b.employee_id
WHERE e.cozapp_uid IS NOT NULL AND b.signed_at IS NOT NULL
ORDER BY e.cozapp_uid, b.signed_at`;

const SQL_PREF = `SELECT cozapp_uid AS uid, byod_preference FROM employees WHERE cozapp_uid IS NOT NULL AND byod_preference IN ('toujours', 'jamais')`;

export const normMat = (m) => String(m ?? '').trim();
export const pad = (n) => String(n).padStart(2, '0');
export const round2 = (x) => Math.round(x * 100) / 100;

export function toNumber(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return v;
  let s = String(v).replace(/[\s  €]/g, '');
  if (s.includes(',') && s.includes('.')) s = s.replace(/,/g, '');
  else s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

// Matricules de l'export -> utilisateur_id Production (= cozapp_uid CozLab)
export async function uidsByMatricule(env, rows) {
  const mats = [...new Set(rows.map((r) => normMat(r && r.Matricule)).filter((m) => RE_MAT.test(m)))];
  const uidToMat = new Map();
  for (let i = 0; i < mats.length; i += 500) {
    const list = mats.slice(i, i + 500).map((m) => `'${m}'`).join(', ');
    const res = await runQueryOnDatabase(env, DATABASE_ID, `SELECT matricule, utilisateur_id FROM utilisateur_informations_rh WHERE matricule IN (${list})`);
    for (const x of res) if (RE_UUID.test(String(x.utilisateur_id))) uidToMat.set(String(x.utilisateur_id).toLowerCase(), normMat(x.matricule));
  }
  return uidToMat;
}

// Période des lignes de l'export. La carte 290 renvoie FILTRE_MOIS / FILTRE_ANNEE, mais pas le
// dashboard (colonnes masquées) : on se rabat alors sur la période du filtre « date » de la requête.
//   mode 'mois'    : clé AAAA-MM par ligne, calculs mois par mois ;
//   mode 'periode' : clé unique 'P', calculs sur toute la période (sur la 1re ligne salarié/mission).
const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
function periodFromUrl(url) {
  const raw = (url && url.searchParams.get('date')) || '';
  const today = new Date(`${parisDay(Date.now())}T00:00:00Z`);
  const add = (d, n) => new Date(d.getTime() + n * 86400000);
  const y = today.getUTCFullYear(), m = today.getUTCMonth();
  const mon = add(today, -((today.getUTCDay() + 6) % 7));
  const P = {
    today: [today, add(today, 1)], yesterday: [add(today, -1), today],
    past7days: [add(today, -7), today], past30days: [add(today, -30), today],
    thisweek: [mon, add(mon, 7)], lastweek: [add(mon, -7), mon],
    thismonth: [new Date(Date.UTC(y, m, 1)), new Date(Date.UTC(y, m + 1, 1))],
    lastmonth: [new Date(Date.UTC(y, m - 1, 1)), new Date(Date.UTC(y, m, 1))],
    thisyear: [new Date(Date.UTC(y, 0, 1)), new Date(Date.UTC(y + 1, 0, 1))],
    lastyear: [new Date(Date.UTC(y - 1, 0, 1)), new Date(Date.UTC(y, 0, 1))],
  };
  if (P[raw]) return { from: ymd(P[raw][0]), to: ymd(P[raw][1]) };
  const [a, b] = raw.split('~');
  if (RE_DAY.test(a || '')) { const e = RE_DAY.test(b || '') ? b : a; return { from: a, to: ymd(add(new Date(`${e}T00:00:00Z`), 1)) }; }
  // pas de date : défaut de la carte 290 (« past1months~ » = mois précédent + mois en cours)
  return { from: ymd(new Date(Date.UTC(y, m - 1, 1))), to: ymd(new Date(Date.UTC(y, m + 1, 1))) };
}
export function exportPeriods(rows, url) {
  const ym = (r) => {
    const y = parseInt(String(r && r.FILTRE_ANNEE).replace(/\D/g, ''), 10), m = parseInt(r && r.FILTRE_MOIS, 10);
    return y && m ? `${y}-${pad(m)}` : null;
  };
  const yms = rows.map(ym).filter(Boolean);
  if (yms.length === rows.length) {
    const sorted = [...yms].sort(), last = sorted[sorted.length - 1];
    const [ly, lm] = last.split('-').map(Number);
    return { mode: 'mois', from: `${sorted[0]}-01`, to: lm === 12 ? `${ly + 1}-01-01` : `${ly}-${pad(lm + 1)}-01`, keyOf: ym };
  }
  return { mode: 'periode', ...periodFromUrl(url), keyOf: () => 'P' };
}

// Date (jour) de signature en heure de Paris, AAAA-MM-JJ
function parisDay(ts) {
  return new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
}

export async function addPrimeByod(env, rows, url, { rrh = false } = {}) {
  const dbg = {};
  if (!Array.isArray(rows) || !rows.length) return { rows, count: 0, dbg };

  // 1) début de la prime par salarié (uid CozApp)
  const uidToMat = await uidsByMatricule(env, rows);
  const charters = await runQueryOnDatabase(env, COZLAB_DATABASE_ID, SQL_CHARTES);
  dbg.uids = uidToMat.size; dbg.chartes = charters.length; dbg.charte_ex = charters[0];
  const sig = new Map(); // uid -> périodes [[début, fin exclue | null], ...] (AAAA-MM-JJ)
  // charte acceptée = ouvre une période (si aucune n'est ouverte) ; charte refusée = la ferme ce jour-là
  for (const c of charters) { // triées par uid puis signed_at
    const k = String(c.uid).trim().toLowerCase();
    if (!uidToMat.has(k)) continue;
    const d = parisDay(c.signed_at);
    if (!rrh) { // ancienne règle (/rh-export-silae) : une seule période ouverte, remise à zéro par tout choix non accepté
      if (c.choice !== 'accepte') sig.delete(k);
      else if (!sig.has(k)) sig.set(k, [[d, null]]);
      continue;
    }
    if (c.choice !== 'accepte' && c.choice !== 'refuse') continue; // charte non signée : ignorée
    const per = sig.get(k) || [];
    const open = per.length && per[per.length - 1][1] == null;
    if (c.choice === 'accepte' && !open) per.push([d, null]);
    else if (c.choice === 'refuse' && open) per[per.length - 1][1] = d;
    if (per.length) sig.set(k, per);
  }
  // réglage du salarié (employees.byod_preference) : « toujours » = prime sur tous les jours
  // travaillés, même sans charte ; « jamais » = pas de prime ; vide = selon la charte
  for (const e of await runQueryOnDatabase(env, COZLAB_DATABASE_ID, SQL_PREF)) {
    const k = String(e.uid).trim().toLowerCase();
    if (!uidToMat.has(k)) continue;
    if (e.byod_preference === 'jamais') sig.delete(k);
    else if (e.byod_preference === 'toujours') sig.set(k, [['1900-01-01', null]]);
  }
  dbg.sig = sig.size; dbg.sig_ex = [...sig].slice(0, 3);
  if (!sig.size) return { rows, count: 0, dbg };
  const matsPrime = new Set([...sig.keys()].map((u) => uidToMat.get(u)));

  // 2) période de l'export
  const per = exportPeriods(rows, url);
  const { from, to } = per;
  dbg.periode = { mode: per.mode, from, to };
  const grp = per.mode === 'mois' ? "TO_CHAR(l.date, 'YYYY-MM')" : "'P'";

  // 3) jours travaillés depuis le début, par salarié / mission / mois (base Production)
  // valeurs injectées : uid validés par RE_UUID, dates générées ici (AAAA-MM-JJ)
  const jours = new Map();
  const entries = [...sig].filter(([u]) => RE_UUID.test(u)).flatMap(([u, per]) => per.map(([d, f]) => [u, d, f]));
  for (let i = 0; i < entries.length; i += 400) {
    const values = entries.slice(i, i + 400).map(([u, d, f]) => `('${u}'::uuid, '${d}'::date, ${f ? `'${f}'::date` : 'NULL::date'})`).join(', ');
    const sql = `
WITH sig(uid, d, f) AS (VALUES ${values})
SELECT l.utilisateur_id AS uid, m.code_mission, ${grp} AS ym, COUNT(DISTINCT l.date) AS jours
FROM lots l
JOIN sig ON sig.uid = l.utilisateur_id
JOIN missions m ON m.id = l.mission_id
WHERE l.date >= sig.d AND (sig.f IS NULL OR l.date < sig.f) AND l.date >= '${from}' AND l.date < '${to}'
  AND l.presence_recruteur = true AND l.nombre_horaires_remuneration > 0
GROUP BY 1, 2, 3`;
    for (const j of await runQueryOnDatabase(env, DATABASE_ID, sql)) {
      const mat = uidToMat.get(String(j.uid).toLowerCase());
      if (mat) jours.set(`${mat}|${j.code_mission}|${j.ym}`, Number(j.jours) || 0);
    }
  }

  // 4) forfait par jour travaillé, ligne par ligne (chaque mission selon ses jours)
  let count = 0;
  const done = new Set();
  const out = rows.map((r) => {
    const mat = normMat(r && r.Matricule);
    if (!matsPrime.has(mat)) return r;
    const k = `${mat}|${r['Codes analytiques']}|${per.keyOf(r)}`;
    const j = jours.get(k) || 0;
    if (!j || done.has(k)) return r; // une seule fois par salarié / mission / période
    done.add(k);
    count++;
    const v = round2(toNumber(r[COL]) + TAUX_JOUR * j);
    return { ...r, [COL]: typeof r[COL] === 'number' ? v : String(v) };
  });
  dbg.jours = jours.size; dbg.jours_ex = [...jours].slice(0, 3); dbg.count = count; dbg.row_ex = rows[0] && { m: rows[0].Matricule, c: rows[0]['Codes analytiques'], mo: rows[0].FILTRE_MOIS, an: rows[0].FILTRE_ANNEE };
  return { rows: out, count, dbg };
}
