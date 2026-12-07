// Requêtes SQL pour le dashboard "Site privé" (/site-prive) : pilotage
// agrégé de TOUS les emplacements de type "prive" (grandes surfaces,
// magasins spécialisés, centres commerciaux, pharmacies...), par
// opposition aux emplacements "public" (rue, gare...) qui ne sont pas
// couverts par cette page. Filtres optionnels par mission, par
// client/association et par emplacement (site privé) précis — tous
// combinables, aucun n'est requis (vue globale par défaut).
//
// "Enseigne" n'existe pas comme colonne dédiée en base : elle est déduite
// du premier mot du nom de l'emplacement (ex. "CARREFOUR CITY" ->
// "CARREFOUR", "INTERMARCHÉ EXPRESS GARIBALDI" -> "INTERMARCHÉ"). C'est une
// heuristique simple, pas toujours exacte (ex. enseignes en deux mots,
// noms de centres commerciaux génériques) mais qui reflète correctement la
// grande majorité des cas observés en base.
import { excludeClientsClause } from './excluded-clients.js';

const STATUTS_VALIDES = "('nouveau','en_attente','transmis')";

// Ce dashboard ne doit porter que sur des missions de format "site privé"
// (3 variantes historiques en base pour la même réalité, cf. sql-client.js)
// ou "hybride" (mission street ET site privé) — jamais du pur street, même
// si un de ses lots pointe accidentellement vers un emplacement de type
// "prive" (demande explicite, 9/2026). Restriction appliquée à TOUTES les
// requêtes de ce fichier via filtersClause, pas seulement quand l'utilisateur
// choisit explicitement le filtre "Format" ci-dessous.
const FORMAT_SITE_PRIVE_VALUES = ['site_prive', 'sites_privees', 'sitesprives'];
const FORMAT_HYBRIDE_VALUES = ['hybride'];
const ALLOWED_MISSION_FORMATS = [...FORMAT_SITE_PRIVE_VALUES, ...FORMAT_HYBRIDE_VALUES];
function formatValuesFor(format) {
  if (format === 'site_prive') return FORMAT_SITE_PRIVE_VALUES;
  if (format === 'hybride') return FORMAT_HYBRIDE_VALUES;
  return ALLOWED_MISSION_FORMATS;
}
function sqlList(values) {
  return values.map((v) => `'${v}'`).join(',');
}

// Département déduit des 2 premiers chiffres du code postal (3 premiers
// pour les DOM 97x/98x) — approximation standard, suffisante pour un filtre
// de pilotage. Ne distingue pas 2A/2B (Corse) : les deux restent sous "20".
function departementSqlExpr(col) {
  return `(case when left(${col},2) in ('97','98') then left(${col},3) else left(${col},2) end)`;
}

function filtersClause(p) {
  const clauses = [
    // emplacements privés + lots sans emplacement (14/10/2026 : pour que les totaux d'une mission collent à /mission)
    p.avec_public_hybride
      ? `(e.type_emplacement = 'prive' or l.emplacement_id is null or (e.type_emplacement = 'public' and m.format = 'hybride'))`
      : `(e.type_emplacement = 'prive' or l.emplacement_id is null)`,
    `m.format in (${sqlList(formatValuesFor(p.format))})`,
  ];
  if (p.id_mission) clauses.push(`m.id = '${p.id_mission}'`);
  if (p.id_client) clauses.push(`m.client_id = '${p.id_client}'`);
  if (p.id_emplacement) clauses.push(`e.id = '${p.id_emplacement}'`);
  if (p.ville) clauses.push(`e.ville = '${p.ville}'`);
  if (p.departement) clauses.push(`${departementSqlExpr('e.code_postal')} = '${p.departement}'`);
  if (p.date_from) clauses.push(`l.date >= '${p.date_from}'`);
  if (p.date_to) clauses.push(`l.date <= '${p.date_to}'`);
  if (p.exclure_futur) clauses.push(`l.date <= CURRENT_DATE`);
  return clauses.join(' AND ');
}

