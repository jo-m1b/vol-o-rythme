# Projet : Vol-o-rythme

## Objectif
Mini projet perso : une page web affichant un radar "look oldschool" (esprit
écran phosphore vert type années 60-80) qui montre en temps réel la position
des avions captés par une antenne RTL-SDR (NooElec NESDR Smart) via ADS-B.
Une ligne de balayage tourne à 360° en continu ; à chaque fois qu'elle
"touche" un avion, l'appli joue une note courte.

**Vision finale** : dépasser le simple radar pour en faire une vraie boîte à
rythme — la présence et les caractéristiques des avions détectés (position,
altitude, vitesse...) servent de déclencheurs pour générer de la musique,
plutôt qu'un simple bip informatif.

Pas d'ambition de produit fini : c'est un projet d'une journée, pense simple
et pragmatique plutôt qu'architecture complexe.

## Langue
- Communication avec l'utilisateur toujours en français.
- Code généré (JS, CSS, HTML) **francisé** : noms de variables, de fonctions,
  d'identifiants (`id`/`class`), de commentaires en français, avec les
  accents conservés partout où le langage le permet (JS, HTML et les
  identifiants CSS custom acceptent l'Unicode sans problème). Exemples :
  `distance`, `portée`, `vitesse`, `balayage`, `cap`, `démarrer`.
  - Restent en anglais uniquement ce qui est imposé par la plateforme :
    mots-clés du langage (`function`, `const`, `if`...), API/méthodes du DOM
    et du Web Audio (`addEventListener`, `fetch`, `createOscillator`...),
    propriétés CSS standard (`background`, `display`...). On ne francise que
    ce qui nous appartient (les noms qu'on choisit nous-mêmes).
  - Commentaires volontairement verbeux : ils doivent aider à comprendre le
    raisonnement (le "pourquoi", les formules, les pièges), pas juste
    reformuler la ligne de code juste en dessous.

## Stack
- **Backend de décodage** : `dump1090-mutability` (paquet apt), tourne déjà
  en service systemd sur la machine. Écrit le flux JSON dans
  `/run/dump1090-mutability/` et l'expose via lighttpd à l'URL
  `http://localhost/dump1090/data/aircraft.json`.
- **Frontend** : une seule page HTML/CSS/JS vanilla, pas de framework, pas de
  build step. Canvas 2D pour le dessin du radar, Web Audio API pour le son.
- **Aucun backend perso à écrire** — dump1090 fait tout le décodage, la page
  ne fait que lire le JSON et l'afficher.
- **Versionning** : dépôt git local (identité configurée localement au
  dépôt : `jo` / `jo@m1b.fr`, pas de config globale touchée). Pas encore de
  remote GitHub. Si tu modifies un fichier à la main, `git diff`/`git
  status` permettent de repérer facilement ce qui a changé avant toute
  nouvelle modification de code.

## Fichiers du projet
- `src/index.html` — structure HTML de la page (contrôles, canvas du scope,
  panneau des contacts).
- `src/style.css` — habillage visuel "vieux radar phosphore".
- `src/app.js` — toute la logique : géométrie lat/lon, polling de
  aircraft.json, génération sonore, rendu du canvas.
- `notes/dump1090-setup.md` — mémo des étapes qui ont fonctionné pour faire
  tourner dump1090-mutability sur cette machine (permissions udev, config
  lighttpd), utile si l'antenne ou la config bouge.

## Comment tester en local
La page fait un `fetch()` vers `http://localhost/dump1090/data/aircraft.json`.
Pour éviter tout souci de CORS, `src/index.html` doit être servi par le
**même serveur/port** que ce JSON (lighttpd sur localhost:80), pas ouvert en
`file://` ni via un autre serveur de dev sur un autre port.

`/var/www/html/vol-o-rythme` est un lien symbolique vers `src/` (créé une
fois pour toutes, avec une ACL `www-data:x` sur `/home/jo` pour que lighttpd
puisse traverser jusqu'au dossier). Toute modification dans `src/` est donc
immédiatement visible, sans copie : il suffit d'ouvrir/recharger
`http://localhost/vol-o-rythme/index.html` dans le navigateur. Tout nouveau
fichier ajouté dans `src/` (assets, autres pages) est servi de la même
façon sans manip supplémentaire.

## État actuel / ce qui marche déjà
- Cercles de portée gradués + graduations tous les 30°
- Ligne de balayage rotative avec traînée phosphorescente (rémanence)
- Points des avions positionnés par distance/cap calculés depuis lat/lon
  (station de référence saisie en haut de page). Pré-remplie automatiquement
  via la géolocalisation du navigateur au chargement ; si refusée ou
  indisponible, repli sur les coordonnées de Labomedia (fablab d'Orléans,
  108 rue de Bourgogne — 47.9006, 1.9137)
- Son au moment où le balayage croise un avion : pitch quantifié sur une
  gamme pentatonique mineure (altitude → note), panoramique stéréo (cap →
  gauche/droite), timbre et durée de la note liés à la vitesse (lent =
  sinusoïdale longue, rapide = dents de scie courte)
- Chaque avion affiché comme une petite icône (fléchette) orientée selon sa
  vraie direction de vol, avec son nom centré dessous puis sa distance
  (arrondie au km) sur une seconde ligne plus petite (le cap se lit sur
  l'orientation de l'icône, plus affiché en texte)
  - Piège : `avion.cap` est le **relèvement depuis la station** (sert au
    positionnement radar + au panoramique audio), pas le cap de l'avion
    lui-même. Pour orienter l'icône, utiliser `avion.route` (= champ
    `track` de dump1090, la vraie direction de vol) — confondre les deux
    fait apparaître certains avions comme volant "à l'envers"
- Effet "vrai vieux radar" : deux couches de données distinctes dans
  `app.js`. `avionsBruts` est rafraîchi en continu par le polling (toutes
  les secondes), mais `avions` (ce qui est réellement affiché) n'est
  ajouté/rafraîchi/effacé que lorsque le trait de balayage croise la
  position de l'avion — jamais directement par le polling. Résultat : les
  avions affichés restent figés (position ET valeurs) entre deux passages
  du balayage, même si l'antenne remonte des données plus souvent que la
  rotation ; un avion disparu du flux n'est retiré de l'affichage qu'au
  passage du balayage sur sa dernière position connue, pas instantanément.
  À l'arrêt, `avions` est vidé d'un coup (tout disparaît immédiatement) ;
  au redémarrage, les avions ne réapparaissent qu'un par un, au fur et à
  mesure d'un nouveau balayage
- Tableau des contacts en direct (`#tableauContacts`), en haut à gauche de
  l'écran, fond totalement transparent : une ligne par avion
  (`white-space:nowrap`, jamais de retour à la ligne), colonnes VOL (icône
  `.icôneCap` en `clip-path` + indicatif, même silhouette et orientation —
  via `avion.route` — que sur le radar ; en-tête = nombre d'avions
  affichés, ex. "1 VOL"/"12 VOLS"), DISTANCE, VITESSE, ALTITUDE, SUIVI
  (durée depuis le premier passage du balayage sur cet avion, dans
  l'unité la plus lisible — s, min, h, j — via `duréeHumaine()` ;
  réinitialisée s'il est perdu puis réacquis) — toutes alignées à droite.
  Chaque valeur numérique suit le même principe visuel : nombre entier en
  taille normale + unité (`km`, `km/h`, `s`...) en `.unité` (`0.6em`, plus
  petit). Comme le reste des infos affichées, `avion.suivi` (texte affiché)
  et `avion.suiviMinutes` (clé de tri, arrondie à la minute) sont calculés
  une fois pour toutes au moment où le balayage peint l'avion — pas
  recalculés à chaque frame. Tri du tableau : SUIVI décroissant, puis
  distance croissante en cas d'égalité. Le tableau (tri + DOM) ne se
  reconstruit lui-même que si un avion a été peint ou effacé à cette frame
  précise (`tableauÀRafraîchir` dans `dessiner()`) — sinon son tri
  n'aurait jamais l'occasion de refléter les changements de SUIVI. À
  l'arrêt, comme `dessiner()` ne passe plus par ce chemin, le tableau est
  vidé explicitement dans le gestionnaire du bouton. En-têtes avec le
  même design que `#basculer` (fond
  vert plein, texte noir gras). Espacement normalisé partout via la
  variable `--espacement-bord` (16px) :
  - bord écran ↔ boutons (démarrer/arrêter, zoom/recentrage) : `bottom`/
    `left`/`right` du bouton.
  - bord écran ↔ tableau : `margin-top` sur `#tableauContacts` (le
    tableau reste en `top:0;left:0`, seul un `margin-top` l'écarte du
    haut de l'écran — pas de padding sur les `th`/`td`, ça doublonnerait).
  - bord gauche du tableau ↔ 1re colonne, et colonne ↔ colonne :
    `border-spacing` sur `#tableauContacts` (`border-collapse:separate`).
    Avec `border-spacing`, un seul mécanisme suffit pour les deux — la
    propriété écarte aussi bien les cellules entre elles que du bord du
    tableau, donc ajouter du padding par-dessus double l'espacement (déjà
    corrigé une fois, à ne pas réintroduire).
  Minimaliste à dessein : pas de bordure ni de
  séparateur de ligne/colonne. Le tableau entier est masqué tant qu'aucun
  avion n'est affiché — y compris avant le premier démarrage
  (`display:none` par défaut dans `style.css`, pas seulement piloté en JS).
  Pas d'animation/flash dans le tableau (contrairement au radar où
  l'icône s'illumine brièvement après une note) : `.icôneCap` y est
  statique.
- Plus de barre de contrôle visible : seul le bouton démarrer/arrêter
  flotte en bas à gauche de l'écran. Les champs lat/lon station, portée
  max (km) et URL source restent dans le DOM (`#contrôles`, `display:none`
  dans `style.css`) avec leurs valeurs par défaut — `app.js` les lit
  toujours via `getElementById`, ils sont juste masqués, pas supprimés
  (pas de réglage de volume dans l'appli — le son sort toujours à volume
  max, contrôlé par le système)
- Effet "tube cathodique" sur toute l'application (pas seulement le
  radar), technique et teinte reprises de https://ittysockets.com/status
  (vert `rgb(30 255 30)`, variable `--vert` dans `style.css`) : vignette
  (`#vignetteCRT`, bords assombris), grille phosphore verticale+horizontale
  scintillante (`#effetCRT`), faisceau de balayage animé façon
  rafraîchissement CRT (`#faisceauCRT`, ~60Hz), aberration chromatique RVB
  sur le canvas via un filtre SVG (`#séparationRVB` dans `index.html`).
  - `#effetCRT`/`#faisceauCRT` sont en `z-index:3`, **au-dessus** des
    panneaux flottants (`z-index:2`), pour que la grille/le scintillement/
    le faisceau s'appliquent aussi à l'UI, pas seulement au radar en
    dessous. `#vignetteCRT`, elle, est repassée en `z-index:1` (sous l'UI) :
    bien plus sombre que les deux autres (jusqu'à 85% opaque), elle rendait
    les boutons illisibles posée par-dessus ; la vignette du radar au
    centre n'est pas affectée par ce choix, seuls ses bords sous l'UI le
    sont. Équilibre trouvé après un aller-retour — ne pas remettre
    `#vignetteCRT` en `z-index:3` sans revoir son opacité d'abord.
    La vignette reste un calque à part entière plutôt qu'un `box-shadow`
    sur `#cadreÉcran` : un `box-shadow` d'ancêtre ne peut de toute façon
    jamais passer au-dessus de ses propres enfants
  - Le canvas occupe tout l'écran ; les panneaux flottent par-dessus en
    position absolue, avec un fond semi-transparent + `backdrop-filter`,
    pour laisser voir le radar en dessous
  - Piège JS : `--phosphore`/`--phosphore-sombre` sont lues par `app.js` via
    `getComputedStyle().getPropertyValue()` pour colorer le canvas ; leur
    valeur doit rester **littérale** (`rgb(30 255 30 / .6)`), pas un
    `var(--vert)` imbriqué, car les navigateurs ne développent pas les
    `var()` imbriqués dans une propriété custom qu'on relit ainsi en JS
- Zoom / pan façon carte : boutons `+`/`−`/`⊙` flottants en bas à droite
  (zoomer, dézoomer, recentrer), glisser-déposer à la souris sur le canevas
  pour déplacer la vue, molette pour zoomer/dézoomer. Purement visuel —
  n'affecte pas le calcul des distances/caps réels ni le déclenchement des
  notes au passage du balayage (basé sur le cap absolu, pas la position à
  l'écran). Bouton recentrer masqué si déjà centré, boutons zoom masqués
  aux bornes min/max.
- Bouton plein écran (`#pleinÉcran`), sous les boutons zoom/recentrer,
  même style/taille. API Fullscreen native (`requestFullscreen`/
  `exitFullscreen` sur `document.documentElement`) ; icône et `title`
  changent selon l'état (`↗↙` "Plein écran" / `↘↖` "Quitter le plein
  écran"), mis à jour via l'évènement `fullscreenchange` — couvre aussi
  une sortie hors du bouton (touche Échap).

## Pistes d'amélioration possibles (non prioritaires, à la demande)
- Meilleure gestion des avions perdus (fade out progressif au lieu de
  disparition brutale)
- Persistance des réglages (lat/lon, portée) dans le navigateur
- Historique de trajectoire (traînée derrière chaque avion)
- Code couleur selon l'altitude ou la catégorie d'appareil
- Adaptation mobile / responsive
- Affichage d'infos au clic sur un avion

## Contraintes de style à respecter
- Esthétique "vieux radar" : fond quasi noir, vert phosphore, police
  monospace pour les données, effet de rémanence sur le balayage. Éviter
  tout look "dashboard SaaS moderne" (pas de cartes blanches, pas de
  gradients pastel).
- Pas de bords arrondis (`border-radius`) nulle part dans l'UI — angles
  droits partout, esprit boîtier/écran d'appareil de mesure des années
  60-80, pas d'esthétique "app mobile" moderne. Rester simple.
- Les boutons dont le texte peut changer (ex: DÉMARRER/ARRÊTER) ont une
  taille fixe (`width`/`height` en dur), pour ne pas redimensionner au fil
  des clics.
- Un bouton n'apparaît que si l'action qu'il propose est possible (ex:
  bouton recentrer masqué si le radar est déjà centré, zoom masqué à la
  borne min/max) — plus simple qu'un bouton désactivé mais cliquable.
- Boutons : fond vert plein (`--phosphore`) avec texte noir, **sans bordure
  et sans effet de survol** (pas de `:hover`). Rester simple.
- HTML/CSS/JS séparés en trois fichiers (`index.html`, `style.css`,
  `app.js`), vanilla, pas de build step. Commenter le code pour expliquer le
  "pourquoi" des parties non triviales (formules géométriques, mapping son,
  rémanence du canvas), pas décrire ce que fait chaque ligne.
