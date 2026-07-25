// ============================================================
// VOL-O-RYTHME — radar ADS-B + génération sonore
// Lit le JSON de dump1090 (aircraft.json), affiche un scope
// "vieux radar" en canvas et joue une note à chaque avion croisé
// par le balayage.
// ============================================================

const canevas = document.getElementById('écranRadar');
const contexte = canevas.getContext('2d');
const cadreÉcran = document.getElementById('cadreÉcran');
const elementStatut = document.getElementById('statut');
const elementTableauContacts = document.getElementById('tableauContacts');
const elementCorpsTableau = document.getElementById('corpsTableauContacts');
const elementEnTêteVol = document.getElementById('enTêteVol');
const boutonBasculer = document.getElementById('basculer');

let enMarche = false;
let contexteAudio = null;
// avionsBruts : dernières données reçues de dump1090, rafraîchies en continu par le polling
let avionsBruts = {}; // hex -> {…, sansGps?, débutSuivi?}
// avions : ce qui est réellement affiché à l'écran. Comme sur un vrai radar,
// un avion n'est "peint" (ajouté, rafraîchi ou effacé) que lorsque le
// balayage croise sa position — les valeurs restent figées entre deux
// passages, même si l'antenne reçoit des données plus souvent que la
// rotation du balayage (voir le début de dessiner())
let avions = {}; // hex -> {…, trajectoire:[{distance,cap},…], perduDepuis?}
// le poll peut ajouter/retirer des contacts sans GPS (tableau seulement) :
// il faut alors reconstruire le tableau hors du chemin "peinture balayage"
let tableauÀRafraîchirPoll = false;
let angleBalayage = 0; // degrés, 0 = Nord, sens horaire
let dernierTempsImage = null;
const SECONDES_PAR_TOUR = 1; // durée d'un tour complet du balayage
// durée du fade-out une fois l'avion marqué perdu au passage du balayage
// (la disparition radio, elle, n'efface toujours l'affichage qu'au prochain croisement)
const DURÉE_FADE_MS = 3000;
// la traînée s'allonge à chaque peinture tant que l'avion reste affiché ;
// elle n'est vidée qu'à la perte / réacquisition (pas de plafond artificiel)
// dump1090 laisse des entrées périmées dans le JSON : au-delà de ce délai
// sans message reçu (`seen`), on les traite comme perdus (fade / retrait tableau)
const SEEN_MAX = 60;
// repli pour l'extrapolation quand dump1090 n'a pas encore (ou plus) de vitesse
const VITESSE_EXTRAPOLATION_DÉFAUT_KMH = 500;

function redimensionner(){
  // le canevas remplit tout le rectangle de la fenêtre (pas seulement un carré
  // centré) : ainsi, en zoomant, le balayage se fait couper par le vrai bord
  // de l'écran plutôt que par une découpe carrée visible au milieu de l'écran
  canevas.width = cadreÉcran.clientWidth;
  canevas.height = cadreÉcran.clientHeight;
}
window.addEventListener('resize', redimensionner);
redimensionner();

// ------------------------------------------------------------
// Position de la station : géolocalisation du navigateur au chargement.
// Les champs LAT/LON du HTML contiennent déjà un repli statique (les
// coordonnées de Labomedia, fablab d'Orléans) utilisé si l'utilisateur
// refuse la géolocalisation ou si son navigateur ne la supporte pas —
// sinon on écrase les champs avec la position réelle détectée.
// ------------------------------------------------------------

if(navigator.geolocation){
  navigator.geolocation.getCurrentPosition(
    position => {
      document.getElementById('lat').value = position.coords.latitude.toFixed(4);
      document.getElementById('lon').value = position.coords.longitude.toFixed(4);
    },
    erreur => {
      // refusée, indisponible, ou timeout : on garde le repli Labomedia déjà dans le HTML
    }
  );
}

// ------------------------------------------------------------
// Géométrie : conversion lat/lon <-> distance/cap depuis la station
// ------------------------------------------------------------

function versRadians(deg){ return deg * Math.PI / 180; }

// affiche un nombre à la française : virgule au lieu du point décimal
function avecVirgule(nombre, décimales = 1){
  return nombre.toFixed(décimales).replace('.', ',');
}

// durée de suivi affichée dans l'unité la plus lisible selon sa grandeur
// (secondes en dessous d'1min, minutes en dessous d'1h, heures en dessous
// d'1j, puis jours) plutôt que toujours en secondes ou en millisecondes brutes
function duréeHumaine(ms){
  const secondes = Math.floor(ms / 1000);
  if(secondes < 60) return { valeur: secondes, unité: 's' };
  const minutes = Math.floor(secondes / 60);
  if(minutes < 60) return { valeur: minutes, unité: 'min' };
  const heures = Math.floor(minutes / 60);
  if(heures < 24) return { valeur: heures, unité: 'h' };
  const jours = Math.floor(heures / 24);
  return { valeur: jours, unité: 'j' };
}

