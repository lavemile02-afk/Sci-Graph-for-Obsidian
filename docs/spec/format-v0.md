# Spécification du format de Sci-Graph, version 0

- **Statut** : acceptée par Émile le 2026-11-05, puis changée à sa demande : les fiches fantômes quittent `works/` pour un magasin et un instantané (`schema_version` 2, 2026-11-05 ; sections 4 et 4 bis) ; `works/` et `episodes/` ne gardent que ce qui ne se recalcule pas (`schema_version` 3, 2026-11-08, décision 37 ; sections 1.2, 2.3, 4, 4 bis et 6) ; complétée avec son accord le 2026-11-10, sans nouveau `schema_version` puisque seuls `cache/` (reconstructible, au contenu non public) et le vocabulaire (où l'on ajoute librement) changent : réponses et état des catalogues, clé `cited-by-count` (sections 4 bis.3, 5.1, 9.4) ; changée à sa demande le 2026-11-10, sans nouveau `schema_version` puisque le contenu des fichiers ne change pas, seulement leur place : les réponses des catalogues quittent `cache/` pour un dossier durable, `catalogues/`, où l'ouverture déplace les fichiers existants (règle générale précisée : ne garder que ce qui ne se recalcule pas **sans réseau** ; sections 4, 4 bis, 4 bis.3, 5.1, 9.4, 9.6, 10). **Porte à sens unique** : tout changement demande son accord et un nouveau `schema_version`.
- **Date** : 2026-11-05.
- **Portée** : le dossier `.sci-graph/`, le frontmatter lu et écrit par le plugin, les identifiants, les ancres, les épisodes et l'export CSL-JSON.
- **Sources** : `PROTOCOL.md` (sections 2 et 5), ADR-0005 et ADR-0006 d'Epistem, `2026-10-28-correspondance-cles.md`, `2026-11-01-essais-obsidian.md` (E01 à E16).
- **Conventions** : les identifiants stockés sont en anglais, en minuscules, avec un trait d'union ; les noms repris de CSL gardent l'orthographe de la norme (`DOI`, `archive_location`). Les mots « doit » et « ne doit pas » sont des règles que les tests vérifient.

## 0. Points validés

Le protocole fixe les décisions ; les choix ci-dessous complètent ce qu'il laissait ouvert, et Émile les a acceptés le 2026-11-05. Chacun est repris dans sa section.

| # | Choix proposé | Autre option | Section |
|---|---|---|---|
| V2 | Le lien d'une entrée est une assertion `cites` ; une **proposition** sous le seuil n'en est pas une, car une assertion `suggested` compte partout (décision 15) et rien d'incertain ne doit compter comme lien | Une assertion avec un statut de plus, ce que la décision 14 ne prévoit pas | 4.3, 4.4 |
| V3 | Par défaut, `user` et `note` arrivent en `established`, toutes les autres sources en `suggested` | Tout en `suggested` | 3.3 |
| V4 | Une assertion rejetée bloque la même valeur venant de **toute** source, sauf `user` | Seulement la source rejetée | 3.5 |
| V5 | Empreinte de l'identifiant : FNV-1a sur 32 bits, repliée sur 16 bits (4 chiffres hexadécimaux). Choisie parce qu'elle est synchrone, sans dépendance, et sans enjeu de sécurité | SHA-256 tronqué (asynchrone dans Obsidian) | 2.1 |
| V6 | Dates d'enregistrement en UTC, à la seconde (`2026-11-12T15:04:09Z`), plutôt que l'heure locale à la minute de l'esquisse du protocole, pour ordonner sans ambiguïté des épisodes rapprochés ou venus d'un autre fuseau | Heure locale sans fuseau | 1.3 |
| V7 | Un agent ne peut pas créer d'œuvre en v0 : ses ajouts visent des identifiants connus, sauf les mots-clés (décision 33 : « known ids ») | Permettre des œuvres nouvelles | 7.3 |
| V8 | Annuler un épisode retire ses ajouts des fichiers d'œuvres et les conserve dans l'épisode, ce qui rend l'annulation elle-même réversible | Effacement définitif | 6.3 |
| V9 | Types `Loi` → `legislation`, `Règlement` → `regulation`, `Prépublication` → `article` | Autres types CSL | 8.3 |
| V11 | Tranché par Émile : une fiche fantôme n'a pas de fichier. Ce qui ne se recalcule pas est dans `ghosts/` (16 fichiers), le reste dans un instantané de `cache/` (décisions 12 et 21) | Un fichier par fantôme (mesuré : 33 306 fichiers) | 4 bis |
| V10 | `Auteurs` n'est découpé que s'il forme des paires « Nom, Initiales » ; sinon, la valeur reste une seule personne ou organisation et la note est signalée (mesuré sur 350 notes : 337 en paires, 5 à un seul nom, 2 vides, 6 signalées, dont des organisations et `R Core Team`) | Redemander les auteurs au catalogue | 8.3 |

**Écarts assumés avec Epistem** (rien n'est perdu ; Epistem appliquera ses règles aux statuts enregistrés) :

- une assertion `suggested` compte partout dans Sci-Graph (décision 15), alors qu'elle ne prouve rien dans Epistem (ADR-0005, règle 4) ;
- `statement` est facultatif (ADR-0005, règle 1 : obligatoire), parce que les relations bibliographiques se suffisent ;
- l'identifiant n'est pas écrit dans la note (décision 11), alors que l'ADR-0006 (point 6) prévoit un `id` ; `keywords` est une clé propre à Sci-Graph, à proposer à la spécification du coffre d'Epistem.

## 1. Règles communes aux fichiers

### 1.1 Encodage et écriture

- JSON en UTF-8 sans BOM, fins de ligne LF, indentation d'une tabulation, une fin de ligne finale, clés dans l'ordre de cette spécification, pour des différences lisibles sous Git.
- JSONL (`index/`) : un objet par ligne, sans indentation.
- Écriture **atomique** : fichier temporaire `<nom>.tmp-<4 caractères>` dans le même dossier, puis renommage. **Réessai** après 0,5 s puis 2 s ; un dernier échec est journalisé, jamais lancé.
- Lecture et écriture par `vault.adapter`, l'API Vault ne voyant pas les dossiers cachés.
- Les chemins de notes sont relatifs à la racine du coffre, avec `/`, extension comprise.

### 1.2 Versions

- Chaque fichier porte `schema_version` (entier, 3 pour cette version). Pour un JSONL, c'est la première ligne : `{"schema_version": 3, "kind": "works"}`.
- Version 1 : une œuvre sans note avait son fichier dans `works/`. À la lecture, un tel fichier passe au magasin pour ce qui ne se recalcule pas, puis il est retiré.
- Versions 1 et 2 : un fichier d'œuvre gardait toute sa bibliographie et ce que dit sa note. À la lecture, il est ramené à ce que garde la section 4, ses entrées reçoivent leur identifiant de la section 2.3 et ce qui les vise suit. Comme ces fichiers disent encore quelle entrée a fait quelle fiche, chaque fiche du magasin en reçoit son `identity`, et une fiche visée par un lien choisi par l'utilisateur est créée au magasin, `pinned`. Les épisodes de lecture sont retirés (6.1).
- L'instantané d'une autre version est ignoré : les notes sont relues.
- Un lecteur accepte les versions antérieures. Un écrivain écrit la version courante.
- Un fichier d'une version **plus récente** que le plugin est lu au mieux et **jamais réécrit**.
- Un champ inconnu est **conservé** à la réécriture.

### 1.3 Types de base

| Type | Forme | Exemple |
|---|---|---|
| `timestamp` | ISO 8601 en UTC, à la seconde | `2026-11-12T15:04:09Z` |
| `work-id` | section 2.1 | `price-2003-hydrology-7365` |
| `entity-ref` | `<sorte>:<id>` | `work:price-2003-hydrology-7365`, `topic:T10120`, `topic:subfields/2303`, `person:price-j-s`, `venue:journal-of-hydrology`, `keyword:water-table`, `concept:peatland`, `note:Notes/Idea.md` |
| `status` | `suggested`, `established`, `rejected`, `superseded` | |
| `source-id` | entrée du vocabulaire des sources (5.3) | `openalex` |
| `episode-id` | section 6.1 | `ep-2026-11-12-openalex-k7m2` |

## 2. Identifiants

### 2.1 Identifiant d'une œuvre

Calculé une fois, à la naissance de l'œuvre, puis **figé** : corriger un titre ou un auteur ne le change jamais. Il n'est jamais écrit dans la note.

```
<auteur>-<année>-<mot>-<empreinte>[-<n>]
```

Le résultat respecte `^[a-z0-9]+(-[a-z0-9]+)*$`.

**Normalisation** `norm(texte)`, dans cet ordre :

0. retrait des accents laissés seuls par la conversion d'un PDF (`¨ ´ ` ˆ ˇ ˘ ˙ ˚ ˛ ˜ ˝ ¸`) et du caractère de remplacement U+FFFD ; un de ces accents placé entre une lettre et une espace suivie d'une minuscule emporte l'espace (`Gu¨ nther` → `Gunther`) ;
1. décomposition Unicode NFKD, puis retrait des marques (`\p{M}`) ;
2. minuscules, indépendantes de la langue ;
3. remplacement de `ß` par `ss`, `æ` par `ae`, `œ` par `oe`, `ø` par `o`, `ł` par `l` ;
4. toute suite de caractères hors `\p{L}\p{N}` devient une espace ;
5. retrait des espaces aux extrémités.

**Parties** :

- **`<auteur>`** : le nom de famille du premier auteur (avec ses particules), ou le nom de l'organisation. `norm`, on garde `[a-z0-9 ]`, les espaces deviennent `-`, 24 caractères au plus, sans `-` final. Vide (pas d'auteur, ou écriture non latine) : `anon`.
- **`<année>`** : l'année sur quatre chiffres ; sinon `nd`.
- **`<mot>`** : le premier mot de `norm(titre)` qui, réduit à `[a-z0-9]`, a au moins 3 caractères, n'est pas uniquement fait de chiffres et n'est pas dans la liste de mots vides ci-dessous ; 24 caractères au plus. Aucun : `untitled`.
- **`<empreinte>`** : FNV-1a 32 bits sur les octets UTF-8 du texte de référence, repliée en `(h ^ (h >>> 16)) & 0xffff`, écrite en 4 chiffres hexadécimaux minuscules. Le texte de référence est `norm(titre)` ; sans titre, `norm` de l'entrée de bibliographie ; sinon `norm` du nom de la note.
- **`<n>`** : à la collision seulement, `-2`, `-3`, etc., la première forme libre.

**Mots vides** (liste figée pour cette version) :

```
a an and are as at be but by for from has have how in into is it its of on or that the
their this to using was were what when where which who why with within without
de des du la le les un une et en au aux dans par pour sur avec sans ou est sont ce cette
ces qui que quel quelle der die das und von mit fur ein eine el los las del y
```

**Vecteurs de test** (ils deviennent des tests de l'étape 1) :

| Auteur | Année | Titre | Identifiant |
|---|---|---|---|
| Price | 2003 | Hydrology and microclimate of a partly restored cutover bog, Quebec | `price-2003-hydrology-7365` |
| van den Brink | 1999 | The Effects of pesticides: a review | `van-den-brink-1999-effects-9677` |
| Žák | 2010 | Évolution de la tourbière | `zak-2010-evolution-c01c` |
| Payette | 2001 | Écologie des tourbières du Québec-Labrador | `payette-2001-ecologie-d81f` |
| International Peatland Society | 2020 | Strategy for responsible peatland management | `international-peatland-s-2020-strategy-cc15` |
| 李 | 2015 | 泥炭地的碳储量及其变化 | `anon-2015-untitled-8c41` |
| (aucun) | (aucune) | (aucun) | `anon-nd-untitled-1cd9` |

Mesure sur les 350 notes de `Documents/` : 349 identifiants distincts, une collision (réglée par `-2`), 49 caractères au plus.

### 2.2 Reconnaître une œuvre

Les identifiants externes servent d'abord à reconnaître, jamais d'identifiant. Ordre : DOI, ISBN, puis autres identifiants externes, puis premier auteur + année + titre. Sous le seuil, rien n'est relié : une proposition est faite (4.4).

| `scheme` | Valeur stockée |
|---|---|
| `doi` | sans préfixe `https://doi.org/` ni `doi:`, en minuscules |
| `isbn` | 13 chiffres, sans tiret ; un ISBN à 10 chiffres est converti |
| `issn` | `NNNN-NNNN`, avec `X` en majuscule comme dernier caractère s'il y en a un |
| `openalex` | `W2741809807` |
| `pmid`, `pmcid` | la valeur, `PMC` compris pour `pmcid` |

Un DOI abîmé par la conversion (coupé, suivi de `.pdf`, échappé `\(97\)`, `%3c`) qu'un catalogue ne connaît pas **n'est pas** un identifiant externe : l'entrée est traitée comme une entrée sans DOI.

### 2.3 Autres identifiants

- **Assertion** : `a-` + 6 caractères de `[a-z2-7]` au hasard, unique dans son fichier. Une assertion recalculée (sources `note`, `bibliography`, `local-estimate`) : `a-` + FNV-1a sur 32 bits de sa source, son prédicat, son objet, sa valeur après `norm` et son entrée. Le même énoncé a toujours le même identifiant.
- **Entrée de bibliographie** : `r-` + FNV-1a sur 32 bits de son texte (`exact`), les suites d'espaces réduites à une seule, en 8 chiffres hexadécimaux. Plusieurs entrées au même texte dans une note : `-2`, `-3`, dans l'ordre de la note. Le même texte donne le même identifiant à chaque lecture, ce qui permet de ne rien stocker pour une entrée sur laquelle rien n'a été décidé.
- **Personne** : `<nom>-<initiales>` (`price-j-s`), sinon `<nom>`, passés par `norm`. Deux personnes homonymes partagent le même identifiant tant qu'aucun identifiant externe ne les sépare ; une correction passe par `same-as`, ou par un suffixe `-2` à la création.
- **Revue** : `norm` du titre, avec des `-`. **Mot-clé** : `norm` du nom, avec des `-`. **Concept** : `norm` du nom de la note, avec des `-`.
- **Sujet** : l'identifiant de la taxonomie d'OpenAlex, sans préfixe d'URL (`T10120`, `subfields/2303`, `fields/23`, `domains/3`) ; le niveau (`domain`, `field`, `subfield`, `topic`) s'en déduit. Les sujets ne sont pas stockés dans `entities/` : la taxonomie est livrée avec le plugin.

## 3. Assertions

### 3.1 Forme

Chaque valeur ou relation est une assertion, dans `assertions` du fichier de l'œuvre concernée.

| Champ | Type | Obligatoire | Sens |
|---|---|---|---|
| `id` | chaîne | oui | 2.3 |
| `predicate` | chaîne | oui | une clé CSL (5.1) ou une relation (5.2) |
| `value` | chaîne, nombre ou liste de chaînes | un des deux | pour une clé |
| `object` | `entity-ref` | un des deux | pour une relation |
| `source` | `source-id` | oui | |
| `episode` | `episode-id` | oui | |
| `status` | `status` | oui | |
| `recorded` | `timestamp` | oui | |
| `score` | nombre entre 0 et 1 | non | |
| `statement` | chaîne | non | énoncé en langage naturel, compréhensible seul |
| `subject` | `entity-ref` | non | le sujet, si ce n'est pas l'œuvre du fichier (cas : `mentions` depuis une note) |
| `rank` | entier à partir de 1 | non | `authored-by` |
| `label` | chaîne | non | obligatoire pour `related-to` |
| `reference` | chaîne | non | `cites` : l'entrée de bibliographie (`r-12`) |
| `merged_from` | `work-id` | non | copie reçue lors d'une fusion (section 4.6) |

```json
{"id": "a-7k2mqx", "predicate": "title", "value": "Hydrology and microclimate…", "source": "openalex", "episode": "ep-2026-11-12-openalex-k7m2", "status": "suggested", "recorded": "2026-11-12T15:04:09Z"}
{"id": "a-9p1xrt", "predicate": "about", "object": "topic:T10120", "score": 0.71, "source": "local-estimate", "episode": "ep-2026-11-12-classify-a2b4", "status": "suggested", "recorded": "2026-11-12T15:10:00Z"}
```

### 3.2 Où une relation est rangée

Dans le fichier de son sujet, donc de l'œuvre citante pour `cites`. Une note ordinaire n'a pas de fichier : `mentions` est rangée dans le fichier de l'œuvre mentionnée, avec `subject: "note:<chemin>"`.

Métadonnées et relations coexistent : une lecture qui donne des auteurs écrit l'assertion `author` (la liste telle que la source la donne, pour l'affichage et le frontmatter) et une assertion `authored-by` par personne, avec son rang ; de même `container-title` et `published-in`. Elles portent le même épisode : annuler l'un annule l'autre. Une fiche fantôme n'a que les valeurs : ses personnes et sa revue se déduisent à la lecture, et ne sont pas dans `entities/`.

### 3.3 Statuts

- À l'arrivée : `suggested`, sauf si le réglage « Trust » de la source est actif : `established`. **Par défaut, Trust est actif pour `user` et `note`** (V3) ; aucune autre source.
- `suggested` **compte partout**, comme `established` (décision 15) ; l'interface montre le statut.
- « Accept » : `suggested` → `established`. Pour un mot-clé, ajoute aussi à la propriété `keywords` (section 8.5).
- `rejected` : gardé, ne compte nulle part, et bloque (3.5).
- Une valeur que l'utilisateur retape remplace sa propre valeur précédente, qui n'est pas gardée ; un champ vidé ou ramené à ce que disent les autres sources retire la sienne.
- `superseded` : ne compte nulle part. Seule la **même source** remplace sa propre valeur (un catalogue a corrigé) : l'ancienne passe à `superseded`. Ce qui se relit dans une note n'est pas gardé : ce que la note ne dit plus disparaît à la relecture, sauf si une décision porte dessus. Aucune source ne modifie ni ne supprime l'assertion d'une autre (décision 17).

### 3.4 Ordre d'affichage

Parmi les assertions qui comptent (`suggested`, `established`) pour un même prédicat à une valeur :

1. l'ordre des sources :
   `user` > `note` > catalogue > `bibliography` > `local-estimate` > `agent` ;
2. parmi les catalogues : `crossref` puis `openalex` pour les métadonnées bibliographiques ; `openalex` puis `crossref` pour les citations et la classification ;
3. à source égale : `established` avant `suggested`, puis `recorded` le plus récent, puis `id`. Pour ce qui se relit (`note`, `bibliography`, `local-estimate`), `recorded` n'intervient pas : l'heure d'une lecture ne doit pas choisir une valeur, et une relecture doit donner le même résultat.

Une source inconnue, venue du vocabulaire personnel, se place après `agent`. **Toutes** les valeurs restent visibles dans la fiche, avec leur source.

Choisir à la main une valeur d'une autre source crée une assertion `user` avec cette valeur : l'ordre ci-dessus suffit alors, et l'assertion d'origine ne change pas.

Pour un prédicat à plusieurs valeurs (`about`, `cites`, `authored-by`, `mentions`, `related-to`), toutes les assertions qui comptent sont gardées. Deux sources qui disent la même chose restent deux assertions ; l'interface les regroupe.

### 3.5 Doublons et refus

- Même `source`, `predicate` et `value` ou `object` (après `norm` pour une chaîne) qu'une assertion qui compte : rien n'est ajouté.
- Même `predicate` et `value` ou `object` qu'une assertion `rejected` : une source autre que `user` n'ajoute rien, et l'épisode le compte dans `counts.skipped_rejected` (V4). `user` peut revenir sur son refus.

## 4. Fichier d'une œuvre avec note : `works/<id>.json`

Seule une œuvre qui a une note a un fichier. Une œuvre sans note est une fiche fantôme (section 4 bis).

**Règle générale (décision 37, précisée le 2026-11-10) : `.sci-graph/` ne garde que ce qui ne se recalcule pas sans réseau.** On ne demande jamais deux fois la même information à un catalogue, et le graphe complet s'ouvre sans réseau une fois tout demandé : les réponses des catalogues sont donc gardées, dans `catalogues/` (9.4), et `cache/` ne garde que ce qui se recalcule sans réseau. Le fichier d'une œuvre garde :

- les décisions de l'utilisateur sur ses liens (lien choisi, rejeté, confirmé) ;
- ce que l'utilisateur a écrit ;
- les assertions acceptées ou rejetées, quelle que soit leur source ;
- les ajouts des agents, et les copies reçues d'une fusion (`merged_from`).

Ce que dit la note (ses métadonnées, ses identifiants externes), sa bibliographie, ses ancres, ce qu'en tire l'analyseur et les liens qui en découlent sont **recalculés** de la note et rangés dans l'instantané (4 bis.3). Les assertions des catalogues se recalculent de leurs réponses gardées (`catalogues/`), sans réseau. Une note qu'aucune décision n'a touchée a donc un fichier presque vide : il fixe son identifiant.

### 4.1 Champs

| Champ | Type | Sens |
|---|---|---|
| `schema_version` | entier | |
| `id` | `work-id` | identique au nom du fichier |
| `born_in` | `episode-id` | l'épisode qui a créé l'œuvre (6.1 pour une lecture) |
| `redirect` | `work-id` ou `null` | 4.6 |
| `note` | chemin | recopie de `paths.json`, qui fait foi (9.1) |
| `external_ids` | liste | 4.2 ; seulement ceux qui ne se relisent pas |
| `assertions` | liste | section 3 ; seulement celles que garde la règle ci-dessus |
| `references` | liste | 4.3 ; seulement les entrées visées par une assertion gardée |
| `user_text` | chaîne | le corps libre de l'utilisateur ; conservé au rattachement d'une note |

### 4.2 Identifiants externes

```json
{"scheme": "doi", "value": "10.1016/s0022-1694(03)00082-4", "source": "note", "episode": "ep-…", "status": "established", "recorded": "2026-11-12T15:04:09Z"}
```

Mêmes règles de statut et de refus qu'une assertion.

### 4.3 Entrées de bibliographie

Une entrée est un passage de la note. Elle **décrit le texte** ; le lien lui-même est une assertion `cites`, qui la vise par `reference`.

| Champ | Type | Sens |
|---|---|---|
| `id` | chaîne | `r-12` |
| `anchor` | ancre | section 4.5 |
| `parsed` | objet | ce que l'analyseur a trouvé, clés CSL, valeurs simples : `author`, `issued`, `title`, `container-title`, `volume`, `issue`, `page`, `DOI` ; un champ absent n'est pas écrit |
| `source` | `source-id` | `bibliography` |
| `episode` | `episode-id` | |
| `proposals` | liste | 4.4 ; absente si vide |
| `orphaned` | booléen | l'ancre ne se retrouve plus dans la note ; absent si faux |

Dans le fichier d'une œuvre, une entrée n'existe que si une assertion gardée la vise, et elle n'y porte que `id`, `anchor` et, le cas échéant, `orphaned` ; une entrée copiée par une fusion reste entière. Les autres champs reviennent de la note, par l'instantané ou une relecture.

La référence propre de la note (sa propriété `Citation`) n'est pas une entrée.

L'état du bouton de marge se déduit :

| État | Condition |
|---|---|
| `linked` | une assertion `cites` qui compte vise cette entrée, et son œuvre a une note |
| `ghost` | idem, et son œuvre est une fiche fantôme |
| `proposed` | aucune assertion, au moins une proposition |
| `unlinked` | ni l'une ni l'autre |

Corriger ou choisir une autre cible : l'ancienne assertion passe à `rejected`, une nouvelle est créée avec `source: "user"`.

### 4.4 Propositions

```json
{"target": "price-1996-hydrology-3c2e", "score": 0.72, "reasons": ["author", "year", "title 0.72"], "episode": "ep-…"}
```

Une proposition n'est **pas** une assertion : elle ne compte nulle part (V2). L'accepter crée l'assertion `cites` ; la refuser crée une assertion `cites` au statut `rejected`, avec `source: "user"`, pour qu'elle ne revienne pas.

Le même refus sert aux notes : **Not the same work** écrit dans le fichier de la note une assertion `same-as` vers la fiche fantôme, au statut `rejected`.

### 4.5 Ancres

Le format est le `TextQuoteSelector` de W3C Web Annotation, jamais un numéro de ligne.

```json
{"type": "TextQuoteSelector", "exact": "Price, J. S. (1996). Hydrology and microclimate…", "prefix": "…", "suffix": "…"}
```

- **Texte de référence** : le corps de la note, sans le frontmatter, avec CRLF ramené à LF.
- `exact` : le texte de l'entrée tel qu'il est écrit, Markdown compris ; si elle tient sur plusieurs lignes, les fins de ligne restent.
- `prefix`, `suffix` : les 32 points de code avant et après (moins en bord de texte).
- **Retrouver une ancre** : (1) toutes les occurrences de `exact` ; s'il y en a plusieurs, celle dont le contexte coïncide le plus ; (2) sinon, la même recherche, espaces réduites ; (3) sinon, `orphaned: true`. Une entrée visée par une décision est gardée ; les autres disparaissent. Une entrée n'est jamais rattachée à un texte seulement ressemblant.
- Une relecture (note reconvertie) reconnaît une entrée à son texte, espaces réduites : même texte, même identifiant (2.3), donc les décisions s'appliquent encore.

### 4.6 Fusion et renvoi

Deux identifiants qui désignent la même œuvre, `B` renvoyant à `A` :

- `B.redirect = "A"` ; dans `B`, une assertion `same-as` vers `work:A`, au statut `established` ;
- `A` reçoit une copie des assertions, des identifiants externes et des entrées de `B`, chacune avec `merged_from: "B"` ;
- **rien n'est supprimé** : le fichier de `B` reste ; ce qui vise `B` est résolu à la lecture ;
- **annuler** : retirer de `A` tout ce qui a `merged_from: "B"`, remettre `B.redirect` à `null`, passer la `same-as` à `rejected` ;
- une chaîne de renvois est suivie jusqu'au bout ; un cycle est une erreur journalisée, et l'œuvre reste lue sous son propre identifiant.

### 4.7 Exemple

```json
{
	"schema_version": 3,
	"id": "price-2003-hydrology-7365",
	"born_in": "ep-2026-11-12-note-p3q9",
	"redirect": null,
	"note": "Documents/Price et al., 2003.md",
	"external_ids": [],
	"assertions": [
		{"id": "a-c4d5e6f7", "predicate": "cites", "object": "work:price-1996-hydrology-3c2e", "reference": "r-5f1c07aa", "source": "bibliography", "episode": "ep-reading-bibliography", "status": "rejected", "recorded": "2026-11-12T15:04:09Z"},
		{"id": "a-7k2mqx", "predicate": "cites", "object": "work:price-1996-peat-91ab", "reference": "r-5f1c07aa", "source": "user", "episode": "ep-2026-11-12-user-p3q9", "status": "established", "recorded": "2026-11-12T15:04:09Z"}
	],
	"references": [
		{"id": "r-5f1c07aa", "anchor": {"type": "TextQuoteSelector", "exact": "Price, J. S. (1996). Hydrology and microclimate…", "prefix": "", "suffix": ""}}
	],
	"user_text": ""
}
```

Cette œuvre a une décision : l'utilisateur a rejeté le lien calculé pour une entrée et en a choisi un autre. Sans décision, `assertions` et `references` sont vides.

## 4 bis. Fiches fantômes

Une fiche fantôme est **une œuvre sans note**. Elle n'a pas de fichier. Ce qu'elle sait vient de deux endroits, que la lecture superpose :

| Quoi | Où | Se recalcule ? |
|---|---|---|
| Ce que disent les bibliographies | instantané de `cache/` | oui, des notes |
| Ce que disent les catalogues | leurs réponses, dans `catalogues/` ; recopié dans l'instantané | oui, de ces réponses, sans réseau |
| Ce que l'utilisateur a écrit ou décidé, les ajouts des agents, les liens | magasin `ghosts/` | non |

### 4 bis.1 Le magasin : `ghosts/0.json` … `ghosts/f.json`

Le fichier d'une fiche est le premier chiffre hexadécimal de l'empreinte de son identifiant (FNV-1a, 2.1) : modifier une fiche réécrit un seul petit fichier. Un fichier sans fiche n'existe pas ; un magasin neuf est vide.

```json
{
	"schema_version": 3,
	"shard": "a",
	"ghosts": {
		"clymo-1970-growth-3f2a": {
			"id": "clymo-1970-growth-3f2a",
			"born_in": "ep-reading-bibliography",
			"redirect": null,
			"external_ids": [],
			"assertions": [
				{"id": "a-user01", "predicate": "abstract", "value": "…", "source": "user", "episode": "ep-…", "status": "established", "recorded": "2026-11-12T15:04:09Z"}
			],
			"user_text": "…",
			"identity": {"author": ["Clymo, R. S."], "issued": 1970, "title": "The growth of Sphagnum"}
		}
	}
}
```

**Une assertion va au magasin** si elle ne peut pas être recalculée :

- sa source n'est ni `bibliography`, ni `openalex`, ni `crossref`, ni `local-estimate` : `user`, `agent`, et `note` pour une œuvre dont la note a été supprimée ;
- ou elle vient d'une entrée (`reference`) d'une note supprimée, qu'on ne peut plus relire ;
- ou quelqu'un a décidé à son sujet : son statut n'est plus celui que sa source donne à l'arrivée (acceptée, rejetée).

Mêmes règles pour `external_ids`. `references` n'existe que pour une œuvre dont la note a été supprimée : elle garde ainsi ses liens, et ses entrées restent entières.

| Champ propre au magasin | Type | Sens |
|---|---|---|
| `identity` | objet | ce à quoi une entrée reconnaît cette fiche (`author`, `issued`, `title`, `DOI`, clés CSL). Les liens se recalculant, une fiche qui garde quelque chose doit pouvoir être retrouvée sous son identifiant |
| `pinned` | booléen | un lien choisi par l'utilisateur vise cette fiche : elle reste au magasin même sans rien d'autre ; absent si faux |

### 4 bis.2 Recalcul

Une fiche se recalcule à la lecture des notes qui la citent : l'entrée donne ses valeurs. Sans décision, elle reçoit son identifiant de la première entrée lue (2.1), dans l'ordre des chemins des notes, et n'a de sens que dans l'instantané ; rien de durable ne vise cet identifiant.

Une fiche du magasin est posée avant la lecture des notes, avec les valeurs de son `identity` : les entrées la retrouvent par les règles habituelles (DOI, puis auteur, année et titre), et elle garde son identifiant. Une fiche que l'utilisateur a corrigée reste reconnue par les valeurs d'origine de ses entrées (3.4 : l'assertion d'origine reste).

- Plusieurs entrées qui disent autre chose (deux orthographes d'un titre) donnent plusieurs valeurs ; l'ordre d'affichage (3.4) en choisit une.
- Le magasin se pose par-dessus : une décision remplace l'énoncé qu'elle vise (même source, prédicat, valeur, objet).
- Une fiche que plus rien ne cite et qui n'a rien au magasin disparaît.

### 4 bis.3 L'instantané : `cache/snapshot.jsonl.gz`

Lignes JSON compressées en gzip, reconstructible **sans réseau** (des notes et des réponses gardées dans `catalogues/`), et qui ne sert qu'à ouvrir vite. Il contient ce qui se recalcule des œuvres **avec note** (assertions, identifiants externes, entrées avec ancres et valeurs analysées, propositions) et des fiches fantômes. La première ligne est l'en-tête, chacune des suivantes une œuvre : lue ligne à ligne, elle ne bloque pas Obsidian.

```json
{"schema_version": 3, "built": "2026-11-12T15:04:09Z", "fingerprint": "9a3f01c2", "notes": {"Documents/Price et al., 2003.md": [1762000000000, 48211]}}
{"i": "price-2003-hydrology-7365", "x": [["doi", "10.1016/example", "note"]], "a": [["title", "Hydrology…", null, "note", null, null], ["cites", null, "work:clymo-1970-growth-3f2a", "bibliography", null, "r-5f1c07aa"]], "r": [["r-5f1c07aa", "Clymo, R. S. (1970)…", "", "", {"issued": 1970, "title": "The growth of Sphagnum"}, null]]}
{"i": "clymo-1970-growth-3f2a", "x": [], "a": [["title", "The growth of Sphagnum", null, "bibliography", null, null]]}
```

- `a` : `[prédicat, valeur, objet, source, rang, entrée, épisode]`, l'épisode seulement si sa source ne l'implique pas (6.1). `x` : `[schéma, valeur, source]`. `r` : `[id, exact, prefix, suffix, parsed, propositions]`. `r` n'existe que pour une œuvre avec note. Le statut (3.3), l'identifiant (2.3) et l'épisode (6.1) se déduisent ; la date d'enregistrement est `built`.
- `fingerprint` résume les œuvres avec note et les décisions de leurs liens. S'il ne correspond plus (un autre ordinateur les a changés), ou si le fichier est absent, abîmé ou d'une autre version, l'instantané est ignoré et les notes sont relues.
- `notes` donne la date de modification et la taille de chaque note lue : une note inchangée n'est pas relue à l'ouverture.
- `catalogues` (facultatif, 2026-11-10) : épisode de catalogue → nombre de paquets de ses réponses (9.4) que contiennent les lignes. Absent : l'instantané précède les paquets et contient tout ce qui était alors sur le disque.

### 4 bis.4 Quand une fiche reçoit son fichier

Seulement quand sa note existe : **Create note**, ou le rattachement d'une publication ajoutée au coffre (6.4 du protocole). L'identifiant ne change pas. Ce que le magasin gardait passe dans `works/<id>.json` et quitte le magasin ; ce qui se recalcule n'y va pas. Avec **Create note**, le texte libre devient le corps de la nouvelle note et quitte `user_text` (décision 45). Une œuvre dont la note est supprimée fait le chemin inverse : son fichier est retiré, et ce qui ne se recalcule pas va au magasin.

## 5. Vocabulaires

Fichiers versionnés. La base est dans le plugin ; le vocabulaire personnel est dans `.sci-graph/vocab/` (`keys.json`, `relations.json`, `sources.json`). On ajoute librement, on ne renomme jamais, on rend obsolète avec un renvoi.

```json
{
	"schema_version": 3,
	"kind": "relations",
	"entries": [
		{"id": "cites", "labels": {"en": "cites", "fr": "cite"}, "definition": "The subject's reference list or a catalogue names the object.", "status": "stable"},
		{"id": "old-id", "labels": {"en": "old"}, "definition": "…", "status": "deprecated", "replaced_by": "new-id"}
	]
}
```

`status` vaut `stable`, `experimental` ou `deprecated`. Une entrée personnelle ne peut pas redéfinir un identifiant de la base.

### 5.1 Clés (prédicats à valeur)

Les clés CSL de la section 8.2, plus `abstract`. Elles sont toutes `stable`. Une clé personnelle s'ajoute dans `keys.json`.

S'y ajoute `cited-by-count` (`experimental`, ajoutée avec l'accord d'Émile le 2026-11-10) : le nombre d'œuvres qui citent l'œuvre, selon un catalogue. Valeur : un nombre. Elle n'est jamais écrite dans une note. Elle vient des réponses gardées dans `catalogues/` (9.4), reste avec sa source et sa date d'enregistrement, et s'affiche ainsi : « Cited by 42 (OpenAlex, 2026-11) ». Elle n'entre pas dans le score de pertinence (suggestions de lecture, ordre des œuvres visibles) sans l'accord d'Émile.

S'y ajoute `document-type` (`experimental`, 2026-11-16) : le type de document selon un catalogue (pour OpenAlex : `article`, `book`, `preprint`, `peer-review`, `erratum`, `paratext`…). Valeur : le texte du catalogue, tel quel ; les valeurs sont celles du catalogue, pas un vocabulaire du plugin. Elle est écrite par la source qui la donne (`openalex`), jamais dans une note, et gardée dans les réponses de `catalogues/` (la reconstruction la redonne). Elle ne remplace pas la clé CSL `type`, qui garde son propre vocabulaire.

S'y ajoute `not-a-work` (`experimental`, 2026-11-10, à la demande d'Émile : tout ce que le plugin décide seul doit se corriger à la main) : l'utilisateur dit qu'un point du graphe n'est pas une œuvre (une entrée mal lue, un titre de section). Valeur : `"yes"`, source `user` seulement, gardée au magasin (`ghosts/`) avec `pinned`. Une œuvre ainsi marquée n'est ni dans le graphe, ni dans les suggestions ; les liens des entrées qui la citaient sont rejetés (décisions gardées dans `works/`), si bien qu'aucune relecture ne la recrée.

S'y ajoute `in-region` (`experimental`, 2026-11-11) : l'utilisateur dit qu'une œuvre appartient à une région de l'arbre du sens, en dernier recours (décision 83). Valeur : la liste des identifiants de trois œuvres de la région (ses ancres) ; `label` : le nom de la région à ce moment ; source `user` seulement, établie. Une nouvelle valeur remplace la précédente (l'ancienne passe à `rejected`). L'arbre retrouve la région par ses ancres à chaque regroupement, même complet ; l'œuvre déplacée ne compte pas parmi les œuvres « mal placées ».

Le cache du sens (`cache/meaning/`) s'augmente de `tree.json` (l'arbre : `schema_version`, `modelKey`, `leafSize`, `builtAt`, `baselineMisfits`, `root`, `nodes` — identifiant, genre `domain`, `group` ou `leaf`, parent, enfants, membres des feuilles, centre, rayon, nom —, et `pool`, les œuvres qui n'ont pas encore de région) et de `tree-previous.json` (le même, écrit par un regroupement complet seulement, pour pouvoir l'annuler). Ils se reconstruisent sans réseau ; un fichier d'une autre version ou d'un autre espace du sens est lu comme absent.


Les noms que l'utilisateur donne aux régions (clic droit « Rename region… ») sont une décision de l'utilisateur : ils ne se recalculent pas et ne sont pas dans `cache/`. Fichier `.sci-graph/region-names.json` : `{ "schema_version": 1, "renames": [ { "name", "kind", "anchors" } ] }` ; `kind` vaut `leaf`, `group` ou `domain` ; `anchors` : jusqu'à cinq identifiants d'œuvres les plus proches du centre de la région. Un nom est rendu à un nœud de l'arbre du même genre qui contient plus de la moitié des ancres (en cas d'égalité, le plus petit) ; un nom dont la région n'existe plus reste dans le fichier.
### 5.2 Relations

