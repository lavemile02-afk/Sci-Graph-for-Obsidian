# Spécification du format de Sci-Graph, version 1 (`schema_version` 4)

- **Statut** : **acceptée par Émile le 2026-11-15**, avec les choix W1 à W8 tels que proposés et 500 itérations d'UMAP (rédigée le 2026-11-14, nuit de travail autonome). Le build n'est installé dans son vrai coffre qu'à la fin de la phase 3, après vérification ; jusque-là, la migration n'est testée que sur les coffres de test (SG-Test-Vault, SG-Check-Vault, SG-Other-Vault).
- **Portée** : ce qui change par rapport à `format-v0.md` (`schema_version` 3), qui reste la référence pour tout le reste (identifiants, assertions, œuvres, fantômes, épisodes, frontmatter, `catalogues/`).
- **Sources** : `PROTOCOL.md` v2, sections 5, 6 et 8 (« content-addressed caches », « binary vectors », « map positions, regions, names: cached and versioned », « new `schema_version` with migration ») ; réponses d'Émile du 2026-11-14 (caches de vecteurs dans `.sci-graph/`, partageables ; modèle téléchargé dans le dossier du plugin).
- **Conventions** : celles de `format-v0.md`. « doit » et « ne doit pas » sont des règles que les tests vérifient.

## 0. Choix proposés

