// ---------------------------------------------------------------
// Export de paie sur /rrh uniquement (/api/rh-export?tab=paie&src=rrh) :
// compléments lus dans la base « CozLab Production » (db 15). Règles
// décidées par Alex (12/2026). /rh-export-silae garde les valeurs de la carte 290.
//
// Rapprochement : employees.cozapp_uid = utilisateur_id et missions.cozapp_uid =
// missions.id (Production) ; la ligne d'export est retrouvée par matricule + code mission.
// 1) « Mutuelle CDI » = employees.has_mutuelle (CozLab) quand la valeur est saisie ;
//    sinon OUI si le contrat de la mission est un CDI, NON si CDD (nature du dernier
//    avenant, sinon du contrat). Nature inconnue : valeur de la carte 290. (Alex, 11/12/2026)
//    « Versement santé CDD » = NON pour tous (aucun champ CozLab à ce jour).
// 2) Primes de mission_bonuses (une ligne par salarié et par mission).
//    Pas de ligne = aucune prime CozLab.
//    - Prime RE += leader_bonus : versée UNE fois, sur le dernier mois travaillé
//      de la mission (dernier jour avec recruteur présent et heures rémunérées > 0,
//      toutes dates). exceptional_bonus n'est plus lu (champ supprimé de CozLab, 11/12/2026).
//    - Prime référent (referent ET referent_bonus) : 1 € par heure rémunérée
//      sur la mission dans le mois, ajouté à Prime Exceptionnelle.
//    - Indemnités grand déplacement = 14 € × jours complets travaillés sur la mission
//      si travel_allowance = oui (CozLab seule source, « hébergé » du contrat ignoré) ;
//      sinon 0. Jour complet = recruteur présent, heures rémunérées > 0 et absence
//      saisie sur le jour d'au plus 1 h (au-delà : pas d'indemnité ce jour-là).
// 4) « Motif de fin de contrat » : STC est remplacé par « fin de contrat » (11/12/2026).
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
SELECT e.cozapp_uid AS uid, m.cozapp_uid AS mission_uid, b.travel_allowance, b.referent, b.referent_bonus, b.leader_bonus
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

  // 1) Mutuelle CDI selon la nature du contrat (CDI = OUI, CDD = NON) ; versement santé CDD = NON
  const nat = new Map(); // matricule|code -> CDI / CDD
  const uids = [...uidToMat.keys()].filter((u) => RE_UUID.test(u));
  for (let i = 0; i < uids.length; i += 400) {
    const list = uids.slice(i, i + 400).map((u) => `'${u}'`).join(', ');
    const sql = `
WITH c AS (
  SELECT DISTINCT ON (utilisateur_id, mission_id) id, utilisateur_id, mission_id, nature_contrat
  FROM contrats WHERE utilisateur_id IN (${list})
  ORDER BY utilisateur_id, mission_id, CASE WHEN oneflow_status = 'signe' THEN 0 ELSE 1 END, updated_at DESC
), av AS (
  SELECT DISTINCT ON (contrat_id) contrat_id, nature_contrat
  FROM avenants WHERE oneflow_status IN ('signe', 'skip', 'publie') AND contrat_id IN (SELECT id FROM c)
  ORDER BY contrat_id, date_debut DESC
)
SELECT c.utilisateur_id AS uid, m.code_mission, UPPER(COALESCE(av.nature_contrat, c.nature_contrat)) AS nature
FROM c JOIN missions m ON m.id = c.mission_id LEFT JOIN av ON av.contrat_id = c.id`;
    for (const x of await runQueryOnDatabase(env, DATABASE_ID, sql)) {
      const mat = uidToMat.get(lc(x.uid));
      if (mat) nat.set(`${mat}|${norm(x.code_mission)}`, norm(x.nature));
    }
  }
  const mut = new Map(); // matricule -> has_mutuelle saisi dans CozLab (prioritaire)
  for (const e of await runQueryOnDatabase(env, COZLAB_DATABASE_ID, SQL_MUTUELLE)) {
    const mat = uidToMat.get(lc(e.uid));
    if (mat) mut.set(mat, e.has_mutuelle);
  }
  for (const r of out) {
    const n = nat.get(`${norm(r.Matricule)}|${norm(r['Codes analytiques'])}`);
    const m = mut.get(norm(r.Matricule));
    if (m != null) r['Mutuelle CDI'] = m ? 'OUI' : 'NON';
    else if (n === 'CDI') r['Mutuelle CDI'] = 'OUI';
    else if (n === 'CDD') r['Mutuelle CDI'] = 'NON';
    if ('Versement santé CDD' in r) r['Versement santé CDD'] = 'NON';
    if (norm(r['Motif de fin de contrat']) === 'STC') r['Motif de fin de contrat'] = 'fin de contrat';
  }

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
  SELECT l.utilisateur_id AS uid, l.mission_id AS mid, l.date, COALESCE(l.nombre_horaires_remuneration, 0) AS h,
    COALESCE(ABS(a.duree_en_minutes), 0) <= 60 AS complet
  FROM lots l
  JOIN cible c ON c.uid = l.utilisateur_id AND c.mid = l.mission_id
  LEFT JOIN absences a ON a.id = l.absence_id
  WHERE l.presence_recruteur = true AND l.nombre_horaires_remuneration > 0
)
SELECT uid, mid, ${grp} AS ym, SUM(h) AS heures, COUNT(DISTINCT date) FILTER (WHERE complet) AS jours_complets,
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
    // grand déplacement : 14 € par jour complet travaillé (absence <= 1 h) dès que travel_allowance = oui (CozLab seule source)
    if (b.travel_allowance) { const gd = 14 * (Number(s.jours_complets) || 0); r['Indemnités grand déplacement'] = typeof r['Indemnités grand déplacement'] === 'number' ? gd : String(gd); }
    if (b.referent && b.referent_bonus) setNum(r, 'Prime Exceptionnelle', Number(s.heures) || 0);
    // dernier mois travaillé : la période (mois de la ligne, ou période du filtre) contient le dernier jour travaillé
    const dj = String(s.dernier_jour || '');
    const dansPeriode = per.mode === 'mois' ? dj.slice(0, 7) === pk : dj >= per.from && dj < per.to;
    if (dansPeriode && !verse.has(k)) {
      verse.add(k);
      if (b.leader_bonus != null) setNum(r, 'Prime RE', toNumber(b.leader_bonus));
    }
  }
  return out;
}

