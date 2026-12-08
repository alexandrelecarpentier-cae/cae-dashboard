// ---------------------------------------------------------------
// Export de paie sur /rrh uniquement (/api/rh-export?tab=paie&src=rrh) :
// compléments lus dans la base « CozLab Production » (db 15). Règles
// décidées par Alex (12/2026). /rh-export garde les valeurs de la carte 290.
//
// 1) « Mutuelle CDI » = employees.has_mutuelle (OUI / NON), par matricule.
//    Salarié absent de employees : valeur de la carte 290 conservée.
// 2) Primes de mission_bonuses (une ligne par salarié et par mission ; rapprochement
//    matricule + code mission). Pas de ligne = aucune prime CozLab.
//    - Prime RE += leader_bonus, Prime Exceptionnelle += exceptional_bonus :
//      versées UNE fois, sur le dernier mois travaillé de la mission (dernier
//      jour avec recruteur présent et heures rémunérées > 0, toutes dates).
//    - Prime référent (referent ET referent_bonus) : 1 € par heure rémunérée
//      sur la mission dans le mois, ajouté à Prime Exceptionnelle.
//    - Indemnités grand déplacement : versées seulement si travel_allowance
//      (ET hébergé = oui, règle déjà dans la carte 290 : 14 € × jours) ;
//      sinon 0.
//    Tout s'ajoute aux valeurs existantes (éléments de paie, prime BYOD).
// ---------------------------------------------------------------
import { runQueryOnDatabase, COZLAB_DATABASE_ID, DATABASE_ID } from './metabase.js';
import { toNumber, round2 } from './byod.js';

const RE_KEY = /^[0-9A-Za-z_-]{1,30}$/;
const norm = (v) => String(v ?? '').trim();
const ymOf = (r) => {
  const y = parseInt(String(r.FILTRE_ANNEE).replace(/\D/g, ''), 10), m = parseInt(r.FILTRE_MOIS, 10);
  return y && m ? `${y}-${String(m).padStart(2, '0')}` : null;
};
const setNum = (r, col, add) => {
  const v = round2(toNumber(r[col]) + add);
  r[col] = typeof r[col] === 'number' || r[col] == null ? v : String(v);
};

const SQL_MUTUELLE = 'SELECT matricule, has_mutuelle FROM employees WHERE matricule IS NOT NULL AND has_mutuelle IS NOT NULL';
const SQL_BONUSES = `
SELECT e.matricule, m.code, b.travel_allowance, b.referent, b.referent_bonus, b.leader_bonus, b.exceptional_bonus
FROM mission_bonuses b
JOIN employees e ON e.id = b.employee_id
JOIN missions m ON m.id = b.mission_id
WHERE e.matricule IS NOT NULL AND m.code IS NOT NULL`;

export async function applyRrhCozlab(env, rows) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const out = rows.map((r) => ({ ...r }));

  // 1) Mutuelle
  const mut = new Map();
  for (const e of await runQueryOnDatabase(env, COZLAB_DATABASE_ID, SQL_MUTUELLE)) mut.set(norm(e.matricule), e.has_mutuelle);
  for (const r of out) { const v = mut.get(norm(r.Matricule)); if (v != null) r['Mutuelle CDI'] = v ? 'OUI' : 'NON'; }

  // 2) Primes de mission
  const inExport = new Set(out.map((r) => `${norm(r.Matricule)}|${norm(r['Codes analytiques'])}`));
  const bonus = new Map();
  for (const b of await runQueryOnDatabase(env, COZLAB_DATABASE_ID, SQL_BONUSES)) {
    const k = `${norm(b.matricule)}|${norm(b.code)}`;
    if (inExport.has(k)) bonus.set(k, b);
  }

  // heures du mois et dernier mois travaillé (base Production), pour les couples ayant une ligne de primes
  const stats = new Map();
  const pairs = [...bonus.keys()].map((k) => k.split('|')).filter(([m, c]) => RE_KEY.test(m) && RE_KEY.test(c));
  for (let i = 0; i < pairs.length; i += 400) {
    const values = pairs.slice(i, i + 400).map(([m, c]) => `('${m}', '${c}')`).join(', ');
    const sql = `
WITH cible(matricule, code) AS (VALUES ${values}),
t AS (
  SELECT r.matricule, m.code_mission AS code, l.date, COALESCE(l.nombre_horaires_remuneration, 0) AS h
  FROM lots l
  JOIN utilisateur_informations_rh r ON r.utilisateur_id = l.utilisateur_id
  JOIN missions m ON m.id = l.mission_id
  JOIN cible c ON c.matricule = r.matricule AND c.code = m.code_mission
  WHERE l.presence_recruteur = true AND l.nombre_horaires_remuneration > 0
)
SELECT matricule, code, TO_CHAR(date, 'YYYY-MM') AS ym, SUM(h) AS heures,
  (SELECT TO_CHAR(MAX(t2.date), 'YYYY-MM') FROM t t2 WHERE t2.matricule = t.matricule AND t2.code = t.code) AS dernier_mois
FROM t
GROUP BY 1, 2, 3`;
    for (const s of await runQueryOnDatabase(env, DATABASE_ID, sql)) stats.set(`${norm(s.matricule)}|${norm(s.code)}|${s.ym}`, s);
  }

  const verse = new Set(); // prime RE / exceptionnelle de mission : une seule fois
  for (const r of out) {
    const k = `${norm(r.Matricule)}|${norm(r['Codes analytiques'])}`;
    const b = bonus.get(k);
    if (!b) { if ('Indemnités grand déplacement' in r) r['Indemnités grand déplacement'] = typeof r['Indemnités grand déplacement'] === 'number' ? 0 : '0'; continue; }
    if (!b.travel_allowance) r['Indemnités grand déplacement'] = typeof r['Indemnités grand déplacement'] === 'number' ? 0 : '0';
    const ym = ymOf(r);
    const s = ym && stats.get(`${k}|${ym}`);
    if (!s) continue;
    if (b.referent && b.referent_bonus) setNum(r, 'Prime Exceptionnelle', Number(s.heures) || 0);
    if (s.dernier_mois === ym && !verse.has(k)) {
      verse.add(k);
      if (b.leader_bonus != null) setNum(r, 'Prime RE', toNumber(b.leader_bonus));
      if (b.exceptional_bonus != null) setNum(r, 'Prime Exceptionnelle', toNumber(b.exceptional_bonus));
    }
  }
  return out;
}
