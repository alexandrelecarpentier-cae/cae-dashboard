// Requêtes SQL du dashboard "Qualité" (/qualite) : reprise repensée du
// dashboard Metabase 42 "Dashboard Qualité" (12/2026). Une section par
// onglet, chargée à la demande (paramètre `section` de /api/qualite) :
//   - kpis        : questions 559 / 560 / 561 (indicateurs mission + dons
//                   suspects, global ET par salarié en une seule requête via
//                   GROUPING SETS)
//   - qualite     : question 565 "Suivi qualité" (liste des dons en alerte),
//                   avec le contrôle "👯 Doublon iban" ajouté
//   - transmission: question 386 "Suivi des transmissions"
//   - statuts     : question 359 "Suivi du statut des dons"
//   - types       : question 356 "Suivi des dons" (rue / site privé)
//   - dons        : question 405 "Liste des dons"
//   - bloques     : onglet « Dons bloqués » (12/2026) : dons bloqués, raison
//                   (alerte qualité ou code banque bloqué), auteur et date
//                   du blocage tirés du journal versions (PaperTrail)
//   - actifs      : question 611 "Salariés actifs (hors FRGEN)" (12/2026),
//                   indépendante des filtres de la page
// La question 497 "Veille qualité" est en base MySQL Legacy (base 7), que
// ce Worker n'interroge pas : non reprise.
//
// Contrôles qualité : même CASE que /rd, /re-collecte, /rm-collecte, /mission
// (donMotifCase, sql-rd.js), + "👯 Doublon iban" propre à /qualite.
//
// Filtres communs (tous optionnels, combinables) : période sur la date du
// lot (l.date, jours futurs exclus), association, mission, statut de mission,
// RM, RE, recruteur (nom libre). Clients exclus + missions mobilisation
// écartés (excludeClientsClause).
import { codeBanqueLateral } from './banques.js';
import { excludeClientsClause } from './excluded-clients.js';
import { donMotifCase } from './sql-rd.js';

export const QUALITE_SECTIONS = ['kpis', 'qualite', 'transmission', 'statuts', 'types', 'dons', 'bloques', 'actifs'];
export const STATUTS_DON = ['nouveau', 'en_attente', 'transmis', 'incomplet', 'annule'];
export const STATUTS_MISSION = ['en_cours', 'terminee', 'en_attente', 'annulee'];
const LIST_LIMIT = 3000;

// p : valeurs déjà validées par le handler (uuid, dates AAAA-MM-JJ,
// whitelist, texte libre échappé).
function scopeClause(p) {
  const c = ['l.date <= CURRENT_DATE'];
  if (p.date_from) c.push(`l.date >= '${p.date_from}'`);
  if (p.date_to) c.push(`l.date <= '${p.date_to}'`);
  if (p.id_client) c.push(`m.client_id = '${p.id_client}'`);
  if (p.id_mission) c.push(`m.id = '${p.id_mission}'`);
  if (p.statut_mission) c.push(`m.statut_mission = '${p.statut_mission}'`);
  if (p.rm_id) c.push(`m.responsable_mission_id = '${p.rm_id}'`);
  if (p.re_id) c.push(`m.responsable_equipe_id = '${p.re_id}'`);
  if (p.recruteur) {
    c.push(`l.utilisateur_id IN (SELECT utilisateur_id FROM utilisateur_informations_personnelles
      WHERE (coalesce(prenom,'') || ' ' || coalesce(nom,'')) ILIKE '%${p.recruteur}%'
         OR (coalesce(nom,'') || ' ' || coalesce(prenom,'')) ILIKE '%${p.recruteur}%')`);
  }
  return `${c.join('\n      AND ')}\n      ${excludeClientsClause('m')}`;
}

function statutDonClause(p, alias = 'd') {
  return p.statut_don ? `AND ${alias}.statut = '${p.statut_don}'` : '';
}

