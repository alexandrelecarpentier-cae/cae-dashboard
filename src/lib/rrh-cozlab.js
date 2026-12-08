// ---------------------------------------------------------------
// Export de paie sur /rrh uniquement (/api/rh-export?tab=paie&src=rrh) :
// compléments lus dans la base « CozLab Production » (db 15). Règles
// décidées par Alex (12/2026). /rh-export-silae garde les valeurs de la carte 290.
//
// Rapprochement : employees.cozapp_uid = utilisateur_id et missions.cozapp_uid =
// missions.id (Production) ; la ligne d'export est retrouvée par matricule + code mission.
// 1) « Mutuelle CDI » = employees.has_mutuelle (OUI / NON).
//    Salarié absent de employees : valeur de la carte 290 conservée.
// 2) Primes de mission_bonuses (une ligne par salarié et par mission).
//    Pas de ligne = aucune prime CozLab.
//    - Prime RE += leader_bonus, Prime Exceptionnelle += exceptional_bonus :
//      versées UNE fois, sur le dernier mois travaillé de la mission (dernier
//      jour avec recruteur présent et heures rémunérées > 0, toutes dates).
//    - Prime référent (referent ET referent_bonus) : 1 € par heure rémunérée
//      sur la mission dans le mois, ajouté à Prime Exceptionnelle.
//    - Indemnités grand déplacement = 14 € × jours travaillés sur la mission si
//      travel_allowance = oui (CozLab seule source, « hébergé » du contrat ignoré) ;
//      sinon 0.
//    Tout s'ajoute aux valeurs existantes (éléments de paie, prime BYOD).
// 3) « Observations sur la fin de contrat » = mission_employee_notes.contract_end_notes
//    et « Commentaires éventuels » = mission_employee_notes.comments (une ligne par
//    salarié et par mission), recopiés tels que saisis sur toutes les lignes du salarié
//    pour cette mission. Rien de saisi : colonne laissée vide.
// ---------------------------------------------------------------
import { runQueryOnDatabase, COZLAB_DATABASE_ID, DATABASE_ID } from './metabase.js';
import { RE_UUID } from './metabase.js';
import { toNumber, round2, uidsByMatricule, exportPeriods } from './byod.js';

const norm = (v) => String(v ?? '').trim();
const setNum = (r, col, add) => {
  const v = round2(toNumber(r[col]) + add);
  r[col] = typeof r[col] === 'number' || r[col] == null ? v : String(v);
};

const SQL_MUTUELLE = 'SELECT cozapp_uid AS uid, has_mutuelle FROM employees WHERE cozapp_uid IS NOT NULL AND has_mutuelle IS NOT NULL';
const SQL_BONUSES = `
SELECT e.cozapp_uid AS uid, m.cozapp_uid AS mission_uid, b.travel_allowance, b.referent, b.referent_bonus, b.leader_bonus, b.exceptional_bonus
FROM mission_bonuses b
JOIN employees e ON e.id = b.employee_id
JOIN missions m ON m.id = b.mission_id
WHERE e.cozapp_uid IS NOT NULL AND m.cozapp_uid IS NOT NULL`;
const SQL_NOTES = `
SELECT e.cozapp_uid AS uid, m.cozapp_uid AS mission_uid, n.contract_end_notes, n.comments
FROM mission_employee_notes n
JOIN employees e ON e.id = n.employee_id
JOIN missions m ON m.id = n.mission_id
WHERE e.cozapp_uid IS NOT NULL AND m.cozapp_uid IS NOT NULL
  AND (NULLIF(TRIM(n.contract_end_notes), '') IS NOT NULL OR NULLIF(TRIM(n.comments), '') IS NOT NULL)`;

