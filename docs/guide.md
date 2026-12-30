# Graft — Guide d'utilisation

> Document vivant. À mettre à jour dès que l'installation ou l'usage change
> (voir la règle dans `CLAUDE.md`).
> Dernière mise à jour : v0.1 (POC).

## 1. Prérequis (une seule fois)

- **Node.js** + **pnpm** — https://pnpm.io
- **Rust** (stable) — https://www.rust-lang.org/tools/install
- Les **prérequis Tauri** de ton OS — https://tauri.app/start/prerequisites/

## 2. Installation

```bash
pnpm install
```

## 3. Lancer l'application

```bash
pnpm tauri dev
```

Cette commande fait tout :
1. démarre le frontend (Vite) sur `localhost:1420` ;
2. compile le backend Rust — **long au premier lancement** (quelques minutes),
   quasi instantané ensuite ;
3. ouvre la fenêtre desktop **Graft**.

Le rechargement à chaud est actif : une modif dans `src/` se recharge
immédiatement ; une modif dans `src-tauri/` recompile le Rust.

> **`command not found: cargo` ?** La session ne voit pas Rust. Lance
> `source "$HOME/.cargo/env"` puis relance, ou ouvre un nouveau terminal.

## 4. Utiliser Graft

### Écran d'accueil
Au lancement, Graft affiche l'**accueil** (« Your database, mapped. ») :
créer un projet, ouvrir un fichier `.graft`, ou reprendre un projet récent.

- **New project** ouvre une modale en deux temps :
  - **Nom** du projet et **emplacement** (par défaut `~/Documents/Graft`,
    modifiable via *Browse*) ;
  - **Moteur** : **SQLite**, **PostgreSQL** ou **MySQL** (MariaDB fonctionne
    aussi) ;
  - pour **SQLite**, deux cartes au choix : **Nouvelle base** (Graft crée
    `<nom>.db` à côté du projet) ou **Base existante** (choisis un fichier
    `.db`/`.sqlite`, par exemple `data/sample.db`) ;
  - pour **PostgreSQL / MySQL**, un formulaire : hôte, port (5432 / 3306 par
    défaut), base, utilisateur, mot de passe et chiffrement TLS (*Off*, *If
    available*, *Required*). **Test connection** vérifie tout de suite et
    affiche la version du serveur, ou l'erreur exacte. Le mot de passe est rangé
    dans le **trousseau du système** (Trousseau macOS, Gestionnaire
    d'identification Windows), jamais dans le fichier `.graft` : tu peux donc
    committer et partager le projet sans risque ;
  - **Tunnel SSH** : coche *Connect through an SSH bastion* quand le serveur
    n'est joignable que par un bastion, puis indique l'hôte, le port (22) et
    l'utilisateur SSH. Graft lance le client `ssh` du système (fourni avec macOS
    et Windows 10+) avec **tes clés, ton agent et ton `~/.ssh/config`** : aucun
    mot de passe SSH n'est demandé, il faut donc une clé autorisée sur le
    bastion. L'hôte et le port du formulaire sont alors vus depuis le bastion
    (souvent une adresse privée). À la première connexion, la clé du bastion est
    acceptée et ajoutée à `known_hosts` ; une clé qui change ensuite est
    refusée. Le tunnel reste ouvert tant que Graft tourne ;
  - **Connexions enregistrées** : chaque connexion serveur qui a fonctionné est
    retenue et proposée en haut du formulaire. Un clic remplit tout, mot de
    passe compris (il reste dans le trousseau, partagé entre les projets) ; la
    croix l'oublie sans casser les projets qui l'utilisent. Le crayon la
    **nomme** (« Production », « Staging ») : le nom s'affiche dans la liste et
    dans la barre d'état des projets qui l'utilisent. Le bouclier la marque
    **production** : un badge rouge l'annonce dans la barre d'état, et tout bloc
    qui peut modifier la base (`INSERT`, `UPDATE`, `DELETE`, `CREATE`,
    `DROP`…) demande confirmation avant de partir ; une chaîne ou *Run all* ne
    demande qu'une fois. Les simples lectures (`SELECT`, `SHOW`, `EXPLAIN`)
    passent sans question. **Claude ne modifie jamais un serveur marqué
    production**, quels que soient la base et l'utilisateur, même dans un projet
    où il a le droit d'écrire ; oublier une
    connexion marquée retire la marque, donc Graft le demande d'abord. Si tu
    modifies
    l'hôte, le port, la base ou l'utilisateur, le mot de passe n'est plus
    partagé et tu dois le retaper ;
  - **Canvas d'exemple** : le projet démarre avec trois blocs déjà reliés
    (création du schéma → données de test → requête de rapport), écrits pour le
    moteur choisi. Coché par défaut pour SQLite, décoché pour un serveur (il
    créerait deux petites tables `customers` et `orders` dans ta base).

  À la validation, le projet est **créé et sauvegardé immédiatement**
  (`<emplacement>/<nom>.graft`). Un projet existant n'est **jamais écrasé** :
  si le nom est déjà pris à cet emplacement, la création est refusée. Le nom ne
  peut pas contenir de séparateur de chemin ni les caractères interdits par
  Windows (`: * ? " < > |`).
- **Projets récents** : des cartes avec le nom, la base et la date d'ouverture.
  Clique pour **rouvrir**, ou retire un projet de la liste via sa croix. Un
  projet dont le fichier a disparu est signalé. Au-delà de 6 projets, un champ
  de recherche apparaît.
- **Open file…** ouvre un `.graft` existant où qu'il soit.

### Le projet ouvert
- **Barre du haut** : bouton d'accueil, **nom du projet** (clic → réglages du
  projet), **puce de la base** (fichier ou `utilisateur@hôte:port/base` ; vert =
  connectée, orange = fichier introuvable ou serveur injoignable),
  **+ Block** (menu des types), **Zone**, **Run all**, bascule des
  **dépendances détectées**, **Import**, recherche (⌘K), **Save**, zoom. Dans
  une fenêtre étroite, *Zone*, *Note* et *Run all* ne gardent que leur icône.
- **Page vide** : une carte rappelle les gestes de base (double-clic, clic
  droit, glisser un lien, `?`), propose un bloc *Query*, *Migration* ou
  *Procedure*, et, quand une base est liée, de **partir de la base** : diagramme
  du schéma, schéma en SQL (si la base a des tables), zone de diagnostic ou
  import d'un fichier.
- **Réglages du projet** (clic sur le nom ou sur la puce) : renommer le projet,
  voir l'état de la base (nombre de tables, ou l'erreur), **revérifier**,
  changer de fichier SQLite, **modifier la connexion serveur** (laisser le mot
  de passe vide garde celui du trousseau), reprendre une **connexion
  enregistrée** du même moteur, ou même **changer de moteur**. Rien
  n'est appliqué avant *Use this connection*.
- **Serveur injoignable** : la puce passe à l'orange et une notification donne
  l'erreur. Tu peux continuer à travailler ; les exécutions réessaient à chaque
  fois.
- **Base introuvable** : si le fichier SQLite n'existe plus, Graft ne le recrée
  **pas** en silence. La puce passe à l'orange et l'exécution est bloquée avec
  un message clair ; choisis le nouveau fichier depuis la puce ou les réglages.
- **Notifications** : les succès, erreurs et avertissements s'affichent en bas
  à droite sous forme de petites notifications (plus de fenêtres `alert`).
- **Sauvegarde** : **Save** ou **⌘S / Ctrl+S** enregistre tout le projet
  (pages, blocs, liens, favoris) dans le `.graft`. Un **point** après le nom du
  projet signale des modifications non sauvegardées (SQL, position ou taille des
  blocs, liens, pages, favoris…). Exécuter une requête n'en est pas une. Ouvrir
  un autre projet, revenir à l'accueil ou fermer la fenêtre demande alors
  confirmation. La **sauvegarde automatique** (active par défaut) enregistre
  le projet une seconde et demie après la dernière modification ; palette ⌘K →
  *Turn auto-save off* pour la couper.
- **Fichier modifié hors de Graft** (un `git pull`, un autre éditeur) : quand la
  fenêtre revient au premier plan, et avant chaque sauvegarde, Graft compare le
  `.graft` sur le disque à celui qu'il a écrit. S'il a changé et que rien n'est
  en attente, le projet est **rechargé** (sur la même page) avec une
  notification. S'il reste des modifications non sauvegardées, Graft demande :
  *Reload* les abandonne, sinon ta version est gardée et la prochaine
  sauvegarde remplacera celle du disque. Une sauvegarde n'écrase donc jamais
  sans prévenir un changement venu d'ailleurs.

### Les blocs SQL
1. **Créer un bloc** : **+ Block** dans la barre (choix du type), **double-clic
   sur le fond** du canvas (crée une requête à cet endroit), ou **clic droit sur
   le fond** → *New query / migration / …*.
