# Génère src/lib/banques.js à partir des registres de la lib « schwifty ».
# Usage (depuis la racine du projet) :
#   pip download schwifty --no-deps -d /tmp/sw && cd /tmp/sw && unzip -o -q *.whl && cd -
#   python3 scripts/gen-banques.py /tmp/sw
import json, re, sys
R = sys.argv[1]
def load(name):
    return json.load(open(f'{R}/schwifty/bank_registry/{name}'))
fr = load('generated_fr.json')
# codes présents en base (hors format FR) – relevé Production déc. 2026
db = """REVO SUMU 905 967 001 063 363 977 377 PPSE 0049 2100 000 650 INGB 20220800 HBUK 002 0033 ABBY 0007 MPOS 973 MONZ 12030000 0182 10012345 103 INTF ABNA 003 0035 732 50010517 10050000 619 750 3560 BUNQ 6893 1563 408 NWBK 735 950 0081 CFTE 017 43060967 HLFX 739 LOYD 143 190 RABO 8360 014 BTRL 734 UNCR 736 53350000 54891300 TRIO 1465 3058 20041155 BUKB 10501575 1583 BOFI 50024024 651 6140 974 737 0001 1111 81040000 36010043 AIBK 340 12070024 30050110 70070024 3000 SRLG 70020270 751 37010050 876 70150000 BACX 20041144 0123 0193 964 0018 TSBS 37050198 MYFN 62050000 026 0003 6695 0200 11010101 37050299 ROIN 00234 800 ASNB 35050000 66090800 BRDE TCCL FINV 0023 NAIA YORK 10010178 731 979 300 0400 31050000 132 59050101 0075 008 733 RBRB 1100 69450065 375 425 72051840 3025 30020900 701 903 0300 111 1576 76350000 20041177 50050201 210 32500 31233 25733 27633 26733 41919 44319 29833 24599 21833 36081 35000 80808 43849 23890 44149 12345 20219 19553 31300 40031 59300 83019 17000 18050 33700 36772 41439 10011001""".split()
names = {}
src = {}
for e in fr:
    if e.get('bank_code') and e['bank_code'] not in names:
        names[e['bank_code']] = e['name']; src[e['bank_code']]='FR'
def add(code, name, cc):
    if code in db and code not in names and name:
        names[code] = name; src[code]=cc
be = load('generated_be.v2.json')['entries']
for e in be:
    for c in e['bank_codes']: add(c, e['name'], 'BE')
for f, cc in [('generated_es.json','ES'),('generated_de.json','DE'),('generated_nl.json','NL'),('generated_ie.json','IE'),('generated_gb.json','GB'),('generated_lt.json','LT'),('generated_ro.json','RO')]:
    for e in load(f):
        add(e.get('bank_code'), e.get('name'), cc)
        if e.get('bic'): add(e['bic'][:4].upper(), e.get('name'), cc)

def norm(n):
    n = n.strip()
    rules = [
      (r"^Caisse régionale de crédit agricole mutuel (de la |des |de l'|du |d'|de )?", 'Crédit Agricole '),
      (r"^Caisse d'[ée]pargne et de pr[ée]voyance (de la |des |de l'|du |d'|de )?", "Caisse d'Epargne "),
      (r"^Caisse fédérale (du |de )?crédit mutuel (de la |des |de l'|du |d'|de )?", 'Crédit Mutuel '),
      (r"^Caisse fédérale de crédit mutuel", 'Crédit Mutuel'),
      (r"^Banque populaire (de la |des |de l'|du |d'|de )?", 'Banque Populaire '),
    ]
    for p, r in rules:
        n2 = re.sub(p, r, n, flags=re.I)
        if n2 != n: return n2.strip()
    return n
# Noms commerciaux (la raison sociale officielle ne parle pas d'elle-même)
BRANDS = {'16598':'Nickel','28233':'Revolut','17598':'Sumeria (Lydia)','14518':'Fortuneo (Arkéa Direct Bank)','40618':'BoursoBank','20433':'N26','16958':'Qonto','14690':'Monabanq','18079':'CCF','17748':'Deblock'}
out = {c: BRANDS.get(c, norm(n)) for c, n in names.items()}
for c in BRANDS: out.setdefault(c, BRANDS[c])

HEAD = '// Mapping code banque -> nom de banque.\n//\n// GÉNÉRÉ par scripts/gen-banques.py à partir des registres bancaires de la lib\n// Python open source « schwifty » (github.com/mdomke/schwifty, version\n// 2026.11.4), elle-même construite sur les listes officielles (Banque de France\n// pour la France, Bundesbank, Banque nationale de Belgique, etc.).\n// Ne pas modifier les entrées à la main : relancer le script (ajouter un nom\n// commercial dans BRANDS du script si besoin).\n//\n// Source du code en base : informations_bancaires.code_banque (en clair ; IBAN\n// et BIC sont chiffrés). IBAN français -> code établissement (CIB, 5\n// chiffres). IBAN étranger -> identifiant bancaire national (BLZ allemand à 8\n// chiffres, code à 4 lettres GB/NL/IE, 4 chiffres ES, 3 chiffres BE...).\n// Contenu : tous les codes français + les codes étrangers présents en\n// Production (déc. 2026). Code absent -> « Code XXXXX ».\n\nconst BANQUES = {\n'
TAIL = '\n};\n\n// Nom de banque pour un code (null/vide -> null ; inconnu -> "Code XXXXX").\nfunction nomBanque(code) {\n  if (code == null) return null;\n  const c = String(code).trim().toUpperCase();\n  if (!c) return null;\n  return BANQUES[c] || `Code ${c}`;\n}\n\n// Ajoute `champNom` (nom de banque) à chaque ligne à partir de `champCode`.\nfunction ajouterNomBanque(rows, champCode = \'code_banque\', champNom = \'banque\') {\n  for (const r of rows || []) r[champNom] = nomBanque(r[champCode]);\n  return rows;\n}\n\n// Fragment SQL : code banque du donateur d\'un don, à placer dans un JOIN où\n// `donAlias` désigne `dons`. informations_bancaires n\'est pas reliée\n// directement au don : on passe par donateur_id et on prend la ligne la plus\n// récente non annulée (un donateur peut en avoir plusieurs).\n// Exemple : `LEFT JOIN LATERAL (${codeBanqueLateral(\'d\')}) ib ON true`\n// puis `ib.code_banque` dans le SELECT.\nfunction codeBanqueLateral(donAlias) {\n  return `SELECT ib.code_banque\n    FROM informations_bancaires ib\n    WHERE ib.donateur_id = ${donAlias}.donateur_id\n    ORDER BY coalesce(ib.annulation, false), ib.created_at DESC\n    LIMIT 1`;\n}\n\nexport { BANQUES, nomBanque, ajouterNomBanque, codeBanqueLateral };\n'
lines = ",\n".join(f"  {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}" for k, v in sorted(out.items()))
open('src/lib/banques.js', 'w').write(HEAD + lines + TAIL)
print(len(out), 'codes écrits dans src/lib/banques.js')
