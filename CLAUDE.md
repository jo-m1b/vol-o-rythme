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
  (station de référence saisie en haut de page, par défaut Orléans)
- Son au moment où le balayage croise un avion : pitch quantifié sur une
  gamme pentatonique mineure (altitude → note), panoramique stéréo (cap →
  gauche/droite), timbre et durée de la note liés à la vitesse (lent =
  sinusoïdale longue, rapide = dents de scie courte)
- Panneau latéral listant les contacts en direct (callsign, alt, vitesse,
  distance, cap)
- Champs de contrôle en haut : lat/lon station, portée max (NM), URL de la
  source JSON, volume, bouton démarrer/arrêter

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
- HTML/CSS/JS séparés en trois fichiers (`index.html`, `style.css`,
  `app.js`), vanilla, pas de build step. Commenter le code pour expliquer le
  "pourquoi" des parties non triviales (formules géométriques, mapping son,
  rémanence du canvas), pas décrire ce que fait chaque ligne.
