# Spécification des fiches d'extraction, version 1 (phase 5)

**Statut** : **acceptée par le propriétaire le 2026-11-22**, avec trois changements (coupe des sections indépendante du modèle, 1.2 ; comparaison des citations et refus par section, 4 ; langue des textes, 3.1 et 3.5), puis modifiée le même jour après la mesure (refus par valeur et seuil de 20 % des valeurs, citation réduite à l'appel, en-têtes de page : 1.1 et 4). Les points marqués « Choix proposé » ont été tranchés puis acceptés.

Références : `PROTOCOL.md` 6 (niveaux 1 à 3), `format-v0.md` 3 (assertions), 4.3 (entrées de bibliographie), 4.5 (ancres), 6 (épisodes), 7 (boîte de réception), 9.3 (`index/`) ; `format-v1.md` 5 (passages). Fondements : Park (2026) pour l'extraction par cases relue par un humain ; ISKO, *Facet analysis* et *Automatic subject indexing*, pour les facettes et le vocabulaire contrôlé.

## 0. Ce qui est décidé (propriétaire, 2026-11-21)

- Trois niveaux : **œuvre → section → passage**. Le LLM extrait **par section** ; les passages restent l'unité de recherche et d'ancrage ; à la recherche, on trouve un passage et on donne au LLM la section entière qui le contient (*small-to-big*).
- Quatre cases par section : `role`, `summary`, `entities`, `citations`. Rien de plus tant que les mesures n'en montrent pas le besoin.
- Fiche d'œuvre dérivée des sections, plus trois cases propres : type d'étude, questions de recherche, limites.
- Fidélité : chaque valeur porte une citation exacte ; le plugin refuse une valeur dont la citation n'est pas dans le texte. Tout arrive en épisodes à relire.
- Les citations dans le texte (« Price et al., 2003 ») sont rattachées aux entrées de la liste de fin. **Ceci remplace la décision 20 de la v1** (citations dans le texte hors du champ). Un rattachement n'est accepté que si l'entrée est dans la liste de fin de la note.
- Plus tard : quand l'œuvre citée est une note du coffre, proposer le passage de cette note qui soutient l'affirmation.
- Le plugin ne tient aucune consigne (*prompt*) et n'appelle aucun LLM (`PROTOCOL.md` 6 et 11) : il écrit les fichiers à lire, valide ce qui revient, le range en épisodes.

## 1. La section

### 1.1 Découpage

- Une section est le texte sous un titre Markdown, jusqu'au titre suivant de même niveau ou de niveau supérieur, **sans ses sous-sections** (elles sont des sections à part entière). Son chemin est celui des passages (`format-v1.md` 5) : « Methods > Study site ».
- Les mêmes exclusions que les passages : références, remerciements, financement, conflits d'intérêts, contributions, disponibilité des données, annexes, abréviations (et leurs équivalents français). Les tableaux et légendes restent dans la section où ils sont, à leur place.
- Une note sans titre a une seule section, de chemin vide.
- Une section de plus de **1 500 mots** est coupée **entre deux paragraphes**, en parties de taille voisine (le moins de parties possible, chacune de 1 500 mots au plus ; un paragraphe plus long que 1 500 mots reste entier). Chemin d'une partie : « Results (2/3) ».
- **Choix proposé** : une section de moins de 20 mots (un titre suivi d'une phrase) est rattachée à la section suivante de même parent, pour ne pas demander une fiche pour une ligne.
- **En-têtes de page** (propriétaire, 2026-11-22) : un titre que le convertisseur a tiré de l'en-tête d'une page n'ouvre pas de section ; sa ligne est laissée hors du texte, et la section en cours continue. Est un en-tête de page un titre qui commence par un numéro de page (deux chiffres au moins : « 1 INTRODUCTION » est un titre numéroté) suivi de majuscules seulement (« 280 CANADIAN JOURNAL OF SOIL SCIENCE »), ou suivi d'un texte qui revient ailleurs dans la note sous un autre numéro de page. Un titre répété sans numéro de page reste un titre : dans les livres de plusieurs chapitres, « Introduction » ou « Vegetation » reviennent pour de bon (113 notes sur 357 du coffre de test ont des titres répétés). Les passages, eux, coupent toujours à ces titres ; leur chemin est rattaché à la section où ils tombent.

### 1.2 Identifiant et lien aux passages

- Identifiant de section = `s-` + 12 premiers chiffres hexadécimaux du SHA-256 de son texte (comme un passage, `format-v1.md` 5) : une section dont le texte change change d'identifiant, et sa fiche devient « périmée » (5.3).
- La coupe d'une longue section en parties se fait entre deux paragraphes, **indépendamment du modèle de la carte** : les fiches sont durables, changer de modèle ne doit pas les rendre périmées.
- Chaque passage appartient à exactement une section (le découpage des passages respecte déjà les titres). Un passage à cheval sur deux parties d'une section appartient à **celle où il commence**. La ligne d'un passage dans `index/passages.jsonl` porte l'identifiant de sa section.

## 2. Les fichiers à lire : `index/` (dérivé, reconstructible)

Écrits au repos par le plugin (`format-v0.md` 9.3), pour un agent extérieur ; jamais lus en retour.

| Fichier | Une ligne |
|---|---|
| `sections.jsonl` | `id`, `work`, `note` (chemin), `path`, `part` (`[2, 3]` ou `null`), `words`, `text` (le texte de la section, espaces normalisés, ce contre quoi les citations sont vérifiées), `numbered` (le même texte, chaque phrase précédée de `[P1]`, `[P2]`… : 9), `sentences` (le nombre de phrases), `passages` (identifiants), `extracted` (identifiant de l'épisode qui l'a remplie, ou `null`) |
| `references.jsonl` | `work`, `reference` (`r-12`, `format-v0.md` 4.3), `text` (l'entrée telle qu'écrite dans la note), `target` (l'œuvre reconnue, ou `null`) |
| `passages.jsonl` | `id`, `work`, `section`, `kind`, `words`, `exact`, `prefix` (la liste de `format-v1.md` 5, plus `section`) |

`text` est le texte lisible de la section : le Markdown de la note, sans le frontmatter, espaces et retours à la ligne ramenés à une espace, Unicode NFC. Rien d'autre n'est retiré (l'emphase `*…*` reste) : l'agent recopie, il ne réécrit pas.

`extracted` permet à un agent de ne prendre que les sections pas encore remplies ou périmées.

## 3. Ce que l'agent dépose : un épisode d'extraction

Dans `episodes/inbox/` (`format-v0.md` 7), un fichier par lot de sections (une œuvre entière, ou plusieurs), `source` `agent`, `model` obligatoire, `kind` `extraction`. Au lieu de `additions`, deux listes : `sections` et `works`.

```json
{
	"schema_version": 4,
	"source": "agent",
	"kind": "extraction",
	"model": "name of the model",
	"instructions": "Free text: what the agent was asked (kept, not interpreted).",
	"sections": [
		{
			"section": "s-3f9a1c02be77",
			"role": "result",
			"summary": { "text": "Rewetting raised the water table to within 10 cm of the surface in two years.", "quote": "the water table rose to within 10 cm of the surface two years after rewetting" },
			"entities": [
				{ "label": "water table", "facet": "property", "quote": "the water table rose", "link": "concept:water-table" },
				{ "label": "Bois-des-Bel", "facet": "place", "quote": "at the Bois-des-Bel peatland" }
			],
			"citations": [
				{ "marker": "Price et al., 2003", "quote": "as observed elsewhere (Price et al., 2003)", "reference": "r-12" }
			]
		}
	],
	"works": [
		{
			"work": "price-2003-hydrology-7365",
			"study_type": { "value": "field-study", "quote": "we monitored water table and soil moisture at …" },
			"questions": [ { "text": "How fast does the water table recover after rewetting?", "quote": "Our objective was to quantify …" } ],
			"limits": [ { "text": "One site and two years only.", "quote": "Because this study covers a single site …" } ]
		}
	]
}
```

### 3.1 Les quatre cases d'une section

| Case | Forme | Règle |
|---|---|---|
| `role` | un identifiant (3.2) | obligatoire, un seul |
| `summary` | `{text, quote}` | obligatoire : une phrase, 40 mots au plus, **dans la langue de la section**, qui dit ce que la section établit ; `quote` justifie la phrase et le rôle |
| `entities` | liste de `{label, quote, facet, link?}` | 0 à 30 ; `label` et `quote` obligatoires ; `facet` un seul identifiant (3.3) ; `link` facultatif (3.4) |
| `citations` | liste de `{marker, quote, reference}` | 0 à 100 ; `marker` tel qu'écrit dans le texte ; `quote` la phrase qui le porte (les instructions des agents la demandent toujours ; voir 4 pour un appel seul) ; `reference` une entrée de la liste de fin de la note |

**Choix proposé** : le rôle n'a pas de citation propre ; celle du résumé le justifie (une section a un seul rôle, et le résumé dit pourquoi).

### 3.2 Rôles

`context` (contexte), `objective` (objectif), `method` (méthode), `site-data` (terrain, données), `result` (résultat), `interpretation` (interprétation), `limitation` (limite), `recommendation` (recommandation), `other` (autre).

### 3.3 Facettes

`object` (objet étudié), `place` (lieu), `period` (période), `process` (phénomène, processus), `property` (propriété, variable mesurée), `method` (méthode, instrument, modèle), `concept` (concept), `other` (autre).

### 3.4 Liens et concepts proposés

- `link` : `concept:<id>` (une note de concept du coffre, `entities/concepts.json`) ou `topic:<id OpenAlex>` d'un topic déjà connu du corpus. Un lien vers ce qui n'existe pas est refusé (`unknown-link`) ; l'agent peut aussi n'en mettre aucun.
- Une entité sans lien garde son `label` comme mot-clé libre. **Un mot-clé libre qui revient dans plusieurs œuvres devient un concept proposé.** **Choix proposé** : « plusieurs » = 3 œuvres au moins, labels comparés pliés (minuscules, sans accents, singulier par la règle de la recherche, `searchText.terms`) ; la proposition arrive dans la revue, source `local-estimate`, jamais acceptée seule ; l'accepter crée le concept (sans note : l'utilisateur peut en créer une) et relie les entités qui portent ce label.

### 3.5 Les trois cases propres d'une œuvre

| Case | Forme |
|---|---|
| `study_type` | `{value, quote}` : `field-study`, `experiment`, `modelling`, `review`, `meta-analysis`, `method-development`, `monitoring`, `case-study`, `other` (**Choix proposé** pour la liste) |
| `questions` | liste de `{text, quote}`, 0 à 10 |
| `limits` | liste de `{text, quote}`, 0 à 20 |

Leurs citations sont cherchées dans **toutes** les sections de l'œuvre. Leurs `text` sont dans la langue de la section d'où vient leur citation.

Le reste de la fiche d'œuvre est **dérivé** des sections, jamais déposé : résumés par rôle, dans l'ordre de la note ; entités regroupées par facette et par label ; citations rattachées par entrée. Il se recalcule et n'est pas stocké.

## 4. Validation

**Comparer une citation** : des deux côtés (la citation et le `text` de la section), Unicode NFC, puis les caractères typographiques ramenés à une forme : guillemets courbes et chevrons (`“ ” « » ‘ ’ ‚ „ ‹ ›`) en guillemets droits (`"` ou `'`), tirets (`‐ ‑ ‒ – — ―` et le signe moins `−`) en `-`, ligatures (`ﬁ ﬂ ﬀ ﬃ ﬄ ﬅ ﬆ`) décomposées, espaces insécables et fines (`U+00A0`, `U+2007`, `U+202F`, `U+2009`) en espace ; enfin les espaces ramenées à une. Depuis le 2026-11-22 (propriétaire, 9) la même comparaison ignore aussi **les majuscules, le balisage** (`*…*`, `_…_`, les balises comme `<sub>` et `<sup>`, `$…$` avec ses accolades : `$CO_2$` et `CO<sub>2</sub>` se lisent `co2`) **et les crochets de lien Obsidian** (`[[Québec]]` se lit `québec`, `[[cible|texte]]` se lit `texte`). C'est **une seule comparaison partout** : citations recopiées, noms d'entités, appels de citations. La citation ainsi ramenée doit être une sous-chaîne exacte du texte ainsi ramené ; l'ancre est toujours posée sur le texte original de la note.

**Citation réduite à l'appel** (propriétaire, 2026-11-22) : si la `quote` d'une citation n'est que son `marker` (avec au plus des parenthèses, crochets et ponctuation autour : « (McFarlane, 1969) ») et que cet appel n'est **qu'une fois** dans la section, la valeur est acceptée et le plugin prend pour citation la **phrase entière** qui le contient. S'il y est plusieurs fois, cette valeur seule est refusée (`ambiguous-marker`) ; s'il n'y est pas, `quote-not-found`. Une phrase finit à `.`, `!` ou `?` suivi d'une espace et d'une majuscule (ou d'un guillemet ou d'une parenthèse ouvrants) ; les abréviations courantes (`et al.`, `e.g.`, `Fig.`, `cf.`…) et les initiales (« J. M. ») n'en finissent pas une.

**Refus par valeur** (propriétaire, 2026-11-22) : une erreur qui touche une valeur (le rôle, le résumé, une entité, une citation, le type d'étude, une question, une limite) refuse **cette valeur seule** ; le reste de la section est rangé. Le rôle est refusé avec le résumé, dont la citation le justifie (3.1), avec le code `missing-quote`. Une section ou une œuvre est refusée entière seulement pour une faute qui lui est propre (`unknown-section`, `duplicate-section`, `unknown-work`, `forbidden-field` sur elle-même, entrée qui n'est pas un objet) ; ses valeurs comptent alors toutes comme fautives. Le fichier entier est refusé si **plus de 20 % de ses valeurs** sont fautives, ou pour une erreur du fichier lui-même (`invalid-json`, `unsupported-version`, `bad-source`, `missing-model`, `bad-kind`). `<nom>.refused.json` est écrit à côté dans les deux cas : il liste les erreurs, et pour chaque section ou œuvre touchée soit qu'elle est refusée entière, soit les chemins des valeurs refusées (`values`) ; si le fichier a été rangé en partie, il est retiré de la boîte comme un fichier rangé, et le `.refused.json` reste pour que l'agent reprenne ces valeurs seules.

Codes de `format-v0.md` 7.3 qui s'appliquent (`invalid-json`, `unsupported-version`, `bad-source`, `missing-model`, `forbidden-field`, `unknown-work`), plus :

| Code | Règle |
|---|---|
| `bad-kind` | `kind` vaut `extraction` ; `sections` et `works` sont des listes, l'une au moins non vide ; pas d'`additions` |
| `unknown-section` | `section` est l'identifiant d'une section actuelle (`index/sections.jsonl`) |
| `stale-section` | (avertissement, pas refus) la section existe mais son texte a changé depuis : voir 5.3 |
| `duplicate-section` | une section n'est qu'une fois dans le fichier |
| `bad-role`, `bad-facet`, `bad-study-type` | identifiant connu (3.2, 3.3, 3.5) |
| `missing-quote` | chaque valeur a sa `quote`, chaîne non vide |
| `quote-not-found` | la citation, ramenée comme ci-dessus, est une sous-chaîne exacte du `text` ramené de sa section (de l'une des sections de l'œuvre pour 3.5) |
| `quote-too-short` | 3 mots au moins, sauf pour une entité dont la citation est son label même (un nom de lieu) |
| `too-long` | résumé ≤ 40 mots ; `text` des cases d'œuvre ≤ 60 mots ; limites de nombre de 3.1 et 3.5 |
| `marker-not-in-quote` | le `marker` d'une citation est dans sa `quote` |
| `ambiguous-marker` | une citation réduite à son appel, quand l'appel est plusieurs fois dans la section (voir plus haut) |
| `unknown-reference` | `reference` est une entrée de la liste de fin **de cette note** |
| `unknown-link` | `link` existe (3.4) |

**Un fichier n'est rangé qu'une fois** : l'épisode garde l'empreinte du fichier (`file_hash`) ; un fichier resté dans la boîte (fiche impossible à écrire) est repris sous le même épisode, pour les seules œuvres dont la fiche n'a aucune de ses valeurs, et au second échec le `.refused.json` nomme la fiche (`unwritable-sheet`).

## 5. Rangement

### 5.1 Où

Les fiches ne se recalculent pas : elles sont durables, dans `.sci-graph/sheets/<work-id>.json`, une par œuvre avec note (une œuvre sans note n'a pas de sections). **Nouveau dossier, partagé avec le corpus** ; `schema_version` reste 4 (un dossier s'ajoute, rien ne change de forme).

```json
{
	"schema_version": 4,
	"work": "price-2003-hydrology-7365",
	"sections": {
		"s-3f9a1c02be77": {
			"path": "Results > Water table", "part": null,
			"values": [
				{ "id": "x-4kq2m7", "slot": "role", "value": "result", "episode": "ep-…", "status": "suggested", "recorded": "…" },
				{ "id": "x-8n3p1v", "slot": "summary", "value": "Rewetting raised …", "quote": "the water table rose …", "anchor": { "exact": "…", "prefix": "…", "passage": "a1b2c3d4e5f6" }, "episode": "ep-…", "status": "suggested", "recorded": "…" }
			]
		}
	},
	"work_values": [ { "id": "x-…", "slot": "study_type", "value": "field-study", "quote": "…", "anchor": {}, "episode": "ep-…", "status": "suggested", "recorded": "…" } ]
}
```

Chaque valeur est une petite assertion (`format-v0.md` 3) : `id`, `slot` (`role`, `summary`, `entity`, `citation`, `study_type`, `question`, `limit`), sa valeur (pour une entité : `label`, `facet`, `link` ; pour une citation : `marker`, `reference`), `quote`, `anchor`, `episode`, `status`, `recorded`. Source toujours `agent` (dans l'épisode). L'ancre est calculée par le plugin à l'arrivée : `TextQuoteSelector` dans la note et le passage qui contient la citation (le premier, si elle en chevauche deux).

### 5.2 Revue

Par épisode, comme les autres (`format-v0.md` 6.2) : tout accepter, tout rejeter, ou relire un échantillon, valeur par valeur ; Trust « Agents » désactivé par défaut. L'interface montre chaque valeur avec sa citation surlignée dans le passage. Une nouvelle extraction d'une même section par un agent arrive à côté de l'ancienne ; accepter la nouvelle passe l'ancienne à `superseded` (même source, `format-v0.md` 3.3).

### 5.3 Note modifiée

Une section dont le texte change change d'identifiant. À la relecture de la note, ses valeurs sont gardées et **réancrées** : chaque citation retrouvée telle quelle dans une section actuelle de la même œuvre y est rattachée ; les autres sont marquées `stale` (gardées, montrées comme périmées, hors de la recherche et des fichiers `index/`). **Une section ne redevient « à remplir » (`extracted: null`) que si au moins une de ses valeurs est devenue périmée** (propriétaire, 2026-11-22) : la section actuelle qui a reçu les autres valeurs est marquée `refill` dans la fiche, jusqu'à ce qu'une extraction la remplisse ; une section sans aucune valeur vivante est aussi à remplir. Si toutes ses valeurs ont retrouvé leur citation dans le nouveau texte (une coquille corrigée hors des citations), elle garde sa fiche et n'est pas réextraite. Rien n'est supprimé sans un geste de l'utilisateur.

### 5.4 Citations dans le texte

Une citation acceptée relie une section (et le passage de sa citation) à une entrée `r-12` de la liste de fin ; l'entrée est déjà reliée à son œuvre citée par `cites` (`format-v0.md` 4.3). Le plugin n'écrit pas de `cites` nouveau : il ajoute à l'assertion `cites` existante les endroits du texte qui citent (affichés dans la fiche : « cité dans Results > Water table, 3 fois »).

## 6. Recherche : *small-to-big*

La recherche reste sur les passages (`PROTOCOL.md` 6). Pour un agent : `index/passages.jsonl` donne la section de chaque passage, `index/sections.jsonl` son texte entier ; c'est ce texte qu'un agent donne au LLM. Dans la vue de recherche : un bouton « Section » sous un passage ouvre la note au début de sa section (rien n'est envoyé à un LLM). **Choix proposé** : quand une section a une fiche acceptée, le résultat montre son rôle et son résumé sous le passage.

## 7. Plus tard (hors de la version 1)

- Œuvre citée qui est une note du coffre : proposer le passage de cette note qui soutient l'affirmation (recherche de la phrase citante dans les passages de la note citée, épisode `local-estimate`).
- Cases nouvelles (variables et valeurs, organismes, échelles…) : seulement si une mesure sur le jeu de questions en montre le besoin.
- Un serveur MCP compagnon, s'il existe un jour, est un projet à part (`PROTOCOL.md` 6).

## 8. Mesure

Avant d'accepter la phase 5 : sur le jeu de questions, comparer la recherche par passages seuls et par passages + section donnée entière (rappel de la réponse dans le texte rendu, à lecture égale) ; sur un échantillon d'œuvres extraites par un agent, la part des valeurs refusées (`quote-not-found`) et la part acceptées par le propriétaire à la relecture.

## 9. Citer par numéro de phrase (proposée le 2026-11-22, **acceptée par le propriétaire le même jour**, choix (a), (b), (d) acceptés, (c) changé : voir la fin)

**Pourquoi.** Sur les 4 œuvres de la mesure, un modèle local de 27 milliards de paramètres recopie mal : 25 citations introuvables, aucune inventée. 5 ne diffèrent que par la majuscule initiale, 11 par le balisage retiré ou simplifié (`*Betula*` → `Betula`, `CO<sub>2</sub>` ou `$CO_2$` → `CO2`, `yr<sup>-1</sup>` → `yr-1`), 1 par un point oublié (`et al`), 4 sont coupées ou recollées (une parenthèse sautée, une liste d'appels refermée trop tôt, un débris du convertisseur enjambé), 1 est une paraphrase, 3 citent le titre de l'article, qui n'est dans aucune section. Un agent qui donne un numéro de phrase au lieu de recopier ne peut faire aucune des 21 premières fautes.

**9.1 Le texte numéroté.** `index/sections.jsonl` gagne un champ `numbered` : le `text` de la section, chaque phrase précédée de son numéro entre crochets, `[P1]`, `[P2]`… (numéros propres à la section, à partir de 1). `text` ne change pas : un agent qui recopie le peut toujours, et l'identifiant de section (1.2) reste le même.

```json
{ "id": "s-3f9a1c02be77", "text": "Rewetting raised the water table. It rose to within 10 cm (Price et al., 2003).", "numbered": "[P1] Rewetting raised the water table. [P2] It rose to within 10 cm (Price et al., 2003).", "sentences": 2, … }
```

Une phrase est coupée par la règle de 4 (« Citation réduite à l'appel ») : `.`, `!` ou `?` suivi d'une espace et d'une majuscule, sauf après les abréviations et les initiales. Une phrase ne passe jamais d'un paragraphe à l'autre ; un tableau compte pour une seule phrase par ligne de tableau. **La règle de coupe fait partie du format** : la changer change les numéros, et demande donc une nouvelle version du format (le plugin réécrit `index/` ; un fichier déposé avec les anciens numéros d'une section dont le texte n'a pas changé serait mal lu, d'où la version).

**9.2 Ce que l'agent dépose.** Chaque valeur qui avait une `quote` peut avoir à la place `at` : un numéro de phrase (`"P4"`) ou une suite de phrases qui se suivent (`"P4-P6"`, 3 au plus). Une valeur a l'un ou l'autre, jamais les deux. Pour les cases d'une œuvre (3.5), dont les citations sont cherchées dans toutes ses sections, `at` nomme la section : `"s-3f9a1c02be77#P4"`.

```json
{
	"section": "s-3f9a1c02be77",
	"role": "result",
	"summary": { "text": "Rewetting raised the water table to near the surface.", "at": "P1-P2" },
	"entities": [ { "label": "water table", "facet": "property", "at": "P1" } ],
	"citations": [ { "marker": "Price et al., 2003", "reference": "r-12", "at": "P2" } ]
}
```

**9.3 Ce que fait le plugin.**
- Il remplace `at` par le texte exact des phrases nommées, pris dans la note : c'est la `quote` rangée et ancrée comme aujourd'hui (5). Rien ne change en aval : fiche, revue, ancres, recherche.
- **Entité** : il vérifie que le `label` est dans la phrase, par la comparaison de 4 (sans majuscules, balisage ni crochets de lien). L'ancre est posée sur le nom tel que la note l'écrit dans la phrase.
- **Citation** : il vérifie de même que le `marker` est dans la phrase.
- Codes nouveaux : `unknown-sentence` (un `at` mal formé, un numéro au-delà du nombre de phrases de la section, une suite de plus de 3 phrases ou à l'envers, une section inconnue dans `s-…#P4`), `label-not-in-sentence`. `marker-not-in-quote` vaut pour `at` comme pour `quote`. `quote-too-short` ne s'applique pas à `at` (une phrase est toujours entière). Chaque erreur refuse sa valeur seule (4).

**9.4 Ce qui ne change pas.** Les cases, rôles, facettes, limites de nombre et de longueur (3), le refus par valeur et le seuil de 20 % (4), l'épisode et la revue (5). Les fichiers déjà déposés avec `quote` restent valides.

**9.5 Mesure prévue après accord** (propriétaire, 2026-11-22) : les 4 mêmes œuvres avec ce modèle, une section par appel, température 0, sortie JSON contrainte par le serveur local (schéma où `at` suit le motif `^P\d+(-P\d+)?$`), puis la variante avec réflexion ; une seconde chance où l'on ne renvoie au modèle que les valeurs refusées avec leur raison ; part des valeurs refusées, et sur 10 sections, rôles, résumés et entités jugés à côté de ceux de Sonnet.

**Choix** (propriétaire, 2026-11-22) : (a) `at` à côté de `quote` ; les instructions données aux agents recommandent `at` par défaut, `quote` reste permis ; (b) au plus 3 phrases par valeur ; (c) **changé** : une seule comparaison partout, pour les noms, les appels et les citations recopiées, qui ignore les majuscules, le balisage et les crochets de lien Obsidian (4) ; l'ancre est toujours posée sur le texte original ; (d) un tableau, une phrase par ligne.

Dans `index/sections.jsonl` : `numbered` (le texte numéroté) et `sentences` (le nombre de phrases) s'ajoutent à la ligne de 2.
