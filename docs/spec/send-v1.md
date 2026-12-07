# Spécification de l'envoi et de la réception de travaux, version 1

- **Statut** : **acceptée** par Émile le 2026-12-05 (E1 à E7), mise à jour le même jour selon ce que le code et les essais ont montré (section 7).
- **Sources** : `PROTOCOL.md` 8 (« Send and receive works ») ; réponses d'Émile du 2026-11-30 (liste avec « Select all » et filtres combinables, entre autres sur les propriétés du frontmatter) ; `format-v0.md`, `format-v1.md`, `extraction-v1.md`.
- **Portée** : un fichier de paquet et deux commandes. `.sci-graph/` ne change pas de forme (`schema_version` reste 4).

## 0. Choix proposés

| # | Choix proposé | Autre option | Section |
|---|---|---|---|
| E1 | Le paquet est un fichier `.zip` ordinaire, qu'on peut ouvrir sans le plugin. Aucune dépendance nouvelle (`zlib` de Node) | Un format propre au plugin | 1 |
| E2 | La note part **telle quelle, frontmatter entier compris** : le corps d'une note n'est jamais modifié, et retirer des propriétés demanderait de deviner lesquelles sont privées. La fenêtre d'envoi le dit | Ne garder que les clés bibliographiques et `keywords` | 1.2 |
| E3 | Le **texte libre** de la fiche (`user_text`), les décisions sur les liens (choisis, rejetés), les mentions et les relations vers d'autres notes **ne partent pas** | Les envoyer, sur une case à cocher | 1.3 |
| E4 | Les valeurs que l'expéditeur a saisies lui-même arrivent avec la source `import`, jamais `user` : elles ne doivent pas passer pour les vôtres ni l'emporter sur votre note | Garder `user` | 3.3 |
| E5 | Les valeurs d'extraction arrivent **toujours « suggérées »**, même si « Trust » est actif pour les agents : ce qui vient d'un collègue se relit | Suivre le réglage « Trust » | 3.4 |
| E6 | Un travail reçu **avec des images** a son propre dossier, `<destination>/<nom de la note>/`. Le plan proposait le dossier des pièces jointes : il ne convient pas, car les noms d'images des convertisseurs se répètent d'un article à l'autre (`_page_0_Picture_5.jpeg`) et le corps de la note, qui les nomme, ne se modifie pas | Le dossier des pièces jointes, en refusant les travaux dont un nom est déjà pris | 3.2 |
| E7 | L'extraction est une case **décochée** à l'envoi ; les résumés venus des catalogues aussi (comme « Export the corpus ») | Cochées | 2 |

## 1. Le paquet

### 1.1 Disposition

```
manifest.json
works/<id>/note.md
works/<id>/work.json
works/<id>/files/<chemin>        images de la note
works/<id>/vectors/<modèle>.bin
works/<id>/extraction.json       seulement si demandé
```

`<id>` est l'identifiant de l'œuvre chez l'expéditeur. Il sert à ranger le paquet ; le destinataire n'en dépend pas.

### 1.2 `manifest.json`, la note et les images

```json
{
	"format": "sci-graph-works",
	"version": 1,
	"created": "2026-12-05T14:00:00Z",
	"plugin": "0.1.0",
	"models": [ { "key": "potion-base-8m-f65d0f32", "info": { "schema_version": 1, "model": "…", "revision": "…", "dims": 256, "storage": "int8", "key": "sha256-64" } } ],
	"works": [
		{
			"id": "price-2003-hydrology-7365",
			"title": "Hydrology and microclimate…",
			"note": "Price et al., 2003.md",
			"files": [ { "path": "_page_0_Picture_5.jpeg", "link": "_page_0_Picture_5.jpeg", "from": "beside" } ],
			"extraction": false
		}
	]
}
```

- `note` : le nom du fichier de la note (sans dossier). `note.md` en est la copie exacte, à l'octet près.
- `files` : les images que la note affiche (`![](…)` et `![[…]]`), telles qu'Obsidian les résout chez l'expéditeur. `link` est le chemin écrit dans la note ; `from` dit comment le replacer : `beside` (dans le dossier de la note ou dessous, ou nommée par son seul nom) ou `vault` (chemin écrit depuis la racine du coffre).
- Une image distante (`http…`) reste un lien. Une image introuvable, ou nommée par un chemin qui remonte (`../`), est signalée à l'envoi et n'est pas jointe.
- Les fichiers joints qui ne sont pas des images (`png`, `jpg`, `jpeg`, `gif`, `webp`, `svg`, `bmp`, `avif`) ne partent pas.

### 1.3 `work.json`

La forme d'un `works/<id>.json` (`format-v0.md` 4), réduite à ce qui décrit **l'œuvre** :

