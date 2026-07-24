# Setup dump1090-mutability — mémo

Antenne : NooElec NESDR Smart (RTL-SDR).

## Installation
```bash
sudo apt update
sudo apt install -y dump1090-mutability lighttpd
sudo lighty-enable-mod dump1090
sudo systemctl restart lighttpd
```

## Points de blocage rencontrés et résolus
1. **Service inactif** : `START_DUMP1090="no"` par défaut dans
   `/etc/default/dump1090-mutability` → repasser à `"yes"`.
2. **Permission denied sur le dongle USB** : l'utilisateur système
   `dump1090` (qui fait tourner le service) n'était pas dans le groupe
   `plugdev`. Correction :
   ```bash
   sudo wget -O /etc/udev/rules.d/rtl-sdr.rules \
     "https://raw.githubusercontent.com/osmocom/rtl-sdr/master/rtl-sdr.rules"
   sudo usermod -aG plugdev dump1090
   sudo udevadm control --reload-rules
   sudo udevadm trigger
   ```
   Puis débrancher/rebrancher physiquement le dongle (les règles udev
   s'appliquent à la (re)détection du device).

## Vérifier que ça tourne
```bash
sudo systemctl status dump1090-mutability   # doit être "active (running)"
curl http://localhost/dump1090/data/aircraft.json
```

## URL du flux de données
`http://localhost/dump1090/data/aircraft.json`