// CTE communs au contrôle qualité. `donsCte` = nom d'un CTE déjà défini
// exposant donateur_id.
//
// 👯 Doublon iban : l'IBAN du donateur (table informations_bancaires,
// hors lignes annulées et IBAN vides) est aussi celui d'au moins un autre
// donateur dont le nom + prénom diffèrent (casse, espaces et accents ignorés). Un même nom + prénom n'est pas
// compté : la base crée un donateur par don, un donateur fidèle aurait sinon
// toujours un "doublon" (ce cas relève déjà de "Donateur multiple").
// Les IBAN sont chiffrés en base (chiffrement déterministe : même IBAN = même
// valeur chiffrée), on compare donc les valeurs chiffrées telles quelles.
// Pas d'index sur iban : la recherche parcourt toute la table (~10-15 s).
// Doublon iban et Donateur multiple ne portent que sur les dons nouveau /
// en attente / transmis (le don alerté comme les autres dons comparés).
// Nom / prénom normalisés pour le doublon iban (demande 16/12/2026) :
// casse, espaces et accents ignorés (« Léo » = « Leo », « Maëlle » =
// « Maelle »). Pas d'extension unaccent en base : translate() d'abord (la
// base ne met pas en minuscule les lettres accentuées), puis LOWER.
const ACCENTS = 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿÀÂÄÁÃÅÇÉÈÊËÍÌÎÏÑÓÒÔÖÕÚÙÛÜÝŸ';
const SANS_ACCENTS = 'aaaaaaceeeeiiiinooooouuuuyyAAAAAACEEEEIIIINOOOOOUUUUYY';
function normNom(expr) {
  return `LOWER(TRIM(translate(${expr}, '${ACCENTS}', '${SANS_ACCENTS}')))`;
}

function qualiteCtes(donsCte) {
  return `recruteur_contacts AS (
    SELECT u_c.email, u_c.telephone, u_c.utilisateur_id,
      INITCAP(LOWER(u_p.prenom)) || ' ' || UPPER(u_p.nom) AS nom_complet
    FROM utilisateur_informations_contact u_c
    JOIN utilisateur_informations_personnelles u_p ON u_p.utilisateur_id = u_c.utilisateur_id
    WHERE EXISTS (SELECT 1 FROM donateurs don WHERE LOWER(don.email) = LOWER(u_c.email))
),
donateur_stats AS (
    SELECT dn.email, COUNT(DISTINCT d.id) AS nb_dons_total
    FROM donateurs dn
    JOIN dons d ON d.donateur_id = dn.id AND d.statut IN ('nouveau','en_attente','transmis')
    WHERE dn.email IN (SELECT email FROM donateurs WHERE id IN (SELECT donateur_id FROM ${donsCte} WHERE statut IN ('nouveau','en_attente','transmis')))
      AND dn.email NOT ILIKE '%nomail%'
    GROUP BY dn.email
),
iban_don AS (
    SELECT DISTINCT ib.donateur_id, ib.iban
    FROM informations_bancaires ib
    WHERE ib.donateur_id IN (SELECT donateur_id FROM ${donsCte} WHERE statut IN ('nouveau','en_attente','transmis'))
      AND ib.iban IS NOT NULL AND ib.code_banque IS NOT NULL
      AND ib.annulation IS NOT TRUE
),
-- Paires (donateur du périmètre, autre donateur au même IBAN et au nom ou
-- prénom différent). Référencée deux fois dans /qualite (iban_doublon et
-- iban_autres_dons) : Postgres la matérialise, la table des IBAN n'est
-- parcourue qu'une fois.
iban_pairs AS (
    SELECT DISTINCT i.donateur_id, ib2.donateur_id AS autre_id
    FROM iban_don i
    JOIN informations_bancaires ib2 ON ib2.iban = i.iban AND ib2.donateur_id <> i.donateur_id
      AND ib2.annulation IS NOT TRUE
    JOIN donateurs d1 ON d1.id = i.donateur_id
    JOIN donateurs d2 ON d2.id = ib2.donateur_id
    WHERE (${normNom('d2.nom')}, ${normNom('d2.prenom')}) <> (${normNom('d1.nom')}, ${normNom('d1.prenom')})
      AND EXISTS (SELECT 1 FROM dons dx WHERE dx.donateur_id = ib2.donateur_id AND dx.statut IN ('nouveau','en_attente','transmis'))
),
iban_doublon AS (
    SELECT p.donateur_id,
      COUNT(DISTINCT ${normNom('d2.nom')} || '|' || ${normNom('d2.prenom')}) AS nb_autres_titulaires,
      STRING_AGG(DISTINCT INITCAP(LOWER(TRIM(d2.prenom))) || ' ' || UPPER(TRIM(d2.nom)), ', ') AS autres_titulaires
    FROM iban_pairs p
    JOIN donateurs d2 ON d2.id = p.autre_id
    GROUP BY p.donateur_id
)`;
}

// Jointures nécessaires au CASE (alias df = don, don = donateur).
function qualiteJoins() {
  return `JOIN donateurs don ON don.id = df.donateur_id
  LEFT JOIN utilisateur_informations_personnelles u_p_actuel ON u_p_actuel.utilisateur_id = df.lot_utilisateur_id
  LEFT JOIN utilisateur_informations_contact u_c_actuel ON u_c_actuel.utilisateur_id = df.lot_utilisateur_id
  LEFT JOIN donateur_stats dts ON dts.email = don.email AND df.statut IN ('nouveau','en_attente','transmis')
  LEFT JOIN iban_doublon ibd ON ibd.donateur_id = don.id AND df.statut IN ('nouveau','en_attente','transmis')
  LEFT JOIN recruteur_contacts rc_tiers ON (
      (LOWER(don.email) = LOWER(rc_tiers.email) OR NULLIF(don.telephone_mobile,'') = rc_tiers.telephone)
      AND rc_tiers.utilisateur_id <> df.lot_utilisateur_id
  )`;
}

