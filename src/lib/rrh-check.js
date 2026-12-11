// ---------------------------------------------------------------
// /rrh, onglet « Check RH paie » (src=rrh) : ajoute à chaque ligne de la carte 519
// l'id du lot (_lot_id) et l'id de la mission (_mission_id), pour les liens vers
// l'admin CozApp (salarié -> lot, code mission -> mission).
// La carte 519 a ces id, mais masqués dans ses réglages d'affichage : l'export JSON
// du dashboard ne les renvoie pas. On les relit dans la table lots, rapprochés par
// jour + code mission + salarié (même formule « Prénom NOM » que la carte).
// ---------------------------------------------------------------
import { runQueryOnDatabase, DATABASE_ID } from './metabase.js';

const C_DATE = 'Date: Jour';
const C_CODE = 'Missions → Code Mission';
const C_NOM = 'Combiné Utilisateur Informations Personnelles - Utilisateur → Prenom, Utilisateur Informations Personnelles - Utilisateur → Nom';
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_CODE = /^[A-Za-z0-9_-]{1,30}$/;

const key = (jour, code, nom) => `${jour}|${code}|${String(nom || '').trim()}`;

export async function addRrhCheckIds(env, rows) {
  if (!rows || !rows.length) return rows;
  const dates = rows.map((r) => String(r[C_DATE] || '').slice(0, 10)).filter((d) => RE_DATE.test(d)).sort();
  const codes = [...new Set(rows.map((r) => String(r[C_CODE] || '').trim()).filter((c) => RE_CODE.test(c)))];
  if (!dates.length || !codes.length) return rows;
  const lots = new Map(), missions = new Map();
  // /api/dataset renvoie au plus 2 000 lignes : on interroge par tranches de dates (coupées en deux si la limite est atteinte)
  const DAY = 86400000, iso = (t) => new Date(t).toISOString().slice(0, 10);
  const load = async (from, to, chunk) => {
    const sql = `SELECT l.id::text AS lot_id, m.id::text AS mission_id, m.code_mission, l.date::text AS jour,
  upper(substring(uip.prenom, 1, 1)) || lower(substring(uip.prenom, 2, length(uip.prenom))) || ' ' || upper(uip.nom) AS salarie
FROM public.lots l
JOIN public.missions m ON m.id = l.mission_id
LEFT JOIN public.utilisateur_informations_personnelles uip ON uip.utilisateur_id = l.utilisateur_id
WHERE l.date BETWEEN '${iso(from)}' AND '${iso(to)}'
  AND m.code_mission IN (${chunk.map((c) => `'${c}'`).join(', ')})`;
    const res = await runQueryOnDatabase(env, DATABASE_ID, sql);
    if (res.length >= 2000 && to > from) {
      const mid = from + Math.floor((to - from) / DAY / 2) * DAY;
      await load(from, mid, chunk); await load(mid + DAY, to, chunk); return;
    }
    for (const x of res) {
      missions.set(x.code_mission, x.mission_id);
      const k = key(x.jour, x.code_mission, x.salarie);
      if (!lots.has(k)) lots.set(k, x.lot_id);
    }
  };
  const start = Date.parse(dates[0] + 'T00:00:00Z'), end = Date.parse(dates[dates.length - 1] + 'T00:00:00Z');
  for (let i = 0; i < codes.length; i += 200) {
    const chunk = codes.slice(i, i + 200);
    for (let t = start; t <= end; t += 7 * DAY) await load(t, Math.min(t + 6 * DAY, end), chunk);
  }
  return rows.map((r) => {
    const code = String(r[C_CODE] || '').trim();
    return { ...r, _lot_id: lots.get(key(String(r[C_DATE] || '').slice(0, 10), code, r[C_NOM])) || null, _mission_id: missions.get(code) || null };
  });
}
