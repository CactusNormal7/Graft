# Graft — Explication technique

> Document vivant. À mettre à jour à chaque changement d'architecture, de stack,
> d'arborescence ou de build (voir la règle dans `CLAUDE.md`).
> Dernière mise à jour : v0.1 (POC).

## Stack (décidée)

| Couche | Choix | Pourquoi (résumé) |
|--------|-------|-------------------|
| Shell | **Tauri 2** (Rust) | binaires légers vs Electron, drivers DB natifs en Rust |
| Frontend | **React 19 + TypeScript + Vite** | intégration officielle Tauri, pas de besoins SSR |
| Canvas | **React Flow** (`@xyflow/react`) | vrai modèle nœuds/arêtes pour les connexions blocs ↔ schéma |
| Éditeur SQL | **CodeMirror 6** (`@uiw/react-codemirror` + `@codemirror/lang-sql`) | léger pour N éditeurs sur le canvas ; coloration + autocomplétion schéma natives (préféré à Monaco) |
| Serveur de langage SQL | **sql-language-server** (`sql-language-server`) + **`@codemirror/lsp-client`** | décision de Jules (déc. 2026) : le vrai serveur LSP multi-moteur plutôt que l'analyse maison seule. Il tourne dans un **Web Worker** du webview, Node remplacé par de petites doublures (`src/lsp/workerShims/`) : ni runtime Node à livrer (~80 Mo), ni processus à piloter. Utilisé pour l'**autocomplétion** ; ses diagnostics sont coupés, car son analyseur refuse du SQL PostgreSQL / MySQL valide |
| État | **Zustand** | évite les re-renders en cascade du Context API |
| Mise en forme SQL | **sql-formatter** (`sql-formatter`) | *Format SQL* d'un bloc, dialectes PostgreSQL / MySQL / SQLite ; choisi plutôt qu'un formateur maison, qui devrait analyser chaque dialecte (dollar quotes, backticks, procédures) pour ne rien casser |
| Graphiques | **Recharts** (`recharts`) | vue `chart` des résultats (bar/line/area/pie), déclaratif React ; compromis : plus lourd que uPlot/visx, à réévaluer si perf |
| Drivers DB | **sqlx** — **Postgres + MySQL + SQLite** | API async unifiée multi-moteur |
| Tests | **Vitest** (frontend) + `cargo test` (backend) | Vitest réutilise la config Vite, aucun outillage à part |

> Ne pas proposer d'alternative à la stack sans signaler explicitement le compromis.

### Support multi-moteur (exigence forte)

**Postgres, MySQL et SQLite sont les trois moteurs absolument indispensables**, et
les trois sont **branchés** : `sqlx` couvre les trois via des features de
compilation (`sqlite`, `postgres`, `mysql`, TLS via `tls-rustls-ring-native-roots`
pour accepter les autorités de certification du système). Organisation :

- la base d'un projet est décrite par une **connexion** (`DbConnection` côté TS,
  `ConnectionConfig` côté Rust) : `{ engine: "sqlite", path }` ou
  `{ engine: "postgres" | "mysql", host, port, database, user, sslMode,
  credentialId? }` (voir `src/domain/connections.ts`) ;
- chaque commande (`execute_sql` / `execute_parameterized_sql`, `introspect_schema`, `test_connection`) route
  vers le module du moteur (`src-tauri/src/db/{sqlite,postgres,mysql}.rs`), qui
  renvoie les mêmes formes (`QueryResult`, `TableInfo`) ;
- le **SQL généré** par Graft (actions de ligne, INSERT, `SELECT` depuis la
  sidebar, canvas d'exemple) suit le dialecte du projet : guillemets (`"x"` ou
  `` `x` `` sur MySQL), échappement des antislashs sur MySQL, booléens
  `TRUE`/`FALSE` sur PostgreSQL, `() VALUES ()` au lieu de `DEFAULT VALUES` sur
  MySQL (`src/domain/sqlFormat.ts`, `sqlDialectOf(state)`) ;
- l'éditeur CodeMirror utilise le dialecte du moteur (mots-clés, coloration).

Les **mots de passe** ne sont jamais dans le `.graft` : ils vont dans le trousseau
du système (crate `keyring` : Trousseau macOS, Gestionnaire d'identification
Windows, Secret Service sous Linux), sous un `credentialId` propre au projet. Le
webview peut enregistrer ou effacer un mot de passe, mais ne le relit jamais :
c'est le backend qui le récupère au moment de se connecter.

**Tunnel SSH** (`src-tauri/src/db/ssh_tunnel.rs`) : `ServerConnection.ssh`
(`{ host, port, user }`, côté TS et Rust, enregistré dans le `.graft` car sans
secret) fait passer la connexion par un bastion. Plutôt qu'une bibliothèque SSH
embarquée, le backend lance le **client OpenSSH du système** :
`ssh -N -L 127.0.0.1:<port libre>:<hôte>:<port> -o BatchMode=yes -o
ExitOnForwardFailure=yes -o StrictHostKeyChecking=accept-new -o
ServerAliveInterval=30 user@bastion` (fenêtre console masquée sous Windows par
`CREATE_NO_WINDOW`). Avantages : clés, agent, `~/.ssh/config` et `known_hosts`
de l'utilisateur, aucune dépendance ajoutée ; limite : pas de mot de passe SSH
(mode batch). `ServerConnection::endpoint()` renvoie l'hôte et le port à donner
à sqlx : le serveur, ou l'extrémité locale du tunnel. Un tunnel par (bastion,
hôte, port), gardé dans un registre global (`OPEN_TUNNELS`) et réutilisé par la
session, l'introspection, les tests et l'annulation ; s'il est mort (`try_wait`),
il est rouvert à la connexion suivante. `RunEvent::Exit` appelle
`close_ssh_tunnels()`. La clé de session (`session_key`) inclut le bastion, et
`isSameServerTarget` aussi : une même adresse privée derrière deux bastions,
ce sont deux serveurs. Tests : `GRAFT_TEST_SSH=user@hôte[:port]` (accès par clé)
active l'ouverture / réutilisation d'un tunnel et, avec `GRAFT_TEST_POSTGRES`,
une connexion PostgreSQL à travers lui.

**Connexions enregistrées** (`src/store/savedConnections.ts`) : toute connexion
serveur qui a fonctionné (introspection réussie, à la création, à l'ouverture
ou après un changement de connexion) est mémorisée dans `localStorage`
(`graft.savedConnections`, max 20 hors serveurs de production, la plus récente en tête). Une entrée par
cible (moteur, bastion SSH, hôte sans casse, port, base, utilisateur : `isSameServerTarget`) ;
elle ne porte que le `credentialId`, jamais le mot de passe, et un `name`
facultatif (`withSavedConnectionName`, conservé quand la connexion resert ; la
barre d'état le retrouve avec `findSavedConnection`) ainsi qu'un drapeau
`isProduction` (`withProductionFlag`) qui active la confirmation avant
modification décrite plus bas. Choisir une entrée
dans *New project* ou dans les réglages remplit le formulaire et **partage le
mot de passe du trousseau** (champ vide = `password: null`, le mot de passe est
gardé). Si l'utilisateur modifie ensuite l'hôte, le port, la base ou
l'utilisateur, `detachCredentialIfRetargeted` retire le `credentialId` : un
nouveau mot de passe ne peut pas écraser celui des autres projets. Oublier une
entrée (✕) ne supprime pas son mot de passe, que des projets utilisent encore.

**Estimation du nombre de lignes** : `TableInfo.estimated_rows` reprend la
statistique du serveur, sans compter : `pg_class.reltuples` (tables et tables
partitionnées ; absent tant que la table n'a jamais été analysée, `-1`
depuis PostgreSQL 14) et `information_schema.TABLES.TABLE_ROWS` (approximatif
en InnoDB). Absent pour les vues et pour SQLite, où il faudrait un
`COUNT(*)` par table. Affiché par `rowEstimateLabel` (`≈ 1.2K rows`) dans la
carte de survol et l'infobulle de l'explorateur.

**Valeurs par défaut** : `ColumnInfo.default` est l'expression SQL telle que
le moteur la donne : PostgreSQL `pg_get_expr(adbin)` (hors colonnes générées,
et absente pour un `serial`, dont le `nextval` est sous-entendu par
`generated`), SQLite `pragma_table_xinfo.dflt_value`, MySQL
`COLUMN_DEFAULT` remis en SQL par `default_as_sql` : MariaDB l'écrit déjà
quoté, MySQL 8 écrit une chaîne sans guillemets (requotée selon le type) et
marque une expression `DEFAULT_GENERATED` (mise entre parenthèses) ; un
`DEFAULT NULL` explicite ne compte pas. Utilisée par le `CREATE TABLE`
reconstruit et la carte de survol (`char(2) = 'eu'`, coupée à 24 caractères).

**Colonnes calculées** : `ColumnInfo.computed` marque celles qui refusent toute
valeur : `GENERATED ALWAYS AS (…)` sur les trois moteurs, identité `ALWAYS` sur
PostgreSQL. En SQLite, seul `pragma_table_xinfo` les liste (`hidden` 2 ou 3) ;
`table_info` les omet. Les INSERT générés les laissent de côté.

**Définition des vues** : `TableInfo.definition` (vues seulement) donne un
`CREATE` prêt à modifier : PostgreSQL `CREATE OR REPLACE VIEW` (ou `CREATE
MATERIALIZED VIEW`) + `c.oid::regclass` + `pg_get_viewdef(c.oid, true)`,
MySQL `CREATE OR REPLACE VIEW` + `information_schema.VIEWS.VIEW_DEFINITION`
(vide, donc absent, sans le droit de la lire), SQLite `sqlite_master.sql`.
L'explorateur l'ouvre dans un bloc *view* (*Open definition*).

**Schémas PostgreSQL** : l'introspection couvre **tous les schémas
utilisateur** (hors `pg_catalog`, `information_schema`, `pg_toast*`,
`pg_temp_*`). `TableInfo.name` est le nom à écrire en SQL : nu si le
`search_path` trouve la relation (`pg_table_is_visible`), `schema.table`
sinon, ou si le nom contient un point (`public.a.b`) ; `TableInfo.schema` donne son schéma. Le SQL généré passe par
`quoteTableName(name, dialect)` (`sqlFormat.ts`), qui cite chaque partie
(`"archive"."orders"`) sur PostgreSQL uniquement : SQLite et MySQL ne listent
que des noms nus, un point y fait partie du nom. Limite assumée : un schéma
PostgreSQL dont le nom contient un point serait mal cité.

**Session partagée** (`db/session.rs`) : les blocs d'un projet s'exécutent sur
**une connexion gardée ouverte par base**, comme une console SQL. Un `SET`, une
table temporaire ou une transaction ouverte (`BEGIN` dans un bloc, `COMMIT` /
`ROLLBACK` dans un autre) passent d'un bloc au suivant. Le `SessionStore` (état
Tauri) garde une session par base visée, identifiée par moteur, hôte, port,
base, utilisateur, TLS et rebond SSH, ou chemin SQLite (pas le mot de passe) :
exécuter sur une autre base laisse les sessions des autres intactes. Les
exécutions restent sérialisées par un seul verrou, toutes bases confondues. Une erreur SQL garde la session ; une
connexion perdue (E/S, TLS, protocole) est abandonnée et la prochaine exécution
se reconnecte. Le mot de passe n'est lu dans le trousseau qu'à l'ouverture.
`reset_session` ferme la session d'une base, ou toutes sans argument (le
serveur annule une transaction en cours) : toutes sont fermées en quittant ou
en changeant de projet ou de connexion, et à la
demande (*Reset session* dans les réglages, la palette et le menu Block).
L'introspection et le test de connexion utilisent leurs propres connexions
courtes ; ils ne voient donc pas les changements non validés de la session.