// CTE de base partagée par toutes les requêtes agrégées ci-dessous : les
// lots (+ dons valides associés) sur des emplacements privés, filtrés par
// mission/client/emplacement/période si demandé, hors clients exclus.
function baseCte(p) {
  return `with lots_f as (
  select l.id, l.mission_id, l.emplacement_id, l.date, (coalesce(l.heures_remuneration_completes, true) or l.date < CURRENT_DATE) as complet,
    case when (coalesce(l.heures_remuneration_completes, true) or l.date < CURRENT_DATE) then case when l.presence_recruteur is distinct from false then l.nombre_horaires_rue else 0 end else 0 end as nombre_horaires_rue,
    case when (coalesce(l.heures_remuneration_completes, true) or l.date < CURRENT_DATE) then case when l.presence_recruteur is distinct from false then coalesce(l.nombre_horaires_remuneration,0) else 0 end else 0 end as nombre_horaires_remuneration,
    l.utilisateur_id, m.responsable_equipe_id,
    e.categorie, e.nom as emplacement_nom, e.type_emplacement
  from lots l
  left join emplacements e on e.id = l.emplacement_id
  join missions m on m.id = l.mission_id
  where ${filtersClause(p)}
    ${excludeClientsClause('m')}
),
dons_f as (
  select d.id, d.montant, d.lot_id, l.complet
  from dons d
  join lots_f l on l.id = d.lot_id
  where d.statut in ${STATUTS_VALIDES}
)`;
}

// Mission entière (tous emplacements, privés ou non, avec ou sans emplacement) pour les missions
// présentes dans le périmètre filtré (lots_f) : mêmes lots que /mission (période Du/Au et règle des
// heures non complétées appliquées, pas de filtre emplacement / ville / département).
function wholeMissionCtes(p) {
  const dateClauses = [];
  if (p.date_from) dateClauses.push(`l.date >= '${p.date_from}'`);
  if (p.date_to) dateClauses.push(`l.date <= '${p.date_to}'`);
  const dateSql = dateClauses.length ? ' and ' + dateClauses.join(' and ') : '';
  return `scope_missions as (select distinct mission_id from lots_f),
lots_m as (
  select l.id, l.mission_id, l.emplacement_id, (coalesce(l.heures_remuneration_completes, true) or l.date < CURRENT_DATE) as complet,
    case when (coalesce(l.heures_remuneration_completes, true) or l.date < CURRENT_DATE) then case when l.presence_recruteur is distinct from false then l.nombre_horaires_rue else 0 end else 0 end as nombre_horaires_rue
  from lots l
  join missions m on m.id = l.mission_id
  where l.mission_id in (select mission_id from scope_missions)${dateSql}
    ${excludeClientsClause('m')}
)`;
}

// Indicateurs globaux : nb d'emplacements et de missions couverts par le
// périmètre filtré, BS réel cumulé, taux réel global (pondéré, pas moyenne
// de taux), don moyen global.
function buildGlobalStatsQuery(p) {
  return `${baseCte(p)},
${wholeMissionCtes(p)},
heures as (
  select sum(nombre_horaires_rue) as heures_rue
  from lots_f
),
dons_agg as (
  select count(distinct id) as bs_reel, count(distinct id) filter (where complet) as bs_reel_complet, avg(montant) as don_moyen from dons_f
),
heures_m as (
  select sum(nombre_horaires_rue) as heures_rue_mission from lots_m
),
dons_m as (
  select count(distinct d.id) as bs_reel_mission, count(distinct d.id) filter (where l.complet) as bs_reel_mission_complet
  from dons d
  join lots_m l on l.id = d.lot_id
  where d.statut in ${STATUTS_VALIDES}
)
select
  (select count(distinct emplacement_id) from lots_f) as nb_emplacements,
  (select count(distinct mission_id) from lots_f) as nb_missions,
  h.heures_rue,
  coalesce(da.bs_reel, 0) as bs_reel,
  case when coalesce(h.heures_rue,0) > 0 then coalesce(da.bs_reel_complet,0)::float / h.heures_rue else null end as taux_reel,
  da.don_moyen,
  hm.heures_rue_mission,
  coalesce(dm.bs_reel_mission, 0) as bs_reel_mission,
  case when coalesce(hm.heures_rue_mission,0) > 0 then coalesce(dm.bs_reel_mission_complet,0)::float / hm.heures_rue_mission else null end as taux_reel_mission
from heures h, dons_agg da, heures_m hm, dons_m dm;`;
}