| Id | De → vers | Particularité | Statut |
|---|---|---|---|
| `cites` | œuvre → œuvre | `reference` si elle vient d'une entrée | `stable` |
| `part-of` | œuvre → œuvre | chapitre → livre | `stable` |
| `mentions` | note ou œuvre → œuvre | lien de citation lu | `stable` |
| `same-as` | œuvre → œuvre | renvoi | `experimental` |
| `authored-by` | œuvre → personne | `rank` | `experimental` |
| `published-in` | œuvre → revue | | `experimental` |
| `about` | œuvre → sujet, mot-clé, concept | `score` | `experimental` |
| `related-to` | libre | `label` obligatoire | `experimental` |

### 5.3 Sources

`user`, `note`, `bibliography`, `openalex`, `crossref`, `local-estimate`, `agent`. Toutes `stable`.


## 6. Épisodes : `episodes/<id>.json`

### 6.1 Champs

Identifiant : `ep-<AAAA-MM-JJ>-<tâche>-<4 caractères de [a-z2-7]>`, où `<tâche>` est la source ou un mot du travail (`classify`).

**Seuls sont stockés les épisodes qui apportent ce qui ne se recalcule pas** (décision 37) : catalogues, agents, utilisateur, importations. Relire une note ou recalculer une estimation locale n'est pas un épisode stocké. Ce qui en vient porte l'identifiant réservé `ep-reading-<source>` (`ep-reading-note`, `ep-reading-bibliography`, `ep-reading-local-estimate`), sans fichier.

