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
let avionsBruts = {}; // hex -> {indicatif, altitude, vitesse, distance, cap, route}
// avions : ce qui est réellement affiché à l'écran. Comme sur un vrai radar,
// un avion n'est "peint" (ajouté, rafraîchi ou effacé) que lorsque le
// balayage croise sa position — les valeurs restent figées entre deux
// passages, même si l'antenne reçoit des données plus souvent que la
// rotation du balayage (voir le début de dessiner())
let avions = {}; // hex -> {indicatif, altitude, vitesse, distance, cap, route, dernierSignal, débutSuivi, suivi, suiviMinutes}
let angleBalayage = 0; // degrés, 0 = Nord, sens horaire
let dernierTempsImage = null;
const SECONDES_PAR_TOUR = 6; // durée d'un tour complet du balayage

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
      if(entrée.lat == null || entrée.lon == null) return; // pas encore de position décodée
      hexVus.add(entrée.hex);
      const distance = distanceEnKm(latStation, lonStation, entrée.lat, entrée.lon);
      const cap = capDegrés(latStation, lonStation, entrée.lat, entrée.lon);
      const précédent = avionsBruts[entrée.hex] || {};
      avionsBruts[entrée.hex] = {
        indicatif: (entrée.flight || entrée.hex).trim(),
        altitude: piedsVersKm(entrée.altitude),
        vitesse: noeudsVersKmh(entrée.speed),
        distance, cap, // cap = relèvement DEPUIS la station (sert au positionnement + au panoramique audio)
        // route = direction réelle de vol de l'avion (sert à orienter son icône) ;
        // distincte du cap ci-dessus, sinon l'icône pointe vers/depuis la station
        // au lieu de sa vraie trajectoire — garde la dernière valeur connue si absente
        route: entrée.track != null ? entrée.track : (précédent.route ?? 0)
      };
    });
    // retire les avions qui ne sont plus dans le flux (hors de portée radio, etc.) —
    // mais uniquement des données brutes : l'affichage, lui, attend le balayage
    Object.keys(avionsBruts).forEach(hex => { if(!hexVus.has(hex)) delete avionsBruts[hex]; });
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

function altitudeVersFréquence(altitude){
  // altitude basse -> note grave, altitude haute -> note aiguë, quantifié sur la gamme
  const alt = Math.min(Math.max(altitude || 0, 0), ALTITUDE_MAX_KM);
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
  const v = Math.min(Math.max(vitesse || 0, 0), VITESSE_MAX_KMH);
  const type = v < 370.4 ? 'sine' : v < 740.8 ? 'triangle' : 'sawtooth'; // seuils = 200/400 nœuds convertis
  const durée = 0.45 - (v / VITESSE_MAX_KMH) * 0.3;
  return { type, durée };
}

function jouerNote(avion){
  if(!contexteAudio) return;
  const maintenant = contexteAudio.currentTime;
  const oscillateur = contexteAudio.createOscillator();
  const gain = contexteAudio.createGain();
  const panoramique = contexteAudio.createStereoPanner();

  const fréquence = altitudeVersFréquence(avion.altitude);
  const { type, durée } = vitesseVersTimbre(avion.vitesse);
  oscillateur.type = type;
  oscillateur.frequency.setValueAtTime(fréquence, maintenant);

  // cap de l'avion -> position stéréo (même logique que sin/cos utilisée pour l'affichage)
  panoramique.pan.setValueAtTime(Math.max(-1, Math.min(1, Math.sin(versRadians(avion.cap)))), maintenant);

  // volume toujours au maximum : le réglage se fait au niveau du système, pas dans l'appli
  gain.gain.setValueAtTime(0, maintenant);
  gain.gain.linearRampToValueAtTime(0.35, maintenant + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.001, maintenant + durée); // decay exponentiel = pas de clic à la fin

  oscillateur.connect(gain).connect(panoramique).connect(contexteAudio.destination);
  oscillateur.start(maintenant);
  oscillateur.stop(maintenant + durée + 0.02);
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
    // peindre : un avion des données brutes est ajouté/rafraîchi dans l'affichage
    // au moment précis où le balayage croise SA position actuelle
    Object.entries(avionsBruts).forEach(([hex, brut]) => {
      if(angleFranchi(balayagePrécédent, angleBalayage, brut.cap)){
        const précédent = avions[hex];
        // conserve l'horodatage du premier passage (pas celui-ci) tant que
        // l'avion reste affiché en continu, pour calculer la durée de suivi
        const débutSuivi = précédent ? précédent.débutSuivi : performance.now();
        const millisSuivi = performance.now() - débutSuivi;
        avions[hex] = {
          ...brut,
          dernierSignal: performance.now(),
          débutSuivi,
          // valeur affichée ET clé de tri figées ici : ne se rafraîchissent
          // qu'au passage du balayage, comme le reste des infos affichées
          suivi: duréeHumaine(millisSuivi),
          suiviMinutes: Math.round(millisSuivi / 60000)
        };
        jouerNote(avions[hex]);
        tableauÀRafraîchir = true;
      }
    });
    // effacer : un avion disparu du flux n'est retiré de l'affichage que
    // lorsque le balayage repasse sur sa dernière position connue
    Object.keys(avions).forEach(hex => {
      if(!(hex in avionsBruts) && angleFranchi(balayagePrécédent, angleBalayage, avions[hex].cap)){
        delete avions[hex];
        tableauÀRafraîchir = true;
      }
    });
  }

  // avions : position, panneau latéral (les valeurs affichées sont figées depuis leur dernière "peinture")
  const fragmentsListe = [];
  Object.entries(avions).forEach(([hex, avion]) => {
    if(avion.distance > portéeMax) return;
    const {x,y} = polaireVersXY(centreX, centreY, rayon, avion.cap, avion.distance, portéeMax);

    const depuisSignal = performance.now() - (avion.dernierSignal || -9999);
    const lumineux = depuisSignal < 700; // flash bref juste après la note

    contexte.shadowColor = 'rgb(30,255,30)';
    contexte.shadowBlur = lumineux ? 12 : 4;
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

    fragmentsListe.push({hex, avion});
  });

  // le tableau (tri + DOM) ne se reconstruit que si un avion a été peint/effacé
  // à cette frame — sinon son tri par SUIVI ne refléterait jamais les changements
  if(tableauÀRafraîchir){
    elementTableauContacts.style.display = fragmentsListe.length > 0 ? 'table' : 'none';
    elementEnTêteVol.textContent = `${fragmentsListe.length} VOL${fragmentsListe.length > 1 ? 'S' : ''}`;
    // tri : SUIVI décroissant (arrondi à la minute, figé au balayage), puis distance croissante
    fragmentsListe.sort((a,b) => {
      if(b.avion.suiviMinutes !== a.avion.suiviMinutes) return b.avion.suiviMinutes - a.avion.suiviMinutes;
      return a.avion.distance - b.avion.distance;
    });
    elementCorpsTableau.innerHTML = fragmentsListe.map(({avion}) => {
      return `
    <tr>
      <td><span class="icôneCap" style="transform:rotate(${avion.route}deg)"></span> <span class="indicatif">${avion.indicatif}</span></td>
      <td>${Math.round(avion.distance)}<span class="unité">km</span></td>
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