2. **Écrire du SQL** dans l'éditeur du bloc (coloration et autocomplétion des
   tables, colonnes, avec leur type, fonctions et mots-clés par le serveur de
   langage **sql-language-server**, intégré à Graft : rien à installer ; alias
   compris : `o.` propose les colonnes de `orders o` ; la barre d'état indique
   *SQL server* quand il répond, sinon Graft complète lui-même ; sur PostgreSQL, `status = '` ou `status IN ('open', '` propose
   les valeurs du type énuméré de la colonne). Une table qui n'existe ni dans la base ni dans un bloc de la page
   est **soulignée en orange** dès la frappe (faute de frappe probable), de même
   qu'une colonne qualifiée absente de sa table (`o.totl` pour `orders o`) ; le
   survol dit pourquoi, et rien n'empêche d'exécuter. **Survoler le nom d'une
   table** affiche ses colonnes, leurs types et valeurs par défaut
   (`char(2) = 'eu'`), ses clés (PK, FK → cible) et,
   sur PostgreSQL et MySQL, une estimation de son nombre de lignes
   (`≈ 1.2K rows`, tirée des statistiques du serveur ; aussi au survol de la
   table dans l'explorateur).
   **⌘-clic / Ctrl-clic** sur un nom de table centre la vue sur le bloc de la
   page qui la crée (`CREATE TABLE`), comme « aller à la définition ».
3. **Exécuter** : le bouton rond ▶ du bloc, ou **⌘↵ / Ctrl+Enter** dans
   l'éditeur. Avec du texte **sélectionné**, ⌘↵ n'exécute que la sélection
   (l'historique la marque « selection », sans bouton Restaurer). Le statut s'affiche dans l'en-tête : *Ready*, *Queued*, *Running*,
   *Done*, *Error*. Un `SELECT` affiche ses lignes, une autre instruction le
   nombre de lignes affectées. Les instructions qui modifient le schéma
   rafraîchissent automatiquement l'explorateur, et une notification résume
   ce qui a changé (« Schema changed: +1 table, 1 altered », avec le détail :
   tables créées ou supprimées, colonnes ajoutées, supprimées ou retypées,
   index et triggers). Une chaîne ou *Run all* ne le fait qu'une fois, à la fin.
4. **En-tête du bloc** :
   - le chevron replie ou déplie le bloc ;
   - le **badge de type** (Query, Migration, Procedure, Trigger, View, Script)
     ouvre un menu pour changer de type ;
   - **double-clic sur le titre** pour le renommer ;
   - le menu **⋯** regroupe toutes les actions : Run, *Run chain from here*,
     *Run up to here*, Duplicate, Rename, *Save as favorite…*, *Run history…*,
     *Explain plan*, *Format SQL*, *Tags…*,
     *Show result in a separate block*, génération d'INSERT, Delete. Le même
     menu s'ouvre au **clic droit** sur le bloc.
   - **Migrations appliquées** : un bloc de type *Migration* affiche à côté de
     son titre où il en est sur la base du projet : *Pending* (pas encore
     appliqué), *Applied 2 h ago* (survol : base et date exactes), *Edited
     since applied* en orange (son SQL a changé depuis ; une simple remise en
     forme ne compte pas) ou *Applied elsewhere* (appliqué sur une autre base
     que celle du projet). Exécuter le bloc **en entier** sans erreur le marque
     appliqué ; exécuter une sélection, non. *Mark as applied* (menu ⋯) le
     marque à la main, pour une migration passée par un autre outil ; *Mark as
     not applied* l'oublie. La barre d'état compte les migrations restantes de
     la page, et son bouton **Run** (ou *Run pending migrations* dans la
     palette et le menu Block) les exécute dans l'ordre de *Run all*, en
     s'arrêtant à la première erreur. Ce suivi est enregistré dans le
     `.graft` : c'est la mémoire du projet, pas une table de la base.
     *Draft rollback* (menu ⋯ d'une migration) ouvre à côté un bloc *script*
     qui défait la migration, dernière instruction d'abord : `CREATE TABLE` →
     `DROP TABLE`, index, vues, triggers, séquences, types, `ADD COLUMN` /
     `ADD CONSTRAINT` → `DROP …`, renommages inversés. Ce que le SQL seul ne
     permet pas de défaire (données modifiées, `DROP`, changement de type,
     `CREATE OR REPLACE`) y figure en commentaire *To undo by hand*. Le
     brouillon n'est ni lié ni exécuté : relisez-le avant de le lancer.
   - **Move to <page>** (quand le projet a plusieurs pages) déplace le bloc, et
     son bloc résultat, vers cette page ; ses liens avec les blocs restés sur
     la page d'origine sont retirés, car un lien relie deux blocs d'une même page.
   - **Split into one block per statement** découpe un script en un bloc par
     instruction (les commentaires suivent l'instruction qu'ils précèdent),
     empilés sous l'original et reliés par des liens d'exécution : *Run chain*
     les exécute toujours dans l'ordre, et ce qui suivait le bloc suit
     désormais le dernier morceau. Un trigger ou une routine au corps
     `BEGIN … END` n'est pas découpé (les `;` internes ne terminent rien) ; un
     corps PostgreSQL entre `$$` reste entier.
   - À l'inverse, sélectionner plusieurs blocs puis clic droit → **Merge into
     one block** les réunit en un seul script, dans l'ordre d'exécution (liens
     puis lecture), dans le premier d'entre eux ; les liens vers les autres
     blocs suivent (un lien qui créerait une boucle est retiré).
   - **Run history…** liste les exécutions du bloc depuis l'ouverture du projet
     (20 dernières) : heure, résultat (lignes, durée ou erreur) et SQL exécuté.
     *Restore SQL* remet une ancienne version dans le bloc. L'historique n'est
     pas enregistré dans le fichier.
   - **Format SQL** (⇧⌥F / Shift+Alt+F dans l'éditeur) remet le SQL en forme
     dans le dialecte de la base : une clause par ligne, mots-clés en
     majuscules, références `{{favori}}` intactes. ⌘Z / Ctrl+Z annule. Un SQL
     illisible pour le formateur est laissé tel quel, avec un message.
   - **Tags…** ajoute des étiquettes au bloc (`perf`, `v2.3`, `to-review`…),
     séparées par des virgules ou des espaces, ou reprises d'un clic parmi
     celles déjà utilisées dans le projet. Elles s'affichent sous l'en-tête du
     bloc ; un clic sur l'une d'elles filtre la liste des blocs de la sidebar.
     Les tags sont enregistrés dans le projet et la palette les cherche
     (`#perf`).
   - **Explain plan** ouvre à droite un bloc « Plan · … » qui montre comment la
     base exécuterait la requête, sans l'exécuter. Sur PostgreSQL et SQLite le
     plan s'affiche en arbre : chaque étape avec ses lignes estimées (et, sur
     PostgreSQL, son coût et sa part du coût total) ; les lectures complètes
     d'une table sont surlignées en orange, c'est souvent là qu'il manque un
     index. Seule la première instruction du bloc est expliquée. Sur MySQL, le
     plan reste un tableau.
   - **Explain analyze** (PostgreSQL) fait pareil en **exécutant** la requête :
     chaque étape montre aussi ses lignes et son temps réels, la barre suit la
     part du temps total, et un nombre de lignes réel très loin de l'estimation
     (×10 ou plus) est surligné en orange, signe de statistiques périmées
     (`ANALYZE` la table). Comme la requête s'exécute vraiment, l'action est
     grisée pour une instruction qui modifie des données.
   - **Refresh every 5 s / 30 s / 1 min** (menu ⋯, sauf migrations) relance
     le bloc tout seul, pour surveiller ce qui bouge : sessions actives,
     verrous, longueur d'une file, retard de réplication. Une pastille bleue
     *↻ 5 s* dans l'en-tête le rappelle ; un clic dessus (ou sur l'entrée
     cochée) l'arrête. Réservé au SQL en lecture seule. Le rafraîchissement
     s'arrête de lui-même si une exécution échoue, si le SQL se met à écrire,
     ou si le bloc quitte le canvas (supprimé, autre page, autre projet). Il
     saute un tour tant que le bloc tourne encore, que la fenêtre est
     cachée ou que tu modifies ses lignes (la pastille affiche *Paused*), et ne dure que la session : rouvrir un projet ne lance rien.
5. **Résultats** : sous l'éditeur, avec trois vues au choix (**Table**, **JSON
   tree** pour les données imbriquées, **Chart**, et **Plan** quand le résultat
   est un plan d'exécution). Les résultats peuvent aussi
   vivre dans un **bloc résultat séparé**, relié au bloc source par un lien
   « résultat » et déplaçable librement.
   - **Script à plusieurs résultats** : quand plusieurs instructions d'un
     bloc renvoient des lignes (`SELECT …; SELECT …;`), des boutons **1, 2,
     3…** apparaissent à gauche de la barre du résultat ; le dernier est
     affiché d'abord, un clic montre celui d'une autre instruction (le survol
     donne son nombre de lignes). Les exports, la référence et les INSERT
     générés portent sur le résultat affiché. Jusqu'à 20 résultats par
     exécution sont gardés.
   - La table est paginée. **Clic sur un en-tête** : tri croissant, puis
     décroissant, puis ordre d'origine (nombres par valeur, texte dans l'ordre
     naturel, NULL toujours en dernier). Dès 10 lignes, un champ **Filter
     rows…** ne garde que les lignes contenant tous les mots tapés (Échap
     l'efface). Tri et filtre ne changent que l'affichage, pas la requête.
   - **Copier ou exporter tout le résultat** (menu ⋯ du bloc ou du bloc
     résultat) : *Copy result as CSV / JSON / Markdown*, *Export result
     (.csv / .json)…*. Le Markdown donne un tableau prêt à coller dans un
     ticket, une pull request ou un wiki.
     Le CSV s'ouvre dans un tableur ; NULL y devient une cellule vide. Seules les
     lignes récupérées (5 000 au plus) sont incluses, Graft le signale.
     Ces copies, comme *Copy INSERTs*, donnent les valeurs lues dans la base :
     les modifications en attente n'y sont pas.
   - **Comparer à une référence** : menu du bloc → *Keep this result as
     baseline* garde le résultat affiché ; aux exécutions suivantes, une ligne
     « Since baseline » résume l'écart (`+2 rows, −1 row, 3 changed`), les
     lignes ajoutées sont en vert, les cellules modifiées en orange (l'ancienne
     valeur au survol) et les lignes disparues barrées en fin de tableau. Les
     lignes sont appariées par clé primaire quand le résultat vient d'une seule
     table qui en a une, sinon ligne entière contre ligne entière. La référence
     ne dure que la session ; *Clear the baseline* l'oublie.
   - **Clic droit sur une cellule** → **View value…** ouvre la valeur entière
     dans une fenêtre (texte long replié à la ligne, JSON mis en forme, nombre
     de caractères, bouton *Copy*) : pratique pour une colonne JSON ou JSONB.
     **View row as record…** (cellule ou numéro de ligne) affiche la ligne en
     **fiche**, une colonne par ligne, pour lire une table large de haut en bas ;
     *Previous* / *Next* passent aux lignes voisines, dans l'ordre affiché (tri
     et filtre compris).
     Le même menu permet aussi de copier la valeur, la ligne (JSON, TSV,
     INSERT), une clause `WHERE`, un modèle `UPDATE`… et d'ouvrir la ligne
     seule dans un bloc (*Open row in new block*).

   - **Modifier les lignes dans le tableau** : change autant de cellules que
     tu veux, ajoute et supprime des lignes, puis relis le tout dans **un seul
     bloc**. Rien ne s'écrit en base tant que tu n'exécutes pas ce bloc.
     - **Modifier** : double-clic sur une cellule. Entrée garde la valeur, Tab
       passe à la cellule suivante, Maj+Entrée va à la ligne, Échap abandonne.
       **NULL** et **Empty** (texte vide) sont deux boutons distincts. La
       cellule est surlignée, l'ancienne valeur s'affiche au survol.
     - **Ajouter** : *Add row* sous le tableau, ou clic droit → *Duplicate
       row*. La nouvelle ligne est verte, en tête ; une colonne laissée à
       *default* (ou *auto*) est remplie par la base, *required* signale une
       colonne à renseigner.
     - **Supprimer** : la corbeille à la place du numéro de ligne, au survol.
       La ligne reste visible, barrée en rouge, jusqu'à l'exécution. Une ligne
       modifiée puis supprimée est seulement supprimée.
     - **Annuler** : la flèche ↶ d'une cellule ou d'une ligne annule ce seul
       changement (retaper l'ancienne valeur aussi) ; *Discard all* les annule
       tous, après confirmation.
     - **Relire et exécuter** : *Review SQL* ouvre à côté un bloc « Changes to
       … » : une transaction, un seul `UPDATE` par ligne modifiée. Il suit le
       tableau tant que tu ne modifies pas son SQL à la main ; *Show SQL* y
       ramène. Une fois exécuté, le tableau relit ses lignes. **Si une
       instruction échoue** (doublon de clé…), aucun changement n'est appliqué,
       et tes modifications restent dans le tableau pour les corriger.
     - **Exactement ces changements** : Graft vérifie avant de valider que
       chaque instruction a touché **une ligne et une seule**. Une ligne
       supprimée entre-temps par quelqu'un d'autre annule tout, et l'erreur
       montre l'instruction en cause. Même chose pour une clé `real` / `float`
       que le résultat arrondit (`0.1`) : la base ne la retrouve pas. Autres
       causes possibles : une autre suppression du même bloc a déjà emporté la
       ligne (`ON DELETE CASCADE`, par exemple un parent et son enfant dans la
       même table : ne supprime que le parent), ou un trigger l'a ignorée. Ce
       contrôle ne vaut plus si tu modifies le SQL du bloc à la main.
     - **Appliqué une seule fois** : le bloc affiche *Applied* et garde son SQL,
       aussi après réouverture du projet. *Run all*, les chaînes et les zones
       laissent toujours de côté un bloc de changements, appliqué ou non (un
       message le dit) : il ne part que si tu le lances lui-même. Le relancer
       demande confirmation, car les lignes ajoutées le seraient deux fois.
     - Tri, filtre et pagination ne changent pas la ligne visée. Dans un script
       à plusieurs résultats, chacun a ses propres modifications.

     Un résultat n'est modifiable que s'il lit **une seule table**, colonnes
     telles quelles, **avec sa clé primaire** (typiquement
     `SELECT * FROM table`). Sinon la barre sous le tableau affiche
     *Read-only* et la raison : jointure, regroupement, colonne calculée, vue,
     table sans clé primaire…

     Dans un résultat modifiable, certaines cellules ne le sont pas ; l'infobulle
     dit pourquoi :
     - une **colonne calculée** par la base (`GENERATED ALWAYS AS`, identité
       `ALWAYS`) : remplie toute seule (*auto*) dans une nouvelle ligne ;
     - une **valeur binaire** affichée `<16 bytes>` (SQLite, MySQL) : le résultat
       n'en a que l'étiquette. *Duplicate row* la laisse de côté et l'indique par
       *not copied*. PostgreSQL envoie les octets eux-mêmes (`\x00ff`) : ils se
       copient et se modifient ;
     - toute une ligne dont la **clé est NULL** (possible en SQLite) : rien ne la
       distingue des autres lignes sans clé. Un cadenas remplace la corbeille.

     **MySQL avec `autocommit = 0`** : une transaction est toujours ouverte, donc
     le bloc de changements est refusé. Pour en sortir : *Commit* ou *Rollback*
     dans la barre d'état, exécute `SET autocommit = 1`, puis relance le bloc.

     **Ne rien perdre** : relancer la requête (bouton, raccourci, chaîne,
     zone, *Run all*), changer la base du bloc, **changer la connexion** de
     cette base ou la retirer du projet, supprimer la page, fermer le projet ou quitter Graft demande confirmation
     tant que des changements attendent. Si tu acceptes de les perdre, leur bloc
     est vidé : il ne peut plus les écrire. S'il a été modifié à la main, son SQL
     est gardé, et le lancer demande confirmation. Changer de page les garde. Supprimer le bloc ne demande rien :
     l'annulation du canvas le ramène avec eux. Ils ne sont **pas enregistrés
     dans le `.graft`**.

     **Jamais dans la mauvaise base** : quand la connexion pointe vers une autre
     base (préproduction → production, autre fichier SQLite), les lignes déjà
     affichées viennent de l'ancienne : elles ne se modifient plus tant que la
     requête n'est pas relancée. Une autre façon d'atteindre la même base (mot de
     passe, TLS, nom, marque *production*) ne coûte rien. Et quand lancer un bloc
     de changements demande confirmation, la question nomme la base où il va
     écrire ; si ce n'est pas celle d'où viennent ses lignes, elle est toujours
     posée.
   - **Arrêter une session** (PostgreSQL, MySQL) : sur une ligne qui montre
     une session (*Running queries*, *Blocked sessions*, *Open transactions*
     des diagnostics, ou toute requête avec une colonne `pid`, `blocking_pid`,
     `session_id`…), clic droit → *Stop session 4242 (pid) → new block* ouvre
     `SELECT pg_cancel_backend(4242);` (ou `KILL QUERY 4242;`). Terminer toute
     la session (`pg_terminate_backend`, `KILL`) y figure en commentaire, car
     cela annule aussi sa transaction. Rien n'est exécuté avant votre clic.
6. **Redimensionner** : approche le curseur d'un bord ou d'un coin du bloc
   sélectionné. La taille est enregistrée dans le `.graft`.
7. **Supprimer** : **Suppr / Backspace** sur un bloc sélectionné, ou *Delete*
   dans son menu. Son bloc résultat et ses liens partent avec lui.

### Plusieurs bases dans un projet
Un projet a sa **base principale** et peut en avoir d'autres : une base de
reporting, une copie de staging, une ancienne base à migrer… Dans les réglages
du projet, section **Other databases** → *Add a database* : un nom, puis un
fichier SQLite ou un serveur PostgreSQL / MySQL (mot de passe dans le trousseau,
comme pour la principale).

- Dès deux bases, un sélecteur apparaît **en haut de l'explorateur** : il
  choisit la base montrée (tables, routines, séquences…) et celle où tournent
  les **nouveaux blocs**. La palette propose aussi *Explore database: …*.
- Chaque bloc affiche **sa base** dans son en-tête ; un clic en choisit une
  autre. Le plan, le brouillon de rollback et le SQL tiré de ses résultats
  visent la base du bloc.
- La complétion et les tables soulignées suivent la base explorée : un bloc
  d'une autre base n'est pas souligné à tort. Les liens de dépendance ne relient
  que des blocs d'une même base.
- Pour déplacer une base ajoutée (autre fichier, autre serveur, autre compte),
  clique sur le crayon de sa ligne dans les réglages : ses blocs la suivent,
  son nom ne change pas, et sa session repart de zéro. Des modifications de
  lignes en attente demandent confirmation avant d'être perdues.
- Retirer une base (réglages, corbeille) ne touche pas à la base elle-même.
  Ses blocs restent sur le canvas mais refusent de tourner, avec un message,
  tant que tu ne leur en choisis pas une autre : jamais d'exécution sur la
  mauvaise base par défaut.

### Session partagée
Les blocs d'une même base travaillent dans **la même session**, comme une
console SQL (une session par base du projet) : un `SET search_path`, une table temporaire ou une transaction
ouverte dans un bloc (`BEGIN`) est toujours là dans le suivant (`COMMIT` ou
`ROLLBACK`). Pratique pour préparer une migration, la vérifier, puis la valider
ou l'annuler.

Tant qu'une transaction est ouverte, la barre d'état affiche **Transaction
open** en orange (avec le nom des bases concernées quand le projet en a
plusieurs), avec deux boutons : **Commit** valide les changements,
**Rollback** les annule. La palette propose aussi *Commit transaction* et
*Roll back transaction* tant qu'elle est ouverte. Impossible d'oublier un `BEGIN` resté ouvert.

Un bloc écrit comme **une transaction entière** (`BEGIN; … COMMIT;`) est
appliqué en entier ou pas du tout : si une instruction échoue, Graft annule la
transaction au lieu de la laisser ouverte. Si une transaction est **déjà**
ouverte, un tel bloc refuse de tourner : ni ton `BEGIN` ni ton travail en cours
ne sont validés ou annulés à ton insu.

**Reset session** (réglages du projet, palette ⌘K ou menu *Block*) repart d'une
session neuve : tables temporaires et réglages disparaissent, une transaction
en cours est annulée. C'est aussi fait automatiquement quand tu fermes ou
changes de projet.

**Annuler une requête longue** (SQLite, PostgreSQL, MySQL) : pendant qu'un bloc
s'exécute, son bouton ▶ devient ■ ; clique dessus pour interrompre
l'instruction. Pendant *Run all*, le bouton devient **Stop**. Aussi dans la
palette ⌘K et le menu *Block* (*Cancel Running Query*). Le bloc passe en
erreur et la chaîne s'arrête ; la session reste ouverte (sur PostgreSQL, une
transaction en cours est avortée : termine-la par `ROLLBACK`).

### Relier les blocs
Les liens donnent un **sens** au canvas : ils décrivent l'ordre d'exécution.

- **Tirer un lien** : survole un bloc, des poignées apparaissent au milieu de
  chaque bord. Tire depuis l'une d'elles et lâche **n'importe où sur un autre
  bloc** : tout le bloc sert de cible. Le lien s'accroche toujours au bord qui
  fait face à l'autre bloc, et se replace tout seul quand tu déplaces les blocs.
- **Lâcher dans le vide** crée directement un **nouveau bloc relié**, à
  l'endroit du lâcher.
- Graft **refuse** (avec un message) un lien vers soi-même, un doublon, un lien
  vers un bloc résultat, ou un lien qui créerait une **boucle**.
- Il existe quatre sortes de liens :
  - **Exécution** (trait plein, flèche) : « B s'exécute après A ». Ce sont les
    seuls que tu dessines ;
  - **Résultat** (pointillé) : relie un bloc à son bloc résultat séparé ;
  - **Dépendance détectée** (pointillé discret) : Graft lit le SQL et relie
    automatiquement le bloc qui **crée** une table ou une vue à ceux qui
    l'**utilisent**, et le bloc qui crée une fonction ou une procédure à ceux
    qui l'**appellent** (`add_tax(total)`, `CALL refresh_stats()`). Ces liens ne sont pas enregistrés, ils sont recalculés en
    permanence. Ils s'affichent ou se masquent avec le bouton de la barre (ou le
    clic droit sur le fond). Clic droit sur l'un d'eux → *Turn into an execution
    link* pour le transformer en vrai lien d'exécution.
  - **Clé étrangère** (trait plein turquoise, entre deux tables dessinées) :
    voir *Diagramme du schéma* ci-dessous.