const MOTIF = donMotifCase('df', 'don', 'u_p_actuel', 'u_c_actuel', 'rc_tiers', 'dts', 'ibd');

// Un don compte comme "suspect" dans les compteurs (même règle que /rd,
// /re-collecte, /rm-collecte, /mission) : motif différent de Ok, sauf
// "Donateur multiple" qui ne compte que si le donateur a plus de 5 dons.
const SUSPECT = `motif <> '✅ Ok' AND (motif <> '👥 Donateur multiple' OR nb_dons_total > 5)`;

// ---------------------------------------------------------------
// kpis — questions 560 (global) et 561 (par salarié)
// ---------------------------------------------------------------
function buildKpisQuery(p) {
  return `WITH lots_f AS (
    SELECT l.*
    FROM lots l
    JOIN missions m ON m.id = l.mission_id
    WHERE ${scopeClause(p)}
),
dons_f AS (
    SELECT d.*, l.utilisateur_id AS lot_utilisateur_id,
      (coalesce(l.heures_remuneration_completes, true) OR l.date < CURRENT_DATE) AS lot_complet
    FROM dons d
    JOIN lots_f l ON l.id = d.lot_id
),
${qualiteCtes('dons_f')},
dons_q AS (
    SELECT df.id, df.statut, df.montant, df.lot_utilisateur_id, df.lot_complet,
      coalesce(dts.nb_dons_total, 0) AS nb_dons_total,
      ${MOTIF} AS motif,
      df.bloque,
      CASE WHEN don.date_de_naissance IS NOT NULL THEN DATE_PART('year', AGE(df.created_at, don.date_de_naissance)) END AS age_donateur
    FROM dons_f df
    ${qualiteJoins()}
),
heures AS (
    SELECT utilisateur_id, GROUPING(utilisateur_id) AS is_total,
      -- journée du jour aux heures non déclarées : ignorée pour les heures jusqu'au lendemain (ses BS comptent, cf. stats)
      SUM(nombre_horaires_rue) FILTER (WHERE presence_recruteur IS DISTINCT FROM false AND (coalesce(heures_remuneration_completes, true) OR date < CURRENT_DATE))::numeric AS heures_rue,
      SUM(nombre_horaires_remuneration) FILTER (WHERE coalesce(nombre_horaires_remuneration, 0) <> 0 AND presence_recruteur IS DISTINCT FROM false AND (coalesce(heures_remuneration_completes, true) OR date < CURRENT_DATE))::numeric AS heures_rem
    FROM lots_f
    GROUP BY GROUPING SETS ((utilisateur_id), ())
),
stats AS (
    SELECT lot_utilisateur_id AS utilisateur_id, GROUPING(lot_utilisateur_id) AS is_total,
      COUNT(DISTINCT id) FILTER (WHERE statut IN ('nouveau','en_attente','transmis','incomplet','annule')) AS bs_rue,
      COUNT(DISTINCT id) FILTER (WHERE statut IN ('nouveau','en_attente','transmis')) AS bs_reel,
      COUNT(DISTINCT id) FILTER (WHERE statut IN ('nouveau','en_attente','transmis') AND lot_complet) AS bs_reel_complet,
      AVG(montant) FILTER (WHERE statut IN ('nouveau','en_attente','transmis')) AS don_moyen,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY age_donateur) FILTER (WHERE statut IN ('nouveau','en_attente','transmis')) AS age_median,
      COUNT(DISTINCT id) FILTER (WHERE statut = 'incomplet') AS bs_incomplets,
      COUNT(DISTINCT id) FILTER (WHERE statut = 'annule') AS bs_annules,
      COUNT(DISTINCT id) FILTER (WHERE age_donateur < 25 AND statut IN ('nouveau','en_attente','transmis')) AS nb_moins_25,
      COUNT(DISTINCT id) FILTER (WHERE age_donateur IS NOT NULL AND statut IN ('nouveau','en_attente','transmis')) AS nb_age_connu,
      COUNT(DISTINCT id) FILTER (WHERE ${SUSPECT} AND statut IN ('nouveau','en_attente','transmis')) AS dons_suspects_valides,
      COUNT(DISTINCT id) FILTER (WHERE ${SUSPECT} AND statut IN ('nouveau','en_attente')) AS dons_suspects,
      COUNT(DISTINCT id) FILTER (WHERE ${SUSPECT} AND statut = 'nouveau') AS suspects_nouveau,
      COUNT(DISTINCT id) FILTER (WHERE ${SUSPECT} AND statut = 'annule') AS suspects_annules,
      COUNT(DISTINCT id) FILTER (WHERE motif = '👯 Doublon iban' AND statut IN ('nouveau','en_attente','transmis')) AS doublons_iban,
      -- Don bloqué (dons.bloque, posé dans CozApp ; bloque_le = date du blocage), tous statuts.
      COUNT(DISTINCT id) FILTER (WHERE bloque IS TRUE) AS dons_bloques
    FROM dons_q
    GROUP BY GROUPING SETS ((lot_utilisateur_id), ())
)
SELECT
  h.is_total,
  h.utilisateur_id,
  CASE WHEN h.is_total = 1 THEN NULL
       ELSE COALESCE(INITCAP(LOWER(u_p.prenom)) || ' ' || UPPER(u_p.nom), 'Non attribué') END AS salarie,
  COALESCE(s.bs_rue, 0) AS bs_rue,
  COALESCE(s.bs_reel, 0) AS bs_reel,
  h.heures_rue, h.heures_rem,
  s.age_median, s.don_moyen,
  COALESCE(s.bs_incomplets, 0) AS bs_incomplets,
  COALESCE(s.bs_annules, 0) AS bs_annules,
  COALESCE(s.dons_suspects_valides, 0) AS dons_suspects_valides,
  COALESCE(s.dons_suspects, 0) AS dons_suspects,
  COALESCE(s.suspects_nouveau, 0) AS suspects_nouveau,
  COALESCE(s.suspects_annules, 0) AS suspects_annules,
  COALESCE(s.doublons_iban, 0) AS doublons_iban,
  COALESCE(s.dons_bloques, 0) AS dons_bloques,
  COALESCE(s.bs_reel_complet, 0)::numeric / NULLIF(h.heures_rue, 0) AS taux_reel,
  h.heures_rue / NULLIF(h.heures_rem, 0) AS ratio_h,
  COALESCE(s.bs_reel, 0)::numeric / NULLIF(s.bs_rue, 0) AS taux_transfo,
  s.nb_moins_25::numeric / NULLIF(s.nb_age_connu, 0) AS pct_moins_25
FROM heures h
LEFT JOIN stats s ON s.is_total = h.is_total
                  AND (h.is_total = 1 OR s.utilisateur_id = h.utilisateur_id)
LEFT JOIN utilisateur_informations_personnelles u_p ON h.is_total = 0 AND u_p.utilisateur_id = h.utilisateur_id
ORDER BY h.is_total DESC, salarie;`;
}