**Transaction ouverte** : après chaque exécution (succès ou erreur) et chaque
fermeture de session, `executionSlice.refreshTransactionState` appelle
`transaction_state` avec la connexion du projet, qui interroge la session de
cette base sous son verrou. PostgreSQL :
`SELECT now() <> statement_timestamp()` en protocole simple (`now()` est figé au
début de la transaction) ; l'erreur `25P02` d'une transaction avortée compte
comme « ouverte ». MariaDB : `@@in_transaction`. MySQL n'a pas cette variable :
Graft y pose un `SAVEPOINT` puis le libère, ce qui n'échoue (erreur 1305) que
hors transaction ; avec `autocommit = 0`, la réponse est donc toujours
« ouverte », et le refus d'un script-transaction explique comment en sortir
(`AUTOCOMMIT_OFF_REFUSAL`). SQLite : un `BEGIN` refusé (« within a
transaction ») signifie ouverte ; accepté, il est aussitôt annulé (`ROLLBACK`
d'une transaction vide, sans verrou pris). La barre d'état affiche alors
*Transaction open* avec **Commit** / **Rollback** (`endTransaction`, qui exécute
`COMMIT` ou `ROLLBACK` sur la session).

**Script-transaction** : un SQL qui est une transaction de bout en bout
(`isTransactionScript`, `src/domain/transactionScript.ts` : `BEGIN; … COMMIT;`
sans autre début ni fin) part avec `isTransaction: true`. `session.rs`
(`SqlToRun::Transaction`) l'applique alors en entier ou pas du tout : refus si
la session est déjà dans une transaction (elle appartient à l'utilisateur),
`ROLLBACK` après un échec, et session fermée si ce `ROLLBACK` ne peut pas être
confirmé. Sans cela, l'échec laisserait la transaction ouverte avec les
premières instructions, qu'un `COMMIT` ultérieur validerait.

**Changements de lignes** (`SqlToRun::RowChanges`, commande `apply_row_changes`) :
même garantie, avec un contrôle en plus. Les instructions arrivent séparées et
sont exécutées une à une ; entre `BEGIN` et `COMMIT`, chacune doit toucher
exactement une ligne, sinon `ROLLBACK` et une erreur qui cite l'instruction
(`RunFailure::RowCount`), située dans le bloc. MySQL compte les lignes
**trouvées** (`CLIENT_FOUND_ROWS`, posé par sqlx) : réécrire la même valeur
n'est pas une erreur.

**Annulation** : à l'ouverture, la session note son identifiant sur le serveur
(`pg_backend_pid()`, `CONNECTION_ID()`) dans un `CancelTarget`. Pendant une
exécution, celui de la session utilisée est publié hors du verrou des sessions
(un `std::sync::Mutex` à part), car ce verrou est tenu pendant toute
l'exécution ; il est retiré à la fin. `cancel_query` ouvre une seconde connexion courte et
envoie `pg_cancel_backend(pid)` (PostgreSQL : l'instruction échoue avec
*canceling statement due to user request*, une transaction ouverte est
avortée) ou `KILL QUERY id` (MySQL : la connexion reste ouverte). **SQLite**
n'a pas de serveur : la session garde le handle brut de sa connexion
(`sqlite::InterruptHandle`, via `lock_handle().as_raw_handle()`) et
`cancel_query` appelle `sqlite3_interrupt`, prévu pour être appelé depuis un
autre thread (l'instruction échoue avec *interrupted*). Ce handle n'est valide
que tant que la connexion est ouverte : il n'est publié que pendant une
exécution, verrou des sessions tenu, et fermer une connexion demande ce même
verrou ; l'interruption se fait verrou du `CancelTarget` tenu (seul code `unsafe` du projet). Dépendance directe `libsqlite3-sys`
(même version que celle de sqlx) pour cet appel. `cancel_query` répond `false`
quand rien ne s'exécute, et l'interface dit qu'aucune requête ne tourne. Bouton ■ sur un bloc en cours, **Stop** à la place de
*Run all* pendant une chaîne, palette et menu *Block*.

### Droits d'accès (rôles, `GRANT` / `REVOKE`)

`read_access` lit, sur sa propre connexion courte, les rôles, leurs
appartenances et les droits **tels qu'ils sont accordés** ; le front calcule ce
qui en découle (`domain/access.ts`, `privilegeSources`) pour pouvoir dire
**d'où** vient chaque droit. Relu avec le schéma, et après un `GRANT`, un
`REVOKE` ou un `CREATE / ALTER / DROP ROLE`. Un échec reste dans la section
*Access* : il ne gêne pas le reste du projet.

- **PostgreSQL** (`postgres_access.rs`) : `pg_roles`, `pg_auth_members`
  (`inherit_option` depuis la version 16, `rolinherit` avant), ACL des tables et
  des colonnes par `aclexplode`. Un droit vient de l'accord direct, de
  `PUBLIC`, d'un rôle, de la propriété de la table ou du statut
  d'administrateur. `DROP` n'est pas un droit : il suit la propriété, sa colonne
  se lit sans se changer. Un `GRANT` ajoute, s'ils manquent, `USAGE` sur le
  schéma et sur la séquence d'une colonne `serial` ; un `REVOKE` ne les retire
  pas, d'autres tables pouvant s'en servir. Un droit accordé par un autre rôle
  est retiré en son nom (`SET ROLE … ; REVOKE … ; RESET ROLE`). Un droit que
  le rôle a transmis (`WITH GRANT OPTION`) est retiré avec `CASCADE`, en
  nommant ceux qui le perdent aussi. *Drop* : `REASSIGN OWNED`, `DROP OWNED`,
  `DROP ROLE` ; un compte non superuser devient d'abord membre du rôle, les
  droits accordés par un tiers sont retirés un à un (`DROP OWNED` les laisse),
  et un commentaire nomme les autres bases où le rôle sert encore
  (`pg_shdepend`), ce que le bloc ne peut pas y défaire.
- **MySQL / MariaDB** (`mysql_access.rs`) : tables de la base `mysql` et non
  `information_schema`, où MariaDB mélange les droits d'un rôle et ceux qu'il
  hérite. Un compte est `nom@hôte`. Retirer le dernier droit d'un compte sur
  une table retire aussi `GRANT OPTION`, que MySQL garderait. Un compte qui ne peut pas les lire
  passe par `SHOW GRANTS` : il voit ses droits et ceux de ses rôles, avec une
  note qui le dit.

Les changements se préparent dans la fenêtre (`accessDraft.ts`), puis
`privilegeChangesSql` les écrit dans **un seul bloc `migration`**, jamais
exécuté d'office. **Seule exception : le mot de passe**, qui resterait sinon
dans un bloc, l'historique et le `.graft`. `set_role_password` l'envoie
directement ; PostgreSQL ne reçoit que l'empreinte SCRAM-SHA-256, calculée par
Graft, pour que son journal ne contienne jamais le mot de passe en clair
(dépendances `hmac`, `sha2`, `base64`, `stringprep`, déjà compilées par sqlx).
Un compte MySQL est créé `ACCOUNT LOCK` : sans mot de passe, il serait ouvert à
tous. Sur un serveur de production, une confirmation est demandée.

Limites : les droits MySQL accordés sur toute la base ou tout le serveur sont
affichés mais ne se retirent pas table par table ; `mandatory_roles` est
seulement signalé ; les droits sur les routines, les types et les
`DEFAULT PRIVILEGES` ne sont pas couverts.

Tests d'intégration : `GRAFT_TEST_POSTGRES`, et `GRAFT_TEST_MYSQL` avec un
compte qui peut créer des comptes (`root` en CI).

### Plateformes cibles

Graft vise **macOS** et **Windows** comme plateformes de distribution. Ce sont
les deux seuls OS pour lesquels le rendu, les menus, les dialogues et le bundle
doivent être polis. **Linux n'est pas une cible** : Tauri sait le compiler et
ça peut fonctionner comme sous-produit, mais aucune décision d'architecture ne
doit dégrader l'expérience macOS/Windows pour améliorer Linux.

**WSL2 = environnement de dev, pas plateforme cible.** En WSL2, la fenêtre
Tauri est un binaire Linux affiché sur Windows via WSLg → décors GTK peu
esthétiques (barre grise), boîtes de dialogue GTK, pas de menu bar native. Ce
rendu **n'est pas représentatif** du build Windows natif : pour voir la vraie
UI Windows, il faut compiler et lancer depuis Windows directement (PowerShell,
Rust+Node côté Windows), pas depuis WSL. Le build macOS suit la même logique
sur un Mac.

### Coquille applicative (app shell)

Graft cible une **application desktop classique**, pas un canvas plein écran :

- **Barre latérale (sidebar)** : connexions, explorateur de schéma, navigation
  entre notebooks/vues.
- **Barre de menus native** (File, Edit, View, Block, Window, Help, plus le menu
  « Graft » sur macOS) via l'**API Menu de Tauri** (`src-tauri/src/menu.rs`),
  rendue nativement sur **macOS** (menu bar système) et **Windows** (menu de
  fenêtre). Chaque élément Graft a un identifiant (`file.save_project`,
  `view.zoom_in`, `block.run_all`…) : le choisir, ou taper son raccourci, émet
  l'évènement `menu-command`, que `MenuCommandBridge.tsx` traduit en action du
  store ou du canvas. Sur l'accueil, `MenuCommandBridge` appelle
  `set_project_commands_enabled(false)` : tous les éléments Graft sauf *New
  Project*, *Open…* et *Help → Keyboard Shortcuts* sont **grisés**, comme dans une app native (les éléments
  système ne sont pas touchés) ; ils se réactivent à l'ouverture d'un projet. Les
  éléments système (copier/coller, réduire, quitter) sont pris en charge par
  l'OS ; sur macOS, Annuler/Couper/Copier/Coller/Tout sélectionner sont
  indispensables pour que ces raccourcis fonctionnent dans WKWebView, alors que
  le webview Windows les gère seul (pas d'éléments système dans Edit sous
  Windows). Les raccourcis de l'éditeur de bloc (⌘↵, ⇧⌘↵, ⌘I…) ne sont
  volontairement pas pris par le menu, dont l'accélérateur passerait avant.
  La **fiche des raccourcis** (`ShortcutsModal.tsx`, montée au niveau d'`App`
  pour l'accueil aussi) liste `components/shortcutList.ts`, à tenir à jour avec
  les gestionnaires (keymap de `SqlEditor`, hooks du canvas, accélérateurs de
  `menu.rs`) ; elle s'ouvre par *Help → Keyboard Shortcuts*
  (`help.keyboard_shortcuts`), la palette, ou `?` sur le canvas
  (`useCanvasEditShortcuts`). `⌘/` reste à l'éditeur (commenter la ligne).
  Quitter passe par la garde « modifications non sauvegardées ».
- **Canvas** comme surface centrale parmi d'autres (console SQL, grille de
  données, diagrammes…), pas comme l'application entière.
- **Décors de fenêtre** : natifs par défaut (Fluent sur Windows, traffic-light
  sur macOS). Une **barre de titre custom cross-platform** intégrant menus et
  onglets (style VS Code / DataGrip) reste ouverte pour v0.2+.

> Le squelette v0.1 minimal a été **revu** : la coquille (toolbar + sidebar +
> canvas + status bar) et l'écran d'accueil sont implémentés d'après le wireframe
> Claude Design (cf. § Design system).

### Design system

Le design system vit dans **Claude Design** (projet « Wireframe application
design », design system `graft-design-system`) et est **miroité** dans le repo :

- **Tokens** : `src/styles/tokens/*.css` (colors, typography, spacing, elevation,
  blocks, data), thèmes **dark** (défaut) **et light** via l'attribut
  `[data-theme]` sur `<html>`. Densité **compact**/**comfortable** via
  `[data-density]`. Les deux attributs sont posés dans `main.tsx`.
- **Composants/coquille** : `src/styles/app.css` n'est plus qu'un point d'entrée
  qui importe une feuille par surface : `base.css` (reset, boutons, champs,
  menus), `shell.css` (toolbar, sidebar, onglets, barre de statut),
  `canvas.css` (blocs, zones, connecteurs), `links.css` (liens), `results.css`
  (table / JSON / chart / pagination) et `overlays.css` (modales, palette,
  toasts, accueil). Toutes bâties sur les tokens.
- **Direction visuelle (refonte déc. 2026)** : légère, épurée, **arrondie**
  (rayons 6/8/12/16 px), ombres douces, un seul accent. Les états restent
  lisibles sans la couleur (icône + couleur). Icônes : **`lucide-react`**
  (tree-shakable, un seul jeu cohérent, remplace les glyphes/emojis).
- **Polices** : interface en **sans-serif système** (`--font-ui`) pour une
  chrome plus légère ; **JetBrains Mono** (bundlée via `@fontsource`, pas de CDN)
  réservée au SQL, aux données et aux identifiants.
- **Synchronisation** : accès via le MCP `claude_design` (skill `/design-sync`).
  Toute évolution du DS dans Claude Design doit être répercutée dans
  `src/styles/tokens/`. Détails et lien projet en mémoire (`design-system`).

> Explorateur de schéma, graphiques, palette ⌘K et minimap sont fonctionnels.
> La barre de menus native et les connexions Postgres/MySQL sont branchées.

## Arborescence

```
Graft/
├── index.html                # point d'entrée Vite
├── package.json              # scripts + deps frontend
├── vite.config.ts            # config Vite (port fixe 1420 pour Tauri), plugin du worker LSP
├── vite/sqlLanguageServerWorker.ts # résolution des modules du worker : doublures Node, protocole LSP unique
├── tsconfig.json
├── docs/                     # documentation vivante (ce dossier)
├── src/                      # frontend React
│   ├── main.tsx              # bootstrap : fonts + tokens + CSS React Flow + thème
│   ├── App.tsx               # routeur de vue (home / canvas), coquille, raccourcis globaux (⌘S, ⌘K)
│   ├── types.ts              # types domaine (BlockType, QueryResult, NotebookFile…)
│   ├── native.ts             # dialogues natifs + confirmation + état « non sauvegardé » (commandes backend)
│   ├── claudeAccess.ts       # appels au backend : autorisation d'écrire de Claude, serveurs de production
│   ├── database.ts           # appels au backend base de données : exécution, introspection, test, trousseau
│   ├── test/schema.ts        # fixtures de schéma partagées par les tests Vitest
│   ├── test/access.ts        # fixtures de rôles et de droits
│   ├── lsp/                  # serveur de langage SQL (sql-language-server dans un Web Worker)
│   │   ├── sqlLanguageServer.worker.ts # le serveur, connecté au thread principal par messages
│   │   ├── sqlLanguageClient.ts # client CodeMirror, transport worker, statut, envoi du schéma
│   │   ├── useSqlLanguageServer.ts # démarrage avec le projet, schéma tenu à jour, statut pour l'UI
│   │   ├── languageServerProtocol.ts # constantes partagées (notification graft/schema, fichier du schéma)
│   │   └── workerShims/      # doublures des modules Node (fs en mémoire, log4js muet, pas de client de base…)
│   ├── domain/               # logique PURE (ni React, ni store, ni Tauri), testée
│   │   ├── connections.ts    # description d'une connexion (SQLite / PostgreSQL / MySQL), libellés, validation
│   │   ├── links.ts          # types de liens, validation (boucle, doublon), ordre d'exécution, amont/aval
│   │   ├── sqlLexer.ts       # lexer SQL tolérant (commentaires imbriqués, chaînes E'', identifiants "" ` [], dollar quotes) + tests
│   │   ├── sqlObjects.ts     # analyse du SQL par clauses sur les jetons : objets créés / utilisés / appelés + tests
│   │   ├── dependencies.ts   # liens « dépendance » déduits (B utilise une table ou appelle une routine créée par A)
│   │   ├── snippets.ts       # favoris : expansion {{nom}} + normalisation des noms
│   │   ├── resultShape.ts    # détection parent→enfants d'un JOIN, rowToObject
│   │   ├── orm.ts            # résultat / JSON imbriqué → INSERT multi-tables
│   │   ├── csvImport.ts      # fichier CSV → INSERT multi-lignes dans une table
│   │   ├── postgresObjects.ts # vues matérialisées (REFRESH) et séquences (état, resync / restart) → SQL à relire
│   │   ├── schemaChangeSql.ts # changements de schéma depuis l'explorateur (colonne, table, index) → SQL de migration par moteur
│   │   ├── tableSql.ts       # modèles SELECT / INSERT / UPDATE / DELETE / CREATE TABLE d'une table de l'explorateur
│   │   ├── resultDiff.ts     # écart entre un résultat de référence et le dernier (par clé primaire ou ligne entière)
│   │   ├── migrationStatus.ts # état d'une migration (pending / applied / edited / applied elsewhere), empreinte du SQL
│   │   ├── runConditions.ts  # liens conditionnels (if rows / if no rows) : condition remplie, bloc à sauter
│   │   ├── resultSets.ts     # un jeu de résultats par instruction d'un script : liste, affichage de l'un d'eux
│   │   ├── cellValueView.ts  # valeur entière d'une cellule pour la visionneuse (JSON objet/tableau mis en forme)
│   │   ├── schemaChanges.ts  # écart entre deux lectures du schéma (tables, colonnes, index, triggers) et son résumé
│   │   ├── relativeTime.ts   # « 5 min ago », « yesterday » (accueil, migrations)
│   │   ├── scriptSplit.ts    # découpe un script en instructions telles qu'écrites (commentaires, $$, refus BEGIN…END)
│   │   ├── canvasViewport.ts # calcul des vues : bloc centré et lisible, page entière, zoom autour d'un point, bloc visible ou non
│   │   ├── wheelGesture.ts   # geste de molette : axe, fin de défilement, inertie du trackpad
│   │   ├── nodeArrangement.ts # aligner / répartir une sélection (rectangles absolus → coins)
│   │   ├── diagnostics.ts    # requêtes de santé DBA par moteur (sessions, verrous, tailles, index, clés, rôles…)
│   │   ├── resultSource.ts   # table lue par un résultat, d'après son SQL, ou la raison d'un refus
│   │   ├── rowSql.ts         # où réécrire les lignes d'un résultat (clé, colonnes), valeur saisie, condition de clé
│   │   ├── rowEdits.ts       # modifications en attente sur un résultat : cellules, lignes ajoutées / supprimées
│   │   ├── rowEditsSql.ts    # ces modifications en une transaction, une instruction par ligne, sans conflit évitable
│   │   ├── rowChanges.ts     # bloc de changements de lignes : SQL d'origine ou modifié, appliqué ou non, découpe par instruction
│   │   ├── opaqueCells.ts    # cellules dont le résultat n'a qu'une étiquette (`<3 bytes>`)
│   │   ├── transactionScript.ts # reconnaît un script `BEGIN; … COMMIT;`
│   │   ├── sessionControl.ts # colonnes d'identifiant de session d'un résultat, SQL pour arrêter une session
│   │   ├── access.ts         # droits d'accès : index d'une lecture, origine d'un droit (direct, propriétaire, rôle, schéma…)
│   │   ├── accessDraft.ts    # changements de droits préparés dans la fenêtre Access : bascule, avertissements
│   │   ├── accessSql.ts      # ces changements en GRANT / REVOKE par moteur, créer / supprimer un rôle, appartenance
│   │   ├── sqlFormat.ts      # quoteIdent / quoteTableName / sqlLiteral (échappement SQL centralisé)
│   │   ├── sqlErrorLocation.ts # où une erreur SQL se situe dans le bloc (position PG, messages SQLite/MySQL)
│   │   ├── schemaTree.ts     # regroupement des tables par schéma pour la sidebar
│   │   ├── runHistory.ts     # historique des exécutions d'un bloc (20 dernières, session seulement)
│   │   ├── textSearch.ts     # recherche par mots (palette), titres d'abord, et extrait autour de la correspondance
│   │   ├── unknownTables.ts  # tables nommées par un bloc mais inconnues (soulignées à la frappe)
│   │   ├── tableHover.ts     # infobulle au survol d'une table (colonnes, types, clés)
│   │   ├── textReplace.ts    # chercher / remplacer du texte littéral (casse, mots entiers)
│   │   ├── queryParameters.ts # paramètres :nom : repérage, liaison des valeurs, plan d'exécution d'un bloc
│   │   ├── claudeRun.ts      # compte rendu d'une écriture de Claude sur un bloc : lecture, résumé, nouveautés
│   │   ├── sqlStatements.ts  # découpage d'un script en instructions, détection des écritures (garde production)
│   │   ├── explainPlan.ts    # instruction EXPLAIN par moteur et plan d'exécution remis en arbre
│   │   ├── blockTags.ts      # tags des blocs : normalisation, saisie, liste du projet, texte de recherche
│   │   ├── pageExport.ts     # export d'une page en script SQL, Markdown ou rapport HTML
│   │   ├── resultExport.ts   # résultat en CSV, en JSON ou en tableau Markdown
│   │   ├── resultRows.ts     # tri (nextSort / sortRows) et filtre (filterRows) des lignes affichées
│   │   ├── formatSql.ts      # mise en forme du SQL d'un bloc (sql-formatter, références {{favori}} préservées)
│   │   ├── schemaDiagram.ts  # diagramme du schéma : liens de clés étrangères et placement en colonnes
│   │   ├── schemaDump.ts     # tout le schéma en un script SQL, tables triées par clés étrangères
│   │   ├── enumCompletion.ts # valeurs d'enum proposées dans `colonne = '…` (PostgreSQL)
│   │   ├── migrationFiles.ts # blocs migration ↔ fichiers numérotés 001_nom.sql
│   │   ├── migrationRollback.ts # brouillon de rollback d'une migration (CREATE → DROP, ADD → DROP, renommages inversés)
│   │   ├── schemaCompare.ts  # écarts entre le schéma du projet et celui d'une autre base (rapport texte)
│   │   ├── connections.ts    # description des connexions (SQLite / serveur), cibles, libellés
│   │   └── paths.ts          # basename() cross-platform (sépare sur / et \)
│   ├── store/
│   │   ├── useGraftStore.ts  # assemble les slices + synchro « non sauvegardé » (UI et backend)
│   │   ├── graftState.ts     # type GraftState = union des slices
│   │   ├── canvasModel.ts    # types de nœuds/liens React Flow, tailles, fabriques, helpers immuables
│   │   ├── notebookFormat.ts # (dé)sérialisation du `.graft`, migration des anciennes versions
│   │   ├── projectSnapshot.ts# vues en lecture seule partagées (pages à jour, instantané du projet, base explorée / base d'un bloc, dialectes)
│   │   ├── unsavedChanges.ts # empreinte « dirty », confirmation avant abandon
│   │   ├── pendingRowEdits.ts # modifications de lignes en attente sur le canvas : comptage, confirmation avant perte
│   │   ├── projectFileSync.ts # dernier contenu connu du .graft, détection d'un changement extérieur
│   │   ├── useProjectFileWatch.ts # vérifie le .graft quand la fenêtre revient au premier plan
│   │   ├── recentProjects.ts # projets récents (localStorage)
│   │   ├── savedConnections.ts # connexions serveur réutilisables entre projets (localStorage)
│   │   ├── sampleCanvas.ts   # canvas d'exemple proposé à la création (schéma → seed → rapport)
│   │   └── slices/           # un slice par responsabilité
│   │       ├── projectSlice.ts      # cycle de vie du projet, base de données, schéma, sauvegarde
│   │       ├── databasesSlice.ts    # bases ajoutées au projet : ajout, renommage, changement de connexion, retrait, base explorée, base d'un bloc
│   │       ├── claudeAccessSlice.ts # interrupteur « Claude peut écrire » du projet, marques de production partagées avec graft-mcp
│   │       ├── pagesSlice.ts        # pages (onglets) : ajout, renommage, duplication, suppression
│   │       ├── blocksSlice.ts       # nœuds : blocs SQL, blocs résultat, zones
│   │       ├── linksSlice.ts        # liens stockés (flow, result) : tracé, légende, inversion
│   │       ├── executionSlice.ts    # exécution : bloc, chaîne, « jusqu'ici », tout
│   │       ├── rowEditsSlice.ts     # modifications des lignes d'un résultat, bloc de relecture
│   │       ├── accessSlice.ts       # lecture des rôles et droits, fenêtre Access, mot de passe d'un compte
│   │       ├── snippetsSlice.ts     # favoris {{nom}}
│   │       ├── dataTransferSlice.ts # INSERT générés, import .json/.csv/.sql
│   │       ├── autoRefreshSlice.ts  # relance périodique d'un bloc en lecture seule (session seulement)
│   │       └── uiSlice.ts           # toasts, palette, réglages, préférences d'affichage
│   ├── styles/
│   │   ├── app.css           # point d'entrée : importe les feuilles ci-dessous
│   │   ├── base.css · shell.css · canvas.css · links.css · results.css · overlays.css · access.css
│   │   └── tokens/           # design tokens (miroir du DS Claude Design)
│   ├── screens/
│   │   └── HomeScreen.tsx    # accueil : créer, ouvrir, reprendre ; cartes des projets récents
│   ├── components/
│   │   ├── Toolbar.tsx       # barre du haut : projet, base, +Bloc, Zone, Run all, outils, zoom
│   │   ├── Sidebar.tsx       # schéma (types, PK, FK), favoris, blocs de la page
│   │   ├── PageTabs.tsx      # onglets de pages
│   │   ├── StatusBar.tsx     # état de la base, compteurs
│   │   ├── CommandPalette.tsx       # ⌘K : commandes, recherche plein texte dans le SQL de tous les blocs (toutes pages), favoris
│   │   ├── NewProjectModal.tsx      # création : nom, dossier, base nouvelle/existante, canvas d'exemple
│   │   ├── ProjectSettingsModal.tsx # renommer, voir/changer la base principale, fermer le projet
│   │   ├── ClaudeAccessSection.tsx # réglages du projet : interrupteur « Claude peut écrire », état de chaque base
│   │   ├── ProjectDatabasesSection.tsx # réglages : autres bases du projet (liste, renommer, changer la connexion, explorer, retirer, ajouter)
│   │   ├── ServerConnectionEditor.tsx # formulaire de connexion serveur partagé (base principale, base ajoutée)
│   │   ├── DatabaseSwitcher.tsx # sidebar : base montrée par l'explorateur (dès deux bases)
│   │   ├── ReplaceInBlocksModal.tsx # chercher / remplacer dans le SQL de tous les blocs (pagesSlice.replaceInAllBlocks)
│   │   ├── Toasts.tsx        # notifications non bloquantes (remplacent alert())
│   │   ├── MenuCommandBridge.tsx # exécute les commandes de la barre de menus native
│   │   ├── SqlEditor.tsx     # CodeMirror 6 : dialecte du moteur, autocomplétion schéma, ⌘↵ / ⇧⌘↵
│   │   ├── ServerConnectionForm.tsx # hôte, port, base, utilisateur, mot de passe, TLS + « Test connection »
│   │   ├── editorRegistry.ts # registre id→EditorView pour insérer / sélectionner depuis la sidebar, la palette, l'erreur
│   │   ├── sqlErrorHighlight.ts # extension CodeMirror : soulignement de l'erreur jusqu'à la prochaine modification
│   │   ├── SavedConnectionPicker.tsx # liste des connexions enregistrées (choisir / nommer / marquer production / oublier)
│   │   ├── shortcuts.ts      # libellés de raccourcis selon l'OS (⌘ / Ctrl)
│   │   ├── shortcutList.ts   # tous les raccourcis, par groupe, pour la fiche des raccourcis
│   │   ├── ShortcutsModal.tsx # fiche des raccourcis clavier (?, Help, palette)
│   │   ├── SidebarSection.tsx # section repliable de la sidebar
│   │   ├── access/           # fenêtre Access : AccessModal, PrivilegeMatrix, RolePanel, NewRoleForm ; section de la sidebar
│   │   └── ui/               # primitives : Modal, ContextMenu, TextPrompt
│   └── canvas/
│       ├── GraftCanvas.tsx   # <ReactFlow> : nœuds, liens, menus contextuels, suppression clavier, drag→zone
│       ├── useCanvasNavigation.ts # tous les déplacements par commande : aller à un nœud, recentrer, cadrer, zoomer
│       ├── canvasView.ts     # le canvas affiché, vu du store : où créer un nœud, montrer ce qui vient d'être créé
│       ├── canvasFlight.ts   # l'animation de vue en cours et sa destination, partagées par toutes les commandes
│       ├── usePageViewport.ts # position et zoom propres à chaque page (session)
│       ├── useWheelRouting.ts # molette : le canvas, ou le contenu du bloc sélectionné, décidé une fois par geste
│       ├── useHandTool.ts    # Espace + glisser et clic milieu, même depuis un bloc
│       ├── usePinchGesture.ts # pincement du trackpad sur WebKit (macOS)
│       ├── BackToBlocks.tsx  # bouton de retour quand aucun bloc n'est visible
│       ├── NavigationHints.tsx # rappel des gestes, à droite des onglets de pages
│       ├── useBlockKeyboardNavigation.ts # ⌥↑/↓ entre blocs (ordre de lecture), F recentre, Entrée → éditeur
│       ├── useCanvasEditShortcuts.ts # hors éditeur : ⌘Z / ⇧⌘Z annuler / rétablir, ⌘C / ⌘X / ⌘V copier / couper / coller des nœuds
│       ├── canvasKeyTarget.ts # une touche vise-t-elle le canvas (pas un champ, un éditeur, une modale) ?
│       ├── EmptyCanvas.tsx   # aide sur une page vide : nouveaux blocs, départs depuis la base
│       ├── nodes/            # SqlBlockNode, ClaudeRunStrip, ResultBlockNode, GroupNode, NoteNode, TableNode, BlockConnectors, RunHistoryModal, BlockTagsModal, BlockParameters, blockChrome, useEditableTitle
│       ├── links/            # LinkEdge, LinkMarkers, ConnectionPreview, floatingGeometry, useCanvasLinks, linkStyle
│       └── results/          # ResultTable, CellValueModal (visionneuse de valeur), RowRecordModal (ligne en fiche), JsonTreeView, ChartView, PlanView/usePlan, clipboard
└── src-tauri/                # backend Rust (Tauri)
    ├── Cargo.toml            # deps Rust (tauri, sqlx, libsqlite3-sys, tokio, keyring, rmcp, hmac / sha2 / base64 / stringprep, plugins)
    ├── tauri.conf.json       # config app (fenêtre, bundle, identifier)
    ├── capabilities/default.json  # permissions du webview : `core:default` uniquement
    └── src/
        ├── main.rs           # appelle graft_lib::run()
        ├── bin/graft-mcp.rs  # serveur MCP pour Claude (stdio) : graft_lib::mcp::serve_stdio(projets)
        ├── bridge.rs         # pont en direct app ↔ graft-mcp (127.0.0.1 + jeton, bridge.json)
        ├── file_lock.rs      # verrou entre l'app et les graft-mcp pour écrire un .graft (files.lock) + test
        ├── known_projects.rs # projets ouverts dans Graft (projects.json), servis par graft-mcp sans argument
        ├── claude_access.rs  # autorisation d'écrire de Claude par projet et serveurs de production (claude-access.json) + tests
        ├── claude_desktop.rs # « Install in Claude Desktop… » : entrée graft dans claude_desktop_config.json
        ├── mcp/
        │   ├── mod.rs        # tools MCP (projets, schéma, blocs, requêtes en lecture seule, édition de blocs, écriture en base)
        │   ├── execute_write.rs # déroulé d'une écriture en base : autorisation, analyse, confirmation, trace, exécution + tests
        │   ├── write_guard.rs # ce qu'une écriture peut contenir : autorisé, à confirmer, refusé + tests
        │   ├── row_reach.rs  # une instruction touche-t-elle toutes les lignes ? pour write_guard + tests
        │   ├── sql_lexer.rs  # lexer SQL tolérant par dialecte, pour write_guard + tests
        │   ├── confirmations.rs # jetons de confirmation à usage unique + tests
        │   ├── write_trace.rs # bloc qui garde la trace d'une écriture (data.claudeRun) + tests
        │   ├── project.rs    # lecture des .graft (toutes versions) côté Rust + tests
        │   ├── blocks.rs     # create_block / update_block sur le JSON du .graft
        │   ├── prompts.rs    # prompts MCP (migration, plan, documentation)
        │   ├── resources.rs  # resources MCP (schéma, SQL des blocs)
        │   ├── sql_text.rs   # favoris {{nom}}, paramètres :nom, EXPLAIN
        │   └── inserts.rs    # génération d'INSERT (portage de orm.ts)
        ├── lib.rs            # Builder Tauri, commandes, garde fermeture/quit si non sauvegardé
        ├── db/
        │   ├── mod.rs        # ConnectionConfig, commandes execute_sql / execute_parameterized_sql / introspect_schema / test_connection, run_read_only (MCP) + tests
        │   ├── session.rs    # session partagée par les blocs (SET, transactions, tables temporaires) + tests
        │   ├── write_batch.rs # lot d'écritures de Claude : tout ou rien, délai, issue inconnue + tests d'intégration
        │   ├── same_server.rs # deux connexions peuvent-elles mener au même serveur ? (production pour Claude) + tests
        │   ├── ssh_tunnel.rs # tunnels SSH par le client OpenSSH du système (ssh -N -L), un par bastion et serveur
        │   ├── test_support.rs # lecture des serveurs de test (GRAFT_TEST_POSTGRES / GRAFT_TEST_MYSQL)
        │   ├── results.rs    # agrégation des résultats d'un script, conversion texte → JSON + tests
        │   ├── sqlite.rs     # moteur SQLite (fichier) + tests
        │   ├── postgres.rs   # moteur PostgreSQL (protocole simple) + tests d'intégration
        │   ├── mysql.rs      # moteur MySQL / MariaDB (requête texte) + tests d'intégration
        │   ├── access.rs     # commandes read_access / set_role_password, types communs + tests d'intégration
        │   ├── postgres_access.rs # rôles et droits lus dans les catalogues, empreinte SCRAM du mot de passe
        │   ├── mysql_access.rs # rôles et droits lus dans la base `mysql`, repli SHOW GRANTS
        │   └── mysql_grants.rs # analyse d'une ligne SHOW GRANTS + tests
        ├── credentials.rs    # mots de passe dans le trousseau du système
        ├── menu.rs           # barre de menus native, relaie les commandes au frontend
        ├── notebook.rs       # E/S fichiers (atomique, .graft only / chemins accordés), projets, path_exists + tests
        ├── scope.rs          # FileScope : chemins accordés par dialogue pour la session + tests
        └── dialogs.rs        # dialogues natifs côté backend (fichiers, dossier, confirmation)
```

## Flux de données

### Exécution d'une requête
1. L'utilisateur clique **▶** sur un bloc (ou ⌘↵) → `runBlock(id)` dans le store
   (`executionSlice`). Avec une sélection non vide dans l'éditeur, ⌘↵ appelle
   `runBlock(id, { from, to })` : seul ce morceau est exécuté, la position d'une
   erreur est décalée de `from` pour être soulignée au bon endroit du bloc, et
   l'entrée d'historique porte `isSelection: true`. Si la base du projet est introuvable (`dbStatus:
   "missing"`), l'exécution est **refusée** avec un message : on ne laisse pas
   SQLite créer silencieusement une base vide à la place.
   **Serveur de production** : si la connexion correspond à une connexion
   enregistrée marquée `isProduction` (`isProductionConnection`), le SQL qui
   peut modifier la base (`mayModifyDatabase`, `src/domain/sqlStatements.ts` :
   tout ce qui n'est pas une lecture d'après le premier mot de chaque
   instruction, plus les `WITH … DELETE/UPDATE/INSERT/MERGE`) passe d'abord
   par une confirmation native (`confirmDialog`). `runBlock` demande pour un
   bloc ; `runChain`, `runUpTo`, `runAll` et `runZone` demandent **une fois** pour toute
   la série, puis exécutent via `executeBlock` (interne, sans question). La même
   question (`confirmRun`) couvre les lignes modifiées qu'une exécution
   remplacerait, et un bloc de changements lancé à contretemps (déjà appliqué, ou
   que plus aucun tableau ne porte) : un seul dialogue, même quand plusieurs
   raisons s'ajoutent. Les lancements groupés passent par `runConfirmedSequence`,
   qui en écarte d'abord les blocs de changements (`holdsRowChanges`).
2. Le store passe le bloc en `running` et appelle la commande Tauri
   `execute_sql` avec `{ connection, sql, maxRows: MAX_FETCH_ROWS, isTransaction }`
   (`src/database.ts`). Si le SQL (favoris développés) contient des
   paramètres `:nom`, `planBlockRun` (`domain/queryParameters.ts`) le découpe
   autour d'eux et appelle à la place `execute_parameterized_sql` avec
   `{ fragments, values }` (une valeur par occurrence, prise dans
   `data.parameterValues`, sauvegardé dans le `.graft` ; `null` = SQL `NULL`) ; il refuse avant tout
   appel un bloc de plusieurs instructions ou une valeur vide. Le repérage
   ignore texte entre quotes, identifiants quotés, commentaires, corps
   `$tag$…$tag$` et tout `:` précédé d'un caractère d'identifiant ou d'un `:`
   (`::type`, `arr[1:n]`, `@v := 1`).
3. Côté Rust, `execute_sql` passe par la **session** du projet (connexion
   ouverte au premier besoin puis réutilisée, voir plus haut). **PostgreSQL /
   MySQL** : à l'ouverture, délai max 10 s avec un message lisible si le serveur
   ne répond pas, et mot de passe lu dans le trousseau ; le SQL est envoyé **sans
   paramètres** (protocole simple PostgreSQL, requête texte MySQL). Ce mode
   accepte un **script de plusieurs instructions** (migrations) et renvoie chaque
   valeur en texte : nombres et booléens sont restaurés d'après le type de
   colonne, le reste (dates, décimaux très longs, JSON, types d'extension) reste
   du texte, sans perte. **SQLite** (`db/sqlite.rs`) : connexion
   `SqliteConnection` sur le fichier (`SqliteConnectOptions::filename` +
   `create_if_missing` — pas de parsing d'URL, donc les chemins Windows ou
   contenant `?`/`#` passent tels quels) ; chaque cellule est sondée i64 → f64
   → bool → String → blob.
   Les trois moteurs lisent le script en **flux** (`fetch_many`) dans un
   `ResultCollector` (`db/results.rs`) : seules les `max_rows` premières lignes
   **de chaque instruction** sont converties en `serde_json::Value`, les
   suivantes sont seulement **comptées** ; les `rows_affected` s'additionnent.
   La **dernière** instruction qui renvoie des lignes remplit le résultat, et
   les précédentes arrivent dans `earlier_result_sets` (19 au plus, les plus
   récentes ; absent pour un résultat unique). Sur SQLite, un résultat vide
   garde ses **noms de colonnes** (lus via `prepare`) pour afficher les
   en-têtes. Une valeur que le JSON ne porte pas (octets non textuels en SQLite et
   MySQL, nombre infini…) devient une étiquette (`<3 bytes>`) dont la place est
   notée dans `opaque_cells` (`[ligne, colonne]`, absent sans aucune) : un vrai
   texte `<3 bytes>` reste un texte. `domain/opaqueCells.ts` s'en sert pour ne
   jamais réécrire une étiquette (édition, copie de ligne, INSERT générés) ; le
   serveur MCP suit la même règle.
4. Le résultat (`QueryResult { columns, rows, rows_affected, elapsed_ms,
   total_rows, truncated }`) passe par `withStatementResults`
   (`domain/resultSets.ts`) : s'il y a plusieurs jeux de résultats, il les
   range tous dans `statement_results` (le dernier affiché,
   `shown_statement_result`) ; `showStatementResult` recopie un autre jeu dans
   les champs du résultat, si bien que tout ce qui agit sur « le résultat »
   (exports, référence, INSERT générés) suit celui qui est affiché. Il revient
   ensuite au store, qui met le bloc en `success` (ou
   `error`) et déclenche le rendu inline (`ResultTable` ou message d'erreur).

**Plafond de lignes (perf)** — la conversion JSON + la sérialisation IPC de
Tauri sont le vrai coût d'un gros résultat (50 000 lignes × 19 colonnes ≈ 950 000
valeurs). `execute_sql` ne convertit donc que les `max_rows` premières lignes
(défaut **5000**, `MAX_FETCH_ROWS` côté store), tout en renvoyant le **vrai**
total (`total_rows`) et un drapeau `truncated` affiché dans le pied du bloc
(« 5000 / 50000 row(s) · truncated »). L'UI pagine ensuite ces lignes (100/page).

### Projets (création / ouverture / sauvegarde)
Un **projet** = un fichier `.graft` + une **connexion** (fichier SQLite ou
serveur PostgreSQL/MySQL). Le cycle de vie vit dans `projectSlice.ts` :

- **Créer** (`createProject({ name, directory, database, withSampleCanvas })`) :
  `create_project_paths` valide le nom (non vide, ni `.`/`..`, ni séparateur ni
  caractère interdit sous Windows), **refuse un `.graft` déjà existant**, puis
  dérive `<dir>/<name>.graft` et `<dir>/<name>.db`. `database` vaut
  `{ engine: "sqlite", existingFile }` (nouvelle base `<name>.db`, créée à
  l'introspection, ou fichier existant) ou `{ engine: "server", server,
  password }` : le mot de passe est rangé dans le trousseau
  (`save_password`) et la connexion ne garde que son `credentialId` ;
  `password: null` (connexion enregistrée, champ laissé vide) réutilise le
  `credentialId` existant sans toucher au trousseau. Option
  **canvas d'exemple** (`sampleCanvas.ts`) : trois blocs liés *Create schema →
  Seed data → Revenue by customer*, écrits pour le dialecte du moteur
  (`INSERT OR IGNORE` / `ON CONFLICT DO NOTHING` / `INSERT IGNORE`) ; décoché
  par défaut pour un serveur, qui contient souvent de vraies données. Le
  `.graft` est écrit immédiatement.
- **Sauvegarder** (`saveProject()`) : écrit dans le `projectPath` courant sans
  dialogue ; état d'exécution remis à zéro, `errorRange` et `history` retirés
  (fichiers diff-friendly) ; écriture
  **atomique** (`<fichier>.tmp` puis `rename`). Les erreurs arrivent en toast.
- **Ouvrir** : `openProjectByPath(path)` / `openProjectFromDialog()` ; le JSON
  passe par `deserializeProject` (migration des anciennes versions). Un fichier
  illisible est retiré des récents.
- **Réglages** (`ProjectSettingsModal`, clic sur le nom du projet ou sur la
  pastille de base) : renommer (`renameProject`), voir l'état de la base,
  changer de moteur, **choisir un autre fichier** (`relinkDatabaseFromDialog`)
  ou **modifier la connexion serveur** (`changeConnection(connection,
  password)` : `null` garde le mot de passe enregistré, `""` l'efface),
  revérifier, **fermer le projet** (`closeProject`, avec confirmation si non
  sauvegardé). « Test connection » (`test_connection`) renvoie la version du
  serveur avant d'enregistrer quoi que ce soit.
- **Base introuvable** : `refreshSchema` vérifie d'abord l'existence du fichier
  (`path_exists`). Seule la création de projet peut créer la base
  (`{ mayCreateDatabase: true }`) ; sinon `dbStatus` passe à `missing`, la
  pastille de la toolbar devient rouge et les exécutions sont refusées jusqu'au
  « relink ». `dbStatus` vaut `none` / `ok` / `missing` / `error` ; pour un
  serveur, `error` signifie injoignable ou connexion refusée (les exécutions
  restent possibles, le serveur peut revenir).
- **Revenir** : `goHome()` garde le projet chargé ; l'accueil propose « Back to
  <projet> » (`resumeProject()`).

### Plusieurs bases dans un projet
Un projet a une **base principale** (`connection`) et peut en ajouter d'autres
(`addedDatabases`, `domain/projectDatabases.ts`, `slices/databasesSlice.ts`),
par exemple une base de reporting à côté de la base applicative.

- **Base d'un bloc** : `data.databaseId` (absent : la principale), résolu par
  `connectionOfBlock`. Un bloc dont la base a été retirée **ne bascule jamais**
  sur une autre : il échoue avec un message tant qu'on ne lui en choisit pas
  une (puce de base dans son en-tête, `setBlockDatabase`). Retirer une base
  utilisée par des blocs, ou dont des lignes ont des modifications en attente,
  demande confirmation ; les modifications sont alors abandonnées et sa session
  fermée.
- **Changer la connexion d'une base ajoutée** (`changeDatabaseConnection`,
  crayon de sa ligne dans les réglages, même formulaire que l'ajout) : elle
  garde son id et son nom, donc ses blocs la suivent ; le mot de passe saisi
  va au trousseau, l'ancienne session est fermée et l'explorateur la montre à
  sa nouvelle adresse. Comme `changeConnection` pour la base principale (réglages
  et *Choose a SQLite file…*), elle demande d'abord (`confirmMovingDatabase`) si des
  modifications de lignes seraient perdues ; un refus ne change rien.
- **Base explorée** (`activeDatabaseId`, null : la principale ; jamais
  sauvegardée) : c'est elle que décrivent `dbSchema`, `dbRoutines`, `dbEnums`,
  `dbSequences`, `schema` et `dbStatus`. `refreshSchema` introspecte
  `activeConnection` ; en quittant la principale, son schéma est gardé dans
  `mainDbSchema` pour le cache du fichier. Les nouveaux blocs (et le SQL
  généré par l'explorateur, `sqlDialectOf`) visent la base explorée ; le SQL
  dérivé d'un bloc (plan, brouillon de rollback, actions sur ses résultats) vise
  la base de ce bloc, dans son dialecte (`dialectOfBlock`).
- **Ce que le schéma exploré ne doit pas tromper** : un bloc d'une autre base
  ne reçoit ni complétion par schéma, ni soulignement de table inconnue
  (`isOnActiveDatabase`) ; les liens de dépendance ne relient que des blocs de
  la même base (`deriveDependencyLinks`, clé `base + objet`) ; une fusion de
  blocs de bases différentes est refusée.
- **Exécution** : chaque bloc tourne dans la session de sa base (voir *Session
  partagée*) ; une base SQLite non explorée est vérifiée (`path_exists`) avant
  chaque exécution, pour ne jamais créer un fichier vide. Les migrations
  enregistrent la base de leur bloc ; la confirmation « production » vaut pour
  la base de chaque bloc. `refreshTransactionState` interroge toutes les bases
  (`openTransactionDatabaseIds`) et *Commit* / *Rollback* terminent chacune des
  transactions ouvertes.

### Modifications non sauvegardées
Fermer, changer ou recharger un projet et quitter Graft comptent aussi les
modifications de lignes en attente (`unsavedWork`) : le `.graft` ne les contient
jamais (`notebookFormat` retire `rowEdits`), donc elles ne rendent pas le projet
« dirty », mais les perdre se confirme.

Le projet est **« dirty »** quand ce qui serait écrit sur disque diffère de ce
qui a été sauvegardé ou ouvert en dernier. Plutôt que de marquer chaque action,
le store compare une **empreinte** (`fingerprint` = `serializeNotebook` en JSON,
sans `dbSchema`) à celle enregistrée par `markProjectSaved` (création,
ouverture, sauvegarde) — voir `store/unsavedChanges.ts`. Conséquence : ce que le fichier ne stocke pas — résultats, statut
d'exécution, sélection, viewport — ne rend jamais le projet dirty ; éditer du
SQL, déplacer/redimensionner un bloc, renommer, changer de vue de résultat,
oui.

- `hasUnsavedChanges(state)` : calcul **exact et synchrone**, utilisé par les
  gardes. `createProject` et `openProjectByPath` demandent confirmation
  (`confirmDialog` natif, « Discard changes ») avant d'abandonner des
  changements ; refus → rien ne change (`createProject` renvoie `false` et la
  modale reste ouverte).
- `state.isDirty` : même information, **débouncée** (250 ms, `subscribe` sur
  `nodes`/`edges`/`pages`/`snippets`/nom/base) pour l'UI — point orange après
  le nom du projet, icône Save mise en avant, « Back to <projet> ● » sur
  l'accueil.
- Chaque bascule de `dirty` est poussée au backend (`set_unsaved_changes`) :
  `lib.rs` intercepte **la fermeture de la fenêtre** (`WindowEvent::CloseRequested`)
  et **la sortie de l'app** (`RunEvent::ExitRequested` sans code, ex. ⌘Q sur
  macOS) et affiche une confirmation native « Quit without saving » ; le drapeau
  est remis à zéro avant de fermer pour ne pas redemander.
- **⌘S / Ctrl+S** sauvegarde (écouteur global dans `App.tsx`, actif sur le
  canvas, y compris depuis un éditeur).
- **Sauvegarde automatique** (préférence `isAutoSaveEnabled`, `uiSlice`,
  activée par défaut, rangée dans `localStorage` avec les autres préférences) :
  un `subscribe` de `useGraftStore.ts` lance `saveProject` 1,5 s après que
  `isDirty` passe à vrai, délai relancé à chaque changement de `nodes`, si bien
  qu'un glisser ne déclenche qu'une écriture à la fin. Bascule dans la palette.
- **Changement du fichier hors de Graft** (`store/projectFileSync.ts`) : le
  texte exact du `.graft` lu ou écrit en dernier est gardé
  (`rememberProjectFileContents`, appelé par `writeProjectFile` et
  `showProject`). `checkProjectFileOnDisk` relit le fichier et compare : égal,
  rien ; différent et projet propre, rechargement (`showProject`, page active
  gardée si elle existe encore, session de base conservée) + notification ;
  différent avec des modifications, `confirmDialog` — *Reload* recharge, sinon
  le texte du disque devient la référence pour ne pas redemander, et la
  prochaine sauvegarde l'écrase, sauf les traces des écritures de Claude, qui
  sont reprises (`keepClaudeRuns`). La sauvegarde passe à `save_notebook` le
  texte connu : si le fichier a changé entre-temps, rien n'est écrit et
  `saveProject` recommence par la comparaison. Déclenché par l'événement `focus` de la
  fenêtre (`useProjectFileWatch`, monté dans l'espace projet) et au début de
  `saveProject` (qui n'écrit pas si le projet vient d'être rechargé). Comparer
  le contenu plutôt qu'une date évite toute fausse alerte après nos propres
  écritures. Aussi déclenché par l'événement Tauri `bridge-project-changed`
  du pont en direct (§ Intégration Claude).
- **Blocs écrits par Claude, fusionnés sans question**
  (`src/domain/externalMerge.ts`) : avant de proposer de recharger,
  `checkProjectFileOnDisk` tente une fusion à trois versions (dernier texte
  connu, disque, canvas). Elle n'accepte que des blocs SQL ajoutés et des
  changements de SQL / titre / type d'un bloc que l'utilisateur n'a pas touché ;
  toute autre différence (suppression, conflit, autre champ) rend `null` et on
  retombe sur la question *Reload*. Les modifications non sauvegardées du
  canvas sont gardées. Le compte rendu d'une écriture de Claude (`claudeRun`)
  se fusionne à part : la version du disque gagne toujours. Les traces qui
  arrivent entrent dans tous les états retenus par l'annulation du canvas
  (`exemptFromUndo`) : annuler ses propres gestes ne les efface pas.

### Projets récents
Liste persistée dans **`localStorage`** (`graft.recentProjects`, max 12) :
`{ name, projectPath, engine, connectionLabel, modifiedAt }` (les entrées
antérieures à la v7 ont `dbPath` à la place). Mise à jour (remontée en tête)
à chaque création / ouverture / sauvegarde. Affichée sur l'accueil sous forme de
cartes (base, date relative) ; un projet dont le fichier a disparu est signalé
« File not found » (`path_exists`) ; recherche au-delà de 6 projets ; retrait de
la liste (✕) sans toucher au fichier.

## Liens entre blocs

Les liens sont **typés** : chaque type a un sens, un tracé et des règles
(`src/domain/links.ts`, rendu dans `src/canvas/links/`).

| Type | Créé par | Sens | Tracé |
|------|----------|------|-------|
| `flow` | l'utilisateur | « la cible s'exécute après la source » | trait plein accent, flèche |
| `result` | Graft | bloc SQL → son bloc résultat | tirets gris |
| `dependency` | **déduit du SQL** | la cible utilise un objet créé par la source | pointillés violets + noms des objets |
| `reference` | **lu dans le schéma** | clé étrangère : la table source référence la table cible | trait turquoise + colonnes |

**Tracer un lien** : chaque bloc SQL porte un connecteur par côté (visible au
survol). Pendant le glisser, **tout le bloc cible devient zone de dépôt**
(`BlockConnectors`) : vert si accepté, rouge sinon. Lâcher dans le vide **crée
un nouveau bloc déjà lié** (`onConnectEnd`). Les connexions sont validées par
`checkFlowLink` : pas de lien vers soi, pas de doublon, uniquement entre blocs
SQL, **pas de boucle** (la cible ne doit pas déjà précéder la source). Un refus
est expliqué dans un toast.

**Tracé flottant** (`floatingGeometry.ts`) : un lien part et arrive sur le côté
de chaque bloc qui fait face à l'autre (intersection de la droite entre centres
avec le bord), en courbe de Bézier. Des ancres invisibles restent montées pour
que React Flow sache toujours rendre les liens.

**Interagir** : clic = sélection (le lien s'épaissit ; sélectionner un bloc met
aussi ses liens en avant) ; un lien `flow` sélectionné affiche une pastille
*légende / inverser / supprimer* ; double-clic sur la légende pour l'éditer ;
**Suppr / Retour arrière** supprime les liens et blocs sélectionnés (les
cascades passent par `deleteNodes` via `onBeforeDelete`) ; clic droit = menu
(légende, inverser, lancer la chaîne, supprimer ; pour une dépendance : « en
faire un lien d'exécution » ou masquer les dépendances).

**Exécution en chaîne** (`executionSlice.ts`) : `runChain(id)` exécute le bloc
puis tous ses descendants `flow` ; `runUpTo(id)` ses ancêtres puis lui ;
`runAll()` toute la page, `runZone(zoneId)` les blocs SQL dont `parentId` est la zone. L'ordre est topologique (`orderForExecution`),
départagé par l'ordre de lecture (haut→bas, gauche→droite). Les blocs en attente
passent en `queued`, le lien en cours s'anime, et **la chaîne s'arrête à la
première erreur** (les suivants repassent `idle`, un toast le dit). Raccourci
éditeur : **⇧⌘↵ / Shift+Ctrl+Entrée**.

**Dépendances détectées** (`sqlLexer.ts`, `sqlObjects.ts`, `dependencies.ts`) :
le SQL est découpé en **jetons** par un lexer qui lit comme les moteurs
(commentaires `/* */` imbriqués, chaînes `''` et `E'\''`, identifiants `"…"`,
`` `…` ``, `[…]`, corps `$tag$ … $tag$` lus comme du code), puis analysé
**clause par clause** : `CREATE` (tables, vues, vues matérialisées, index,
triggers, routines, séquences, types ; le `ON table` d'un index ou trigger),
`ALTER … RENAME TO` (crée le nouveau nom), `FROM`/`JOIN` (listes, alias,
sous-requêtes, fonctions de table comptées comme appels), `INTO`, `UPDATE`
(pas `FOR UPDATE`, `DO UPDATE`, `BEFORE UPDATE ON`), `REFERENCES`, `DROP`,
`TRUNCATE`, `REFRESH`, `COPY`, `LOCK`, `nextval('seq')`. Les parenthèses sont
des portées : un `FROM` n'y nomme des tables qu'après un `SELECT`/`DELETE`
(donc pas `EXTRACT(year FROM d)`), et les noms de CTE valent pour leur seule
instruction. Choix assumé : pas d'arbre syntaxique complet ni de bibliothèque
de parsing (elles refusent du SQL valide des dialectes, comme le parseur de
sql-language-server) ; une instruction non comprise donne moins de noms,
jamais une erreur. Cette analyse relie le bloc qui **crée** un objet aux blocs qui
l'**utilisent** ; une fonction ou procédure créée sur la page est aussi reliée
aux blocs qui l'**appellent** (`nom(…)`, `CALL nom`, `EXECUTE FUNCTION nom` —
champ `calls`, à part de `uses` car il contient aussi les fonctions natives,
sans effet tant qu'aucun bloc ne crée ce nom). Ces liens ne sont **jamais sauvegardés** : ils sont recalculés
(mémoïsés sur le SQL, pas sur les positions) par `useDependencyLinks`, et masqués
quand un lien `flow` relie déjà les deux blocs dans le même sens. Affichage
basculable (toolbar, menu du canvas, palette ; préférence mémorisée).
L'analyse sert à **montrer**, jamais à décider d'une action sur la base.
Le soulignement des tables inconnues (`unknownTables.ts`) lit les mêmes
positions (`findTableReferences` : tables de `FROM`, `JOIN`, `INSERT INTO`,
`UPDATE`, hors CTE ; un `SELECT … INTO x` de PL/pgSQL n'est pas une table).


### Éditeur SQL & autocomplétion
- **`src/components/SqlEditor.tsx`** : CodeMirror 6 (dialecte du moteur du projet), coloration
  syntaxique, **numéros de ligne**, **active line**, **bracket matching** +
  auto-close, indentation à la volée, **autocomplétion** ouverte à la frappe
  (`activateOnTyping: true`, sources combinées `schemaCompletionSource` +
  `keywordCompletionSource` + `enumLabelCompletionSource` : dans une chaîne
  comparée à une colonne de type énuméré — `=`, `<>`, `!=`, `IN (…` — les
  valeurs du type, via `domain/enumCompletion.ts` et la facette
  `enumTypesFacet` alimentée par `dbEnums`), **Échap** qui rend la main au canvas en
  sélectionnant le bloc (la liste de complétion garde Échap pour se fermer ;
  `useBlockKeyboardNavigation` écoute ensuite, en phase de capture pour passer
  avant React Flow qui décalerait le nœud, ⌥↑/↓ — `adjacentSqlBlock`, ordre de
  lecture — et Entrée) et raccourci **`Mod-Enter` (Ctrl/Cmd+Entrée)** pour
  exécuter le bloc focalisé (keymap en `Prec.highest`).
- **Tables et colonnes inconnues, avant exécution** : `unknownNameHighlight`
  (`src/components/unknownNameHighlight.ts`, un `ViewPlugin`) souligne en
  orange, à la frappe, les tables nommées après `FROM` / `JOIN` / `INTO` /
  `UPDATE` que ni la base ni la page ne connaissent (`findUnknownTables`,
  `src/domain/unknownTables.ts`). Les noms connus viennent de
  `knownTablesKey` (`src/store/knownTables.ts`) : tables du schéma + tables
  créées par les blocs de la page, en une chaîne triée mise en cache sur
  `nodes`/`dbSchema`, pour que les blocs ne se re-rendent que si l'ensemble
  change. Faute de vrai parseur, la règle se tait dès qu'elle doute : CTE,
  argument de fonction (`EXTRACT(year FROM d)`), fonction-table, catalogues
  système (`information_schema`, `pg_*`, `sqlite_*`), clauses `FOR UPDATE` /
  `ON DUPLICATE KEY UPDATE`. Le même plugin souligne aussi les colonnes
  qualifiées (`alias.colonne`, `table.colonne`) absentes de leur table
  (`findUnknownColumns`, `src/domain/unknownColumns.ts`) : l'alias est résolu
  via les `FROM` / `JOIN` du bloc, et seules les tables du schéma lu sont
  vérifiées (une table créée par la page, dont on ignore les colonnes, est
  ignorée). Désactivé tant que le schéma n'est pas lu.
- **Serveur de langage (`src/lsp/`)** : `useSqlLanguageServer` (monté dans
  l'espace projet) démarre une fois `sql-language-server` dans un Web Worker
  et lui envoie le schéma à chaque changement de `dbSchema` / `dbRoutines`
  (`toLanguageServerSchema`, `domain/languageServerSchema.ts` : `schema.table`
  → `database` + `tableName`, type de colonne en description, routines en
  fonctions). Le serveur est configuré sur son adaptateur `json` : il lit un
  fichier du `fs` en mémoire du worker, rempli par la notification
  `graft/schema` ; il ne se connecte jamais à une base et ne voit aucun mot de
  passe. Le transport (`workerTransport`) répond lui-même à la requête
  `workspace/configuration` du serveur, que le client CodeMirror ne gère pas.
  Chaque éditeur est un document `graft://block/<id>.sql`
  (`client.plugin`). Quand le serveur est prêt, `serverCompletionSource`
  remplace `schemaCompletionSource` + `keywordCompletionSource` ; tant qu'il
  démarre, ou s'il a échoué, ces sources intégrées restent. La barre d'état
  dit lequel complète. Le bundle du worker (≈ 320 Ko) passe par
  `vite/sqlLanguageServerWorker.ts`, appliqué aux seuls workers : `fs`,
  `path`, `process`, `events`, `log4js` vers les doublures ; clients de base
  (pg, mysql2, sqlite3, BigQuery), journal fichier, connexion stdio, sqlint et
  diagnostics retirés ; une seule copie de `vscode-languageserver-protocol` /
  `vscode-jsonrpc` (deux copies cassent les héritages de classes). Le module
  natif `sqlite3`, dépendance du paquet, n'est jamais compilé
  (`ignoredBuiltDependencies`).
- **Survol d'une table** : `tableHoverTooltip` (`hoverTooltip` de
  CodeMirror) affiche les colonnes, types, clé primaire et clés étrangères de
  la table survolée, et l'estimation de son nombre de lignes quand le serveur
  en a une (`domain/tableHover.ts` : `wordAt`, `findHoveredTable`,
  `summarizeTable`, `rowEstimateLabel`, 12 colonnes au plus). Les tables viennent de `dbSchema` via
  `schemaTablesFacet`. Infobulles et complétion sont rendues dans `<body>`
  (`tooltips({ parent: document.body })`) : un bloc rogne son contenu.
- **Aller à la définition** : ⌘/Ctrl-clic dans l'éditeur (prop `tableJump` de
  `SqlEditor`) lit le nom sous le pointeur ; `SqlBlockNode` cherche le bloc de la
  page qui crée cette table (`findBlockCreatingTable`, `store/knownTables.ts`,
  même normalisation que les liens de dépendance) et centre la vue dessus. Le
  saut part au `click`, bouton relâché, et n'atteint pas React Flow : il y verrait
  un ajout à la sélection. Sans bloc trouvé, le clic garde son effet normal.
- **Erreurs situées** : quand une exécution échoue, `executionSlice` lit
  l'erreur (`readSqlError`) et calcule `data.errorRange` avec
  `locateSqlError` (`src/domain/sqlErrorLocation.ts`) : position renvoyée par
  PostgreSQL (`PgErrorPosition::Original`, convertie des caractères vers les
  index JavaScript), sinon le texte cité par MySQL (`near '…' at line n`) ou
  SQLite (`near "…": syntax error`), ou le nom d'une table / colonne
  introuvable cherché comme mot entier. Rien n'est localisé si des `{{favoris}}`
  ont été développés (les positions ne correspondraient plus). L'éditeur
  souligne le jeton fautif et teinte sa ligne (`sqlErrorHighlight.ts`, un
  `StateField` CodeMirror sans dépendance supplémentaire) jusqu'à la première
  modification ; le message d'erreur commence par un bouton **Line n** qui
  sélectionne le jeton (`revealInEditor`). `errorRange` n'est pas sauvegardé.
- **Focus & registre** : chaque `SqlEditor` s'enregistre dans un module
  `src/canvas/editorRegistry.ts` (map `id → EditorView`) via le callback
  `onCreateEditor` de `@uiw/react-codemirror` — la vue est créée de façon
  asynchrone (après un re-render), elle n'est donc pas encore disponible dans un
  `useEffect` de montage — et remonte son focus
  au store (`focusedBlockId`). La sidebar utilise ce registre pour insérer un
  nom de **colonne** au curseur du bloc actif (double-clic colonne). Le
  **double-clic sur un nom de table** appelle plutôt `store.addSelectBlock(table)`
  qui crée et exécute un bloc `SELECT * FROM <table> LIMIT 100;`.
- **Schéma** : `store.schema` (`Record<table, colonnes[]>`) alimenté par la
  commande `introspect_schema`. Rafraîchi à la **création/ouverture** d'un projet
  et après un statement **DDL** réussi (`CREATE`/`ALTER`/`DROP`). Passé tel quel à
  `@codemirror/lang-sql` comme `schema` **et** rendu dans la sidebar
  (`Sidebar.tsx`) : arbre (schémas →) tables → colonnes et index, recherche
  (filtre sur noms de tables + colonnes), bouton **↻** de rafraîchissement
  manuel. Le regroupement par schéma (`src/domain/schemaTree.ts`) n'apparaît
  que s'il y a plus d'un schéma ; ceux du `search_path` viennent en premier et
  sont dépliés, les autres repliés. Les triggers s'affichent sous les index ;
  une section **Routines** liste `store.dbRoutines` (lu à chaque
  introspection, **pas** mis en cache dans le `.graft`, contrairement aux
  tables). Double-clic sur un trigger ou une routine : sa définition s'ouvre
  dans un nouveau bloc (type *trigger* ou *procedure*). Définitions : SQLite
  `sqlite_master.sql`, PostgreSQL `pg_get_triggerdef` / `pg_get_functiondef`,
  MySQL `SHOW CREATE PROCEDURE|FUNCTION` (vide sans le privilège de lire le
  corps) et trigger reconstruit depuis `information_schema.TRIGGERS`.
- Le nœud (`SqlBlockNode`) expose aussi **titre éditable** (double-clic),
  **dupliquer** (⧉), **supprimer** (✕) et **▶ Run** — le run est aussi
  déclenché par `Mod-Enter`.

## Commandes Tauri exposées (`lib.rs`)

| Commande | Signature | Rôle |
|----------|-----------|------|
| `execute_sql` | `(connection: ConnectionConfig, sql: String, max_rows: Option<usize>, is_transaction: Option<bool>) -> Result<QueryResult, SqlError>` | exécute le SQL d'un bloc (script accepté) sur SQLite, PostgreSQL ou MySQL ; `is_transaction` : tout ou rien (voir « Script-transaction ») ; **plafonne** les lignes renvoyées (défaut 5000) ; une erreur vaut `{ message, position? }` (position PostgreSQL, 0-based, en caractères ; `message` reprend le `DETAIL` de PostgreSQL) |
| `execute_parameterized_sql` | `(connection: ConnectionConfig, statement: { fragments: Vec<String>, values: Vec<Option<String>> }, max_rows: Option<usize>) -> Result<QueryResult, SqlError>` | exécute **une** instruction aux paramètres `:nom` découpée par le front (`fragments.len() == values.len() + 1`, au moins une valeur) ; les valeurs sont liées, jamais insérées dans le SQL (voir Sécurité) |
| `apply_row_changes` | `(connection: ConnectionConfig, statements: Vec<String>) -> Result<QueryResult, SqlError>` | applique les changements d'un bloc de relecture : `BEGIN`, une instruction par ligne, `COMMIT` ; chacune touche exactement une ligne, ou tout est annulé (voir « Changements de lignes »). Mises bout à bout, les instructions sont le SQL du bloc : `position` s'y rapporte |
| `introspect_schema` | `(connection: ConnectionConfig) -> Result<DatabaseSchema, String>` | `{ tables, routines, enums, sequences }` : tables/vues avec colonnes (type, notnull, pk, `generated`, `computed`), **clés étrangères**, **index** (colonnes ou expression, unique, primaire) et **triggers** (moment, événements, `CREATE TRIGGER`) ; **routines** PostgreSQL / MySQL (fonctions et procédures, arguments, `CREATE`) ; **enums** PostgreSQL (`pg_enum`, valeurs dans l'ordre `enumsortorder`, absent si aucun ; ceux d'extensions exclus) ; **sequences** PostgreSQL (`pg_sequence` : type, pas, colonne propriétaire via `pg_depend` pour `serial` / `identity`, absent si aucune ; celles d'extensions exclues). Une vue matérialisée est une `view` avec `materialized: true`. PostgreSQL : tous les schémas utilisateur, `schema` renseigné, fonctions d'extensions et agrégats exclus ; MySQL : `DATABASE()` |
| `read_access` | `(connection: ConnectionConfig) -> Result<Option<DatabaseAccess>, String>` | qui peut faire quoi sur les tables : rôles, appartenances, tables et droits accordés (voir « Droits d'accès ») ; `null` sur SQLite |
| `set_role_password` | `(connection: ConnectionConfig, target: { name, host?, isUnlocked }, new_password: String) -> Result<(), String>` | définit le mot de passe d'un compte, hors de tout bloc ; déverrouille un compte MySQL créé verrouillé |
| `reset_session` | `(connection: Option<ConnectionConfig>) -> Result<(), String>` | ferme la session de cette base, ou toutes sans argument (transaction en cours annulée) |
| `transaction_state` | `(connection: ConnectionConfig) -> Result<Option<bool>, String>` | la session de cette base est-elle dans une transaction ? (`None` : la session n'a pas pu répondre) |
| `cancel_query` | `() -> Result<bool, String>` | interrompt l'instruction en cours, quelle que soit sa base (tous moteurs) ; `false` si rien ne s'exécute |
| `test_connection` | `(connection: ConnectionConfig, password: Option<String>) -> Result<String, String>` | vérifie une connexion avant de l'enregistrer ; renvoie la version du serveur |
| `save_password` / `delete_password` / `has_password` | `(credential_id, …)` | mot de passe d'une connexion dans le trousseau du système (jamais relu par le webview) |
| `save_notebook` | `(path: String, contents: String, expected: Option<String>) -> Result<bool, String>` | écrit un `.graft` (atomique, sous le verrou de `file_lock.rs`) ; `false`, sans rien écrire, si le fichier ne contient plus `expected` |
| `load_notebook` | `(path: String) -> Result<String, String>` | lit un `.graft` |
| `write_text_file` | `(path: String, contents: String) -> Result<(), String>` | écrit un fichier texte (export `.sql`, atomique) — **chemin accordé en écriture** requis |
| `read_text_file` | `(path: String) -> Result<String, String>` | lit un fichier texte (import `.json`/`.csv`/`.sql`) — **chemin accordé en lecture** requis |
| `pick_project_file` | `() -> Result<Option<String>, String>` | dialogue « ouvrir un `.graft` » |
| `pick_sqlite_file` | `() -> Result<Option<String>, String>` | dialogue « choisir une base SQLite » |
| `pick_directory` | `() -> Result<Option<String>, String>` | dialogue « choisir un dossier » (emplacement projet) |
| `pick_import_file` | `() -> Result<Option<String>, String>` | dialogue import `.json`/`.csv`/`.sql` ; **accorde la lecture** du chemin choisi |
| `pick_export_file` | `(title, default_name, filter_name, extension: String) -> Result<Option<String>, String>` | dialogue d'export (`.sql`, `.md`) ; **accorde l'écriture** du chemin choisi |
| `pick_export_directory` | `(title: String) -> Result<Option<String>, String>` | dialogue « choisir un dossier » d'export ; **accorde l'écriture de fichiers dedans** (`Access::WriteInto`) |
| `pick_import_directory` | `(title: String) -> Result<Option<String>, String>` | dialogue « choisir un dossier » d'import ; **accorde la lecture des fichiers dedans** (`Access::ReadInto`) |
| `read_sql_files` | `(directory: String) -> Result<[{ name, contents }], String>` | les `.sql` directement dans un dossier accordé (ni sous-dossiers ni fichiers cachés), triés par nom, 1000 au plus |
| `write_sql_files` | `(directory: String, files: [{ name, contents }]) -> Result<usize, String>` | écrit des `.sql` (atomiques) directement dans un dossier accordé ; chaque nom est validé avant toute écriture (pas de dossier, pas de `..` ni de fichier caché, extension `.sql`) |
| `confirm_dialog` | `(title, message, ok_label) -> Result<bool, String>` | confirmation native OK/Annuler |
| `set_unsaved_changes` | `(dirty: bool)` | reflète l'état « non sauvegardé » pour la garde fermeture/quit |
| `set_project_commands_enabled` | `(enabled: bool)` | grise (ou réactive) les éléments de menu qui demandent un projet ouvert |
| `default_project_dir` | `() -> Result<String, String>` | dossier projet par défaut `<Documents\|Home>/Graft` (créé) |
| `create_project_paths` | `(dir, name) -> Result<{projectPath, dbPath}, String>` | valide le nom, refuse un projet existant, dérive `.graft`/`.db` (join cross-platform) |
| `path_exists` | `(path: String) -> bool` | indique seulement si un **fichier** existe (jamais son contenu) : base déplacée/supprimée, projet récent disparu |

> Convention : `db_path`/`sql` côté Rust (snake_case) ↔ `dbPath`/`sql` côté JS
> (Tauri convertit automatiquement le camelCase en snake_case).

## Sécurité du webview

Le webview est traité comme **non fiable** : du contenu rendu (une valeur de
cellule, un fichier importé) ne doit pas pouvoir, via une injection de script,
lire ou écrire n'importe quel fichier du disque.

- **CSP stricte** (`tauri.conf.json` → `app.security.csp`) : `default-src 'self'`,
  `script-src 'self'` (aucun script inline ni distant), `connect-src ipc:
  http://ipc.localhost` (uniquement l'IPC Tauri), `object-src`/`base-uri`/
  `form-action 'none'`, polices et images `'self' data:` (les polices
  `@fontsource` sont inlinées en `data:` par Vite). `style-src` garde
  `'unsafe-inline'` : CodeMirror injecte ses feuilles de style et React/Recharts
  posent des attributs `style` ; c'est pourquoi
  `dangerousDisableAssetCspModification: ["style-src"]` empêche Tauri d'y
  ajouter des nonces (un nonce désactiverait `'unsafe-inline'`). `devCsp` ajoute
  seulement ce que Vite exige en dev (script inline du préambule React Refresh,
  websocket HMR sur `localhost:1420`).
- **Permissions minimales** (`capabilities/default.json`) : `core:default`
  seulement. Le plugin dialog reste initialisé côté Rust mais le webview n'y a
  **pas** accès directement ; le plugin opener (inutilisé) a été retiré.
- **Dialogues côté backend** (`dialogs.rs`, wrappers `src/native.ts`) : le
  backend fixe les filtres et, pour import/export, **accorde** le chemin choisi
  dans un `FileScope` de session (`scope.rs`, accès `Read` ou `Write` par
  chemin exact).
- **Commandes fichiers restreintes** (`notebook.rs`) : `read_text_file` /
  `write_text_file` refusent tout chemin non accordé (une autorisation
  d'écriture n'est pas une autorisation de lecture) ; `save_notebook` /
  `load_notebook` ne touchent que des fichiers **`.graft`** (les projets récents
  vivant dans `localStorage`, on ne peut pas exiger un dialogue à chaque
  réouverture). `path_exists` (inutilisée) a été supprimée.
- **Paramètres liés, jamais concaténés** (`execute_parameterized_sql`) : les
  valeurs passent toujours par une requête préparée, puis l'instruction les
  relit sur la session, ce qui garde le format texte des résultats que le
  décodage de Graft attend (les requêtes préparées sqlx renvoient du binaire
  en PostgreSQL / MySQL). **PostgreSQL** : `describe` de l'instruction avec
  `$n` donne le type inféré de chaque paramètre (`format_type(oid)`), chaque
  valeur est posée par `SELECT set_config('graft.parameter_n', $2, false)`,
  et l'instruction lit `current_setting('graft.parameter_n')::<type>` via le
  protocole simple (un `NULL` s'écrit `NULL::<type>`, constante sans donnée
  utilisateur). **MySQL** : l'instruction (avec `?`) et les valeurs vont
  dans des variables `@graft_*` par des `SET … = ?` préparés, puis
  `PREPARE graft_statement FROM @graft_statement` et `EXECUTE … USING` :
  les valeurs se comportent comme des littéraux (pas de conflit de collation
  avec les colonnes, `LIMIT ?` accepté). **SQLite** : `?N` liés directement
  (sqlx SQLite décode déjà par type). Un entier simple (`42`, pas `007`) est lié
  comme nombre sur MySQL / SQLite (`integer_value`).
- **Limite assumée** : `execute_sql` exécute le SQL de l'utilisateur tel quel —
  c'est la fonction même de l'outil — donc `ATTACH DATABASE` peut toujours créer
  un fichier SQLite où l'on veut. La protection porte sur les commandes
  fichiers, pas sur le moteur SQL.

## Format de fichier `.graft`

**Version 8 (actuelle)** — un projet peut avoir **plusieurs bases** :
`databases` liste celles ajoutées en plus de la base principale (`connection`),
chacune `{ id, name, connection }`, sans mot de passe comme la principale ;
absent quand il n'y en a pas, si bien qu'un projet à une base garde le même
fichier qu'avant. Un bloc qui tourne sur une base ajoutée porte son
`databaseId` dans `data` ; sans, il tourne sur la principale. Le cache
`dbSchema` reste celui de la base principale, quelle que soit la base explorée.

**Version 7** — la base est décrite par `connection` (fichier SQLite
ou serveur PostgreSQL/MySQL, **sans mot de passe**), à la place de `dbType` +
`dbPath`. Migration à la lecture : un ancien `dbPath` devient
`{ engine: "sqlite", path }`. Les colonnes du schéma en cache gagnent
`generated` (clé remplie par la base : rowid, serial/identity, AUTO_INCREMENT) ;
absent des anciens caches, il est alors déduit du type `INTEGER` (SQLite).

**Version 6** — les liens sont **typés** : chaque arête porte
`kind` (`"flow"` ou `"result"`) et, pour un lien `flow`, une légende
optionnelle `label`. Les liens `dependency` ne sont jamais écrits (recalculés
depuis le SQL). Migration à la lecture (`notebookFormat.ts`) : une arête sans
`kind` vers un bloc résultat devient `result`, toute autre devient `flow` ; une
arête dont une extrémité n'existe plus est ignorée.

Depuis la **version 4**, le fichier est **paginé** : `pages[]` (onglets type
Excel), chacune avec ses propres `nodes`/`edges`. Les fichiers v1–v3 (canvas plat
avec `nodes`/`edges` à la racine) restent lisibles et sont migrés en une page
unique « Page 1 » (`pagesFromFile`). Les nœuds ont la même forme qu'avant.

```jsonc
{
  "version": 8,                            // 4 pages · 5 schéma+favoris · 6 liens typés · 7 connexion · 8 bases ajoutées (rétro-compatible en lecture)
  "name": "analytics",
  "connection": { "engine": "sqlite", "path": "/chemin/vers/base.sqlite" },
  // ou { "engine": "postgres", "host": "db", "port": 5432, "database": "app",
  //      "user": "me", "sslMode": "prefer", "credentialId": "graft-…" }
  // (jamais de mot de passe ; null si pas de base)
  "databases": [                           // v8 : bases ajoutées ; absent si aucune
    { "id": "database-...", "name": "Reporting", "connection": { "engine": "sqlite", "path": "/chemin/reporting.db" } }
  ],
  "pages": [{ "id": "page-...", "name": "Page 1", "nodes": [
    {
      "id": "block-...",
      "type": "sqlBlock",                  // sqlBlock | resultBlock | group | note | table
      "position": { "x": 80, "y": 80 },
      "data": {
        "title": "Query 1",
        "blockType": "query",
        "sql": "SELECT 1;",
        "databaseId": "database-...",      // v8 : base ajoutée où il tourne ; absent = base principale
        "status": "idle",                  // toujours réinitialisé à la sauvegarde
        "result": null,
        "error": null,
        "resultView": "table",             // table | json | chart (défaut table ; anciens "records"/"nested" → "json")
        "chartConfig": {                   // config de la vue chart (persistée)
          "type": "bar",                   // bar | line | area | pie
          "xCol": "name",
          "yCols": ["total"]
        },
        "tags": ["perf", "v2.3"],          // tags normalisés (domain/blockTags) ; absent si aucun
        "appliedMigration": {              // blocs migration : dernière exécution complète réussie ; absent sinon
          "appliedAt": "2026-12-17T10:00:00.000Z",
          "target": "billing.db",          // describeConnection() de la base visée
          "sqlFingerprint": "3f2a9c1e"     // FNV-1a du SQL, espaces normalisés
        },
        "rowChanges": {                    // blocs écrits depuis un tableau de résultat ; absent sinon
          "sqlFingerprint": "9be41d07",    // SQL écrit par Graft, pour reconnaître une modification à la main
          "appliedAt": "2026-12-17T10:00:00.000Z" // dernière exécution réussie ; absent avant
        },
        "emitToBlock": false,              // si true : résultat routé vers un bloc lié
        "linkedResultId": null,            // id du bloc résultat lié (si spawn)
        "width": 360,                      // dimensions persistées (NodeResizer)
        "height": 240
      }
    },
    {
      "id": "block-result-...",
      "type": "resultBlock",               // compagnon en lecture seule
      "position": { "x": 500, "y": 80 },
      "data": {
        "sourceId": "block-...",
        "sourceTitle": "Query 1",
        "status": "idle",
        "result": null,
        "error": null,
        "resultView": "json",
        "width": 420,
        "height": 320
      }
    }
  ], "edges": [ { "id": "flow:block-a->block-b", "source": "block-a", "target": "block-b", "kind": "flow", "label": "seed", "condition": "ifNoRows" } ] }]
}
```

**Dimensions par défaut** — tout nœud reçoit une **largeur et une hauteur
explicites** à la création (bloc 520×300, bloc résultat 640×360, groupe
480×340), et un repli est appliqué au chargement des anciens fichiers. Sans
cela React Flow mesure le nœud d'après son contenu : une table à 19 colonnes ou
un script d'INSERT de plusieurs milliers de lignes produisait un bloc démesuré.
Le contenu **scrolle à l'intérieur** ; le bloc reste redimensionnable à la
souris. Les blocs repliés (`collapsed`) sont la seule exception (hauteur
laissée libre pour coller au header).

**Schéma en cache (v5)** — la structure de la base (`dbSchema: TableInfo[]` :
colonnes typées, PK, **clés étrangères**) est introspectée **à la création du
projet**, rafraîchie après chaque DDL réussi (`CREATE`/`ALTER`/`DROP`), et
**sérialisée dans le `.graft`**. Elle est donc disponible dès l'ouverture sans
tout re-déduire, et sert de base aux fonctionnalités relationnelles (ORM).
`store.schema` (`table → colonnes[]`) en est dérivé (`flattenSchema`) pour
l'autocomplétion CodeMirror et la sidebar.

**Blocs favoris / snippets (v5)** — `snippets: Snippet[]` (persistés dans le
`.graft`). Un favori est référencé par `{{nom}}` dans n'importe quelle requête ;
`expandSnippets` (`src/domain/snippets.ts`) substitue la référence par le SQL du
favori **entre parenthèses** (donc utilisable en sous-requête), résout les
références imbriquées, et laisse intactes les références inconnues ou cycliques
(garde anti-boucle + profondeur max 10). L'expansion a lieu dans `runBlock`,
juste avant l'appel à `execute_sql` — le SQL affiché dans l'éditeur reste celui
écrit par l'utilisateur. Le nom d'un favori est normalisé à l'enregistrement
(`toSnippetName` : tout caractère hors `[A-Za-z0-9_.-]` devient `_`) pour
rester référençable — « Query 1 » aurait sinon été un favori impossible à
appeler.

**Pont relationnel (ORM) — `src/canvas/orm.ts`** — la vue JSON/imbriquée est
traitée comme une **vraie source de données relationnelle**. Tout y est pur
(pas de React/store/Tauri), donc testable isolément :

- `matchTable(columns, schema)` — retrouve la table cible par recouvrement de
  noms de colonnes (seuil 60 %), en **excluant les vues** (pas d'INSERT dessus) ;
  à score égal, la table la plus étroite gagne.
- `findForeignKey(child, parent)` — la FK reliant les deux tables, lue depuis le
  schéma en cache (`dbSchema`).
- `generateInserts(result, schema)` — si le résultat a une forme parent→enfants
  (`detectNestedShape`) **et** que les deux côtés correspondent à des tables
  réelles, sort des INSERT **relationnels** : un INSERT parent puis ses enfants,
  avec la FK renseignée : valeur explicite de la colonne visée par la FK (ou de
  la PK) si elle est sélectionnée, sinon la sous-requête
  `(SELECT <clé> FROM <parent> ORDER BY rowid DESC LIMIT 1)`. On n'utilise
  **pas** `last_insert_rowid()` : dès le premier INSERT enfant il désigne
  l'enfant, et le 2ᵉ enfant aurait été rattaché au 1ᵉʳ. Une ligne sans colonne
  mappable devient `INSERT … DEFAULT VALUES`. Sinon, repli sur des INSERT plats
  ligne à ligne,
  avec un placeholder `«table»` si aucune table ne correspond.
- `jsonToInserts(json, schema)` — l'inverse à l'import : les champs scalaires
  d'un objet deviennent une ligne, chaque tableau d'objets devient des lignes
  dans sa propre table, reliées par la FK. Récursif (profondeur max 10).
- Les avertissements (table devinée, colonnes ignorées, FK absente) sont émis en
  en-tête de commentaires SQL — la génération ne se fait jamais en silence.

Exposé par : menu contextuel d'un bloc/résultat (**Generate INSERTs → new
block**, **Copy INSERTs**, **Export INSERTs (.sql)…**) et bouton **Import…** de
la toolbar (`.json` imbriqué → INSERT multi-tables, `.csv` → INSERT dans une
table via `domain/csvImport.ts`, `.sql` → chargé tel quel dans un bloc
`script`). `csvImport.ts` : `parseCsv` (RFC 4180, délimiteur détecté par
`detectDelimiter` parmi `,` `;` tabulation, BOM ignoré ; un champ vide non
quoté vaut `null`), puis `csvToInserts` choisit la table nommée comme le
fichier (avec ou sans schéma), sinon `matchTable` sur l'en-tête, sinon le nom
du fichier (avertissement). Valeurs toujours en littéral chaîne (le serveur
convertit), INSERT multi-lignes par 100, au plus `MAX_IMPORTED_ROWS` (10 000)
lignes ; lignes au mauvais nombre de champs ignorées et signalées. E/S fichier via les commandes `write_text_file` /
`read_text_file`. Le formatage SQL (`quoteIdent`/`sqlLiteral`) est centralisé
dans `src/sqlFormat.ts`.

**Export d'un résultat** — `copyResult` / `exportResult(blockId, format)`
(menus ⋯ des blocs SQL et résultat, entrées communes dans
`nodes/resultExportActions.tsx`) prennent le résultat affiché (le sien ou celui
du bloc résultat lié) et le mettent en forme avec `domain/resultExport.ts` : CSV
RFC 4180 (en-tête, CRLF, guillemets seulement si nécessaire, NULL → champ vide)
ou JSON (tableau d'objets, via `rowToObject`). Un résultat tronqué (limite de
lignes récupérées) est signalé avant l'export.

**Export d'une page** — `dataTransferSlice.exportActivePage(format)` (menu
*File*, palette) rassemble les notes non vides (de haut en bas) et les blocs SQL
dans l'ordre de *Run all* (`orderForExecution` sur l'ordre de lecture), avec les
`{{favoris}}` développés (`expandSnippets`). `domain/pageExport.ts` les met en
forme : script `.sql` (notes en commentaires `--`, jamais `/* */` qu'une note
pourrait fermer ; un titre par bloc avec type et tags) ou document `.md` (une
section par bloc, clôture de code plus longue que toute suite de backticks du
SQL, puis le résultat affiché du bloc, `displayedResult`, en tableau Markdown
limité à `MAX_EXPORTED_RESULT_ROWS` lignes, ou ses lignes affectées) ou
rapport `.html` (même contenu, styles en ligne, ni script ni ressource externe ;
tout texte de la page, cellules comprises, passe par `escapeHtml`, NULL en
classe à part pour le distinguer du texte `'NULL'`). L'écriture
passe par `pick_export_file` puis `write_text_file`.

**Export des migrations en fichiers** — `exportMigrationFiles()` prend les blocs
`migration` de la page dans le même ordre (`pageBlocksInExecutionOrder`, partagé
avec l'export de page), `domain/migrationFiles.ts` les nomme
(`001_<slug du titre>.sql`, numéros élargis au-delà de 999 pour rester triés)
et ajoute le titre en commentaire ; `pick_export_directory` puis
`write_sql_files` les écrivent. Dans l'autre sens, `importMigrationFolder()`
lit un dossier (`pick_import_directory` puis `read_sql_files`) ;
`migrationsFromFiles` trie par nom (nombres comparés comme des nombres), écarte
les `*.down.sql` et les fichiers vides, tire le titre du nom (préfixe de
version retiré) ou de l'en-tête `-- titre` qu'il a lui-même écrit, et
`openMigrationZone` (blocksSlice) les range en colonne dans une nouvelle zone
et les chaîne par des liens d'exécution, sans rien exécuter. La zone est
dimensionnée par la même grille que la zone de diagnostics
(`createZoneOfBlocks`).

**Pages en mémoire** — le store garde `pages: Page[]` + `activePageId`, et
`nodes`/`edges` (top-level) = **copie de travail de la page active** (les
composants restent inchangés). `commitActivePage` resynchronise cette copie dans
`pages` avant chaque changement de page ou sauvegarde. Actions : `addPage`,
`renamePage`, `deletePage` (garde au moins une page), `switchPage`. Barre
d'onglets : `components/PageTabs.tsx`.

### Tags des blocs

`SqlBlockData.tags` (optionnel, enregistré dans le `.graft`) contient des
étiquettes normalisées par `domain/blockTags.ts` : minuscules, sans `#`,
espaces remplacés par des tirets, 32 caractères au plus. `setBlockTags` retire
le champ quand la liste est vide. Le menu ⋯ → *Tags…* ouvre `BlockTagsModal`
(saisie séparée par virgules ou espaces, suggestions = `collectTags` sur toutes
les pages). Les tags s'affichent sous l'en-tête du bloc ; un clic appelle
`uiSlice.filterBlocksByTag`, qui filtre la liste *Blocks* de la sidebar (et
l'affiche si elle était masquée) et estompe sur le canvas les blocs sans ce tag
(`.is-filtered-out`). Le tag effectif vient de `store/activeBlockTag.ts` : un
filtre sur un tag absent de la page est ignoré, ce qui évite un état périmé
après un changement de page ou de projet.
La palette cherche les tags sous la forme `#tag` (`tagsSearchText`).

### Vues de résultat

Quatre modes disponibles pour un bloc SQL (`normalizeResultView` mappe les
anciennes valeurs `records`/`nested` vers `json`) :

- **`table`** — feuille de calcul classique, avec numéros de ligne.
- **`json`** — un **arbre JSON interactif** (`JsonTreeView.tsx`) : chaque
  objet/tableau est repliable (comme un éditeur
  JSON), avec **▼ all / ▶ all** et un défaut d'ouverture par profondeur.
  Les données affichées sont **soit** le document relationnel ré-imbriqué quand
  `detectNestedShape` trouve une relation `JOIN` (objet parent + tableau
  d'enfants via `buildNestedGroups`/`groupToObject`), **soit** le tableau plat
  des objets ligne. Colorisé par type.
- **`chart`** — trace le résultat via **Recharts** (`ChartView.tsx`) : type
  `bar`/`line`/`area`/`pie`, une colonne X, une ou
  plusieurs séries Y (colonnes numériques détectées par `numericColumns()`).
  La config (`ChartConfig`) est persistée sur le bloc (`store.setChartConfig`).
  Les couleurs viennent des tokens `--chart-1..8` (palette catégorielle validée
  CVD via le skill dataviz, déclinée clair/sombre), lus au rendu pour suivre le
  thème. La vue chart ignore la pagination (elle trace tout le résultat).
- **`plan`** — un **plan d'exécution en arbre** (`PlanView.tsx`), proposé
  seulement quand `usePlan` reconnaît un plan dans le résultat
  (`domain/explainPlan.ts` → `parsePlan`). PostgreSQL : le document de
  `EXPLAIN (FORMAT JSON)`, avec lignes et coût estimés, une barre de part du
  coût total et les conditions utiles (*Index Cond*, *Filter*, *Sort Key*…).
  SQLite : les lignes `id / parent / detail` de `EXPLAIN QUERY PLAN`, remises en
  arbre. Les parcours complets de table (`Seq Scan`, `SCAN x`) sont signalés
  (`isFullScan`). MySQL garde la vue table : son format JSON diffère entre
  MySQL et MariaDB.

**Placement des nouveaux nœuds** — blocs, notes et tables ajoutés (barre
d'outils, palette, menu du canvas, explorateur) passent par `placeNewNode` :
la position demandée, ou la prochaine case de la grille, puis `findClearSpot`
(`canvasModel.ts`) qui la fait glisser sous tout nœud qu'elle couvrirait. Un
nouveau nœud ne se pose donc jamais sur un autre.

**Plan d'exécution** — `blocksSlice.explainBlock(id)` (menu ⋯ → *Explain plan*)
ouvre un bloc « Plan · <titre> » à droite de la source (`findClearSpot` le fait
glisser sous les blocs déjà présents dans cette colonne, sans chevauchement),
plus haut qu'un bloc par défaut, en vue `plan`, et l'exécute. `explainStatement` n'explique que la
**première instruction** (`firstStatement`, qui ignore commentaires et `;` entre
guillemets, `sqlStatements.ts`) : envoyer un script entier ferait réellement exécuter les
instructions suivantes. Sans `ANALYZE`, rien n'est exécuté. Le bloc plan n'a
aucun lien d'exécution, il ne s'exécute donc jamais dans une chaîne.
`explainBlock(id, true)` (*Explain analyze*, PostgreSQL seulement) envoie
`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`, qui **exécute** la requête :
`explainAnalyzeRefusal` le refuse dès que la première instruction peut écrire
(`mayModifyDatabase`, qui compte d'ailleurs un `EXPLAIN ANALYZE` d'écriture
comme une écriture pour la garde production). `parsePlan` lit alors
`Actual Rows` et `Actual Total Time` multipliés par `Actual Loops`
(`actualRows`, `actualTimeMs`) ; `PlanView` dimensionne la barre sur la part
du temps total au lieu du coût et `isMisestimated` surligne un écart d'au
moins ×10 entre lignes estimées et réelles.

**Ré-imbrication (vue `json`)** — `detectNestedShape` reconstruit un document
relationnel à partir des lignes plates d'un `JOIN` par **détection automatique**,
sans convention d'alias. L'heuristique parcourt les colonnes de gauche à droite :
une colonne reste « parent » tant qu'elle est constante dans chaque groupe défini
par les parents déjà choisis ; dès qu'une colonne varie, elle (et celles à sa
droite) deviennent des colonnes d'enfants. Les lignes ne différant que sur ces
colonnes fusionnent dans le même parent (`buildNestedGroups`), et `groupToObject`
produit `{ …parent, <label>: [ …enfants ] }`. Le libellé enfant est deviné d'un
préfixe commun (`constat_id`/`constat_title` → `constat`) ; à défaut, `items`.
Ex. `SELECT * FROM users LEFT JOIN reviews …` → un objet `user` contenant son
tableau de reviews. Sans rien à regrouper (lignes uniques), la vue json affiche
le tableau plat des objets ligne.

**Pagination** — les vues `table` et `json` paginent **côté client** (les lignes
sont déjà toutes dans le store). État local à `ResultTable` : `page` + `pageSize`
(défaut **100**, réinitialisés quand le résultat / la vue / la taille change).
`table` pagine les **lignes**, `json` les **éléments** de premier niveau (objets
ré-imbriqués ou lignes plates). La barre (‹ / ›, plage, sélecteur 50 / 100 / 500 /
All) apparaît au-delà de 100 éléments, ou dès que la taille de page choisie
découpe le résultat (sinon un 50/page choisi sur un gros résultat masquait des
lignes d'un résultat suivant plus petit). `chart` trace tout le résultat (pas
de page). Les noms de colonnes dupliqués (`SELECT a.id, b.id`) sont suffixés
(`id`, `id_2`) dans les vues json/chart et les copies JSON au lieu de
s'écraser ; dans le menu cellule, une valeur `NULL` produit `IS NULL` (et non
`= NULL`, qui ne matche jamais).

**Modèles par table (`tableSql.ts`)** — clic droit sur une table de
l'explorateur → `addTableStatementBlock(table, statement)` ouvre un bloc
(`query` pour SELECT, `script` pour INSERT/UPDATE/DELETE, `migration` pour
CREATE TABLE) sans l'exécuter. `UPDATE`/`DELETE` filtrent sur la clé primaire
(toutes les colonnes sans clé) avec `= NULL` : exécutés tels quels, ils ne
touchent aucune ligne. Le `CREATE TABLE` (`createTableSql`) est reconstruit
depuis `TableInfo` : types, `NOT NULL`, valeurs par défaut (`ColumnInfo.default`),
PK, FK, contraintes `CHECK` (`TableInfo.checks`) et index hors PK. SQLite ne
liste pas ses `CHECK` : le commentaire de tête (`rebuiltSchemaHeader`) le dit
alors. Il nomme aussi les colonnes calculées (`ColumnInfo.computed`), écrites
comme des colonnes ordinaires : l'introspection ne lit pas leur expression.
`checks` vient de
`pg_get_constraintdef` (PostgreSQL) et de `information_schema.CHECK_CONSTRAINTS`
joint à `TABLE_CONSTRAINTS` (MySQL 8.0.16+, MariaDB ; un serveur plus ancien
n'a pas cette table et donne une liste vide plutôt qu'une erreur).

**Changements de schéma (`schemaChangeSql.ts`)** — clic droit sur une table,
une colonne ou un index de l'explorateur (`ColumnRow`, `IndexRow` dans
`Sidebar.tsx`). `columnChangeSql(table, colonne, changement, dialecte)`
(`index`, `rename`, `changeType`, `toggleRequired`, `drop`), `tableChangeSql`
(`addColumn`, `rename`, `drop`) et `dropIndexSql` rendent `{ title, sql }`,
ouvert dans un bloc `migration` non exécuté. MySQL passe par `MODIFY COLUMN`,
qui redéclare toute la colonne : type, `NULL` / `NOT NULL` et `DEFAULT` sont
repris de `ColumnInfo`. Sur PostgreSQL, `DROP INDEX` reprend le schéma de la
table, et un index unique rappelle en commentaire le `DROP CONSTRAINT` à
utiliser si une contrainte le possède. `foreignKeySql` devine la table visée
d'après le nom de la colonne (`guessReferencedTable` : suffixe `_id` / `Id` /
`_fk` retiré, puis singulier, `+s`, `+es`, `y → ies`) et vise sa clé primaire ;
sans correspondance, un `referenced_table (id)` à remplir. `columnChangeRefusal`
(SQLite n'a pas d'`ALTER COLUMN`), `foreignKeyRefusal` (colonne déjà liée, ou
SQLite) et `indexDropRefusal` (index de clé primaire) grisent les entrées avec
leur raison.

**Comparaison de schémas (`schemaCompare.ts`)** — `compareSchemaWith(autre,
libellé, position)` (projectSlice) rafraîchit le schéma du projet, lit celui de
l'autre base par `introspect_schema` (même moteur exigé ; le mot de passe d'une
connexion enregistrée vient du trousseau via son `credentialId`), puis
`compareSchemas(ici, là-bas, libellé)` réutilise `diffSchemas` (là-bas = avant,
ici = après) et rédige un rapport texte. Avec des écarts, il est posé dans une
note (`addNote(undefined, texte)`, taille estimée par `noteSizeForText`, plafonnée
à 520 px) ; sinon un toast. Entrées de palette : une par connexion enregistrée
comparable (`comparableSavedConnections` : même moteur, autre cible), plus
*Compare schema with a SQLite file…* sur SQLite (`compareWithSqliteFile`).

**Schéma en SQL (`schemaDump.ts`)** — `addSchemaDumpBlock()` ouvre un bloc
`script` (non exécuté) avec tout le schéma : les types énumérés PostgreSQL
(`createEnumSql`, aussi utilisé par la section *Types* de la sidebar, store
`dbEnums`, non mis en cache dans le `.graft`), puis les tables dans un ordre où une
table référencée précède celles qui la référencent (`orderByForeignKeys`, tri
topologique ; une auto-référence ou une table hors schéma ne compte pas), puis
les tables prises dans un cycle de clés étrangères, précédées d'une note, puis
les vues dont le serveur partage la définition (terminées par un seul `;`).
Les routines et triggers n'y sont pas : leurs corps contiennent des `;` qu'un
script ne découpe pas sûrement sur tous les moteurs ; l'explorateur ouvre
chacun séparément. Accès : bouton de la section *Schema*, palette, menu
*Block → Open Schema as SQL* (`block.schema_dump`).

**Migrations appliquées (`migrationStatus.ts`, `store/pendingMigrations.ts`)**
— quand un bloc `migration` s'exécute **en entier** sans erreur (pas une
sélection), `executeBlock` y enregistre `appliedMigration` (`recordApplication` :
date, `describeConnection` de la base, empreinte FNV-1a du SQL aux espaces
normalisés). Ce champ est **enregistré dans le `.graft`** : c'est la mémoire du
projet, pas une table de la base. `migrationState(application, sql, target)`
donne `pending` (jamais appliquée), `applied`, `edited` (SQL changé depuis ; une
remise en forme ne compte pas) ou `appliedElsewhere` (le projet vise une autre
base). L'en-tête du bloc l'affiche (`MigrationStateChip`), la barre d'état
compte les migrations restantes de la page (`outstandingMigrationCount`, un
nombre pour ne pas re-rendre à chaque frappe) et `runPendingMigrations` les
exécute dans l'ordre de `runAll` (ordre calculé sur toute la page puis filtré,
pour garder un ordre transitif via des blocs non-migrations), avec la même
confirmation production. `setMigrationApplied` marque à la main (migration
passée par un autre outil) ou oublie la marque. Dupliquer, copier ou coller
un bloc ne reprend pas la marque ; elle fait partie des données vivantes de
`canvasHistory` (une exécution ne crée pas d'étape d'annulation).

**Brouillon de rollback (`migrationRollback.ts`)** — `migrationRollback(title,
sql, dialect)` découpe le SQL (`splitStatements`), le parcourt à l'envers et
défait par expressions régulières ce que le texte seul permet : création de
table, index (le `DROP INDEX` reprend le schéma de la table sur PostgreSQL,
nomme la table sur MySQL), vue (pas `CREATE OR REPLACE`, dont l'ancienne
définition est perdue), trigger (`ON table` sur PostgreSQL), séquence, schéma,
type, extension, domaine ; `ALTER TABLE` à **une seule** action : `ADD COLUMN`,
`ADD CONSTRAINT nom`, `RENAME TO`, `RENAME COLUMN`. Les noms sont recopiés tels
qu'écrits (guillemets compris). Le reste devient un commentaire « To undo by
hand ». `addRollbackBlock` ouvre le résultat dans un bloc `script` à côté (ni
lien, ni exécution) ; rien n'est ouvert quand aucune instruction n'a pu être
défaite.

**Liens conditionnels (`runConditions.ts`)** — `LinkData.condition`
(`"ifRows"` / `"ifNoRows"`, absent = toujours) n'existe que sur les liens
`flow` ; il est enregistré dans le `.graft` (`NotebookEdge.condition`), suit
le copier-coller, le découpage et la fusion de blocs, et disparaît quand on
inverse le lien (il portait sur les lignes de l'ancienne source).
`runSequence` garde l'issue de chaque bloc (`RunOutcome` : sauté, ou son
résultat affiché via `displayedResult`) ; avant chaque bloc,
`shouldRunBlock(liens entrants, issues)` le saute si une source a été sautée
ou si la condition d'un lien entrant n'est pas remplie (`isRunConditionMet` :
lignes renvoyées par un `SELECT`, sinon `rows_affected`). Les liens venant de
blocs hors de l'exécution (chaîne lancée au milieu) ne comptent pas. Un bloc
sauté revient à `idle` ; un toast liste les blocs sautés en fin d'exécution.
Une erreur arrête toujours tout. Le lien conditionnel est pointillé
(`.is-conditional`) avec une pastille. Un lien sélectionné est surélevé
(`elevateEdgesOnSelect`) : ses chemins ne captent plus le pointeur, sinon ils
avaleraient les clics sur sa propre barre d'outils.

**Changements de schéma (`schemaChanges.ts`)** — un bloc dont le SQL
correspond à `SCHEMA_CHANGING_STATEMENT` relance `refreshSchema({
reportChangesSince })` avec le schéma d'avant l'exécution ; `diffSchemas`
compare par nom (tables, colonnes avec type et `NOT NULL`, index, triggers) et
`reportSchemaChanges` affiche un toast (`summarizeSchemaChanges`, détail
`describeSchemaChanges`) s'il y a un écart. Pendant une chaîne
(`isRunningBatch`), les blocs ne relisent pas le schéma : `runSequence` le fait
une seule fois à la fin, depuis le schéma d'avant la chaîne, y compris après
un échec (le bloc fautif a pu changer le schéma avant son erreur).

**Copier / coller (`store/canvasClipboard.ts`)** — `copyNodes` prend la
sélection (une zone emmène ses enfants, les blocs résultat restent),
débarrassée de l'état d'exécution, avec des positions absolues sauf pour un
enfant dont la zone est copiée, et les liens `flow` internes à la copie. Le
presse-papiers est l'état `canvasClipboard` (session, survit au changement de
page ou de projet) ; le SQL des blocs part en plus dans le presse-papiers
système (`navigator.clipboard.writeText`). `pasteNodes` crée de nouveaux ids,
rebranche liens et parents, et sélectionne les copies ; `pasteClipboard`
décale de 40 px par collage successif, ou pose le coin haut-gauche sous le
pointeur (*Paste here*). Les raccourcis passent par `useCanvasEditShortcuts`
(keydown hors champ ; une sélection de texte garde ⌘C natif).

