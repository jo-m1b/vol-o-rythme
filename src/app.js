// ============================================================
// VOL-O-RYTHME — radar ADS-B + génération sonore
// Lit le JSON de dump1090 (aircraft.json), affiche un scope
// "vieux radar" en canvas et joue une note à chaque avion croisé
// par le balayage.
// ============================================================

const canevas = document.getElementById('écranRadar');
const contexte = canevas.getContext('2d');
const conteneurÉcran = document.getElementById('conteneurÉcran');
const elementStatut = document.getElementById('statut');
const elementListeContacts = document.getElementById('listeContacts');
const boutonBasculer = document.getElementById('basculer');

let enMarche = false;
let contexteAudio = null;
let avions = {}; // hex -> {indicatif, altitude, vitesse, distance, cap, dernierSignal}
let angleBalayage = 0; // degrés, 0 = Nord, sens horaire
let dernierTempsImage = null;
const SECONDES_PAR_TOUR = 6; // durée d'un tour complet du balayage

function redimensionner(){
  // le canevas reste carré, contraint par la zone disponible
  const taille = Math.min(conteneurÉcran.clientWidth, conteneurÉcran.clientHeight) - 20;
  canevas.width = taille;
  canevas.height = taille;
}
window.addEventListener('resize', redimensionner);
redimensionner();

// ------------------------------------------------------------
// Géométrie : conversion lat/lon <-> distance/cap depuis la station
// ------------------------------------------------------------

function versRadians(deg){ return deg * Math.PI / 180; }

function distanceEnNM(lat1, lon1, lat2, lon2){
  // formule de haversine, rayon terrestre en miles nautiques
  const R = 3440.065;
  const dLat = versRadians(lat2 - lat1);
  const dLon = versRadians(lon2 - lon1);
  const a = Math.sin(dLat/2)**2 + Math.cos(versRadians(lat1)) * Math.cos(versRadians(lat2)) * Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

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
      const distance = distanceEnNM(latStation, lonStation, entrée.lat, entrée.lon);
      const cap = capDegrés(latStation, lonStation, entrée.lat, entrée.lon);
      const précédent = avions[entrée.hex] || {};
      avions[entrée.hex] = {
        indicatif: (entrée.flight || entrée.hex).trim(),
        altitude: entrée.altitude,
        vitesse: entrée.speed,
        distance, cap,
        dernierSignal: précédent.dernierSignal || 0 // conserve l'horodatage entre deux interrogations
      };
    });
    // retire les avions qui ne sont plus dans le flux (hors de portée radio, etc.)
    Object.keys(avions).forEach(hex => { if(!hexVus.has(hex)) delete avions[hex]; });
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

