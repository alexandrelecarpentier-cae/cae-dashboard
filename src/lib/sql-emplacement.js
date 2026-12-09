// Requêtes SQL pour la fiche "emplacement" (/emplacement?id_emplacement=...).
// Vue centrée sur UN lieu de rue : quelles missions y sont passées, avec
// quels indicateurs (BS réel, taux réel, don moyen, jours de présence) par
// mission, plus des indicateurs et graphes globaux (taux réel par jour de
// semaine / par mois de l'année) tous jours confondus à cet emplacement.
// id_emplacement est un UUID déjà validé par metabase.js (RE_UUID) avant
// d'arriver ici.
import { excludeClientsClause } from './excluded-clients.js';

const STATUTS_VALIDES = "('nouveau','en_attente','transmis')";

// Filtre de période optionnel (AAAA-MM-JJ, déjà validé par l'appelant) sur la
// date des lots — appliqué à toutes les requêtes sauf la fiche d'identité.
function dateClause(dateRange) {
  return dateRange ? `and l.date between '${dateRange.from}' and '${dateRange.to}'` : '';
}

function buildInfoQuery(id_emplacement) {
  return `select id, nom, type_emplacement, categorie, adresse, code_postal, ville, pays
from emplacements
where id = '${id_emplacement}';`;
}

// Liste des missions passées ici, avec pour chacune : ses indicateurs
// habituels (BS réel, taux réel), son don moyen, la liste des dates de
// lots (jours de présence réelle des recruteurs, pour affichage direct
// côté front) et le nombre moyen de recruteurs par jour. Le taux réel de
// la mission se compare au taux réel global du site (calculé séparément
// par buildGlobalStatsQuery) plutôt qu'à une dispersion jour par jour.
function buildMissionsQuery(id_emplacement, dateRange) {
  return `with e as (select '${id_emplacement}'::uuid as id),
lots_e as (
  select l.id, l.mission_id, l.date, l.utilisateur_id, (l.presence_recruteur is distinct from false) as present, (coalesce(l.heures_remuneration_completes, true) or l.date < CURRENT_DATE) as complet, case when l.presence_recruteur is distinct from false then l.nombre_horaires_rue else 0 end as nombre_horaires_rue, case when l.presence_recruteur is distinct from false then coalesce(l.nombre_horaires_remuneration,0) else 0 end as nombre_horaires_remuneration
  from lots l join e on l.emplacement_id = e.id
  where true ${dateClause(dateRange)}
),
jours_mission as (
  select mission_id, date,
    sum(nombre_horaires_rue) filter (where complet) as heures_rue_jour,
    count(distinct utilisateur_id) as nb_recruteurs_jour,
    -- Détail par jour pour l'affichage des dates (demande 12/2026) :
    -- nb de lots distincts ce jour, à cet emplacement, pour cette mission,
    -- en ne comptant que les lots dont presence_recruteur n'est pas false
    -- (règle validée par Alex) ; « vraie présence » = au moins un tel lot.
    count(distinct id) filter (where present) as nb_lots_jour,
    bool_or(present) as presence_jour
  from lots_e
  group by 1,2
),
par_mission as (
  select mission_id,
    count(*) as nb_jours,
    sum(heures_rue_jour) as heures_rue,
    avg(nb_recruteurs_jour) as recruteurs_moyen_jour,
    min(date) as premiere_date, max(date) as derniere_date,
    string_agg(date::text, ',' order by date) as dates_lots
  from jours_mission
  group by 1
),
-- Jours autorisés (emplacements_missions.jours_disponibles, texte JJ/MM/AAAA)
-- de chaque mission à cet emplacement, jusqu'à aujourd'hui inclus.
jours_autorises as (
  select distinct em.mission_id, to_date(j, 'DD/MM/YYYY') as date
  from emplacements_missions em join e on em.emplacement_id = e.id
  cross join lateral unnest(em.jours_disponibles) as j
  where em.mission_id in (select mission_id from jours_mission)
),
-- Liste des dates affichées sur chaque carte = jours avec lots ∪ jours
-- autorisés passés : "AAAA-MM-JJ|nb_lots présents|statut", statut 1 =
-- vraie présence, 0 = lots tous notés absents, A = autorisé sans lot.
dates_mission as (
  select coalesce(jm.mission_id, ja.mission_id) as mission_id,
    string_agg(coalesce(jm.date, ja.date)::text || '|' || coalesce(jm.nb_lots_jour, 0) || '|' ||
      case when jm.presence_jour then '1' when jm.date is not null then '0' else 'A' end,
      ',' order by coalesce(jm.date, ja.date)) as dates_detail
  from jours_mission jm
  full join (select * from jours_autorises where date <= CURRENT_DATE ${dateRange ? `and date between '${dateRange.from}' and '${dateRange.to}'` : ''}) ja
    on ja.mission_id = jm.mission_id and ja.date = jm.date
  group by 1
),
dons_mission as (
  select l.mission_id, count(distinct d.id) as bs_reel, count(distinct d.id) filter (where l.complet) as bs_reel_complet, avg(d.montant) as don_moyen
  from lots_e l join dons d on d.lot_id = l.id and d.statut in ${STATUTS_VALIDES}
  group by 1
),
-- Mission entière (tous lots, tous emplacements) : même calcul que /mission.
lots_m as (
  select l.id, l.mission_id, (coalesce(l.heures_remuneration_completes, true) or l.date < CURRENT_DATE) as complet,
    case when l.presence_recruteur is distinct from false then l.nombre_horaires_rue else 0 end as nombre_horaires_rue
  from lots l
  where l.mission_id in (select mission_id from par_mission)
    ${dateClause(dateRange)}
),
heures_m as (select mission_id, sum(nombre_horaires_rue) filter (where complet) as heures_rue_mission from lots_m group by 1),
dons_m as (
  select l.mission_id, count(distinct d.id) as bs_reel_mission, count(distinct d.id) filter (where l.complet) as bs_reel_mission_complet
  from lots_m l join dons d on d.lot_id = l.id and d.statut in ${STATUTS_VALIDES}
  group by 1
)
select m.id as mission_id, m.code_mission, m.code_mission_client, m.statut_mission, cl.nom as client_nom,
  pm.nb_jours, pm.heures_rue, pm.premiere_date, pm.derniere_date, pm.dates_lots, dmi.dates_detail,
  pm.recruteurs_moyen_jour,
  coalesce(dm.bs_reel,0) as bs_reel,
  dm.don_moyen,
  case when coalesce(pm.heures_rue,0) > 0 then coalesce(dm.bs_reel_complet,0)::float / pm.heures_rue else null end as taux_reel,
  hm.heures_rue_mission, coalesce(dmm.bs_reel_mission,0) as bs_reel_mission,
  case when coalesce(hm.heures_rue_mission,0) > 0 then coalesce(dmm.bs_reel_mission_complet,0)::float / hm.heures_rue_mission else null end as taux_reel_mission
from par_mission pm
left join heures_m hm on hm.mission_id = pm.mission_id
left join dons_m dmm on dmm.mission_id = pm.mission_id
join missions m on m.id = pm.mission_id
left join clients cl on cl.id = m.client_id
left join dons_mission dm on dm.mission_id = pm.mission_id
left join dates_mission dmi on dmi.mission_id = pm.mission_id
where 1=1 ${excludeClientsClause('m')}
order by pm.derniere_date desc;`;
}