- **Sélectionner un lien d'exécution** (clic) affiche une petite barre :
  **légende** (crayon, ou double-clic sur le lien), **condition** (branche),
  **inverser le sens**, **supprimer**. Le clic droit propose les mêmes actions. **Suppr** supprime le
  lien sélectionné.
- **Exécuter une chaîne** :
  - **Run chain from here** (bouton dans l'en-tête quand le bloc a des
    successeurs, ou **⇧⌘↵ / Shift+Ctrl+Enter**) exécute le bloc puis tous ceux
    qui en dépendent ;
  - **Run up to here** exécute d'abord tous les blocs en amont, puis le bloc ;
  - **Run all** (barre du haut) exécute tous les blocs de la page, sauf les
    blocs de changements de lignes (*Changes to …*), qui se lancent un par un.

  L'ordre suit les liens (un bloc passe toujours après ceux qui le précèdent),
  puis l'ordre de lecture (de haut en bas, de gauche à droite) pour les blocs
  indépendants. Les blocs en attente passent en *Queued*, le lien s'anime
  pendant que sa source s'exécute, et la chaîne **s'arrête à la première
  erreur**.
- **Liens conditionnels** : le bouton branche d'un lien sélectionné passe de
  *toujours* à **if rows** (B ne s'exécute que si A a renvoyé ou modifié des
  lignes), puis à **if no rows** (seulement s'il n'en a renvoyé ni modifié
  aucune), puis revient à *toujours*. Le lien devient pointillé, avec une
  pastille orange. Exemple : un bloc de vérification
  `SELECT … WHERE <problème>` relié *if no rows* à la migration ne la laisse
  passer que si la vérification ne trouve rien. Un bloc dont la condition
  n'est pas remplie est **sauté**, comme tout ce qui le suit ; les branches
  indépendantes continuent, et une notification liste les blocs sautés.
  Inverser un lien retire sa condition.