**Rafraîchissement automatique (`slices/autoRefreshSlice.ts`)** —
`setAutoRefresh(id, secondes | null)` garde un `setInterval` par bloc (dans la
fermeture du slice) et `autoRefreshSeconds` (id → secondes) pour l'interface ;
rien n'est enregistré dans le `.graft`. Chaque tour relit le bloc : absent du
canvas → arrêt silencieux ; SQL qui peut écrire (`mayModifyDatabase`) → arrêt
avec un toast ; bloc `running` / `queued` ou fenêtre cachée → tour sauté ;
sinon `runBlock`, et un échec arrête aussi. Le premier tour part tout de
suite. Les exécutions passent par le chemin normal (historique, résultat),
sans étape d'annulation.

**Annuler sur le canvas (`store/canvasHistory.ts`, `slices/historySlice.ts`)**
— une souscription du store appelle `trackCanvasChange(scope)` à chaque
changement de `nodes`/`edges`, de page ou de projet. Une étape se ferme après
`CANVAS_STEP_DELAY_MS` (400 ms) d'immobilité : un glisser fait une seule
étape. Elle n'est empilée que si `structureSignature` change, c'est-à-dire la
structure sans les données « vivantes » (`sql`, `text`, statut, résultat,
historique, référence, vue de résultat, modifications de lignes…). `restoreStructure` remet la
structure d'une étape en gardant ces données vivantes pour les nœuds encore
là (un nœud supprimé revient tel qu'il était) et la sélection actuelle.
Historique par page (50 étapes), remis à zéro au changement de page ou de
projet ; le texte garde l'annulation de son éditeur, que le raccourci du
canvas ignore (`isCanvasKeyTarget`).

**Navigation (`canvas/useCanvasNavigation.ts`, `domain/canvasViewport.ts`)** —
tout déplacement de vue déclenché par une commande (sidebar, palette, minimap,
boutons, menu natif, raccourcis, ⌘+clic sur une table…) passe par ce hook,
jamais par `fitView`. Les vues sont calculées depuis le store (`nodeArea`, zones
comprises), donc sans attendre que React Flow mesure un nœud ou une page qui
vient d'apparaître. `goToNode` sélectionne et centre ; le zoom courant est gardé
s'il est lisible (0,75 au moins) et que le bloc tient à l'écran, sinon il
revient entre 0,5 et 1. Durée : 250 ms (150 ms pour un pas de zoom), 0 avec
`prefers-reduced-motion`.
- **Création d'un nœud** : l'interface appelle l'action du store sans position ;
  la suite ne dépend pas du bouton, du menu ou de la palette. Le store demande à
  `canvasView` (que `GraftCanvas` renseigne) le milieu de la vue, descend jusqu'à
  la première place libre (`placeNewNode`), sélectionne le nœud (`addSelected`)
  et le signale avec `revealWhenDone`. Une position explicite ne sert qu'à ce qui
  est créé sous le pointeur ou à côté d'un bloc. Une nouvelle action qui ajoute
  des nœuds sans `addSelected` doit appeler `revealWhenDone`.
- `revealNodes` ne bouge la vue que si ce qui vient d'être créé n'est pas
  entièrement visible : coupé par le bord, il est poussé dans le cadre au même
  zoom (`viewportNudgedTo`) ; ailleurs, il est centré. `revealWhenDone` regroupe
  tout ce qu'une commande crée (plan et requête, blocs découpés) en un seul
  déplacement, une fois les tailles définitives. Le bloc résultat qu'une
  exécution ouvre n'est pas suivi : *Run all* ferait courir la vue.
- `canvasFlight` retient la **destination** de l'animation en cours : cinq clics
  rapides sur *Zoom in* font cinq pas, et une page quittée en plein déplacement
  est mémorisée là où elle allait.
- `usePageViewport` range la vue de la page quittée dans
  `pagesSlice.pageViewports` et pose celle de la page ouverte avant l'affichage.
  C'est un état de session, hors du `.graft` : un simple déplacement ne doit ni
  marquer le projet modifié, ni salir le diff Git.
- `useWheelRouting` écoute en capture sur `.canvas` et choisit une cible par
  geste (200 ms de repos entre deux gestes) : le contenu du bloc **sélectionné**
  s'il peut défiler dans ce sens, sinon le canvas. L'inertie du trackpad qui
  suit une commande de recentrage est ignorée. Ne pas utiliser la classe
  `nowheel` de React Flow : elle bloque aussi le zoom.
- `useHandTool` rend les nœuds transparents au pointeur tant qu'Espace est tenu,
  et rejoue l'appui du bouton milieu sur le fond : React Flow voit un glisser du
  fond, même parti d'un bloc ou d'une multi-sélection.
- `usePinchGesture` traite les évènements `gesture*` de WebKit ; Chromium
  (WebView2) envoie le pincement comme Ctrl + molette, géré par React Flow.
- Les accélérateurs de zoom viennent du menu natif. `MenuCommandBridge` ne les
  écoute côté web que hors de Tauri (`isTauri()`), pour `npm run dev` : ils ne
  peuvent donc pas s'exécuter deux fois dans l'app.

**Fluidité du canvas** — sélectionner ou glisser un bloc change `nodes` à chaque
fois : seul ce bloc doit se rendre. Trois conditions, à garder :
- les props d'objet et de fonction de `<CodeMirror>` ont une identité stable
  (`BASIC_SETUP`, `handleChange`, `extensions` en `useMemo`). Sinon
  `@uiw/react-codemirror` reconfigure l'éditeur à chaque rendu et injecte une
  feuille de style de plus : 130 ms par image sur 40 blocs. Les callbacks
  récents passent par des refs, jamais par une fermeture capturée ;
- les handlers de **nœud** donnés à `<ReactFlow>` (`onNodeContextMenu`…) sont
  stables, sinon React Flow rend tous ses nœuds ; les composants de
  `NODE_TYPES` sont en `memo` ;
- un nœud qui ne change pas garde son objet dans le store (`selectOnly`,
  `patchNodeData`).

**Barre du haut étroite** — la pastille de base prend la place que laisse le nom
du projet, 88 px au moins ; le nom ne se tronque qu'ensuite. Les commandes, icônes
et points d'état ne rétrécissent jamais.

**Rappel des gestes (`NavigationHints`)** — le conteneur prend la place laissée
par les onglets (`flex: 1 1 0`, largeur minimale = forme compacte) et ses
`@container` montrent plus de gestes selon cette place, pas selon la fenêtre.

**Résultat de référence (`resultDiff.ts`)** — `setResultBaseline(id, true)`
copie le résultat affiché (`displayedResult`, celui du bloc résultat s'il y en
a un) dans `SqlBlockData.baseline`, retiré à l'enregistrement comme
`history`. `ResultTable` calcule `diffResults(baseline, result, keyIndexes)`
avec la clé primaire de `resolveRowTarget` quand elle existe (lignes
ajoutées, retirées, cellules changées avec leur ancienne valeur), sinon un
appariement ligne entière en multiensemble. Les marques sont indexées par
objet ligne (`changesByRow`), donc survivent au tri et au filtre ; les lignes
retirées s'affichent sur la dernière page, 50 au plus. Seules les lignes
récupérées (plafond du backend) sont comparées, ce que la ligne de résumé
signale.

**Découper un bloc (`scriptSplit.ts`)** — `splitScript` coupe après chaque
`;` hors chaînes, identifiants quotés, commentaires et corps `$tag$…$tag$`, en
gardant le texte d'origine (un commentaire final rejoint la dernière
instruction). Il refuse une instruction `CREATE TRIGGER/PROCEDURE/FUNCTION/
EVENT` contenant `BEGIN` (corps MySQL/SQLite que les `;` couperaient) et un
script d'une seule instruction. `splitBlockIntoStatements` garde la première
instruction dans le bloc (id, liens entrants, résultat), empile les autres
dessous (`findClearSpot` hors zone), les chaîne par des liens `flow` et
reporte les liens `flow` sortants sur le dernier bloc. `mergeSelectedBlocks` fait
l'inverse : ordre `orderForExecution` (lecture en départage), scripts joints
dans le premier bloc (un `;` final ajouté si besoin, sur sa propre ligne après
un commentaire `--`), blocs absorbés supprimés avec leurs résultats, et
`rewireFlowLinksForMerge` (`links.ts`) reporte les liens extérieurs sur le bloc
gardé en écartant doublons et boucles.