function distanceEnKm(lat1, lon1, lat2, lon2){
  // formule de haversine, rayon terrestre moyen en kilomètres
  const R = 6371;
  const dLat = versRadians(lat2 - lat1);
  const dLon = versRadians(lon2 - lon1);
  const a = Math.sin(dLat/2)**2 + Math.cos(versRadians(lat1)) * Math.cos(versRadians(lat2)) * Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

// dump1090 fournit l'altitude en pieds et la vitesse en nœuds (unités
// aéronautiques standard) : on convertit tout de suite en unités métriques,
// null si la donnée n'est pas encore décodée (pour garder le "--" à l'affichage)
function piedsVersKm(pieds){ return pieds == null ? null : pieds * 0.0003048; }
function noeudsVersKmh(noeuds){ return noeuds == null ? null : noeuds * 1.852; }

function capDegrés(lat1, lon1, lat2, lon2){
  const y = Math.sin(versRadians(lon2-lon1)) * Math.cos(versRadians(lat2));
  const x = Math.cos(versRadians(lat1))*Math.sin(versRadians(lat2)) - Math.sin(versRadians(lat1))*Math.cos(versRadians(lat2))*Math.cos(versRadians(lon2-lon1));
  return (Math.atan2(y,x) * 180 / Math.PI + 360) % 360;
}

// point d'arrivée après avoir parcouru distanceKm au cap routeDeg depuis (lat,lon).
// Haversine "directe" (inverse de distanceEnKm) — sert à extrapoler une position
// entre deux vrais fixes GPS, le long de la route de l'avion
function destination(lat, lon, routeDeg, distanceKm){
  const R = 6371;
  const δ = distanceKm / R;
  const θ = versRadians(routeDeg);
  const φ1 = versRadians(lat);
  const λ1 = versRadians(lon);
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(
    Math.sin(θ) * Math.sin(δ) * Math.cos(φ1),
    Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2)
  );
  return {
    lat: φ2 * 180 / Math.PI,
    // normalise la longitude dans ]-180, 180]
    lon: ((λ2 * 180 / Math.PI + 540) % 360) - 180
  };
}

// ------------------------------------------------------------
// Récupération des données (interrogation périodique de aircraft.json)
// ------------------------------------------------------------

