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
  `distance`, `portée`, `vitesse`, `balayage`, `cap`, `démarrer`,
  `avionsBruts`, `tableauContacts`.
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
- `AGENTS.md` — instructions projet pour les agents (ce fichier). Source de
  vérité unique ; ne pas recréer `CLAUDE.md`, `.cursorrules`, ni d'autre
  doublon.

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

## Comportement important du radar
- `avionsBruts` = données fraîches du polling (toutes les 1s)
- `avions` = ce qui est réellement affiché → mis à jour **uniquement** quand
  le balayage croise l'avion (effet radar réaliste)
- Au stop : vider immédiatement `avions` et le tableau
- Orientation de l'icône avion = `avion.route` (track), **pas** `avion.cap`
  (`cap` = relèvement depuis la station, pour positionnement + panoramique)
- Une seule peinture / note par tour de balayage (garde-fou anti double-bip
  après extrapolation de position)
- GPS frais (`gpsFrais`) → position balise ; sinon extrapolation le long de
  `route` à la `vitesse` connue jusqu'au prochain vrai fix

## Son
- Note jouée uniquement au croisement balayage / avion
- Pitch → altitude (gamme pentatonique mineure)
- Panoramique → cap (relèvement station)
- Timbre + durée → vitesse

## État actuel / ce qui marche déjà
- Cercles de portée gradués + graduations tous les 30°
- Ligne de balayage rotative avec traînée phosphorescente (rémanence)
- Points des avions positionnés par distance/cap calculés depuis lat/lon
  (station de référence). Pré-remplie automatiquement via la géolocalisation
  du navigateur au chargement ; si refusée ou indisponible, repli sur les
  coordonnées de Labomedia (fablab d'Orléans, 108 rue de Bourgogne —
  47.9006, 1.9137)
- Extrapolation entre deux fixes GPS : si la balise n'a pas bougé depuis le
  dernier balayage, la position peinte avance selon `route` + `vitesse`
  (`destination()` / haversine directe) ; un vrai nouveau fix reprend la
  main. Le croisement du balayage vise le `cap` de la dernière peinture
  (pas le GPS figé)
- Traînées de trajectoire : jusqu'à 10 points `{distance,cap}` empilés à
  chaque peinture, segments phosphore plus transparents vers le passé
- Fade-out des avions perdus : au croisement sur un avion absent de
  `avionsBruts`, pose de `perduDepuis` puis opacité 1→0 sur ~3 s avant
  retrait (pas de disparition brutale). À l'arrêt, wipe immédiat inchangé
- Son au moment où le balayage croise un avion : pitch quantifié sur une
  gamme pentatonique mineure (altitude → note), panoramique stéréo (cap →
  gauche/droite), timbre et durée de la note liés à la vitesse (lent =
  sinusoïdale longue, rapide = dents de scie courte)
- Chaque avion affiché comme une petite icône (fléchette) orientée selon sa
  vraie direction de vol (`avion.route`), avec son nom centré dessous puis
  sa distance (arrondie au km) sur une seconde ligne
- Effet "vrai vieux radar" : deux couches `avionsBruts` / `avions` (voir
  section comportement). Entre deux passages du balayage, valeurs affichées
  figées. Au redémarrage, réapparition un par un au fur et à mesure du
  balayage
- Tableau des contacts en direct (`#tableauContacts`), en haut à gauche,
  fond totalement transparent : une ligne par avion (`white-space:nowrap`),
  colonnes VOL (icône `.icôneCap` + indicatif), DISTANCE, VITESSE, ALTITUDE,
  SUIVI (`duréeHumaine()` ; réinitialisée si perdu puis réacquis). Valeurs
  numériques = entier + `.unité` (`0.6em`). `suivi` / `suiviMinutes` figés
  à la peinture. Tri : SUIVI décroissant, puis distance croissante. DOM
  reconstruit seulement si peinture/effacement (`tableauÀRafraîchir`). À
  l'arrêt, vidage explicite dans le gestionnaire du bouton. En-têtes style
  `#basculer`. Espacement via `--espacement-bord` (16px) :
  - bord écran ↔ boutons : `bottom`/`left`/`right`
  - bord écran ↔ tableau : `margin-top` sur `#tableauContacts`
  - colonnes : `border-spacing` (`border-collapse:separate`) — pas de
    padding supplémentaire qui doublerait l'écart
  Masqué tant qu'aucun avion (`display:none` par défaut). Pas de flash sur
  `.icôneCap` du tableau (statique)
- Plus de barre de contrôle visible : seul le bouton démarrer/arrêter en
  bas à gauche. Champs lat/lon/portée/source dans `#contrôles`
  (`display:none`) mais toujours lus par `app.js`. Pas de volume dans
  l'appli (volume système)
- Effet CRT global (teinte `rgb(30 255 30)`, `--vert`) : vignette
  (`#vignetteCRT`), grille scintillante (`#effetCRT`), faisceau ~60Hz
  (`#faisceauCRT`), aberration RVB (`#séparationRVB`).
  - `#effetCRT`/`#faisceauCRT` en `z-index:3` (au-dessus de l'UI) ;
    `#vignetteCRT` en `z-index:1` (sous l'UI, sinon boutons illisibles) —
    ne pas remettre la vignette en `z-index:3` sans revoir son opacité
  - Piège JS : `--phosphore`/`--phosphore-sombre` doivent rester des
    valeurs **littérales** (pas de `var(--vert)` imbriqué) car `app.js`
    les relit via `getComputedStyle`
- Zoom / pan : boutons `+`/`−`/`⊙`, drag souris, molette. Purement visuel
  (n'affecte pas distances/caps ni notes). Boutons masqués aux bornes /
  si déjà centré
- Plein écran (`#pleinÉcran`) : API Fullscreen native, icône/title via
  `fullscreenchange`

## Pistes d'amélioration possibles (non prioritaires, à la demande)
- Persistance des réglages (lat/lon, portée) dans le navigateur
- Code couleur selon l'altitude ou la catégorie d'appareil
- Adaptation mobile / responsive / support tactile du pan
- Affichage d'infos au clic sur un avion
- Retour d'état visible si le fetch dump1090 échoue (`#statut` est
  aujourd'hui masqué avec `#contrôles`)

## Contraintes de style à respecter
- Esthétique "vieux radar" : fond quasi noir, vert phosphore
  `rgb(30 255 30)`, police monospace, effet de rémanence. Éviter tout look
  "dashboard SaaS moderne"
- **Aucun `border-radius`** nulle part — angles droits, esprit appareil de
  mesure années 60-80
- Boutons dont le texte peut changer : taille fixe (`width`/`height` en dur)
- Un bouton n'apparaît que si l'action est possible (`display:none` sinon)
- Boutons : fond vert plein (`--phosphore`) + texte noir, **sans bordure et
  sans `:hover`**
- Effet CRT global (vignette + grille + faisceau + aberration chromatique)
- HTML/CSS/JS séparés (`index.html`, `style.css`, `app.js`), vanilla, pas
  de build step

## Quand tu modifies du code
1. Lis d'abord les fichiers concernés.
2. Respecte strictement le style et les conventions ci-dessus.
3. Explique brièvement ce que tu changes.
4. Ne rajoute pas de complexité inutile.