**Aligner / répartir (`nodeArrangement.ts`)** — `arrangeSelectedNodes`
travaille sur les rectangles absolus (`absolutePosition` + `nodeSize`) des
nœuds sélectionnés, en écartant ceux dont la zone est aussi sélectionnée (ils
suivent déjà leur zone), puis reconvertit chaque coin en coordonnées relatives
au parent. Répartir garde le premier nœud et l'étendue actuelle, avec un écart
égal d'au moins `MIN_DISTRIBUTION_GAP`. Le clic droit sur un nœud d'une
sélection multiple (`isInMultiSelection`) laisse passer l'événement au canvas
(`onNodeContextMenu` / `onSelectionContextMenu`) au lieu d'ouvrir le menu du
bloc.

**Zone de diagnostic (`diagnostics.ts`)** — `addDiagnosticsZone(position?)`
pose une zone `Diagnostics · <moteur>` et, dedans (`parentId`), un bloc
`query` par requête de `diagnosticQueries(engine)`, en grille de deux colonnes
dimensionnée d'avance ; rien n'est exécuté. Les requêtes ne lisent que les
vues système (`pg_stat_activity`, `pg_blocking_pids`, `pg_stat_user_*`,
`pg_constraint` / `pg_index`, `pg_stat_database`, `pg_roles`, `information_schema.table_constraints`,
`information_schema.processlist` / `innodb_trx`, `sys.*`, `PRAGMA`, `dbstat`
— activé dans le SQLite embarqué de `libsqlite3-sys`). Vérifiées sur
PostgreSQL 16, MariaDB 10.11 et SQLite.