| Champ | Type | Sens |
|---|---|---|
| `schema_version` | entier | |
| `id` | `episode-id` | |
| `kind` | chaîne ou `null` | la sorte de séance, s'il faut la distinguer de sa source |
| `source` | `source-id` ou `null` | `null` seulement pour une importation, dont chaque assertion garde sa source d'origine |
| `model` | chaîne ou `null` | nom du modèle pour `agent` |
| `version` | chaîne ou `null` | version du plugin, de l'API ou de la méthode |
| `started`, `ended` | `timestamp` | |
| `instructions` | chaîne ou `null` | la consigne donnée à un agent, ou les réglages du calcul |
| `counts` | objet | `assertions`, `references`, `external_ids`, `works_created`, `skipped_duplicates`, `skipped_rejected` |
| `additions` | liste | `{"work": "<work-id>", "kind": "assertion" \| "reference" \| "external_id" \| "work", "id": "<id>"}` ; ce qui se recalcule n'y est pas |
| `review` | objet ou `null` | `{"state": "accepted" \| "rejected" \| "undone", "at": <timestamp>}` |
| `undone` | liste ou `null` | les ajouts retirés, en entier (6.3) |

### 6.2 Revue

Pas d'approbation une à une. Tout accepter : `suggested` → `established` ; tout rejeter : → `rejected` ; relire un échantillon : un tirage sur `additions`, décisions individuelles permises.