- **Erreurs** : le message du moteur s'affiche sous l'éditeur. Quand Graft sait
  où se trouve le problème (toujours sur PostgreSQL, souvent sur MySQL et
  SQLite), le mot fautif est **souligné en rouge** dans l'éditeur et le message
  commence par un bouton **Line n** qui le sélectionne. Le soulignement
  disparaît dès que tu modifies le SQL.

### Diagramme du schéma
Les tables de la base peuvent être **dessinées sur le canvas**, à côté des blocs
qui les utilisent :

- Le bouton **schéma** (icône réseau) de la section *Schema* de la sidebar, la
  palette (*Draw schema diagram*) ou *Block → Draw Schema Diagram* ouvre une
  **nouvelle page** avec toutes les tables, reliées par leurs **clés
  étrangères** (le lien porte les colonnes, par exemple `customer_id → id`). Les
  tables référencées sont à gauche, celles qui les référencent à droite.
- Au survol d'une table dans la sidebar, le bouton **+** la pose sur la page
  courante. Chaque bloc qui lit cette table y est alors relié par un lien de
  dépendance : on voit d'un coup d'œil quelles requêtes, migrations ou procédures
  la touchent.
- Une table dessinée affiche ses colonnes (clé primaire, clé étrangère, type),
  lues depuis la base : après une migration, *Refresh schema* la met à jour.