// Taux réel + don moyen par typologie d'emplacement (categorie : sup, hyp,
// cco, prox, spec, bio, phar, aut...). Les emplacements sans categorie
// renseignée (19 sur 5004, cf. exploration du schéma) sont exclus : ce
// n'est pas une vraie typologie, l'afficher n'apporterait rien de
// pilotable.
function buildParTypologieQuery(p) {
  return `${baseCte(p)},
par_cat as (
  select categorie,
    count(distinct emplacement_id) as nb_emplacements,
    sum(nombre_horaires_rue) as heures_rue
  from lots_f
  where categorie is not null
  group by 1
),
dons_cat as (
  select l.categorie,
    count(distinct d.id) as bs_reel, count(distinct d.id) filter (where l.complet) as bs_reel_complet, avg(d.montant) as don_moyen
  from dons_f d
  join lots_f l on l.id = d.lot_id
  where l.categorie is not null
  group by 1
)
select pc.categorie, pc.nb_emplacements, pc.heures_rue,
  coalesce(dc.bs_reel, 0) as bs_reel, dc.don_moyen,
  case when coalesce(pc.heures_rue,0) > 0 then coalesce(dc.bs_reel_complet,0)::float / pc.heures_rue else null end as taux_reel
from par_cat pc
left join dons_cat dc on dc.categorie = pc.categorie
order by bs_reel desc nulls last;`;
}

// Liste d'activité : un jour de présence donné, sur un emplacement donné,
// pour une mission donnée (regroupement lots -> jour/emplacement/mission,
// plusieurs lots pouvant exister le même jour pour plusieurs recruteurs).
// Remplace l'ancienne table "par typologie" par une vue plus opérationnelle
// (quoi s'est passé, où, quand, pour quelle mission), triée par date
// décroissante et plafonnée à 300 lignes — combinée aux filtres de la page
// (mission/asso/site/période), largement suffisant pour naviguer l'activité
// récente sans surcharger la page.
// nb_rd / nb_re : recruteurs distincts ayant travaillé ce jour/emplacement/
// mission, différenciés selon qu'ils sont (ou non) le responsable d'équipe
// (RE) désigné sur la mission (missions.responsable_equipe_id) — même
// logique que roleLabel() sur /salarie. Utilisé par /assistant-site-prive
// pour afficher l'effectif "3+1" (3 RD + 1 RE) sans avoir à ouvrir les
// diagrammes de performance de la mission (demande explicite, 9/2026).
// Seule requête qui sort du périmètre "emplacements privés" : elle remonte aussi les jours
// travaillés SANS emplacement associé (toutes missions) et, pour les missions hybrides, ceux sur
// un emplacement PUBLIC (avec_public_hybride) — colonne `kind` = prive | public | sans.
function buildEmplacementsActiviteQuery(p) {
  return `${baseCte({ ...p, avec_public_hybride: true, exclure_futur: true })},
jours_ei as (
  select l.date, l.emplacement_id, l.mission_id, l.emplacement_nom, l.categorie, l.type_emplacement,
    sum(l.nombre_horaires_rue) as heures_rue,
    count(distinct l.utilisateur_id) filter (where l.responsable_equipe_id is null or l.utilisateur_id <> l.responsable_equipe_id) as nb_rd,
    count(distinct l.utilisateur_id) filter (where l.responsable_equipe_id is not null and l.utilisateur_id = l.responsable_equipe_id) as nb_re
  from lots_f l
  group by 1,2,3,4,5,6
),
dons_ei as (
  select l.date, l.emplacement_id, l.mission_id, count(distinct d.id) as bs_reel, count(distinct d.id) filter (where l.complet) as bs_reel_complet
  from dons_f d
  join lots_f l on l.id = d.lot_id
  group by 1,2,3
)
select j.date, j.emplacement_nom, e.ville, j.categorie, m.code_mission, cl.nom as client_nom,
  case when j.emplacement_id is null then 'sans' when j.type_emplacement = 'public' then 'public' else 'prive' end as kind,
  j.heures_rue, coalesce(dj.bs_reel, 0) as bs_reel,
  case when coalesce(j.heures_rue,0) > 0 then coalesce(dj.bs_reel_complet,0)::float / j.heures_rue else null end as taux_reel,
  j.nb_rd, j.nb_re
from jours_ei j
left join emplacements e on e.id = j.emplacement_id
join missions m on m.id = j.mission_id
left join clients cl on cl.id = m.client_id
left join dons_ei dj on dj.date = j.date and dj.emplacement_id is not distinct from j.emplacement_id and dj.mission_id = j.mission_id
order by j.date desc
limit 300;`;
}