- `external_ids` qui comptent (DOI, ISBN, OpenAlex…) ;
- `assertions` qui comptent : métadonnées bibliographiques, type de document, sujets et mots-clés (les concepts, propres à chaque corpus, ne partent pas).

N'y sont pas : ce qui se relit de la note ou de sa liste de références (sources `note`, `bibliography`, `local-estimate`), les valeurs rejetées ou remplacées, `cites`, `mentions`, `related-to`, `same-as`, `user_text`, les chemins de notes. Les liens de citation sont **recalculés chez le destinataire** à partir de la liste de références de la note.

Les résumés venus d'OpenAlex, de Crossref ou de Semantic Scholar sont retirés sauf si la case est cochée.

### 1.4 `vectors/<modèle>.bin`

Les vecteurs des textes de ce travail (`format-v1.md` 2.4), pour chaque modèle dont l'expéditeur les a, sous la forme d'un fichier `SGV1` (`format-v1.md` 2.3). Les clés dépendent du texte et du modèle : chez le destinataire, le même texte retrouve son vecteur sans calcul.

### 1.5 `extraction.json`

La forme d'une fiche `sheets/<id>.json` (`extraction-v1.md` 5.1), réduite aux valeurs qui comptent et ne sont pas périmées. L'identifiant d'épisode n'y est pas repris à la réception. Le `link` vers un concept (`concept:…`) est retiré : l'entité garde son `label`.

## 2. Envoyer : « Send works… »