export async function applyRrhCozlab(env, rows, url) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const out = rows.map((r) => ({ ...r }));

  const uidToMat = await uidsByMatricule(env, out);
  const per = exportPeriods(out, url);
  const grp = per.mode === 'mois' ? "TO_CHAR(date, 'YYYY-MM')" : "'P'";
  const lc = (v) => String(v ?? '').trim().toLowerCase();

  // 1) Mutuelle
  const mut = new Map();
  for (const e of await runQueryOnDatabase(env, COZLAB_DATABASE_ID, SQL_MUTUELLE)) {
    const mat = uidToMat.get(lc(e.uid));
    if (mat) mut.set(mat, e.has_mutuelle);
  }
  for (const r of out) { const v = mut.get(norm(r.Matricule)); if (v != null) r['Mutuelle CDI'] = v ? 'OUI' : 'NON'; }

  // 2) Primes de mission : lignes CozLab des salariés de l'export
  const lignes = [];
  for (const b of await runQueryOnDatabase(env, COZLAB_DATABASE_ID, SQL_BONUSES)) {
    const uid = lc(b.uid), mid = lc(b.mission_uid);
    if (uidToMat.has(uid) && RE_UUID.test(uid) && RE_UUID.test(mid)) lignes.push({ ...b, uid, mid });
  }
  // heures du mois, dernier mois travaillé et code de la mission (base Production)
  const bonus = new Map(); // matricule|code -> ligne de primes
  const stats = new Map(); // matricule|code|période -> { heures, dernier_jour }
  for (let i = 0; i < lignes.length; i += 400) {
    const chunk = lignes.slice(i, i + 400);
    const values = chunk.map((b) => `('${b.uid}'::uuid, '${b.mid}'::uuid)`).join(', ');
    const codes = await runQueryOnDatabase(env, DATABASE_ID, `SELECT id, code_mission FROM missions WHERE id IN (${chunk.map((b) => `'${b.mid}'`).join(', ')})`);
    const codeOf = new Map(codes.map((c) => [lc(c.id), norm(c.code_mission)]));
    for (const b of chunk) if (codeOf.has(b.mid)) bonus.set(`${uidToMat.get(b.uid)}|${codeOf.get(b.mid)}`, b);
    const sql = `
WITH cible(uid, mid) AS (VALUES ${values}),
t AS (
  SELECT l.utilisateur_id AS uid, l.mission_id AS mid, l.date, COALESCE(l.nombre_horaires_remuneration, 0) AS h
  FROM lots l
  JOIN cible c ON c.uid = l.utilisateur_id AND c.mid = l.mission_id
  WHERE l.presence_recruteur = true AND l.nombre_horaires_remuneration > 0
)
SELECT uid, mid, ${grp} AS ym, SUM(h) AS heures, COUNT(DISTINCT date) AS jours,
  (SELECT TO_CHAR(MAX(t2.date), 'YYYY-MM-DD') FROM t t2 WHERE t2.uid = t.uid AND t2.mid = t.mid) AS dernier_jour
FROM t
WHERE date >= '${per.from}' AND date < '${per.to}'
GROUP BY 1, 2, 3`;
    for (const x of await runQueryOnDatabase(env, DATABASE_ID, sql)) {
      const mat = uidToMat.get(lc(x.uid)), code = codeOf.get(lc(x.mid));
      if (mat && code) stats.set(`${mat}|${code}|${x.ym}`, x);
    }
  }

  // 3) Observations de fin de contrat et commentaires (texte saisi dans CozLab)
  const notes = [];
  for (const n of await runQueryOnDatabase(env, COZLAB_DATABASE_ID, SQL_NOTES)) {
    const uid = lc(n.uid), mid = lc(n.mission_uid);
    if (uidToMat.has(uid) && RE_UUID.test(mid)) notes.push({ ...n, uid, mid });
  }
  const noteOf = new Map(); // matricule|code -> note
  for (let i = 0; i < notes.length; i += 400) {
    const chunk = notes.slice(i, i + 400);
    const codes = await runQueryOnDatabase(env, DATABASE_ID, `SELECT id, code_mission FROM missions WHERE id IN (${chunk.map((n) => `'${n.mid}'`).join(', ')})`);
    const codeOf = new Map(codes.map((c) => [lc(c.id), norm(c.code_mission)]));
    for (const n of chunk) if (codeOf.has(n.mid)) noteOf.set(`${uidToMat.get(n.uid)}|${codeOf.get(n.mid)}`, n);
  }
  for (const r of out) {
    const n = noteOf.get(`${norm(r.Matricule)}|${norm(r['Codes analytiques'])}`);
    if (!n) continue;
    if (norm(n.contract_end_notes)) r['Observations sur la fin de contrat'] = n.contract_end_notes;
    if (norm(n.comments)) r['Commentaires éventuels'] = n.comments;
  }

  const verse = new Set(); // prime RE / exceptionnelle de mission : une seule fois
  const vu = new Set();
  for (const r of out) {
    const k = `${norm(r.Matricule)}|${norm(r['Codes analytiques'])}`;
    const b = bonus.get(k);
    if (!b) { if ('Indemnités grand déplacement' in r) r['Indemnités grand déplacement'] = typeof r['Indemnités grand déplacement'] === 'number' ? 0 : '0'; continue; }
    if (!b.travel_allowance) r['Indemnités grand déplacement'] = typeof r['Indemnités grand déplacement'] === 'number' ? 0 : '0';
    const pk = per.keyOf(r);
    const s = pk && stats.get(`${k}|${pk}`);
    if (!s || vu.has(`${k}|${pk}`)) continue; // heures : une seule fois par salarié / mission / période
    vu.add(`${k}|${pk}`);
    // grand déplacement : 14 € par jour travaillé sur la mission dès que travel_allowance = oui (CozLab seule source)
    if (b.travel_allowance) { const gd = 14 * (Number(s.jours) || 0); r['Indemnités grand déplacement'] = typeof r['Indemnités grand déplacement'] === 'number' ? gd : String(gd); }
    if (b.referent && b.referent_bonus) setNum(r, 'Prime Exceptionnelle', Number(s.heures) || 0);
    // dernier mois travaillé : la période (mois de la ligne, ou période du filtre) contient le dernier jour travaillé
    const dj = String(s.dernier_jour || '');
    const dansPeriode = per.mode === 'mois' ? dj.slice(0, 7) === pk : dj >= per.from && dj < per.to;
    if (dansPeriode && !verse.has(k)) {
      verse.add(k);
      if (b.leader_bonus != null) setNum(r, 'Prime RE', toNumber(b.leader_bonus));
      if (b.exceptional_bonus != null) setNum(r, 'Prime Exceptionnelle', toNumber(b.exceptional_bonus));
    }
  }
  return out;
}