### 6.3 Annuler un épisode

Un épisode de `kind` `merge-copies` (fusion en lot de fiches fantômes, source `user`) liste ses effets dans les mêmes `additions`, sans champ nouveau : `kind: "work"` avec `work` la copie et `id` l'œuvre gardée ; `kind: "reference"` avec `work` l'œuvre citante et `id` `<entrée>@<copie>` pour chaque citation reportée ; `kind: "assertion"` avec `work` l'œuvre gardée et `id` `text@<copie>` pour un texte de l'utilisateur déplacé. L'annuler redonne à chaque copie ses citations et rend `review.state` égal à `undone`.

Les ajouts sont retirés des fichiers d'œuvres et recopiés dans `undone` (V8). Une œuvre créée par l'épisode (`born_in`) est retirée si plus rien d'une autre source ne s'y rattache ; une fiche fantôme disparaît avec les liens qui la faisaient exister (4 bis.2). Une assertion qui dépend d'une autre source n'est pas touchée. Rétablir : réinsérer `undone`.

## 7. Boîte de réception des agents : `episodes/inbox/`

### 7.1 Principe

Un agent écrit **seulement** ici : jamais dans `works/`. Il écrit d'abord sous un autre nom que `.json`, puis renomme, pour ne pas être lu à moitié.