// ---------------------------------------------------------------
// Feuille « Absences (export paie 2) » sur /rrh uniquement (Alex, 11/12/2026).
// Les deux onglets doivent porter sur les mêmes salariés, missions et filtres :
//  - une absence n'est gardée que si elle est saisie sur une mission présente en
//    feuille 1 pour ce salarié (même mission, donc mêmes filtres code / client / période) ;
//  - VALEUR toujours positive (retards négatifs dans la carte 540 : valeur absolue) ;
//  - retard (code 000) => code 630 « Absence non rémunérée (non autorisée) » ;
//  - « 1-1 » (jour suite absence) => code de qualification de l'absence qui ouvre
//    la série : dernière absence du salarié avant ce jour dont le code n'est pas 1-1
//    (recherche jusqu'à 120 jours avant la période, la série peut commencer le mois
//    précédent). Le libellé suit le code. Aucune absence qualifiée trouvée : 1-1 conservé.
//    Le code 0000000 (jour d'arrêt maladie) suit la même transformation ;
//  - la répartition dans les colonnes d'absence de la feuille 1 se fait après ces transformations ;
//  - colonnes d'absence de la feuille 1 = somme des heures réelles (VALEUR) de la
//    feuille 2 pour le salarié et la mission (mêmes totaux sur les deux onglets ; la
//    carte 290 comptait 7 h par jour) : arrêt maladie (AB-100, AB-105), congés payés
//    (AB-300), repos compensateur (AB-361), repos compensateur pénibilité (AB-360).
// ---------------------------------------------------------------
const RE_MAT2 = /^[0-9A-Za-z_-]{1,20}$/;
const LIB_630 = 'Absence non rémunérée (non autorisée)';
// codes « suite d'absence » remplacés par le code qui ouvre la série : 1-1 (jour suite absence)
// et 0000000 (jour d'arrêt maladie), même transformation (Alex, 11/12/2026)
const SUITE = new Set(['1-1', '0000000']);
const COLS_ABS = [ // colonne de la feuille 1 <- codes d'absence de la feuille 2
  ["Nombre d'heures arrêt maladie", ['100', '105']],
  ['Nombre de Conges payés', ['300']],
  ['Nombre de Repos compensateur', ['361']],
  ['Nombre de Repos compensateur Pénibilité', ['360']],
];
const COL_OF = new Map(COLS_ABS.flatMap(([col, codes]) => codes.map((c) => [c, col])));
const pad2 = (n) => String(n).padStart(2, '0');
// libellé de l'absence : colonne « COMMENTAIRES » via le dashboard, sinon « libelle »
const setLib = (r, v) => { if ('COMMENTAIRES' in r) r.COMMENTAIRES = v; else r.libelle = v; };
// jour AAAA-MM-JJ depuis « 2026-12-01T… » ou « 1/12/2026 » (valeurs du dashboard)
function toDay(v) {
  const t = String(v ?? '').trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${pad2(m[2])}-${pad2(m[1])}` : '';
}

// Filtre client sur la feuille 1 (la carte 290 n'a pas ce filtre) : missions du client choisi
export async function filterRrhClient(env, rows, client) {
  if (!client || !Array.isArray(rows) || !rows.length) return rows;
  const codes = [...new Set(rows.map((r) => norm(r['Codes analytiques'])).filter((c) => /^[0-9A-Za-z_-]{1,30}$/.test(c)))];
  if (!codes.length) return [];
  const res = await runQueryOnDatabase(env, DATABASE_ID, `SELECT m.code_mission, c.nom FROM missions m JOIN clients c ON c.id = m.client_id WHERE m.code_mission IN (${codes.map((c) => `'${c}'`).join(', ')})`);
  const ok = new Set(res.filter((x) => norm(x.nom).toLowerCase() === norm(client).toLowerCase()).map((x) => norm(x.code_mission)));
  return rows.filter((r) => ok.has(norm(r['Codes analytiques'])));
}

export async function applyRrhAbsences(env, absRows, paieRows, url, ctx = {}) {
  ctx.absMois = new Map(); // matricule|mission|AAAA-MM -> heures d'absence (toutes les absences de la feuille 2), pour les heures travaillées
  if (!Array.isArray(absRows) || !absRows.length) {
    for (const r of paieRows || []) for (const [col] of COLS_ABS) if (col in r) r[col] = typeof r[col] === 'number' ? 0 : '0';
    return absRows;
  }
  const code = (r) => norm(r.code).replace(/^AB-/, '');
  const mats = [...new Set(absRows.map((r) => norm(r.matricule)).filter((m) => RE_MAT2.test(m)))];
  const per = exportPeriods(paieRows || [], url);
  const from = new Date(`${per.from}T00:00:00Z`); from.setUTCDate(from.getUTCDate() - 120);
  const hist = mats.length ? await runQueryOnDatabase(env, DATABASE_ID, `
SELECT DISTINCT rh.matricule, m.code_mission, TO_CHAR(a.debut AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour, a.debut, ta.code, ta.libelle
FROM lots l
JOIN absences a ON a.id = l.absence_id
JOIN types_absences ta ON ta.id = a.type_absence_id
JOIN missions m ON m.id = l.mission_id
JOIN utilisateur_informations_rh rh ON rh.utilisateur_id = l.utilisateur_id
WHERE rh.matricule IN (${mats.map((m) => `'${m}'`).join(', ')})
  AND a.debut >= '${from.toISOString().slice(0, 10)}' AND a.debut < '${per.to}'
ORDER BY rh.matricule, a.debut`) : [];

  // 1) missions de chaque absence (salarié | jour | code d'origine) ; on ne garde que les missions de la feuille 1
  const paires = new Set((paieRows || []).map((r) => `${norm(r.Matricule)}|${norm(r['Codes analytiques'])}`));
  const missionsOf = new Map();
  for (const x of hist) {
    const k = `${norm(x.matricule)}|${x.jour}|${norm(x.code)}`;
    if (!missionsOf.has(k)) missionsOf.set(k, []);
    missionsOf.get(k).push(norm(x.code_mission));
  }
  const out = [];
  for (const r0 of absRows) {
    const mat = norm(r0.matricule), jour = toDay(r0.debut);
    const ms = missionsOf.get(`${mat}|${jour}|${code(r0)}`) || [];
    const mission = ms.find((c) => paires.has(`${mat}|${c}`));
    if (!mission) continue; // absence saisie sur une autre mission (ou introuvable) : hors export
    // durées toujours positives (les retards arrivent en négatif de la carte 540) : les totaux n'additionnent que du positif
    const val = Math.abs(toNumber(r0.VALEUR));
    out.push({ ...r0, VALEUR: typeof r0.VALEUR === 'number' ? val : String(round2(val)), _mission: mission, _jour: jour });
  }

  // 2) séries 1-1 : code de l'absence qui ouvre la série
  const qualif = new Map(); // matricule|jour -> { code, libelle }
  let mat = null, last = null;
  for (const x of hist) {
    if (x.matricule !== mat) { mat = x.matricule; last = null; }
    if (SUITE.has(norm(x.code))) { if (last) qualif.set(`${norm(mat)}|${x.jour}`, last); }
    else last = { code: norm(x.code), libelle: x.libelle };
  }
  for (const r of out) {
    if (SUITE.has(code(r))) {
      const q = qualif.get(`${norm(r.matricule)}|${r._jour}`);
      if (q) { r.code = `AB-${q.code}`; setLib(r, q.libelle); }
    }
    // 3) retard => 630 (après le 1-1 : une série ouverte par un retard devient 630)
    if (code(r) === '000') { r.code = 'AB-630'; setLib(r, LIB_630); }
  }

  // 4) colonnes d'absence de la feuille 1 = heures réelles de la feuille 2
  const tot = new Map(); // colonne|matricule|mission|période -> heures
  for (const r of out) {
    const km = `${norm(r.matricule)}|${r._mission}|${r._jour.slice(0, 7)}`;
    ctx.absMois.set(km, (ctx.absMois.get(km) || 0) + toNumber(r.VALEUR));
    const col = COL_OF.get(code(r));
    if (!col) continue;
    const pk = per.mode === 'mois' ? r._jour.slice(0, 7) : 'P';
    const k = `${col}|${norm(r.matricule)}|${r._mission}|${pk}`;
    tot.set(k, (tot.get(k) || 0) + toNumber(r.VALEUR));
  }
  const vu = new Set();
  for (const r of paieRows || []) {
    const k = `${norm(r.Matricule)}|${norm(r['Codes analytiques'])}|${per.keyOf(r)}`;
    const first = !vu.has(k); // une seule fois par salarié / mission / période
    vu.add(k);
    for (const [col] of COLS_ABS) {
      if (!(col in r)) continue;
      const v = first ? round2(tot.get(`${col}|${k}`) || 0) : 0;
      r[col] = typeof r[col] === 'number' ? v : String(v);
    }
  }
  return out.map(({ _mission, _jour, ...r }) => r);
}

// ---------------------------------------------------------------
// Heures travaillées sur /rrh, /arh, /drh (src=rrh), demande d'Alex du 14/12/2026 :
//  - « Heures non travaillées » de la carte 290 remplacée, à la même place, par
//    « Heures travaillées » = base mensuelle du contrat − heures d'absence du mois ;
//  - base mensuelle = même logique que la carte 290 (point 16) : durée hebdo en vigueur
//    chaque jour calendaire du mois (dernier avenant « changement de durée / horaires »
//    signé, publié ou ignoré avec durée saisie et date d'effet <= jour ; avenant sans
//    date de début = toute la mission ; sinon durée du contrat), moyenne × 52 / 12,
//    arrondie à 2 décimales (35 h = 151,67) ;
//  - base proratisée en jours calendaires (Alex, 14/12/2026) : seuls comptent les jours du mois
//    compris entre la date de début du contrat et sa date de fin (avenant FPE / rupture en
//    priorité, sinon dernier avenant « changement de durée », sinon contrat) et dans la période
//    du filtre ; base = somme des durées hebdo de ces jours / nb de jours du mois × 52 / 12
//    (ex. 35 h, 2 jours sur 30 : 151,67 × 2 / 30 = 10,11) ;
//  - absences = somme des heures (VALEUR) de la feuille 2, toutes absences confondues,
//    pour le salarié, la mission et le mois (après les transformations 1-1 / 000) ;
//    jamais négatif ;
//  - colonnes N à U de l'export retirées (congés payés, repos compensateur, repos
//    compensateur pénibilité, arrêt maladie : nombres et dates), le détail étant en feuille 2.
//  - 16/12/2026 (Alex) : « Heures travaillées » = heures réellement travaillées et heures
//    complémentaires recalculées (voir HEURES COMPLÉMENTAIRES ci-dessous).
// /rh-export-silae (sans src=rrh) garde la carte 290 telle quelle.
//
// HEURES COMPLÉMENTAIRES (Alex, 16/12/2026), /rrh /arh /drh :
//  - heures du jour = heures rémunérées des lots du salarié sur la mission, recruteur présent
//    (même définition que la carte 290) ; jour travaillé = heures > 0 ;
//  - responsable d'équipe (« Intitulé de poste » commençant par RE : RE, RER, REF, RERF…) :
//    + 1 h sur chacun des 4 premiers jours travaillés de chaque semaine (lundi → dimanche),
//    quel que soit le nombre d'heures rémunérées ce jour-là (sauf 0) ;
//  - « Heures travaillées » = somme de ces heures (RE compris) sur le mois, dans la période du filtre,
//    MOINS les heures complémentaires 25 % et 50 % (ex. 39 h dans la semaine => 35 h + 4 h à 25 %) ;
//  - par semaine : heures au-delà de 35 h, dans la limite de 8 h (35 → 43 h) => « Heures
//    complémentaires 25% » ; au-delà de 43 h => « Heures complémentaires 50% » ; 35 h fixes,
//    quelle que soit la durée du contrat ;
//  - semaine à cheval sur deux mois : chaque partie est comptée dans son mois (même découpage
//    que la carte 290) ; les 4 premiers jours RE se lisent sur la semaine entière ;
//  - libellés sans « Dont » (« Heures complémentaires 25% / 50% », « Heures jours fériés »), même place dans l'export.
// ---------------------------------------------------------------
const COLS_HC = { 'Dont heures complémentaires 25%': 'Heures complémentaires 25%', 'Dont heures complémentaires 50%': 'Heures complémentaires 50%' };
const COLS_RENOMMEES = { 'Dont heures jours fériés': 'Heures jours fériés' }; // valeur de la carte 290, libellé sans « Dont »
const SEUIL_HC = 35, TRANCHE_25 = 8, BONUS_RE = 1, JOURS_RE = 4;
const lundi = (d) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
const COLS_RETIREES = new Set([
  'Nombre de Conges payés', 'Dates de congés payés',
  'Nombre de Repos compensateur', 'Dates de repos compensateur',
  'Nombre de Repos compensateur Pénibilité', 'Dates de repos compensateur pénibilité',
  "Nombre d'heures arrêt maladie", "Dates de l'arrêt maladie",
]);
const RE_CODE = /^[0-9A-Za-z_-]{1,30}$/;

export async function applyRrhHeuresTravaillees(env, rows, url, ctx = {}) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const lc = (v) => String(v ?? '').trim().toLowerCase();
  const per = exportPeriods(rows, url);
  const absMois = ctx.absMois || new Map();

  // base mensuelle par salarié | mission | mois, et mois où le salarié a des lots sur la mission (= lignes de la carte 290)
  const uidToMat = await uidsByMatricule(env, rows);
  const uids = [...uidToMat.keys()].filter((u) => RE_UUID.test(u));
  const codes = [...new Set(rows.map((r) => norm(r['Codes analytiques'])).filter((c) => RE_CODE.test(c)))];
  const base = new Map(); // matricule|code|AAAA-MM -> base
  const moisAvecLots = new Map(); // matricule|code -> [AAAA-MM] du plus récent au plus ancien
  if (uids.length && codes.length && RE_DAY2.test(per.from) && RE_DAY2.test(per.to)) {
    for (let i = 0; i < uids.length; i += 400) {
      const list = uids.slice(i, i + 400).map((u) => `'${u}'`).join(', ');
      const sql = `
WITH c AS (
  SELECT DISTINCT ON (utilisateur_id, mission_id) utilisateur_id, mission_id, duree, date_debut, date_fin
  FROM contrats WHERE utilisateur_id IN (${list})
  ORDER BY utilisateur_id, mission_id, CASE WHEN oneflow_status = 'signe' THEN 0 ELSE 1 END, updated_at DESC
), fca AS (
  -- date de fin : avenant FPE / rupture en priorité, sinon dernier « changement de durée » (carte 290, point 15)
  SELECT DISTINCT ON (ca.utilisateur_id, ca.mission_id) ca.utilisateur_id, ca.mission_id, a.date_fin
  FROM avenants a
  JOIN types_avenants t ON t.id = a.type_avenant_id
  JOIN contrats ca ON ca.id = a.contrat_id
  WHERE ca.utilisateur_id IN (${list})
    AND a.oneflow_status IN ('signe', 'skip', 'publie') AND a.date_fin IS NOT NULL
    AND (t.categorie IN ('fin_period_essai', 'rupture') OR (t.categorie = 'avenant' AND t.libelle ~* 'changement de durée'))
  ORDER BY ca.utilisateur_id, ca.mission_id,
    CASE WHEN t.categorie IN ('fin_period_essai', 'rupture') THEN 0 ELSE 1 END,
    COALESCE(a.date_debut, (a.created_at AT TIME ZONE 'Europe/Paris')::date) DESC, a.created_at DESC
), cm AS (
  SELECT c.utilisateur_id, c.mission_id, c.duree, c.date_debut, COALESCE(fca.date_fin, c.date_fin) AS date_fin, m.code_mission
  FROM c JOIN missions m ON m.id = c.mission_id
  LEFT JOIN fca ON fca.utilisateur_id = c.utilisateur_id AND fca.mission_id = c.mission_id
  WHERE m.code_mission IN (${codes.map((x) => `'${x}'`).join(', ')})
), ad AS (
  SELECT ca.utilisateur_id, ca.mission_id, a.duree, a.created_at, COALESCE(a.date_debut, '-infinity'::date) AS date_effet
  FROM avenants a
  JOIN types_avenants t ON t.id = a.type_avenant_id
  JOIN contrats ca ON ca.id = a.contrat_id
  WHERE ca.utilisateur_id IN (${list})
    AND t.categorie = 'avenant' AND t.libelle ~* 'changement (de )?(durée|horaire)'
    AND a.oneflow_status IN ('signe', 'skip', 'publie') AND a.duree IS NOT NULL
), mois AS (
  SELECT generate_series(date_trunc('month', '${per.from}'::date), ('${per.to}'::date - 1), INTERVAL '1 month')::date AS m
)
SELECT cm.utilisateur_id AS uid, cm.code_mission, TO_CHAR(mois.m, 'YYYY-MM') AS ym,
  ROUND((SELECT SUM(CASE WHEN j.d::date >= '${per.from}'::date AND j.d::date < '${per.to}'::date
                          AND (cm.date_debut IS NULL OR j.d::date >= cm.date_debut)
                          AND (cm.date_fin IS NULL OR j.d::date <= cm.date_fin)
                     THEN COALESCE(
      (SELECT ad.duree FROM ad WHERE ad.utilisateur_id = cm.utilisateur_id AND ad.mission_id = cm.mission_id AND ad.date_effet <= j.d::date
       ORDER BY ad.date_effet DESC, ad.created_at DESC LIMIT 1),
      cm.duree, 0) ELSE 0 END)::numeric / COUNT(*)
    FROM generate_series(mois.m, mois.m + INTERVAL '1 month - 1 day', INTERVAL '1 day') AS j(d)) * 52 / 12, 2) AS base,
  EXISTS (SELECT 1 FROM lots l WHERE l.utilisateur_id = cm.utilisateur_id AND l.mission_id = cm.mission_id
    AND l.date >= GREATEST(mois.m, '${per.from}'::date) AND l.date < LEAST((mois.m + INTERVAL '1 month')::date, '${per.to}'::date)) AS a_lots
FROM cm CROSS JOIN mois
ORDER BY 1, 2, 3 DESC`;
      for (const x of await runQueryOnDatabase(env, DATABASE_ID, sql)) {
        const mat = uidToMat.get(lc(x.uid));
        if (!mat) continue;
        const k = `${mat}|${norm(x.code_mission)}`;
        base.set(`${k}|${x.ym}`, toNumber(x.base));
        if (x.a_lots) { if (!moisAvecLots.has(k)) moisAvecLots.set(k, []); moisAvecLots.get(k).push(x.ym); }
      }
    }
  }

  // heures réellement travaillées par jour (lots), pour les heures travaillées et complémentaires
  const estRE = new Set(); // matricule|code des responsables d'équipe
  for (const r of rows) if (/^RE/i.test(norm(r['Intitulé de poste']))) estRE.add(`${norm(r.Matricule)}|${norm(r['Codes analytiques'])}`);
  const reel = new Map(); // matricule|code|AAAA-MM -> { total, sem: Map(lundi -> heures) }
  if (uids.length && codes.length && RE_DAY2.test(per.from) && RE_DAY2.test(per.to)) {
    for (let i = 0; i < uids.length; i += 400) {
      const list = uids.slice(i, i + 400).map((u) => `'${u}'`).join(', ');
      const sql = `
WITH j AS (
  SELECT l.utilisateur_id AS uid, m.code_mission, l.date, SUM(COALESCE(l.nombre_horaires_remuneration, 0)) AS h
  FROM lots l JOIN missions m ON m.id = l.mission_id
  WHERE l.utilisateur_id IN (${list}) AND m.code_mission IN (${codes.map((x) => `'${x}'`).join(', ')})
    AND l.presence_recruteur = true
    AND l.date >= date_trunc('week', '${per.from}'::date)::date AND l.date < '${per.to}'::date + 7
  GROUP BY 1, 2, 3
  HAVING SUM(COALESCE(l.nombre_horaires_remuneration, 0)) > 0
)
SELECT uid, code_mission, TO_CHAR(date, 'YYYY-MM-DD') AS jour, h,
  ROW_NUMBER() OVER (PARTITION BY uid, code_mission, date_trunc('week', date) ORDER BY date) AS rang_semaine
FROM j`;
      for (const x of await runQueryOnDatabase(env, DATABASE_ID, sql)) {
        const mat = uidToMat.get(lc(x.uid));
        const jour = String(x.jour || '');
        if (!mat || jour < per.from || jour >= per.to) continue;
        const k = `${mat}|${norm(x.code_mission)}`;
        const h = toNumber(x.h) + (estRE.has(k) && Number(x.rang_semaine) <= JOURS_RE ? BONUS_RE : 0);
        const km = `${k}|${jour.slice(0, 7)}`;
        if (!reel.has(km)) reel.set(km, { total: 0, sem: new Map() });
        const e = reel.get(km);
        e.total += h;
        const w = lundi(jour);
        e.sem.set(w, (e.sem.get(w) || 0) + h);
      }
    }
  }
  const hc = (e) => {
    let h25 = 0, h50 = 0;
    for (const t of (e ? e.sem.values() : [])) {
      h25 += Math.min(TRANCHE_25, Math.max(0, t - SEUIL_HC));
      h50 += Math.max(0, t - SEUIL_HC - TRANCHE_25);
    }
    return { h25: round2(h25), h50: round2(h50) };
  };

  // mois de chaque ligne : colonnes FILTRE_* si présentes, sinon ordre de la carte 290 (mois décroissants)
  const rang = new Map();
  const dejaVu = new Set();
  return rows.map((r) => {
    const k = `${norm(r.Matricule)}|${norm(r['Codes analytiques'])}`;
    let ym = per.mode === 'mois' ? per.keyOf(r) : null;
    if (!ym) {
      const ms = moisAvecLots.get(k) || [];
      const n = rang.get(k) || 0; rang.set(k, n + 1);
      ym = ms[Math.min(n, ms.length - 1)] || null;
    }
    // une seule ligne par salarié / mission / mois reçoit les heures (les doublons éventuels : 0)
    const e = ym != null && !dejaVu.has(`${k}|${ym}`) ? reel.get(`${k}|${ym}`) : null;
    if (ym != null) dejaVu.add(`${k}|${ym}`);
    const { h25, h50 } = hc(e);
    // heures travaillées hors heures complémentaires (Alex, 16/12/2026 : 39 h dans la semaine => 35 + 4 en 25 %)
    const ht = ym == null ? null : round2(Math.max(0, (e ? e.total : 0) - h25 - h50));
    const out = {};
    for (const c of Object.keys(r)) {
      if (COLS_RETIREES.has(c)) continue;
      const t = typeof r[c] === 'number' || r[c] == null;
      if (c === 'Heures non travaillées') { out['Heures travaillées'] = ht == null ? null : (t ? ht : String(ht)); continue; }
      if (COLS_HC[c]) { const v = ym == null ? r[c] : (c.includes('25') ? h25 : h50); out[COLS_HC[c]] = ym == null || t ? v : String(v); continue; }
      out[COLS_RENOMMEES[c] || c] = r[c];
    }
    return out;
  });
}
const RE_DAY2 = /^\d{4}-\d{2}-\d{2}$/;