**Arrêter une session (`sessionControl.ts`)** — `sessionIdColumns(colonnes,
dialecte)` repère les identifiants de session : `pid` / `*_pid` sur
PostgreSQL ; `session_id`, `*_pid`, `processlist_id`, `thread_id` sur MySQL, et
`id` seulement à côté de `command` et `host` (forme de la processlist). Le
menu de ligne de `ResultTable` propose une entrée par identifiant entier
(`sessionIdOf` n'accepte que des chiffres, seule chose qui entre dans le SQL)
et ouvre `stopSessionSql` dans un bloc `script` : annulation de l'instruction,
fin de session en commentaire.

**Édition groupée des lignes** — les cellules modifiées, lignes ajoutées et
lignes supprimées attendent dans `rowEdits`, à côté du résultat (données du bloc
ou du bloc résultat), **par jeu de résultats** ; `result.rows` garde les valeurs
de la base. Une ligne est désignée par son indice dans `result.rows`, jamais par
sa position affichée : tri, filtre et pages n'y changent rien.
- `resultSource.ts` lit le SQL exécuté (`result.source`) pour savoir de quelle
  table viennent les lignes. Les noms de colonnes ne suffisent pas : une
  jointure peut renvoyer exactement `id, name`. Tout ce qui n'est pas la lecture
  simple d'une table (jointure, regroupement, `UNION`, sous-requête, vue,
  colonne calculée ou renommée) est refusé avec sa raison.