// ---------------------------------------------------------------
// qualite — question 565 "Suivi qualité" : un don par ligne, motif <> Ok.
// p.bloque : dons bloqués (dons.bloque) uniquement, qu'ils aient une alerte
// ou non (motif « ✅ Ok » possible).
// Le filtre "type d'alerte" est appliqué côté page (compteurs par type
// calculés sur toute la liste).
// ---------------------------------------------------------------
function buildQualiteQuery(p) {
  const statuts = p.statut_don ? `('${p.statut_don}')` : "('nouveau','en_attente','transmis')";
  return `WITH dons_f AS (
    SELECT d.*, l.utilisateur_id AS lot_utilisateur_id, l.date AS lot_date,
      m.code_mission, m.client_id AS mission_client_id,
      m.responsable_equipe_id, m.responsable_mission_id
    FROM dons d
    JOIN lots l ON l.id = d.lot_id
    JOIN missions m ON m.id = l.mission_id
    WHERE ${scopeClause(p)}
      AND d.statut IN ${statuts}
),
${qualiteCtes('dons_f')},
-- Dons des autres titulaires du même IBAN (ligne dépliable de l'onglet
-- Suivi qualité), statuts nouveau / en attente / transmis, sans filtre de période.
iban_autres_dons AS (
    SELECT p.donateur_id,
      JSON_AGG(JSON_BUILD_OBJECT(
        'don_id', d.id, 'created_at', d.created_at, 'statut', d.statut, 'montant', d.montant, 'rum', d.rum,
        'donateur', INITCAP(LOWER(d2.prenom)) || ' ' || UPPER(d2.nom),
        'asso', cl.nom, 'code_mission', m.code_mission,
        'recruteur', INITCAP(LOWER(uip.prenom)) || ' ' || UPPER(uip.nom)
      ) ORDER BY d.created_at DESC) AS autres_dons
    FROM iban_pairs p
    JOIN donateurs d2 ON d2.id = p.autre_id
    JOIN dons d ON d.donateur_id = p.autre_id AND d.statut IN ('nouveau','en_attente','transmis')
    JOIN lots l ON l.id = d.lot_id
    JOIN missions m ON m.id = l.mission_id
    JOIN clients cl ON cl.id = m.client_id
    LEFT JOIN utilisateur_informations_personnelles uip ON uip.utilisateur_id = l.utilisateur_id
    GROUP BY p.donateur_id
),
q AS (
    SELECT
      cl.nom AS asso,
      iad.autres_dons AS autres_dons_iban,
      df.code_mission,
      CASE WHEN df.old_cae_id IS NULL THEN 'CozApp' ELSE 'BO' END AS source,
      INITCAP(LOWER(don.prenom)) || ' ' || UPPER(don.nom) AS donateur,
      coalesce(dts.nb_dons_total, 0) AS nb_dons_total,
      coalesce(ibd.nb_autres_titulaires, 0) AS nb_autres_titulaires_iban,
      ibd.autres_titulaires AS autres_titulaires_iban,
      concat_ws(' ', don.adresse, don.code_postal, don.ville) AS adresse,
      don.email, don.telephone_mobile, don.telephone_fixe,
      df.montant, df.statut, df.date_transmission, df.created_at, df.rum,
      df.id AS don_id, df.lot_id, df.bloque, df.bloque_le,
      INITCAP(LOWER(u_p_actuel.prenom)) || ' ' || UPPER(u_p_actuel.nom) AS recruteur,
      INITCAP(LOWER(u_p_re.prenom)) || ' ' || UPPER(u_p_re.nom) AS re_nom,
      INITCAP(LOWER(u_p_rm.prenom)) || ' ' || UPPER(u_p_rm.nom) AS rm_nom,
      rc_tiers.nom_complet AS recruteur_coordonnees_utilisees,
      ${MOTIF} AS motif
    FROM dons_f df
    ${qualiteJoins()}
    JOIN clients cl ON cl.id = df.mission_client_id
    LEFT JOIN iban_autres_dons iad ON iad.donateur_id = don.id
    LEFT JOIN utilisateur_informations_personnelles u_p_re ON u_p_re.utilisateur_id = df.responsable_equipe_id
    LEFT JOIN utilisateur_informations_personnelles u_p_rm ON u_p_rm.utilisateur_id = df.responsable_mission_id
)
-- DISTINCT ON : un don peut matcher plusieurs "autres recruteurs" (jointure
-- rc_tiers), on n'en garde qu'une ligne.
SELECT * FROM (
  SELECT DISTINCT ON (don_id) * FROM q WHERE ${p.bloque ? 'bloque IS TRUE' : "motif <> '✅ Ok'"} ORDER BY don_id
) x
ORDER BY created_at DESC
LIMIT ${LIST_LIMIT};`;
}