// Évolution du taux réel dans le temps (jour / semaine / mois calendaires
// réels, pas jour-de-semaine ni mois-de-l'année comme sur /emplacement) —
// périmètre déjà limité aux emplacements privés par baseCte, donc "filtré
// uniquement sur les sites privés" par construction. Même moyenne pondérée
// (somme BS réel / somme heures rue par période) que partout ailleurs dans
// ce projet.
function bucketSql(granularity, colRef) {
  if (granularity === 'semaine') return `date_trunc('week', ${colRef})::date`;
  if (granularity === 'mois') return `date_trunc('month', ${colRef})::date`;
  return colRef; // 'jour'
}
function buildTauxEvolutionQuery(p, granularity) {
  return `${baseCte(p)},
jours as (
  select ${bucketSql(granularity, 'date')} as periode,
    sum(nombre_horaires_rue) as heures_rue
  from lots_f
  group by 1
),
dons_jours as (
  select ${bucketSql(granularity, 'l.date')} as periode, count(distinct d.id) as bs_reel, count(distinct d.id) filter (where l.complet) as bs_reel_complet
  from dons_f d
  join lots_f l on l.id = d.lot_id
  group by 1
)
select j.periode, j.heures_rue, coalesce(dj.bs_reel, 0) as bs_reel,
  case when coalesce(j.heures_rue,0) > 0 then coalesce(dj.bs_reel_complet,0)::float / j.heures_rue else null end as taux_reel
from jours j
left join dons_jours dj on dj.periode = j.periode
order by j.periode;`;
}

// Taux réel + don moyen par enseigne (déduite du nom, cf. commentaire en
// tête de fichier). Limité aux 40 enseignes avec le plus de BS réel, pour
// rester lisible (il peut y avoir plusieurs centaines d'enseignes
// distinctes déduites sur l'ensemble des emplacements privés).
// Liste fermée d'enseignes (demande explicite, 9/2026) : remplace l'ancienne
// heuristique "premier mot du nom" par une correspondance sur cette liste
// fixe. Les variantes les plus spécifiques d'une même enseigne (ex.
// "Carrefour City") DOIVENT être testées avant leur forme générique (ex.
// "Carrefour"), sinon toute City/Market/Hyper tomberait dans le seau
// générique — d'où l'ordre précis ci-dessous, group par group. Tout
// emplacement dont le nom ne correspond à aucune entrée tombe dans
// "Autres". "Brico Dépôt" (orthographe correcte de l'enseigne) plutôt que
// "Bricot Dépôt" tel que transmis initialement.
const ENSEIGNES = [
  ['Carrefour City', 'CARREFOUR CITY'],
  ['Carrefour Market', 'CARREFOUR MARKET'],
  ['Carrefour Hyper', 'CARREFOUR HYPER'],
  ['Carrefour', 'CARREFOUR'],
  ['Intermarché Express', 'INTERMARCHE EXPRESS'],
  ['Intermarché Contact', 'INTERMARCHE CONTACT'],
  ['Intermarché Hyper', 'INTERMARCHE HYPER'],
  ['Intermarché', 'INTERMARCHE'],
  ['Auchan Hyper', 'AUCHAN HYPER'],
  ['Auchan', 'AUCHAN'],
  ['U Express', 'U EXPRESS'],
  ['Super U', 'SUPER U'],
  ['Hyper U', 'HYPER U'],
  ['Monoprix', 'MONOPRIX'],
  ['Leclerc Express', 'LECLERC EXPRESS'],
  ['Leclerc', 'LECLERC'],
  ['Biocoop', 'BIOCOOP'],
  ['La Vie Claire', 'LA VIE CLAIRE'],
  ['Otera', 'OTERA'],
  ['CCO', 'CCO'],
  ['Pharmacie', 'PHARMACIE'],
  ['Castorama', 'CASTORAMA'],
  ['Leroy Merlin', 'LEROY MERLIN'],
  ['Mr Bricolage', 'MR BRICOLAGE'],
  ['Brico Dépôt', 'BRICO DEPOT'],
  ['Decathlon', 'DECATHLON'],
  ['Intersport', 'INTERSPORT'],
  ['Botanic', 'BOTANIC'],
  ['Animalis', 'ANIMALIS'],
  ['B&M', 'B&M'],
  ['Cultura', 'CULTURA'],
];