### 7.2 Format déposé

```json
{
	"schema_version": 3,
	"source": "agent",
	"model": "name of the model",
	"instructions": "What the agent was asked to do.",
	"additions": [
		{"work": "price-2003-hydrology-7365", "predicate": "about", "object": "keyword:water-table", "label_of_object": "Water table", "score": 0.8, "statement": "This study measures the water table of a restored bog."},
		{"work": "price-2003-hydrology-7365", "predicate": "cites", "object": "work:price-1996-hydrology-3c2e"},
		{"work": "price-2003-hydrology-7365", "predicate": "abstract", "value": "…"}
	]
}
```

### 7.3 Validation

Le plugin lit la boîte au démarrage et quand un fichier y change. **Tout ou rien** : un fichier valide est rangé en entier, un fichier invalide est refusé en entier.

| Code | Règle |
|---|---|
| `invalid-json` | le fichier se lit en JSON, 20 Mo au plus |
| `unsupported-version` | `schema_version` est connu |
| `bad-source` | `source` vaut `agent` : un agent ne parle pas au nom de l'utilisateur ni d'un catalogue |
| `missing-model` | `model` est une chaîne non vide |
| `no-additions` | `additions` est une liste de 1 à 10 000 éléments |
| `forbidden-field` | ni `id`, ni `status`, ni `episode`, ni `recorded`, ni `source` dans un ajout : le plugin les attribue |
| `unknown-work` | `work` existe (un renvoi est suivi) |
| `unknown-predicate` | `predicate` est dans les vocabulaires et n'est pas `same-as` (une fusion est un geste de l'utilisateur) |
| `value-xor-object` | exactement un des deux, selon la sorte de prédicat |
| `unknown-object` | `work:`, `topic:`, `person:`, `venue:`, `concept:` existent ; `keyword:` est libre, avec `label_of_object` s'il est nouveau |
| `bad-score` | `score` est un nombre entre 0 et 1 |
| `missing-label` | `related-to` a un `label` |