// ---------------------------------------------------------------
// transmission — question 386 : dons par statut de transmission, par
// association, avec les réglages de transmission du client.
// ---------------------------------------------------------------
function buildTransmissionQuery(p) {
  return `SELECT cl.id AS client_id, cl.nom AS asso,
  array_to_string(cl.jours_transmission, ', ') AS jours_transmission,
  cl.heure_transmission,
  cl.delai_avant_transmission_automatique,
  COUNT(DISTINCT d.id) FILTER (WHERE d.statut = 'nouveau') AS nouveau,
  COUNT(DISTINCT d.id) FILTER (WHERE d.statut = 'en_attente') AS en_attente,
  COUNT(DISTINCT d.id) FILTER (WHERE d.statut = 'transmis') AS transmis,
  MIN(l.date) FILTER (WHERE d.statut = 'nouveau') AS plus_ancien_nouveau
FROM dons d
JOIN lots l ON l.id = d.lot_id
JOIN missions m ON m.id = l.mission_id
JOIN clients cl ON cl.id = m.client_id
WHERE ${scopeClause(p)}
  AND d.statut IN ('nouveau','en_attente','transmis')
GROUP BY cl.id, cl.nom, cl.jours_transmission, cl.heure_transmission, cl.delai_avant_transmission_automatique
ORDER BY nouveau DESC, en_attente DESC, asso;`;
}