// translate() replie les accents les plus courants avant comparaison, pour
// que les variantes accentuées/non accentuées d'un même nom matchent le
// même motif (ex. "INTERMARCHÉ" et "INTERMARCHE").
function enseigneCaseSql(nomExpr) {
  const norm = `upper(translate(${nomExpr}, 'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇàâäéèêëîïôöùûüç', 'AAAEEEEIIOOUUUCaaaeeeeiioouuuc'))`;
  const whens = ENSEIGNES.map(([label, pattern]) => `when position('${pattern}' in ${norm}) > 0 then '${label}'`).join('\n    ');
  return `case
    ${whens}
    else 'Autres'
  end`;
}

function buildParEnseigneQuery(p) {
  return `${baseCte(p)},
lots_ens as (
  select id, emplacement_id, nombre_horaires_rue, nombre_horaires_remuneration,
    ${enseigneCaseSql('emplacement_nom')} as enseigne
  from lots_f
),
par_ens as (
  select enseigne,
    count(distinct emplacement_id) as nb_emplacements,
    sum(nombre_horaires_rue) as heures_rue
  from lots_ens
  group by 1
),
dons_ens as (
  select le.enseigne,
    count(distinct d.id) as bs_reel, count(distinct d.id) filter (where d.complet) as bs_reel_complet, avg(d.montant) as don_moyen
  from dons_f d
  join lots_ens le on le.id = d.lot_id
  group by 1
)
select pe.enseigne, pe.nb_emplacements, pe.heures_rue,
  coalesce(de.bs_reel, 0) as bs_reel, de.don_moyen,
  case when coalesce(pe.heures_rue,0) > 0 then coalesce(de.bs_reel_complet,0)::float / pe.heures_rue else null end as taux_reel
from par_ens pe
left join dons_ens de on de.enseigne = pe.enseigne
order by bs_reel desc nulls last;`;
}

// Récap global par mission (demande explicite, 9/2026) : une ligne par
// mission du périmètre filtré, avec les mêmes indicateurs que les KPIs
// globaux (nb emplacements couverts, heures rue, BS réel, taux réel, don
// moyen) — comparable dans l'esprit à "Suivi des missions" sur /client,
// mais restreint aux emplacements privés (périmètre de cette page).
function buildParMissionQuery(p) {
  // Taux réel / heures / BS de chaque mission = ENSEMBLE de la mission (tous emplacements, même
  // taux que /mission), quel que soit le filtre emplacement / ville / département ; seules les
  // missions ayant au moins un lot dans le périmètre filtré sont listées. La période Du/Au reste
  // appliquée.
  return `${baseCte(p)},
${wholeMissionCtes(p)},
par_mission as (
  select l.mission_id,
    count(distinct l.emplacement_id) as nb_emplacements,
    sum(l.nombre_horaires_rue) as heures_rue
  from lots_m l
  group by 1
),
dons_mission as (
  select l.mission_id,
    count(distinct d.id) as bs_reel, count(distinct d.id) filter (where l.complet) as bs_reel_complet, avg(d.montant) as don_moyen
  from dons d
  join lots_m l on l.id = d.lot_id
  where d.statut in ${STATUTS_VALIDES}
  group by 1
)
select pm.mission_id, m.code_mission, m.code_mission_client, cl.nom as client_nom,
  pm.nb_emplacements, pm.heures_rue,
  coalesce(dm.bs_reel, 0) as bs_reel, dm.don_moyen,
  case when coalesce(pm.heures_rue,0) > 0 then coalesce(dm.bs_reel_complet,0)::float / pm.heures_rue else null end as taux_reel
from par_mission pm
join missions m on m.id = pm.mission_id
left join clients cl on cl.id = m.client_id
left join dons_mission dm on dm.mission_id = pm.mission_id
order by bs_reel desc nulls last;`;
}