- `rowSql.ts` (`resolveRowTarget`) exige en plus la clé primaire **entière** et
  non binaire. `editedCellValue` garde un nombre en nombre ou un booléen en
  booléen d'après le type de la colonne ; au-delà de 15 chiffres, le texte est
  gardé tel quel pour ne rien arrondir. Côté Rust, un entier hors de ±2^53
  arrive lui aussi en texte (`integer_to_json`), sinon deux clés voisines se
  confondraient.
- `rowEditsSql.ts` écrit la transaction. La clé du `WHERE` est l'ancienne ; une
  colonne non renseignée d'une ligne ajoutée est omise (valeur par défaut). Une
  instruction passe avant une autre quand elle libère une valeur unique ou une
  référence de la table à elle-même. Deux lignes qui **échangent** une valeur
  unique n'ont pas d'ordre possible : la base refuse, tout est annulé.
- `rowEditsSlice.reviewRowEdits` ouvre le bloc de relecture ; `editRows` le
  réécrit à chaque changement tant que son SQL est celui généré (`review.sql`),
  jamais s'il a été modifié à la main. Quand ce SQL exact a réussi,
  `settleReviewedEdits` vide les modifications et relance la requête source.
- Le bloc de relecture porte `rowChanges` (`domain/rowChanges.ts`), sauvegardé
  dans le `.graft` et gardé par ses copies. `executeBlock` envoie son SQL à
  `apply_row_changes` tant que c'est celui écrit par Graft (`isAsWritten`) ;
  modifié à la main, il part comme un script-transaction ordinaire, sans
  contrôle du nombre de lignes. Un succès du bloc entier note `appliedAt`.
  Aucun lancement groupé ne l'exécute ; un lancement direct demande s'il est
  déjà appliqué. Il n'est ni découpé ni fusionné : ses morceaux perdraient cette
  protection.