// ---------------------------------------------------------------
// statuts — question 359 : nombre de dons par jour et par statut.
// ---------------------------------------------------------------
function buildStatutsQuery(p) {
  return `SELECT l.date AS jour, d.statut, COUNT(DISTINCT d.id) AS nb
FROM dons d
JOIN lots l ON l.id = d.lot_id
JOIN missions m ON m.id = l.mission_id
WHERE ${scopeClause(p)}
  AND d.statut IN ('nouveau','en_attente','transmis','incomplet','annule')
  ${statutDonClause(p)}
GROUP BY 1, 2
ORDER BY 1, 2;`;
}

// ---------------------------------------------------------------
// types — question 356 : dons valides par mission, rue / site privé.
// ---------------------------------------------------------------
function buildTypesQuery(p) {
  return `SELECT cl.nom AS asso, m.code_mission, m.id AS mission_id,
  COUNT(DISTINCT d.id) AS total,
  COUNT(DISTINCT d.id) FILTER (WHERE d.type_de_don = 'rue') AS rue,
  COUNT(DISTINCT d.id) FILTER (WHERE d.type_de_don = 'site_prive') AS site_prive,
  COUNT(DISTINCT d.id) FILTER (WHERE d.type_de_don IS NULL OR d.type_de_don NOT IN ('rue','site_prive')) AS autre
FROM dons d
JOIN lots l ON l.id = d.lot_id
JOIN missions m ON m.id = l.mission_id
JOIN clients cl ON cl.id = m.client_id
WHERE ${scopeClause(p)}
  AND d.statut IN ('nouveau','en_attente','transmis')
GROUP BY cl.nom, m.code_mission, m.id
ORDER BY total DESC;`;
}

// ---------------------------------------------------------------
// dons — question 405 "Liste des dons". bloque / bloque_le : don bloqué
// (dons.bloque). p.bloque = '1' : uniquement les dons bloqués (filtre en
// base, pour ne pas dépendre de la limite LIST_LIMIT).
// ---------------------------------------------------------------
function buildDonsQuery(p) {
  const statuts = p.statut_don ? `('${p.statut_don}')` : "('nouveau','en_attente','transmis','incomplet','annule')";
  return `SELECT d.id AS don_id, d.created_at, l.date AS lot_date, m.code_mission, cl.nom AS asso,
  d.statut, d.rum, d.montant, d.type_de_don, d.bloque, d.bloque_le,
  CASE WHEN d.old_cae_id IS NULL THEN 'CozApp' ELSE 'BO' END AS source,
  INITCAP(LOWER(uip.prenom)) || ' ' || UPPER(uip.nom) AS recruteur,
  INITCAP(LOWER(don.prenom)) || ' ' || UPPER(don.nom) AS donateur,
  CASE WHEN don.date_de_naissance IS NOT NULL THEN DATE_PART('year', AGE(d.created_at, don.date_de_naissance)) END AS age,
  d.geolocalisation_ville,
  ib.code_banque
FROM dons d
JOIN lots l ON l.id = d.lot_id
JOIN missions m ON m.id = l.mission_id
JOIN clients cl ON cl.id = m.client_id
LEFT JOIN donateurs don ON don.id = d.donateur_id
LEFT JOIN utilisateur_informations_personnelles uip ON uip.utilisateur_id = l.utilisateur_id
LEFT JOIN LATERAL (${codeBanqueLateral('d')}) ib ON true
WHERE ${scopeClause(p)}
  AND d.statut IN ${statuts}
  ${p.bloque ? 'AND d.bloque IS TRUE' : ''}
ORDER BY d.created_at DESC
LIMIT ${LIST_LIMIT};`;
}