**Rangé** : l'épisode est écrit, les assertions ajoutées aux œuvres (celles d'une fiche fantôme vont au magasin), au statut que dicte Trust (`suggested` par défaut), le fichier retiré de la boîte. Les doublons et les valeurs refusées sont comptés, pas refusés (3.5).

**Refusé** : le fichier reste, et `<nom>.refused.json` est écrit à côté :

```json
{"schema_version": 3, "file": "my-episode.json", "refused_at": "2026-11-12T15:04:09Z", "errors": [{"code": "unknown-work", "path": "additions[3].work", "message": "No work has the id 'x-2000-y-0000'."}]}
```

Déposer une version corrigée sous le même nom remplace le refus.

## 8. Frontmatter

### 8.1 Règles

- **Le corps d'une note n'est jamais modifié.** Le frontmatter ne reçoit que les clés de 8.2 et `keywords`, seulement sur une action de l'utilisateur, en ajoutant, par `app.fileManager.processFrontMatter`.
- **Strict à l'écriture, tolérant à la lecture.** Une note sans frontmatter est conforme. Un frontmatter non fermé n'en est pas un (essai E11) : toute la note est du corps.
- Une clé est **vide** si elle est absente ou vaut `null`, `""`, `[]` ou `~`. Écrire dans une clé non vide demande une confirmation. Une clé vide n'est jamais supprimée, une clé inconnue non plus.
- Les valeurs d'une note deviennent des assertions `note`, dans son fichier.
- La casse d'une clé reconnue par alias est ignorée à la lecture ; la casse d'une clé CSL écrite est celle de la norme.