async function récupérerDonnées(){
  if(!enMarche) return;
  try{
    const urlSource = document.getElementById('source').value;
    const réponse = await fetch(urlSource, {cache:'no-store'});
    const données = await réponse.json();
    const latStation = parseFloat(document.getElementById('lat').value);
    const lonStation = parseFloat(document.getElementById('lon').value);
    const hexVus = new Set();
    // "aircraft" est le nom de champ imposé par le JSON de dump1090, on ne le renomme pas
    (données.aircraft || []).forEach(entrée => {
      // trop longtemps sans message radio → absent pour nous (même s'il
      // traîne encore dans aircraft.json avec d'anciennes coords)
      if(entrée.seen != null && entrée.seen > SEEN_MAX) return;

      const précédent = avionsBruts[entrée.hex] || {};
      const indicatif = (entrée.flight || entrée.hex).trim();
      const altitude = piedsVersKm(entrée.altitude);
      const vitesse = noeudsVersKmh(entrée.speed);
      const route = entrée.track != null ? entrée.track : (précédent.route ?? 0);

      // pas de lat/lon dans ce message : soit on continue sur la dernière
      // position connue (extrapolation radar), soit contact tableau-seul
      if(entrée.lat == null || entrée.lon == null){
        if(précédent.lat != null && !précédent.sansGps){
          // GPS momentanément absent : on garde lat/lon pour le scope
          hexVus.add(entrée.hex);
          avionsBruts[entrée.hex] = {
            ...précédent,
            indicatif, altitude, vitesse, route,
            gpsFrais: false
          };
          return;
        }
        // jamais eu de fix : tableau seulement (pas de place sur le radar)
        const utile = entrée.altitude != null || entrée.speed != null
          || entrée.track != null || (entrée.flight && entrée.flight.trim());
        if(!utile) return;
        hexVus.add(entrée.hex);
        const débutSuivi = précédent.sansGps && précédent.débutSuivi
          ? précédent.débutSuivi
          : performance.now();
        const millisSuivi = performance.now() - débutSuivi;
        avionsBruts[entrée.hex] = {
          indicatif, altitude, vitesse, route,
          lat: null, lon: null, distance: null, cap: null,
          gpsFrais: false,
          sansGps: true,
          débutSuivi,
          suivi: duréeHumaine(millisSuivi),
          suiviMinutes: Math.round(millisSuivi / 60000)
        };
        tableauÀRafraîchirPoll = true;
        return;
      }

      hexVus.add(entrée.hex);
      const distance = distanceEnKm(latStation, lonStation, entrée.lat, entrée.lon);
      const cap = capDegrés(latStation, lonStation, entrée.lat, entrée.lon);
      // une position GPS n'est "fraîche" que si lat/lon ont réellement changé —
      // le flag est sticky : il reste vrai tant que le balayage ne l'a pas
      // consommé, même si plusieurs polls renvoient ensuite les mêmes coords.
      // Passage sansGps → avec GPS = toujours frais (premier vrai fix).
      const coordsChangées = précédent.sansGps
        || précédent.lat == null
        || entrée.lat !== précédent.lat
        || entrée.lon !== précédent.lon;
      if(précédent.sansGps) tableauÀRafraîchirPoll = true;
      avionsBruts[entrée.hex] = {
        indicatif, altitude, vitesse,
        lat: entrée.lat,
        lon: entrée.lon,
        gpsFrais: coordsChangées || !!précédent.gpsFrais,
        distance, cap, // cap = relèvement DEPUIS la station (sert au positionnement + au panoramique audio)
        // route = direction réelle de vol de l'avion (sert à orienter son icône)
        route
      };
    });
    // retire les avions qui ne sont plus dans le flux (hors de portée radio, etc.) —
    // mais uniquement des données brutes : l'affichage, lui, attend le balayage
    Object.keys(avionsBruts).forEach(hex => {
      if(!hexVus.has(hex)){
        if(avionsBruts[hex].sansGps) tableauÀRafraîchirPoll = true;
        delete avionsBruts[hex];
      }
    });
    elementStatut.textContent = 'SIGNAL OK — ' + hexVus.size + ' CONTACT(S)';
    elementStatut.className = 'ok';
  }catch(e){
    elementStatut.textContent = 'PAS DE SIGNAL';
    elementStatut.className = '';
  }
  if(enMarche) setTimeout(récupérerDonnées, 1000);
}

// ------------------------------------------------------------
// Génération sonore : chaque avion croisé par le balayage joue
// une note dont le timbre/hauteur/position dépendent de ses données.
// ------------------------------------------------------------

const GAMME_PENTATONIQUE = [0, 3, 5, 7, 10]; // pentatonique mineure (demi-tons depuis la tonique)
const MIDI_BASE = 57; // A3 = 220Hz, note la plus grave possible
const ÉTENDUE_OCTAVES = 2; // les altitudes s'étalent sur 2 octaves du grave à l'aigu
const ALTITUDE_MAX_KM = 12.192; // repère : altitude de croisière max courante (40000 pieds convertis)
const VITESSE_MAX_KMH = 1111.2; // repère : vitesse max courante en ligne droite (600 nœuds convertis)
// repli sonore si dump1090 n'a pas (encore) la donnée — garantit un bip audible
const ALTITUDE_SON_DÉFAUT_KM = 6; // ~FL200, milieu de gamme
const DURÉE_NOTE_MIN = 0.08; // plancher : exponentialRamp refuse durée ≤ 0