// CTE partagée par les 3 requêtes "globales" ci-dessous (stats, taux réel
// par jour de semaine, taux réel par mois) : un jour = une ligne, tous
// jours et toutes missions non exclues confondus à cet emplacement.
// Contrairement à buildMissionsQuery (qui filtre les clients exclus après
// coup, une fois les lignes regroupées par mission), ici le filtre doit
// s'appliquer AVANT le regroupement par date, sinon un jour où deux
// missions différentes seraient passées au même endroit mélangerait des
// heures d'un client exclu dans un total global.
function globalDaysCtePrefix(id_emplacement, dateRange) {
  return `with e as (select '${id_emplacement}'::uuid as id),
lots_e as (
  select l.id, l.mission_id, l.date, l.utilisateur_id, (coalesce(l.heures_remuneration_completes, true) or l.date < CURRENT_DATE) as complet, case when l.presence_recruteur is distinct from false then l.nombre_horaires_rue else 0 end as nombre_horaires_rue, case when l.presence_recruteur is distinct from false then coalesce(l.nombre_horaires_remuneration,0) else 0 end as nombre_horaires_remuneration
  from lots l
  join e on l.emplacement_id = e.id
  join missions m on m.id = l.mission_id
  where true ${excludeClientsClause('m')} ${dateClause(dateRange)}
),
dons_e as (
  select d.id, d.montant, l.date, l.complet
  from dons d
  join lots_e l on l.id = d.lot_id
  where d.statut in ${STATUTS_VALIDES}
),
jours as (
  select l.date,
    sum(l.nombre_horaires_rue) filter (where l.complet) as heures_rue_jour,
    count(distinct l.utilisateur_id) as nb_recruteurs_jour
  from lots_e l
  group by 1
),
dons_jour as (
  select date, count(distinct id) as bs_reel_jour, count(distinct id) filter (where complet) as bs_reel_jour_complet
  from dons_e
  group by 1
),
jours_full as (
  select j.date, j.heures_rue_jour, j.nb_recruteurs_jour,
    coalesce(dj.bs_reel_jour, 0) as bs_reel_jour,
    coalesce(dj.bs_reel_jour_complet, 0) as bs_reel_jour_complet,
    case when coalesce(j.heures_rue_jour,0) > 0 then coalesce(dj.bs_reel_jour_complet,0)::float / j.heures_rue_jour else null end as taux_reel_jour,
    extract(isodow from j.date)::int as jour_semaine,
    extract(month from j.date)::int as mois
  from jours j
  left join dons_jour dj on dj.date = j.date
)`;
}