// Classement des sites privés par taux réel moyen sur la période filtrée
// (demande explicite, 9/2026 — "identifier le meilleur SP du mois" en
// combinant ce classement avec le filtre de période Du/Au existant). Moyenne
// pondérée (somme BS réel / somme heures rue par site), pas une moyenne de
// taux journaliers — cohérent avec le calcul du taux réel partout ailleurs.
// Limité aux sites ayant au moins une heure de rue sur la période, sinon un
// site avec 0h remonterait avec un taux nul/non significatif.
function buildClassementSpQuery(p) {
  return `${baseCte(p)},
par_site as (
  select l.emplacement_id, l.emplacement_nom,
    count(distinct l.date) as nb_jours,
    sum(l.nombre_horaires_rue) as heures_rue
  from lots_f l
  group by 1,2
),
dons_site as (
  select l.emplacement_id,
    count(distinct d.id) as bs_reel, count(distinct d.id) filter (where l.complet) as bs_reel_complet, avg(d.montant) as don_moyen
  from dons_f d
  join lots_f l on l.id = d.lot_id
  group by 1
)
select ps.emplacement_id, ps.emplacement_nom, e.ville, ps.nb_jours, ps.heures_rue,
  coalesce(ds.bs_reel, 0) as bs_reel, ds.don_moyen,
  coalesce(ds.bs_reel_complet,0)::float / ps.heures_rue as taux_reel
from par_site ps
join emplacements e on e.id = ps.emplacement_id
left join dons_site ds on ds.emplacement_id = ps.emplacement_id
where coalesce(ps.heures_rue,0) > 0
order by taux_reel desc
limit 100;`;
}

// Listes de référence pour les filtres (missions / associations / sites
// privés ayant une activité enregistrée) — construites une seule fois côté
// front (comme rmList/clientList sur /rm-collecte), indépendamment des
// filtres actuellement sélectionnés.
// Restriction de format (site privé / hybride, cf. formatValuesFor ci-dessus)
// appliquée ici aussi : ces listes alimentent les dropdowns de filtres, elles
// ne doivent pas proposer une mission/ville/site qui n'appartient qu'à des
// missions purement street.
const ALLOWED_FORMATS_SQL = sqlList(ALLOWED_MISSION_FORMATS);

function buildMissionListQuery() {
  return `select distinct m.id, m.code_mission, c.nom as client_nom
from lots l
join emplacements e on e.id = l.emplacement_id and e.type_emplacement = 'prive'
join missions m on m.id = l.mission_id and m.format in (${ALLOWED_FORMATS_SQL})
left join clients c on c.id = m.client_id
where 1=1 ${excludeClientsClause('m')}
order by m.code_mission;`;
}

function buildClientListQuery() {
  return `select distinct c.id, c.nom
from lots l
join emplacements e on e.id = l.emplacement_id and e.type_emplacement = 'prive'
join missions m on m.id = l.mission_id and m.format in (${ALLOWED_FORMATS_SQL})
join clients c on c.id = m.client_id
where c.nom is not null
  ${excludeClientsClause('m')}
order by c.nom;`;
}

function buildEmplacementListQuery() {
  return `select distinct e.id, e.nom, e.ville, e.categorie
from lots l
join emplacements e on e.id = l.emplacement_id and e.type_emplacement = 'prive'
join missions m on m.id = l.mission_id and m.format in (${ALLOWED_FORMATS_SQL})
where 1=1 ${excludeClientsClause('m')}
order by e.nom;`;
}

function buildVilleListQuery() {
  return `select distinct e.ville
from lots l
join emplacements e on e.id = l.emplacement_id and e.type_emplacement = 'prive'
join missions m on m.id = l.mission_id and m.format in (${ALLOWED_FORMATS_SQL})
where e.ville is not null and e.ville <> '' ${excludeClientsClause('m')}
order by e.ville;`;
}

function buildDepartementListQuery() {
  return `select distinct ${departementSqlExpr('e.code_postal')} as departement
from lots l
join emplacements e on e.id = l.emplacement_id and e.type_emplacement = 'prive'
join missions m on m.id = l.mission_id and m.format in (${ALLOWED_FORMATS_SQL})
where e.code_postal is not null and e.code_postal <> '' ${excludeClientsClause('m')}
order by 1;`;
}