function altitudeVersFréquence(altitude){
  // altitude basse -> note grave, altitude haute -> note aiguë, quantifié sur la gamme
  const alt = Math.min(Math.max(altitude || 0, 0), 40000);
  const paliers = GAMME_PENTATONIQUE.length * ÉTENDUE_OCTAVES;
  const idx = Math.round((alt / 40000) * (paliers - 1));
  const octave = Math.floor(idx / GAMME_PENTATONIQUE.length);
  const demiTon = GAMME_PENTATONIQUE[idx % GAMME_PENTATONIQUE.length];
  const midi = MIDI_BASE + octave * 12 + demiTon;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function vitesseVersTimbre(vitesse){
  // vitesse basse -> timbre doux et note longue (avion lent/planeur)
  // vitesse haute -> timbre plus agressif et note courte (jet rapide)
  const v = Math.min(Math.max(vitesse || 0, 0), 600);
  const type = v < 200 ? 'sine' : v < 400 ? 'triangle' : 'sawtooth';
  const durée = 0.45 - (v / 600) * 0.3;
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

  const volume = parseInt(document.getElementById('vol').value, 10) / 100;
  gain.gain.setValueAtTime(0, maintenant);
  gain.gain.linearRampToValueAtTime(0.35 * volume, maintenant + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.001, maintenant + durée); // decay exponentiel = pas de clic à la fin

  oscillateur.connect(gain).connect(panoramique).connect(contexteAudio.destination);
  oscillateur.start(maintenant);
  oscillateur.stop(maintenant + durée + 0.02);
}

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

function dessiner(horodatage){
  if(dernierTempsImage === null) dernierTempsImage = horodatage;
  const dt = (horodatage - dernierTempsImage) / 1000;
  dernierTempsImage = horodatage;

  const balayagePrécédent = angleBalayage;
  if(enMarche){
    angleBalayage = (angleBalayage + (360 / SECONDES_PAR_TOUR) * dt) % 360;
  }

  const largeur = canevas.width, hauteur = canevas.height;
  const centreX = largeur/2, centreY = hauteur/2;
  const rayon = Math.min(largeur,hauteur)/2 - 10;
  const portéeMax = parseFloat(document.getElementById('portée').value) || 150;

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
    contexte.font = '10px monospace';
    contexte.fillText(Math.round(portéeMax * i/4) + 'nm', centreX + 4, centreY - rayon*i/4 + 10);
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
    contexte.font = '12px monospace';
    contexte.textAlign = 'center'; contexte.textBaseline = 'middle';
    contexte.fillText(étiquette, x, y);
  });

  // ligne de balayage avec traînée dégradée (simule la rémanence d'un vrai scope)
  if(enMarche){
    const traînéeDeg = 40;
    for(let i=0;i<traînéeDeg;i++){
      const a = angleBalayage - i;
      const alpha = 0.28 * (1 - i/traînéeDeg);
      const rad = versRadians(a);
      contexte.strokeStyle = `rgba(57,255,106,${alpha})`;
      contexte.lineWidth = 2;
      contexte.beginPath();
      contexte.moveTo(centreX, centreY);
      contexte.lineTo(centreX + rayon*Math.sin(rad), centreY - rayon*Math.cos(rad));
      contexte.stroke();
    }
  }

  // avions : position, déclenchement de la note au passage du balayage, panneau latéral
  const fragmentsListe = [];
  Object.entries(avions).forEach(([hex, avion]) => {
    if(avion.distance > portéeMax) return;
    const {x,y} = polaireVersXY(centreX, centreY, rayon, avion.cap, avion.distance, portéeMax);

    if(enMarche && angleFranchi(balayagePrécédent, angleBalayage, avion.cap)){
      avion.dernierSignal = performance.now();
      jouerNote(avion);
    }
    const depuisSignal = performance.now() - (avion.dernierSignal || -9999);
    const lumineux = depuisSignal < 700; // flash bref juste après la note

    contexte.fillStyle = lumineux ? '#aaffcc' : '#39ff6a';
    contexte.shadowColor = '#39ff6a';
    contexte.shadowBlur = lumineux ? 12 : 4;
    contexte.beginPath();
    contexte.arc(x, y, lumineux ? 4 : 2.5, 0, Math.PI*2);
    contexte.fill();
    contexte.shadowBlur = 0;

    contexte.fillStyle = 'rgba(57,255,106,0.85)';
    contexte.font = '10px monospace';
    contexte.textAlign = 'left'; contexte.textBaseline = 'bottom';
    contexte.fillText(avion.indicatif, x + 6, y - 4);

    fragmentsListe.push({hex, avion, lumineux});
  });

  fragmentsListe.sort((a,b) => a.avion.distance - b.avion.distance);
  elementListeContacts.innerHTML = fragmentsListe.map(({avion, lumineux}) => `
    <div class="contact ${lumineux ? 'détecté' : ''}">
      <div class="indicatif">${avion.indicatif}</div>
      <div class="détails">ALT ${avion.altitude ?? '--'}ft  VIT ${avion.vitesse ?? '--'}kt</div>
      <div class="détails">DIST ${avion.distance.toFixed(1)}nm  CAP ${avion.cap.toFixed(0)}°</div>
    </div>
  `).join('');

  requestAnimationFrame(dessiner);
}

// ------------------------------------------------------------
// Démarrage / arrêt
// ------------------------------------------------------------

boutonBasculer.addEventListener('click', () => {
  enMarche = !enMarche;
  boutonBasculer.textContent = enMarche ? 'ARRETER' : 'DEMARRER';
  if(enMarche){
    // l'AudioContext ne peut être créé qu'après une interaction utilisateur
    if(!contexteAudio) contexteAudio = new (window.AudioContext || window.webkitAudioContext)();
    récupérerDonnées();
  }
});

requestAnimationFrame(dessiner);