- **Perte acceptée** : `withoutRowEditsOf` (`store/pendingRowEdits.ts`) oublie les
  modifications et vide leur bloc (`NO_CHANGES_SQL`), sur toutes les pages :
  nouvelle exécution (`writeOutcome`), changement de connexion, changement ou
  retrait de la base. Un SQL
  modifié à la main est gardé, et son lancement demande confirmation, puisque
  plus aucun tableau ne porte ces changements.
- **Base d'origine** : `result.source.connection` garde la connexion d'où
  viennent les lignes. `isSameTarget` (`domain/connections.ts`) la compare à
  l'actuelle : même fichier, ou même serveur, base, utilisateur et bastion ; le mot
  de passe et TLS ne comptent pas. Différente, `rowTargetOf` refuse
  l'édition jusqu'à la prochaine exécution, le bloc de relecture demande avant
  d'écrire ailleurs et ne vide alors pas les modifications. C'est le filet pour
  les chemins sans question propre : bloc de relecture pointé sur une autre
  base, bloc supprimé puis ramené par l'annulation. Un projet relu du disque
  repart sans résultat, et la fusion externe refuse un fichier dont la connexion
  a changé.
- Une cellule peut être refusée seule : `rowRefusal` (clé NULL ou connue par sa
  seule étiquette, toute la ligne), `columnRefusal` (colonne calculée),
  étiquette. `useRowEditing.cellRefusalOf` réunit les trois pour le tableau, les
  menus et Tab, qui saute ces cellules.
- `cellBeingEdited` (store) est la cellule ouverte : avec les modifications en
  attente, elle suspend le rafraîchissement automatique.