// Roadbook d'une mission (onglet "Roadbook", ex-Calendrier) : un emplacement est
// affiché sur chaque jour listé dans emplacements_missions.jours_disponibles
// (tableau de textes au format JJ/MM/AAAA, saisis à la main côté back-office).
// Indépendant des lots : ce sont les jours où l'emplacement est DISPONIBLE
// pour la mission, pas les jours effectivement travaillés. Mission
// obligatoire ; ville / département / site privé optionnels (mêmes filtres
// que le reste de la page). Les valeurs mal formées sont ignorées.
// Roadbook d'UNE mission. Trois types de lignes (colonne "kind") :
// - prive  : jours disponibles (jours_disponibles) des emplacements privés
// - public : jours réellement travaillés (lots) sur un emplacement public,
//            missions hybrides uniquement
// - sans   : jours réellement travaillés (lots) sans emplacement associé
//            (une ligne par jour) — masqués dès qu'un filtre porte sur un
//            emplacement / une ville / un département
function buildCalendrierQuery(p) {
  const formats = sqlList(formatValuesFor(p.format));
  const mClauses = [`m.id = '${p.id_mission}'`, `m.format in (${formats})`];
  if (p.id_client) mClauses.push(`m.client_id = '${p.id_client}'`);
  const eClauses = [];
  if (p.id_emplacement) eClauses.push(`e.id = '${p.id_emplacement}'`);
  if (p.ville) eClauses.push(`e.ville = '${p.ville}'`);
  if (p.departement) eClauses.push(`${departementSqlExpr('e.code_postal')} = '${p.departement}'`);
  const eWhere = eClauses.length ? ' and ' + eClauses.join(' and ') : '';
  const sansBlock = eClauses.length
    ? ''
    : `
union all
select l.date as jour, null::uuid as emplacement_id, 'Sans emplacement' as emplacement_nom, null as ville, null as categorie, 'sans' as kind
from lots l
join missions m on m.id = l.mission_id
where ${mClauses.join(' and ')} and l.emplacement_id is null and l.date is not null
  ${excludeClientsClause('m')}
group by l.date`;
  return `select jour, emplacement_id, emplacement_nom, ville, categorie, kind from (
select to_date(j.txt, 'DD/MM/YYYY') as jour,
  e.id as emplacement_id, e.nom as emplacement_nom, e.ville, e.categorie, 'prive' as kind
from emplacements_missions em
join missions m on m.id = em.mission_id
join emplacements e on e.id = em.emplacement_id
cross join lateral unnest(em.jours_disponibles) as j(txt)
where ${mClauses.join(' and ')} and em.mission_id = '${p.id_mission}'
  and e.type_emplacement = 'prive' and j.txt ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$'${eWhere}
  ${excludeClientsClause('m')}
union all
select l.date as jour, e.id, e.nom, e.ville, e.categorie, 'public' as kind
from lots l
join missions m on m.id = l.mission_id
join emplacements e on e.id = l.emplacement_id
where ${mClauses.join(' and ')} and m.format = 'hybride'
  and e.type_emplacement = 'public' and l.date is not null${eWhere}
  ${excludeClientsClause('m')}
group by l.date, e.id, e.nom, e.ville, e.categorie${sansBlock}
) c
order by jour, kind, emplacement_nom;`;
}

function buildSitePriveQueries(p) {
  return {
    globalStats: buildGlobalStatsQuery(p),
    parTypologie: buildParTypologieQuery(p),
    parEnseigne: buildParEnseigneQuery(p),
    parMission: buildParMissionQuery(p),
    classementSp: buildClassementSpQuery(p),
    emplacementsActivite: buildEmplacementsActiviteQuery(p),
    tauxParJour: buildTauxEvolutionQuery(p, 'jour'),
    tauxParSemaine: buildTauxEvolutionQuery(p, 'semaine'),
    tauxParMois: buildTauxEvolutionQuery(p, 'mois'),
  };
}

export {
  buildSitePriveQueries,
  buildMissionListQuery,
  buildClientListQuery,
  buildEmplacementListQuery,
  buildVilleListQuery,
  buildDepartementListQuery,
  buildCalendrierQuery,
};