### Schéma en SQL
Le bouton **code** de la section *Schema* (à côté du diagramme), la palette
(*Open schema as SQL*) ou *Block → Open Schema as SQL* ouvre un **bloc script**
avec tout le schéma reconstruit : les types énumérés (PostgreSQL), chaque `CREATE TABLE` (clés, `CHECK`, index)
dans un ordre où une table passe avant celles qui la référencent, puis les vues.
Rien n'est exécuté : c'est un point de départ pour recréer la base ailleurs, la
versionner ou la relire. Les colonnes calculées, écrites comme des colonnes
ordinaires, sont nommées en tête. Les routines et triggers n'y sont pas : ouvre chacun
depuis l'explorateur (*Open definition*).
  **Double-clic sur son en-tête** ouvre un aperçu de ses lignes ; la corbeille
  la retire du canvas (la table reste dans la base).

### Comparer le schéma avec une autre base
Dans la palette, **Compare schema with …** compare le schéma de la base du
projet avec celui d'une autre base du **même moteur** : une connexion
enregistrée (PostgreSQL, MySQL) ou, pour SQLite, *Compare schema with a SQLite
file…*. Les écarts sont écrits dans une **note** posée au milieu de la vue :
tables présentes d'un seul côté, et par table les colonnes, index et triggers
d'un seul côté, ou les colonnes dont le type ou le `NOT NULL` diffère (« integer
there, numeric here »). Si les deux schémas sont identiques, un message le dit.
C'est un constat de dérive : rien n'est exécuté sur l'une ou l'autre base.

### Explorateur de schéma (sidebar)
Les sections de la sidebar se replient individuellement ; ⌘B / Ctrl+B masque ou
affiche toute la sidebar.

- **Schema** : les tables de la base, avec leurs colonnes, leur type, des
  icônes pour les clés primaires et étrangères, puis leurs **index** (colonnes
  ou expression, *primary key* / *unique* / *index*). Sur PostgreSQL, s'il y a
  plusieurs schémas, les tables sont rangées par schéma : ceux du
  `search_path` (souvent `public`) d'abord et dépliés, les autres repliés. Une
  table hors `search_path` s'écrit `schema.table`, et c'est ce que Graft génère.
  Les **triggers** de chaque table apparaissent sous ses index (moment et
  événements, par exemple *before insert or update*).
- **Types** (PostgreSQL) : les types énumérés (`CREATE TYPE … AS ENUM`) et
  leurs valeurs, dans l'ordre déclaré. Double-clic : leur `CREATE TYPE` dans un
  nouveau bloc. Le *Schéma en SQL* les crée avant les tables.
- **Vues matérialisées** (PostgreSQL) : listées avec les tables et vues, avec
  leur propre icône. Clic droit → **Refresh** ouvre un `REFRESH MATERIALIZED
  VIEW` dans un bloc script, à exécuter quand vous le décidez ; *Drop* génère
  bien un `DROP MATERIALIZED VIEW`.
- **Séquences** (PostgreSQL) : chaque séquence avec son type, son pas s'il
  n'est pas 1, et la colonne qu'elle alimente (`serial`, `identity`).
  Double-clic : `last_value` et `is_called` dans un bloc. Clic droit → pour une
  séquence liée à une colonne, **Resync with its column** prépare un `setval`
  juste après la plus grande valeur de la colonne (le remède classique après un
  import qui a fourni les identifiants) ; pour une séquence libre, **Restart…**
  prépare un `ALTER SEQUENCE … RESTART` à compléter. Rien n'est exécuté sans
  vous.