Une fenêtre avec la liste des **travaux qui ont une note** (les fiches fantômes ne s'envoient pas).

- Chaque ligne : case à cocher, auteurs et année, titre.
- **Filtres combinables** (tous doivent être vrais) :
  - texte (titre ou auteurs) ;
  - années, de … à … ;
  - collection ;
  - un ou plusieurs filtres de **propriété du frontmatter** : la propriété (choisie parmi celles des notes de la liste) et une valeur ; « contient », sans égard à la casse ; pour une liste (`tags`, `keywords`), un élément suffit. Une valeur vide veut dire « la propriété est présente ».
- **Select all** coche tout ce que les filtres montrent ; « Select none » le décoche. Une coche reste quand les filtres changent ; le compte total des cochés est toujours visible.
- Ouvrir la fenêtre depuis un travail ou une sélection du graphe les coche d'avance : **hors de la version 1**.
- Options : « Include the extraction » et « Include the abstracts from catalogues » (E7).
- Avant d'écrire : le nombre de travaux, d'images, la taille, les images manquantes, et que les notes partent entières, propriétés comprises (E2).
- Le fichier s'écrit à l'endroit choisi, sous le nom proposé `sci-graph-works-<date>.zip`. Un fichier existant n'est jamais remplacé. Rien n'est envoyé sur le réseau : l'utilisateur transmet le fichier comme il veut.
- Limite de la version 1 : 4 Go et 65 535 fichiers (au-delà du `.zip` ordinaire) ; la fenêtre refuse avant d'écrire.

## 3. Recevoir : « Receive works… »

Une fenêtre où l'on **dépose le fichier** (ou le choisit).

### 3.1 Le résumé, avant toute écriture

Chaque travail du paquet est classé :

| Cas | Règle | Par défaut |
|---|---|---|
| **Nouveau** | aucune note du coffre ne lui correspond | importé |
| **Déjà là** | une note a le même corps, ou la règle de reconnaissance des œuvres le relie sans doute (DOI, ISBN, premier auteur + année + titre : `format-v0.md` 2.2) | on ajoute seulement ce qui manque (3.5) |
| **Incertain** | plusieurs notes possibles, ou un titre seulement ressemblant | **rien**, tant que l'utilisateur n'a pas choisi : « la même », « un autre travail » ou « laisser » |

Chaque travail peut être décoché. La fenêtre dit aussi : le dossier de destination, le nombre de notes et d'images à écrire, et qu'une note est écrite telle que reçue (n'ouvrir que les paquets de personnes de confiance : une note peut contenir des blocs que d'autres extensions exécutent).

**Destination** : un champ, rempli d'avance avec le dossier du réglage « Literature notes » quand c'en est un, sinon `Received works`. Si les notes écrites là ne répondent pas à ce réglage, la fenêtre prévient qu'elles ne seront pas des travaux.

### 3.2 Où vont les fichiers

- Travail sans image : `<destination>/<nom de la note>.md`.
- Travail avec images (E6) : `<destination>/<nom de la note>/<nom de la note>.md`, et chaque image `beside` à son chemin `link` relatif à ce dossier. Vérifié dans Obsidian : un nom seul se résout dans le dossier de la note avant un homonyme d'un autre dossier, **mais après un fichier du même nom à la racine du coffre**. Le corps ne se modifie pas et ce fichier ne se touche pas : le rapport le signale (« son image … montre …, pas … »).
- Image `vault` : au même chemin depuis la racine, s'il est libre ou occupé par le même contenu ; sinon elle n'est pas écrite et le rapport le dit.
- **Rien n'est jamais remplacé** : un nom de note ou de dossier déjà pris reçoit le suffixe ` 2`, ` 3`…

### 3.3 La note et l'œuvre

La note écrite est lue comme toute note nouvelle : métadonnées, références, liens, et **intégration avec sa fiche fantôme** par la règle existante (avec son annulation habituelle). Puis les identifiants et assertions de `work.json` s'ajoutent, dans un épisode de genre `received` et de source `import` (chaque assertion garde la sienne, sauf `user` qui devient `import`, E4), chacune marquée `received` : sans cette marque, une valeur venue d'un catalogue serait effacée au redémarrage, le destinataire n'ayant pas la réponse du catalogue, aux règles ordinaires des doublons et des refus (`format-v0.md` 3.5).

### 3.4 Vecteurs et extraction

- **Vecteurs** : ajoutés à `vectors/<modèle>/` quand `dims` et `storage` sont ceux attendus ; sinon ignorés et signalés. Un vecteur déjà présent pour une clé n'est pas remplacé. La carte place ensuite les travaux nouveaux parmi leurs voisins (`format-v1.md` 3.2) ; un modèle que le destinataire n'a pas n'est jamais téléchargé pour cela.
- **Extraction** : un épisode d'extraction, source `agent`, à relire comme les autres, valeurs « suggérées » (E5). Chaque citation est **vérifiée dans la note du destinataire** (`extraction-v1.md` 4) et ancrée là ; une citation introuvable (autre conversion du même article) écarte sa valeur, et le rapport les compte. Une valeur identique déjà présente n'est pas doublée. Une citation dont la référence n'est pas dans la liste de références du destinataire est écartée aussi.

### 3.5 Travail déjà là

Sa note, ses images et son frontmatter **ne sont pas touchés**. Seuls s'ajoutent les vecteurs manquants, les identifiants et valeurs qui manquent à sa fiche, et les valeurs d'extraction dont la citation est dans sa note.

### 3.6 Rapport

À la fin : notes écrites, travaux complétés, laissés, images non écrites, valeurs d'extraction écartées. Pas de commande pour annuler une réception dans la version 1 : les notes reçues sont des fichiers que l'on peut supprimer, et les deux épisodes s'annulent dans la revue comme les autres.

## 4. Sécurité : un paquet vient de l'extérieur

Le destinataire **doit** refuser le paquet entier, sans rien écrire, si :

- `format` n'est pas `sci-graph-works`, ou `version` est plus récente que le plugin ;
- une entrée du `.zip` ou un chemin du manifeste est absolu, contient `..`, un `\`, une lettre de lecteur, ou commence par un point (aucune écriture dans `.obsidian/` ni ailleurs par ce biais) ;
- un fichier à écrire dans le coffre n'est ni la note `.md` ni une image des extensions de 1.2 ;
- un JSON ne se lit pas, une somme de contrôle du `.zip` ne correspond pas, ou une taille décompressée dépasse celle annoncée.

Un fichier de vecteurs abîmé est ignoré (les vecteurs se recalculent).

## 5. Hors de la version 1

Envoyer des fiches fantômes ou la liste de lecture ; les positions de la carte et les noms de régions (propres à chaque corpus) ; former une collection des travaux reçus ; ouvrir l'envoi depuis une sélection du graphe ; annuler une réception d'un seul geste ; mettre à jour un travail déjà reçu avec une version plus récente de sa note.

## 6. Mesure et vérification prévues

Entre deux coffres de test : envoyer, recevoir, puis vérifier que les notes et images sont identiques à l'octet, que les images s'affichent, qu'aucun vecteur n'est recalculé pour un travail reçu, que recevoir deux fois le même paquet n'écrit rien la deuxième fois, et que les paquets piégés de la section 4 sont refusés. Taille et durée pour 1, 20 et 350 travaux.

## 7. Mesures (2026-12-05, copie d'un coffre d'essai de 357 notes, sans image ni vecteur)

| Travaux | Paquet | Écriture | Résumé avant réception | Réception |
|---|---|---|---|---|
| 20 | 2,8 Mo | 1 s ou moins | 0,5 s | 19 s |
| 357 | 22,4 Mo (71 Mo avant compression) | 4 s | 5 s | 48 s, 10 873 valeurs d'extraction ancrées, 7 écartées |

La fenêtre reste réactive pendant la réception (plus long blocage : 0,3 s). La première mesure se figeait sans fin : la recherche d'une citation coûtait le carré de la longueur de la note (106 s pour 1,6 million de caractères). Corrigé dans `quoteMatch.ts` (ce défaut touchait aussi le ré-ancrage après la modification d'une note).
