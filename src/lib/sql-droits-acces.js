// /droit-acces-cozapp : droits d'accès des administrateurs du back-office
// CozApp (table droits_acces, une ligne par administrateur ; le champ JSON
// droits_acces contient un booléen par route /admin/...).
// Aucun filtre dynamique : pas d'interpolation SQL. Pas d'exclusion de
// clients non plus (cette table ne concerne que des administrateurs).

export function buildDroitsAccesQuery() {
  return `
    select u.email,
           d.updated_at::text as maj,
           d.droits_acces::text as droits
    from droits_acces d
    join utilisateurs u on u.id = d.utilisateur_id
    where u.utilisateur_type = 'administrateur'
    order by u.email
  `;
}

// Aplatit le JSON { "/admin/salaries/terrain": true, ... } en
// { salaries_terrain: true, ... } (mêmes clés que public/droit-acces-cozapp.html).
export function flattenDroits(raw) {
  let obj = {};
  try { obj = JSON.parse(raw || '{}') || {}; } catch (_) { obj = {}; }
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k.replace('/admin/', '').replace(/\//g, '_')] = v === true;
  }
  return out;
}