| # | Choix proposé | Autre option | Section |
|---|---|---|---|
| W1 | Les vecteurs vont dans un dossier **partagé** `vectors/`, pas dans `cache/` : ils se recalculent sans réseau, mais coûtent des minutes et demandent le modèle ; un collègue qui reçoit le corpus ouvre la carte sans modèle ni calcul (réponse d'Émile : « partageables ») | `cache/vectors/`, non partagé | 2 |
| W2 | Clé d'un vecteur = SHA-256 de « clé du modèle + saut de ligne + texte », tronqué à 64 bits (16 chiffres hexadécimaux). Le modèle est dans la clé (`PROTOCOL.md` 5 : « model name and version are part of every cache key »). 64 bits : une collision a une chance sur ~10¹⁰ pour 100 000 textes | 128 bits (le double de place pour les clés) | 2.2 |
| W3 | Stockage **Int8**, une échelle Float32 par vecteur : 260 octets par vecteur de 256 dimensions contre 512 en Float16. Mesuré (corpus d'Émile) : Int8 garde 98,5 % des 10 plus proches voisins (cosinus), Float16 99,5 % ; erreur de cosinus au plus 0,005 contre 0,0001. La carte UMAP ne garde que 14 % des 10 plus proches : la perte de l'Int8 ne s'y voit pas, la moitié de la place si | Float16 (plus exact, deux fois plus gros : 39 Mo au lieu de 20 Mo pour le corpus d'Émile) | 2.3 |
| W4 | 256 fichiers par modèle (`00.bin` … `ff.bin`, par le premier octet de la clé) : une note changée réécrit quelques fichiers de ~80 Ko, pas un fichier de 20 Mo | Un fichier par vecteur (76 000 fichiers) ; un seul fichier | 2.3 |
| W5 | La carte (positions, régions, noms donnés par l'utilisateur) va dans un dossier **partagé** `map/` : UMAP n'est pas reproductible d'une machine à l'autre au bit près, et `PROTOCOL.md` 4 veut une carte stable, recalculée seulement sur commande ; les traits regroupés (« bundles ») se recalculent des positions et restent dans `cache/` | Tout dans `cache/` (la carte bougerait chez un collègue) | 3 |
| W6 | Positions et appartenances en **TSV** (une ligne par œuvre) : lisibles par un humain ou un LLM, différences lisibles sous Git | JSON en une ligne ; binaire | 3.2, 3.3 |
| W7 | Les noms donnés à la main par l'ancienne version (`region-names.json`, rattachés à l'arbre de sens) sont **repris** : chacun garde ses œuvres-ancres et passe à la région de la nouvelle carte qui en contient le plus (indice de Jaccard), au niveau le plus proche de son ancienne sorte ; l'ancien fichier est **renommé**, jamais supprimé | Les abandonner | 4 |
| W8 | Passages (niveau 1) : **300 mots** au plus pour potion (titre de l'œuvre et chemin de section devant), **60 mots** environ pour le modèle multilingue (chemin de section seul devant, sans le titre, pour qu'il lise presque tout le passage dans ses 128 jetons : sur SG-Test-Vault, 142 907 passages, médiane 115 jetons, 33,1 % encore au-delà de 128) ; paragraphes d'une même section réunis, tableaux et légendes à part, au moins 20 mots ; identifiant = SHA-256 du texte, 12 premiers chiffres hexadécimaux. Les 300 mots sont le découpage du prototype de la phase 0, sur lequel Émile a choisi `potion_b` ; les 60 mots, son choix du 2026-11-16 | 200 ou 500 mots (non mesuré : pas de jeu de questions) | 5 |

## 1. Versions

- `schema_version` passe à **4**. Les fichiers de `works/`, `ghosts/`, `entities/`, `episodes/`, `paths.json` ne changent **pas de contenu** : un lecteur de la version 4 lit la version 3 comme la 4 ; un fichier de version 3 n'est pas réécrit pour sa seule version, il prend le numéro 4 à sa prochaine écriture ordinaire.
- Les nouveaux fichiers (`vectors/`, `map/`) naissent en version 4.
- L'instantané (`cache/snapshot.jsonl.gz`) d'une autre version est ignoré (règle de `format-v0.md` 1.2) : la première ouverture en version 4 relit les notes une fois.
- Un plugin de version 3 qui ouvre un dossier en version 4 lit au mieux et ne réécrit jamais un fichier de version 4 (règle de `format-v0.md` 1.2) : la porte reste à sens unique.

## 2. `vectors/` (partagé, reconstructible sans réseau)

### 2.1 Disposition

```
vectors/<modèle>/model.json
vectors/<modèle>/00.bin … ff.bin
```

`<modèle>` est la clé du modèle en minuscules, sans `/`, révision comprise (8 premiers chiffres hexadécimaux du SHA-256 du fichier de poids, vérifié au téléchargement). Deux modèles :

| Modèle | Clé | Fichiers téléchargés (taille, hôte) | Licence |
|---|---|---|---|
| `potion-base-8M` (par défaut) | `potion-base-8m-f65d0f32` | `model.safetensors` (30,2 Mo), `tokenizer.json` (0,7 Mo), de huggingface.co (`minishlab/potion-base-8M`, révision `bf8b0566`) | MIT |
| `paraphrase-multilingual-MiniLM-L12-v2`, Int8 (facultatif, « multilingue ») | `minilm-l12-int8-66fc00f5` | `model_quantized.onnx` (118,3 Mo) et `tokenizer.json` (17,1 Mo) de huggingface.co (`Xenova/paraphrase-multilingual-MiniLM-L12-v2`, révision `2c4055b1`) ; `ort-wasm-simd-threaded.wasm` (14,8 Mo), le moteur d'ONNX Runtime Web 1.31.1, de cdn.jsdelivr.net | Apache-2.0 ; le moteur : MIT |

Chaque fichier est vérifié (taille et SHA-256) et refusé s'il diffère. Le modèle multilingue tourne dans 2 à 4 travailleurs (WASM, un fil chacun) ; son code JavaScript est dans `main.js` comme texte du travailleur, son `.wasm` ne l'est pas. Chaque modèle a son propre dossier ; changer de modèle n'efface rien.

### 2.2 `model.json`

```json
{
	"schema_version": 4,
	"model": "potion-base-8M",
	"revision": "3f2a9c1e",
	"dims": 256,
	"storage": "int8",
	"key": "sha256-64"
}
```

Un dossier dont `dims` ou `storage` ne correspond pas au modèle chargé est ignoré (jamais réécrit) et signalé dans la console.

### 2.3 Fichiers `00.bin` … `ff.bin`

Le fichier `xy.bin` contient les vecteurs dont la clé (2.1, W2) commence par l'octet `xy`. Petit-boutiste, sans en-tête autre que :

| Octets | Contenu |
|---|---|
| 0–3 | `SGV1` (ASCII) |
| 4–7 | nombre de vecteurs `n` (uint32) |
| 8–11 | dimensions `d` (uint32) |
| puis `n` fois | clé (8 octets), échelle (float32), `d` composantes (int8) |

- Composante réelle = int8 × échelle ; le vecteur reconstruit est ramené à la longueur 1.
- Les enregistrements sont **triés par clé** : la lecture se fait par recherche dichotomique, l'écriture fusionne.
- Écriture atomique (`format-v0.md` 1.1), d'un fichier à la fois, au repos ou à la fin d'un calcul.
- **Nettoyage** : un vecteur qu'aucun texte actuel ne demande est retiré à la réécriture de son fichier, mais pas avant qu'un calcul complet ait eu lieu dans la session (sinon une note fermée ou déplacée perdrait le sien).

### 2.4 Quels textes

| Texte | Forme exacte du texte haché | Pour |
|---|---|---|
| Passage d'une note (5), potion | `<titre de l'œuvre>. <chemin de section>: <texte du passage>` | recherche, vecteur de l'œuvre |
| Passage d'une note (5), modèle multilingue | `<chemin de section>: <texte du passage>` (le texte seul sans chemin) | recherche, vecteur de l'œuvre |
| Œuvre sans passage | `<titre>. <résumé>` (le résumé s'il est connu, sinon le titre seul ; le modèle multilingue n'en lit que les 128 premiers jetons) | vecteur de l'œuvre |

Le **vecteur d'une œuvre** n'est pas stocké : c'est la moyenne, ramenée à la longueur 1, des vecteurs de ses passages de texte (sans tableaux ni légendes ; s'il n'y en a pas, tous ses passages) ; sans passage, le vecteur de « titre. résumé » (variante (b) de la phase 0, choisie par Émile le 2026-11-14).

## 3. `map/` (partagé)

### 3.1 `map/map.json`

```json
{
	"schema_version": 4,
	"model": "potion-base-8m-3f2a9c1e",
	"vector": "passages-mean",
	"umap": {"neighbors": 15, "min_dist": 0.05, "metric": "cosine", "seed": 42, "epochs": 500},
	"computed": "2026-11-14T23:04:09Z",
	"works": 31745,
	"levels": 3
}
```

`model` est la clé du modèle (2.1) dont la carte est faite. Les mises à jour de la carte (le bouton « Update the map », le placement après « Compute the vectors ») prennent **ce modèle**, pas le réglage : si des vecteurs manquent et que le modèle n'est pas installé, son téléchargement est proposé (fenêtre d'accord). « Recompute the map » prend le modèle du réglage « Model for the map ». Un collègue qui reçoit `vectors/<modèle>/` et `map/` voit la carte sans calcul ni téléchargement, quel que soit le modèle.

### 3.2 `map/positions.tsv`

Une ligne d'en-tête `id	x	y`, puis une ligne par œuvre placée : identifiant, puis x et y avec 4 décimales. Une œuvre arrivée après le calcul est placée parmi ses plus proches voisins (moyenne pondérée de leurs places, `PROTOCOL.md` 4) et ajoutée au fichier ; elle ne déplace aucune autre œuvre. Une œuvre fusionnée (`same-as`) garde la place de sa cible.

Un recalcul **part de la carte précédente** quand elle est du même modèle (`map.json`) : UMAP démarre des anciennes places (une œuvre nouvelle parmi ses voisins), en 200 époques et avec un pas dix fois plus petit (`epochs` de `map.json` le dit), puis le résultat est tourné, mis à l'échelle et déplacé pour se superposer au mieux à l'ancien (sans miroir). La première carte, ou une carte d'un autre modèle, part d'un tirage au hasard (500 époques) ; une carte dont plus de la moitié des œuvres sont nouvelles aussi, mais reste alignée sur l'ancienne.

Les œuvres de la carte sont celles du graphe, moins celles dont le `document-type` affiché (v0, 5.1) est un type qui n'est pas une publication : `peer-review`, `erratum`, `retraction`, `paratext`, `editorial`, `letter`, `libguides`, `grant`, `supplementary-materials` (liste unique dans `src/core/vocabulary.ts`).
Une œuvre sans type reste sur la carte, sauf si son titre ne nomme pas une publication (« Reply on RC1 », « Comment on egusphere-… », « Review of … » suivi d'un identifiant de prépublication, « Referee… », ou un titre entier comme « Preface », « References » ou « Index » ; règle unique dans `src/core/vocabulary.ts`) ; le graphe lui-même ne change pas. La commande « Get the document types and topics of the works » demande ces deux champs à OpenAlex, 50 œuvres par requête.

### 3.3 `map/regions.tsv` et `map/regions.json`

- `regions.tsv` : en-tête `id	l0	l1	l2` (un niveau par colonne, du plus grossier au plus fin), puis une ligne par œuvre ; la valeur est le numéro de région du niveau, ou `-` (œuvre hors de toute région : région trop petite).
- `regions.json` : par niveau, la liste des régions : `{"n": 0, "works": 812, "x": 1.23, "y": -4.5, "name": "peatland · water table", "terms": ["peatland", "water table", "methane"]}` ; `name` est le nom automatique (c-TF-IDF, `PROTOCOL.md` 5).
- Les niveaux sont **emboîtés** : une région d'un niveau fin est entièrement dans une région du niveau au-dessus.

### 3.4 `map/names.json` (décisions de l'utilisateur)

```json
{
	"schema_version": 4,
	"names": [
		{"name": "Peat hydrology", "level": 1, "anchors": ["price-2003-hydrology-7365", "…"], "recorded": "2026-11-14T23:04:09Z", "from": "user"}
	]
}
```

- `anchors` : les 5 œuvres de la région les plus proches de son centre, au moment du renommage.
- Après un recalcul, chaque nom va à la région du même niveau dont les œuvres ont le plus grand indice de Jaccard avec la région d'avant (`PROTOCOL.md` 5) ; à défaut de l'ancienne région (fichier importé), à celle qui contient la majorité des ancres. Un nom qui ne trouve aucune région (Jaccard nul) est **gardé** dans le fichier et réapparaît si sa région revient.
- `from` : `user`, ou `v3` pour un nom repris de l'ancienne version (4).

### 3.5 `map/previous/`

Avant un recalcul (« Recompute the map »), `map.json`, `positions.tsv`, `regions.tsv`, `regions.json` et `names.json` (dont le recalcul met à jour les ancres) sont copiés dans `map/previous/` ; « Undo » les remet en place et vide `previous/`. Un seul niveau d'annulation. Une œuvre placée après le calcul de la carte (3.2) est ajoutée à `positions.tsv` et prend, dans `regions.tsv`, les régions de l'œuvre placée la plus proche par son vecteur.

### 3.6 `cache/bundles.bin`

Les traits regroupés des citations (`PROTOCOL.md` 4), calculés des positions dans un travailleur : reconstructibles, non partagés. Les traits sont **rangés par priorité** (les plus importants d'abord, pour que la carte en montre davantage à mesure qu'on zoome) et comprennent les liens dessinés mais jamais comptés (10). En-tête `SGB2` (un fichier `SGB1` est refait), puis la clé des positions (SHA-256 tronqué des positions en Float32, dans l'ordre des œuvres), puis les polylignes quantifiées sur 16 bits. Ignoré dès que la clé ne correspond plus. Avant un recalcul, le fichier est copié en `cache/bundles.previous.bin`, que « Undo » (3.5) remet en place. Les polylignes sont lissées à la lecture, pour l'affichage seulement : le fichier et sa clé n'en dépendent pas.

### 3.7 `map/texts.tsv` (accepté par Émile le 2026-11-29)

Pour qu'une œuvre sans passage dont le texte s'est enrichi (un résumé trouvé après coup) quitte la place que lui donnait son titre. En-tête `id	key`, puis une ligne par œuvre placée sans passage : identifiant, et clé (2.1, W2) du texte « titre. résumé » (2.4) dont le vecteur a servi à la placer.

- Écrit à chaque calcul de la carte et à chaque placement ; copié dans `map/previous/` et remis par « Undo » avec le reste (3.5).
- À la mise à jour de la carte, une œuvre dont la clé actuelle diffère est replacée parmi ses plus proches voisines (3.2), sans déplacer les autres.
- Une carte sans ce fichier : il est écrit à la première mise à jour avec les clés du moment ; une œuvre enrichie avant cela garde sa place jusqu'à un recalcul.
- La limite des placements en une fois (2 000 œuvres) s'applique : au-delà, il faut un recalcul.
- Dans `map/`, partagé : un collègue qui reçoit la carte garde l'information.

## 4. Migration de la version 3 à la version 4

Faite à l'ouverture, une seule fois, sur un dossier dont `paths.json` est en version 3 ou moins (après les migrations de `format-v0.md` 1.2) :

1. **`region-names.json`** (s'il existe) : chaque entrée `{name, kind, anchors}` devient une entrée de `map/names.json` avec `from: "v3"`, ses ancres, et le niveau `0` pour `domain`, `1` pour `group`, `2` pour `leaf`. Le fichier est ensuite **renommé** `region-names.v3.json` (jamais supprimé).
2. **`cache/meaning/`** (l'ancienne carte de sens, son arbre et ses vecteurs LSA) est supprimé : `cache/` peut l'être à tout moment (`format-v0.md` 9.4) et ce contenu ne sert plus à rien.
3. `paths.json` est réécrit en version 4 : c'est le témoin que la migration a eu lieu. Les autres fichiers gardent leur version jusqu'à leur prochaine écriture (1).
4. Rien n'est demandé au réseau ; les notes ne sont pas modifiées ; aucun fichier hors de `.sci-graph/` n'est touché.

Une migration interrompue reprend à l'ouverture suivante : chaque pas vérifie son propre état (fichier déjà renommé, dossier déjà absent).

## 5. Passages (niveau 1, `PROTOCOL.md` 6)

- Découpage par la structure Markdown : titres (chemin de section « Methods > Study site »), paragraphes ; tableaux et légendes de figures à part ; sections de références, remerciements, financement, conflits d'intérêts, contributions, disponibilité des données, annexes, abréviations **exclues** (y compris leurs équivalents français).
- Paragraphes d'une même section réunis jusqu'à 300 mots pour potion, 60 pour le modèle multilingue (W8) ; un paragraphe plus long est coupé ; un passage de moins de 20 mots est laissé de côté.
- Identifiant = 12 premiers chiffres hexadécimaux du SHA-256 du texte du passage ; ancre = `TextQuoteSelector` (`format-v0.md` 4.5) du début du passage.
- La liste des passages se recalcule des notes : une par modèle, `cache/passages/<modèle>.jsonl.gz` (une ligne par passage : `id`, `work`, `section`, `kind`, `words`, `exact`, `prefix`), reconstructible, non partagée. Elle n'est écrite qu'une fois les œuvres **placées** (après le placement des nouvelles œuvres, ou après le recalcul de la carte) : une note y figure à jour seulement quand ses vecteurs sont calculés et son œuvre placée ; une mise à jour qui échoue ou est annulée laisse la liste d'avant, et la note changée est retrouvée la fois suivante. L'ancien `cache/passages.jsonl.gz` n'est plus lu. Les fichiers pour les agents (`index/passages.jsonl`) viennent en phase 5.

## 6. Ce qui ne change pas

Les modèles téléchargés (`potion-base-8M`, ~31 Mo ; le modèle multilingue facultatif, ~150 Mo avec le moteur) ne sont **pas** dans `.sci-graph/` : ils vont dans le dossier du plugin (`.obsidian/plugins/sci-graph/models/potion-base-8M/`, `…/models/paraphrase-multilingual-MiniLM-L12-v2/`), après l'accord de l'utilisateur ; le multilingue par un bouton des réglages, ou quand une mise à jour d'une carte faite avec lui en a besoin. `catalogues/` reçoit les réponses de Semantic Scholar sous la même forme que celles d'OpenAlex et de Crossref (nouvelle source `semantic-scholar` au vocabulaire, ajout seulement).

## 7. Disposition (version 4)

```
.sci-graph/
  README.md
  vocab/keys.json, relations.json, sources.json
  works/<id>.json
  ghosts/0.json … f.json
  entities/persons.json, venues.json, concepts.json, keywords.json
  episodes/<id>.json
  episodes/inbox/<nom>.json, <nom>.refused.json
  paths.json
  vectors/<modèle>/model.json, 00.bin … ff.bin        (nouveau, partagé)
  map/map.json, positions.tsv, regions.tsv, regions.json, names.json, texts.tsv, previous/   (nouveau, partagé)
  index/…
  catalogues/…
  cache/snapshot.jsonl.gz, passages/<modèle>.jsonl.gz, bundles.bin, positions.json, …
  region-names.v3.json                                  (repris par la migration, gardé)
  imports/<id>.json                                     (proposition, section 8 ; partagé)
  reading-list.json                                     (section 11 ; partagé)
```

Partage (`format-v0.md` 9.6, complété) : `vectors/` et `map/` se partagent avec le corpus. Le README du plugin dit que, dans un coffre synchronisé par Git, `vectors/` grossit l'historique (~20 Mo pour 75 000 textes).

## 8. Importation d'un fichier de bibliographie

**Statut** : proposition du 2026-11-21 (phase 4, lot C), **acceptée par le propriétaire le 2026-11-21** (source `import`, dossier `imports/`). Rien de ce qui existe ne change de forme : une source s'ajoute au vocabulaire, un champ facultatif aux épisodes, un dossier à `.sci-graph/`. Pas de nouveau `schema_version`.

La commande « Import a bibliography file… » lit un fichier RIS (`.ris`), BibTeX ou BibLaTeX (`.bib`) ou CSL-JSON (`.json`) exporté de Zotero, de ResearchRabbit ou d'un autre gestionnaire, choisi dans le coffre ou, sur ordinateur, hors du coffre par la fenêtre du système. Aucune note ni aucun frontmatter n'est écrit ; rien n'est demandé au réseau.

### 8.1 Source `import`

- Nouvelle source **`import`** (« Bibliography file », `experimental`), ajoutée au vocabulaire de base (ajout seulement, 5 de `format-v0.md`).
- Pourquoi pas `bibliography` : cette source désigne les bibliographies des notes, **relues** à chaque lecture (épisode réservé `ep-reading-bibliography`, sans fichier, assertions non gardées dans `works/` ni `ghosts/`). Ce qu'apporte un fichier importé ne se relit pas des notes : sous `bibliography`, il disparaîtrait à la lecture suivante, et la revue par épisode (qui demande une source) ne le verrait pas. Un fichier exporté de Zotero n'en a pas d'autre que lui-même.
- Ordre d'affichage (3.4 de `format-v0.md`) : au rang de `bibliography`, après les catalogues et avant `local-estimate` : c'est une liste d'œuvres, pas un catalogue.
- Statut à l'arrivée : `suggested`, sauf si le réglage « Trust » de la source (« Bibliography files », inactif par défaut) est actif. Les assertions `import` ne se recalculent pas : elles vont dans `works/<id>.json` ou au magasin `ghosts/` (4 et 4 bis), comme celles d'un agent.

### 8.2 Un épisode par lecture du fichier

- Épisode de `kind` **`import-bibliography-file`**, `source` `import`, revu comme celui d'un catalogue (« Accept all », « Reject all », échantillon, « Undo », « Restore »).
- Champ facultatif nouveau **`import`** : `{"file", "collection", "new", "changed", "unchanged", "removed", "matched", "created", "proposed"}`, ce que la lecture a trouvé dans le fichier, par entrée. Absent de tout autre épisode.
- `additions` : les assertions et identifiants externes ajoutés, et `{"kind": "work"}` pour chaque fiche fantôme créée.
- Ce qui est écrit sur une œuvre : les clés CSL de l'entrée (`type`, `title`, `author`, `issued`, `container-title`, `volume`, `issue`, `page`, `publisher`, `DOI`, `ISBN`, `URL`, `language`, `abstract`), sauf une valeur déjà affichée pour l'œuvre ; les identifiants externes `doi` et `isbn` qu'elle n'a pas déjà ; une assertion `about` vers `keyword:<id>` par mot-clé. Les règles 3.5 s'appliquent (doublons, refus). Les relations `authored-by` et `published-in` ne sont pas écrites.

### 8.3 Reconnaître l'œuvre d'une entrée

Dans cet ordre, avec les règles et seuils existants (`src/ingest/matching.ts`, `matchEntry`, celles des bibliographies des notes) :

1. le DOI (normalisé, 2.2 de `format-v0.md`) ;
2. premier auteur, année et titre (part des mots du titre d'au moins 0,6, `MIN_TITLE_OVERLAP`) parmi les notes ; parmi les fiches fantômes, le même titre (ou un titre semblable à 0,9 dans les deux sens, s'il est seul) ;
3. pour une entrée ou une œuvre sans auteur ou sans année : le titre identique après `norm` (2.1), et la même année, sans premier auteur différent.

Un rapprochement incertain **n'est pas fait** : plusieurs candidats, un titre seul sans année commune, ou le même titre avec une autre année, font une **proposition**, gardée dans `imports/` (8.4) et montrée dans la revue de l'épisode (« Decide N proposals ») : l'utilisateur choisit l'œuvre, ou une nouvelle fiche fantôme. Une entrée qu'aucune règle ne reconnaît devient une fiche fantôme (identifiant de 2.1, `born_in` l'épisode).

### 8.4 `imports/<id>.json` (partagé)

Ce que l'importation retient du fichier : il ne se recalcule pas (le fichier peut changer ou disparaître), et se partage avec le corpus comme `episodes/`.

```json
{
	"schema_version": 4,
	"id": "my-library-3fa2",
	"file": "Bibliography/My library.ris",
	"format": "ris",
	"collection": "My library",
	"episodes": ["ep-2026-11-21-import-k7m2"],
	"read": "2026-11-21T10:00:00Z",
	"entries": {
		"doi:10.1046/j.1365-2745.2003.00748.x": {"hash": "9f2c51a0b3d4e6f7", "title": "Hydrological studies on blanket peat…", "work": "holden-2003-hydrological-1c2d", "match": "doi", "episode": "ep-2026-11-21-import-k7m2"},
		"hash:5b0e…": {"hash": "5b0e…", "title": "Hydraulic conductivity of peats", "work": null, "match": "proposal", "episode": "ep-…", "candidates": ["boelter-1965-hydraulic-08d1"], "record": {"type": "article-journal", "title": "Hydraulic conductivity of peats", "…": "…"}}
	}
}
```

- `id` : `nameId` du nom du fichier sans extension (40 caractères au plus), puis l'empreinte FNV de 2.1 du chemin. `file` : chemin dans le coffre, ou chemin complet hors du coffre ; c'est par lui qu'une nouvelle lecture retrouve sa mémoire.
- Clé stable d'une entrée, la première qui existe : `zotero:<clé de l'élément>` (CSL-JSON de Zotero), `cite:<clé de citation>` (BibTeX, `ID` de RIS, `id` de CSL-JSON), `doi:<DOI>`, sinon `hash:<empreinte du contenu>`. Deux entrées de même clé dans un fichier : `#2`, `#3`, dans l'ordre du fichier.
- `hash` : SHA-256 du contenu normalisé de l'entrée (sans ses clés), 16 premiers chiffres hexadécimaux.
- `match` : `doi`, `isbn`, `author-year-title`, `same-ghost`, `title-year`, `new` (fiche créée), `proposal` (en attente), `chosen` (choisie par l'utilisateur). `candidates` et `record` (l'entrée normalisée) n'existent que tant qu'une proposition attend.
- `removed` : la date de la lecture qui ne l'a plus trouvée. L'entrée est **signalée, jamais supprimée**, et ce qu'elle a apporté reste.

### 8.5 Relire le même fichier

- Seules les entrées **nouvelles** (clé inconnue, ou venue d'un épisode annulé) et **modifiées** (autre `hash`) sont traitées ; les inchangées ne le sont pas, les disparues sont comptées (`removed`). L'épisode le dit dans `import`.
- Une entrée modifiée reste sur son œuvre (sa clé dit que c'est la même entrée) ; une valeur qu'une lecture précédente du **même fichier** disait autrement passe à `superseded` (3.3 : la source a corrigé), et revient si le nouvel épisode est annulé.
- Rien de nouveau ni de disparu : pas d'épisode.

### 8.6 Collection

Les entrées d'un fichier forment une **collection** nommée (par défaut le nom du fichier, modifiable dans l'aperçu) : les œuvres de ses entrées encore présentes, hors épisodes annulés. Un groupe de couleur du graphe la colore par la requête **`collection:<nom>`**, fiches fantômes comprises (les autres requêtes ne voient que les notes). Une fiche fantôme qu'aucune note ne cite reste soumise au filtre du graphe « citations minimales » (1 par défaut).

### 8.7 Changements de comportement qui l'accompagnent

- L'identité gardée d'une fiche fantôme (4 bis.1) ne prend que des assertions qui **comptent** : une valeur rejetée, relue comme celle d'une bibliographie, compterait de nouveau.
- Annuler un épisode retire aussi une fiche qu'il a créée (`born_in`) quand il ne lui reste que ce que son identité redonne ; « Restore » la recrée sous le même identifiant.

## 9. Source `semanticscholar`

**Statut** : proposition du 2026-11-21 (phase 4), **acceptée par le propriétaire le 2026-11-21**. Rien de ce qui existe ne change de forme : une source s'ajoute au vocabulaire, une clé à l'état des catalogues. Pas de nouveau `schema_version`.

- **Source** : nouvelle source **`semanticscholar`** (« Semantic Scholar », `experimental`), ajoutée au vocabulaire de base (ajout seulement, 5 de `format-v0.md`), avec son réglage « Trust » (inactif par défaut). Comme `openalex` et `crossref`, c'est un catalogue : ses réponses sont des épisodes (`kind` `abstracts-semantic-scholar`), gardées dans `catalogues/`, et ses assertions se recalculent (elles vont au cliché `cache/snapshot.jsonl.gz`, non à `works/` ni `ghosts/`, sauf décision de l'utilisateur).
- **Ce qu'un enregistrement contient** : `{"source": "semanticscholar", "doi": "<DOI de l'œuvre>", "values": {"abstract": "…"}}`. Il est clé par le DOI que l'œuvre a déjà ; aucun identifiant n'est écrit ni inventé, et seule la valeur `abstract` est posée. Ordre d'affichage : après OpenAlex (rang 3), comme les autres catalogues pour les clés bibliographiques.
- **Requête** : `POST https://api.semanticscholar.org/graph/v1/paper/batch?fields=externalIds,abstract`, corps `{"ids": ["DOI:<doi>", …]}`, 500 identifiants au plus, sans clé d'API (débit public, partagé), 2 s au moins entre deux requêtes. Sur 429 ou 5xx : attente de 30 s, doublée jusqu'à 5 min, 6 essais au plus, puis l'action s'arrête proprement (ce qui est venu est gardé, la suivante reprend). Seuls des DOI sont envoyés.
- **Clé d'état** : `s2AbstractsAt` dans `catalogues/state.json`, DOI → date où son résumé a été demandé, répondu ou non, écrite seulement une fois les enregistrements gardés (comme `abstractsAt`, qui est par identifiant OpenAlex).
- **Cascade des résumés** (`PROTOCOL.md` 7) : OpenAlex (`abstractsAt`), puis Semantic Scholar, puis Crossref (« Complete the metadata »). Semantic Scholar ne demande que les œuvres à DOI, sans résumé affiché, dont OpenAlex a déjà été interrogé (ou qui n'ont pas d'identifiant OpenAlex) et qu'il n'a pas encore été : les notes d'abord, puis les fiches fantômes. Jamais lancée d'elle-même : commande « Get the abstracts from Semantic Scholar ».
- **Attribution** (licence de l'API) : « Data from Semantic Scholar (semanticscholar.org) » dans le README ; « Abstracts from Semantic Scholar » dans la fenêtre et l'avis de la commande.
- **Export du corpus** : les résumés des catalogues (`openalex`, `crossref`, `semanticscholar`) ne sont pas exportés par défaut (case « Include the abstracts from catalogues » dans la fenêtre d'export) ; les vecteurs et la carte le sont inchangés. Les copies de `works/`, `ghosts/`, `cache/snapshot.jsonl.gz` et `catalogues/` perdent la valeur `abstract` de ces seules sources ; `abstractsAt` et `s2AbstractsAt` sont retirés de la copie de l'état, pour que le destinataire puisse les redemander. `EXPORT.txt` dit si des résumés ont été laissés de côté.
## 10. Listes de références des œuvres citantes

**Statut** : format accepté par Émile le 2026-11-29. La lecture et la demande sont codées : la liste des citants (« List the works citing the literature notes ») les rapporte sans requête de plus, et la commande « Get the reference lists of the citing works » les demande pour les citants listés auparavant.

Les références des œuvres qui citent les notes servent à **dessiner** des liens sur la carte (vers les œuvres fantômes qu'elle montre, et entre œuvres citantes), **jamais à compter** : aucune assertion `cites`, « cited by » et la taille des points ne changent pas, aucun point n'est ajouté.

- Dossier `catalogues/citing-references/`, partagé avec le corpus ; un fichier `<épisode>.jsonl.gz` par demande.
- Une ligne par œuvre citante demandée : `{"id": "W…", "refs": ["W…", …]}`, en identifiants OpenAlex (ils sont rapprochés des œuvres à la lecture) ; `"refs": null` quand OpenAlex n'a pas répondu pour elle, pour ne pas la redemander.
- **Toutes** les références sont gardées, y compris celles d'œuvres inconnues du coffre : une fiche fantôme créée plus tard reçoit ses liens sans nouvelle demande.
- Les fichiers sont lus dans l'ordre de leurs noms ; la ligne d'un fichier plus récent remplace la précédente.
- L'épisode garde la trace de la demande, sans ajout aux œuvres. La demande n'est faite que sur un clic (`PROTOCOL.md` 7).

## 11. Liste de lecture

**Statut** : proposition du 2026-11-29, **acceptée par Émile le 2026-11-29** ; pas encore codée. Un fichier s'ajoute à `.sci-graph/` et une propriété à la note exportée : pas de nouveau `schema_version`.

La liste de lecture (« quoi télécharger ensuite ») classe les œuvres sans note liées aux notes. Elle se recalcule du graphe : ni son contenu ni son score ne sont gardés. Seuls les retraits le sont.

### 11.1 `reading-list.json` (décisions de l'utilisateur)

```json
{
	"schema_version": 4,
	"removed": [
		{"id": "clymo-1970-growth-3f2a", "recorded": "2026-11-29T15:04:09Z"}
	]
}
```

- `id` : identifiant de l'œuvre retirée ; `recorded` : date du retrait. Aucune raison n'est demandée ni gardée. Une œuvre y figure au plus une fois.
- Le fichier est durable (ni cache ni dérivé), partagé avec le corpus et copié par son export. Il n'existe qu'à partir du premier retrait. Règles communes de `format-v0.md` 1 : écriture atomique, champs inconnus conservés, un fichier d'une version plus récente ou illisible n'est jamais réécrit.
- Un retrait **ne cache l'œuvre que de la liste de lecture** : elle reste sur le graphe, sur la carte et dans la recherche, et rien n'est écrit dans ses assertions.
- Œuvre fusionnée (`same-as`, v0 4.6) : le renvoi est suivi à la lecture, le retrait vaut pour l'œuvre cible ; le fichier n'est pas réécrit pour cela. Défaire la fusion rend le retrait à l'identifiant d'origine seul.
- **Remettre** (« Put back ») supprime toutes les entrées dont l'identifiant, renvois suivis, désigne l'œuvre.
- Une entrée dont l'œuvre est absente du graphe (plus citée, épisode annulé) ou a maintenant une note est gardée : le retrait vaut de nouveau si l'œuvre revient dans la liste.
- **Identifiant stable** : retirer une fiche fantôme l'inscrit au magasin `ghosts/` avec son `identity` et `pinned` (v0, 4 bis.1), sans quoi son identifiant pourrait changer à une relecture (v0, 4 bis.2). `pinned` veut donc dire : un choix de l'utilisateur vise cette fiche (un lien, ou un retrait). « Put back » ne l'enlève pas.

### 11.2 La note exportée

« Export as a note » crée une note ordinaire (`Reading list AAAA-MM-JJ.md`, jamais écrasée) qui porte dans son frontmatter :

```yaml
sci-graph: reading-list
```

- Une note qui porte cette propriété avec cette valeur **n'est jamais une publication**, quel que soit le réglage des notes de la littérature (vide, dossier ou requête) : pas d'œuvre, pas de point, pas de lien ni de citation comptés. Cela vaut aussi quand le cache d'Obsidian ne l'a pas encore lue.
- Sci-Graph n'écrit la propriété que sur les notes qu'il crée ainsi et ne les relit pas ensuite : leur contenu (un tableau) n'est pas un format. Retirer la propriété à la main rend la note ordinaire.