- **Routines** (PostgreSQL, MySQL) : les fonctions et procédures de la base,
  avec leurs arguments. **Double-clic sur une routine ou un trigger** ouvre sa
  définition (`CREATE …`) dans un nouveau bloc, prête à être modifiée puis
  ré-exécutée. Sur MySQL, il faut le droit de lire le corps de la routine.
  De même, **clic droit sur une vue → Open definition** ouvre son `CREATE OR
  REPLACE VIEW … AS …` (sur SQLite, le `CREATE VIEW` d'origine). Le champ de recherche filtre les
  tables et les colonnes (les tables dont une colonne correspond se déplient).
  Le bouton de rafraîchissement relance l'introspection.
  **Double-clic sur une table** crée un bloc `SELECT * FROM <table> LIMIT 100;`
  et l'exécute. **Double-clic sur une colonne** insère `table.colonne` au curseur
  du bloc actif. **Clic droit sur une table** : modèles `SELECT` (toutes les
  colonnes), `INSERT` (les colonnes à remplir, avec leur type), `UPDATE` et
  `DELETE` (filtrés sur la clé primaire ; tels quels ils ne touchent aucune
  ligne, `= NULL` ne correspondant à rien), et le `CREATE TABLE` reconstruit
  depuis le schéma (colonnes, valeurs par défaut, clés, contraintes `CHECK`,
  index ; sur SQLite, sans les `CHECK`, que SQLite ne liste pas). Une colonne
  calculée y devient une colonne ordinaire : le commentaire de tête la nomme.
  Chacun s'ouvre dans un nouveau bloc, sans être exécuté. *Find blocks using
  it* ouvre la palette déjà filtrée sur le nom de la table, pour retrouver
  tous les blocs, de toutes les pages, qui la mentionnent.
  **Modifier le schéma** depuis l'explorateur : clic droit sur une table →
  *Add a column…*, *Rename…*, *Drop table* (ou *Drop view*) ; clic droit sur
  une colonne → *Add an index on it*, *Add a foreign key* (vers la table que
  son nom suggère : `customer_id` → `customers`, sa clé primaire ; sinon un nom
  à remplir), *Rename…*, *Change type…*, *Make
  required / optional*, *Drop column* ; clic droit sur un index → *Drop index*.
  Chaque action ouvre un bloc **migration** avec le SQL du moteur
  (`ALTER COLUMN` sur PostgreSQL, `MODIFY COLUMN` qui reprend NULL et DEFAULT
  sur MySQL) ; les nouveaux noms sont à remplacer (`total_new`, `new_column`).
  Rien n'est exécuté. SQLite ne sait pas modifier une colonne en place ni
  ajouter une clé étrangère à une table existante : ces entrées y sont grisées.
- **Access** (PostgreSQL, MySQL) : les rôles et utilisateurs du serveur (voir
  *Rôles et droits* ci-dessous). Absente sur SQLite, qui n'en a pas.
- **Favorites** : les blocs enregistrés comme favoris (voir plus bas).
- **Blocks** : la liste des blocs de la page. Un clic centre la vue sur le bloc.
  Quand des blocs ont des **tags**, ils s'affichent au-dessus de la liste : un
  clic sur un tag ne garde que les blocs qui le portent (les autres s'estompent
  aussi sur le canvas), un second clic réaffiche tout.

### Rôles et droits (PostgreSQL, MySQL)
Un clic sur un rôle de la section **Access**, *Who can access it…* au clic
droit sur une table, ou *Roles and privileges…* dans la palette ouvre la fenêtre
**Access**.

- **Lire** : l'onglet *Roles* montre ce qu'un rôle peut faire sur chaque
  table, l'onglet *Tables* qui peut lire, modifier ou supprimer une table. Une
  case **pleine** est un droit accordé directement, une case **encadrée** un
  droit venu d'ailleurs (un rôle, la propriété, toute la base…) : son
  infobulle dit d'où, et c'est là qu'il se change. Une icône de colonnes : le
  droit ne porte que sur certaines colonnes. *All privileges* ajoute les droits
  plus rares.
- **Changer** : cliquez les cases, sur autant de tables que voulu, puis
  **Review SQL**. Un seul bloc s'ouvre avec tous les `GRANT` et `REVOKE` ; rien
  ne change dans la base tant que vous ne l'exécutez pas. Un avertissement
  signale un droit retiré que le rôle garde par un autre chemin, et ceux qui
  perdent aussi un droit que le rôle leur avait transmis.
- **Créer un rôle** : *New role…* ouvre un bloc sans mot de passe. Une fois le
  bloc exécuté, choisissez le rôle puis **Set password…** : le mot de passe part
  directement au serveur et n'est écrit ni dans un bloc, ni dans le `.graft`.
  Sur MySQL, le compte reste verrouillé jusque-là.
- **Supprimer un rôle** : *Drop…* ouvre un bloc. Sur PostgreSQL, il transmet
  d'abord ce que le rôle possède au compte connecté. Si le rôle sert aussi dans
  d'autres bases du serveur, le bloc les nomme : il faut y défaire ses droits
  avant, une base à la fois.
- **Rôles d'un rôle** : *Add to a role…*, ou la croix d'une appartenance.

Un compte non administrateur voit ce que le serveur le laisse lire ; sur MySQL,
souvent ses seuls droits, et la fenêtre le précise. Sur PostgreSQL, supprimer
une table revient à son propriétaire : la colonne *drop* se lit seulement.

### Zones et pages
- **Copier / coller** : hors d'un éditeur, **⌘C / Ctrl+C** copie les blocs,
  notes, zones (avec leur contenu) et tables sélectionnés, **⌘X / Ctrl+X** les
  coupe, **⌘V / Ctrl+V** colle les copies (sélectionnées, un peu décalées) ;
  clic droit sur le fond → *Paste here* les pose sous le pointeur. Le collage
  marche sur une autre page ou dans un autre projet ouvert ensuite ; les liens
  d'exécution entre blocs copiés suivent, les résultats non. Le SQL copié part
  aussi dans le presse-papiers du système, pour le coller ailleurs. Un texte
  sélectionné (dans un tableau de résultat) se copie comme du texte.
- **Annuler sur le canvas** : hors d'un éditeur, **⌘Z / Ctrl+Z** annule la
  dernière modification du canvas (bloc ajouté ou supprimé, déplacement,
  redimensionnement, renommage, lien, zone, découpage, fusion…) et **⇧⌘Z /
  Ctrl+Shift+Z** la rétablit (aussi dans la palette). Le SQL tapé entre-temps
  et les résultats ne sont jamais repris : dans un éditeur, ⌘Z / Ctrl+Z annule
  la frappe comme d'habitude. L'historique vaut pour la page affichée (50
  étapes) et repart à zéro en changeant de page ou de projet.
- **Aligner / répartir** : sélectionner plusieurs blocs, notes ou zones
  (⌘-clic / Ctrl-clic, ou ⇧ + glisser sur le fond pour un rectangle de
  sélection), puis clic droit sur l'un d'eux : *Align left edges*, *Align top
  edges*, *Distribute horizontally / vertically* (écarts égaux, jamais moins de
  40 px, l'ordre est conservé), et *Merge into one block* pour des blocs SQL. Aussi dans la palette tant que la sélection
  compte au moins deux éléments.
- **Zones** : **Zone** dans la barre (ou clic droit sur le fond) crée un cadre
  coloré. Glisse des blocs dedans pour les y attacher : déplacer la zone déplace
  ses blocs. Sors un bloc du cadre pour le détacher. Double-clic sur le titre
  pour renommer, pastille pour changer la couleur. Supprimer une zone conserve
  ses blocs (ils sont seulement détachés). Le bouton **▷** de l'en-tête
  exécute les blocs de la zone, dans l'ordre des liens puis de lecture, et
  s'arrête à la première erreur (pratique pour une zone « Migration v2.3 »).
- **Zone de diagnostic** : **+ Block → Diagnostics zone** (ou la palette) pose
  une zone de requêtes de santé prêtes à lancer pour le moteur du projet, sans
  les exécuter. PostgreSQL : requêtes en cours, sessions bloquées (et qui
  bloque), plus grosses tables, index jamais utilisés, tables à « vacuumer »,
  clés étrangères sans index, tables sans clé primaire, taux de cache, rôles.
  MySQL / MariaDB : requêtes en cours, transactions ouvertes, attentes de
  verrou (schéma `sys`), plus grosses tables, index inutilisés (demande
  `performance_schema`), tables sans clé primaire. SQLite : contrôle d'intégrité, violations de clés
  étrangères, place prise par table et index, liste des index, taille du
  fichier. Le ▷ de la zone les lance toutes.
- **Notes** : **Note** dans la barre (ou clic droit sur le fond, ou la palette)
  pose un post-it de texte libre sur le canvas, pour expliquer les blocs autour :
  pourquoi une migration existe, ce qu'il reste à vérifier. Le texte s'écrit
  directement dedans ; l'en-tête sert à la déplacer, et elle se range dans une
  zone comme un bloc. Les notes sont enregistrées dans le projet et la palette
  cherche dans leur texte.
- **Pages** : la barre sous le canvas liste les pages, chacune avec son propre
  canvas. **Clic** pour changer de page, **double-clic** pour renommer, **clic
  droit** pour **dupliquer** ou supprimer, **+** pour en ajouter. Toutes les
  pages sont enregistrées dans le même `.graft`.

### Barre de menus
Graft a une vraie barre de menus native : en haut de l'écran sur macOS, en haut
de la fenêtre sur Windows. Sur l'écran d'accueil, seuls *New Project…* et
*Open…* sont actifs ; le reste est grisé jusqu'à l'ouverture d'un projet.

- **File** : New Project…, Open…, Save, Import .sql, .csv or .json…, Import
  Migrations Folder…, Export Page as SQL… / as Markdown… / as HTML…, Export Migrations as
  Files…, Project Settings…, Close Project (et Quit sous Windows).
- **Edit** : Annuler, Couper, Copier, Coller (macOS) la palette de commandes et *Replace in All Blocks…*.
- **View** : zoom, ajuster à l'écran, recentrer le bloc, afficher / masquer la sidebar et les
  dépendances détectées.
- **Block** : nouveau bloc requête, nouvelle zone, nouvelle note, diagramme du schéma, schéma en SQL, exécuter tous les blocs,
  exécuter les migrations en attente,
  annuler la requête en cours, repartir d'une session neuve.
- **Window** : réduire, agrandir, plein écran (macOS).
- **Help** : *Keyboard Shortcuts*, la fiche de tous les raccourcis.

Quitter avec des modifications non sauvegardées demande toujours confirmation.

### Palette de commandes (⌘K / Ctrl+K)
Une seule barre pour tout faire au clavier : **commandes** (nouveau bloc, Run
all, sauvegarde, réglages, afficher les dépendances…), **blocs** de toutes
les pages (pour s'y rendre) et **favoris** (pour insérer leur référence). La
recherche porte sur le titre **et tout le SQL** de chaque bloc : tape
`orders total` pour retrouver le bloc qui utilise ces deux mots, où qu'ils
soient dans le script, ou `#perf` pour les blocs portant ce tag. Les titres qui
correspondent passent en premier : `Block 13` puis ↵ ouvre ce bloc, même si
d'autres citent 13 dans leur SQL. Le résultat montre le passage qui correspond et la page
du bloc ; le choisir ouvre la page et centre le bloc. ↑/↓ pour naviguer, ↵
pour valider, Échap pour fermer.

### Remplacer dans tous les blocs (⇧⌘H / Shift+Ctrl+H)
Pour renommer une table ou une colonne partout : *Replace in all blocks…*
(palette ou menu *Edit*). Tape le texte à chercher et son remplaçant ; le
compteur indique combien d'occurrences et de blocs seront touchés, sur **toutes
les pages**. *Whole words only* évite de toucher `users_archive` en renommant
`users` ; *Match case* tient compte de la casse. Le texte est pris tel quel (pas
d'expression régulière). Le remplacement modifie le SQL des blocs, rien n'est
exécuté.

### Paramètres de requête (`:nom`)
Écris `:nom` là où une valeur change d'une exécution à l'autre :
`WHERE customer_id = :customer AND created_at > :since`. Sous l'éditeur, le bloc
affiche une case par paramètre ; tape les valeurs puis exécute (▷, ⌘↵ ou
Entrée dans une case). Les valeurs sont **liées par la base**, jamais
recopiées dans le SQL : un texte comme `x' OR '1'='1` reste une simple valeur.
Elles sont gardées dans le projet avec le bloc. Un même nom utilisé deux fois
prend la même valeur ; `::date` (cast PostgreSQL), le texte entre quotes et les
commentaires ne sont pas pris pour des paramètres.

- Un bloc avec paramètres ne contient **qu'une instruction** (sinon Graft
  demande de le découper) ; une case vide bloque l'exécution avec un message.
- **PostgreSQL** convertit chaque valeur dans le type attendu à cet endroit
  (`id = :id` lit un entier, `born > :since` une date) ; une valeur invalide
  donne l'erreur de la base. **MySQL** et **SQLite** reçoivent les entiers comme
  nombres et le reste comme texte ; `LIMIT :n` marche partout.
- Le bouton **NULL** d'une case envoie la valeur SQL `NULL` (un nouveau clic
  revient à une valeur tapée). Une case vide n'est pas `NULL` : elle bloque
  l'exécution.

### Blocs favoris & sous-requêtes (`{{nom}}`)
- **Enregistrer un favori** : menu ⋯ (ou clic droit) d'un bloc → **« Save as favorite… »**,
  puis choisis un nom. Les favoris sont listés dans la sidebar et enregistrés
  dans le `.graft`. Le nom est normalisé pour être référençable : seuls lettres,
  chiffres, `_`, `.` et `-` sont gardés, le reste devient `_` (« Query 1 » →
  `Query_1`).
- **Réutiliser un favori dans une requête** : écris `{{nom}}` là où tu veux une
  sous-requête. À l'exécution, la référence est remplacée par le SQL du favori
  **entre parenthèses** :
  ```sql
  SELECT * FROM {{recent_users}} WHERE country = 'FR'
  ```
  Les favoris peuvent en référencer d'autres (imbrication) ; les références
  inconnues ou cycliques sont laissées telles quelles.
- **Insérer une référence** : double-clic sur le favori dans la sidebar (insère
  `{{nom}}` dans le bloc focalisé), ou double-clic sans bloc focalisé pour
  ouvrir le favori comme nouveau bloc.
- **⌘K / Ctrl+K** : la section *Favorites* de la palette insère la référence
  dans le bloc focalisé (ou crée un bloc si aucun n'est focalisé).

### Exporter une page
**File → Export Page as SQL…** (ou la palette) écrit la page active dans un
fichier `.sql` prêt à exécuter ou à committer comme migration : les notes en
commentaires en tête, puis chaque bloc sous un titre (nom, type, tags), **dans
l'ordre d'exécution** (les liens d'abord, puis de haut en bas). Les références
`{{favori}}` sont remplacées par leur SQL. **Export Page as Markdown…** produit
le même contenu en document (`.md`) avec un bloc de code SQL par bloc, pratique
pour une revue de code ou un wiki. Le document reprend aussi le **dernier
résultat** de chaque bloc exécuté, en tableau (50 lignes au plus, puis le
nombre de lignes omises) : une page d'audit devient un rapport à partager.
**Export Page as HTML…** donne ce même rapport en une page web autonome
(`.html`, sans script ni ressource externe) : elle s'ouvre dans n'importe quel
navigateur, s'imprime en PDF ou s'envoie à quelqu'un qui n'a pas Graft.

**File → Export Migrations as Files…** (ou la palette) écrit les blocs
**migration** de la page, dans l'ordre d'exécution, en fichiers numérotés dans
le dossier choisi : `001_create_users.sql`, `002_add_orders.sql`… (le nom vient
du titre du bloc, chaque fichier commence par ce titre en commentaire). Prêt
pour le dossier de migrations d'un dépôt ou un outil qui applique les fichiers
par ordre de nom ; un fichier du même nom est remplacé.

À l'inverse, **File → Import Migrations Folder…** amène sur le canvas les
migrations existantes d'un dépôt : chaque `.sql` du dossier (pas des
sous-dossiers) devient un bloc **migration**, rangé dans une zone
*Migrations · <dossier>* et chaîné au suivant, dans l'ordre où un outil de migration les applique (`2_…` avant
`10_…`). Le titre vient du nom (`003_add_orders.sql` → *Add orders*, préfixes
Flyway `V1__` compris) ; les fichiers de rollback `*.down.sql` et les fichiers
vides sont ignorés. Rien n'est exécuté : marquez comme appliquées celles que la
base a déjà, puis *Run pending migrations* lance les autres.

### Données imbriquées ↔ INSERT multi-tables (ORM)
Une requête avec jointures donne une vue imbriquée (*JSON tree*), et cette vue est une
**vraie source de données** : tu peux la réinjecter sous forme d'INSERT.

- **Menu ⋯ ou clic droit sur un bloc (ou son bloc résultat)** :
  - **Generate INSERTs as a new block** : crée un bloc `script` contenant les
    INSERT. Si la relation est détectée, ce sont des INSERT **multi-tables** :
    un INSERT parent suivi de ses enfants, la clé étrangère étant renseignée
    automatiquement (valeur de la clé si elle est sélectionnée, sinon une
    sous-requête qui relit la clé de la dernière ligne parent insérée).
  - **Copy INSERTs** : la même chose dans le presse-papiers.
  - **Export INSERTs (.sql)…** : écrit un fichier `.sql`.
- **Import** (barre du haut) :
  - un **`.json` imbriqué** (ex. un `user` contenant ses `reviews`) est converti
    en INSERT multi-tables, relations comprises ;
  - un **`.csv`** (virgule, point-virgule ou tabulation, détectés seuls) devient
    des INSERT dans **une table** : celle qui porte le nom du fichier
    (`customers.csv` → `customers`), sinon celle dont les colonnes collent le
    mieux à la première ligne. Les colonnes inconnues de la table, ou calculées
    par elle, sont ignorées ; un champ vide devient `NULL`, un champ `""` une chaîne vide. Les
    valeurs sont écrites entre quotes et le serveur les convertit au type de la
    colonne. Jusqu'à 10 000 lignes, par INSERT de 100 lignes ;
  - un **`.sql`** est chargé tel quel dans un bloc pour relecture/exécution.

Les tables sont devinées à partir du **schéma en cache** (colonnes + clés
étrangères). Chaque script généré commence par des commentaires expliquant le
mapping choisi, les colonnes ignorées et les FK manquantes : vérifie-les avant
d'exécuter.

### Navigation sur le canvas
Les gestes principaux sont rappelés en bas du canvas, à droite des onglets de
pages (`?` ouvre la fiche complète). Les onglets passent d'abord : s'ils prennent
de la place, le rappel se réduit à l'essentiel (se déplacer, zoomer, recentrer).
Quand tous les onglets ne tiennent pas, la molette les fait défiler ; l'onglet
actif et **+** restent visibles.

- **Déplacer la vue** : **molette** ou **deux doigts au trackpad** (Maj pour
  aller de côté), glisser le fond, **Espace + glisser** ou **clic milieu +
  glisser**. Les deux derniers marchent aussi en partant d'un bloc. Pendant la
  saisie dans un éditeur, Espace écrit une espace : utilise le clic milieu.
- **Zoomer** : **⌘/Ctrl + molette** ou **pincement**, sous le pointeur ; les
  boutons de la barre du haut et ⌘= / ⌘- zooment sur le centre. De 5 % à 200 %.
- **Recentrer un bloc** : **`F`** sur le canvas, **⌘J / Ctrl+J** même pendant la
  saisie, ou le bouton viseur de la barre du haut. Le bloc sélectionné revient
  au centre à une taille lisible ; sans sélection, c'est le dernier bloc
  utilisé, sinon le plus proche. Un bloc, une note ou une zone que tu viens
  d'ajouter est sélectionné, donc c'est lui que `F` retrouve. Plusieurs blocs
  sélectionnés sont cadrés ensemble.
- **Créer** : un bloc, une note, une zone, une table ou un import arrive au milieu
  de la vue, ou juste sous les blocs qui s'y trouvent. La vue ne bouge que si le
  nouvel élément n'est pas entièrement visible : elle le suit aussitôt.
- **Aller à un autre bloc** : la palette (⌘K, toutes pages confondues), la liste
  *Blocks* de la sidebar, un clic sur la **minimap** ou ⌥↑ / ⌥↓. Le bloc est
  sélectionné et arrive toujours au centre.
- **Perdu ?** Quand aucun bloc n'est visible, un bouton ***Back to blocks***
  apparaît en haut du canvas.
- **Pages** : chaque page garde sa position et son zoom tant que le projet est
  ouvert (rien n'est écrit dans le `.graft`). Une page ouverte pour la première
  fois s'affiche en entier, comme avec *Fit to screen* (dans la limite de 5 % :
  environ 9 000 px de large dans une fenêtre de 800 px, sidebar ouverte).
- **Défiler dans un bloc** (éditeur, résultats, note) : **sélectionne d'abord le
  bloc**. La molette fait alors défiler son contenu s'il dépasse, sinon elle
  déplace le canvas. Un geste commencé reste sur sa cible : arrivé au bout du
  contenu, il faut relâcher la molette un instant pour déplacer le canvas.

### Raccourcis
La touche **`?`** sur le canvas (hors éditeur), *Help → Keyboard Shortcuts* ou
la palette affiche la fiche de tous les raccourcis, avec les touches de ta
plateforme.

| Action | macOS | Windows |
|---|---|---|
| Exécuter le bloc (ou seulement la sélection) | ⌘↵ | Ctrl+Enter |
| Exécuter la chaîne à partir du bloc | ⇧⌘↵ | Shift+Ctrl+Enter |
| Exécuter tous les blocs de la page | ⇧⌘R | Shift+Ctrl+R |
| Mettre en forme le SQL du bloc | ⇧⌥F | Shift+Alt+F |
| Commenter / décommenter la ligne | ⌘/ | Ctrl+/ |
| Chercher dans le bloc | ⌘F | Ctrl+F |
| Quitter l'éditeur (le bloc reste sélectionné) | Échap | Échap |
| Bloc suivant / précédent (hors éditeur, ordre de lecture) | ⌥↓ / ⌥↑ | Alt+↓ / Alt+↑ |
| Revenir dans l'éditeur du bloc sélectionné | ↵ | Enter |
| Sauvegarder | ⌘S | Ctrl+S |
| Nouveau projet / Ouvrir | ⌘N / ⌘O | Ctrl+N / Ctrl+O |
| Réglages du projet | ⌘, | Ctrl+, |
| Palette de commandes | ⌘K | Ctrl+K |
| Remplacer dans tous les blocs | ⇧⌘H | Shift+Ctrl+H |
| Nouveau bloc requête (au milieu de la vue) | ⇧⌘N | Shift+Ctrl+N |
| Zoom avant / arrière / ajuster | ⌘= / ⌘- / ⌘0 | Ctrl+= / Ctrl+- / Ctrl+0 |
| Recentrer le bloc sélectionné (hors éditeur) | F | F |
| Recentrer le bloc, même pendant la saisie | ⌘J | Ctrl+J |
| Afficher / masquer la sidebar | ⌘B | Ctrl+B |
| Supprimer la sélection (bloc, lien, zone) | Suppr / ⌫ | Suppr / Backspace |
| Annuler / rétablir une modification du canvas (hors éditeur) | ⌘Z / ⇧⌘Z | Ctrl+Z / Ctrl+Shift+Z ou Ctrl+Y |
| Copier / couper / coller les nœuds sélectionnés (hors éditeur) | ⌘C / ⌘X / ⌘V | Ctrl+C / Ctrl+X / Ctrl+V |
| Nouveau bloc requête | double-clic sur le fond | double-clic sur le fond |
| Fiche des raccourcis (hors éditeur) | ? | ? |

### Claude et Graft (serveur MCP)
`graft-mcp` permet à Claude (Claude Desktop, Claude Code) de **travailler dans
tes projets Graft** : lire leurs bases, leur schéma et leurs blocs, exécuter des
requêtes en **lecture seule** (toute écriture est refusée par la base
elle-même), et **écrire des blocs** que tu relis et exécutes toi-même dans
Graft. Il ne modifie une base que si tu l'autorises, projet par projet (voir
*Laisser Claude modifier les bases* ci-dessous). L'app n'a pas besoin d'être
ouverte.

Le plus simple : **Help ▸ Install in Claude Desktop…**, puis redémarrer
Claude Desktop. Claude voit alors les projets que tu as ouverts dans Graft
(et seulement ceux-là). L'ancienne configuration de Claude Desktop est gardée
à côté (`claude_desktop_config.json.bak`).

Pour Claude Code, ou pour limiter Claude à certains projets, le construire
(depuis `src-tauri/`) :

```bash
cargo build --release --bin graft-mcp   # → target/release/graft-mcp
```

(L'installeur de Graft le contient déjà : `pnpm tauri:build` le compile et
l'embarque.)

Puis le déclarer avec les projets qu'il peut lire, et seulement ceux-là
(sans projet en argument, ce sont ceux ouverts dans Graft) :

```bash
# Claude Code
claude mcp add graft -- /chemin/vers/graft-mcp /chemin/vers/projet.graft
```

```jsonc
// Claude Desktop : claude_desktop_config.json
{ "mcpServers": { "graft": {
  "command": "/chemin/vers/graft-mcp",
  "args": ["/chemin/vers/projet.graft"]
} } }
```

Claude peut ensuite :
- lister les projets, lire le schéma d'une base et les blocs ;
- lancer des requêtes de lecture, un bloc existant (favoris compris) ou un
  `EXPLAIN` (200 lignes au plus) ;
- générer des `INSERT` à partir des lignes d'une requête ;
- **créer ou modifier des blocs** (une migration, une correction) : ils sont
  enregistrés dans le projet et apparaissent sur le canvas, sans être exécutés.
  Si Graft a le projet ouvert, ils s'y affichent tout de suite, à côté de tes
  modifications non sauvegardées (qui sont gardées) ; si tu modifiais le même
  bloc, Graft te demande quelle version garder.

Dans Claude, trois prompts sont proposés : écrire une migration, expliquer un
plan d'exécution, documenter le schéma. Les mots de passe restent dans le
trousseau.

#### Laisser Claude modifier les bases
Coupé par défaut. Pour un projet : **réglages du projet ▸ Claude ▸ *Let Claude
change this project's databases***, puis confirmer l'avertissement. Claude en
tient compte tout de suite, sans redémarrage, et la barre d'état affiche
**Claude can write** (un clic ouvre les réglages), sauf si toutes les bases du
projet sont sur un serveur de production. Décocher la case l'arrête dès
l'écriture suivante.

- **Ce que l'autorisation couvre** : ce projet, sur cet ordinateur, et ses bases
  du moment. Elle n'est pas dans le `.graft` : partager, copier, déplacer ou
  renommer le fichier ne la transmet pas. Une base que tu ajoutes
  ensuite dans Graft est incluse (un message le dit) ; une base arrivée par le
  fichier (Git, un collègue) ne l'est pas, tant que tu n'as pas cliqué sur
  **Include every database**.
- **Production** : un serveur marqué production reste interdit, sans exception.
  Pour Claude, la marque couvre tout le serveur (moteur, hôte, port), quels que
  soient l'utilisateur et la base ; `localhost` et `127.0.0.1` sont le même. Les
  réglages indiquent *production: read only* sur chaque base concernée du
  projet, et la connexion marquée qui l'explique. **Limite** : Graft ne
  reconnaît pas un serveur joint par un autre nom (alias DNS) ou une autre
  adresse IP ; marque aussi cette connexion-là.
- **Trace** : chaque exécution, réussie ou non, laisse un bloc
  « Claude: UPDATE… » avec le SQL, le résultat (lignes touchées ou erreur), la
  base et l'heure. Il s'affiche tout de suite si le projet est ouvert, sinon à
  la prochaine ouverture. Annuler (⌘Z / Ctrl+Z) ne l'enlève pas. *Run all*, les
  zones et les chaînes le sautent ; le relancer à la main demande confirmation.
- **Tout ou rien** : si une instruction échoue, rien n'est appliqué. MySQL et
  MariaDB valident d'office les changements de structure : Claude doit donc les
  envoyer un par un.
- **Confirmation** : un `UPDATE` ou `DELETE` sans `WHERE`, ou dont le `WHERE` ne
  choisit rien (`1 = 1`, `id = id`) ; un `INSERT` qui écrase des lignes à partir
  d'une requête sans condition ; un `DROP`, un `TRUNCATE`, un `ALTER` qui retire
  quelque chose ou change le moteur de stockage ; créer une fonction ou un
  trigger, ou appeler une fonction qui agit ailleurs (`pg_terminate_backend`,
  `setval`, `load_file`…) sont d'abord refusés ; Claude doit te montrer le SQL puis le confirmer dans un
  second appel. C'est Claude qui confirme : Graft ne te pose pas la question.
- **Toujours refusé** : droits, propriétaires et utilisateurs, réglages de la
  session (`SET`, `set_config`), `COPY` / `LOAD DATA`, `PRAGMA`,
  `ATTACH`, `CALL` / `DO`, `BEGIN` / `COMMIT`, et tout ce que Graft ne
  reconnaît pas. Claude peut alors écrire un bloc, que tu exécutes.

Graft ne peut pas annuler ce que Claude a modifié : garde une sauvegarde.
Limites : une condition toujours vraie comme `WHERE id > 0` et les effets d'un
trigger ou d'une vue ne sont pas repérés. Un appel est limité à 1 Mo de SQL.

## 5. Construire un binaire distribuable

```bash
pnpm tauri:build   # compile aussi graft-mcp (serveur MCP pour Claude) et l'embarque
```

Génère l'exécutable/installeur dans `src-tauri/target/release/` (et le bundle
`.app`/`.dmg` sur macOS).

Sans Mac ni PC Windows sous la main, GitHub construit les installeurs : pousse
un tag (`git tag v0.2.0 && git push origin v0.2.0`) ou lance le workflow
**Release** depuis l'onglet *Actions* du dépôt. Les fichiers `.dmg` (Apple
silicon et Intel) et `.msi` / `.exe` (Windows) arrivent dans une release en
brouillon, à publier à la main. Ils ne sont pas encore signés : au premier
lancement, macOS demande d'ouvrir l'app par clic droit → *Ouvrir*, et Windows
affiche *SmartScreen* → *Informations complémentaires* → *Exécuter quand même*.