function altitudeVersFréquence(altitude){
  // altitude basse -> note grave, altitude haute -> note aiguë, quantifié sur la gamme
  const alt = Math.min(Math.max(altitude, 0), ALTITUDE_MAX_KM);
  const paliers = GAMME_PENTATONIQUE.length * ÉTENDUE_OCTAVES;
  const idx = Math.round((alt / ALTITUDE_MAX_KM) * (paliers - 1));
  const octave = Math.floor(idx / GAMME_PENTATONIQUE.length);
  const demiTon = GAMME_PENTATONIQUE[idx % GAMME_PENTATONIQUE.length];
  const midi = MIDI_BASE + octave * 12 + demiTon;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function vitesseVersTimbre(vitesse){
  // vitesse basse -> timbre doux et note longue (avion lent/planeur)
  // vitesse haute -> timbre plus agressif et note courte (jet rapide)
  const v = Math.min(Math.max(vitesse, 0), VITESSE_MAX_KMH);
  const type = v < 370.4 ? 'sine' : v < 740.8 ? 'triangle' : 'sawtooth'; // seuils = 200/400 nœuds convertis
  const durée = Math.max(DURÉE_NOTE_MIN, 0.45 - (v / VITESSE_MAX_KMH) * 0.3);
  return { type, durée };
}

function jouerNote(avion){
  if(!contexteAudio) return;
  // valeurs manquantes → repli : un avion affiché doit toujours produire un son
  const altitude = avion.altitude != null && Number.isFinite(avion.altitude)
    ? avion.altitude
    : ALTITUDE_SON_DÉFAUT_KM;
  const vitesse = avion.vitesse != null && Number.isFinite(avion.vitesse)
    ? avion.vitesse
    : VITESSE_EXTRAPOLATION_DÉFAUT_KMH;
  const cap = Number.isFinite(avion.cap) ? avion.cap : 0;

  try{
    // certains navigateurs suspendent le contexte après inactivité
    if(contexteAudio.state === 'suspended') contexteAudio.resume();

    const maintenant = contexteAudio.currentTime;
    const oscillateur = contexteAudio.createOscillator();
    const gain = contexteAudio.createGain();
    const panoramique = contexteAudio.createStereoPanner();

    const fréquence = altitudeVersFréquence(altitude);
    const { type, durée } = vitesseVersTimbre(vitesse);
    oscillateur.type = type;
    oscillateur.frequency.setValueAtTime(fréquence, maintenant);

    // cap -> position stéréo (0 = centre si inconnu)
    panoramique.pan.setValueAtTime(Math.max(-1, Math.min(1, Math.sin(versRadians(cap)))), maintenant);

    // volume toujours au maximum : le réglage se fait au niveau du système, pas dans l'appli
    gain.gain.setValueAtTime(0, maintenant);
    gain.gain.linearRampToValueAtTime(0.35, maintenant + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, maintenant + durée); // decay exponentiel = pas de clic à la fin

    oscillateur.connect(gain).connect(panoramique).connect(contexteAudio.destination);
    oscillateur.start(maintenant);
    oscillateur.stop(maintenant + durée + 0.02);
  }catch(e){
    // un bip raté ne doit jamais casser la boucle de balayage
  }
}

// ------------------------------------------------------------
// Zoom / déplacement (pan) du radar, comme sur une carte
// ------------------------------------------------------------

const boutonZoomPlus = document.getElementById('zoomPlus');
const boutonZoomMoins = document.getElementById('zoomMoins');
const boutonRecentrer = document.getElementById('recentrer');

const ZOOM_MIN = 0.5, ZOOM_MAX = 5, ZOOM_PAS = 1.2;
let zoom = 1 / ZOOM_PAS; // dézoomé d'un cran par défaut, pour que les bords du radar ne touchent pas l'écran
let décalageX = 0, décalageY = 0; // pan courant, en pixels écran

boutonZoomPlus.addEventListener('click', () => {
  zoom = Math.min(ZOOM_MAX, zoom * ZOOM_PAS);
});
boutonZoomMoins.addEventListener('click', () => {
  zoom = Math.max(ZOOM_MIN, zoom / ZOOM_PAS);
});
boutonRecentrer.addEventListener('click', () => {
  décalageX = 0;
  décalageY = 0;
});

// molette de la souris = zoom/dézoom (deltaY négatif = on tourne "vers soi" = zoom avant)
canevas.addEventListener('wheel', e => {
  e.preventDefault(); // empêche tout défilement/zoom du navigateur lui-même
  if(e.deltaY < 0){
    zoom = Math.min(ZOOM_MAX, zoom * ZOOM_PAS);
  }else if(e.deltaY > 0){
    zoom = Math.max(ZOOM_MIN, zoom / ZOOM_PAS);
  }
}, { passive: false });

// glisser-déposer à la souris pour déplacer la vue (le zoom, lui, ne bouge pas)
let enGlissement = false;
let dernierPointeurX = 0, dernierPointeurY = 0;
canevas.style.cursor = 'grab';
canevas.addEventListener('mousedown', e => {
  enGlissement = true;
  dernierPointeurX = e.clientX;
  dernierPointeurY = e.clientY;
  canevas.style.cursor = 'grabbing';
});
window.addEventListener('mousemove', e => {
  if(!enGlissement) return;
  décalageX += e.clientX - dernierPointeurX;
  décalageY += e.clientY - dernierPointeurY;
  dernierPointeurX = e.clientX;
  dernierPointeurY = e.clientY;
});
window.addEventListener('mouseup', () => {
  enGlissement = false;
  canevas.style.cursor = 'grab';
});

// ------------------------------------------------------------
// Plein écran
// ------------------------------------------------------------

const boutonPleinÉcran = document.getElementById('pleinÉcran');

function actualiserBoutonPleinÉcran(){
  const enPleinÉcran = document.fullscreenElement != null;
  boutonPleinÉcran.textContent = enPleinÉcran ? '↘↖' : '↗↙';
  boutonPleinÉcran.title = enPleinÉcran ? 'Quitter le plein écran' : 'Plein écran';
}

boutonPleinÉcran.addEventListener('click', () => {
  if(document.fullscreenElement){
    document.exitFullscreen();
  }else{
    document.documentElement.requestFullscreen();
  }
});
// couvre aussi une sortie du plein écran hors du bouton (touche Échap, etc.)
document.addEventListener('fullscreenchange', actualiserBoutonPleinÉcran);
actualiserBoutonPleinÉcran();

// ------------------------------------------------------------
// Rendu du scope (canevas) : cercles gradués, balayage, avions
// ------------------------------------------------------------

function angleFranchi(précédent, actuel, cible){
  // vrai si le balayage a traversé l'angle "cible" entre deux images
  // (gère le passage par 360°/0°)
  if(actuel >= précédent){
    return cible > précédent && cible <= actuel;
  }
  return cible > précédent || cible <= actuel;
}

function polaireVersXY(cx, cy, rayon, cap, distance, portéeMax){
  const r = Math.min(distance / portéeMax, 1) * rayon;
  const rad = versRadians(cap);
  return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
}

// petite icône en forme d'avion (fléchette), orientée selon le cap — le nez
// pointe "vers le haut" avant rotation, donc un cap de 0° (Nord) le laisse
// tel quel, exactement comme le calcul de position ci-dessus
function dessinerIcôneAvion(x, y, cap, taille, brillant){
  contexte.save();
  contexte.translate(x, y);
  contexte.rotate(versRadians(cap));
  contexte.beginPath();
  contexte.moveTo(0, -taille);
  contexte.lineTo(taille * 0.6, taille * 0.7);
  contexte.lineTo(0, taille * 0.3);
  contexte.lineTo(-taille * 0.6, taille * 0.7);
  contexte.closePath();
  contexte.fillStyle = brillant ? 'rgb(190,255,190)' : 'rgb(30,255,30)';
  contexte.fill();
  contexte.restore();
}

// traînée phosphore : positions figées aux passages du balayage (distance/cap
// station), redessinées en XY à chaque frame pour suivre zoom/pan. Plus un
// point est ancien, plus il est transparent — l'icône (orientée par route)
// reste distincte en tête
function dessinerTrajectoire(avion, centreX, centreY, rayon, portéeMax){
  const points = avion.trajectoire;
  if(!points || points.length < 2) return;
  for(let i = 0; i < points.length - 1; i++){
    const p1 = polaireVersXY(centreX, centreY, rayon, points[i].cap, points[i].distance, portéeMax);
    const p2 = polaireVersXY(centreX, centreY, rayon, points[i + 1].cap, points[i + 1].distance, portéeMax);
    // i=0 (plus vieux) → alpha bas ; dernier segment → plus lumineux
    const alpha = 0.06 + 0.4 * ((i + 1) / (points.length - 1));
    contexte.strokeStyle = `rgba(30,255,30,${alpha})`;
    contexte.lineWidth = 1.5;
    contexte.beginPath();
    contexte.moveTo(p1.x, p1.y);
    contexte.lineTo(p2.x, p2.y);
    contexte.stroke();
  }
}

function dessiner(horodatage){
  if(dernierTempsImage === null) dernierTempsImage = horodatage;
  const dt = (horodatage - dernierTempsImage) / 1000;
  dernierTempsImage = horodatage;

  const balayagePrécédent = angleBalayage;
  if(enMarche){
    angleBalayage = (angleBalayage + (360 / SECONDES_PAR_TOUR) * dt) % 360;
  }

  const largeur = canevas.width, hauteur = canevas.height;
  // centre et rayon "de base" (sans zoom/pan), puis on applique la vue courante par-dessus
  const centreX = largeur/2 + décalageX;
  const centreY = hauteur/2 + décalageY;
  const rayon = (Math.min(largeur,hauteur)/2 - 10) * zoom;
  const portéeMax = parseFloat(document.getElementById('portée').value) || 150;

  // affichage KISS : un bouton n'apparaît que si l'action qu'il propose est possible
  boutonRecentrer.style.display = (décalageX === 0 && décalageY === 0) ? 'none' : 'flex';
  boutonZoomPlus.style.display = zoom < ZOOM_MAX ? 'flex' : 'none';
  boutonZoomMoins.style.display = zoom > ZOOM_MIN ? 'flex' : 'none';

  // fond semi-transparent au lieu d'un effacement complet -> traînée de rémanence phosphore
  contexte.fillStyle = 'rgba(2,10,4,0.16)';
  contexte.fillRect(0,0,largeur,hauteur);

  // cercles de portée gradués (tous les 1/4 de la portée max)
  contexte.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--phosphore-sombre');
  contexte.lineWidth = 1;
  for(let i=1;i<=4;i++){
    contexte.beginPath();
    contexte.arc(centreX, centreY, rayon * i/4, 0, Math.PI*2);
    contexte.stroke();
    contexte.fillStyle = 'rgba(14,92,42,0.8)';
    contexte.font = '16px monospace';
    // centré, juste en dessous du haut de chaque cercle
    contexte.textAlign = 'center'; contexte.textBaseline = 'top';
    contexte.fillText(Math.round(portéeMax * i/4) + 'km', centreX, centreY - rayon*i/4 + 6);
  }

  // graduations tous les 30°
  for(let a=0; a<360; a+=30){
    const rad = versRadians(a);
    const x1 = centreX + rayon*Math.sin(rad), y1 = centreY - rayon*Math.cos(rad);
    const x2 = centreX + (rayon-8)*Math.sin(rad), y2 = centreY - (rayon-8)*Math.cos(rad);
    contexte.beginPath(); contexte.moveTo(x1,y1); contexte.lineTo(x2,y2); contexte.stroke();
  }
  ['N','E','S','O'].forEach((étiquette, i) => {
    const rad = versRadians(i*90);
    const x = centreX + (rayon+14)*Math.sin(rad), y = centreY - (rayon+14)*Math.cos(rad);
    contexte.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--phosphore');
    contexte.font = '24px monospace';
    contexte.textAlign = 'center'; contexte.textBaseline = 'middle';
    contexte.fillText(étiquette, x, y);
  });

  // ligne de balayage : traînée dégradée derrière, puis un trait net à la position exacte
  if(enMarche){
    const traînéeDeg = 40;
    for(let i=1;i<traînéeDeg;i++){
      const a = angleBalayage - i;
      const alpha = 0.28 * (1 - i/traînéeDeg);
      const rad = versRadians(a);
      contexte.strokeStyle = `rgba(30,255,30,${alpha})`;
      contexte.lineWidth = 2;
      contexte.beginPath();
      contexte.moveTo(centreX, centreY);
      contexte.lineTo(centreX + rayon*Math.sin(rad), centreY - rayon*Math.cos(rad));
      contexte.stroke();
    }

    // trait net et lumineux, pile à l'angle courant du balayage
    const radActuel = versRadians(angleBalayage);
    contexte.strokeStyle = 'rgb(30,255,30)';
    contexte.shadowColor = 'rgb(30,255,30)';
    contexte.shadowBlur = 8;
    contexte.lineWidth = 2;
    contexte.beginPath();
    contexte.moveTo(centreX, centreY);
    contexte.lineTo(centreX + rayon*Math.sin(radActuel), centreY - rayon*Math.cos(radActuel));
    contexte.stroke();
    contexte.shadowBlur = 0;
  }

  // le balayage "peint" ou efface les avions affichés — jamais le polling directement.
  // Le tableau (tri + DOM), lui, ne doit se reconstruire que si quelque chose a
  // réellement changé à ce passage — sinon son tri (par SUIVI) ne bougerait
  // jamais tant qu'aucun avion n'est peint/effacé à cette frame précise
  let tableauÀRafraîchir = false;
  if(enMarche){
    const latStation = parseFloat(document.getElementById('lat').value);
    const lonStation = parseFloat(document.getElementById('lon').value);
    const maintenantBalayage = performance.now();
    const cooldownTour = SECONDES_PAR_TOUR * 1000 * 0.85;

    // Son d'abord : tout avion encore sur le scope (vivant OU en fade) bippe
    // au croisement — indépendamment de la peinture / du flux dump1090
    Object.entries(avions).forEach(([hex, avion]) => {
      if(avion.distance != null && avion.distance > portéeMax) return;
      if(maintenantBalayage - (avion.dernierSon || 0) < cooldownTour) return;
      if(!angleFranchi(balayagePrécédent, angleBalayage, avion.cap)) return;
      jouerNote(avion);
      avion.dernierSon = maintenantBalayage;
      avion.dernierSignal = maintenantBalayage; // flash même en fade-out
    });

    // peindre : un avion des données brutes est ajouté/rafraîchi dans l'affichage
    // au moment précis où le balayage croise SA position (dernière peinte si
    // déjà suivi — pas le GPS figé, sinon l'extrapolation décale l'icône hors
    // du trait de balayage)
    Object.entries(avionsBruts).forEach(([hex, brut]) => {
      // sans fix GPS : visible dans le tableau seulement, pas sur le scope
      if(brut.sansGps) return;
      const précédent = avions[hex];
      const vivant = précédent && précédent.perduDepuis == null;
      // un seul passage par tour : après peinture, l'extrapolation avance
      // souvent le relèvement juste devant le trait — cooldown sur la
      // peinture (pas sur le son : dernierSignal sert au flash)
      if(vivant && (maintenantBalayage - (précédent.dernierPeinture || 0)) < cooldownTour){
        return;
      }
      const capCible = vivant ? précédent.cap : brut.cap;
      if(!angleFranchi(balayagePrécédent, angleBalayage, capCible)) return;

      // position peinte : GPS frais (ou 1er contact) → coords balise ;
      // sinon extrapolation le long de la route à la dernière vitesse connue
      let lat, lon, distance, cap;
      if(!vivant || brut.gpsFrais){
        lat = brut.lat;
        lon = brut.lon;
        distance = brut.distance;
        cap = brut.cap;
        brut.gpsFrais = false; // consommé : les prochains tours simuleront si pas de nouveau fix
      }else{
        // GPS pas rafraîchi : extrapole depuis la dernière peinture
        // (vitesse balise si dispo, sinon ~500 km/h = croisière moyenne)
        const vitesse = brut.vitesse != null ? brut.vitesse
          : (précédent.vitesse != null ? précédent.vitesse : VITESSE_EXTRAPOLATION_DÉFAUT_KMH);
        if(précédent.lat != null){
          const dt = (maintenantBalayage - (précédent.dernierPeinture || précédent.dernierSignal)) / 1000;
          const estimée = destination(précédent.lat, précédent.lon, brut.route, (vitesse / 3600) * dt);
          lat = estimée.lat;
          lon = estimée.lon;
          distance = distanceEnKm(latStation, lonStation, lat, lon);
          cap = capDegrés(latStation, lonStation, lat, lon);
        }else{
          lat = précédent.lat;
          lon = précédent.lon;
          distance = précédent.distance;
          cap = précédent.cap;
        }
      }

      // conserve l'horodatage du premier passage tant que l'avion reste
      // affiché en continu ; si c'était un fantôme en fade-out, c'est une
      // vraie réacquisition → on repart le suivi à zéro
      const débutSuivi = vivant ? précédent.débutSuivi : performance.now();
      const millisSuivi = maintenantBalayage - débutSuivi;
      // un point par passage de balayage ; on conserve toute la traînée tant
      // que l'avion reste vivant ; reset à la réacquisition seulement
      const ancienne = vivant && précédent.trajectoire ? précédent.trajectoire : [];
      const trajectoire = [...ancienne, { distance, cap }];
      // 1er contact : pas encore dans avions au moment du bip ci-dessus → son ici
      const premierContact = !précédent;
      avions[hex] = {
        ...brut,
        lat, lon, distance, cap, // écrase le GPS éventuellement périmé par la position peinte
        dernierSignal: maintenantBalayage,
        dernierPeinture: maintenantBalayage,
        débutSuivi,
        trajectoire,
        dernierSon: précédent && précédent.dernierSon != null
          ? précédent.dernierSon
          : (premierContact ? maintenantBalayage : 0),
        // valeur affichée ET clé de tri figées ici : ne se rafraîchissent
        // qu'au passage du balayage, comme le reste des infos affichées
        suivi: duréeHumaine(millisSuivi),
        suiviMinutes: Math.round(millisSuivi / 60000)
        // pas de perduDepuis : réacquisition = opacité pleine à nouveau
      };
      if(premierContact){
        if(distance <= portéeMax) jouerNote(avions[hex]);
      }
      tableauÀRafraîchir = true;
    });
    // perdu : un avion disparu du flux n'est marqué "en fade" que lorsque
    // le balayage repasse sur sa dernière position connue — pas de delete
    // immédiat, l'opacité descend ensuite progressivement à l'affichage
    Object.keys(avions).forEach(hex => {
      if(!(hex in avionsBruts) && avions[hex].perduDepuis == null
          && angleFranchi(balayagePrécédent, angleBalayage, avions[hex].cap)){
        avions[hex].perduDepuis = performance.now();
      }
    });
  }

  // avions : position, panneau latéral (les valeurs affichées sont figées depuis leur dernière "peinture")
  const fragmentsListe = [];
  const maintenant = performance.now();
  Object.entries(avions).forEach(([hex, avion]) => {
    // fin du fade → retrait définitif (nettoyage d'affichage, pas une "peinture" radar)
    if(avion.perduDepuis != null && (maintenant - avion.perduDepuis) >= DURÉE_FADE_MS){
      delete avions[hex];
      tableauÀRafraîchir = true;
      return;
    }
    if(avion.distance > portéeMax) return;
    const {x,y} = polaireVersXY(centreX, centreY, rayon, avion.cap, avion.distance, portéeMax);

    // opacité pleine tant que l'avion est vivant ; linéaire 1→0 pendant le fade
    const opacité = avion.perduDepuis == null
      ? 1
      : 1 - (maintenant - avion.perduDepuis) / DURÉE_FADE_MS;

    const depuisSignal = maintenant - (avion.dernierSignal || -9999);
    // flash bref après le bip — y compris pendant le fade-out
    const lumineux = depuisSignal < 700;

    contexte.save();
    contexte.globalAlpha = opacité;
    dessinerTrajectoire(avion, centreX, centreY, rayon, portéeMax);
    contexte.shadowColor = 'rgb(30,255,30)';
    contexte.shadowBlur = lumineux ? 12 : 4;
    // orientation = route (direction de vol), pas le relèvement depuis la station
    dessinerIcôneAvion(x, y, avion.route, lumineux ? 13 : 11, lumineux);
    contexte.shadowBlur = 0;

    contexte.fillStyle = 'rgba(30,255,30,0.85)';
    contexte.font = '20px monospace';
    contexte.textAlign = 'center'; contexte.textBaseline = 'top';
    contexte.fillText(avion.indicatif, x, y + 20);

    // deuxième ligne, centrée : distance arrondie au km (le cap se lit sur l'orientation de l'icône)
    contexte.fillStyle = 'rgba(30,255,30,0.6)';
    contexte.font = '16px monospace';
    contexte.fillText(`${Math.round(avion.distance)}km`, x, y + 44);
    contexte.restore();

    fragmentsListe.push({hex, avion});
  });

  // contacts Mode S sans GPS : tableau seulement (pas peints sur le radar)
  Object.entries(avionsBruts).forEach(([hex, brut]) => {
    if(!brut.sansGps) return;
    fragmentsListe.push({hex, avion: brut});
  });

  // le tableau (tri + DOM) ne se reconstruit que si un avion a été peint/effacé
  // ou si le poll a changé la liste des contacts sans GPS
  if(tableauÀRafraîchir || tableauÀRafraîchirPoll){
    tableauÀRafraîchirPoll = false;
    elementTableauContacts.style.display = fragmentsListe.length > 0 ? 'table' : 'none';
    elementEnTêteVol.textContent = `${fragmentsListe.length} VOL${fragmentsListe.length > 1 ? 'S' : ''}`;
    // tri : SUIVI décroissant, puis distance croissante (sans GPS → en fin de groupe)
    fragmentsListe.sort((a,b) => {
      if(b.avion.suiviMinutes !== a.avion.suiviMinutes) return b.avion.suiviMinutes - a.avion.suiviMinutes;
      return (a.avion.distance ?? 1e9) - (b.avion.distance ?? 1e9);
    });
    elementCorpsTableau.innerHTML = fragmentsListe.map(({avion}) => {
      const icône = avion.sansGps
        ? `<span class="sansGps" title="Pas de position GPS">?</span>`
        : `<span class="icôneCap" style="transform:rotate(${avion.route}deg)"></span>`;
      const distance = avion.distance != null
        ? `${Math.round(avion.distance)}<span class="unité">km</span>`
        : `--`;
      return `
    <tr>
      <td>${icône} <span class="indicatif">${avion.indicatif}</span></td>
      <td>${distance}</td>
      <td>${avion.vitesse != null ? Math.round(avion.vitesse) : '--'}<span class="unité">km/h</span></td>
      <td>${avion.altitude != null ? Math.round(avion.altitude) : '--'}<span class="unité">km</span></td>
      <td>${avion.suivi.valeur}<span class="unité">${avion.suivi.unité}</span></td>
    </tr>
  `;
    }).join('');
  }

  requestAnimationFrame(dessiner);
}

// ------------------------------------------------------------
// Démarrage / arrêt
// ------------------------------------------------------------

boutonBasculer.addEventListener('click', () => {
  enMarche = !enMarche;
  boutonBasculer.textContent = enMarche ? 'ARRÊTER' : 'DÉMARRER';
  if(enMarche){
    // l'AudioContext ne peut être créé qu'après une interaction utilisateur
    if(!contexteAudio) contexteAudio = new (window.AudioContext || window.webkitAudioContext)();
    récupérerDonnées();
  }else{
    // à l'arrêt, tous les avions affichés disparaissent immédiatement ; ils ne
    // réapparaîtront qu'un par un, une fois de nouveau peints par le balayage
    avions = {};
    // le tableau ne se reconstruit plus qu'au passage du balayage (voir
    // dessiner()), donc il faut ici l'effacer explicitement
    elementTableauContacts.style.display = 'none';
    elementCorpsTableau.innerHTML = '';
  }
});

requestAnimationFrame(dessiner);