### 8.2 Clés écrites

Écrites dans une clé vide, ou après confirmation (décision 8).

| Clé | Format | Exemple |
|---|---|---|
| `type` | un type CSL | `article-journal` |
| `title` | chaîne | |
| `author`, `editor` | liste de « Nom, Prénom » ou « Nom, Initiales » ; une organisation sans virgule | `["Payette, Serge", "Rochefort, L."]` |
| `issued` | `AAAA` en nombre, ou `AAAA-MM`, `AAAA-MM-JJ` en chaîne | `2001` |
| `container-title`, `publisher`, `publisher-place` | chaîne | |
| `volume`, `issue`, `edition`, 
umber-of-pages` | chaîne | `"749"` |
| `genre` | chaîne, le genre d'une thèse, comme Zotero l'écrit | `"Doctoral dissertation"` |
| `page` | chaîne, avec un trait d'union ; un numéro d'article compte comme une page | `"10-20"`, `"e14015"` |
| `DOI` | sans préfixe | `10.1016/j.scitotenv.2020.141571` |
| `ISBN`, `ISSN` | chaîne, ou liste si plusieurs | `["1061-2971", "1526-100X"]` |
| `URL` | chaîne | |
| `language` | code BCP 47 | `en` |
| `abstract` | chaîne | |

Écrites **seulement à la demande** : `source-file` (chemin relatif avec `/`, absolu hors du coffre) et `part-of` (lien : `"[[Titre du livre]]"`).

Lues, jamais écrites : `aliases` (titres d'une traduction), `tags` (identité sans la casse, essai E08), `description`, `origin`.

**Jamais écrites** : `Citation`, `Citation_texte` (valeurs dérivées, produites par le moteur de références), l'identifiant d'œuvre, et les anciennes propriétés `openalex-domain`, `openalex-field`, `openalex-subfield`, `openalex-topics`, `concepts`.

### 8.3 Alias de lecture

La lecture passe par cette table ; l'écriture ne s'en sert jamais. Une valeur qu'on ne peut pas convertir est **signalée, jamais devinée**.

| Ancienne clé | Clé standard | Conversion |
|---|---|---|
| `Type` | `type` | `Article` → `article-journal` ; `Livre` → `book` ; `Chapitre` → `chapter` ; `Thèse`, `Thesis` → `thesis` ; `Rapport` → `report` ; `Prépublication` → `article` ; `Loi` → `legislation` ; `Règlement` → `regulation` (V9) ; une autre valeur est signalée |
| `Titre` | `title` | |
| `Auteurs` | `author` | une chaîne : découpée seulement si elle forme des paires « Nom, Initiales » (V10) ; un point-virgule sépare toujours les personnes |
| `Annee` | `issued` | |
| `Journal`, `Titre_ouvrage` | `container-title` | jamais les deux dans le coffre (mesuré sur 350 notes) ; sinon, `Journal` et un signalement |
| `Directeurs` | `editor` | comme `Auteurs` |
| `Editeur` | `publisher` | |
| `Institution` | `publisher` | si `Editeur` est vide ; les deux remplis (2 notes) : `Editeur` et un signalement |
| `Lieu` | `publisher-place` | |
| `Edition` | `edition` | |
| `Volume` | `volume` | |
| `Numero` | `issue` | |
| `Pages` | `page` | le tiret demi-cadratin devient un trait d'union |
| `DOI`, `ISBN`, `URL` | mêmes clés | clés insensibles à la casse |
| `ISSN` | `ISSN` | `1061-2971, 1526-100X` (98 notes) devient une liste |
| `Langue` | `language` | |
| `Keywords`, `keyword` | `keywords` | du texte, non des liens ; assertions `about` de source `note` ; la migration propose de les écrire en liens, avec aperçu |
| `pages` (Markmill) | `number-of-pages` | seulement un nombre seul ; un intervalle n'est pas lu |
| `source` (Markmill) | `source-file` | |
| `Citation`, `Citation_texte` | aucune | lues pour le texte des liens et les comparaisons, jamais comme métadonnées |
| `openalex-domain`, `openalex-field`, `openalex-subfield`, `openalex-topics`, `concepts` | aucune | non lues : la classification vit dans `.sci-graph/` |

Les clés `statut`, `Statut` et `Zotero` ne sont pas lues ; la migration n'en propose la suppression qu'avec confirmation, dans son aperçu. Les autres clés de Markmill (`engine`, `converted`, `transcribed`, `ocr_engine`, `speakers`, `second_opinion`) sont ignorées et laissées telles quelles par Sci-Graph.

Restent hors de cette spécification, parce que Sci-Graph ne les écrit pas, les questions de la table du 2026-10-28 qui concernent la spécification du coffre d'Epistem et Markmill : `note-type`, le format de `created` et `updated`, les listes `aliases` vides, `book`, et ce que Markmill doit écrire.

### 8.4 DOI d'une note

La propriété `DOI` ; sinon, la première URL `doi.org` des 5 000 premiers caractères, avant la bibliographie.

### 8.5 Propriété `keywords`

Une liste de **chaînes entre guillemets** contenant un lien (essai E15 : `[[X]]` sans guillemets n'est pas un lien, mais une liste YAML) :

```yaml
keywords: ["[[Peatland restoration]]", "[[Water table]]"]
```

- Seuls les mots-clés que l'utilisateur **choisit ou accepte** y vont ; ceux d'OpenAlex et les estimations restent des assertions `about` dans `.sci-graph/`, avec un bouton **Accept**.
- **Ajout seulement.** Un mot-clé déjà présent (même cible, sans la casse) n'est pas réécrit ; l'ordre existant ne bouge pas.
- Une cible garde le nom du mot-clé. Les caractères interdits dans un nom de note (`\ / : * ? " < > | # ^ [ ]`) y deviennent des espaces, et le nom d'origine devient l'alias du lien : `"[[C N ratio|C:N ratio]]"`.
- Un lien n'est jamais résolu par un alias de note (essai E02) : `[[X]]` ne vise que la note `X`. Il reste non résolu si elle n'existe pas, et un clic la crée, comme dans Obsidian.
- Le plugin détecte la forme sans guillemets à la lecture (`[["X"]]`) : il la lit comme `X` et ne la réécrit qu'avec l'accord de l'utilisateur.

### 8.6 Export CSL-JSON

L'export prend, pour chaque clé, la valeur affichée (3.4). `id` est l'identifiant de l'œuvre.