Côté rendu : `ResultTable` (données, vues, pages) → `ResultGrid` (tableau),
`CellEditor` (champ), `RowEditBar` (compteur, *Discard all*, *Review SQL*, raison
d'un refus), `rowMenus.ts` (menus), `useRowEditing` (gestes). Une entrée de menu
indisponible utilise `aria-disabled` plutôt que `disabled` pour que son
infobulle, la raison, reste visible.

La page *All* peut montrer 5 000 lignes : `ResultRow` est mémoïsé, et un geste
ne refait que les lignes qu'il touche. Pour cela, `withPendingChanges` garde le
même objet pour une ligne sans modification, `useRowEditing` et les menus
gardent leur identité pendant l'édition, et la cellule ouverte arrive par
`openColumnIndex`, dans sa seule ligne.

Structure du rendu : `.sql-block__result` (colonne flex, **sans** scroll) →
`.result-view` → `.result-view__body` (**le** conteneur scrollable) puis
`.result-pager`. La barre de pagination est donc un frère de la zone scrollable,
pas un enfant : elle reste toujours la dernière ligne du bloc et ne peut pas
flotter par-dessus les données (un `position: sticky` s'y comportait mal dans ce
contexte flex imbriqué).

### Bloc résultat lié (`resultBlock`)

Quand `emitToBlock: true` sur un bloc SQL, l'exécution ne remplit plus le
pied du bloc source mais spawne (première fois) ou met à jour un
`resultBlock` positionné à droite et relié par une arête. Le
`resultBlock` est en lecture seule, expose le même sélecteur de vue, et
sa suppression déclenche automatiquement l'unlink côté source.

### Tables dessinées (`table`) et diagramme du schéma

Un nœud `table` (`TableNode.tsx`, data `TableNodeData { table }`) ne stocke que
le nom (`TableInfo.name`) : colonnes et clés sont lues dans `dbSchema` au rendu,
donc le dessin suit la base après un *Refresh schema* (une table disparue
s'affiche en pointillé). Sa hauteur suit ses colonnes : ni `height` forcée au
chargement, ni poignée de redimensionnement. Ancres passives seulement (pas de
lien d'exécution vers une table).

- `pagesSlice.openSchemaDiagram()` crée une page « Schema diagram » avec toutes
  les tables, placées par `domain/schemaDiagram.ts` → `layoutSchemaDiagram` :
  une colonne par niveau de clés étrangères (une table est un niveau à droite des
  tables qu'elle référence ; un cycle est coupé là où il est rencontré).
  `usePageViewport` la cadre en entier, comme toute page ouverte pour la première fois.
- `blocksSlice.addTableNode(table)` pose une table sur la page
  courante (une seule fois par page) depuis la sidebar.
- Liens dérivés, jamais enregistrés (`useCanvasLinks.ts`) : `reference` entre
  deux tables, de la table qui porte la clé vers la table référencée
  (`deriveForeignKeyLinks`, libellé `colonne → colonne`, toujours affichés) ; et
  `dependency` d'une table vers chaque bloc qui l'utilise (`deriveDependencyLinks`
  reçoit les tables comme sources). Un lien partant d'une table ne propose pas
  *Turn into an execution link*, et un lien `reference` n'a pas de menu.

### Déplacer un bloc vers une autre page

`pagesSlice.moveBlockToPage(blockId, pageId)` (menu du bloc → *Move to
<page>*) retire le bloc et son bloc résultat lié de la page active et les ajoute
à la page cible, en position absolue (ils quittent leur zone, qui reste sur sa
page), décalés par `findClearSpot` pour ne rien recouvrir. Le lien `result`
entre eux suit ; les autres liens qui les touchent sont supprimés, un lien ne
traversant jamais deux pages.

### Notes (`note`)

Un nœud `note` (`NoteNode.tsx`, data `NoteBlockData { text }`, 280 × 180 par
défaut) est un texte libre posé sur le canvas : contexte d'une migration, étapes
à suivre. Il n'est jamais exécuté et n'entre ni dans les liens ni dans la
détection de dépendances. Le texte s'édite en place (`updateNoteText`) ; la note
se déplace par son en-tête, se redimensionne, et peut être rangée dans une zone
comme un bloc. Création : bouton **Note** de la barre, clic droit sur le fond,
palette, menu natif *Block → New Note* (`blocksSlice.addNote`). La sérialisation
garde `data` tel quel (pas d'état d'exécution à retirer). La palette liste les
notes non vides dans une section *Notes* et cherche dans tout leur texte.

### Groupes conteneurs (`group`)

Un nœud `group` (`GroupNode.tsx`, data `GroupBlockData { title, color }`) est un
**cadre coloré** utilisant le **parentage natif de React Flow** :

- Les groupes sont maintenus **en tête du tableau `nodes`** (`sortGroupsFirst`) —
  React Flow impose qu'un parent précède ses enfants, et cela les rend *derrière*
  les blocs.
- Sur `onNodeDragStop` (`GraftCanvas.tsx`), on détecte le groupe survolé via
  `getIntersectingNodes` : le bloc reçoit (ou perd) un `parentId`, et sa position
  est convertie entre **absolu** et **relatif au parent** (via
  `getInternalNode(id).internals.positionAbsolute`). `store.reparentNode` applique
  le changement. Déplacer un groupe déplace nativement ses enfants.
- `deleteNodes` sur une zone supprime le cadre mais **conserve les blocs** (détachés :
  `parentId` retiré, position reconvertie en absolu).
- La **suppression clavier** (Suppr / Retour arrière) passe par
  `onBeforeDelete`, qui confie les nœuds à `deleteNodes` : les cascades
  (bloc résultat, détachement des enfants d'une zone, liens) s'appliquent donc
  aussi au clavier.
- Persistance : chaque nœud sérialise `parentId` (si présent) ; format `.graft`
  **version 3**. Les fichiers v1/v2 restent lisibles (pas de groupe, pas de
  `parentId`).

## Prérequis & commandes

**Prérequis :** Node + pnpm, Rust stable (+ prérequis Tauri de l'OS).

**Cibles de build :**
- **macOS** : builder depuis un Mac (`pnpm tauri:build` → `.app` + `.dmg`).
- **Windows** : builder depuis Windows natif (`pnpm tauri:build` → `.exe` +
  installeur MSI). **Pas depuis WSL** — WSL produit un binaire Linux qui
  s'affichera à travers WSLg avec des décors GTK, pas la vraie chrome
  Windows.
- **Linux** : hors périmètre de distribution ; utilisable pour du dev.

**Intégration continue (`.github/workflows/`)** :
- `checks.yml`, à chaque PR et sur `main` (Ubuntu) : `tsc --noEmit`,
  `pnpm test`, `pnpm build` (qui produit aussi `dist/`, exigé par le build
  Tauri), `cargo clippy --all-targets -D warnings`, puis `cargo test` avec
  des conteneurs **PostgreSQL 16** et **MariaDB 10.11** : les tests
  d'intégration tournent donc toujours en CI (identifiants des conteneurs
  jetables dans le workflow, pas des secrets). Une PR se fusionne quand ce
  workflow est vert.
- `release.yml`, sur un tag `v*` (ou à la main depuis l'onglet *Actions*) :
  `tauri-apps/tauri-action` construit l'installeur **macOS Apple silicon**,
  **macOS Intel** et **Windows** sur leurs runners natifs et les joint à une
  release GitHub en **brouillon** (`v<version de tauri.conf.json>`), à relire
  puis publier à la main. Pas encore de signature de code : macOS et Windows
  avertissent au premier lancement.

```bash
pnpm install        # deps frontend
pnpm tauri dev      # lance l'app desktop (Vite + compile Rust + ouvre la fenêtre)
pnpm tauri:build    # build un binaire distribuable (avec le sidecar graft-mcp)
pnpm build          # type-check (tsc) + build frontend seul
cargo check         # (dans src-tauri/) vérifie le backend Rust
pnpm test           # tests frontend (Vitest, une passe)
pnpm test:watch     # Vitest en mode watch
cargo test          # (dans src-tauri/) tests unitaires db/, notebook.rs, scope.rs
```

**Tests d'intégration PostgreSQL / MySQL** — ignorés silencieusement tant que les
variables suivantes ne sont pas définies (format `hôte:port:base:utilisateur:mot_de_passe`) :

```bash
GRAFT_TEST_POSTGRES=localhost:5432:graft_test:postgres:secret \
GRAFT_TEST_MYSQL=127.0.0.1:3306:graft_test:graft:secret \
cargo test
```

Ils créent puis suppriment deux tables préfixées `graft_` (script multi-instructions,
plafond de lignes, types restaurés, erreurs, introspection avec clés étrangères et
clés générées). Vérifiés sur PostgreSQL 16 et MariaDB 10.11.

**Tests frontend (Vitest)** — fichiers `*.test.ts` à côté du code testé,
environnement `node`, config reprise de `vite.config.ts`. Couvrent les modules
purs (`orm.ts`, `rowSql.ts`, `resultShape.ts`, `snippets.ts`, `sqlFormat.ts` avec
ses trois dialectes, `links.ts`, `sqlLexer.ts`, `sqlObjects.ts`, `paths.ts`, `connections.ts`,
`savedConnections.ts`) et le store
(`useGraftStore.test.ts` : modifications non sauvegardées, liens et chaînes,
connexions serveur et trousseau, avec `@tauri-apps/api/core` et `src/native.ts`
remplacés par des faux via `vi.mock`). Fixtures de schéma : `src/test/schema.ts`.

> Sous Linux/WSL, `cargo check`/`cargo test` exigent les libs de dev GTK/WebKit
> de Tauri (`libgtk-3-dev`, `libwebkit2gtk-4.1-dev`, `libsoup-3.0-dev`…).

> Si `cargo` est introuvable dans une nouvelle session : `source "$HOME/.cargo/env"`.

## Intégration Claude — MCP / connecteur personnalisé

**Besoin acté :** Graft doit s'intégrer à **Claude** pour que l'assistant puisse
travailler *dans* un projet Graft — lire le schéma, lire/écrire des blocs,
exécuter des requêtes, proposer des migrations — depuis Claude Desktop, Claude
Code ou claude.ai. Le véhicule standard est le **Model Context Protocol (MCP)**.

**Fait : `graft-mcp`, serveur MCP local. Claude lit les bases et écrit des
blocs ; il ne modifie une base que si l'utilisateur l'a autorisé pour ce projet
(voir *Écriture en base*).**
- Binaire `src-tauri/src/bin/graft-mcp.rs` dans le même crate que l'app
  (`default-run = "graft"` garde l'app comme binaire par défaut), logique dans
  `src-tauri/src/mcp/` : `project.rs` lit les `.graft` (toutes versions : `dbPath`
  d'avant la v7, canvas plat d'avant la v4, `databases` de la v8) et
  `mod.rs` expose les tools avec le SDK officiel **`rmcp`** (transport stdio
  seulement, sans les fonctionnalités par défaut) ; `prompts.rs`,
  `resources.rs` (URI `graft://projects/<projet>/schema` et
  `…/blocks/<id>`), `blocks.rs` (édition du `.graft` en JSON : tout champ
  inconnu est réécrit tel quel, écriture atomique), `sql_text.rs` (favoris
  `{{nom}}`, paramètres `:nom`, `EXPLAIN`), `inserts.rs` (portage Rust de
  `generateInserts` de `orm.ts`, mêmes règles). Choix assumé : un `bin` dans
  le crate plutôt que l'extraction d'un `graft-core` en workspace, pour
  réutiliser `db` sans refonte ; le binaire embarque donc les dépendances de
  l'app (Tauri compris). L'extraction reste à faire si sa taille gêne.
- **Périmètre** : seuls les projets passés en argument
  (`graft-mcp a.graft b.graft`) sont lisibles ; sans argument, les projets
  ouverts dans Graft (`src-tauri/src/known_projects.rs` :
  `<données utilisateur>/Graft/projects.json`, complété par `load_notebook` et
  `save_notebook`, relu à chaque appel, fichiers supprimés ignorés). Jamais un
  chemin envoyé par le client. Projets relus sur disque à chaque appel.
- **Livré avec l'app** : `scripts/build-sidecars.mjs [triple]` compile
  `graft-mcp` en release et le copie en `src-tauri/binaries/graft-mcp-<triple>`
  (ignoré par Git) ; `src-tauri/tauri.bundle.conf.json` le déclare en
  `externalBin`, ajouté seulement au bundle (`pnpm tauri:build`, workflow
  *Release*) pour que `cargo build` / la CI n'en dépendent pas. Tauri
  l'installe à côté de l'exécutable. **Help ▸ Install in Claude Desktop…**
  (`claude_desktop.rs`) y ajoute l'entrée `graft` (commande = ce binaire,
  sans argument) dans `claude_desktop_config.json` (`dirs::config_dir()/Claude`),
  en gardant le reste du fichier, avec une copie `.json.bak` de l'ancien ; un
  fichier qui n'est pas un objet JSON est refusé, pas écrasé.
- **Tools** : `list_projects` (bases avec moteur et emplacement, jamais de mot
  de passe, et `claude_can_write`), `get_schema(project, database?)` (même introspection que l'app),
  `list_blocks(project, page?)`, `read_block(project, block_id)`,
  `run_query(project, sql, database?)` (200 lignes au plus),
  `run_block(project, block_id)` (sur la base du bloc, favoris développés ; un
  bloc à paramètres `:nom` est refusé : leurs valeurs ne vivent que dans
  l'éditeur), `explain_query` (`EXPLAIN` / `EXPLAIN QUERY PLAN`, jamais
  `ANALYZE`), `generate_inserts(project, sql | block_id)` (SQL et
  avertissements, rien n'est inséré), `create_block(project, sql, title?,
  block_type?, page?, database?)` (posé sous le nœud le plus bas de la page)
  et `update_block(project, block_id, sql?, title?, block_type?)` (un nouveau
  SQL efface le dernier résultat), `execute_write(project, sql, database?,
  page?, confirmation_token?)` (seul à modifier une base). Une base se désigne par son nom (`Main` par
  défaut). Un fichier d'avant la v4 (sans pages) n'est pas modifié : l'app le
  réécrit au format courant à sa prochaine sauvegarde.
- **Prompts** : `write_migration(project, goal, database?)` (schéma résumé
  joint ; demande un bloc `migration` via `create_block` plutôt qu'une
  exécution), `explain_plan(project, sql, database?)` (plan joint),
  `document_schema(project, database?)`. **Resources** : schéma de la base
  principale et SQL de chaque bloc.
- **Lecture seule garantie par la base** (`db::run_read_only`) : SQLite ouvert
  en `read_only` (et jamais créé s'il manque) ; PostgreSQL : nouvelle connexion,
  l'instruction est d'abord préparée (`describe`, qui refuse plusieurs
  instructions, donc pas de `COMMIT; DELETE …`), puis `BEGIN READ ONLY`,
  `SELECT 1` (le mode ne peut plus changer), l'instruction, `ROLLBACK` ;
  MySQL : préparation, `SET SESSION TRANSACTION READ ONLY` (même le commit
  implicite d'un DDL retombe dans une transaction en lecture seule),
  `START TRANSACTION READ ONLY`, l'instruction, `ROLLBACK`. Testé sur les trois
  moteurs (INSERT, DELETE, CREATE TABLE, `COMMIT; DELETE` refusés).
- Mots de passe lus dans le trousseau, comme l'app ; jamais dans une réponse.
- `.graft` réécrit avec ses clés dans l'ordre d'origine (`serde_json` avec
  `preserve_order`) et des positions entières : un diff Git ne montre que ce
  que Claude a changé.
- **Pont en direct** (`src-tauri/src/bridge.rs`) : tant que l'app tourne, elle
  écoute sur `127.0.0.1` (port au hasard) et écrit
  `<données utilisateur>/Graft/bridge.json` `{ port, token }` (jeton aléatoire
  de 32 octets via `getrandom`, fichier en `0600` sur Unix, supprimé à la
  sortie s'il est toujours le sien). Après chaque écriture, `graft-mcp` envoie
  une ligne JSON `{ token, project }` ; l'app répond `ok` et émet
  `bridge-project-changed`, puis relit elle-même son fichier ouvert (fusion
  ci-dessus). Seul « ce fichier a changé » passe par le socket ; jeton
  comparé en temps constant, message limité à 64 Ko, 500 ms au plus. App
  fermée : rien n'écoute, l'écriture du fichier suffit.

**Deux formes, à phaser :**

1. **Serveur MCP local (stdio) — première étape.** Un binaire `graft-mcp`
   lancé par le client Claude (Claude Desktop / Claude Code le déclarent dans
   leur config MCP). Il fonctionne **sans que l'app soit ouverte**, directement
   sur les fichiers `.graft` et la base. Implémentation recommandée en **Rust**
   (SDK MCP officiel `rmcp`) pour **réutiliser le moteur existant** : extraire
   `db.rs` / `notebook.rs` (et à terme la sérialisation du `.graft`, aujourd'hui
   côté TypeScript) dans un crate `graft-core` partagé par l'app Tauri et le
   serveur MCP, dans un workspace Cargo. Distribution : sidecar Tauri livré avec
   l'app (macOS + Windows), plus une commande « Installer dans Claude Desktop »
   qui écrit l'entrée de config.
2. **Connecteur personnalisé (MCP distant) — étape ultérieure.** Pour claude.ai
   (web/mobile), un connecteur personnalisé pointe vers un serveur MCP joignable
   en **HTTPS** (transport *Streamable HTTP*) avec **OAuth**. Graft étant une
   app desktop locale, cela suppose un relais/tunnel ou une brique cloud
   (synchro de projets) — à n'envisager que si une telle brique existe.

**Surface MCP envisagée :**
- *Tools* : `list_projects`, `get_schema(project)`, `list_blocks(project, page?)`,
  `read_block`, `create_block` / `update_block` (SQL, titre, type, position),
  `run_query(project, sql)`, `run_block(project, block_id)`,
  `generate_inserts(project, block_id)`, `explain_query`.
- *Resources* : schéma introspecté (`graft://<projet>/schema`), SQL de chaque
  bloc, favoris `{{nom}}` (qu'il faut **expanser** comme le fait `runBlock`
  avant toute exécution).
- *Prompts* : « écrire une migration pour… », « expliquer ce plan
  d'exécution », « documenter ce schéma ».

**Synchronisation avec l'app ouverte.** Si le serveur MCP modifie un `.graft`
pendant que l'app l'affiche, les deux versions divergent (aujourd'hui la
sauvegarde de l'app écraserait les changements de Claude). Étapes :
(a) l'app **surveille** le fichier ouvert et propose de recharger (fait :
voir *Changement du fichier hors de Graft*) ;
(b) un **pont local** (socket localhost authentifié par jeton, exposé
par l'app Tauri) auquel le serveur MCP parle quand l'app est ouverte, pour que
les blocs créés par Claude apparaissent **en direct** sur le canvas (fait :
voir *Pont en direct* ci-dessus).

**Écriture en base (`execute_write`).** Seul tool qui modifie une base
(annotations MCP : `readOnlyHint: false`, `destructiveHint: true`). Les tools de
lecture gardent `db::run_read_only`, interrupteur allumé ou non. Un appel passe
dans l'ordre par (`mcp/execute_write.rs`) :
1. **Autorisation** (`claude_access.rs`), relue à chaque appel dans
   `<données utilisateur>/Graft/claude-access.json` :
   `{ productionServers, projects: { <chemin canonique>: { databases } } }`.
   Refus si le fichier manque, est illisible, si l'app n'y a jamais écrit les
   marques de production, si le projet ou la base visée n'y est pas. La clé est
   le chemin canonique et les bases sont figées à l'activation : une copie
   ou un `.graft` modifié qui pointe ailleurs ne sont pas couverts.
   Une base ajoutée dans l'app est incluse (`cover_database_for_claude`) ;
   créer un projet à un chemin oublie l'autorisation qu'il portait
   (`forget_project`). Vaut aussi pour les projets donnés en argument. Aucun
   tool ne touche ce fichier.
   **Production** : les marques vivent dans `localStorage`
   (`graft.savedConnections`), illisible par `graft-mcp` ; l'app en envoie
   l'union au démarrage, avant d'activer l'interrupteur et à chaque changement
   (`sync_production_servers`, `set_production_server`), et reprend celles que
   le webview aurait perdues. Une entrée marquée n'est jamais évincée des 20.
   Pour Claude, une marque couvre le **serveur** (`db/same_server.rs`) : moteur,
   port et hôte normalisé (casse, espaces, point final, `localhost` = `127.x` =
   `::1`), sans l'utilisateur ni la base. Une boucle locale derrière un bastion
   désigne le bastion ; un autre hôte derrière un bastion est comparé sans le
   bastion. L'app garde sa propre identité (utilisateur et base compris) pour
   ses confirmations. `claude_write_access` renvoie la marque qui interdit
   chaque base ; les réglages et l'avertissement l'affichent.
2. **Analyse du SQL** (`write_guard.rs`, sur `sql_lexer.rs`, un lexer tolérant
   par dialecte) : liste d'instructions autorisées ; le reste est refusé, et ce
   qui est risqué ou douteux demande confirmation. `row_reach.rs` repère les
   changements de table entière : pas de `WHERE`, un `WHERE` sans colonne ou qui
   compare une colonne à elle-même, un upsert nourri par une requête sans
   condition. Au plus 1 Mo et 500 parenthèses imbriquées. MySQL / MariaDB : un
   changement de structure doit être seul (validation implicite).
3. **Ce que seule la base sait** (`WriteConnection::surroundings`) : autres
   bases MySQL nommées, ou tables sans rollback (MyISAM, Aria) modifiées → refus
   ; fonctions qui peuvent agir → confirmation. PostgreSQL : toute fonction
   volatile, y compris celles de `pg_catalog` hors d'une courte liste sûre
   (`nextval`, `random`, `gen_random_uuid`, `clock_timestamp`…) et hors de
   l'extension `uuid-ossp`, appelée ou notée comme un attribut (`t.f`). MySQL /
   MariaDB : fonctions stockées et chargées, plus une liste de fonctions natives
   (`load_file`, `get_lock`, `sleep`…), que le serveur ne décrit pas ; SQLite :
   `load_extension`, `writefile`… `set_config` est refusé.
4. **Confirmation** (`confirmations.rs`) : le refus donne un jeton aléatoire,
   gardé en mémoire, lié au projet, à la base et au SQL exact, valable 15 min et
   une fois. Le serveur ne peut pas vérifier que l'utilisateur a dit oui.
5. **Trace d'abord** (`write_trace.rs`) : un bloc `script` avec
   `data.claudeRun` (`outcome` : `running` puis `applied` / `failed` /
   `unknown`, `startedAt`, `database`, `sqlFingerprint`, `statements` avec
   `rowsAffected`, `elapsedMs`, `error`) est enregistré avant l'exécution. S'il
   ne peut pas l'être, rien n'est exécuté. Un bloc resté `running` signale une
   écriture dont l'issue est inconnue. Les refus (étapes 1 à 4) n'en laissent
   pas ; un serveur injoignable, si. Les lignes d'un `RETURNING` vont à Claude,
   pas dans le projet.
6. **Exécution** (`db/write_batch.rs`) : connexion neuve, une transaction,
   instructions une à une, `ROLLBACK` au premier échec, 40 s au plus
   (interruption côté serveur). Les réglages dont dépend le lexer sont refixés
   avant chaque instruction, quoi qu'aient choisi le serveur, le rôle ou la base :
   `standard_conforming_strings` (PostgreSQL), `sql_mode` sans `ANSI_QUOTES` ni
   `NO_BACKSLASH_ESCAPES` (MySQL / MariaDB) ; sur SQLite, `"1"` n'est jamais lu
   comme un texte (`SQLITE_DBCONFIG_DQS_DML`). Connexion perdue pendant le `COMMIT` : la
   réponse et le bloc disent « issue inconnue ».

Dans l'app : interrupteur `ClaudeAccessSection`, badge dans `StatusBar`,
`ClaudeRunStrip` sous le bloc. La fusion accepte `claudeRun` à part (la version
du disque gagne, même sur un bloc modifié), et `checkProjectFileOnDisk` met ses
vérifications en file pour ne pas manquer l'issue arrivée pendant la première.
Les traces sont écartées des lancements groupés, ni scindées ni fusionnées, et
`update_block` les refuse ; une copie perd son `claudeRun`.

**Écritures simultanées.** `graft-mcp` lit, modifie et réécrit le `.graft` sous
un verrou commun à tous les `graft-mcp` et à l'app (`file_lock.rs`,
`<données utilisateur>/Graft/files.lock`, 10 s de patience) ; `create_block` et
`update_block` compris. L'app le prend pour vérifier que le fichier n'a pas
changé et le remplacer ; si le verrou lui manque, elle enregistre quand même. Les
fichiers temporaires ont un nom unique, et un lien symbolique est suivi, jamais
remplacé. Si l'issue d'une écriture ne peut pas être enregistrée, la réponse
porte un `WARNING`.

**Rafales.** L'app ne relit le schéma qu'après un changement de structure, une
fois Claude en pause (500 ms). Le thème de `SqlEditor` est une constante du
module : chaque appel à `EditorView.theme()` ajoute une feuille de style que
CodeMirror ne retire jamais, et une par éditeur et par relecture du schéma
finissait par geler la page.

Limites : un trigger, une vue, un opérateur ou une conversion définis dans la
base, ou une condition toujours vraie comme `id > 0` ne sont pas repérés ; un
serveur de production joint par un alias DNS ou une autre adresse IP n'est pas
reconnu ; un programme
qui peut écrire dans les données utilisateur (un shell donné à Claude) peut
modifier `claude-access.json`.

**Garde-fous (non négociables pour une audience DBA) :**
- `run_query` **en lecture seule par défaut** (connexion SQLite ouverte en
  `read_only`, transaction en lecture seule côté Postgres/MySQL) ; écritures
  (DML/DDL) uniquement via un tool distinct, `execute_write`, autorisé projet
  par projet, jamais sur un serveur de production (voir ci-dessus).
- Plafond de lignes réutilisé (`max_rows`) pour ne pas saturer le contexte.
- Accès fichiers limité aux projets connus — même principe que la protection
  du webview (§ Sécurité du webview : `.graft` uniquement, sinon chemins
  explicitement accordés) ; pas de lecture/écriture de chemins arbitraires.
- Jamais d'identifiants (mots de passe Postgres/MySQL) dans les réponses ; les
  secrets vivent dans le trousseau de l'OS.

**Phasage :** serveur MCP stdio en lecture seule, trois moteurs (fait) →
surveillance de fichier dans l'app (faite) → édition de blocs (faite) → pont
live (fait) → binaire livré en sidecar + « Installer dans Claude Desktop »
(fait) → écritures opt-in (faites) → connecteur distant si une brique cloud voit le jour.

> Distinct de l'autre direction possible — **Claude dans Graft** (panneau
> assistant appelant l'API Claude depuis l'app) — qui peut venir en complément
> mais ne remplace pas l'intégration MCP.

## GraphQL — analyse (à l'étude, non tranché)

« Utiliser GraphQL » recouvre trois choses très différentes ; il faut les séparer.

**1. GraphQL comme transport interne frontend ↔ backend → à proscrire.**
En local, les **commandes Tauri (IPC)** sont déjà le canal natif, typé et à faible
latence. Ajouter GraphQL imposerait un serveur + un schéma + des resolvers à
l'intérieur de l'app pour **zéro bénéfice** (pas de réseau, pas de multi-client).
Mauvais compromis ici.

**2. GraphQL comme fonctionnalité : exposer/générer une API GraphQL depuis le
schéma de la base (façon PostGraphile / Hasura / Supabase) → pertinent, mais à
phaser tard et en module.**
- C'est une vraie valeur pour l'audience dev/DBA et cohérent avec l'ambition
  « outil complet ».
- Mais c'est un **sous-produit conséquent**, l'écosystème est très **Postgres-centré**
  (PostGraphile/Hasura), et ça **risque de diluer le différenciateur** (le travail
  DDL sur canvas) si on s'y attaque trop tôt.
- Synergie naturelle avec l'**explorateur de schéma (v0.3)** : les deux reposent
  sur une introspection profonde du schéma. À implémenter *après* lui, comme
  module optionnel.

**3. GraphQL comme source de données à interroger dans Graft (traiter un endpoint
GraphQL comme une connexion) → niche.**
Faible priorité pour un outil SQL/DBA ; envisageable bien plus tard.

**Recommandation :** ne pas mettre GraphQL dans le cœur ni l'amorcer tôt. Cible
réaliste = option **2**, en module post-v0.3 adossé à l'explorateur de schéma.
Clarifier l'intention exacte avant de planifier quoi que ce soit.

## Écarts assumés en v0.1

- Éditeur = **CodeMirror 6** (coloration + numéros de ligne + active line +
  bracket matching + autocomplétion schéma à la frappe + Ctrl/Cmd+Entrée)
  — l'essentiel de la v0.2 est donc déjà là.
- **Ergonomie éditeur classique** : sidebar avec schéma live (recherche, arbre
  tables/colonnes, double-clic pour insérer au curseur), actions par bloc
  (renommer, dupliquer, supprimer), table de résultats numérotée, modifiable au
  double-clic (copie de la cellule quand elle ne l'est pas).
- **SQLite, PostgreSQL et MySQL** sont branchés. PostgreSQL : tous les schémas
  utilisateur sont introspectés (tables et routines hors `search_path`
  qualifiées), avec les types énumérés, les vues matérialisées et les séquences.
  Les autres types (composites, domaines) ne sont pas listés.
- Une session par base, exécutions sérialisées (une instruction à la fois).
- Une base ajoutée ne se modifie pas : on la retire puis on l'ajoute de nouveau.
- Chaque projet porte sa connexion ; les connexions qui ont fonctionné sont
  reproposées et peuvent être nommées (`savedConnections.ts`), mais leurs
  paramètres ne s'éditent pas encore dans un gestionnaire dédié.
- Les liens ont désormais une sémantique d'exécution (`flow`, chaînes) ; la
  granularité des blocs reste une question ouverte.