// ---------------------------------------------------------------
// bloques — onglet « Dons bloqués » (demande 16/12/2026) : un don bloqué
// (dons.bloque) par ligne, tous statuts (ou le statut choisi).
// Auteur et date du blocage : dernière ligne du journal `versions`
// (PaperTrail, item_type 'Don') qui passe `bloque` à vrai. whodunnit =
// id utilisateur (administrateur CozApp) ou 'job:<NomDuJob>' pour un
// blocage automatique. Constat 16/12/2026 : tous les dons bloqués ont
// leur ligne de journal.
// Raison du blocage :
//   - job ValideCreationDonJob : code banque du donateur dans
//     clients.codes_banque_bloques (vérifié sur les 11 cas du 16/12/2026) ;
//   - sinon, la première alerte qualité « bloquante » qui s'applique, dans
//     cet ordre : doublon iban, suspicion fraude, coordonnées du recruteur,
//     coordonnées d'un autre recruteur, montant élevé (mêmes conditions que
//     le CASE de donMotifCase, mais sans les alertes non bloquantes qui
//     pourraient les masquer). Recalculée aujourd'hui, pas figée au moment
//     du blocage ;
//   - sinon « Blocage manuel, sans alerte ».
// La colonne motif (alerte affichée dans Suivi qualité) est renvoyée aussi.
// ---------------------------------------------------------------
function buildBloquesQuery(p) {
  return `WITH dons_f AS (
    SELECT d.*, l.utilisateur_id AS lot_utilisateur_id, l.date AS lot_date,
      m.code_mission, m.client_id AS mission_client_id,
      m.responsable_equipe_id, m.responsable_mission_id
    FROM dons d
    JOIN lots l ON l.id = d.lot_id
    JOIN missions m ON m.id = l.mission_id
    WHERE ${scopeClause(p)}
      AND d.bloque IS TRUE
      ${statutDonClause(p)}
),
${qualiteCtes('dons_f')},
blocage AS (
    SELECT DISTINCT ON (v.item_id) v.item_id, v.whodunnit, v.created_at
    FROM versions v
    WHERE v.item_type = 'Don'
      AND v.item_id IN (SELECT id::text FROM dons_f)
      AND v.object_changes -> 'bloque' ->> 1 = 'true'
    ORDER BY v.item_id, v.created_at DESC
),
q AS (
    SELECT
      df.id AS don_id, df.created_at, df.lot_date, df.statut, df.montant, df.rum, df.type_de_don,
      df.bloque_le,
      cl.nom AS asso, df.code_mission,
      CASE WHEN df.old_cae_id IS NULL THEN 'CozApp' ELSE 'BO' END AS source,
      INITCAP(LOWER(don.prenom)) || ' ' || UPPER(don.nom) AS donateur,
      don.email, don.telephone_mobile,
      INITCAP(LOWER(u_p_actuel.prenom)) || ' ' || UPPER(u_p_actuel.nom) AS recruteur,
      INITCAP(LOWER(u_p_re.prenom)) || ' ' || UPPER(u_p_re.nom) AS re_nom,
      INITCAP(LOWER(u_p_rm.prenom)) || ' ' || UPPER(u_p_rm.nom) AS rm_nom,
      rc_tiers.nom_complet AS recruteur_coordonnees_utilisees,
      ibd.autres_titulaires AS autres_titulaires_iban,
      ${MOTIF} AS motif,
      CASE
        WHEN ibd.donateur_id IS NOT NULL THEN '👯 Doublon iban'
        WHEN LOWER(don.nom) = LOWER(u_p_actuel.nom) THEN '🚩 Suspicion fraude'
        WHEN (LOWER(don.email) = LOWER(u_c_actuel.email) OR NULLIF(don.telephone_mobile,'') = u_c_actuel.telephone OR NULLIF(don.telephone_fixe,'') = u_c_actuel.telephone)
             THEN '🆔 Coordonnées du recruteur'
        WHEN rc_tiers.utilisateur_id IS NOT NULL THEN '🆔 Coordonnées d''un autre recruteur'
        WHEN CAST(NULLIF(REGEXP_REPLACE(df.montant::text, '[^0-9.]', '', 'g'), '') AS NUMERIC) >= 100 THEN '⚠️ Montant élevé'
      END AS alerte_bloquante,
      ib.code_banque,
      (ib.code_banque IS NOT NULL AND ib.code_banque = ANY(cl.codes_banque_bloques)) AS code_banque_bloque,
      b.whodunnit AS bloque_par_id,
      CASE
        WHEN b.whodunnit IS NULL THEN NULL
        WHEN b.whodunnit LIKE 'job:%' THEN 'Automatique (' || substr(b.whodunnit, 5) || ')'
        ELSE COALESCE(INITCAP(LOWER(u_p_b.prenom)) || ' ' || UPPER(u_p_b.nom), u_b.email, b.whodunnit)
      END AS bloque_par,
      (b.whodunnit LIKE 'job:%') AS bloque_auto,
      COALESCE(b.created_at, df.bloque_le) AS bloque_a
    FROM dons_f df
    ${qualiteJoins()}
    JOIN clients cl ON cl.id = df.mission_client_id
    LEFT JOIN LATERAL (${codeBanqueLateral('df')}) ib ON true
    LEFT JOIN blocage b ON b.item_id = df.id::text
    LEFT JOIN utilisateurs u_b ON u_b.id::text = b.whodunnit
    LEFT JOIN utilisateur_informations_personnelles u_p_b ON u_p_b.utilisateur_id = u_b.id
    LEFT JOIN utilisateur_informations_personnelles u_p_re ON u_p_re.utilisateur_id = df.responsable_equipe_id
    LEFT JOIN utilisateur_informations_personnelles u_p_rm ON u_p_rm.utilisateur_id = df.responsable_mission_id
)
SELECT *,
  CASE
    WHEN bloque_par_id = 'job:ValideCreationDonJob' OR (bloque_auto AND code_banque_bloque) THEN '🏦 Code banque bloqué par l''association'
    ELSE COALESCE(alerte_bloquante, 'Blocage manuel, sans alerte')
  END AS raison
FROM (SELECT DISTINCT ON (don_id) * FROM q ORDER BY don_id) x
ORDER BY bloque_a DESC NULLS LAST
LIMIT ${LIST_LIMIT};`;
}