| Sci-Graph | CSL-JSON |
|---|---|
| `author`, `editor` : `"Nom, Prénom"` | `{"family": "Nom", "given": "Prénom"}` ; des particules en minuscules au début du nom vont dans `non-dropping-particle` ; des initiales collées (`J.C.`) sont écrites `J. C.`, Hayagriva ne gardant sinon que la première |
| `author` : sans virgule | `{"literal": "…"}` |
| `issued` | `{"date-parts": [[2001]]}`, `[[2001, 5]]`, `[[2001, 5, 12]]` |
| `volume`, `issue`, `edition`, `page`, `number-of-pages` | chaîne |
| `ISBN`, `ISSN` en liste | le premier élément |
| `keywords` | `keyword`, en texte : les liens deviennent leur nom affiché, séparés par `, ` |
| `source-file`, `part-of`, `description`, `origin` et les clés personnelles déclarées partageables | dans `custom` (ADR-0006, point 3) |
| `type` absent | `document` |

## 9. Autres fichiers

### 9.1 `paths.json`

```json
{"schema_version": 3, "paths": {"Documents/Price et al., 2003.md": "price-2003-hydrology-7365"}}
```

Tenu à jour par les événements d'Obsidian (création, renommage, suppression). Il **fait foi** : au démarrage, `works/<id>.json:note` en est recopié. Une note par œuvre : un DOI partagé par deux notes crée deux œuvres et une proposition, jamais un lien automatique. Un renommage hors d'Obsidian est retrouvé au démarrage (DOI, ISBN, puis premier auteur + année + titre) ; sinon, il est proposé à l'utilisateur.

### 9.2 `entities/`

Un fichier par sorte : `persons.json`, `venues.json`, `concepts.json`, `keywords.json`.

```json
{
	"schema_version": 3,
	"kind": "person",
	"entities": {
		"price-j-s": {"label": "Price, J. S.", "external_ids": [{"scheme": "orcid", "value": "0000-0000-0000-0000", "source": "openalex", "episode": "ep-…", "status": "suggested", "recorded": "…"}], "redirect": null}
	}
}
```

Champs propres : `venues` : rien de plus (les `ISSN` sont dans `external_ids`) ; `concepts` : `note`, le chemin de sa note ou `null`, et `parent` (`entity-ref` ou `null`) ; `keywords` : `note` de même.

### 9.3 `index/` (dérivé et reconstructible)

Écrit au repos, après un délai, quand le graphe change. Les valeurs sont celles de l'ordre d'affichage ; les assertions `rejected` et `superseded` en sont absentes ; `status` et `source` restent, puisque `suggested` compte.

| Fichier | Une ligne |
|---|---|
| `works.jsonl` | `id`, `note`, `title`, `author`, `issued`, `container-title`, `DOI`, `ghost` (booléen), `cites_count`, `cited_by_count` |
| `cites.jsonl` | `from`, `to`, `source`, `status`, `reference`, `exact` (le texte de l'entrée) |
| `about.jsonl` | `work`, `object`, `label`, `level` (pour un sujet), `score`, `source`, `status` |
| `persons.jsonl` | `id`, `label`, `works` (liste d'identifiants) |
| `suggestions.jsonl` | `work`, `score`, `reasons`, `cited_by_vault`, `cites_vault` |

### 9.4 `catalogues/` (durable) et `cache/` (reconstructible sans réseau)

**`catalogues/`** (2026-11-10, avec l'accord d'Émile) garde ce que les catalogues ont répondu. On ne leur demande jamais deux fois la même information, et le graphe complet s'ouvre sans réseau une fois tout demandé : ce dossier n'est pas un cache jetable. Son contenu n'est pas un format public ; il se partage avec le corpus (9.6).

- `catalogues/<épisode>/0000.jsonl.gz`, `0001.jsonl.gz`… : les réponses d'un épisode d'OpenAlex ou de Crossref, une par ligne, compressées en gzip. Elles sont écrites **par paquets, au fur et à mesure**, chacune avant d'être posée sur les œuvres. Rejouées dans l'ordre des paquets, elles redonnent les mêmes assertions. Un épisode antérieur au 2026-11-10 tient en un seul fichier, `catalogues/<épisode>.jsonl.gz`, lu comme son premier paquet.
- `catalogues/state.json` : ce qui a déjà été demandé (DOI des notes, œuvres citées qui restent à demander, notes dont les œuvres citantes ont été listées, DOI demandés à Crossref, détails d'une œuvre demandés par « Complete from catalogues », DOI qu'aucun catalogue ne connaît), la dépense du jour, si le budget gratuit du jour est épuisé (`usedUp`) et l'action qu'il a arrêtée (`waitingFor`). Les vues lisent cet état par un seul module (« état des catalogues ») : budget épuisé ou non, heure du renouvellement (minuit UTC, affichée à l'heure locale), œuvres encore à demander. Il n'est écrit **qu'après** les réponses qu'il dit reçues : une action interrompue (Stop, réseau coupé, refus, erreur d'écriture) reprend où elle s'est arrêtée, sans redemander ce qui a répondu.
- `catalogues/openalex-links.json` : les versions libres (PDF, page) que les catalogues donnent, par œuvre.
- Jusqu'au 2026-11-10, ces fichiers étaient dans `cache/` (`cache/catalogues/…`, `cache/catalogue-state.json`, `cache/openalex-links.json`). L'ouverture les **déplace** dans `catalogues/`, sans les réécrire ; un fichier déjà présent à sa nouvelle place n'est pas remplacé.
- **Les assertions des catalogues, y compris celles qu'un réglage « Trust » fait arriver `established`**, vivent dans ces réponses, désormais durables : rien n'en est recopié dans `works/` ou `ghosts/`. Les décisions de l'utilisateur (accepter, rejeter, modifier ; « Accept », « Accept all », « Reject all », l'échantillon) sont gardées dans `works/` ou `ghosts/` (4 et 4 bis) avec leur épisode.

**`cache/`** ne garde que ce qui se recalcule sans réseau : l'instantané (4 bis.3), vecteurs, carte de sens, modèle de classification, positions du graphe (`positions.json`). Chaque fichier porte `schema_version` ; son contenu n'est pas un format public. Rien d'autre ne le lit : les vues lisent le graphe en mémoire. Il peut être supprimé à tout moment : l'ouverture suivante relit les notes et rejoue les réponses de `catalogues/`, sans aucune demande.

- L'en-tête de l'instantané (4 bis.3) dit, par épisode, combien de paquets de `catalogues/` il contient (`catalogues`). À l'ouverture, les paquets qu'il ne contient pas encore sont posés.

### 9.5 `README.md`

Décrit ce format pour les humains et les LLM, avec des exemples, **sans consigne ni prompt**.

### 9.6 Partage

Se partagent avec un corpus : `README.md`, `vocab/`, `works/`, `ghosts/`, `entities/`, `episodes/`, `sheets/`, `catalogues/`, `paths.json`. `index/` et `cache/` se reconstruisent sans réseau. Le plugin **propose**, sans l'imposer, un `.gitignore` pour `cache/`. La boîte `episodes/inbox/` ne se partage pas.

## 10. Disposition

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
  sheets/<id de l'œuvre>.json
  index/works.jsonl, cites.jsonl, about.jsonl, persons.jsonl, suggestions.jsonl, sections.jsonl, references.jsonl, passages.jsonl
  catalogues/state.json, openalex-links.json, <épisode>/0000.jsonl.gz, …
  cache/snapshot.jsonl.gz, positions.json, …
```

## 11. Moteur de références : ce que la spécification suppose

Le moteur reçoit du CSL-JSON (8.6) et ne lit pas `.sci-graph/`. Le choix entre Hayagriva et le repli est à trancher au vu des mesures du moteur de références ; il ne change rien à ce format.