## 6. Limites actuelles (v0.1)

- Le serveur de langage sert l'autocomplétion seulement : son analyseur
  refuse du SQL valide (fonctions de fenêtre, `OFFSET`, `ON CONFLICT`,
  `EXPLAIN`…), ses erreurs ne sont donc pas affichées. Avant exécution, seules
  les tables inconnues et les colonnes qualifiées inconnues (`o.totl`) sont
  signalées ; les autres erreurs le sont après.
- La détection des dépendances lit le SQL jeton par jeton et clause par clause
  (CTE, sous-requêtes, corps de fonctions, triggers, séquences compris), sans
  arbre syntaxique complet : elle peut manquer un cas exotique (`MERGE … USING`,
  `CREATE TABLE … LIKE`), d'où la possibilité de dessiner les liens d'exécution
  à la main. Les noms sont comparés sans leur schéma : `audit.users` et
  `public.users` sont la même table pour les liens.
- Fenêtre *Access* : les droits MySQL accordés sur toute la base ou tout le
  serveur se voient mais ne se retirent pas depuis la grille. Les droits sur les
  routines et les droits par défaut (`DEFAULT PRIVILEGES`) ne sont pas affichés.
- Fenêtre *Access*, sur MySQL et MariaDB : un compte limité aux rôles imbriqués
  voit ses droits, mais leur origine s'arrête au premier rôle ; un
  `GRANT OPTION` sans aucun autre droit sur la table n'est pas affiché.