// ---------------------------------------------------------------
// Listes des filtres (associations, missions, RM, RE).
// ---------------------------------------------------------------
function buildFilterListsQuery() {
  return `SELECT 'client' AS kind, c.id::text AS id, c.nom AS label, NULL AS extra, NULL AS extra2,
  NULL AS date_debut, NULL AS date_fin, NULL AS rm_id, NULL AS re_id
FROM clients c
WHERE EXISTS (SELECT 1 FROM missions m WHERE m.client_id = c.id ${excludeClientsClause('m')})
UNION ALL
SELECT 'mission', m.id::text, m.code_mission, m.client_id::text, m.statut_mission,
  m.date_debut::date::text, m.date_fin::date::text, m.responsable_mission_id::text, m.responsable_equipe_id::text
FROM missions m
WHERE m.code_mission IS NOT NULL ${excludeClientsClause('m')}
UNION ALL
SELECT DISTINCT 'rm', u.utilisateur_id::text, INITCAP(LOWER(u.prenom)) || ' ' || UPPER(u.nom), NULL, NULL, NULL, NULL, NULL, NULL
FROM missions m JOIN utilisateur_informations_personnelles u ON u.utilisateur_id = m.responsable_mission_id
WHERE 1=1 ${excludeClientsClause('m')}
UNION ALL
SELECT DISTINCT 're', u.utilisateur_id::text, INITCAP(LOWER(u.prenom)) || ' ' || UPPER(u.nom), NULL, NULL, NULL, NULL, NULL, NULL
FROM missions m JOIN utilisateur_informations_personnelles u ON u.utilisateur_id = m.responsable_equipe_id
WHERE 1=1 ${excludeClientsClause('m')}
ORDER BY 1, 3;`;
}

// ---------------------------------------------------------------
// actifs — question 611 "Salariés actifs (hors FRGEN)" (demande 04/12/2026).
// Contrat signé (Oneflow) actif aujourd'hui ou débutant dans les 7 jours,
// statut FRGEN exclu, contrats rompus par un avenant de rupture signé et
// déjà en vigueur exclus. Même SQL que la question, sans la colonne id
// utilisateur (retirée de l'affichage et de l'export à la demande). Ne
// dépend d'aucun filtre de la page.
// ---------------------------------------------------------------
function buildActifsQuery() {
  return `SELECT uip.nom, uip.prenom, u.email, rh.matricule,
  string_agg(DISTINCT c.statut, ', ') AS statut,
  string_agg(DISTINCT c.nature_contrat, ', ') AS nature,
  min(c.date_debut) AS debut_contrat,
  max(c.date_fin) AS fin_contrat
FROM contrats c
JOIN utilisateurs u ON u.id = c.utilisateur_id
LEFT JOIN utilisateur_informations_personnelles uip ON uip.utilisateur_id = u.id
LEFT JOIN utilisateur_informations_rh rh ON rh.utilisateur_id = u.id
WHERE c.oneflow_status = 'signe'
  AND c.statut IS DISTINCT FROM 'FRGEN'
  AND c.date_debut <= current_date + 7
  AND (c.date_fin IS NULL OR c.date_fin >= current_date)
  AND NOT EXISTS (
    SELECT 1 FROM avenants a JOIN types_avenants ta ON ta.id = a.type_avenant_id
    WHERE a.contrat_id = c.id AND a.oneflow_status = 'signe' AND ta.rupture_contrat = true
      AND coalesce(a.date_debut, a.created_at::date) <= current_date)
GROUP BY uip.nom, uip.prenom, u.email, rh.matricule, u.id
ORDER BY uip.nom, uip.prenom;`;
}

function buildQualiteSectionQuery(section, p) {
  switch (section) {
    case 'kpis': return buildKpisQuery(p);
    case 'qualite': return buildQualiteQuery(p);
    case 'transmission': return buildTransmissionQuery(p);
    case 'statuts': return buildStatutsQuery(p);
    case 'types': return buildTypesQuery(p);
    case 'dons': return buildDonsQuery(p);
    case 'bloques': return buildBloquesQuery(p);
    case 'actifs': return buildActifsQuery();
    default: throw new Error('section inconnue');
  }
}

export { buildQualiteSectionQuery, buildFilterListsQuery, LIST_LIMIT };