// Indicateurs globaux de la fiche : nb de jours distincts (tous jours
// confondus), nombre moyen de recruteurs par jour (remplace l'ancien
// total de recruteurs distincts, moins parlant), taux réel global et don
// moyen global (tous dons valides confondus, pas la moyenne des dons
// moyens par mission).
function buildGlobalStatsQuery(id_emplacement, dateRange) {
  const cte = globalDaysCtePrefix(id_emplacement, dateRange);
  return `${cte}
select
  count(*) as nb_jours_total,
  avg(nb_recruteurs_jour) as recruteurs_moyen_jour,
  case when coalesce(sum(heures_rue_jour),0) > 0 then sum(bs_reel_jour_complet)::float / sum(heures_rue_jour) else null end as taux_reel_global,
  (select avg(montant) from dons_e) as don_moyen_global
from jours_full;`;
}

// Évolution du taux réel par jour de semaine (1=lundi..7=dimanche), tous
// jours et missions confondus à cet emplacement — moyenne pondérée
// (somme BS réel / somme heures rue par jour de semaine), pas une moyenne
// de taux journaliers, pour rester cohérent avec le calcul du taux réel
// utilisé partout ailleurs dans ce projet.
function buildTauxParJourSemaineQuery(id_emplacement, dateRange) {
  const cte = globalDaysCtePrefix(id_emplacement, dateRange);
  return `${cte}
select jour_semaine,
  sum(bs_reel_jour) as bs_reel, sum(heures_rue_jour) as heures_rue,
  case when coalesce(sum(heures_rue_jour),0) > 0 then sum(bs_reel_jour_complet)::float / sum(heures_rue_jour) else null end as taux_reel
from jours_full
group by 1
order by 1;`;
}

// Évolution du taux réel par mois de l'année (1=janvier..12=décembre),
// toutes années confondues (saisonnalité), même logique de moyenne
// pondérée que ci-dessus.
function buildTauxParMoisQuery(id_emplacement, dateRange) {
  const cte = globalDaysCtePrefix(id_emplacement, dateRange);
  return `${cte}
select mois,
  sum(bs_reel_jour) as bs_reel, sum(heures_rue_jour) as heures_rue,
  case when coalesce(sum(heures_rue_jour),0) > 0 then sum(bs_reel_jour_complet)::float / sum(heures_rue_jour) else null end as taux_reel
from jours_full
group by 1
order by 1;`;
}

// Horaires du premier et du dernier BS réalisés chaque jour à cet
// emplacement (demande explicite, 10/2026) : une ligne par jour et par
// mission, heure de création des dons valides (dons.created_at) convertie
// en heure de Paris. Même périmètre que buildMissionsQuery (clients exclus).
function buildHorairesBsQuery(id_emplacement, dateRange) {
  return `with e as (select '${id_emplacement}'::uuid as id),
lots_e as (
  select l.id, l.mission_id, l.date
  from lots l
  join e on l.emplacement_id = e.id
  join missions m on m.id = l.mission_id
  where 1=1 ${excludeClientsClause('m')} ${dateClause(dateRange)}
)
select l.date, m.code_mission,
  to_char(min(d.created_at) at time zone 'Europe/Paris', 'HH24:MI') as premier_bs,
  to_char(max(d.created_at) at time zone 'Europe/Paris', 'HH24:MI') as dernier_bs,
  count(distinct d.id) as bs_reel
from lots_e l
join missions m on m.id = l.mission_id
join dons d on d.lot_id = l.id and d.statut in ${STATUTS_VALIDES}
group by 1, 2
order by 1 desc, 2;`;
}

function buildEmplacementQueries(id_emplacement, dateRange) {
  return {
    info: buildInfoQuery(id_emplacement),
    missions: buildMissionsQuery(id_emplacement, dateRange),
    globalStats: buildGlobalStatsQuery(id_emplacement, dateRange),
    tauxParJourSemaine: buildTauxParJourSemaineQuery(id_emplacement, dateRange),
    tauxParMois: buildTauxParMoisQuery(id_emplacement, dateRange),
    horairesBs: buildHorairesBsQuery(id_emplacement, dateRange),
  };
}

export { buildEmplacementQueries };
