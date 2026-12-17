# Export Silae — documentation de `/rh-export-silae`

> **17/12/2026 : la page `/rh-export-silae` a été supprimée.** Ce document reste la référence des colonnes des cartes 290, 540 et 384 (utilisées par `/rrh`, `/arh`, `/drh`) ; les conversions Silae décrites ici ne sont plus appliquées nulle part.

> Généré par `node scripts/generer-doc-silae.mjs` à partir de `src/lib/silae-format.js` et `src/lib/silae-codes.js`. Ne pas modifier à la main : modifier ces fichiers puis relancer le script.

## Principe

- Les colonnes de `/rh-export-silae` restent celles des cartes Metabase (deux colonnes ajoutées : « Période de paie » et « Date acompte » ; « Position / coefficient » découpée en 4 colonnes). Seules les **valeurs** sont converties au format attendu par Silae (dates, nombres, codes).
- Référence : documentation de l’API REST Silae Paie (https://silae-api.document360.io), lue le 26/10/2026.
- ⚠ Cette documentation décrit uniquement des **appels API (JSON)**. Elle ne décrit aucun fichier d’import manuel. Le CSV / Excel exporté reprend donc les noms de paramètres de l’API comme repère (colonne « Paramètre Silae »), avec les formats de l’API.
- Colonne « Paramètre Silae » : `fonction › paramètre`. `emplois[].xxx` = paramètre de la liste `emplois` de la fonction `CreationSalarieEmplois`. Une valeur « — » = pas de paramètre correspondant (colonne conservée pour information).
- Dans les exports, une valeur `A_MAPPER:xxx` signale un code Silae à renseigner dans `src/lib/silae-codes.js` (voir « Table de correspondance »).

## Fonctions Silae concernées

| Besoin | Fonction API | Paramètres principaux |
|---|---|---|
| Créer / modifier le salarié et son contrat | `/v1/SalarieEmplois/CreationSalarieEmplois` | matriculeSalarie, nomNaissance, prenom, numeroSecuriteSociale, dateNaissance, emplois[] (dateDebut, dateFin, codeContratTravail, motifCDD…) |
| Ajouter des heures | `/v1/ActivitesEtHeures/SalarieAjouterHeures` | periodeHeures, codeHeures, nombreHeures, ajouter |
| Ajouter un élément variable (prime déjà paramétrée) | `/v1/ElementsVariables/SalarieAjouterElementVariable` | periodeElementVariable, codeElementVariable, montantElementVariable |
| Ajouter une absence | `/v1/Absences/SalarieAjouterAbsenceV2` | dateDebutAbsence, dateFinAbsence, codeAbsence, dureeEnHeuresSiJourUnique, commentaire |
| Ajouter un acompte | `/v1/ElementsVariables/SalarieAjouterAcompte` | dateAcompte, montantAcompte, libelleAcompte |

## Onglet « Export de paie » — carte Metabase 290

Une ligne par salarié, par mission et par mois.

| Colonne | Paramètre Silae | Format attendu par Silae | Formule de calcul | Exemple |
|---|---|---|---|---|
| FILTRE_MOIS | — (colonne technique, non importée) | Texte, 2 chiffres | Mois (01 à 12) de la date des lots pris en compte. | `10` |
| FILTRE_ANNEE | — (colonne technique, non importée) | Texte, 4 chiffres | Année de la date des lots pris en compte. | `2026` |
| Période de paie | periodeHeures / periodeElementVariable (période de paie) | Date-heure AAAA-MM-JJTHH:MM:SS (1er du mois, 00:00:00) | Colonne ajoutée : 1er jour du mois et de l’année des deux colonnes précédentes. | `2026-10-01T00:00:00` |
| Matricule | matriculeSalarie | Texte, 30 caractères max (zéros du début conservés) | Matricule RH du salarié (dossier « informations RH »). | `02691` |
| Codes analytiques | affectation1 (axe analytique n°1) | Texte, 30 caractères max | Code de la mission du contrat retenu (un seul contrat par salarié et par mission). | `26CRF24PAR` |
| Nom | nomNaissance | Texte, 50 caractères max | Nom du salarié, en majuscules (accents conservés). | `ABDEL AZIZ-FOUQUE` |
| Prénom | prenom | Texte, 40 caractères max | Prénom du salarié, première lettre de chaque mot en majuscule. | `Emmanuel` |
| Date d'entrée | emplois[].dateDebut (et dateDebutContrat) | Date AAAA-MM-JJ | Date de début du contrat retenu pour la mission. | `2026-09-07` |
| Intitulé de poste | emplois[].intituleEmploi | Texte, 120 caractères max | Statut du contrat (RD, RE…). Si un avenant valide existe, c’est le statut de l’avenant le plus récent. | `RE` |
| Qualification | emplois[].codeStatutProfessionnel | Code à 2 chiffres : 29 = Cadre, 31 = ETAM (table `qualification`) | IC si le statut commence par « RE », sinon ETAM ; puis converti en code Silae. | `29` |
| Coefficient 1 | emplois[].coefficient1 | Texte, 15 caractères max | Code « position / coefficient » : CDI avec statut RD/RDC/RDE = 1.3.2.240 ; CDD avec statut RE = 1.1.95 ; autre CDD = 1.2.240 ; sinon 1.3.2.240. Il est découpé en morceaux séparés par les points. Découpage validé le 26/10/2026. | `1` |
| Coefficient 2 | emplois[].coefficient2 | Texte, 15 caractères max | Deuxième morceau du code ci-dessus. | `2` |
| Coefficient 3 | emplois[].coefficient3 | Texte, 15 caractères max | Troisième morceau du code ci-dessus. | `240` |
| Coefficient 4 | emplois[].coefficient4 | Texte, 15 caractères max | Quatrième morceau du code ci-dessus (vide pour les codes à 3 morceaux). | *(vide)* |
| Salaire mensuel Brut | Fiche emploi SEM_SalaireDeBase (nom exact du paramètre de CreationSalarieEmplois à confirmer) | Nombre avec point, 2 décimales | Salaire mensuel brut du contrat retenu (0 si non renseigné). Si un avenant de durée change la durée hebdo moyenne du mois : taux horaire du contrat × base mensuelle arrondie (même base que les heures non travaillées, ex. 13,00 × 121,33 = 1577,29). | `2704.00` |
| Heures non travaillées | SalarieAjouterHeures › nombreHeures (codeHeures : table `heures` de silae-codes.js) | Nombre avec point, 2 décimales | Durée de travail par semaine, au prorata des jours calendaires du mois : chaque jour prend la durée en vigueur ce jour-là (dernier avenant de changement de durée ou d'horaires déjà en vigueur, sinon durée du contrat ; un avenant sans date d'effet saisie vaut pour toute la mission), × 52 / 12 (semaines par mois), base arrondie à 2 décimales (35 h = 151,67 ; 28 h = 121,33), moins les heures réellement travaillées du mois (heures rémunérées des lots où le recruteur était présent). Jamais négatif. | `85.00` |
| Dont heures complémentaires 25% | SalarieAjouterHeures › nombreHeures (codeHeures : table `heures` de silae-codes.js) | Nombre avec point, 2 décimales | Chaque semaine : heures travaillées au-delà de la durée du contrat, dans la limite de 8 h. Total des semaines du mois. | `0.00` |
| Dont heures complémentaires 50% | SalarieAjouterHeures › nombreHeures (codeHeures : table `heures` de silae-codes.js) | Nombre avec point, 2 décimales | Chaque semaine : heures travaillées au-delà de la durée du contrat + 8 h. Total des semaines du mois. | `0.00` |
| Dont heures jours fériés | SalarieAjouterHeures › nombreHeures (codeHeures : table `heures` de silae-codes.js) | Nombre avec point, 2 décimales | Heures travaillées (recruteur présent) un jour férié. Jours fériés pris en compte : 1er janv., 1er mai, 8 mai, 14 juil., 15 août, 1er nov., 11 nov., 25 déc. + lundi de Pâques, Ascension, lundi de Pentecôte (dates recalculées chaque année de 2024 à 2040 dans la carte Metabase 290) | `0.00` |
| Nombre de Conges payés | SalarieAjouterAbsenceV2 › dureeEnHeuresSiJourUnique (codeAbsence : table `absencesPaie`) | Nombre entier (heures) | 7 h par jour de lot rattaché à une absence de type 300 (congés payés). | `14` |
| Dates de congés payés | SalarieAjouterAbsenceV2 › dateDebutAbsence / dateFinAbsence | Dates AAAA-MM-JJ séparées par « , » | Jours des absences de type 300 du mois. L’année est celle de la période (les jours/mois d’origine n’ont pas d’année). | `2026-10-03, 2026-10-04` |
| Nombre de Repos compensateur | SalarieAjouterAbsenceV2 › dureeEnHeuresSiJourUnique (codeAbsence : table `absencesPaie`) | Nombre entier (heures) | 7 h par jour de lot rattaché à une absence de type 361. | `7` |
| Dates de repos compensateur | SalarieAjouterAbsenceV2 › dateDebutAbsence / dateFinAbsence | Dates AAAA-MM-JJ séparées par « , » | Jours des absences de type 361 du mois. | `2026-10-12` |
| Nombre de Repos compensateur Pénibilité | SalarieAjouterAbsenceV2 › dureeEnHeuresSiJourUnique (codeAbsence : table `absencesPaie`) | Nombre entier (heures) | 7 h par jour de lot rattaché à une absence de type 360. | `7` |
| Dates de repos compensateur pénibilité | SalarieAjouterAbsenceV2 › dateDebutAbsence / dateFinAbsence | Dates AAAA-MM-JJ séparées par « , » | Jours des absences de type 360 du mois. | `2026-10-19` |
| Nombre d'heures arrêt maladie | SalarieAjouterAbsenceV2 › dureeEnHeuresSiJourUnique (codeAbsence : table `absencesPaie`) | Nombre entier (heures) | 7 h par jour de lot rattaché à une absence de type 100 ou 105 (maladie). | `21` |
| Dates de l'arrêt maladie | SalarieAjouterAbsenceV2 › dateDebutAbsence / dateFinAbsence | Dates AAAA-MM-JJ séparées par « , » | Jours des absences de type 100 ou 105 du mois. | `2026-10-05, 2026-10-06, 2026-10-07` |
| Prime transport | SalarieAjouterElementVariable › montantElementVariable (codeElementVariable : table `elementsVariables`) | Nombre avec point, 2 décimales | Pour chaque lot travaillé (heures rémunérées > 0), forfait transport de l’emplacement de la mission, que le recruteur soit présent ou non. Total du mois. | `35.20` |
| Prime conduite | SalarieAjouterElementVariable › montantElementVariable (codeElementVariable : table `elementsVariables`) | Nombre avec point, 2 décimales | Pour chaque lot avec recruteur présent et heures de conduite > 0 : le plus grand de 10 € ou (heures de conduite × 10 €). Total du mois. | `20.00` |
| Prime RE | SalarieAjouterElementVariable › montantElementVariable (codeElementVariable : table `elementsVariables`) | Nombre avec point, 2 décimales | Total des éléments de paie « prime_re » dont la date d’effet tombe dans le mois. | `150.00` |
| Prime Exceptionnelle | SalarieAjouterElementVariable › montantElementVariable (codeElementVariable : table `elementsVariables`) | Nombre avec point, 2 décimales | Total des éléments de paie « prime_exceptionnelle » dont la date d’effet tombe dans le mois, + prime BYOD si la charte BYOD est acceptée : 15 € / 21 = 0,714 € par jour travaillé sur la mission depuis la signature, sans plafond (ajout du Worker, src/lib/byod.js ; choix lu dans byod_charters, base CozLab Production). | `100.00` |
| Mutuelle CDI | Non couvert par les fonctions lues (contrat complémentaire / questionnaire) — valeur conservée telle quelle | OUI ou NON | OUI si le contrat est marqué « mutuelle », sinon NON. Sur /rrh : valeur de employees.has_mutuelle (base CozLab) quand le salarié y figure (src/lib/rrh-cozlab.js). | `NON` |
| Versement santé CDD | Non couvert par les fonctions lues — valeur conservée telle quelle | OUI ou NON | Toujours NON pour l’instant (valeur fixe de la requête). | `NON` |
| Tickets restaurants | SalarieAjouterElementVariable › montantElementVariable (codeElementVariable : table `elementsVariables`) | Nombre entier (nombre de tickets) | Nombre de lots avec recruteur présent et au moins 2 h rémunérées le matin ET au moins 2 h rémunérées l’après-midi (horaires de rémunération du lot). Lot sans horaire saisi : pas de ticket. Une absence saisie sur le lot n’enlève pas le ticket. Même règle que l’export Swile (carte 278). | `12` |
| Indemnités grand déplacement | SalarieAjouterElementVariable › montantElementVariable (codeElementVariable : table `elementsVariables`) | Nombre avec point, 2 décimales | Si le salarié est hébergé (case du contrat) : nombre de jours de présence × 14 €. Sinon 0. | `0.00` |
| Acompte | SalarieAjouterAcompte › montantAcompte | Nombre avec point, 2 décimales | Total des éléments de paie « acompte » du mois. | `200.00` |
| Date acompte | SalarieAjouterAcompte › dateAcompte | Date-heure AAAA-MM-JJTHH:MM:SS (00:00:00) | Colonne ajoutée : dernier jour du mois de la période, uniquement quand un acompte existe (sinon vide). Règle validée le 26/10/2026. | `2026-10-31T00:00:00` |
| Saisie/Arrêt | ModificationSaisieArret (fiche non consultée : paramètre à confirmer) | Nombre avec point, 2 décimales | Total des éléments de paie « saisie_arret » du mois. | `0.00` |
| Remboursement transport | SalarieAjouterElementVariable › montantElementVariable (codeElementVariable : table `elementsVariables`) | Nombre avec point, 2 décimales | Toujours 0 pour l’instant (valeur fixe de la requête). | `0.00` |
| Fréquence Remboursement transport | — (aucun paramètre correspondant lu) | Texte | Toujours vide pour l’instant. | *(vide)* |
| Typologie avenant | — (information interne, non importée) | Texte ; plusieurs avenants séparés par « \| » | Uniquement les avenants qui changent un élément du contrat utile à la paie, avec la nouvelle valeur : « Changement de durée du travail : 28 h/semaine », « Prolongation du CDD : fin au JJ/MM/AAAA » ou « Avancement de la fin du CDD : fin au JJ/MM/AAAA ». Les autres documents (charte BYOD, décharge intempérie, changement de statut, FPE, rupture…) ne remontent plus. Avenants signés, publiés ou ignorés, dont la date d’effet tombe dans le mois de la ligne, et seulement si la valeur change vraiment par rapport au contrat ou à l’avenant précédent. Plusieurs avenants dans le mois : un par date d’effet, dans le même ordre que la colonne Date effet avenant. | `Changement de durée du travail : 28 h/semaine` |
| Date effet avenant | — (information interne, non importée) | Date JJ/MM/AAAA ; plusieurs séparées par « \| » | Date de début de chaque avenant de la colonne Typologie avenant (à défaut, sa date de création). | `19/10/2026` |
| Date de la fin de contrat | emplois[].dateFin | Date AAAA-MM-JJ | Date de fin du contrat retenu, remplacée par celle d’un avenant qui met fin au contrat ou en change la fin (avenants signés, publiés ou ignorés) : fin de période d’essai ou rupture de CDD en priorité, sinon le dernier avenant « changement de durée » (prolongation ou avancement). | `2026-10-24` |
| Motif de fin de contrat | emplois[].motifFinEmploi | Texte : fin_essai_employe, fin_essai_employeur, fin_demission ou STC | Dernier avenant de rupture du contrat (signé, publié ou ignoré) : FPE salarié = fin_essai_employe, FPE employeur = fin_essai_employeur, rupture de CDD = fin_demission ; aucun avenant de rupture = STC (solde de tout compte). Rempli seulement le mois de la fin (date de l’avenant de rupture, sinon date de fin du contrat). Carte 290, point 19. | `fin_essai_employe` |
| Observations sur la fin de contrat | — (aucun paramètre correspondant lu) | Texte | Sur /rrh : texte saisi dans CozLab (mission_employee_notes.contract_end_notes), par salarié et par mission, recopié tel quel. Vide si rien n’est saisi. | *(vide)* |
| Commentaires éventuels | — (aucun paramètre correspondant lu) | Texte | Sur /rrh : texte saisi dans CozLab (mission_employee_notes.comments), par salarié et par mission, recopié tel quel. Vide si rien n’est saisi. | *(vide)* |

## Onglet « Export de paie » — tableau « Absences (export paie 2) » — carte Metabase 540

Une ligne par jour d’absence et par salarié.

| Colonne | Paramètre Silae | Format attendu par Silae | Formule de calcul | Exemple |
|---|---|---|---|---|
| code | SalarieAjouterAbsenceV2 › codeAbsence | Code d’absence Silae du dossier (table `absences`) | Code du type d’absence CAE préfixé « AB- » dans la carte Metabase 540 (ex. AB-630), converti avec la table de correspondance. « A_MAPPER:xxx » = code Silae à renseigner. | `CP` |
| VALEUR | SalarieAjouterAbsenceV2 › dureeEnHeuresSiJourUnique | Nombre avec point, 2 décimales, positif | Durée de l’absence en heures, moins la pause déjeuner : le temps de l’absence compris entre 13 h et 14 h (heure de Paris) est retiré (1 h si tout le créneau est couvert, au prorata sinon). Calcul fait dans la carte Metabase 540. Une valeur négative dans Metabase (ex. -8) est affichée en positif ; le sens (retenue) est porté par le code d’absence. Valable seulement si l’absence tient sur un seul jour. | `7.00` |
| fin | SalarieAjouterAbsenceV2 › dateFinAbsence | Date-heure AAAA-MM-JJTHH:MM:SS (00:00:00) | Dernier jour de l’absence. | `2026-09-24T00:00:00` |
| debut | SalarieAjouterAbsenceV2 › dateDebutAbsence | Date-heure AAAA-MM-JJTHH:MM:SS (00:00:00) | Premier jour de l’absence. | `2026-09-24T00:00:00` |
| libelle | SalarieAjouterAbsenceV2 › commentaire | Texte | Libellé du type d’absence CAE (sert de commentaire dans Silae). | `Absence non rémunérée (autorisée)` |
| matricule | matriculeSalarie | Texte, 30 caractères max (zéros du début conservés) | Matricule RH du salarié. | `00858` |

## Onglet « Export DPAE » — carte Metabase 384

Une ligne par salarié et par contrat signé.

| Colonne | Paramètre Silae | Format attendu par Silae | Formule de calcul | Exemple |
|---|---|---|---|---|
| DPAE MATRICULE | matriculeSalarie | Texte, 30 caractères max (zéros du début conservés) | Matricule RH du salarié. | `02691` |
| CIVILITE | civilite | Entier : 1 = Monsieur, 2 = Madame | 1 si la civilité est « Monsieur », sinon 2. | `1` |
| CODE ANALYTIQUE | affectation1 | Texte, 30 caractères max | Code de la mission du contrat. | `26CRF24PAR` |
| NOM | nomNaissance | Texte, 50 caractères max | Nom en majuscules. | `ABDEL AZIZ-FOUQUE` |
| PRENOM | prenom | Texte, 40 caractères max | Prénom, première lettre de chaque mot en majuscule. | `Emmanuel` |
| SECURITE SOCIALE | numeroSecuriteSociale | 15 caractères exactement (13 chiffres + clé de 2), sans espace | Numéro de sécurité sociale saisi par le salarié, espaces et points retirés. S’il n’a que 13 caractères, la clé est ajoutée dans la carte Metabase (97 − numéro modulo 97 ; Corse : 2A = 19, 2B = 18). Une alerte s’affiche si la longueur n’est toujours pas 15. | `189057501234567` |
| DATE DE NAISSANCE | dateNaissance | Date AAAA-MM-JJ | Date de naissance saisie par le salarié. | `1989-05-14` |
| LIEU DE NAISSANCE | communeNaissance | Texte, 32 caractères max | Ville de naissance saisie par le salarié. | `Paris` |
| DEPT NAISSANCE | departementNaissance | Texte, 2 caractères (01 à 95, 2A, 2B, 99 = étranger) | 99 si le pays de naissance n’est pas la France, sinon le département saisi (complété par un 0 devant s’il n’a qu’un chiffre). | `75` |
| CODE NAISSANCE | codePaysNaissance | Code pays ISO sur 2 lettres | Pays de naissance saisi, reconnu dans le référentiel des pays ISO2 complet de la carte (nom, code ou nationalité, variantes et fautes courantes ; DOM-TOM = FR). Vide si non reconnu. | `FR` |
| PAYS NAISSANCE | paysNaissance | Texte, 38 caractères max, majuscules sans accent | Nom du pays correspondant au code ci-dessus. | `FRANCE` |
| CODE NATIONALITE | codePaysNationalite | Code pays ISO sur 2 lettres | Nationalité saisie, reconnue dans le même référentiel ISO2. Vide si non reconnue. | `FR` |
| NATIONALITE | — (Silae attend le NOM DU PAYS dans paysNationalite ; cette colonne contient l’adjectif, le code ci-dessus suffit : colonne non importée) | Texte | Adjectif de nationalité (FRANCAISE, MAROCAINE…). | `FRANCAISE` |
| N°VOIE | numVoie | Texte, 4 caractères max | Premier mot de l’adresse s’il commence par un chiffre. | `12` |
| Bis Ter Quart.. | btqc | Texte (BIS, TER, QUATER…) | Toujours vide pour l’instant. | *(vide)* |
| NOM DE LA VOIE | nomVoie | Texte, 32 caractères max | Adresse saisie, sans le numéro du début. | `rue de la Paix` |
| COMPLEMENT | complement | Texte, 38 caractères max | Toujours vide pour l’instant. | *(vide)* |
| CODE POSTAL | codePostal | Texte, 5 caractères | Code postal saisi par le salarié. | `75002` |
| VILLE | nomVille | Texte, 32 caractères max | Ville saisie par le salarié. | `Paris` |
| CODE PAYS | codePays | Code pays ISO sur 2 lettres | Toujours FR pour l’instant. | `FR` |
| EMAIL | eMail | Texte, 60 caractères max | E-mail du compte du salarié. | `prenom.nom@exemple.fr` |
| PREMIERE MISSION CAE | — (information interne, non importée) | OUI ou NON | OUI si le contrat commence à la date d’entrée du salarié (dossier RH) ou à la date de son tout premier contrat, sinon NON (salarié déjà passé par CAE). Règle du 08/12/2026. | `OUI` |
| FONCTION | emplois[].intituleEmploi | Texte, 120 caractères max | Statut du type de contrat (RD, RE…). | `RE` |
| QUALIFICATION | emplois[].codeStatutProfessionnel | Code à 2 chiffres : 29 = Cadre, 31 = ETAM (table `qualification`) | IC si le statut du contrat commence par « RE », sinon ETAM ; puis converti en code Silae. | `29` |
| POSITION/COEFFICIENT | emplois[].coefficient1 à coefficient4 | Texte découpé par les points | Même règle que dans l’onglet paie. Colonne conservée sous forme de code ; à découper en coefficient1..4 à l’import. | `1.2.240` |
| HEURES / SEM | Horaires de l’emploi (fiche emploi : SEM_HoraireMensuel, SEM_HT…) — paramètre exact à confirmer | Nombre entier (heures par semaine) | Durée de travail par semaine du type de contrat. | `20` |
| SEMAINE | — (planning interne, non importé) | Texte | « Lundi/vendredi » si la mission travaille le lundi, sinon « Mardi/samedi ». | `Mardi/samedi` |
| JOURS OFF | — (planning interne, non importé) | Texte | Jours de la mission que le salarié ne travaille pas (lun, mar…). Vide s’il travaille tous les jours de la mission. | `lun mer` |
| REMUNERATION HORAIRE BRUTE | Rémunération de l’emploi (fiche emploi SEM_SalaireDeBase avec SEM_TypeSalaireDeBase « horaire ») — paramètre exact à confirmer | Nombre avec point, 2 décimales | Salaire horaire brut du contrat. | `12.50` |
| TYPE DE CONTRAT | emplois[].codeContratTravail | Code à 2 chiffres : 01 = CDI, 02 = CDD (table `typeContrat`) | Type du contrat en majuscules (CDI / CDD), converti en code Silae. | `02` |
| MOTIF RECOURS AU CDD | emplois[].motifCDD | Code à 2 chiffres (03 = CDD d’usage) | Toujours 03 (CDD d’usage) : valeur fixe de la requête. | `03` |
| DATE DEBUT CONTRAT | emplois[].dateDebutContrat (et dateDebut) | Date AAAA-MM-JJ | Date de début du contrat signé. | `2026-09-07` |
| DATE FIN CONTRAT | emplois[].dateFin | Date AAAA-MM-JJ | Date de fin du contrat signé. | `2026-10-16` |
| ETABLISSEMENT | emplois[].nomInterneEtablissement | Texte : nom interne de l’établissement dans Silae | PARIS si le libellé du contrat contient « Paris », MONTPELLIER s’il contient « Montpellier » ou « MPL », sinon établissement de la mission en majuscules. Doit être identique au nom interne saisi dans Silae. Règle du 08/12/2026. | `PARIS` |
| MUTUELLE CDI | Non couvert par les fonctions lues — valeur conservée telle quelle | OUI ou NON | OUI si le contrat est marqué « mutuelle », sinon NON. | `NON` |
| VERSEMENT SANTE CDD | Non couvert par les fonctions lues — valeur conservée telle quelle | OUI ou NON | Toujours NON pour l’instant. | `NON` |
| SITUATION FAMILIALE | situationFamiliale | Entier : 10 célibataire, 20 vie maritale, 30 pacsé, 40 marié, 50 séparé, 60 divorcé, 70 veuf, 0 vide (table `situationFamiliale`) | Situation saisie par le salarié, convertie en code. « Pacsé ou en concubinage » = 30 (à confirmer). | `10` |
| NB ENFANTS A CHARGE | nbPersACharge | Nombre entier | Nombre d’enfants à charge saisi par le salarié. Vide si non renseigné ou 0. | `2` |
| MODE DE PAIEMENT | — (aucun paramètre correspondant : voir ribPourVirements) | Texte | Toujours « virement ». | `virement` |
| IBAN | iBan | Texte, majuscules, par blocs de 4 caractères séparés par une espace | IBAN saisi par le salarié, remis en blocs de 4 (demande du 08/12/2026). | `FR76 1234 5678 9012 3456 7890 123` |
| SWIFT | bic | Texte, 11 caractères max, sans espace, majuscules | BIC/SWIFT saisi par le salarié. | `BNPAFRPP` |

## Table de correspondance CAE → Silae (`src/lib/silae-codes.js`)

Les codes marqués **À RENSEIGNER** dépendent du paramétrage du dossier de paie dans Silae et ne figurent pas dans la documentation.

### `absences`

| Valeur CAE | Code Silae |
|---|---|
| 1 | **À RENSEIGNER** |
| 100 | **À RENSEIGNER** |
| 105 | **À RENSEIGNER** |
| 300 | **À RENSEIGNER** |
| 360 | **À RENSEIGNER** |
| 361 | **À RENSEIGNER** |
| 620 | **À RENSEIGNER** |
| 630 | **À RENSEIGNER** |
| 000 | **À RENSEIGNER** |

### `heures`

| Valeur CAE | Code Silae |
|---|---|
| Heures non travaillées | **À RENSEIGNER** |
| Dont heures complémentaires 25% | **À RENSEIGNER** |
| Dont heures complémentaires 50% | **À RENSEIGNER** |
| Dont heures jours fériés | **À RENSEIGNER** |

### `elementsVariables`

| Valeur CAE | Code Silae |
|---|---|
| Prime transport | **À RENSEIGNER** |
| Prime conduite | **À RENSEIGNER** |
| Prime RE | **À RENSEIGNER** |
| Prime Exceptionnelle | **À RENSEIGNER** |
| Tickets restaurants | **À RENSEIGNER** |
| Indemnités grand déplacement | **À RENSEIGNER** |
| Remboursement transport | **À RENSEIGNER** |

### `absencesPaie`

| Valeur CAE | Code Silae |
|---|---|
| Nombre de Conges payés | **À RENSEIGNER** |
| Nombre de Repos compensateur | **À RENSEIGNER** |
| Nombre de Repos compensateur Pénibilité | **À RENSEIGNER** |
| Nombre d'heures arrêt maladie | **À RENSEIGNER** |

### `qualification`

| Valeur CAE | Code Silae |
|---|---|
| IC | `29` |
| ETAM | `31` |

### `typeContrat`

| Valeur CAE | Code Silae |
|---|---|
| CDI | `01` |
| CDD | `02` |

### `situationFamiliale`

| Valeur CAE | Code Silae |
|---|---|
| Célibataire | `10` |
| Marié | `40` |
| Pacsé ou en concubinage | `30` |
| Séparé | `50` |
| Divorcé | `60` |
| Veuf | `70` |
| Inconnu | `0` |

## Points d’attention

1. **Format de fichier** : CSV séparé par des points-virgules (UTF-8 avec BOM), décimales avec un point. L’export Excel (.xlsx) est aussi disponible. La doc Silae ne décrit que l’API REST : si vous importez à la main dans Silae, il faudra peut-être renommer les colonnes selon le modèle d’import de Silae.
2. **Un appel API par donnée** : les colonnes d’heures, de primes et d’absences de l’onglet paie sont « une colonne = un code Silae ». Pour l’API, chaque valeur non nulle devient un appel avec son code (table de correspondance ci-dessus).
3. **Acompte** : Silae exige une `dateAcompte`. Elle est ajoutée par l’export : dernier jour du mois de la période, uniquement quand un acompte existe.
4. **Absences** :
   - Préférer le tableau « Absences (export paie 2) » (vraies dates de début et de fin) aux colonnes « Dates de… » de l’export de paie, qui sont recalculées à partir de jours/mois sans année.
   - `dureeEnHeuresSiJourUnique` n’est valable que pour une absence sur un seul jour (une ligne = un jour ici).
   - Le sens des valeurs négatives (ex. -8 pour le code 630) est perdu : à porter par le code d’absence Silae.
5. **Jours fériés** : calculés dans la carte Metabase 290 (fériés fixes + lundi de Pâques, Ascension et lundi de Pentecôte, de 2024 à 2040). Corrigé le 26/10/2026 ; l’ancienne liste, fixée à 2026, n’avait pas le lundi de Pentecôte. Au-delà de 2040, étendre la plage d’années dans la carte.
6. **Coefficients** : le code « 1.2.240 » est découpé en coefficient1 à 4 (découpage validé le 26/10/2026).
7. **Paramètres non vérifiés** (pages non consultées ou tronquées) : nom exact du salaire de base et des horaires dans `CreationSalarieEmplois`, `ModificationSaisieArret`, mutuelle / contrat complémentaire.
8. **DPAE** : l’API n’a pas de fonction « envoyer une DPAE » seule. Le paramètre `envoiDUEEdi` de `CreationSalarieEmplois` déclenche l’envoi d’une DUE en EDI. `SalarieRecupererRecuDPAE` existe aussi (fiche non lue, probablement la récupération du reçu).
9. **Matricule** : le CSV ouvert dans Excel supprime les zéros du début (`02691` devient `2691`). L’export Excel (.xlsx) les conserve.
10. **Données personnelles** : cet export contient numéro de sécurité sociale et IBAN, et le Worker n’a aucune authentification (voir `CONTEXTE-PROJET.md`).

## Compléments CozLab sur /rrh (12/2026)

Rapprochement CozLab ↔ Production par uid CozApp (employees.cozapp_uid = utilisateur_id, missions.cozapp_uid = missions.id). Uniquement sur l'onglet Export de paie de /rrh (`/api/rh-export?tab=paie&src=rrh`, cf. `src/lib/rrh-cozlab.js`). Ils sont lus dans la base « CozLab Production » (Metabase db 15), avec un rapprochement par matricule et par code mission :
- **Mutuelle CDI** = `employees.has_mutuelle` si saisi, sinon OUI si le contrat de la mission est un CDI, NON si CDD (base Production). **Versement santé CDD** = NON pour tous.
- **Prime RE** + `mission_bonuses.leader_bonus` : versée une seule fois, sur le dernier mois travaillé de la mission. (`exceptional_bonus` n'est plus lu depuis le 11/12/2026.)
- **Prime référent** (`referent` et `referent_bonus`) : 1 € par heure rémunérée dans le mois, ajouté à Prime Exceptionnelle.
- **Indemnités grand déplacement** : 14 € × jours complets travaillés (absence du jour ≤ 1 h) sur la mission si `travel_allowance` est à oui. Le champ « hébergé » du contrat est ignoré. Sans ligne `mission_bonuses`, elles valent 0.
- **Prime BYOD** (`src/lib/byod.js` ; /rh-export-silae garde l'ancienne règle) : 0,60 € par jour travaillé (16/12/2026 ; avant 15 €/21) (recruteur présent, heures rémunérées > 0) pendant les périodes couvertes par une charte acceptée : la prime démarre au jour de signature d'une charte acceptée et s'arrête au jour d'une charte refusée (une nouvelle charte acceptée la relance). Chartes non signées (choix vide) ignorées, aucune charte = pas de prime. Le réglage `employees.byod_preference` est prioritaire : « toujours » ou « jamais ».
- **Motif de fin de contrat** : « STC » affiché « fin de contrat ».
- **Feuille Absences** : retard AB-000 => AB-630 ; AB-1-1 => code de l'absence qui ouvre la série.
- Le dashboard Metabase ne renvoie pas les colonnes FILTRE_MOIS / FILTRE_ANNEE (elles sont masquées). Les calculs CozLab se font alors sur la période du filtre « date », une fois par salarié et par mission. Pour un export mensuel, ça revient au même. Si la période couvre plusieurs mois, le total s'affiche sur la première ligne salarié / mission.
